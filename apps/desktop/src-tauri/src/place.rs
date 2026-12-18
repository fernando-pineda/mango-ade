use std::collections::{BTreeMap, HashMap};
use std::io;
use std::net::SocketAddr;
#[cfg(target_os = "macos")]
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use mango_client::{Client, ClientError};
use mango_display::family::{Display, DisplayError, DisplayRequest, DisplayResponse, DoctorReport};
use mango_protocol::session::{
    AgentState, OwnedSession, Session, SessionError, SessionId, SessionInfo, SessionRequest,
    SessionResponse,
};
use mango_protocol::update::{Update as UpdateFamily, UpdateRequest, UpdateResponse};
use mango_protocol::{FamilyId, HandshakeError, RequestError, Side};
use mango_transport::{HostCredentialPaths, QUIC_IDLE_TIMEOUT, QuicConnection};
use serde::Serialize;
#[cfg(desktop)]
use tokio::sync::Semaphore;
use tokio::sync::{mpsc, oneshot, watch as sync_watch};
use tokio::task::JoinHandle;

use crate::attach::Attachments;
use crate::bots::{self, PublishBotReport};
use crate::config::{self, ConfigError, PlaceConfig, PlaceId, Target, UsageCommand};
use crate::input::{self, InputChunk};
use crate::watch::{self, PublishBrowserOpened, PublishSplit};

pub const RETRY: Duration = Duration::from_secs(1);
const MAX_RETRY: Duration = Duration::from_secs(30);
const UPDATING_RETRY: Duration = Duration::from_millis(150);
const UPDATING_TIMEOUT: Duration = Duration::from_secs(30);
const DAEMON_UPDATE_REQUEST_TIMEOUT: Duration = Duration::from_secs(190);
#[cfg(desktop)]
const LIST_INTERVAL: Duration = Duration::from_secs(1);
#[cfg(mobile)]
const MOBILE_ACTIVE_LIST_INTERVAL: Duration = Duration::from_secs(3);
#[cfg(mobile)]
const MOBILE_IDLE_LIST_INTERVAL: Duration = Duration::from_secs(10);
const COMMAND_QUEUE: usize = 64;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const RESUME_PROBE_TIMEOUT: Duration = Duration::from_millis(1_500);
const COMMAND_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, Copy)]
pub struct Backoff {
    delay: Duration,
}

impl Default for Backoff {
    fn default() -> Self {
        Self { delay: RETRY }
    }
}

impl Backoff {
    pub fn next_delay(&mut self) -> Duration {
        let current = self.delay;
        self.delay = self.delay.saturating_mul(2).min(MAX_RETRY);
        current
    }

    pub fn reset(&mut self) {
        self.delay = RETRY;
    }
}

pub async fn wait_retry(
    backoff: &mut Backoff,
    foreground: &mut sync_watch::Receiver<bool>,
    reconnect: &mut sync_watch::Receiver<()>,
) -> bool {
    if !*foreground.borrow() {
        if foreground.wait_for(|active| *active).await.is_err() {
            return false;
        }
        backoff.reset();
        return true;
    }
    let delay = backoff.next_delay();
    tokio::select! {
        () = tokio::time::sleep(delay) => true,
        changed = reconnect.changed() => {
            backoff.reset();
            changed.is_ok()
        }
        changed = foreground.changed() => {
            if changed.is_err() {
                return false;
            }
            if *foreground.borrow() || foreground.wait_for(|active| *active).await.is_ok() {
                backoff.reset();
                true
            } else {
                false
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PlaceStatus {
    Connecting,
    Connected {
        daemon_version: String,
        display: bool,
    },
    Updating {
        target_version: Option<String>,
    },
    Unreachable {
        reason: String,
    },
    Lost {
        reason: String,
    },
    Mismatch {
        client: u16,
        daemon: u16,
        update: Update,
    },
    Unsupported,
    Invalid {
        reason: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Update {
    App,
    Daemon,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtocolWarningDto {
    pub family: String,
    pub client: u16,
    pub daemon: u16,
    pub update: Update,
    pub message: String,
}

pub type ReportProtocolWarning = Arc<dyn Fn(&str, Option<ProtocolWarningDto>) + Send + Sync>;

pub(crate) fn protocol_warning(
    family: &str,
    mismatch: mango_protocol::FamilyVersionMismatch,
) -> ProtocolWarningDto {
    let side = mismatch.side_to_update();
    let label = match family {
        "bots" => "Bots",
        other => other,
    };
    let message = format!(
        "{label} protocol mismatch (app v{}, daemon v{}). Update the {side} to restore full features.",
        mismatch.client, mismatch.daemon
    );
    ProtocolWarningDto {
        family: family.to_owned(),
        client: mismatch.client,
        daemon: mismatch.daemon,
        update: update_for(side),
        message,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DaemonUpdateResult {
    Updated {
        from_version: String,
        to_version: String,
    },
    AlreadyCurrent {
        version: String,
    },
    Unsupported,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionState {
    Working,
    Waiting,
    Done,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionDto {
    pub id: u64,
    pub parent: Option<u64>,
    pub name: String,
    pub cwd: String,
    pub state: Option<SessionState>,
    pub status_text: Option<String>,
    pub last_activity_ms: u64,
    pub program: Option<String>,
    pub running: bool,
    pub mobile_viewing: bool,
    pub owner_bot: Option<u64>,
}

impl From<AgentState> for SessionState {
    fn from(state: AgentState) -> Self {
        match state {
            AgentState::Working => Self::Working,
            AgentState::Waiting => Self::Waiting,
            AgentState::Done => Self::Done,
        }
    }
}

impl From<SessionInfo> for SessionDto {
    fn from(info: SessionInfo) -> Self {
        let (state, status_text) = match info.status {
            Some(status) => (Some(SessionState::from(status.state)), status.text),
            None => (None, None),
        };
        Self {
            running: info.pid != 0,
            id: info.id.0,
            parent: info.parent.map(|parent| parent.0),
            name: info.name,
            cwd: info.cwd,
            state,
            status_text,
            last_activity_ms: info.last_activity_ms,
            program: info.program,
            mobile_viewing: info.mobile_viewing,
            owner_bot: None,
        }
    }
}

impl From<OwnedSession> for SessionDto {
    fn from(owned: OwnedSession) -> Self {
        let mut dto = Self::from(owned.info);
        dto.owner_bot = owned.owner_bot.map(|bot| bot.0);
        dto
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaceSnapshot {
    pub place: PlaceId,
    pub label: String,
    pub status: PlaceStatus,
    pub sessions: Vec<SessionDto>,
    pub protocol_warning: Option<ProtocolWarningDto>,
}

pub type Publish = Arc<dyn Fn(&PlaceSnapshot) + Send + Sync>;
pub type PublishRemoved = Arc<dyn Fn(&PlaceId) + Send + Sync>;

#[derive(Debug, thiserror::Error)]
pub enum CommandError {
    #[error("{0:?} is not configured")]
    UnknownPlace(PlaceId),
    #[error("{0:?} is not connected")]
    NotConnected(PlaceId),
    #[error("session {} not found", .0.0)]
    NotFound(SessionId),
    #[error("unknown attachment {0}")]
    UnknownAttachment(u64),
    #[error("unknown display viewer {0}")]
    UnknownViewer(u64),
    #[error(transparent)]
    Display(DisplayError),
    #[error("the daemon sent an unexpected response")]
    Unexpected,
    #[error("{0}")]
    Refused(String),
    #[error("malformed input request: {0}")]
    BadInput(&'static str),
    #[error(transparent)]
    Client(#[from] ClientError),
    #[error(transparent)]
    Config(#[from] ConfigError),
}

impl Serialize for CommandError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

#[derive(Clone)]
pub struct Connector {
    target: Target,
    #[cfg(desktop)]
    gate: Arc<Semaphore>,
    quic: Arc<tokio::sync::Mutex<Option<QuicConnection>>>,
    foreground: sync_watch::Receiver<bool>,
    backgrounded_at: BackgroundedAt,
    reconnect: sync_watch::Receiver<()>,
    updating: sync_watch::Receiver<Option<String>>,
}

type BackgroundedAt = Arc<Mutex<Option<SystemTime>>>;

impl Connector {
    pub fn foreground(&self) -> sync_watch::Receiver<bool> {
        self.foreground.clone()
    }

    fn away(&self) -> Option<Duration> {
        let since = *self
            .backgrounded_at
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        since.map(|since| since.elapsed().unwrap_or_default())
    }

    pub fn reconnects(&self) -> sync_watch::Receiver<()> {
        let mut reconnect = self.reconnect.clone();
        reconnect.mark_unchanged();
        reconnect
    }

    pub fn is_updating(&self) -> bool {
        self.updating.borrow().is_some()
    }

    pub fn updating_target(&self) -> Option<String> {
        self.updating.borrow().clone()
    }

    pub async fn close_quic(&self) {
        if let Some(conn) = self.quic.lock().await.take() {
            conn.close();
        }
    }

    pub async fn connect(&self) -> Result<Client, ClientError> {
        match &self.target {
            #[cfg(desktop)]
            Target::Unix(path) => {
                let _turn = self
                    .gate
                    .acquire()
                    .await
                    .expect("connector gate is never closed");
                Client::connect_unix(path).await
            }
            Target::Quic {
                address,
                credential,
            } => tokio::time::timeout(CONNECT_TIMEOUT, self.connect_quic(*address, credential))
                .await
                .unwrap_or_else(|_| Err(timed_out("connecting to the daemon"))),
        }
    }

    async fn connect_quic(
        &self,
        address: SocketAddr,
        credential: &HostCredentialPaths,
    ) -> Result<Client, ClientError> {
        let existing = {
            let guard = self.quic.lock().await;
            guard.as_ref().filter(|conn| !conn.is_closed()).cloned()
        };
        if let Some(conn) = existing {
            match tokio::time::timeout(PROBE_TIMEOUT, Client::from_quic(conn.clone())).await {
                Ok(Ok(client)) => return Ok(client),
                Ok(Err(error)) => self.evict(&conn, &error).await,
                Err(_) => {
                    self.evict(&conn, &timed_out("reusing the daemon connection"))
                        .await
                }
            }
        }
        let conn = {
            let mut guard = self.quic.lock().await;
            if let Some(cached) = guard.as_ref().filter(|conn| !conn.is_closed()) {
                cached.clone()
            } else {
                let fresh = config::open_quic(address, credential).await?;
                *guard = Some(fresh.clone());
                fresh
            }
        };
        match Client::from_quic(conn.clone()).await {
            Ok(client) => Ok(client),
            Err(error) => {
                self.evict(&conn, &error).await;
                Err(error)
            }
        }
    }

    async fn evict(&self, conn: &QuicConnection, error: &ClientError) {
        let mut guard = self.quic.lock().await;
        if guard
            .as_ref()
            .is_some_and(|cached| cached.stable_id() == conn.stable_id())
        {
            *guard = None;
        }
        if connection_lost(error) {
            conn.close();
        }
    }
}

pub struct NewSession {
    pub parent: Option<SessionId>,
    pub name: String,
    pub cwd: Option<String>,
    pub command: Vec<String>,
}

enum Command {
    Create {
        session: NewSession,
        reply: oneshot::Sender<Result<SessionDto, CommandError>>,
    },
    Close {
        session: SessionId,
        reply: oneshot::Sender<Result<(), CommandError>>,
    },
    Rename {
        session: SessionId,
        name: String,
        reply: oneshot::Sender<Result<(), CommandError>>,
    },
    Resize {
        session: SessionId,
        cols: u16,
        rows: u16,
    },
    Takeover {
        session: SessionId,
        cols: u16,
        rows: u16,
        reply: oneshot::Sender<Result<(), CommandError>>,
    },
}

struct Place {
    connector: Connector,
    reconnect: sync_watch::Sender<()>,
    commands: mpsc::Sender<Command>,
    input: mpsc::Sender<InputChunk>,
    updating: sync_watch::Sender<Option<String>>,
}

struct Running {
    place: Arc<Place>,
    tasks: [JoinHandle<()>; 4],
}

pub struct Places {
    live: Mutex<HashMap<PlaceId, Running>>,
    board: Board,
    publish_split: PublishSplit,
    publish_browser_opened: PublishBrowserOpened,
    publish_bot_report: PublishBotReport,
    publish_removed: PublishRemoved,
    config_writes: tokio::sync::Mutex<()>,
    foreground: sync_watch::Sender<bool>,
    backgrounded_at: BackgroundedAt,
}

impl Places {
    pub fn start(
        configs: Vec<PlaceConfig>,
        publish: Publish,
        publish_split: PublishSplit,
        publish_browser_opened: PublishBrowserOpened,
        publish_bot_report: PublishBotReport,
        publish_removed: PublishRemoved,
    ) -> Self {
        let (foreground, _) = sync_watch::channel(true);
        let places = Self {
            live: Mutex::default(),
            board: Board {
                snapshots: Arc::default(),
                warnings: Arc::default(),
                order: Arc::default(),
                publish,
            },
            publish_split,
            publish_browser_opened,
            publish_bot_report,
            publish_removed,
            config_writes: tokio::sync::Mutex::new(()),
            foreground,
            backgrounded_at: BackgroundedAt::default(),
        };
        for config in configs {
            places.install_place(config);
        }
        places
    }

    pub async fn save_host(
        &self,
        attachments: &Attachments,
        address: &str,
        name: &str,
    ) -> Result<bool, CommandError> {
        let _turn = self.config_writes.lock().await;
        let saved = config::save_host(address, name)?;
        if saved.moved {
            self.replace(saved.config, attachments).await;
        } else {
            let label = saved.config.label;
            self.board
                .update(saved.config.id, |snapshot| snapshot.label = label);
        }
        Ok(saved.moved)
    }

    pub async fn add_remote_host(
        &self,
        address: &str,
        name: &str,
        id: Option<&str>,
    ) -> Result<PlaceId, CommandError> {
        let _turn = self.config_writes.lock().await;
        let saved = config::add_remote_host(address, name, id)?;
        let id = saved.config.id.clone();
        self.install_place(saved.config);
        Ok(id)
    }

    pub async fn update_remote_host(
        &self,
        attachments: &Attachments,
        id: &PlaceId,
        address: &str,
        name: &str,
    ) -> Result<bool, CommandError> {
        let _turn = self.config_writes.lock().await;
        let saved = config::update_remote_host(id, address, name)?;
        if saved.moved {
            self.replace(saved.config, attachments).await;
        } else {
            let label = saved.config.label;
            self.board
                .update(saved.config.id, |snapshot| snapshot.label = label);
        }
        Ok(saved.moved)
    }

    pub async fn remove_remote_host(
        &self,
        attachments: &Attachments,
        id: &PlaceId,
    ) -> Result<(), CommandError> {
        let _turn = self.config_writes.lock().await;
        config::remove_remote_host(id)?;
        self.remove_place(id, attachments).await;
        Ok(())
    }

    pub async fn save_local_remote_access(&self, enabled: bool) -> Result<bool, CommandError> {
        let _turn = self.config_writes.lock().await;
        Ok(config::save_local_remote_access(enabled)?)
    }

    pub fn reconnect(&self, place: PlaceId) -> Result<(), CommandError> {
        self.place(place)?.reconnect.send_replace(());
        Ok(())
    }

    pub fn set_foreground(&self, active: bool) {
        let _ = self.foreground.send_if_modified(|current| {
            if *current == active {
                return false;
            }
            if !active {
                *self
                    .backgrounded_at
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner) = Some(SystemTime::now());
            }
            *current = active;
            true
        });
    }

    pub(crate) async fn replace(&self, config: PlaceConfig, attachments: &Attachments) {
        let replaced = self.lock().remove(&config.id);
        if let Some(replaced) = replaced {
            for task in &replaced.tasks {
                task.abort();
            }
            for task in replaced.tasks {
                let _ = task.await;
            }
            replaced.place.connector.close_quic().await;
        }
        attachments.end_place(config.id.clone()).await;
        self.install_place(config);
    }

    pub(crate) async fn remove_place(&self, id: &PlaceId, attachments: &Attachments) {
        let removed = self.lock().remove(id);
        if let Some(removed) = removed {
            for task in &removed.tasks {
                task.abort();
            }
            for task in removed.tasks {
                let _ = task.await;
            }
            removed.place.connector.close_quic().await;
        }
        attachments.end_place(id.clone()).await;
        self.board.remove(id);
        (self.publish_removed)(id);
    }

    pub async fn save_skill_folders(
        &self,
        folders: &[String],
    ) -> Result<Vec<String>, CommandError> {
        let _turn = self.config_writes.lock().await;
        Ok(config::save_skill_folders(folders)?)
    }

    pub async fn save_usage_shown(&self, id: &str, shown: bool) -> Result<(), CommandError> {
        let _turn = self.config_writes.lock().await;
        Ok(config::save_usage_shown(id, shown)?)
    }

    pub async fn save_usage_command(
        &self,
        name: &str,
        command: Option<&UsageCommand>,
    ) -> Result<(), CommandError> {
        let _turn = self.config_writes.lock().await;
        Ok(config::save_usage_command(name, command)?)
    }

    pub(crate) fn install_place(&self, config: PlaceConfig) {
        let PlaceConfig { id, label, target } = config;
        let target = match target {
            Ok(target) => target,
            Err(reason) => {
                self.board
                    .insert(id, label, PlaceStatus::Invalid { reason });
                return;
            }
        };
        self.board
            .insert(id.clone(), label, PlaceStatus::Connecting);
        let (updating_tx, updating_rx) = sync_watch::channel(None);
        let (reconnect, reconnects) = sync_watch::channel(());
        let connector = Connector {
            target,
            #[cfg(desktop)]
            gate: Arc::new(Semaphore::new(1)),
            quic: Arc::default(),
            foreground: self.foreground.subscribe(),
            backgrounded_at: self.backgrounded_at.clone(),
            reconnect: reconnects,
            updating: updating_rx,
        };
        let (commands, queued) = mpsc::channel(COMMAND_QUEUE);
        let (input, delivering) = input::start(connector.clone());
        let supervising = tokio::spawn(supervise(
            id.clone(),
            connector.clone(),
            queued,
            self.board.clone(),
            updating_tx.clone(),
        ));
        let board = self.board.clone();
        let mobile_viewing_place = id.clone();
        let publish_mobile_viewing: watch::PublishMobileViewing =
            Arc::new(move |session, viewing| {
                board.set_mobile_viewing(mobile_viewing_place.clone(), session, viewing);
            });
        let watching = watch::start(
            id.clone(),
            connector.clone(),
            self.publish_split.clone(),
            self.publish_browser_opened.clone(),
            publish_mobile_viewing,
        );
        let warning_board = self.board.clone();
        let warning_place = id.clone();
        let report_protocol_warning: ReportProtocolWarning = Arc::new(move |family, warning| {
            warning_board.set_protocol_warning(warning_place.clone(), family, warning);
        });
        let watching_reports = bots::watch_reports(
            id.clone(),
            connector.clone(),
            self.publish_bot_report.clone(),
            report_protocol_warning,
        );
        let place = Arc::new(Place {
            connector,
            reconnect,
            commands,
            input,
            updating: updating_tx,
        });
        self.lock().insert(
            id,
            Running {
                place,
                tasks: [supervising, delivering, watching, watching_reports],
            },
        );
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<PlaceId, Running>> {
        self.live.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn snapshots(&self) -> Vec<PlaceSnapshot> {
        let snapshots = self.board.lock();
        self.board
            .order
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .iter()
            .filter_map(|place| snapshots.get(place).cloned())
            .collect()
    }

    pub fn connector(&self, place: PlaceId) -> Result<Connector, CommandError> {
        Ok(self.place(place)?.connector.clone())
    }

    pub fn connected_places(&self) -> Vec<(PlaceId, String, Connector)> {
        let snapshots = self.snapshots();
        let live = self.lock();
        snapshots
            .into_iter()
            .filter(|snapshot| matches!(snapshot.status, PlaceStatus::Connected { .. }))
            .filter_map(|snapshot| {
                live.get(&snapshot.place).map(|running| {
                    (
                        snapshot.place,
                        snapshot.label,
                        running.place.connector.clone(),
                    )
                })
            })
            .collect()
    }

    pub async fn create(
        &self,
        place: PlaceId,
        session: NewSession,
    ) -> Result<SessionDto, CommandError> {
        let (reply, replied) = oneshot::channel();
        self.send(place.clone(), Command::Create { session, reply })
            .await?;
        replied
            .await
            .map_err(|_| CommandError::NotConnected(place))?
    }

    pub async fn close(&self, place: PlaceId, session: SessionId) -> Result<(), CommandError> {
        let (reply, replied) = oneshot::channel();
        self.send(place.clone(), Command::Close { session, reply })
            .await?;
        replied
            .await
            .map_err(|_| CommandError::NotConnected(place))?
    }

    pub async fn rename(
        &self,
        place: PlaceId,
        session: SessionId,
        name: String,
    ) -> Result<(), CommandError> {
        let (reply, replied) = oneshot::channel();
        self.send(
            place.clone(),
            Command::Rename {
                session,
                name,
                reply,
            },
        )
        .await?;
        replied
            .await
            .map_err(|_| CommandError::NotConnected(place))?
    }

    pub async fn resize(
        &self,
        place: PlaceId,
        session: SessionId,
        cols: u16,
        rows: u16,
    ) -> Result<(), CommandError> {
        self.send(
            place,
            Command::Resize {
                session,
                cols,
                rows,
            },
        )
        .await
    }

    pub async fn takeover(
        &self,
        place: PlaceId,
        session: SessionId,
        cols: u16,
        rows: u16,
    ) -> Result<(), CommandError> {
        let (reply, replied) = oneshot::channel();
        self.send(
            place.clone(),
            Command::Takeover {
                session,
                cols,
                rows,
                reply,
            },
        )
        .await?;
        replied
            .await
            .map_err(|_| CommandError::NotConnected(place))?
    }

    pub async fn input(
        &self,
        place: PlaceId,
        session: SessionId,
        bytes: Vec<u8>,
    ) -> Result<(), CommandError> {
        self.place(place.clone())?
            .input
            .send(InputChunk { session, bytes })
            .await
            .map_err(|_| CommandError::NotConnected(place))
    }

    pub async fn update_daemon(
        &self,
        place: PlaceId,
        tag: String,
    ) -> Result<DaemonUpdateResult, CommandError> {
        let valid_tag = crate::app_update::validate_tag(&tag)
            .map_err(CommandError::Refused)?
            .to_owned();
        let target_version = crate::app_update::strip_tag_prefix(&valid_tag).to_owned();
        let place_entry = self.place(place.clone())?;
        let connector = place_entry.connector.clone();
        let updating = place_entry.updating.clone();

        let already_updating = !updating.send_if_modified(|current| {
            if current.is_some() {
                false
            } else {
                *current = Some(target_version.clone());
                true
            }
        });
        if already_updating {
            return Err(CommandError::Refused(
                "An update is already in progress for this daemon.".to_owned(),
            ));
        }
        self.board.set_status(
            place.clone(),
            PlaceStatus::Updating {
                target_version: Some(target_version.clone()),
            },
        );

        let result = self
            .run_daemon_update(place.clone(), &connector, &valid_tag, &target_version)
            .await;

        updating.send_replace(None);
        match result {
            Ok(outcome) => {
                if !matches!(outcome, DaemonUpdateResult::Updated { .. }) {
                    self.restore_connected_or_refresh(place, &connector).await;
                }
                Ok(outcome)
            }
            Err(error) => {
                self.restore_connected_or_refresh(place, &connector).await;
                Err(error)
            }
        }
    }

    async fn run_daemon_update(
        &self,
        place: PlaceId,
        connector: &Connector,
        tag: &str,
        expected_version: &str,
    ) -> Result<DaemonUpdateResult, CommandError> {
        let mut client = connector.connect().await?;
        let response = match tokio::time::timeout(
            DAEMON_UPDATE_REQUEST_TIMEOUT,
            client.request::<UpdateFamily>(UpdateRequest::Install {
                tag: tag.to_owned(),
            }),
        )
        .await
        {
            Ok(Ok(response)) => response,
            Ok(Err(ClientError::Failure(RequestError::UnsupportedFamily(FamilyId::UPDATE)))) => {
                return Ok(DaemonUpdateResult::Unsupported);
            }
            Ok(Err(error)) => return Err(CommandError::Client(error)),
            Err(_) => {
                return Err(CommandError::Refused(
                    "Timed out waiting for the daemon to download and install the update."
                        .to_owned(),
                ));
            }
        };

        match response {
            UpdateResponse::AlreadyCurrent { version } => {
                Ok(DaemonUpdateResult::AlreadyCurrent { version })
            }
            UpdateResponse::Failed { message } => Err(CommandError::Refused(message)),
            UpdateResponse::Restarting {
                from_version,
                to_version: _,
            } => {
                drop(client);
                connector.close_quic().await;
                let observed = self
                    .wait_for_restarted_daemon(place, expected_version)
                    .await?;
                Ok(DaemonUpdateResult::Updated {
                    from_version,
                    to_version: observed,
                })
            }
        }
    }

    async fn wait_for_restarted_daemon(
        &self,
        place: PlaceId,
        expected_version: &str,
    ) -> Result<String, CommandError> {
        let deadline = Instant::now() + UPDATING_TIMEOUT;
        tokio::time::sleep(Duration::from_millis(120)).await;
        while Instant::now() < deadline {
            if let Some(PlaceStatus::Connected { daemon_version, .. }) =
                self.board.status_of(place.clone())
                && daemon_version == expected_version
            {
                return Ok(daemon_version);
            }
            tokio::time::sleep(UPDATING_RETRY).await;
        }
        Err(CommandError::Refused(format!(
            "Timed out waiting for daemon to reconnect on version {expected_version}."
        )))
    }

    async fn restore_connected_or_refresh(&self, place: PlaceId, connector: &Connector) {
        if let Ok(mut client) = connector.connect().await {
            let daemon_version = client.welcome().daemon_version.clone();
            let display = has_display(&mut client).await;
            self.board.set_status(
                place,
                PlaceStatus::Connected {
                    daemon_version,
                    display,
                },
            );
        }
    }

    async fn send(&self, place: PlaceId, command: Command) -> Result<(), CommandError> {
        self.place(place.clone())?
            .commands
            .send(command)
            .await
            .map_err(|_| CommandError::NotConnected(place))
    }

    fn place(&self, place: PlaceId) -> Result<Arc<Place>, CommandError> {
        self.lock()
            .get(&place)
            .map(|running| running.place.clone())
            .ok_or(CommandError::UnknownPlace(place))
    }
}

#[derive(Clone)]
struct Board {
    snapshots: Arc<Mutex<HashMap<PlaceId, PlaceSnapshot>>>,
    warnings: Arc<Mutex<HashMap<PlaceId, BTreeMap<String, ProtocolWarningDto>>>>,
    order: Arc<Mutex<Vec<PlaceId>>>,
    publish: Publish,
}

impl Board {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<PlaceId, PlaceSnapshot>> {
        self.snapshots
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    fn insert(&self, place: PlaceId, label: String, status: PlaceStatus) {
        self.warnings
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&place);
        self.track(&place);
        let snapshot = PlaceSnapshot {
            place: place.clone(),
            label,
            status,
            sessions: Vec::new(),
            protocol_warning: None,
        };
        self.lock().insert(place, snapshot.clone());
        (self.publish)(&snapshot);
    }

    fn track(&self, place: &PlaceId) {
        let mut order = self.order.lock().unwrap_or_else(PoisonError::into_inner);
        if order.contains(place) {
            return;
        }
        if place.is_local() {
            order.push(place.clone());
        } else if place.as_str() == PlaceId::HOST {
            order.insert(0, place.clone());
        } else {
            let index = order
                .iter()
                .position(PlaceId::is_local)
                .unwrap_or(order.len());
            order.insert(index, place.clone());
        }
    }

    fn remove(&self, place: &PlaceId) {
        self.lock().remove(place);
        self.warnings
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(place);
        self.order
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .retain(|known| known != place);
    }

    fn update(&self, place: PlaceId, change: impl FnOnce(&mut PlaceSnapshot)) {
        let changed = {
            let mut snapshots = self.lock();
            let Some(snapshot) = snapshots.get_mut(&place) else {
                return;
            };
            let before = snapshot.clone();
            change(snapshot);
            (*snapshot != before).then(|| snapshot.clone())
        };
        if let Some(snapshot) = changed {
            (self.publish)(&snapshot);
        }
    }

    fn status_of(&self, place: PlaceId) -> Option<PlaceStatus> {
        self.lock()
            .get(&place)
            .map(|snapshot| snapshot.status.clone())
    }

    fn set_status(&self, place: PlaceId, status: PlaceStatus) {
        self.update(place, |snapshot| snapshot.status = status);
    }

    fn set_sessions(&self, place: PlaceId, sessions: Vec<SessionDto>) {
        self.update(place, |snapshot| snapshot.sessions = sessions);
    }

    fn has_working(&self, place: PlaceId) -> bool {
        self.lock().get(&place).is_some_and(|snapshot| {
            snapshot
                .sessions
                .iter()
                .any(|session| session.state == Some(SessionState::Working))
        })
    }

    fn set_mobile_viewing(&self, place: PlaceId, session: SessionId, viewing: bool) {
        self.update(place, |snapshot| {
            if let Some(entry) = snapshot
                .sessions
                .iter_mut()
                .find(|entry| entry.id == session.0)
            {
                entry.mobile_viewing = viewing;
            }
        });
    }

    fn set_protocol_warning(
        &self,
        place: PlaceId,
        family: &str,
        warning: Option<ProtocolWarningDto>,
    ) {
        let active = {
            let mut all = self.warnings.lock().unwrap_or_else(PoisonError::into_inner);
            let per_place = all.entry(place.clone()).or_default();
            match warning {
                Some(entry) => {
                    per_place.insert(family.to_owned(), entry);
                }
                None => {
                    per_place.remove(family);
                }
            }
            per_place.values().next().cloned()
        };
        self.update(place, |snapshot| {
            snapshot.protocol_warning = active;
        });
    }
}

enum Exit {
    Closed,
    Reconnect,
    Failed(ClientError),
}

fn list_interval(has_working: bool) -> Duration {
    #[cfg(mobile)]
    {
        if has_working {
            MOBILE_ACTIVE_LIST_INTERVAL
        } else {
            MOBILE_IDLE_LIST_INTERVAL
        }
    }
    #[cfg(desktop)]
    {
        let _ = has_working;
        LIST_INTERVAL
    }
}

#[cfg(target_os = "macos")]
static LOCAL_DAEMON_SYNC_ATTEMPTED: AtomicBool = AtomicBool::new(false);

async fn maybe_sync_local_daemon(
    place: PlaceId,
    daemon_version: &str,
    connector: &Connector,
    board: &Board,
    updating: &sync_watch::Sender<Option<String>>,
) -> bool {
    #[cfg(target_os = "macos")]
    {
        if !place.is_local() {
            return false;
        }
        let app_version = env!("CARGO_PKG_VERSION");
        if !crate::app_update::is_newer_version(app_version, daemon_version) {
            return false;
        }
        let Some(bundled) = crate::app_update::bundled_daemon_path() else {
            return false;
        };
        if LOCAL_DAEMON_SYNC_ATTEMPTED
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return false;
        }
        if !crate::app_update::check_bundled_daemon_matches_app(bundled, app_version).await {
            return false;
        }
        updating.send_replace(Some(app_version.to_owned()));
        board.set_status(
            place,
            PlaceStatus::Updating {
                target_version: Some(app_version.to_owned()),
            },
        );
        let triggered = match connector.connect().await {
            Ok(mut client) => matches!(
                client
                    .request::<UpdateFamily>(UpdateRequest::RestartSelf)
                    .await,
                Ok(UpdateResponse::Restarting { to_version, .. }) if to_version == app_version
            ),
            Err(_) => false,
        };
        if !triggered {
            updating.send_replace(None);
        }
        triggered
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (place, daemon_version, connector, board, updating);
        false
    }
}

async fn supervise(
    place: PlaceId,
    connector: Connector,
    mut commands: mpsc::Receiver<Command>,
    board: Board,
    updating: sync_watch::Sender<Option<String>>,
) {
    let mut was_connected = false;
    let mut backoff = Backoff::default();
    let mut foreground = connector.foreground();
    let mut reconnect = connector.reconnects();
    let mut updating_deadline: Option<Instant> = None;
    loop {
        if !*foreground.borrow() {
            if !refuse_commands_until_foreground(place.clone(), &mut commands, &mut foreground)
                .await
            {
                return;
            }
            restart(place.clone(), &connector, &board, &mut backoff).await;
        }
        let opened = tokio::select! {
            opened = connector.connect() => opened,
            changed = reconnect.changed() => {
                if changed.is_err() {
                    return;
                }
                restart(place.clone(), &connector, &board, &mut backoff).await;
                continue;
            }
            changed = foreground.changed() => {
                if changed.is_err() {
                    return;
                }
                if *foreground.borrow() {
                    restart(place.clone(), &connector, &board, &mut backoff).await;
                }
                continue;
            }
        };
        let error = match opened {
            Ok(mut client) => {
                let mut list_owned = true;
                match probe(&mut client, &mut list_owned).await {
                    Ok(sessions) => {
                        was_connected = true;
                        backoff.reset();
                        let daemon_version = client.welcome().daemon_version.clone();
                        let display = has_display(&mut client).await;
                        let synced = maybe_sync_local_daemon(
                            place.clone(),
                            &daemon_version,
                            &connector,
                            &board,
                            &updating,
                        )
                        .await;
                        if synced {
                            updating_deadline = Some(Instant::now() + UPDATING_TIMEOUT);
                            tokio::time::sleep(Duration::from_millis(120)).await;
                            continue;
                        }
                        let still_waiting_for_target = connector
                            .updating_target()
                            .is_some_and(|target| target != daemon_version);
                        if still_waiting_for_target
                            && updating_deadline.is_some_and(|deadline| Instant::now() < deadline)
                        {
                            board.update(place.clone(), |snapshot| {
                                snapshot.status = PlaceStatus::Updating {
                                    target_version: connector.updating_target(),
                                };
                                snapshot.sessions = sessions;
                            });
                        } else {
                            updating_deadline = None;
                            updating.send_replace(None);
                            board.update(place.clone(), |snapshot| {
                                snapshot.status = PlaceStatus::Connected {
                                    daemon_version,
                                    display,
                                };
                                snapshot.sessions = sessions;
                            });
                        }
                        match serve(
                            place.clone(),
                            &connector,
                            client,
                            &mut commands,
                            &board,
                            &mut foreground,
                            &mut reconnect,
                            &mut list_owned,
                        )
                        .await
                        {
                            Exit::Closed => return,
                            Exit::Reconnect => {
                                restart(place.clone(), &connector, &board, &mut backoff).await;
                                continue;
                            }
                            Exit::Failed(error) => error,
                        }
                    }
                    Err(error) => error,
                }
            }
            Err(error) => error,
        };
        if connection_lost(&error) {
            connector.close_quic().await;
        }
        if let Some(target) = connector.updating_target() {
            let deadline =
                *updating_deadline.get_or_insert_with(|| Instant::now() + UPDATING_TIMEOUT);
            if Instant::now() < deadline {
                board.set_status(
                    place.clone(),
                    PlaceStatus::Updating {
                        target_version: Some(target),
                    },
                );
                if !refuse_commands_for_duration(
                    place.clone(),
                    &mut commands,
                    UPDATING_RETRY,
                    &mut foreground,
                )
                .await
                {
                    return;
                }
                continue;
            }
            updating_deadline = None;
            updating.send_replace(None);
        }
        board.set_status(place.clone(), status_after(&error, was_connected));
        match refuse_commands_for(
            place.clone(),
            &mut commands,
            &mut backoff,
            &mut foreground,
            &mut reconnect,
        )
        .await
        {
            Wait::Closed => return,
            Wait::Retry => {}
            Wait::Reconnect => restart(place.clone(), &connector, &board, &mut backoff).await,
        }
    }
}

async fn restart(place: PlaceId, connector: &Connector, board: &Board, backoff: &mut Backoff) {
    connector.close_quic().await;
    backoff.reset();
    board.set_status(place, PlaceStatus::Connecting);
}

fn timed_out(action: &str) -> ClientError {
    ClientError::Io(io::Error::new(
        io::ErrorKind::TimedOut,
        format!("{action} timed out"),
    ))
}

pub(crate) fn connection_lost(error: &ClientError) -> bool {
    matches!(
        error,
        ClientError::Io(_) | ClientError::Quic(_) | ClientError::Closed
    )
}

async fn has_display(client: &mut Client) -> bool {
    matches!(
        client.request::<Display>(DisplayRequest::Doctor).await,
        Ok(DisplayResponse::Doctor(DoctorReport { ready: true, .. }))
    )
}

#[allow(clippy::too_many_arguments)]
async fn serve(
    place: PlaceId,
    connector: &Connector,
    mut client: Client,
    commands: &mut mpsc::Receiver<Command>,
    board: &Board,
    foreground: &mut sync_watch::Receiver<bool>,
    reconnect: &mut sync_watch::Receiver<()>,
    list_owned: &mut bool,
) -> Exit {
    loop {
        let result = if !*foreground.borrow() {
            tokio::select! {
                command = commands.recv() => match command {
                    Some(command) => match execute(place.clone(), command, &mut client, board, list_owned, reconnect).await {
                        Ok(result) => result,
                        Err(exit) => return exit,
                    },
                    None => return Exit::Closed,
                },
                changed = reconnect.changed() => return reconnect_exit(changed),
                changed = foreground.changed() => {
                    if changed.is_ok()
                        && *foreground.borrow()
                        && let Err(exit) = resume(place.clone(), &mut client, board, list_owned, connector.away()).await
                    {
                        return exit;
                    }
                    Ok(())
                }
            }
        } else {
            let interval = list_interval(board.has_working(place.clone()));
            tokio::select! {
                () = tokio::time::sleep(interval) => refresh(place.clone(), &mut client, board, list_owned).await,
                command = commands.recv() => match command {
                    Some(command) => match execute(place.clone(), command, &mut client, board, list_owned, reconnect).await {
                        Ok(result) => result,
                        Err(exit) => return exit,
                    },
                    None => return Exit::Closed,
                },
                changed = reconnect.changed() => return reconnect_exit(changed),
                changed = foreground.changed() => {
                    if changed.is_ok()
                        && *foreground.borrow()
                        && let Err(exit) = resume(place.clone(), &mut client, board, list_owned, connector.away()).await
                    {
                        return exit;
                    }
                    Ok(())
                }
            }
        };
        if let Err(error) = result {
            return Exit::Failed(error);
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Resume {
    Probe,
    Reconnect,
}

fn resume_plan(away: Option<Duration>) -> Resume {
    if away.is_some_and(|away| away >= QUIC_IDLE_TIMEOUT) {
        Resume::Reconnect
    } else {
        Resume::Probe
    }
}

async fn resume(
    place: PlaceId,
    client: &mut Client,
    board: &Board,
    list_owned: &mut bool,
    away: Option<Duration>,
) -> Result<(), Exit> {
    if resume_plan(away) == Resume::Reconnect {
        return Err(Exit::Reconnect);
    }
    match tokio::time::timeout(RESUME_PROBE_TIMEOUT, list(client, list_owned)).await {
        Ok(Ok(sessions)) => {
            board.set_sessions(place, sessions);
            Ok(())
        }
        Ok(Err(error)) if !connection_lost(&error) => Err(Exit::Failed(error)),
        _ => Err(Exit::Reconnect),
    }
}

async fn execute(
    place: PlaceId,
    command: Command,
    client: &mut Client,
    board: &Board,
    list_owned: &mut bool,
    reconnect: &mut sync_watch::Receiver<()>,
) -> Result<Result<(), ClientError>, Exit> {
    tokio::select! {
        result = tokio::time::timeout(COMMAND_TIMEOUT, run(place, command, client, board, list_owned)) => {
            Ok(result.unwrap_or_else(|_| Err(timed_out("the daemon request"))))
        }
        changed = reconnect.changed() => Err(reconnect_exit(changed)),
    }
}

fn reconnect_exit(changed: Result<(), sync_watch::error::RecvError>) -> Exit {
    if changed.is_ok() {
        Exit::Reconnect
    } else {
        Exit::Closed
    }
}

async fn probe(client: &mut Client, list_owned: &mut bool) -> Result<Vec<SessionDto>, ClientError> {
    tokio::time::timeout(PROBE_TIMEOUT, list(client, list_owned))
        .await
        .unwrap_or_else(|_| Err(timed_out("listing sessions")))
}

async fn list(client: &mut Client, list_owned: &mut bool) -> Result<Vec<SessionDto>, ClientError> {
    if !*list_owned {
        return list_sessions(client).await;
    }
    match client.request::<Session>(SessionRequest::ListOwned).await {
        Ok(SessionResponse::OwnedSessions(sessions)) => {
            Ok(sessions.into_iter().map(SessionDto::from).collect())
        }
        Ok(_) => Err(ClientError::UnexpectedFrame),
        Err(ClientError::Failure(RequestError::Malformed)) => {
            *list_owned = false;
            list_sessions(client).await
        }
        Err(error) => Err(error),
    }
}

async fn list_sessions(client: &mut Client) -> Result<Vec<SessionDto>, ClientError> {
    match client.request::<Session>(SessionRequest::List).await? {
        SessionResponse::Sessions(sessions) => {
            Ok(sessions.into_iter().map(SessionDto::from).collect())
        }
        _ => Err(ClientError::UnexpectedFrame),
    }
}

async fn refresh(
    place: PlaceId,
    client: &mut Client,
    board: &Board,
    list_owned: &mut bool,
) -> Result<(), ClientError> {
    let sessions = probe(client, list_owned).await?;
    board.set_sessions(place, sessions);
    Ok(())
}

async fn run(
    place: PlaceId,
    command: Command,
    client: &mut Client,
    board: &Board,
    list_owned: &mut bool,
) -> Result<(), ClientError> {
    match command {
        Command::Create { session, reply } => {
            let request = SessionRequest::Create {
                parent: session.parent,
                name: session.name,
                cwd: session.cwd,
                command: session.command,
            };
            request_then_refresh(
                place,
                client,
                board,
                list_owned,
                request,
                reply,
                |response| match response {
                    SessionResponse::Created(info) => Some(SessionDto::from(info)),
                    _ => None,
                },
            )
            .await
        }
        Command::Close { session, reply } => {
            let request = SessionRequest::Close {
                session,
                tree: true,
            };
            request_then_refresh(
                place,
                client,
                board,
                list_owned,
                request,
                reply,
                |response| matches!(response, SessionResponse::Closed(_)).then_some(()),
            )
            .await
        }
        Command::Rename {
            session,
            name,
            reply,
        } => {
            let request = SessionRequest::Rename { session, name };
            request_then_refresh(
                place,
                client,
                board,
                list_owned,
                request,
                reply,
                |response| (response == SessionResponse::Accepted).then_some(()),
            )
            .await
        }
        Command::Resize {
            session,
            cols,
            rows,
        } => {
            let request = SessionRequest::Resize {
                session,
                cols,
                rows,
            };
            match client.request::<Session>(request).await? {
                SessionResponse::Accepted => Ok(()),
                SessionResponse::Error(error) => {
                    eprintln!(
                        "resize of session {} refused: {}",
                        session.0,
                        describe(&error)
                    );
                    Ok(())
                }
                _ => Err(ClientError::UnexpectedFrame),
            }
        }
        Command::Takeover {
            session,
            cols,
            rows,
            reply,
        } => {
            let request = SessionRequest::Takeover {
                session,
                cols,
                rows,
            };
            request_then_refresh(
                place,
                client,
                board,
                list_owned,
                request,
                reply,
                |response| (response == SessionResponse::Accepted).then_some(()),
            )
            .await
        }
    }
}

async fn request_then_refresh<T>(
    place: PlaceId,
    client: &mut Client,
    board: &Board,
    list_owned: &mut bool,
    request: SessionRequest,
    reply: oneshot::Sender<Result<T, CommandError>>,
    read: impl FnOnce(SessionResponse) -> Option<T>,
) -> Result<(), ClientError> {
    match client.request::<Session>(request).await {
        Ok(response) => {
            let answer = match response {
                SessionResponse::Error(SessionError::NotFound(id)) => {
                    Err(CommandError::NotFound(id))
                }
                SessionResponse::Error(error) => Err(CommandError::Refused(describe(&error))),
                response => read(response).ok_or(CommandError::Unexpected),
            };
            let refreshed = refresh(place.clone(), client, board, list_owned).await;
            let _ = reply.send(answer);
            refreshed
        }
        Err(ClientError::Failure(RequestError::Refused(reason))) => {
            let _ = reply.send(Err(CommandError::Refused(reason)));
            Ok(())
        }
        Err(error) => {
            let _ = reply.send(Err(CommandError::NotConnected(place)));
            Err(error)
        }
    }
}

fn refuse_command(place: PlaceId, command: Command) {
    match command {
        Command::Create { reply, .. } => {
            let _ = reply.send(Err(CommandError::NotConnected(place)));
        }
        Command::Close { reply, .. }
        | Command::Rename { reply, .. }
        | Command::Takeover { reply, .. } => {
            let _ = reply.send(Err(CommandError::NotConnected(place)));
        }
        Command::Resize { .. } => {}
    }
}

async fn refuse_commands_until_foreground(
    place: PlaceId,
    commands: &mut mpsc::Receiver<Command>,
    foreground: &mut sync_watch::Receiver<bool>,
) -> bool {
    while !*foreground.borrow() {
        tokio::select! {
            changed = foreground.changed() => {
                if changed.is_err() {
                    return false;
                }
            }
            command = commands.recv() => match command {
                Some(command) => refuse_command(place.clone(), command),
                None => return false,
            },
        }
    }
    true
}

async fn refuse_commands_for_duration(
    place: PlaceId,
    commands: &mut mpsc::Receiver<Command>,
    delay: Duration,
    foreground: &mut sync_watch::Receiver<bool>,
) -> bool {
    if !*foreground.borrow() {
        return refuse_commands_until_foreground(place, commands, foreground).await;
    }
    let deadline = tokio::time::sleep(delay);
    tokio::pin!(deadline);
    loop {
        tokio::select! {
            () = &mut deadline => return true,
            changed = foreground.changed() => {
                if changed.is_err() {
                    return false;
                }
                if *foreground.borrow() {
                    return true;
                }
                return refuse_commands_until_foreground(place.clone(), commands, foreground).await;
            }
            command = commands.recv() => match command {
                Some(command) => refuse_command(place.clone(), command),
                None => return false,
            },
        }
    }
}

enum Wait {
    Closed,
    Retry,
    Reconnect,
}

impl From<bool> for Wait {
    fn from(active: bool) -> Self {
        if active { Self::Retry } else { Self::Closed }
    }
}

async fn refuse_commands_for(
    place: PlaceId,
    commands: &mut mpsc::Receiver<Command>,
    backoff: &mut Backoff,
    foreground: &mut sync_watch::Receiver<bool>,
    reconnect: &mut sync_watch::Receiver<()>,
) -> Wait {
    if !*foreground.borrow() {
        let active = refuse_commands_until_foreground(place, commands, foreground).await;
        backoff.reset();
        return Wait::from(active);
    }
    let deadline = tokio::time::sleep(backoff.next_delay());
    tokio::pin!(deadline);
    loop {
        tokio::select! {
            () = &mut deadline => return Wait::Retry,
            changed = reconnect.changed() => {
                return if changed.is_ok() { Wait::Reconnect } else { Wait::Closed };
            }
            changed = foreground.changed() => {
                if changed.is_err() {
                    return Wait::Closed;
                }
                if *foreground.borrow() {
                    backoff.reset();
                    return Wait::Retry;
                }
                let active =
                    refuse_commands_until_foreground(place.clone(), commands, foreground).await;
                backoff.reset();
                return Wait::from(active);
            }
            command = commands.recv() => match command {
                Some(command) => refuse_command(place.clone(), command),
                None => return Wait::Closed,
            },
        }
    }
}

pub(crate) fn describe(error: &SessionError) -> String {
    match error {
        SessionError::NotFound(id) => format!("session {} not found", id.0),
        SessionError::EmptyCommand => "the command is empty".to_owned(),
        SessionError::InvalidName => {
            "the name needs visible text, at most 128 characters and no control or direction characters".to_owned()
        }
        SessionError::InvalidSize { cols, rows } => format!("invalid terminal size {cols}x{rows}"),
        SessionError::Launch(reason) => format!("the session could not start: {reason}"),
        SessionError::Storage(reason) => {
            format!("the daemon could not store the session: {reason}")
        }
        SessionError::Interrupted(id) => format!("session {} is restarting, try again", id.0),
    }
}

fn status_after(error: &ClientError, was_connected: bool) -> PlaceStatus {
    match error {
        ClientError::Handshake(HandshakeError::VersionMismatch(mismatch)) => {
            PlaceStatus::Mismatch {
                client: mismatch.client,
                daemon: mismatch.daemon,
                update: update_for(mismatch.side_to_update()),
            }
        }
        ClientError::Failure(RequestError::FamilyVersionMismatch(mismatch))
            if mismatch.family == FamilyId::SESSION =>
        {
            PlaceStatus::Mismatch {
                client: mismatch.client,
                daemon: mismatch.daemon,
                update: update_for(mismatch.side_to_update()),
            }
        }
        ClientError::Failure(RequestError::UnsupportedFamily(FamilyId::SESSION)) => {
            PlaceStatus::Unsupported
        }
        _ if was_connected => PlaceStatus::Lost {
            reason: error.to_string(),
        },
        _ => PlaceStatus::Unreachable {
            reason: error.to_string(),
        },
    }
}

pub(crate) fn update_for(side: Side) -> Update {
    match side {
        Side::Client => Update::App,
        Side::Daemon => Update::Daemon,
    }
}

#[cfg(test)]
mod tests {
    use std::io;
    use std::time::Duration;

    use tokio::sync::watch as sync_watch;

    use mango_client::ClientError;
    use mango_protocol::{FamilyId, FamilyVersionMismatch, RequestError};

    use super::{
        Backoff, Board, Connector, MAX_RETRY, PlaceStatus, QUIC_IDLE_TIMEOUT, RETRY, Resume,
        Update, connection_lost, resume_plan, status_after, supervise, timed_out, wait_retry,
    };
    use crate::config::{PlaceId, Target};

    #[test]
    fn backoff_doubles_up_to_cap_and_resets() {
        let mut backoff = Backoff::default();
        assert_eq!(backoff.next_delay(), RETRY);
        assert_eq!(backoff.next_delay(), RETRY * 2);
        assert_eq!(backoff.next_delay(), RETRY * 4);
        assert_eq!(backoff.next_delay(), RETRY * 8);
        assert_eq!(backoff.next_delay(), RETRY * 16);
        assert_eq!(backoff.next_delay(), MAX_RETRY);
        assert_eq!(backoff.next_delay(), MAX_RETRY);
        backoff.reset();
        assert_eq!(backoff.next_delay(), RETRY);
    }

    #[tokio::test]
    async fn wait_retry_pauses_in_background_and_wakes_immediately_on_foreground() {
        let (tx, mut rx) = sync_watch::channel(false);
        let (_kick, mut reconnect) = sync_watch::channel(());
        let mut backoff = Backoff::default();
        let _ = backoff.next_delay();
        let _ = backoff.next_delay();

        let waiter = tokio::spawn(async move {
            let resumed = wait_retry(&mut backoff, &mut rx, &mut reconnect).await;
            (resumed, backoff.next_delay())
        });

        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!waiter.is_finished());

        tx.send_replace(true);
        let (resumed, next) = tokio::time::timeout(Duration::from_millis(200), waiter)
            .await
            .expect("wait_retry should wake immediately on foreground")
            .expect("waiter task succeeded");
        assert!(resumed);
        assert_eq!(next, RETRY);
    }

    #[tokio::test]
    async fn wait_retry_cuts_a_long_backoff_short_on_reconnect_and_resets_it() {
        let (_foreground, mut active) = sync_watch::channel(true);
        let (kick, mut reconnect) = sync_watch::channel(());
        let mut backoff = Backoff::default();
        while backoff.next_delay() < MAX_RETRY {}

        let waiter = tokio::spawn(async move {
            let resumed = wait_retry(&mut backoff, &mut active, &mut reconnect).await;
            (resumed, backoff.next_delay())
        });

        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!waiter.is_finished());

        kick.send_replace(());
        let (resumed, next) = tokio::time::timeout(Duration::from_millis(200), waiter)
            .await
            .expect("wait_retry should wake immediately on reconnect")
            .expect("waiter task succeeded");
        assert!(resumed);
        assert_eq!(next, RETRY);
    }

    #[tokio::test]
    async fn wait_retry_stops_when_the_place_is_gone() {
        let (_foreground, mut active) = sync_watch::channel(true);
        let (kick, mut reconnect) = sync_watch::channel(());
        let mut backoff = Backoff::default();
        while backoff.next_delay() < MAX_RETRY {}
        drop(kick);

        let resumed = tokio::time::timeout(
            Duration::from_millis(200),
            wait_retry(&mut backoff, &mut active, &mut reconnect),
        )
        .await
        .expect("wait_retry should return once the place is removed");
        assert!(!resumed);
    }

    #[cfg(desktop)]
    #[tokio::test]
    async fn foreground_resume_abandons_a_connect_stuck_on_a_dead_socket() {
        let dir = std::env::temp_dir().join(format!("mango-stuck-connect-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let socket = dir.join("dead.sock");
        let listener = tokio::net::UnixListener::bind(&socket).unwrap();
        let (accepted, mut attempts) = sync_watch::channel(0_usize);
        let holding = tokio::spawn(async move {
            let mut held = Vec::new();
            while let Ok((stream, _)) = listener.accept().await {
                held.push(stream);
                accepted.send_replace(held.len());
            }
        });
        let (foreground, active) = sync_watch::channel(true);
        let (_reconnect, reconnects) = sync_watch::channel(());
        let (updating, updates) = sync_watch::channel(None);
        let (_commands, queued) = tokio::sync::mpsc::channel(1);
        let connector = Connector {
            target: Target::Unix(socket),
            gate: std::sync::Arc::new(tokio::sync::Semaphore::new(1)),
            quic: std::sync::Arc::default(),
            foreground: active,
            backgrounded_at: std::sync::Arc::default(),
            reconnect: reconnects,
            updating: updates,
        };
        let board = Board {
            snapshots: std::sync::Arc::default(),
            warnings: std::sync::Arc::default(),
            order: std::sync::Arc::default(),
            publish: std::sync::Arc::new(|_: &_| {}),
        };
        let supervising = tokio::spawn(supervise(
            PlaceId::local(),
            connector,
            queued,
            board,
            updating,
        ));
        let attempted = |count: usize| {
            let mut attempts = attempts.clone();
            async move {
                tokio::time::timeout(
                    Duration::from_secs(5),
                    attempts.wait_for(|seen| *seen >= count),
                )
                .await
                .expect("no new connection attempt")
                .unwrap();
            }
        };
        attempted(1).await;

        foreground.send_replace(false);
        foreground.send_replace(true);

        attempted(2).await;
        assert_eq!(*attempts.borrow_and_update(), 2);
        supervising.abort();
        holding.abort();
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn resume_probes_a_short_trip_and_reconnects_after_the_quic_idle_timeout() {
        assert_eq!(resume_plan(None), Resume::Probe);
        assert_eq!(resume_plan(Some(Duration::from_secs(2))), Resume::Probe);
        assert_eq!(
            resume_plan(Some(QUIC_IDLE_TIMEOUT - Duration::from_millis(1))),
            Resume::Probe
        );
        assert_eq!(resume_plan(Some(QUIC_IDLE_TIMEOUT)), Resume::Reconnect);
        assert_eq!(
            resume_plan(Some(Duration::from_secs(60 * 60))),
            Resume::Reconnect
        );
    }

    #[test]
    fn a_dropped_connection_is_told_apart_from_a_refused_request() {
        assert!(connection_lost(&timed_out("listing sessions")));
        assert!(connection_lost(&ClientError::Io(io::Error::from(
            io::ErrorKind::ConnectionReset
        ))));
        assert!(connection_lost(&ClientError::Closed));
        assert!(!connection_lost(&ClientError::UnexpectedFrame));
        assert!(!connection_lost(&ClientError::Failure(
            RequestError::Malformed
        )));
    }

    #[test]
    fn status_after_only_marks_mismatch_for_session_family_not_secondary_families() {
        let session_mismatch =
            ClientError::Failure(RequestError::FamilyVersionMismatch(FamilyVersionMismatch {
                family: FamilyId::SESSION,
                client: 2,
                daemon: 1,
            }));
        assert_eq!(
            status_after(&session_mismatch, true),
            PlaceStatus::Mismatch {
                client: 2,
                daemon: 1,
                update: Update::Daemon,
            }
        );

        let bots_mismatch =
            ClientError::Failure(RequestError::FamilyVersionMismatch(FamilyVersionMismatch {
                family: FamilyId::BOTS,
                client: 2,
                daemon: 1,
            }));
        assert!(matches!(
            status_after(&bots_mismatch, true),
            PlaceStatus::Lost { .. }
        ));
    }
}
