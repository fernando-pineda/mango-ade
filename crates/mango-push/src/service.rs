use std::fs::DirBuilder;
use std::io;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use futures_util::future::join_all;
use mango_daemon::{Caller, EventSink, Service};
use mango_protocol::push::{Push, PushRequest, PushResponse};

use crate::apns::{ApnsClient, SendOutcome};
use crate::config::{ApnsConfig, load_apns_config};
use crate::payload::{AgentNotification, ApnsPayload, BotPushNotification};
use crate::store::{Store, normalize_token};

const DATABASE: &str = "push.sqlite3";
const MAX_DEVICE_NAME_CHARS: usize = 128;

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
    apns: Option<ApnsClient>,
}

impl PushService {
    pub fn open(state_dir: &Path, config_file: &Path) -> Result<Self, OpenError> {
        let apns = match load_apns_config(config_file) {
            Ok(config) => config,
            Err(error) => {
                eprintln!("push: {error}; APNs delivery disabled");
                None
            }
        };
        Self::open_with_apns(state_dir, apns)
    }

    pub fn open_with_apns(state_dir: &Path, apns: Option<ApnsConfig>) -> Result<Self, OpenError> {
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(state_dir)
            .map_err(|source| OpenError::Io {
                path: state_dir.to_owned(),
                source,
            })?;
        let store = Store::open(&state_dir.join(DATABASE))?;
        let client = apns.and_then(|config| match ApnsClient::new(&config) {
            Ok(client) => Some(client),
            Err(error) => {
                eprintln!("push: {error}; APNs delivery disabled");
                None
            }
        });
        Ok(Self(Arc::new(Shared {
            store,
            apns: client,
        })))
    }

    pub fn is_configured(&self) -> bool {
        self.0.apns.is_some()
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
            shared.dispatch(&payload).await;
        });
    }

    pub fn notify_bot(&self, notification: BotPushNotification) {
        if !self.is_configured() {
            return;
        }
        let shared = self.0.clone();
        let payload = notification.to_apns_payload();
        tokio::spawn(async move {
            shared.dispatch(&payload).await;
        });
    }

    pub async fn dispatch_agent(&self, notification: AgentNotification) -> DispatchReport {
        if !notification.should_notify() {
            return DispatchReport::default();
        }
        self.0.dispatch(&notification.to_apns_payload()).await
    }

    pub async fn dispatch_bot(&self, notification: BotPushNotification) -> DispatchReport {
        self.0.dispatch(&notification.to_apns_payload()).await
    }
}

impl Shared {
    async fn dispatch(&self, payload: &ApnsPayload) -> DispatchReport {
        let Some(apns) = self.apns.as_ref() else {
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

        let outcomes = join_all(
            devices
                .iter()
                .map(|device| async move { (device, apns.send(device, payload).await) }),
        )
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
                            "push: pruned APNs device token (status {status}, reason {:?})",
                            reason
                        );
                    }
                }
                SendOutcome::Rejected { status, reason } => {
                    report.failed += 1;
                    eprintln!(
                        "push: APNs rejected notification (status {status}, reason {:?})",
                        reason
                    );
                }
                SendOutcome::TransportError(error) => {
                    report.failed += 1;
                    eprintln!("push: APNs request failed: {error}");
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
