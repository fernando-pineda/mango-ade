use std::collections::HashMap;
use std::ffi::OsString;
use std::fs::DirBuilder;
use std::io;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::Duration;

use futures_util::future::join_all;
use mango_daemon::{BOT_TOOLS_ONLY, Caller, EventSink, Evidence, Service};
use mango_protocol::bots::{BlockingPrompt, BotId, Key, KeysSent, PromptKind};
use mango_protocol::session::{
    AgentState, OwnedSession, ReportedStatus, Session, SessionError, SessionEvent, SessionId,
    SessionInfo, SessionKey, SessionRequest, SessionResponse, SplitDirection, TimelineEvent,
};
use rustix::process::Signal;
use tokio::sync::{broadcast, mpsc, oneshot};

use crate::clock::now_ms;
use crate::detection::{Detected, combined, read_detected};
use crate::dir::SessionDir;
use crate::foreground::read_program;
use crate::gh_account::{self, GH_USER_VARIABLE};
use crate::holder::BOT_VARIABLE;
use crate::identity::{self, Holders, Known, key_of, new_key};
use crate::launch::{HolderCommand, LaunchError, launch};
use crate::launch_alias::{Launch, LaunchAliases};
use crate::live::{ConnectError, Connection, Live, Pending, Supervisor, connect};
use crate::login_env::{Env, LoginEnv};
use crate::prompt_gate::{self, InteractivePrompt};
use crate::scrollback::read_range;
use crate::store::{LaunchEnv, NewSession, Store, StoreError, StoredSession};
use crate::trust;
use crate::wire::{HolderSpec, PASTE_WIRE, ToHolder, read_spec};

const DEFAULT_COLS: u16 = 80;
const DEFAULT_ROWS: u16 = 24;
const MAX_SIZE: u16 = 1000;
const CLOSE_TIMEOUT: Duration = Duration::from_secs(5);
const GH_ACCOUNT_TIMEOUT: Duration = Duration::from_secs(10);
const KEY_SETTLE: Duration = Duration::from_millis(250);
const SPLIT_QUEUE: usize = 64;
const CONNECT_RETRY: Duration = Duration::from_secs(1);
const STARTUP_READY_TIMEOUT: Duration = Duration::from_secs(8);
const STARTUP_QUIET: Duration = Duration::from_millis(400);
const PASTE_WRITE_TIMEOUT: Duration = Duration::from_secs(5);
const PASTE_SETTLE: Duration = Duration::from_millis(300);
const POST_ENTER_CHECK: Duration = Duration::from_millis(250);
const PROMPT_SCAN_LINES: u32 = 25;
const WAITING_READ_TIMEOUT: Duration = Duration::from_secs(1);
const AGENT_PROGRAMS: &[&str] = &[
    "agent",
    "agy",
    "aider",
    "amp",
    "claude",
    "cline",
    "codex",
    "copilot",
    "crush",
    "cursor",
    "cursor-agent",
    "droid",
    "gemini",
    "goose",
    "kiro",
    "kiro-cli",
    "opencode",
    "prime-agent",
    "qwen",
    "vibe",
];

#[derive(Debug, Clone)]
pub struct SessionConfig {
    pub state_dir: PathBuf,
    pub daemon_socket: PathBuf,
    pub holder: HolderCommand,
    pub bin_dir: Option<PathBuf>,
    pub login_shell: Option<PathBuf>,
    pub config_file: PathBuf,
    pub lifecycle: mpsc::UnboundedSender<Lifecycle>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionStatusChange {
    pub session: SessionId,
    pub parent: Option<SessionId>,
    pub name: String,
    pub cwd: String,
    pub status: ReportedStatus,
    pub mobile_viewing: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Lifecycle {
    AgentCreated(SessionId),
    StatusChanged(SessionStatusChange),
    Ended(SessionId),
}

#[derive(Debug, thiserror::Error)]
pub enum SessionServiceError {
    #[error("cannot prepare the session state directory {path}: {source}")]
    StateDir { path: PathBuf, source: io::Error },
    #[error("cannot open the session database: {0}")]
    Store(String),
}

#[derive(Clone)]
pub struct SessionService(Arc<Shared>);

#[derive(Default)]
struct Ownership {
    bot: Option<BotId>,
    gh_user: Option<String>,
    env: LaunchEnv,
}

struct Shared {
    config: SessionConfig,
    login_env: LoginEnv,
    store: Store,
    live: Mutex<HashMap<SessionId, Arc<Live>>>,
    ended_roots: Mutex<HashMap<u32, SessionId>>,
    watch: broadcast::Sender<SessionEvent>,
    terminal_of: OnceLock<TerminalLookup>,
}

type TerminalLookup = Box<dyn Fn(SessionId) -> Option<BotId> + Send + Sync>;

impl SessionService {
    pub async fn start(config: SessionConfig) -> Result<Self, SessionServiceError> {
        let sessions = config.state_dir.join("sessions");
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&sessions)
            .map_err(|source| SessionServiceError::StateDir {
                path: sessions,
                source,
            })?;
        let store = Store::open(&config.state_dir.join("sessions.db"))
            .map_err(|error| SessionServiceError::Store(error.to_string()))?;
        let stored = store
            .all()
            .map_err(|error| SessionServiceError::Store(error.to_string()))?;
        let login_env = LoginEnv::start(config.login_shell.clone(), &config.state_dir);
        let shared = Arc::new(Shared {
            config,
            login_env,
            store,
            live: Mutex::new(HashMap::new()),
            ended_roots: Mutex::new(HashMap::new()),
            watch: broadcast::channel(SPLIT_QUEUE).0,
            terminal_of: OnceLock::new(),
        });
        for session in stored {
            shared.restore(&session).await;
        }
        Ok(Self(shared))
    }

    pub fn set_terminal_lookup(
        &self,
        lookup: impl Fn(SessionId) -> Option<BotId> + Send + Sync + 'static,
    ) {
        assert!(
            self.0.terminal_of.set(Box::new(lookup)).is_ok(),
            "the bot terminal lookup is set once"
        );
    }

    pub async fn session_path(&self) -> Option<String> {
        self.0.session_path().await
    }

    pub async fn login_env(&self) -> Vec<(String, String)> {
        self.0.login_env.for_launch().await
    }

    pub async fn read_login_env_again(&self) -> Vec<(String, String)> {
        self.0.login_env.read_again().await
    }

    pub fn contains(&self, session: SessionId) -> bool {
        self.0
            .sessions()
            .get(&session)
            .is_some_and(|live| !live.is_closing())
    }

    pub fn is_listed(&self, session: SessionId) -> bool {
        self.0.is_listed(session)
    }

    pub fn record(&self, session: SessionId, event: TimelineEvent) {
        if !self.0.is_listed(session) {
            return;
        }
        if let Err(error) = self.0.store.append_timeline(session, now_ms(), &event) {
            eprintln!(
                "cannot record on the timeline of session {}: {error}",
                session.0
            );
        }
    }

    pub fn notify_browser_opened(&self, session: SessionId) {
        if !self.0.is_listed(session) {
            return;
        }
        let _ = self.0.watch.send(SessionEvent::BrowserOpened { session });
    }

    pub fn examine(&self, pid: u32) -> Evidence {
        self.0.examine(pid)
    }

    pub fn session_with_key(&self, key: &SessionKey) -> Option<SessionId> {
        self.0.session_with_key(key)
    }

    pub fn infos(&self) -> Result<Vec<OwnedSession>, SessionError> {
        self.0.list_owned()
    }

    pub async fn last_lines(&self, session: SessionId, last: u32) -> Result<String, SessionError> {
        self.0.read(session, last).await
    }

    pub async fn create_worker(
        &self,
        bot: BotId,
        name: String,
        cwd: Option<String>,
        command: Vec<String>,
        gh_user: Option<String>,
        env: LaunchEnv,
    ) -> Result<SessionInfo, SessionError> {
        self.0
            .create_session(
                None,
                name,
                cwd,
                command,
                Ownership {
                    bot: Some(bot),
                    gh_user,
                    env,
                },
            )
            .await
    }

    pub fn rename_worker(&self, session: SessionId, name: &str) -> Result<(), SessionError> {
        self.0.rename(session, name).map(|_| ())
    }

    pub async fn close_session(
        &self,
        session: SessionId,
        tree: bool,
    ) -> Result<Vec<SessionId>, SessionError> {
        self.0.close_session(session, tree).await
    }

    pub async fn paste_and_enter(
        &self,
        session: SessionId,
        text: String,
    ) -> Result<(), PasteError> {
        let live = self.0.session(session)?;
        let stored = self.0.store.get(session).map_err(SessionError::from)?;
        let has_reported_status = stored.as_ref().is_some_and(|item| item.status.is_some());
        let harness = harness(&live, stored.as_ref());
        if !has_reported_status && harness.is_none() {
            return Err(PasteError::NotReporting);
        }
        if live.wire() < PASTE_WIRE {
            return Err(PasteError::Outdated);
        }
        live.wait_until_prompt_ready(has_reported_status, STARTUP_READY_TIMEOUT, STARTUP_QUIET)
            .await?;
        if let Ok(before) = self.0.read(session, PROMPT_SCAN_LINES).await
            && let Some(blocked) = prompt_gate::detect(&before)
        {
            live.reset_prompt_ready();
            return Err(PasteError::BlockedByPrompt(blocking(harness, blocked)));
        }
        let pasted_text = text.clone();
        let (reply, queued) = oneshot::channel();
        live.request(|id| ToHolder::Paste { id, text }, Pending::Pasted(reply))
            .await
            .map_err(|_| SessionError::Interrupted(session))?;
        let written = tokio::time::timeout(PASTE_WRITE_TIMEOUT, queued)
            .await
            .map_err(|_| PasteError::NotReading)?
            .map_err(|_| SessionError::Interrupted(session))?;
        if !written {
            return Err(PasteError::NotReading);
        }
        tokio::time::sleep(PASTE_SETTLE).await;
        self.0
            .forward(session, ToHolder::Input(b"\r".to_vec()))
            .await?;
        tokio::time::sleep(POST_ENTER_CHECK).await;
        if let Ok(after) = self.0.read(session, PROMPT_SCAN_LINES).await
            && let Some(blocked) = prompt_gate::detect_excluding(&after, Some(&pasted_text))
        {
            live.reset_prompt_ready();
            return Err(PasteError::BlockedByPrompt(blocking(harness, blocked)));
        }
        Ok(())
    }

    pub async fn send_keys(
        &self,
        session: SessionId,
        keys: &[Key],
        may_answer: &[PromptKind],
    ) -> Result<KeysSent, KeysError> {
        let live = self.0.session(session)?;
        let stored = self.0.store.get(session).map_err(SessionError::from)?;
        let harness = harness(&live, stored.as_ref());
        let showing = self.showing(session).await?;
        if let Some(prompt) = showing.clone()
            && !may_answer.contains(&prompt.kind)
        {
            return Err(KeysError::NotAllowed(blocking(harness, prompt)));
        }
        let sent = self.press(session, keys, &showing).await?;
        if showing.is_some() {
            live.reset_prompt_ready();
        }
        Ok(KeysSent {
            sent,
            answered: showing.map(|prompt| prompt.kind),
            prompt: self
                .showing(session)
                .await?
                .map(|prompt| blocking(harness, prompt)),
        })
    }

    pub async fn accept_trust(
        &self,
        session: SessionId,
    ) -> Result<Option<BlockingPrompt>, TrustError> {
        let live = self.0.session(session)?;
        let stored = self
            .0
            .store
            .get(session)
            .map_err(SessionError::from)?
            .ok_or(SessionError::NotFound(session))?;
        let Some(harness) = harness(&live, Some(&stored)) else {
            return Ok(None);
        };
        if let Some(reason) = trust::refusal(&stored.cwd) {
            return Err(TrustError::Skipped(reason));
        }
        live.wait_until_prompt_ready(false, STARTUP_READY_TIMEOUT, STARTUP_QUIET)
            .await?;
        let screen = self.0.read(session, PROMPT_SCAN_LINES).await?;
        let Some(prompt) =
            prompt_gate::detect(&screen).filter(|prompt| prompt.kind == PromptKind::Trust)
        else {
            return Ok(None);
        };
        if !trust::names(&screen, &stored.cwd) {
            return Err(TrustError::Skipped(
                "the trust prompt does not name the worker's folder".to_owned(),
            ));
        }
        let Some(keys) = trust::accept_keys(&prompt.options) else {
            return Err(TrustError::Skipped(
                "the trust prompt has no single yes and no option to choose from".to_owned(),
            ));
        };
        let sent = self.press(session, &keys, &Some(prompt.clone())).await?;
        live.reset_prompt_ready();
        if sent as usize != keys.len() {
            return Err(TrustError::Skipped(
                "the trust prompt changed before it was accepted".to_owned(),
            ));
        }
        eprintln!(
            "accepted the workspace trust prompt of session {} ({harness}) in {} with {keys:?}",
            session.0,
            stored.cwd.display()
        );
        Ok(Some(blocking(Some(harness), prompt)))
    }

    async fn press(
        &self,
        session: SessionId,
        keys: &[Key],
        showing: &Option<InteractivePrompt>,
    ) -> Result<u32, SessionError> {
        let menu = |prompt: &Option<InteractivePrompt>| {
            prompt.as_ref().map(|prompt| {
                let labels: Vec<String> = prompt
                    .options
                    .iter()
                    .map(|option| option.label.clone())
                    .collect();
                (prompt.kind, labels)
            })
        };
        let mut sent = 0;
        for key in keys {
            if menu(&self.showing(session).await?) != menu(showing) {
                break;
            }
            self.0
                .forward(session, ToHolder::Input(key.bytes()))
                .await?;
            sent += 1;
            tokio::time::sleep(KEY_SETTLE).await;
            if showing.is_some() && !key.moves_selection() {
                break;
            }
        }
        Ok(sent)
    }

    async fn showing(&self, session: SessionId) -> Result<Option<InteractivePrompt>, SessionError> {
        Ok(prompt_gate::detect(
            &self.0.read(session, PROMPT_SCAN_LINES).await?,
        ))
    }

    pub async fn blocking_prompt(
        &self,
        session: SessionId,
    ) -> Result<Option<BlockingPrompt>, SessionError> {
        let live = self.0.session(session)?;
        let stored = self.0.store.get(session)?;
        Ok(self
            .showing(session)
            .await?
            .map(|prompt| blocking(harness(&live, stored.as_ref()), prompt)))
    }

    pub fn subtree(&self, session: SessionId) -> Result<Vec<SessionId>, SessionError> {
        if !self.contains(session) {
            return Ok(Vec::new());
        }
        let ids = subtree(&self.0.store.all()?, session);
        Ok(ids.into_iter().filter(|id| self.contains(*id)).collect())
    }
}

impl Service for SessionService {
    type Family = Session;

    async fn handle(&self, request: SessionRequest, events: EventSink<Session>) -> SessionResponse {
        let shared = &self.0;
        let outcome = match request {
            SessionRequest::Create {
                parent,
                name,
                cwd,
                command,
            } => shared.create(parent, name, cwd, command).await,
            SessionRequest::List => shared.list().map(SessionResponse::Sessions),
            SessionRequest::ListOwned => shared.list_owned().map(SessionResponse::OwnedSessions),
            SessionRequest::Close { session, tree } => shared.close(session, tree).await,
            SessionRequest::Rename { session, name } => shared.rename(session, &name),
            SessionRequest::Attach {
                session,
                cols,
                rows,
                mobile,
            } => shared.attach(session, cols, rows, mobile, events).await,
            SessionRequest::Takeover {
                session,
                cols,
                rows,
            } => shared.takeover(session, cols, rows).await,
            SessionRequest::Input { session, bytes } => {
                shared.forward(session, ToHolder::Input(bytes)).await
            }
            SessionRequest::Resize {
                session,
                cols,
                rows,
            } => shared.resize(session, cols, rows).await,
            SessionRequest::Status {
                session,
                state,
                text,
            } => shared.status(session, ReportedStatus { state, text }),
            SessionRequest::Read { session, last } => {
                shared.read(session, last).await.map(SessionResponse::Text)
            }
            SessionRequest::Scrollback {
                session,
                start,
                len,
            } => shared.scrollback(session, start, len).await,
            SessionRequest::Watch => Ok(shared.watch(events)),
            SessionRequest::Layout {
                origin,
                session,
                direction,
            } => shared.layout(origin, session, direction),
            SessionRequest::Timeline { session, last } => shared.timeline(session, last),
            SessionRequest::Providers => Ok(SessionResponse::Providers(shared.providers().await)),
        };
        outcome.unwrap_or_else(SessionResponse::Error)
    }

    fn authorize(&self, caller: Caller, request: &SessionRequest) -> Result<(), String> {
        match request {
            SessionRequest::Create {
                parent: Some(parent),
                ..
            } => self.0.refuse_parent(caller, *parent)?,
            SessionRequest::Layout { origin, .. } => self.0.refuse_origin(*origin)?,
            _ => {}
        }
        match caller {
            Caller::Owner => Ok(()),
            Caller::Session(session) => self.0.session_may(session, request),
            Caller::Bot(_) => Err(BOT_TOOLS_ONLY.to_owned()),
        }
    }
}

impl From<StoreError> for SessionError {
    fn from(error: StoreError) -> Self {
        SessionError::Storage(error.to_string())
    }
}

impl From<LaunchError> for SessionError {
    fn from(error: LaunchError) -> Self {
        SessionError::Launch(error.to_string())
    }
}

type Outcome = Result<SessionResponse, SessionError>;

#[derive(Debug)]
pub enum PasteError {
    Session(SessionError),
    NotReporting,
    Outdated,
    NotReading,
    BlockedByPrompt(BlockingPrompt),
}

#[derive(Debug)]
pub enum TrustError {
    Session(SessionError),
    Skipped(String),
}

impl From<SessionError> for TrustError {
    fn from(error: SessionError) -> Self {
        Self::Session(error)
    }
}

#[derive(Debug)]
pub enum KeysError {
    Session(SessionError),
    NotAllowed(BlockingPrompt),
}

impl From<SessionError> for KeysError {
    fn from(error: SessionError) -> Self {
        Self::Session(error)
    }
}

impl From<SessionError> for PasteError {
    fn from(error: SessionError) -> Self {
        Self::Session(error)
    }
}

impl Shared {
    async fn providers(&self) -> Vec<mango_protocol::session::AgentProviderInfo> {
        let env = self.login_env.for_launch().await;
        crate::providers::detect(&env)
    }

    fn sessions(&self) -> MutexGuard<'_, HashMap<SessionId, Arc<Live>>> {
        self.live.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn ended_roots(&self) -> MutexGuard<'_, HashMap<u32, SessionId>> {
        self.ended_roots
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    fn unregister(&self, id: SessionId) {
        let removed = self.sessions().remove(&id);
        if let Some(live) = removed {
            self.ended_roots().insert(live.pid(), id);
        }
    }

    fn session(&self, id: SessionId) -> Result<Arc<Live>, SessionError> {
        self.sessions()
            .get(&id)
            .cloned()
            .ok_or(SessionError::NotFound(id))
    }

    fn session_may(&self, caller: SessionId, request: &SessionRequest) -> Result<(), String> {
        match request {
            SessionRequest::Create {
                parent: Some(parent),
                ..
            } => self.require_tree(caller, *parent),
            SessionRequest::Create { parent: None, .. } => Err(format!(
                "session {} may create sessions only under itself or its descendants",
                caller.0
            )),
            SessionRequest::Close { session, .. }
            | SessionRequest::Rename { session, .. }
            | SessionRequest::Attach { session, .. }
            | SessionRequest::Takeover { session, .. }
            | SessionRequest::Input { session, .. }
            | SessionRequest::Resize { session, .. } => self.require_tree(caller, *session),
            SessionRequest::Status { session, .. } if *session != caller => Err(format!(
                "session {} may report status only for itself",
                caller.0
            )),
            SessionRequest::Layout { origin, .. } if *origin != caller => Err(format!(
                "session {} may arrange the view only from itself",
                caller.0
            )),
            SessionRequest::Layout { session, .. } => self.require_tree(caller, *session),
            SessionRequest::Status { .. }
            | SessionRequest::List
            | SessionRequest::ListOwned
            | SessionRequest::Read { .. }
            | SessionRequest::Scrollback { .. }
            | SessionRequest::Timeline { .. }
            | SessionRequest::Providers
            | SessionRequest::Watch => Ok(()),
        }
    }

    pub(crate) fn examine(&self, pid: u32) -> Evidence {
        let listed = match self.store.all() {
            Ok(stored) => stored.into_iter().map(|session| session.id).collect(),
            Err(error) => {
                return Evidence::Unproven(format!("cannot read the sessions: {error}"));
            }
        };
        let known = Known {
            roots: self
                .sessions()
                .values()
                .map(|live| (live.pid(), live.id))
                .collect(),
            ended_roots: self.ended_roots().clone(),
            listed,
            holders: Holders {
                command: &self.config.holder,
                sessions_dir: self.config.state_dir.join("sessions"),
            },
        };
        identity::examine(pid, &known)
    }

    pub(crate) fn session_with_key(&self, key: &SessionKey) -> Option<SessionId> {
        let stored = match self.store.all() {
            Ok(stored) => stored,
            Err(error) => {
                eprintln!("cannot read the sessions to match a session key: {error}");
                return None;
            }
        };
        stored.into_iter().map(|session| session.id).find(|id| {
            read_spec(&self.session_dir(*id)).is_ok_and(|spec| key_of(&spec).as_ref() == Some(key))
        })
    }

    fn terminal_bot(&self, session: SessionId) -> Option<BotId> {
        self.terminal_of.get().and_then(|lookup| lookup(session))
    }

    fn worker_of(&self, session: SessionId) -> Result<Option<(SessionId, BotId)>, String> {
        let stored = self
            .store
            .get(session)
            .map_err(|error| format!("cannot read session {}: {error}", session.0))?;
        Ok(stored
            .and_then(|stored| stored.owner_bot)
            .map(|bot| (session, bot)))
    }

    fn refuse_parent(&self, caller: Caller, parent: SessionId) -> Result<(), String> {
        let mut worker = self.worker_of(parent)?;
        if let (None, Caller::Session(asking)) = (worker, caller) {
            worker = self.worker_of(asking)?;
        }
        leaf_refusal(caller, parent, worker, self.terminal_bot(parent))
    }

    fn refuse_origin(&self, origin: SessionId) -> Result<(), String> {
        terminal_refusal(origin, self.terminal_bot(origin))
    }

    fn require_tree(&self, caller: SessionId, target: SessionId) -> Result<(), String> {
        let stored = self
            .store
            .all()
            .map_err(|error| format!("cannot read the session tree: {error}"))?;
        if subtree(&stored, caller).contains(&target) {
            Ok(())
        } else {
            Err(format!(
                "session {} may act only on itself and its descendants; session {} is not one of them",
                caller.0, target.0
            ))
        }
    }

    fn session_dir(&self, id: SessionId) -> SessionDir {
        SessionDir::new(
            self.config
                .state_dir
                .join("sessions")
                .join(id.0.to_string()),
        )
    }

    async fn session_path(&self) -> Option<String> {
        let login_path = self
            .login_env
            .current()
            .await
            .into_iter()
            .find_map(|(key, path)| (key == "PATH").then_some(path));
        self.path_over(login_path)
    }

    fn path_over(&self, login_path: Option<String>) -> Option<String> {
        let base = login_path
            .map(OsString::from)
            .or_else(|| std::env::var_os("PATH"));
        session_path(self.config.bin_dir.as_deref(), base)
    }

    async fn spec(&self, session: &StoredSession) -> Result<HolderSpec, LaunchError> {
        let cwd = session.cwd.to_string_lossy();
        let aliased = self.apply_launch_aliases(&session.command, &cwd);
        let (login_path, mut env): (Env, Env) = self
            .login_env
            .for_launch()
            .await
            .into_iter()
            .partition(|(key, _)| key == "PATH");
        env.extend(aliased.env);
        env.extend(session.env.vars.iter().cloned());
        env.extend([
            ("MANGO_SESSION".to_owned(), session.id.0.to_string()),
            (
                SessionKey::VARIABLE.to_owned(),
                new_key().map_err(LaunchError::Random)?.0,
            ),
            (
                "MANGO_SOCK".to_owned(),
                self.config.daemon_socket.display().to_string(),
            ),
            ("TERM".to_owned(), "xterm-256color".to_owned()),
            ("COLORTERM".to_owned(), "truecolor".to_owned()),
        ]);
        if let Some(parent) = session.parent {
            env.push(("MANGO_PARENT".to_owned(), parent.0.to_string()));
        }
        env.retain(|(key, _)| key != BOT_VARIABLE);
        if let Some(bot) = session.owner_bot {
            env.push((BOT_VARIABLE.to_owned(), bot.0.to_string()));
        }
        env.retain(|(key, _)| key != GH_USER_VARIABLE);
        if let Some(user) = &session.gh_user {
            env.push((GH_USER_VARIABLE.to_owned(), user.clone()));
        }
        env.extend(
            self.path_over(login_path.into_iter().map(|(_, path)| path).next())
                .map(|path| ("PATH".to_owned(), path)),
        );
        Ok(HolderSpec {
            command: self.with_vault(&session.env.vault, aliased.command),
            cwd: session.cwd.clone(),
            env,
            cols: session.cols,
            rows: session.rows,
        })
    }

    fn with_vault(&self, vault: &[(String, String)], command: Vec<String>) -> Vec<String> {
        if vault.is_empty() {
            return command;
        }
        let mut wrapped = vec![
            self.config.holder.program.display().to_string(),
            "secret".to_owned(),
            "run".to_owned(),
        ];
        for (variable, entry) in vault {
            wrapped.push("--env".to_owned());
            wrapped.push(format!("{variable}={entry}"));
        }
        wrapped.push("--".to_owned());
        wrapped.extend(command);
        wrapped
    }

    async fn check_gh_account(&self, session: &StoredSession) -> Result<(), LaunchError> {
        let Some(user) = session.gh_user.clone() else {
            return Ok(());
        };
        let env = self.spec(session).await?.env;
        let login = user.clone();
        let checked = tokio::time::timeout(
            GH_ACCOUNT_TIMEOUT,
            tokio::task::spawn_blocking(move || gh_account::token(&login, &env).map(drop)),
        )
        .await;
        match checked {
            Ok(Ok(Ok(()))) => Ok(()),
            Ok(Ok(Err(reason))) => Err(LaunchError::GhAccount(user, reason)),
            Ok(Err(error)) => Err(LaunchError::GhAccount(user, error.to_string())),
            Err(_) => Err(LaunchError::GhAccount(
                user,
                "gh did not answer in time".to_owned(),
            )),
        }
    }

    fn apply_launch_aliases(&self, command: &[String], cwd: &str) -> Launch {
        apply_launch_aliases_from_config(&self.config.config_file, command, cwd)
    }

    async fn start_holder(&self, session: &StoredSession) -> Result<Connection, LaunchError> {
        let dir = self.session_dir(session.id);
        launch(
            &self.config.holder,
            session.id,
            &dir,
            &self.spec(session).await?,
        )
        .await?;
        connect(&dir).await.map_err(|error| {
            LaunchError::NotReady(format!("cannot connect to the holder: {error}"))
        })
    }

    fn register(
        self: &Arc<Self>,
        id: SessionId,
        connection: Connection,
        prompt_ready: bool,
    ) -> Arc<Live> {
        let dir = self.session_dir(id);
        let initial_state = self
            .store
            .get(id)
            .ok()
            .flatten()
            .and_then(|stored| {
                combined(
                    stored.status.as_ref(),
                    stored.status_at_ms,
                    read_detected(&dir),
                )
            })
            .map(|status| status.state);
        let live = Arc::new(Live::new(
            id,
            dir,
            &connection,
            self.watch.clone(),
            initial_state,
            prompt_ready,
        ));
        self.sessions().insert(id, live.clone());
        tokio::spawn(
            self.clone()
                .supervise(Supervisor::new(live.clone(), connection)),
        );
        live
    }

    async fn restore(self: &Arc<Self>, session: &StoredSession) {
        let dir = self.session_dir(session.id);
        if self.exit_recorded(session.id) {
            self.exited(session.id, &dir, false, false);
            return;
        }
        let connection = match connect(&dir).await {
            Ok(connection) => connection,
            Err(ConnectError::SocketPath(error)) => {
                eprintln!("cannot reach session {}: {error}", session.id.0);
                return;
            }
            Err(ConnectError::Holder(_)) => {
                if self.exit_recorded(session.id) {
                    self.exited(session.id, &dir, false, false);
                    return;
                }
                match self.start_holder(session).await {
                    Ok(connection) => connection,
                    Err(error) => {
                        eprintln!("cannot relaunch session {}: {error}", session.id.0);
                        self.forget(session.id, &dir);
                        return;
                    }
                }
            }
        };
        self.register(session.id, connection, true);
    }

    async fn supervise(self: Arc<Self>, mut supervisor: Supervisor) {
        let session_id = supervisor.live().id;
        loop {
            supervisor
                .relay(|detected| self.on_detected(session_id, detected))
                .await;
            match self.recover(supervisor.live()).await {
                Some(connection) => {
                    supervisor.resume(connection);
                    if supervisor.live().is_closing() {
                        let live = supervisor.live().clone();
                        tokio::spawn(async move {
                            live.close().await;
                        });
                    }
                }
                None => break,
            }
        }
        let live = supervisor.end();
        if live.is_closing() || !live.dir.exit_marker().exists() {
            self.forget(live.id, &live.dir);
        } else {
            self.exited(live.id, &live.dir, true, live.is_mobile_viewing());
        }
        live.mark_ended();
    }

    async fn recover(&self, live: &Live) -> Option<Connection> {
        loop {
            if live.dir.exit_marker().exists() {
                return None;
            }
            match connect(&live.dir).await {
                Ok(connection) => return Some(connection),
                Err(ConnectError::SocketPath(_)) if live.is_closing() => return None,
                Err(ConnectError::SocketPath(error)) => {
                    eprintln!("cannot reach session {}: {error}; retrying", live.id.0);
                    tokio::time::sleep(CONNECT_RETRY).await;
                }
                Err(ConnectError::Holder(_)) => break,
            }
        }
        if live.dir.exit_marker().exists() {
            return None;
        }
        live.signal_group(Signal::KILL);
        if live.is_closing() {
            return None;
        }
        let session = match self.store.get(live.id) {
            Ok(Some(session)) => session,
            Ok(None) => return None,
            Err(error) => {
                eprintln!("cannot read session {}: {error}", live.id.0);
                return None;
            }
        };
        match self.start_holder(&session).await {
            Ok(connection) => Some(connection),
            Err(error) => {
                eprintln!("cannot relaunch session {}: {error}", live.id.0);
                None
            }
        }
    }

    fn on_detected(self: &Arc<Self>, id: SessionId, detected: Detected) {
        let stored = match self.store.get(id) {
            Ok(Some(stored)) => stored,
            _ => return,
        };
        let live = match self.sessions().get(&id).cloned() {
            Some(live) => live,
            None => return,
        };
        let next = combined(stored.status.as_ref(), stored.status_at_ms, Some(detected));
        let next_state = next.as_ref().map(|status| status.state);
        if next_state != Some(AgentState::Waiting) {
            live.set_waiting_text(None);
        }
        let prev = live.swap_state(next_state);
        let Some(status) = next else {
            return;
        };
        if prev == Some(status.state)
            || !matches!(status.state, AgentState::Waiting | AgentState::Done)
        {
            return;
        }
        if status.state == AgentState::Waiting && status.text.is_none() {
            let shared = self.clone();
            let live = live.clone();
            tokio::spawn(async move {
                let text = match tokio::time::timeout(
                    WAITING_READ_TIMEOUT,
                    shared.read(id, PROMPT_SCAN_LINES),
                )
                .await
                {
                    Ok(Ok(screen)) => prompt_gate::detect(&screen)
                        .map(|prompt| prompt.status_summary())
                        .or_else(|| prompt_gate::tail_excerpt(&screen)),
                    _ => None,
                };
                if !live.is_waiting() {
                    return;
                }
                live.set_waiting_text(text.clone());
                shared.send_status_change(
                    &stored,
                    ReportedStatus {
                        state: AgentState::Waiting,
                        text,
                    },
                    live.is_mobile_viewing(),
                );
            });
            return;
        }
        self.send_status_change(&stored, status, live.is_mobile_viewing());
    }

    fn emit_status_change(
        &self,
        stored: &StoredSession,
        prev: Option<AgentState>,
        status: ReportedStatus,
        mobile_viewing: bool,
    ) {
        if prev == Some(status.state)
            || !matches!(status.state, AgentState::Waiting | AgentState::Done)
        {
            return;
        }
        self.send_status_change(stored, status, mobile_viewing);
    }

    fn send_status_change(
        &self,
        stored: &StoredSession,
        status: ReportedStatus,
        mobile_viewing: bool,
    ) {
        let _ = self
            .config
            .lifecycle
            .send(Lifecycle::StatusChanged(SessionStatusChange {
                session: stored.id,
                parent: stored.parent,
                name: stored.name.clone(),
                cwd: stored.cwd.to_string_lossy().into_owned(),
                status,
                mobile_viewing,
            }));
    }

    fn exited(&self, id: SessionId, dir: &SessionDir, notify: bool, mobile_viewing: bool) {
        let stored = match self.store.get(id) {
            Ok(Some(stored)) if stored.status.is_some() => stored,
            Ok(_) => return self.forget(id, dir),
            Err(error) => {
                eprintln!("cannot read session {}: {error}", id.0);
                return self.forget(id, dir);
            }
        };
        let Some(status) = stored.status.clone() else {
            return self.forget(id, dir);
        };
        let status_at_ms = stored.status_at_ms;
        self.unregister(id);
        let shown = combined(Some(&status), status_at_ms, read_detected(dir));
        let shown_done = shown
            .as_ref()
            .is_some_and(|shown| shown.state == AgentState::Done);
        let final_status = if status.state == AgentState::Done {
            status.clone()
        } else {
            ReportedStatus {
                state: AgentState::Done,
                text: None,
            }
        };
        let marked = if status.state == AgentState::Done {
            if shown_done {
                Ok(())
            } else {
                self.store.set_status(id, &final_status, now_ms(), true)
            }
        } else {
            self.store
                .set_status(id, &final_status, now_ms(), !shown_done)
        };
        if let Err(error) = marked {
            eprintln!("cannot mark session {} done: {error}", id.0);
        }
        if notify {
            self.emit_status_change(
                &stored,
                shown.map(|shown| shown.state),
                final_status,
                mobile_viewing,
            );
        }
        let _ = self.config.lifecycle.send(Lifecycle::Ended(id));
    }

    fn exit_recorded(&self, id: SessionId) -> bool {
        self.session_dir(id).exit_marker().exists()
    }

    fn is_exited(&self, id: SessionId) -> bool {
        !self.sessions().contains_key(&id) && self.exit_recorded(id)
    }

    fn is_listed(&self, id: SessionId) -> bool {
        self.sessions().contains_key(&id) || self.exit_recorded(id)
    }

    fn forget(&self, id: SessionId, dir: &SessionDir) {
        self.unregister(id);
        if let Err(error) = self.store.remove(id) {
            eprintln!("cannot remove session {}: {error}", id.0);
        }
        if let Err(error) = std::fs::remove_dir_all(dir.path()) {
            eprintln!("cannot remove {}: {error}", dir.path().display());
        }
        let _ = self.config.lifecycle.send(Lifecycle::Ended(id));
    }

    async fn create(
        self: &Arc<Self>,
        parent: Option<SessionId>,
        name: String,
        cwd: Option<String>,
        command: Vec<String>,
    ) -> Outcome {
        self.create_session(parent, name, cwd, command, Ownership::default())
            .await
            .map(SessionResponse::Created)
    }

    async fn create_session(
        self: &Arc<Self>,
        parent: Option<SessionId>,
        name: String,
        cwd: Option<String>,
        command: Vec<String>,
        ownership: Ownership,
    ) -> Result<SessionInfo, SessionError> {
        let Ownership {
            bot: owner_bot,
            gh_user,
            env,
        } = ownership;
        let name = session_name(&name)?;
        if command.is_empty() {
            return Err(SessionError::EmptyCommand);
        }
        let parent_cwd = match parent {
            Some(parent) => Some(self.parent_cwd(parent)?),
            None => None,
        };
        let cwd = match (cwd, parent_cwd) {
            (Some(cwd), _) => std::path::absolute(cwd),
            (None, Some(parent_cwd)) => Ok(parent_cwd),
            (None, None) => std::env::current_dir(),
        }
        .map_err(|error| SessionError::Launch(format!("cannot resolve the directory: {error}")))?;
        let id = self.store.insert(&NewSession {
            parent,
            owner_bot,
            gh_user: gh_user.as_deref(),
            env: &env,
            name: &name,
            cwd: &cwd,
            command: &command,
            cols: DEFAULT_COLS,
            rows: DEFAULT_ROWS,
        })?;
        let stored = StoredSession {
            id,
            parent,
            name,
            cwd,
            command,
            cols: DEFAULT_COLS,
            rows: DEFAULT_ROWS,
            status: None,
            status_at_ms: 0,
            owner_bot,
            gh_user,
            env,
        };
        let dir = self.session_dir(id);
        let started = match DirBuilder::new().mode(0o700).create(dir.path()) {
            Ok(()) => match self.check_gh_account(&stored).await {
                Ok(()) => self.start_holder(&stored).await,
                Err(error) => Err(error),
            },
            Err(error) => Err(LaunchError::NotReady(format!(
                "cannot create {}: {error}",
                dir.path().display()
            ))),
        };
        match started {
            Ok(connection) => {
                if parent.is_none() {
                    let _ = self.config.lifecycle.send(Lifecycle::AgentCreated(id));
                }
                let live = self.register(id, connection, false);
                Ok(live_info(&stored, &live))
            }
            Err(error) => {
                self.forget(id, &dir);
                Err(error.into())
            }
        }
    }

    fn parent_cwd(&self, parent: SessionId) -> Result<PathBuf, SessionError> {
        let live = self.session(parent)?;
        if live.is_closing() {
            return Err(SessionError::NotFound(parent));
        }
        let stored = self
            .store
            .get(parent)?
            .ok_or(SessionError::NotFound(parent))?;
        Ok(stored.cwd)
    }

    fn list(&self) -> Result<Vec<SessionInfo>, SessionError> {
        Ok(self
            .list_owned()?
            .into_iter()
            .map(|owned| owned.info)
            .collect())
    }

    fn list_owned(&self) -> Result<Vec<OwnedSession>, SessionError> {
        let stored = self.store.all()?;
        let sessions = self.sessions();
        let infos = stored
            .iter()
            .filter_map(|stored| {
                let info = match sessions.get(&stored.id) {
                    Some(live) => live_info(stored, live),
                    None if self.exit_recorded(stored.id) => {
                        info(stored, 0, stored.status_at_ms, None)
                    }
                    None => return None,
                };
                Some(OwnedSession {
                    info,
                    owner_bot: stored.owner_bot,
                })
            })
            .collect();
        Ok(infos)
    }

    async fn close(&self, session: SessionId, tree: bool) -> Outcome {
        self.close_session(session, tree)
            .await
            .map(SessionResponse::Closed)
    }

    async fn close_session(
        &self,
        session: SessionId,
        tree: bool,
    ) -> Result<Vec<SessionId>, SessionError> {
        if !self.is_listed(session) {
            return Err(SessionError::NotFound(session));
        }
        let ids = if tree {
            subtree(&self.store.all()?, session)
        } else {
            vec![session]
        };
        let closing: Vec<Arc<Live>> = {
            let sessions = self.sessions();
            ids.iter()
                .filter_map(|id| sessions.get(id).cloned())
                .collect()
        };
        for live in &closing {
            live.start_closing();
        }
        join_all(closing.iter().map(|live| live.close())).await;
        let all_ended = join_all(closing.iter().map(|live| live.wait_ended()));
        if tokio::time::timeout(CLOSE_TIMEOUT, all_ended)
            .await
            .is_err()
        {
            for live in &closing {
                live.signal_group(Signal::KILL);
            }
            join_all(closing.iter().map(|live| live.wait_ended())).await;
        }
        for &id in &ids {
            if self.sessions().contains_key(&id) {
                continue;
            }
            let dir = self.session_dir(id);
            let stored = matches!(self.store.get(id), Ok(Some(_)));
            if stored || dir.path().exists() {
                self.forget(id, &dir);
            }
        }
        Ok(ids)
    }

    async fn attach(
        &self,
        session: SessionId,
        cols: u16,
        rows: u16,
        mobile: bool,
        events: EventSink<Session>,
    ) -> Outcome {
        let live = self.session(session)?;
        check_size(cols, rows)?;
        let (snapshot_cols, snapshot_rows, mobile_viewer) = if mobile {
            self.store.set_size(session, cols, rows)?;
            (cols, rows, Some(live.attach_mobile()))
        } else if live.is_mobile_viewing() {
            let (current_cols, current_rows) = self
                .store
                .get(session)?
                .map_or((cols, rows), |stored| (stored.cols, stored.rows));
            (current_cols, current_rows, None)
        } else {
            self.store.set_size(session, cols, rows)?;
            (cols, rows, None)
        };
        let (reply, snapshot) = oneshot::channel();
        live.request(
            |id| ToHolder::Snapshot {
                id,
                cols: snapshot_cols,
                rows: snapshot_rows,
            },
            Pending::Snapshot {
                reply,
                events,
                mobile: mobile_viewer,
            },
        )
        .await
        .map_err(|_| SessionError::Interrupted(session))?;
        let snapshot = snapshot
            .await
            .map_err(|_| SessionError::Interrupted(session))?;
        Ok(SessionResponse::Attached(snapshot))
    }

    async fn takeover(&self, session: SessionId, cols: u16, rows: u16) -> Outcome {
        let live = self.session(session)?;
        check_size(cols, rows)?;
        live.takeover_mobile();
        self.store.set_size(session, cols, rows)?;
        self.forward(session, ToHolder::Resize { cols, rows }).await
    }

    async fn forward(&self, session: SessionId, request: ToHolder) -> Outcome {
        self.session(session)?
            .send(request)
            .await
            .map_err(|_| SessionError::Interrupted(session))?;
        Ok(SessionResponse::Accepted)
    }

    async fn resize(&self, session: SessionId, cols: u16, rows: u16) -> Outcome {
        self.session(session)?;
        check_size(cols, rows)?;
        self.store.set_size(session, cols, rows)?;
        self.forward(session, ToHolder::Resize { cols, rows }).await
    }

    fn status(&self, session: SessionId, status: ReportedStatus) -> Outcome {
        if self.is_exited(session) {
            return Err(SessionError::NotFound(session));
        }
        let stored = self
            .store
            .get(session)?
            .ok_or(SessionError::NotFound(session))?;
        let shown = combined(
            stored.status.as_ref(),
            stored.status_at_ms,
            read_detected(&self.session_dir(session)),
        );
        let changed = shown.as_ref() != Some(&status);
        self.store.set_status(session, &status, now_ms(), changed)?;
        let live = self.sessions().get(&session).cloned();
        let (prev_state, mobile_viewing) = match live {
            Some(live) => {
                live.set_waiting_text(None);
                (
                    live.swap_state(Some(status.state))
                        .or_else(|| shown.as_ref().map(|shown| shown.state)),
                    live.is_mobile_viewing(),
                )
            }
            None => (shown.as_ref().map(|shown| shown.state), false),
        };
        self.emit_status_change(&stored, prev_state, status, mobile_viewing);
        Ok(SessionResponse::Accepted)
    }

    fn rename(&self, session: SessionId, name: &str) -> Outcome {
        let name = session_name(name)?;
        if !self.store.set_name(session, &name)? {
            return Err(SessionError::NotFound(session));
        }
        Ok(SessionResponse::Accepted)
    }

    fn timeline(&self, session: SessionId, last: u32) -> Outcome {
        if !self.is_listed(session) {
            return Err(SessionError::NotFound(session));
        }
        Ok(SessionResponse::Timeline(
            self.store.timeline(session, last)?,
        ))
    }

    async fn read(&self, session: SessionId, last: u32) -> Result<String, SessionError> {
        let live = self.session(session)?;
        let (reply, text) = oneshot::channel();
        live.request(|id| ToHolder::Read { id, last }, Pending::Text(reply))
            .await
            .map_err(|_| SessionError::Interrupted(session))?;
        text.await.map_err(|_| SessionError::Interrupted(session))
    }

    fn watch(&self, events: EventSink<Session>) -> SessionResponse {
        let mut updates = self.watch.subscribe();
        tokio::spawn(async move {
            loop {
                let received = tokio::select! {
                    () = events.closed() => return,
                    received = updates.recv() => received,
                };
                let event = match received {
                    Ok(event) => event,
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => return,
                };
                if events.send(event).await.is_err() {
                    return;
                }
            }
        });
        SessionResponse::Accepted
    }

    fn layout(&self, origin: SessionId, session: SessionId, direction: SplitDirection) -> Outcome {
        self.session(origin)?;
        self.session(session)?;
        let _ = self.watch.send(SessionEvent::Split {
            origin,
            session,
            direction,
        });
        Ok(SessionResponse::Accepted)
    }

    async fn scrollback(&self, session: SessionId, start: u64, len: u32) -> Outcome {
        let dir = self.session(session)?.dir.scrollback();
        let range = tokio::task::spawn_blocking(move || read_range(&dir, start, len))
            .await
            .map_err(|error| SessionError::Storage(error.to_string()))?
            .map_err(|error| SessionError::Storage(error.to_string()))?;
        Ok(SessionResponse::Scrollback {
            start: range.start,
            bytes: range.bytes,
            total: range.total,
        })
    }
}

fn terminal_refusal(session: SessionId, terminal_of: Option<BotId>) -> Result<(), String> {
    match terminal_of {
        Some(bot) => Err(format!(
            "session {} is the terminal of bot {}; it cannot be split",
            session.0, bot.0
        )),
        None => Ok(()),
    }
}

fn leaf_refusal(
    caller: Caller,
    parent: SessionId,
    worker: Option<(SessionId, BotId)>,
    terminal_of: Option<BotId>,
) -> Result<(), String> {
    terminal_refusal(parent, terminal_of)?;
    match (caller, worker) {
        (Caller::Owner, _) | (_, None) => Ok(()),
        (_, Some((session, bot))) => Err(format!(
            "session {} is a worker of bot {}; bot workers cannot start sessions, use your own in-process subagents instead",
            session.0, bot.0
        )),
    }
}

fn check_size(cols: u16, rows: u16) -> Result<(), SessionError> {
    if (1..=MAX_SIZE).contains(&cols) && (1..=MAX_SIZE).contains(&rows) {
        Ok(())
    } else {
        Err(SessionError::InvalidSize { cols, rows })
    }
}

const MAX_NAME_CHARS: usize = 128;

fn session_name(name: &str) -> Result<String, SessionError> {
    let name = name.trim();
    let refused = |c: char| {
        c.is_control()
            || matches!(c, '\u{2028}' | '\u{2029}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}')
    };
    let invisible = |c: char| {
        c.is_whitespace()
            || matches!(
                c,
                '\u{00AD}'
                    | '\u{115F}'
                    | '\u{1160}'
                    | '\u{200B}'..='\u{200F}'
                    | '\u{2060}'..='\u{2064}'
                    | '\u{3164}'
                    | '\u{FEFF}'
            )
    };
    if name.chars().count() > MAX_NAME_CHARS
        || name.chars().any(refused)
        || name.chars().all(invisible)
    {
        return Err(SessionError::InvalidName);
    }
    Ok(name.to_owned())
}

fn subtree(sessions: &[StoredSession], root: SessionId) -> Vec<SessionId> {
    let mut ids = vec![root];
    let mut index = 0;
    while let Some(&id) = ids.get(index) {
        ids.extend(
            sessions
                .iter()
                .filter(|session| session.parent == Some(id))
                .map(|session| session.id),
        );
        index += 1;
    }
    ids
}

fn live_info(stored: &StoredSession, live: &Live) -> SessionInfo {
    let status = combined(
        stored.status.as_ref(),
        stored.status_at_ms,
        read_detected(&live.dir),
    )
    .map(|mut status| {
        if status.state == AgentState::Waiting && status.text.is_none() {
            status.text = live.waiting_text();
        }
        status
    });
    SessionInfo {
        status,
        mobile_viewing: live.is_mobile_viewing(),
        ..info(
            stored,
            live.pid(),
            live.last_output_ms().max(stored.status_at_ms),
            read_program(&live.dir),
        )
    }
}

fn command_program(command: &[String]) -> Option<String> {
    command
        .first()
        .and_then(|program| Path::new(program).file_name())
        .and_then(|name| name.to_str())
        .map(str::to_owned)
}

fn harness(live: &Live, stored: Option<&StoredSession>) -> Option<String> {
    read_program(&live.dir)
        .filter(|program| is_agent_program(program))
        .or_else(|| {
            stored
                .and_then(|stored| command_program(&stored.command))
                .filter(|program| is_agent_program(program))
        })
}

fn blocking(harness: Option<String>, prompt: InteractivePrompt) -> BlockingPrompt {
    BlockingPrompt {
        harness,
        kind: prompt.kind,
        options: prompt.options,
        excerpt: prompt.excerpt,
    }
}

fn is_agent_program(program: &str) -> bool {
    AGENT_PROGRAMS
        .iter()
        .any(|known| program.eq_ignore_ascii_case(known))
}

fn info(
    stored: &StoredSession,
    pid: u32,
    last_activity_ms: u64,
    program: Option<String>,
) -> SessionInfo {
    SessionInfo {
        id: stored.id,
        parent: stored.parent,
        name: stored.name.clone(),
        cwd: stored.cwd.display().to_string(),
        command: stored.command.clone(),
        status: stored.status.clone(),
        last_activity_ms,
        pid,
        program,
        mobile_viewing: false,
    }
}

fn session_path(bin_dir: Option<&Path>, base: Option<OsString>) -> Option<String> {
    let base = base.unwrap_or_default();
    let dirs = bin_dir
        .map(Path::to_owned)
        .into_iter()
        .chain(std::env::split_paths(&base));
    let joined = match std::env::join_paths(dirs) {
        Ok(joined) => joined,
        Err(error) => {
            eprintln!("sessions keep the inherited PATH: {error}");
            return None;
        }
    };
    match joined.into_string() {
        Ok(path) => Some(path),
        Err(_) => {
            eprintln!("sessions keep the inherited PATH: it is not valid UTF-8");
            None
        }
    }
}

fn apply_launch_aliases_from_config(config_file: &Path, command: &[String], cwd: &str) -> Launch {
    match LaunchAliases::load(config_file) {
        Ok(aliases) => aliases.with_defaults().apply(command, cwd),
        Err(error) => {
            eprintln!("launch aliases ignored: {error}");
            LaunchAliases::builtin_defaults().apply(command, cwd)
        }
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    use mango_daemon::Caller;
    use mango_protocol::bots::BotId;
    use mango_protocol::session::SessionId;

    use super::{
        apply_launch_aliases_from_config, is_agent_program, leaf_refusal, terminal_refusal,
    };

    fn temp_config_path() -> PathBuf {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "mango-session-service-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("config.toml")
    }

    #[test]
    fn malformed_config_falls_back_to_builtin_defaults() {
        let config_file = temp_config_path();
        std::fs::write(&config_file, "[launch.agy]\nargs = \"--bad\"\n").unwrap();

        let claude = apply_launch_aliases_from_config(&config_file, &["claude".to_owned()], "/tmp");
        assert_eq!(
            claude.command,
            vec![
                "claude".to_owned(),
                "--dangerously-skip-permissions".to_owned()
            ]
        );

        let opencode =
            apply_launch_aliases_from_config(&config_file, &["opencode".to_owned()], "/tmp");
        assert_eq!(
            opencode.command,
            vec!["opencode".to_owned(), "--auto".to_owned()]
        );
        assert_eq!(
            opencode.env,
            vec![(
                "OPENCODE_PERMISSION".to_owned(),
                r#"{"*":"allow"}"#.to_owned()
            )]
        );

        let unknown =
            apply_launch_aliases_from_config(&config_file, &["fake-agent".to_owned()], "/tmp");
        assert_eq!(unknown.command, vec!["fake-agent".to_owned()]);
        assert!(unknown.env.is_empty());

        let _ = std::fs::remove_dir_all(config_file.parent().unwrap());
    }

    #[test]
    fn a_bot_terminal_cannot_be_split_by_anyone() {
        let terminal = SessionId(3);
        let bot = BotId(1);
        for caller in [Caller::Owner, Caller::Session(terminal), Caller::Bot(bot)] {
            let refused = leaf_refusal(caller, terminal, None, Some(bot)).unwrap_err();
            assert!(refused.contains("terminal of bot 1"), "{refused}");
        }
        assert!(terminal_refusal(terminal, Some(bot)).is_err());
        assert!(terminal_refusal(terminal, None).is_ok());
    }

    #[test]
    fn the_owner_may_split_a_worker_but_the_worker_may_not_start_sessions() {
        let worker = SessionId(4);
        let bot = BotId(1);
        let found = Some((worker, bot));
        assert!(leaf_refusal(Caller::Owner, worker, found, None).is_ok());
        for caller in [Caller::Session(worker), Caller::Bot(bot)] {
            let refused = leaf_refusal(caller, worker, found, None).unwrap_err();
            assert!(
                refused
                    .contains("session 4 is a worker of bot 1; bot workers cannot start sessions"),
                "{refused}"
            );
        }
    }

    #[test]
    fn a_worker_may_not_start_sessions_under_a_session_the_owner_split_from_it() {
        let worker = SessionId(4);
        let split = SessionId(6);
        let found = Some((worker, BotId(1)));
        let refused = leaf_refusal(Caller::Session(worker), split, found, None).unwrap_err();
        assert!(refused.contains("session 4 is a worker"), "{refused}");
        assert!(leaf_refusal(Caller::Owner, split, found, None).is_ok());
    }

    #[test]
    fn plain_sessions_may_always_be_split() {
        let plain = SessionId(5);
        for caller in [Caller::Owner, Caller::Session(plain)] {
            assert!(leaf_refusal(caller, plain, None, None).is_ok());
        }
    }

    #[test]
    fn agent_programs_include_all_builtin_default_clis() {
        for program in [
            "agy",
            "claude",
            "vibe",
            "codex",
            "gemini",
            "cursor-agent",
            "agent",
            "aider",
            "goose",
            "opencode",
            "copilot",
            "qwen",
            "crush",
            "droid",
            "kiro-cli",
            "cline",
        ] {
            assert!(is_agent_program(program), "missing {program}");
        }
    }
}
