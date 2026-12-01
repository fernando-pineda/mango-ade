use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use mango_client::{Client, ClientError};
use mango_display::family::{Display, DisplayError, DisplayRequest, DisplayResponse, DoctorReport};
use mango_protocol::session::{
    AgentState, Session, SessionError, SessionId, SessionInfo, SessionRequest, SessionResponse,
};
use mango_protocol::{FamilyId, HandshakeError, RequestError, Side};
use serde::Serialize;
use tokio::sync::{Semaphore, mpsc, oneshot};
use tokio::task::JoinHandle;

use crate::attach::Attachments;
use crate::bots::{self, PublishBotReport};
use crate::config::{self, ConfigError, PlaceConfig, PlaceId, Target, UsageCommand};
use crate::input::{self, InputChunk};
use crate::watch::{self, PublishSplit};

pub const RETRY: Duration = Duration::from_secs(1);
const LIST_INTERVAL: Duration = Duration::from_secs(1);
const COMMAND_QUEUE: usize = 64;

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
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaceSnapshot {
    pub place: PlaceId,
    pub label: String,
    pub status: PlaceStatus,
    pub sessions: Vec<SessionDto>,
}

pub type Publish = Arc<dyn Fn(&PlaceSnapshot) + Send + Sync>;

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
    gate: Arc<Semaphore>,
}

impl Connector {
    pub async fn connect(&self) -> Result<Client, ClientError> {
        let _turn = self
            .gate
            .acquire()
            .await
            .expect("connector gate is never closed");
        self.target.connect().await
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
    commands: mpsc::Sender<Command>,
    input: mpsc::Sender<InputChunk>,
}

struct Running {
    place: Arc<Place>,
    tasks: [JoinHandle<()>; 4],
}

pub struct Places {
    live: Mutex<HashMap<PlaceId, Running>>,
    board: Board,
    publish_split: PublishSplit,
    publish_bot_report: PublishBotReport,
    config_writes: tokio::sync::Mutex<()>,
}

impl Places {
    pub fn start(
        configs: Vec<PlaceConfig>,
        publish: Publish,
        publish_split: PublishSplit,
        publish_bot_report: PublishBotReport,
    ) -> Self {
        let places = Self {
            live: Mutex::default(),
            board: Board {
                snapshots: Arc::default(),
                publish,
            },
            publish_split,
            publish_bot_report,
            config_writes: tokio::sync::Mutex::new(()),
        };
        for config in configs {
            places.install(config);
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

    pub(crate) async fn replace(&self, config: PlaceConfig, attachments: &Attachments) {
        let replaced = self.lock().remove(&config.id);
        if let Some(replaced) = replaced {
            for task in &replaced.tasks {
                task.abort();
            }
            for task in replaced.tasks {
                let _ = task.await;
            }
        }
        attachments.end_place(config.id).await;
        self.install(config);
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

    fn install(&self, config: PlaceConfig) {
        let target = match config.target {
            Ok(target) => target,
            Err(reason) => {
                self.board
                    .insert(config.id, config.label, PlaceStatus::Invalid { reason });
                return;
            }
        };
        self.board
            .insert(config.id, config.label, PlaceStatus::Connecting);
        let connector = Connector {
            target,
            gate: Arc::new(Semaphore::new(1)),
        };
        let (commands, queued) = mpsc::channel(COMMAND_QUEUE);
        let (input, delivering) = input::start(connector.clone());
        let supervising = tokio::spawn(supervise(
            config.id,
            connector.clone(),
            queued,
            self.board.clone(),
        ));
        let board = self.board.clone();
        let place_id = config.id;
        let publish_mobile_viewing: watch::PublishMobileViewing =
            Arc::new(move |session, viewing| {
                board.set_mobile_viewing(place_id, session, viewing);
            });
        let watching = watch::start(
            config.id,
            connector.clone(),
            self.publish_split.clone(),
            publish_mobile_viewing,
        );
        let watching_reports = bots::watch_reports(
            config.id,
            connector.clone(),
            self.publish_bot_report.clone(),
        );
        let place = Arc::new(Place {
            connector,
            commands,
            input,
        });
        self.lock().insert(
            config.id,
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
        let mut snapshots: Vec<PlaceSnapshot> = self.board.lock().values().cloned().collect();
        snapshots.sort_by_key(|snapshot| snapshot.place != PlaceId::Host);
        snapshots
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
        self.send(place, Command::Create { session, reply }).await?;
        replied
            .await
            .map_err(|_| CommandError::NotConnected(place))?
    }

    pub async fn close(&self, place: PlaceId, session: SessionId) -> Result<(), CommandError> {
        let (reply, replied) = oneshot::channel();
        self.send(place, Command::Close { session, reply }).await?;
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
            place,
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
            place,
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
        self.place(place)?
            .input
            .send(InputChunk { session, bytes })
            .await
            .map_err(|_| CommandError::NotConnected(place))
    }

    async fn send(&self, place: PlaceId, command: Command) -> Result<(), CommandError> {
        self.place(place)?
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
    publish: Publish,
}

impl Board {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<PlaceId, PlaceSnapshot>> {
        self.snapshots
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    fn insert(&self, place: PlaceId, label: String, status: PlaceStatus) {
        let snapshot = PlaceSnapshot {
            place,
            label,
            status,
            sessions: Vec::new(),
        };
        self.lock().insert(place, snapshot.clone());
        (self.publish)(&snapshot);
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

    fn set_status(&self, place: PlaceId, status: PlaceStatus) {
        self.update(place, |snapshot| snapshot.status = status);
    }

    fn set_sessions(&self, place: PlaceId, sessions: Vec<SessionDto>) {
        self.update(place, |snapshot| snapshot.sessions = sessions);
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
}

enum Exit {
    Closed,
    Failed(ClientError),
}

async fn supervise(
    place: PlaceId,
    connector: Connector,
    mut commands: mpsc::Receiver<Command>,
    board: Board,
) {
    let mut was_connected = false;
    loop {
        let error = match connector.connect().await {
            Ok(mut client) => match list(&mut client).await {
                Ok(sessions) => {
                    was_connected = true;
                    let daemon_version = client.welcome().daemon_version.clone();
                    let display = has_display(&mut client).await;
                    board.update(place, |snapshot| {
                        snapshot.status = PlaceStatus::Connected {
                            daemon_version,
                            display,
                        };
                        snapshot.sessions = sessions;
                    });
                    match serve(place, client, &mut commands, &board).await {
                        Exit::Closed => return,
                        Exit::Failed(error) => error,
                    }
                }
                Err(error) => error,
            },
            Err(error) => error,
        };
        board.set_status(place, status_after(&error, was_connected));
        if !refuse_commands_for(place, &mut commands, RETRY).await {
            return;
        }
    }
}

async fn has_display(client: &mut Client) -> bool {
    matches!(
        client.request::<Display>(DisplayRequest::Doctor).await,
        Ok(DisplayResponse::Doctor(DoctorReport { ready: true, .. }))
    )
}

async fn serve(
    place: PlaceId,
    mut client: Client,
    commands: &mut mpsc::Receiver<Command>,
    board: &Board,
) -> Exit {
    let mut poll =
        tokio::time::interval_at(tokio::time::Instant::now() + LIST_INTERVAL, LIST_INTERVAL);
    poll.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        let result = tokio::select! {
            _ = poll.tick() => refresh(place, &mut client, board).await,
            command = commands.recv() => match command {
                Some(command) => run(place, command, &mut client, board).await,
                None => return Exit::Closed,
            },
        };
        if let Err(error) = result {
            return Exit::Failed(error);
        }
    }
}

async fn list(client: &mut Client) -> Result<Vec<SessionDto>, ClientError> {
    match client.request::<Session>(SessionRequest::List).await? {
        SessionResponse::Sessions(sessions) => {
            Ok(sessions.into_iter().map(SessionDto::from).collect())
        }
        _ => Err(ClientError::UnexpectedFrame),
    }
}

async fn refresh(place: PlaceId, client: &mut Client, board: &Board) -> Result<(), ClientError> {
    let sessions = list(client).await?;
    board.set_sessions(place, sessions);
    Ok(())
}

async fn run(
    place: PlaceId,
    command: Command,
    client: &mut Client,
    board: &Board,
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
            request_then_refresh(place, client, board, request, reply, |response| {
                matches!(response, SessionResponse::Closed(_)).then_some(())
            })
            .await
        }
        Command::Rename {
            session,
            name,
            reply,
        } => {
            let request = SessionRequest::Rename { session, name };
            request_then_refresh(place, client, board, request, reply, |response| {
                (response == SessionResponse::Accepted).then_some(())
            })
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
            request_then_refresh(place, client, board, request, reply, |response| {
                (response == SessionResponse::Accepted).then_some(())
            })
            .await
        }
    }
}

async fn request_then_refresh<T>(
    place: PlaceId,
    client: &mut Client,
    board: &Board,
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
            let refreshed = refresh(place, client, board).await;
            let _ = reply.send(answer);
            refreshed
        }
        Err(error) => {
            let _ = reply.send(Err(CommandError::NotConnected(place)));
            Err(error)
        }
    }
}

async fn refuse_commands_for(
    place: PlaceId,
    commands: &mut mpsc::Receiver<Command>,
    wait: Duration,
) -> bool {
    let deadline = tokio::time::sleep(wait);
    tokio::pin!(deadline);
    loop {
        tokio::select! {
            () = &mut deadline => return true,
            command = commands.recv() => match command {
                Some(Command::Create { reply, .. }) => {
                    let _ = reply.send(Err(CommandError::NotConnected(place)));
                }
                Some(
                    Command::Close { reply, .. }
                    | Command::Rename { reply, .. }
                    | Command::Takeover { reply, .. },
                ) => {
                    let _ = reply.send(Err(CommandError::NotConnected(place)));
                }
                Some(Command::Resize { .. }) => {}
                None => return false,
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
        ClientError::Failure(RequestError::FamilyVersionMismatch(mismatch)) => {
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

fn update_for(side: Side) -> Update {
    match side {
        Side::Client => Update::App,
        Side::Daemon => Update::Daemon,
    }
}
