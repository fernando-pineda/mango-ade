use std::fs::DirBuilder;
use std::io;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use futures_util::future::join_all;
use mango_daemon::{Caller, EventSink, Service};
use mango_protocol::push::{Push, PushRequest, PushResponse};

use crate::apns::{ApnsClient, PushType, SendOutcome};
use crate::config::{ApnsConfig, PushConfig, load_push_config};
use crate::payload::{AgentNotification, BotPushNotification, WidgetReloadPayload};
use crate::relay::RelayClient;
use crate::store::{RegisteredDevice, Store, normalize_token};

const DATABASE: &str = "push.sqlite3";
const MAX_DEVICE_NAME_CHARS: usize = 128;
const WIDGET_RELOAD_INTERVAL: Duration = Duration::from_secs(10 * 60);

#[derive(Debug, thiserror::Error)]
pub enum OpenError {
    #[error("cannot create the push state directory {path}: {source}")]
    Io { path: PathBuf, source: io::Error },
    #[error("cannot open the push database: {0}")]
    Storage(#[from] rusqlite::Error),
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct DispatchReport {
    pub delivered: usize,
    pub pruned: usize,
    pub failed: usize,
}

#[derive(Clone)]
pub struct PushService(Arc<Shared>);

struct Shared {
    store: Store,
    delivery: Option<Delivery>,
    reload: Mutex<Reload>,
}

enum Delivery {
    Apns(Box<ApnsClient>),
    Relay(RelayClient),
}

impl Delivery {
    fn from_config(config: PushConfig) -> Option<Self> {
        if let Some(apns) = config.apns {
            match ApnsClient::new(&apns) {
                Ok(client) => return Some(Self::Apns(Box::new(client))),
                Err(error) => eprintln!("push: {error}; direct APNs delivery disabled"),
            }
        }
        if let Some(relay) = config.relay {
            match RelayClient::new(&relay) {
                Ok(client) => {
                    eprintln!("push: delivering through the push relay at {}", relay.url);
                    return Some(Self::Relay(client));
                }
                Err(error) => eprintln!("push: {error}; push relay disabled"),
            }
        }
        eprintln!("push: no [push.apns] key or push relay configured; push delivery disabled");
        None
    }

    async fn send(
        &self,
        device: &RegisteredDevice,
        payload: &(impl serde::Serialize + Sync),
        push_type: PushType,
    ) -> SendOutcome {
        match self {
            Self::Apns(client) => client.send(device, payload, push_type).await,
            Self::Relay(client) => client.send(device, payload, push_type).await,
        }
    }
}

#[derive(Debug, Default)]
struct Reload {
    last: Option<Instant>,
    pending: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
enum ReloadPlan {
    Now,
    Later(Duration),
    Coalesced,
}

impl Reload {
    fn plan(&mut self, slug: &str, now: Instant, interval: Duration) -> ReloadPlan {
        if self.pending.is_some() {
            self.pending = Some(slug.to_owned());
            return ReloadPlan::Coalesced;
        }
        match self.last.map(|last| now.saturating_duration_since(last)) {
            Some(elapsed) if elapsed < interval => {
                self.pending = Some(slug.to_owned());
                ReloadPlan::Later(interval - elapsed)
            }
            _ => {
                self.last = Some(now);
                ReloadPlan::Now
            }
        }
    }

    fn take(&mut self, now: Instant) -> Option<String> {
        self.last = Some(now);
        self.pending.take()
    }
}

impl PushService {
    pub fn open(state_dir: &Path, config_file: &Path) -> Result<Self, OpenError> {
        Self::open_with(state_dir, load_push_config(config_file))
    }

    pub fn open_with_apns(state_dir: &Path, apns: Option<ApnsConfig>) -> Result<Self, OpenError> {
        Self::open_with(state_dir, PushConfig { apns, relay: None })
    }

    pub fn open_with(state_dir: &Path, config: PushConfig) -> Result<Self, OpenError> {
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(state_dir)
            .map_err(|source| OpenError::Io {
                path: state_dir.to_owned(),
                source,
            })?;
        let store = Store::open(&state_dir.join(DATABASE))?;
        Ok(Self(Arc::new(Shared {
            store,
            delivery: Delivery::from_config(config),
            reload: Mutex::new(Reload::default()),
        })))
    }

    pub fn is_configured(&self) -> bool {
        self.0.delivery.is_some()
    }

    pub fn device_count(&self) -> u64 {
        self.0.store.count().unwrap_or(0)
    }

    pub fn notify_agent(&self, notification: AgentNotification) {
        if !notification.should_notify() || !self.is_configured() {
            return;
        }
        let shared = self.0.clone();
        let payload = notification.to_apns_payload();
        tokio::spawn(async move {
            shared.dispatch(&payload, PushType::Alert).await;
        });
    }

    pub fn notify_widget_reload(&self, slug: &str) {
        if !self.is_configured() {
            return;
        }
        let plan = self
            .0
            .reload
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .plan(slug, Instant::now(), WIDGET_RELOAD_INTERVAL);
        let shared = self.0.clone();
        match plan {
            ReloadPlan::Now => {
                let payload = WidgetReloadPayload::new(slug);
                tokio::spawn(async move {
                    shared.dispatch(&payload, PushType::Background).await;
                });
            }
            ReloadPlan::Later(delay) => {
                tokio::spawn(async move {
                    tokio::time::sleep(delay).await;
                    let pending = shared
                        .reload
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner)
                        .take(Instant::now());
                    if let Some(slug) = pending {
                        shared
                            .dispatch(&WidgetReloadPayload::new(&slug), PushType::Background)
                            .await;
                    }
                });
            }
            ReloadPlan::Coalesced => {}
        }
    }

    pub fn notify_bot(&self, notification: BotPushNotification) {
        if !self.is_configured() {
            return;
        }
        let shared = self.0.clone();
        let payload = notification.to_apns_payload();
        tokio::spawn(async move {
            shared.dispatch(&payload, PushType::Alert).await;
        });
    }

    pub async fn dispatch_agent(&self, notification: AgentNotification) -> DispatchReport {
        if !notification.should_notify() {
            return DispatchReport::default();
        }
        self.0
            .dispatch(&notification.to_apns_payload(), PushType::Alert)
            .await
    }

    pub async fn dispatch_bot(&self, notification: BotPushNotification) -> DispatchReport {
        self.0
            .dispatch(&notification.to_apns_payload(), PushType::Alert)
            .await
    }
}

impl Shared {
    async fn dispatch(
        &self,
        payload: &(impl serde::Serialize + Sync),
        push_type: PushType,
    ) -> DispatchReport {
        let Some(delivery) = self.delivery.as_ref() else {
            return DispatchReport::default();
        };
        let devices = match self.store.list() {
            Ok(devices) => devices,
            Err(error) => {
                eprintln!("push: cannot list registered devices: {error}");
                return DispatchReport::default();
            }
        };
        if devices.is_empty() {
            return DispatchReport::default();
        }

        let outcomes = join_all(devices.iter().map(|device| async move {
            (device, delivery.send(device, payload, push_type).await)
        }))
        .await;

        let mut report = DispatchReport::default();
        for (device, outcome) in outcomes {
            match outcome {
                SendOutcome::Delivered => {
                    report.delivered += 1;
                }
                SendOutcome::PruneToken { status, reason } => {
                    report.pruned += 1;
                    if let Err(error) = self.store.delete(&device.token) {
                        eprintln!("push: cannot prune rejected device token: {error}");
                    } else {
                        eprintln!(
                            "push: pruned device token (status {status}, reason {:?})",
                            reason
                        );
                    }
                }
                SendOutcome::Rejected { status, reason } => {
                    report.failed += 1;
                    eprintln!(
                        "push: notification rejected (status {status}, reason {:?})",
                        reason
                    );
                }
                SendOutcome::TransportError(error) => {
                    report.failed += 1;
                    eprintln!("push: delivery request failed: {error}");
                }
            }
        }
        report
    }
}

impl Service for PushService {
    type Family = Push;

    fn authorize(&self, caller: Caller, request: &PushRequest) -> Result<(), String> {
        match caller {
            Caller::Owner | Caller::Session(_) => {}
            Caller::Bot(_) => {
                return Err("only the owner or a session can manage push devices".to_owned());
            }
        }
        match request {
            PushRequest::RegisterDevice { token, .. } | PushRequest::UnregisterDevice { token } => {
                normalize_token(token)
                    .map(|_| ())
                    .map_err(|e| e.to_string())
            }
            PushRequest::Status => Ok(()),
        }
    }

    async fn handle(&self, request: PushRequest, _events: EventSink<Push>) -> PushResponse {
        match request {
            PushRequest::RegisterDevice {
                token,
                environment,
                device_name,
            } => {
                if let Ok(normalized) = normalize_token(&token) {
                    let clean_name = device_name.as_deref().and_then(sanitize_device_name);
                    if let Err(error) = self.0.store.upsert(
                        &normalized,
                        environment,
                        clean_name.as_deref(),
                        now_ms(),
                    ) {
                        eprintln!("push: cannot store device token: {error}");
                    }
                }
                PushResponse::Registered
            }
            PushRequest::UnregisterDevice { token } => {
                if let Ok(normalized) = normalize_token(&token)
                    && let Err(error) = self.0.store.delete(&normalized)
                {
                    eprintln!("push: cannot delete device token: {error}");
                }
                PushResponse::Unregistered
            }
            PushRequest::Status => PushResponse::Status {
                configured: self.is_configured(),
                device_count: self.device_count(),
            },
        }
    }
}

fn sanitize_device_name(raw: &str) -> Option<String> {
    let cleaned: String = raw
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_DEVICE_NAME_CHARS)
        .collect();
    (!cleaned.is_empty()).then_some(cleaned)
}

fn now_ms() -> u64 {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    u64::try_from(millis).unwrap_or(u64::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn widget_reloads_send_at_most_once_per_interval_and_keep_the_latest_slug() {
        let start = Instant::now();
        let interval = Duration::from_secs(60);
        let mut reload = Reload::default();
        assert_eq!(reload.plan("a", start, interval), ReloadPlan::Now);
        assert_eq!(
            reload.plan("b", start + Duration::from_secs(20), interval),
            ReloadPlan::Later(Duration::from_secs(40))
        );
        assert_eq!(
            reload.plan("c", start + Duration::from_secs(30), interval),
            ReloadPlan::Coalesced
        );
        let sent = start + Duration::from_secs(60);
        assert_eq!(reload.take(sent), Some("c".to_owned()));
        assert_eq!(
            reload.plan("d", sent + Duration::from_secs(59), interval),
            ReloadPlan::Later(Duration::from_secs(1))
        );
        assert_eq!(reload.take(sent + interval), Some("d".to_owned()));
        assert_eq!(
            reload.plan("e", sent + interval * 2, interval),
            ReloadPlan::Now
        );
    }

    #[test]
    fn widget_reload_payload_is_a_silent_push() {
        assert_eq!(
            serde_json::to_value(WidgetReloadPayload::new("scoreboard")).unwrap(),
            serde_json::json!({
                "aps": { "content-available": 1 },
                "kind": "widget",
                "place": "host",
                "mango_widget_reload": true,
                "widget_slug": "scoreboard",
            })
        );
    }
}
