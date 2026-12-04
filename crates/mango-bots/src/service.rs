use std::collections::{HashMap, HashSet};
use std::fs::DirBuilder;
use std::future::Future;
use std::io;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use mango_daemon::{BOT_TOOLS_ONLY, Caller, EventSink, SendError, Service, random_hex};
use mango_protocol::bots::{
    Action, AutomatedTask, AutomatedTaskSpec, BlockingPrompt, Bot, BotEvent, BotFile, BotId,
    BotImage, BotSpec, BotVideo, Bots, BotsError, BotsRequest, BotsResponse, ChatMessage,
    ComposioConnectionState, Computer, DiscoveredMcp, Effort, Key, KeysSent, ListedBot, Login,
    MAX_SENT_KEYS, Model, Outcome, Part, PeerBot, PromptKind, Provider, ProviderStatus, Role,
    TaskRunStatus,
};
use mango_protocol::session::{OwnedSession, SessionId, SessionInfo};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::{broadcast, mpsc};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use crate::acp::{self, AcpError, AgentDriver, Launch};
use crate::address::public_web_address;
use crate::calls::{AckGate, CallsHub, fallback_ack_phrase, lock_gate, strip_spoken_prefix};
use crate::composio::{self, COMPOSIO_VAULT_ENTRY, ComposioClient};
use crate::context;
use crate::knowledge;
use crate::local_mcp::{self, LocalServer};
use crate::peers::{format_peer_bots, resolve_target};
use crate::provider_error::{is_transient_provider_error, sanitize_provider_error};
use crate::providers::{self, ProviderSpec};
use crate::runners::{Runner, Runners};
use crate::store::{BotComposioBinding, Store};
use crate::voice::sanitize_spoken_text;
use crate::web_search;

const DATABASE: &str = "bots.sqlite3";
const IDLE_STOP: Duration = Duration::from_secs(10 * 60);
pub const DEFAULT_COMPACT_AFTER: Duration = Duration::from_secs(30 * 60);
pub const DEFAULT_COMPACT_MIN_MESSAGES: usize = 4;
pub const DEFAULT_MAX_WORKERS: usize = 8;
pub const DEFAULT_REFRESH: RefreshPolicy = RefreshPolicy {
    after_turns: 40,
    after: Duration::from_secs(120 * 60),
};
const MAX_TURN: Duration = Duration::from_secs(30 * 60);
const PROBE_LIMIT: Duration = Duration::from_secs(30);
const LOCAL_MCP_PROBE_TTL: Duration = Duration::from_secs(60);
const AUTH_REQUIRED: i64 = -32000;
const NEEDS_LOGIN: &str = "it needs a login; Settings > Providers shows the command to run";
const STOP_GRACE: Duration = Duration::from_secs(5);
const DEFAULT_RETRY_DELAYS: &[Duration] = &[Duration::from_secs(1), Duration::from_secs(3)];
const HISTORY: u32 = 100;
const TURN_EVENT_CAPACITY: usize = 4096;
const MAX_TEXT_BYTES: usize = 256 * 1024;
const MAX_IMAGES_PER_MESSAGE: usize = 8;
const MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;
const MAX_VIDEOS_PER_MESSAGE: usize = 4;
const MAX_VIDEO_BYTES: usize = 12 * 1024 * 1024;
const MAX_DOCUMENTS_PER_MESSAGE: usize = 8;
const MAX_DOCUMENT_BYTES: usize = 12 * 1024 * 1024;
const MAX_EMBEDDED_TEXT_BYTES: usize = 256 * 1024;
const MAX_EMBEDDED_TEXT_TOTAL_BYTES: usize = 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES: usize = 12 * 1024 * 1024;
const MAX_ATTACHMENT_ID_LEN: usize = 128;

static ATTACHMENT_SEQ: AtomicU64 = AtomicU64::new(0);
const MAX_ARTIFACT_BYTES: usize = 1024 * 1024;
const MAX_ACP_TOOLS: usize = 128;
const MAX_TOOL_OUTPUT_BYTES: usize = 64 * 1024;
const MAX_READ_LINES: u32 = 500;
const WAIT_LINES: u32 = 80;
const MAX_WAIT_SECONDS: u32 = 300;
const WAIT_QUIET: Duration = Duration::from_secs(5);
const WAIT_POLL: Duration = Duration::from_secs(1);
const DEFAULT_TASK_POLL: Duration = Duration::from_secs(15);
const INITIAL_PROMPT_WINDOW: Duration = Duration::from_secs(12);
const INITIAL_PROMPT_DELAYS_MS: &[u64] = &[100, 150, 250, 400, 500];
const MAX_TASK_PARAMS_BYTES: usize = 64 * 1024;
const MAX_TASK_OUTPUT_BYTES: usize = 4096;
const REPORT_BROADCAST_CAPACITY: usize = 64;
const WAITING_ALERT_DEDUP: Duration = Duration::from_secs(30);
const WAITING_ALERT_READ_LINES: u32 = 25;
const INHERITED_ENV: [&str; 11] = [
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TMPDIR",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_CACHE_HOME",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BotNotificationKind {
    Finished {
        snippet: Option<String>,
    },
    Failed {
        error: String,
    },
    AgentReport {
        session: SessionId,
        agent_name: String,
        text: String,
    },
    IncomingCall {
        call_id: String,
        reason: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BotNotification {
    pub bot: BotId,
    pub bot_name: String,
    pub kind: BotNotificationKind,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NewWorker {
    pub name: String,
    pub cwd: Option<String>,
    pub command: Vec<String>,
    pub gh_user: Option<String>,
}

fn prompt_report(agent: SessionId, prompt: Option<&BlockingPrompt>) -> String {
    json!({
        "agent": agent.0,
        "blocked": prompt.is_some(),
        "prompt": prompt,
    })
    .to_string()
}

pub trait Host: Send + Sync + 'static {
    fn agents(&self) -> impl Future<Output = Result<Vec<OwnedSession>, String>> + Send;
    fn create_agent(
        &self,
        bot: BotId,
        worker: NewWorker,
    ) -> impl Future<Output = Result<SessionInfo, String>> + Send;
    fn prompt(
        &self,
        agent: SessionId,
        text: &str,
    ) -> impl Future<Output = Result<(), String>> + Send;
    fn read(
        &self,
        agent: SessionId,
        lines: u32,
    ) -> impl Future<Output = Result<String, String>> + Send;
    fn close_agent(
        &self,
        agent: SessionId,
        tree: bool,
    ) -> impl Future<Output = Result<Vec<SessionId>, String>> + Send;
    fn rename_agent(
        &self,
        agent: SessionId,
        name: &str,
    ) -> impl Future<Output = Result<(), String>> + Send {
        let _ = (agent, name);
        async { Err("renaming workers is not supported by this host".to_owned()) }
    }
    fn agent_prompt(
        &self,
        agent: SessionId,
    ) -> impl Future<Output = Result<Option<BlockingPrompt>, String>> + Send {
        let _ = agent;
        async { Err("reading worker prompts is not supported by this host".to_owned()) }
    }
    fn send_keys(
        &self,
        agent: SessionId,
        keys: &[Key],
        may_answer: &[PromptKind],
    ) -> impl Future<Output = Result<KeysSent, String>> + Send {
        let _ = (agent, keys, may_answer);
        async { Err("sending keys to workers is not supported by this host".to_owned()) }
    }
    fn accept_trust(
        &self,
        agent: SessionId,
    ) -> impl Future<Output = Result<Option<BlockingPrompt>, String>> + Send {
        let _ = agent;
        async { Ok(None) }
    }
    fn default_agent_cwd(&self) -> impl Future<Output = Option<PathBuf>> + Send {
        async { None }
    }
    fn browse(&self, bot: BotId, url: &str) -> impl Future<Output = Result<(), String>> + Send;
    fn screenshot(&self, bot: BotId) -> impl Future<Output = Result<Vec<u8>, String>> + Send;
    fn open_screen(
        &self,
        bot: BotId,
    ) -> impl Future<Output = Result<Option<Vec<u8>>, String>> + Send;
    fn computer(
        &self,
        bot: BotId,
        action: Computer,
    ) -> impl Future<Output = Result<(), String>> + Send;
    fn close_display(&self, bot: BotId) -> impl Future<Output = ()> + Send;
    fn password(&self, entry: &str) -> impl Future<Output = Result<Option<String>, String>> + Send;
    fn set_password(
        &self,
        entry: &str,
        value: Option<&str>,
        note: &str,
    ) -> impl Future<Output = Result<(), String>> + Send {
        let _ = (entry, value, note);
        async { Err("vault writes are not supported by this host".to_owned()) }
    }
    fn login_env(&self) -> impl Future<Output = Vec<(String, String)>> + Send;
    fn read_login_env_again(&self) -> impl Future<Output = Vec<(String, String)>> + Send;
    fn place_name(&self) -> impl Future<Output = String> + Send {
        async { "local".to_owned() }
    }
    fn peer_bots(&self) -> impl Future<Output = Vec<PeerBot>> + Send {
        async { Vec::new() }
    }
    fn send_peer_bot_message(
        &self,
        place: &str,
        bot: BotId,
        from_place: &str,
        from_bot: BotId,
        from_name: &str,
        message: &str,
    ) -> impl Future<Output = Result<(), String>> + Send {
        let _ = (place, bot, from_place, from_bot, from_name, message);
        async { Err("cross-machine bot messaging is not configured".to_owned()) }
    }
    fn notify_bot(&self, _notification: BotNotification) {}
}

pub struct BotsConfig {
    pub state_dir: PathBuf,
    pub providers_file: PathBuf,
    pub mango_program: PathBuf,
    pub daemon_socket: PathBuf,
    pub composio_base_url: Option<String>,
    pub mcp_home: Option<PathBuf>,
    pub task_poll_interval: Option<Duration>,
    pub compact_after: Duration,
    pub compact_min_messages: usize,
    pub max_workers: usize,
    pub refresh: RefreshPolicy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RefreshPolicy {
    pub after_turns: usize,
    pub after: Duration,
}

#[derive(Default, Deserialize)]
struct BotsFile {
    bots: Option<BotsSection>,
}

#[derive(Default, Deserialize)]
struct BotsSection {
    max_workers: Option<usize>,
    refresh_after_turns: Option<usize>,
    refresh_after_minutes: Option<u64>,
}

fn read_bots_section(config_path: &Path) -> BotsSection {
    std::fs::read_to_string(config_path)
        .ok()
        .and_then(|text| toml::from_str::<BotsFile>(&text).ok())
        .and_then(|file| file.bots)
        .unwrap_or_default()
}

pub fn read_max_workers(config_path: &Path) -> usize {
    read_bots_section(config_path)
        .max_workers
        .unwrap_or(DEFAULT_MAX_WORKERS)
}

pub fn read_refresh(config_path: &Path) -> RefreshPolicy {
    let section = read_bots_section(config_path);
    RefreshPolicy {
        after_turns: section
            .refresh_after_turns
            .unwrap_or(DEFAULT_REFRESH.after_turns),
        after: section
            .refresh_after_minutes
            .map_or(DEFAULT_REFRESH.after, |minutes| {
                Duration::from_secs(minutes.saturating_mul(60))
            }),
    }
}

#[derive(Debug, thiserror::Error)]
pub enum OpenError {
    #[error("cannot create the bots state directory {path}: {source}")]
    Io { path: PathBuf, source: io::Error },
    #[error("cannot open the bots database: {0}")]
    Storage(#[from] rusqlite::Error),
    #[error("cannot initialize voice calls: {0}")]
    Voice(String),
}

pub struct BotsService<H> {
    shared: Arc<Shared<H>>,
}

impl<H> Clone for BotsService<H> {
    fn clone(&self) -> Self {
        Self {
            shared: self.shared.clone(),
        }
    }
}

struct Shared<H> {
    config: BotsConfig,
    retry_delays: Vec<Duration>,
    host: H,
    store: Store,
    composio: ComposioClient,
    calls: CallsHub,
    live: Mutex<Live>,
    probes: Mutex<HashMap<String, Result<Probe, String>>>,
    local_probes: Mutex<HashMap<LocalMcpKey, LocalMcpProbe>>,
    running_tasks: Mutex<HashSet<u64>>,
    runners: Runners,
    reports: broadcast::Sender<(BotId, ChatMessage)>,
}

type LocalMcpKey = (BotId, String, String);
type LocalMcpProbe = (Instant, Result<u32, String>);

#[derive(Clone)]
struct Probe {
    signed_out: Option<Vec<Login>>,
    models: Vec<Model>,
    efforts: Vec<Effort>,
}

#[derive(Default)]
struct Live {
    bots: HashMap<BotId, BotState>,
    keys: HashMap<String, BotId>,
    waiting_alerts: HashMap<(BotId, SessionId), (String, Instant)>,
}

#[derive(Default)]
struct BotState {
    agent: Option<Running>,
    turn: Option<Arc<Turn>>,
    idle: u64,
    unseen_reports: Vec<ChatMessage>,
    refresh: bool,
}

#[derive(Clone, Copy)]
struct PromptCaps {
    image: bool,
    video: bool,
    embedded: bool,
}

struct Running {
    agent: Box<dyn AgentDriver>,
    updates: mpsc::UnboundedReceiver<Value>,
    session: String,
    key: String,
    primed: bool,
    caps: PromptCaps,
    started: Instant,
    turns: usize,
    fallback: bool,
}

#[derive(Clone)]
struct PersistedAttachment {
    mime_type: String,
    name: Option<String>,
    size: u64,
    attachment_id: String,
    abs_path: PathBuf,
    data: Vec<u8>,
}

struct MessageInput {
    text: String,
    images: Vec<BotImage>,
    videos: Vec<PersistedAttachment>,
    files: Vec<PersistedAttachment>,
}

struct TurnLog {
    parts: Vec<Part>,
    terminal: Option<BotEvent>,
    events: broadcast::Sender<BotEvent>,
}

struct AcpTool {
    call: u64,
    ended: bool,
}

struct Turn {
    log: Mutex<TurnLog>,
    acp_tools: Mutex<HashMap<String, AcpTool>>,
    ignored_acp_tools: Mutex<HashSet<String>>,
    stop: CancellationToken,
    discard: AtomicBool,
    timed_out: AtomicBool,
    next_call: AtomicU64,
    ended: CancellationToken,
    compacted: AtomicBool,
    voice: bool,
}

impl Turn {
    fn new() -> Self {
        let (events, _) = broadcast::channel(TURN_EVENT_CAPACITY);
        Self {
            log: Mutex::new(TurnLog {
                parts: Vec::new(),
                terminal: None,
                events,
            }),
            acp_tools: Mutex::new(HashMap::new()),
            ignored_acp_tools: Mutex::new(HashSet::new()),
            stop: CancellationToken::new(),
            discard: AtomicBool::new(false),
            timed_out: AtomicBool::new(false),
            next_call: AtomicU64::new(1),
            ended: CancellationToken::new(),
            compacted: AtomicBool::new(false),
            voice: false,
        }
    }

    fn active_parts(&self) -> Option<Vec<Part>> {
        let log = lock(&self.log);
        log.terminal.is_none().then(|| log.parts.clone())
    }

    fn snapshot_parts(&self) -> Vec<Part> {
        lock(&self.log).parts.clone()
    }

    fn has_output(&self) -> bool {
        lock(&self.log).parts.iter().any(|part| match part {
            Part::Text(text) | Part::Reasoning(text) => !text.is_empty(),
            Part::Tool { .. } | Part::Image { .. } | Part::Video { .. } | Part::File { .. } => true,
        })
    }

    fn subscribe(&self) -> (Vec<BotEvent>, Option<broadcast::Receiver<BotEvent>>) {
        let log = lock(&self.log);
        let mut replay = parts_to_events(&log.parts);
        match &log.terminal {
            Some(terminal) => {
                replay.push(terminal.clone());
                (replay, None)
            }
            None => (replay, Some(log.events.subscribe())),
        }
    }

    fn push_text(&self, reasoning: bool, delta: &str) {
        let mut log = lock(&self.log);
        match (log.parts.last_mut(), reasoning) {
            (Some(Part::Text(text)), false) | (Some(Part::Reasoning(text)), true) => {
                text.push_str(delta)
            }
            (_, false) => log.parts.push(Part::Text(delta.to_owned())),
            (_, true) => log.parts.push(Part::Reasoning(delta.to_owned())),
        }
        let event = if reasoning {
            BotEvent::Reasoning(delta.to_owned())
        } else {
            BotEvent::Text(delta.to_owned())
        };
        let _ = log.events.send(event);
    }

    fn start_tool(&self, action: Action) -> u64 {
        let call = self.next_call.fetch_add(1, Ordering::Relaxed);
        let mut log = lock(&self.log);
        log.parts.push(Part::Tool {
            call,
            action: action.clone(),
            outcome: None,
        });
        let _ = log.events.send(BotEvent::ToolStarted { call, action });
        call
    }

    fn end_tool(&self, call: u64, outcome: &Outcome) {
        let stored = match outcome {
            Outcome::Image { .. } => Outcome::Text("screenshot taken".to_owned()),
            outcome => outcome.clone(),
        };
        let mut log = lock(&self.log);
        for part in &mut log.parts {
            if let Part::Tool {
                call: id,
                outcome: slot,
                ..
            } = part
                && *id == call
            {
                *slot = Some(stored.clone());
            }
        }
        let _ = log.events.send(BotEvent::ToolEnded {
            call,
            outcome: outcome.clone(),
        });
    }

    fn emit_live(&self, event: BotEvent) {
        let _ = lock(&self.log).events.send(event);
    }

    fn finish(&self, terminal: BotEvent) {
        let mut log = lock(&self.log);
        log.terminal = Some(terminal.clone());
        let _ = log.events.send(terminal);
    }
}

fn parts_to_events(parts: &[Part]) -> Vec<BotEvent> {
    let mut events = Vec::new();
    for part in parts {
        match part {
            Part::Text(text) => events.push(BotEvent::Text(text.clone())),
            Part::Reasoning(text) => events.push(BotEvent::Reasoning(text.clone())),
            Part::Tool {
                call,
                action,
                outcome,
            } => {
                events.push(BotEvent::ToolStarted {
                    call: *call,
                    action: action.clone(),
                });
                if let Some(outcome) = outcome {
                    events.push(BotEvent::ToolEnded {
                        call: *call,
                        outcome: outcome.clone(),
                    });
                }
            }
            Part::Image { .. } | Part::Video { .. } | Part::File { .. } => {}
        }
    }
    events
}

async fn send_event(sink: &EventSink<Bots>, event: BotEvent) -> bool {
    match sink.send(event).await {
        Ok(()) => true,
        Err(SendError::ChannelClosed) => false,
        Err(SendError::Encode(error)) => {
            eprintln!("bots event encoding failed: {error}");
            true
        }
    }
}

async fn forward_events(
    sink: EventSink<Bots>,
    replay: Vec<BotEvent>,
    live: Option<broadcast::Receiver<BotEvent>>,
) {
    for event in replay {
        let last = matches!(event, BotEvent::Finished | BotEvent::Failed(_));
        if !send_event(&sink, event).await || last {
            return;
        }
    }
    let Some(mut rx) = live else {
        return;
    };
    loop {
        tokio::select! {
            () = sink.closed() => break,
            received = rx.recv() => match received {
                Ok(event) => {
                    let last = matches!(event, BotEvent::Finished | BotEvent::Failed(_));
                    if !send_event(&sink, event).await || last {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    }
}

impl<H: Host> BotsService<H> {
    pub fn open(config: BotsConfig, host: H) -> Result<Self, OpenError> {
        Self::open_with_retry_delays(config, host, DEFAULT_RETRY_DELAYS.to_vec())
    }

    pub fn open_with_retry_delays(
        config: BotsConfig,
        host: H,
        retry_delays: Vec<Duration>,
    ) -> Result<Self, OpenError> {
        let calls = CallsHub::new().map_err(OpenError::Voice)?;
        Self::open_inner(config, host, retry_delays, calls)
    }

    pub fn open_with_voice_options(
        config: BotsConfig,
        host: H,
        endpoints: crate::voice::VoiceEndpoints,
        ring_timeout: Duration,
    ) -> Result<Self, OpenError> {
        let calls = CallsHub::with_options(endpoints, ring_timeout).map_err(OpenError::Voice)?;
        Self::open_inner(config, host, DEFAULT_RETRY_DELAYS.to_vec(), calls)
    }

    #[doc(hidden)]
    pub fn open_with_voice_and_ack_options(
        config: BotsConfig,
        host: H,
        endpoints: crate::voice::VoiceEndpoints,
        ring_timeout: Duration,
        ack_delay: Duration,
    ) -> Result<Self, OpenError> {
        let calls = CallsHub::with_full_options(endpoints, ring_timeout, ack_delay)
            .map_err(OpenError::Voice)?;
        Self::open_inner(config, host, DEFAULT_RETRY_DELAYS.to_vec(), calls)
    }

    fn open_inner(
        config: BotsConfig,
        host: H,
        retry_delays: Vec<Duration>,
        calls: CallsHub,
    ) -> Result<Self, OpenError> {
        private_dir(&config.state_dir).map_err(|source| OpenError::Io {
            path: config.state_dir.clone(),
            source,
        })?;
        let store = Store::open(&config.state_dir.join(DATABASE))?;
        let composio = ComposioClient::new(config.composio_base_url.clone());
        let poll_interval = config.task_poll_interval.unwrap_or(DEFAULT_TASK_POLL);
        let shared = Arc::new(Shared {
            config,
            retry_delays,
            host,
            store,
            composio,
            calls,
            live: Mutex::new(Live::default()),
            probes: Mutex::new(HashMap::new()),
            local_probes: Mutex::new(HashMap::new()),
            running_tasks: Mutex::new(HashSet::new()),
            runners: Runners::default(),
            reports: broadcast::channel(REPORT_BROADCAST_CAPACITY).0,
        });
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(run_task_scheduler(Arc::downgrade(&shared), poll_interval));
        }
        Ok(Self { shared })
    }

    pub fn runners(&self) -> Runners {
        self.shared.runners.clone()
    }

    pub async fn notify_agent_waiting(
        &self,
        session: SessionId,
        name: &str,
        cwd: &str,
        text: Option<&str>,
    ) {
        self.shared
            .clone()
            .notify_agent_waiting(session, name, cwd, text)
            .await;
    }

    pub(crate) fn bot_store(&self) -> &Store {
        &self.shared.store
    }

    pub(crate) fn bot_host(&self) -> &H {
        &self.shared.host
    }

    pub(crate) fn calls_hub(&self) -> &CallsHub {
        &self.shared.calls
    }

    pub(crate) fn broadcast_bot_report(&self, bot: BotId, message: ChatMessage) {
        let _ = self.shared.reports.send((bot, message));
    }

    pub(crate) async fn run_voice_call_turn(
        &self,
        bot: &Bot,
        user_text: &str,
        is_opening: bool,
        call_id: Option<&str>,
    ) -> Result<String, String> {
        let turn = {
            let mut live = self.shared.live();
            let state = live.bots.entry(bot.id).or_default();
            if state.turn.is_some() {
                return Err("the bot is currently busy with another turn".to_owned());
            }
            let turn = Arc::new(Turn {
                voice: true,
                ..Turn::new()
            });
            state.turn = Some(turn.clone());
            turn
        };
        let recent = self
            .shared
            .store
            .history(bot.id, context::RECENT_MESSAGES)
            .unwrap_or_default();
        let prompt_body = context::voice_call_turn_prompt(&bot.spec.name, user_text, is_opening);
        let input = MessageInput {
            text: prompt_body,
            images: Vec::new(),
            videos: Vec::new(),
            files: Vec::new(),
        };
        let limit = tokio::spawn({
            let turn = turn.clone();
            async move {
                tokio::time::sleep(MAX_TURN).await;
                turn.timed_out.store(true, Ordering::Relaxed);
                turn.stop.cancel();
            }
        });
        let ack_gate = Arc::new(Mutex::new(AckGate::default()));
        let ack_watcher = if !is_opening {
            call_id.map(|cid| {
                self.spawn_voice_ack_watcher(&turn, bot, cid, user_text, ack_gate.clone())
            })
        } else {
            None
        };

        let outcome = self.shared.reply(bot, Some(&input), &recent, &turn).await;
        let spoken_prefix = {
            let mut gate = lock_gate(&ack_gate);
            gate.turn_finished = true;
            if gate.published {
                gate.pre_tool_prefix.clone()
            } else {
                None
            }
        };
        limit.abort();
        let parts = turn.snapshot_parts();
        let next_idle = {
            let mut live = self.shared.live();
            if let Some(state) = live.bots.get_mut(&bot.id) {
                state.idle += 1;
                state.turn = None;
                Some(state.idle)
            } else {
                None
            }
        };
        turn.finish(match &outcome {
            Ok(()) => BotEvent::Finished,
            Err(error) => BotEvent::Failed(error.clone()),
        });
        turn.ended.cancel();
        if let Some(handle) = ack_watcher {
            handle.abort();
        }
        if let Some(idle) = next_idle {
            tokio::spawn(self.shared.clone().stop_when_idle(bot.id, idle));
            if !self.shared.config.compact_after.is_zero() {
                tokio::spawn(self.shared.clone().compact_when_idle(bot.id, idle));
            }
        }
        outcome?;
        let full_reply = parts
            .into_iter()
            .filter_map(|part| match part {
                Part::Text(text) => Some(text),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join(" ");
        let trimmed_full = full_reply.trim();
        if let Some(prefix) = spoken_prefix {
            return Ok(strip_spoken_prefix(trimmed_full, &prefix));
        }
        Ok(trimmed_full.to_owned())
    }

    fn spawn_voice_ack_watcher(
        &self,
        turn: &Turn,
        bot: &Bot,
        call_id: &str,
        user_text: &str,
        ack_gate: Arc<Mutex<AckGate>>,
    ) -> tokio::task::JoinHandle<()> {
        let (_, live_rx) = turn.subscribe();
        let service = self.clone();
        let bot = bot.clone();
        let call_id = call_id.to_owned();
        let user_text = user_text.to_owned();
        let ack_delay = self.calls_hub().ack_delay();
        let ended = turn.ended.clone();
        tokio::spawn(async move {
            let Some(mut rx) = live_rx else {
                return;
            };
            let mut pre_tool_text = String::new();
            let delay = tokio::time::sleep(ack_delay);
            tokio::pin!(delay);
            let dispatch = |ack_text: String, pre_tool_prefix: Option<String>| {
                if lock_gate(&ack_gate).turn_finished {
                    return;
                }
                tokio::spawn(async move {
                    service
                        .publish_call_spoken_ack(
                            &call_id,
                            &bot,
                            ack_text,
                            pre_tool_prefix,
                            ack_gate,
                        )
                        .await;
                });
            };
            loop {
                tokio::select! {
                    () = ended.cancelled() => return,
                    () = &mut delay => {
                        dispatch(fallback_ack_phrase(&user_text).to_owned(), None);
                        return;
                    }
                    received = rx.recv() => match received {
                        Ok(BotEvent::Text(delta)) => {
                            pre_tool_text.push_str(&delta);
                        }
                        Ok(BotEvent::ToolStarted { .. }) => {
                            let clean_pre = sanitize_spoken_text(&pre_tool_text);
                            let (ack_text, pre_tool_prefix) = if !clean_pre.is_empty() {
                                (clean_pre, Some(pre_tool_text))
                            } else {
                                (fallback_ack_phrase(&user_text).to_owned(), None)
                            };
                            dispatch(ack_text, pre_tool_prefix);
                            return;
                        }
                        Ok(BotEvent::Finished | BotEvent::Failed(_)) => return,
                        Ok(_) => {}
                        Err(broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(broadcast::error::RecvError::Closed) => return,
                    }
                }
            }
        })
    }
}

impl<H: Host> Service for BotsService<H> {
    type Family = Bots;

    fn authorize(&self, caller: Caller, request: &BotsRequest) -> Result<(), String> {
        match (caller, request) {
            (Caller::Owner, _) => Ok(()),
            (Caller::Bot(bot), BotsRequest::Act { key, .. })
                if self
                    .shared
                    .live()
                    .keys
                    .get(key)
                    .is_none_or(|owner| *owner == bot) =>
            {
                Ok(())
            }
            (Caller::Bot(_), _) => Err(BOT_TOOLS_ONLY.to_owned()),
            (Caller::Session(caller_session), BotsRequest::Report { session, .. })
                if *session == caller_session =>
            {
                Ok(())
            }
            (Caller::Session(caller_session), BotsRequest::Report { .. }) => Err(format!(
                "session {} may report only as itself",
                caller_session.0
            )),
            (Caller::Session(_), _) => Err("only the owner may manage or talk to bots".to_owned()),
        }
    }

    async fn handle(&self, request: BotsRequest, events: EventSink<Bots>) -> BotsResponse {
        let shared = &self.shared;
        let outcome = match request {
            BotsRequest::List => shared.store.bots().map(|bots| shared.listed(bots)),
            BotsRequest::Providers => Ok(BotsResponse::Providers(shared.providers().await)),
            BotsRequest::Models { provider } => shared.models(&provider).await,
            BotsRequest::Create(spec) => shared.create(spec),
            BotsRequest::Update { bot, spec } => shared.update(bot, spec),
            BotsRequest::Delete(bot) => shared.delete(bot).await,
            BotsRequest::CreateWorker {
                bot,
                name,
                cwd,
                command,
            } => {
                shared
                    .create_worker(
                        bot,
                        NewWorker {
                            name,
                            cwd,
                            command,
                            gh_user: None,
                        },
                    )
                    .await
            }
            BotsRequest::History(bot) => shared.history(bot),
            BotsRequest::Send { bot, text, images } => {
                shared
                    .clone()
                    .send(bot, text, images, Vec::new(), Vec::new(), events)
            }
            BotsRequest::SendWithAttachments {
                bot,
                text,
                images,
                videos,
            } => shared
                .clone()
                .send(bot, text, images, videos, Vec::new(), events),
            BotsRequest::SendWithFiles {
                bot,
                text,
                images,
                videos,
                files,
            } => shared
                .clone()
                .send(bot, text, images, videos, files, events),
            BotsRequest::Attachment { bot, id } => shared.read_attachment(bot, &id),
            BotsRequest::Subscribe(bot) => shared.subscribe(bot, events),
            BotsRequest::Stop(bot) => Ok(shared.stop(bot).await),
            BotsRequest::Clear(bot) => shared.clear(bot),
            BotsRequest::Refresh(bot) => shared.refresh(bot),
            BotsRequest::Memory(bot) => shared.memory(bot),
            BotsRequest::SetMemory { bot, memory } => shared.set_memory(bot, &memory),
            BotsRequest::Screen(bot) => shared.screen(bot).await,
            BotsRequest::Act { key, action } => shared.clone().act(&key, action).await,
            BotsRequest::SetProviderEnabled { provider, enabled } => {
                shared.set_provider_enabled(&provider, enabled).await
            }
            BotsRequest::CheckProviders => Ok(shared.check_providers().await),
            BotsRequest::ComposioStatus(bot) => shared.composio_status(bot).await,
            BotsRequest::ComposioConnect { bot, toolkit } => {
                shared.composio_connect(bot, &toolkit).await
            }
            BotsRequest::ComposioActions { bot, toolkit } => {
                shared.composio_actions(bot, &toolkit).await
            }
            BotsRequest::ListTasks(bot) => shared.list_tasks(bot),
            BotsRequest::CreateTask { bot, spec } => shared.create_task(bot, spec),
            BotsRequest::UpdateTask { bot, task, spec } => shared.update_task(bot, task, spec),
            BotsRequest::DeleteTask { bot, task } => shared.delete_task(bot, task),
            BotsRequest::RunTask { bot, task } => shared.run_task(bot, task).await,
            BotsRequest::Report {
                bot,
                session,
                message,
            } => shared.clone().report(bot, session, &message).await,
            BotsRequest::Watch => Ok(shared.watch(events)),
            BotsRequest::ComposioDisconnect { bot, toolkit } => {
                shared.composio_disconnect(bot, &toolkit).await
            }
            BotsRequest::LocalMcpSet {
                bot,
                name,
                path,
                enabled,
            } => shared.local_mcp_set(bot, &name, &path, enabled).await,
            BotsRequest::ListPeers => shared.list_peers().await,
            BotsRequest::ReceivePeerMessage {
                bot,
                from_place,
                from_bot,
                from_name,
                message,
            } => shared
                .clone()
                .receive_peer_message(bot, from_place, from_bot, from_name, &message),
            BotsRequest::MessagePeerBot {
                target,
                from_place,
                from_bot,
                from_name,
                message,
            } => {
                shared
                    .clone()
                    .message_peer_bot(&target, from_place, from_bot, from_name, &message)
                    .await
            }
        };
        outcome.unwrap_or_else(BotsResponse::Error)
    }
}

impl<H: Host> Shared<H> {
    fn live(&self) -> MutexGuard<'_, Live> {
        lock(&self.live)
    }

    async fn providers(&self) -> Vec<Provider> {
        let env = self.inherited_env().await;
        let listed = providers::load(&self.config.providers_file)
            .into_iter()
            .map(|spec| async {
                let (status, efforts) = match self.status(&spec, &env).await {
                    ProviderStatus::Ready => match self.probe(&spec.id).await {
                        Ok(Probe {
                            signed_out: Some(logins),
                            ..
                        }) => (ProviderStatus::NeedsLogin(logins), Vec::new()),
                        Ok(Probe { efforts, .. }) => (ProviderStatus::Ready, efforts),
                        Err(error) => (ProviderStatus::CannotStart(error), Vec::new()),
                    },
                    status => (status, Vec::new()),
                };
                Provider {
                    status,
                    id: spec.id,
                    label: spec.label,
                    restricted: spec.restricted,
                    efforts,
                }
            });
        futures_util::future::join_all(listed).await
    }

    async fn check_providers(&self) -> BotsResponse {
        self.host.read_login_env_again().await;
        lock(&self.probes).clear();
        BotsResponse::Providers(self.providers().await)
    }

    async fn set_provider_enabled(
        &self,
        provider: &str,
        enabled: bool,
    ) -> Result<BotsResponse, BotsError> {
        if !providers::load(&self.config.providers_file)
            .iter()
            .any(|spec| spec.id == provider)
        {
            return Err(BotsError::UnknownProvider(provider.to_owned()));
        }
        providers::set_enabled(&self.config.providers_file, provider, enabled)
            .map_err(BotsError::Storage)?;
        if !enabled {
            for bot in self.store.bots()? {
                if bot.spec.provider == provider {
                    self.discard_agent(bot.id);
                }
            }
        }
        Ok(BotsResponse::Providers(self.providers().await))
    }

    async fn inherited_env(&self) -> Vec<(String, String)> {
        let login = self.host.login_env().await;
        INHERITED_ENV
            .iter()
            .filter_map(|name| {
                let value = login
                    .iter()
                    .find_map(|(key, value)| (key == name).then(|| value.clone()))
                    .or_else(|| std::env::var(name).ok())?;
                Some(((*name).to_owned(), value))
            })
            .collect()
    }

    async fn status(&self, spec: &ProviderSpec, env: &[(String, String)]) -> ProviderStatus {
        if !spec.enabled {
            return ProviderStatus::TurnedOff;
        }
        if spec.program(path_of(env)).is_none() {
            return ProviderStatus::NotFound {
                command: spec.command.clone(),
                install: spec.install.clone(),
            };
        }
        for entry in spec.vault_env.values() {
            match self.host.password(entry).await {
                Ok(Some(_)) => {}
                Ok(None) => {
                    return ProviderStatus::NeedsVaultEntry {
                        entry: entry.clone(),
                    };
                }
                Err(error) => return ProviderStatus::VaultUnreadable(error),
            }
        }
        ProviderStatus::Ready
    }

    async fn usable_provider(&self, id: &str) -> Result<Usable, BotsError> {
        let spec = providers::load(&self.config.providers_file)
            .into_iter()
            .find(|spec| spec.id == id)
            .ok_or_else(|| BotsError::UnknownProvider(id.to_owned()))?;
        let env = self.inherited_env().await;
        let unusable = |status: &ProviderStatus| BotsError::Unusable {
            provider: id.to_owned(),
            reason: unusable_reason(status),
        };
        let status = self.status(&spec, &env).await;
        if status != ProviderStatus::Ready {
            return Err(unusable(&status));
        }
        let program = spec.program(path_of(&env)).ok_or_else(|| {
            unusable(&ProviderStatus::NotFound {
                command: spec.command.clone(),
                install: spec.install.clone(),
            })
        })?;
        let env = self.agent_env(&spec, env).await?;
        Ok(Usable { spec, program, env })
    }

    async fn agent_env(
        &self,
        spec: &ProviderSpec,
        mut env: Vec<(String, String)>,
    ) -> Result<Vec<(String, String)>, BotsError> {
        env.extend(spec.env.clone());
        for (variable, entry) in &spec.vault_env {
            let password = self
                .host
                .password(entry)
                .await
                .map_err(BotsError::Agent)?
                .ok_or_else(|| BotsError::Unusable {
                    provider: spec.id.clone(),
                    reason: format!("add the vault entry {entry}"),
                })?;
            env.push((variable.clone(), password));
        }
        for (variable, entry) in &spec.optional_vault_env {
            if let Some(password) = self.host.password(entry).await.map_err(BotsError::Agent)? {
                env.push((variable.clone(), password));
            }
        }
        Ok(env)
    }

    async fn models(&self, provider: &str) -> Result<BotsResponse, BotsError> {
        self.usable_provider(provider).await?;
        match self.probe(provider).await {
            Ok(Probe {
                signed_out: None,
                models,
                ..
            }) => Ok(BotsResponse::Models(models)),
            Ok(Probe {
                signed_out: Some(_),
                ..
            }) => Err(BotsError::Unusable {
                provider: provider.to_owned(),
                reason: NEEDS_LOGIN.to_owned(),
            }),
            Err(error) => Err(BotsError::Agent(error)),
        }
    }

    async fn probe(&self, provider: &str) -> Result<Probe, String> {
        if let Some(probe) = lock(&self.probes).get(provider) {
            return probe.clone();
        }
        let probe = match tokio::time::timeout(PROBE_LIMIT, self.run_probe(provider)).await {
            Ok(probe) => probe.map_err(|error| describe(&error)),
            Err(_) => Err(format!(
                "it did not answer within {}s",
                PROBE_LIMIT.as_secs()
            )),
        };
        lock(&self.probes).insert(provider.to_owned(), probe.clone());
        probe
    }

    async fn run_probe(&self, provider: &str) -> Result<Probe, BotsError> {
        let Usable { spec, program, env } = self.usable_provider(provider).await?;
        let probe = self.config.state_dir.join("probe");
        private_dir(&probe).map_err(storage)?;
        let (agent, _updates) = acp::spawn_driver(
            spec.transport,
            Launch {
                mango: &self.config.mango_program,
                program: &program,
                args: &spec.args,
                env,
                cwd: &probe,
                runner: Runner::Probe,
                restricted: true,
            },
            &self.runners,
        )
        .map_err(agent_error)?;
        let initialized = agent.initialize().await.map_err(agent_error)?;
        if initialized["agentCapabilities"]["auth"]
            .get("status")
            .is_some()
        {
            let status = agent
                .request("auth/status", json!({}))
                .await
                .map_err(agent_error)?;
            if status["state"] == "unauthenticated" {
                return Ok(Probe {
                    signed_out: Some(logins(&spec, &initialized)),
                    models: Vec::new(),
                    efforts: Vec::new(),
                });
            }
        }
        let mut params = json!({ "cwd": probe, "mcpServers": [] });
        if let Some(meta) = spec.session_meta(true) {
            params["_meta"] = meta;
        }
        match agent.request("session/new", params).await {
            Ok(session) => Ok(Probe {
                signed_out: None,
                models: context::models(&session),
                efforts: context::efforts(&session),
            }),
            Err(AcpError::Refused {
                code: AUTH_REQUIRED,
                ..
            }) => Ok(Probe {
                signed_out: Some(logins(&spec, &initialized)),
                models: Vec::new(),
                efforts: Vec::new(),
            }),
            Err(error) => Err(agent_error(error)),
        }
    }

    fn agent_failure(&self, provider: &str, error: AcpError) -> BotsError {
        if matches!(
            error,
            AcpError::Refused {
                code: AUTH_REQUIRED,
                ..
            }
        ) {
            lock(&self.probes).remove(provider);
            return BotsError::Unusable {
                provider: provider.to_owned(),
                reason: NEEDS_LOGIN.to_owned(),
            };
        }
        agent_error(error)
    }

    fn classify_agent_failure(&self, provider: &str, error: AcpError) -> ReplyError {
        if matches!(
            error,
            AcpError::Refused {
                code: AUTH_REQUIRED,
                ..
            }
        ) {
            return ReplyError::Fatal(describe(&self.agent_failure(provider, error)));
        }
        let transient_eligible = matches!(error, AcpError::Refused { .. } | AcpError::Stopped(_));
        let raw = error.to_string();
        let sanitized = sanitize_provider_error(&raw);
        if transient_eligible && is_transient_provider_error(&raw) {
            ReplyError::Transient(sanitized)
        } else {
            ReplyError::Fatal(sanitized)
        }
    }

    fn create(&self, mut spec: BotSpec) -> Result<BotsResponse, BotsError> {
        prepare_spec(&mut spec)?;
        Ok(BotsResponse::Bot(self.store.create(spec)?))
    }

    fn update(&self, bot: BotId, mut spec: BotSpec) -> Result<BotsResponse, BotsError> {
        prepare_spec(&mut spec)?;
        let updated = self.store.update(bot, spec)?;
        self.discard_agent(bot);
        Ok(BotsResponse::Bot(updated))
    }

    async fn delete(&self, bot: BotId) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        self.close_workers(bot).await.map_err(BotsError::Agent)?;
        self.store.delete(bot)?;
        let turn = self.discard_agent(bot);
        if let Some(turn) = turn {
            turn.ended.cancelled().await;
        }
        self.live().bots.remove(&bot);
        self.host.close_display(bot).await;
        let workspace = self.workspace(bot);
        match std::fs::remove_dir_all(&workspace) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => eprintln!("bots cannot remove {}: {error}", workspace.display()),
        }
        Ok(BotsResponse::Accepted)
    }

    fn history(&self, bot: BotId) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        let messages = self.store.history(bot, HISTORY)?;
        let replying = self
            .live()
            .bots
            .get(&bot)
            .and_then(|state| state.turn.as_ref())
            .and_then(|turn| turn.active_parts());
        Ok(BotsResponse::History { messages, replying })
    }

    fn memory(&self, bot: BotId) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        Ok(BotsResponse::Memory(self.store.memory(bot)?))
    }

    fn set_memory(&self, bot: BotId, memory: &[String]) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        self.store.set_memory(bot, memory)?;
        self.discard_idle_agent(bot);
        Ok(BotsResponse::Accepted)
    }

    fn clear(&self, bot: BotId) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        if self
            .live()
            .bots
            .get(&bot)
            .is_some_and(|state| state.turn.is_some())
        {
            return Err(BotsError::Busy(bot));
        }
        self.store.clear(bot)?;
        let attachments = self.workspace(bot).join("attachments");
        match std::fs::remove_dir_all(&attachments) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => eprintln!("bots cannot remove {}: {error}", attachments.display()),
        }
        if let Some(state) = self.live().bots.get_mut(&bot) {
            state.unseen_reports.clear();
        }
        self.discard_idle_agent(bot);
        Ok(BotsResponse::Accepted)
    }

    async fn screen(&self, bot: BotId) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        let png = self
            .host
            .open_screen(bot)
            .await
            .map_err(BotsError::Agent)?
            .ok_or_else(|| BotsError::Refused("this bot has no screen open".to_owned()))?;
        Ok(BotsResponse::Acted(Outcome::Image { png }))
    }

    async fn stop(&self, bot: BotId) -> BotsResponse {
        let turn = self
            .live()
            .bots
            .get(&bot)
            .and_then(|state| state.turn.clone());
        if let Some(turn) = turn {
            turn.stop.cancel();
            let _ =
                tokio::time::timeout(STOP_GRACE + Duration::from_secs(2), turn.ended.cancelled())
                    .await;
        }
        BotsResponse::Accepted
    }

    async fn report(
        self: Arc<Self>,
        bot: BotId,
        session: SessionId,
        message: &str,
    ) -> Result<BotsResponse, BotsError> {
        let trimmed = message.trim();
        if trimmed.is_empty() {
            return Err(BotsError::Refused("the report message is empty".to_owned()));
        }
        if message.len() > MAX_TEXT_BYTES {
            return Err(BotsError::Refused(
                "the report message is too long".to_owned(),
            ));
        }
        let bot_record = self.store.bot(bot)?;
        let agents = self.host.agents().await.map_err(BotsError::Agent)?;
        let caller = agents
            .iter()
            .find(|owned| owned.info.id == session)
            .ok_or_else(|| BotsError::Refused(format!("unknown session {}", session.0)))?;
        if caller.owner_bot != Some(bot) {
            return Err(BotsError::Refused(format!(
                "session {} is not a worker of bot {}",
                session.0, bot.0
            )));
        }
        let bot_name = bot_record.spec.name.clone();
        let agent_name = caller.info.name.clone();
        let entry = ChatMessage {
            role: Role::Agent {
                session,
                name: agent_name.clone(),
                program: caller.info.program.clone(),
            },
            parts: vec![Part::Text(trimmed.to_owned())],
            sent_at_ms: now_ms(),
        };
        let response = self.clone().deliver_incoming(bot_record, entry)?;
        self.host.notify_bot(BotNotification {
            bot,
            bot_name,
            kind: BotNotificationKind::AgentReport {
                session,
                agent_name,
                text: trimmed.to_owned(),
            },
        });
        Ok(response)
    }

    async fn notify_agent_waiting(
        self: Arc<Self>,
        session: SessionId,
        name: &str,
        cwd: &str,
        text: Option<&str>,
    ) {
        let agents = match self.host.agents().await {
            Ok(agents) => agents,
            Err(error) => {
                eprintln!(
                    "bots cannot list agents for waiting session {}: {error}",
                    session.0
                );
                return;
            }
        };
        let Some(waiting) = agents.iter().find(|owned| owned.info.id == session) else {
            return;
        };
        let Some(bot) = waiting.owner_bot else {
            return;
        };
        let program = waiting.info.program.clone();
        let detail = match text.map(str::trim).filter(|value| !value.is_empty()) {
            Some(detail) => detail.to_owned(),
            None => self
                .host
                .read(session, WAITING_ALERT_READ_LINES)
                .await
                .ok()
                .map(|raw| raw.trim().to_owned())
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| "The agent is waiting for interactive input.".to_owned()),
        };
        let alert_text = format!(
            "Agent is waiting for interactive approval/input in {cwd}.\n{detail}\n\
             Ask the owner how to proceed right away (or inspect with read_agent) before the CLI times out."
        );
        let now = Instant::now();
        let Ok(bot_record) = self.store.bot(bot) else {
            return;
        };
        {
            let mut live = self.live();
            let key = (bot, session);
            if live.waiting_alerts.get(&key).is_some_and(|(last, at)| {
                last == &detail && now.duration_since(*at) < WAITING_ALERT_DEDUP
            }) {
                return;
            }
            live.waiting_alerts.insert(key, (detail.clone(), now));
        }
        let bot_name = bot_record.spec.name.clone();
        let entry = ChatMessage {
            role: Role::Agent {
                session,
                name: name.to_owned(),
                program,
            },
            parts: vec![Part::Text(alert_text.clone())],
            sent_at_ms: now_ms(),
        };
        if let Err(error) = self.clone().deliver_incoming(bot_record, entry) {
            eprintln!(
                "bots cannot deliver waiting alert for session {} to bot {}: {error:?}",
                session.0, bot.0
            );
            return;
        }
        self.host.notify_bot(BotNotification {
            bot,
            bot_name,
            kind: BotNotificationKind::AgentReport {
                session,
                agent_name: name.to_owned(),
                text: alert_text,
            },
        });
    }

    fn deliver_incoming(
        self: Arc<Self>,
        bot_record: Bot,
        entry: ChatMessage,
    ) -> Result<BotsResponse, BotsError> {
        let bot = bot_record.id;
        self.store.add_message(bot, &entry)?;
        let wake_turn = {
            let mut live = self.live();
            let state = live.bots.entry(bot).or_default();
            state.unseen_reports.push(entry.clone());
            if state.turn.is_none() {
                let turn = Arc::new(Turn::new());
                state.idle += 1;
                state.turn = Some(turn.clone());
                Some(turn)
            } else {
                None
            }
        };
        let _ = self.reports.send((bot, entry));
        if let Some(turn) = wake_turn {
            tokio::spawn(self.run_turn(bot_record, None, turn));
        }
        Ok(BotsResponse::Accepted)
    }

    async fn all_peer_bots(&self) -> Result<Vec<PeerBot>, BotsError> {
        let local_place = self.host.place_name().await;
        let bots = self.store.bots()?;
        let mut all: Vec<PeerBot> = {
            let live = self.live();
            bots.into_iter()
                .map(|bot| PeerBot {
                    place: local_place.clone(),
                    replying: live
                        .bots
                        .get(&bot.id)
                        .is_some_and(|state| state.turn.is_some()),
                    bot: bot.id,
                    name: bot.spec.name,
                    provider: bot.spec.provider,
                    local: true,
                })
                .collect()
        };
        all.extend(self.host.peer_bots().await);
        Ok(all)
    }

    async fn list_peers(&self) -> Result<BotsResponse, BotsError> {
        Ok(BotsResponse::PeerBots(self.all_peer_bots().await?))
    }

    fn receive_peer_message(
        self: Arc<Self>,
        bot: BotId,
        from_place: String,
        from_bot: BotId,
        from_name: String,
        message: &str,
    ) -> Result<BotsResponse, BotsError> {
        let trimmed = message.trim();
        if trimmed.is_empty() {
            return Err(BotsError::Refused("the message is empty".to_owned()));
        }
        if message.len() > MAX_TEXT_BYTES {
            return Err(BotsError::Refused("the message is too long".to_owned()));
        }
        let bot_record = self.store.bot(bot)?;
        let sender_name = from_name.trim();
        let entry = ChatMessage {
            role: Role::PeerBot {
                place: from_place.trim().to_owned(),
                bot: from_bot,
                name: if sender_name.is_empty() {
                    format!("Bot #{}", from_bot.0)
                } else {
                    sender_name.to_owned()
                },
            },
            parts: vec![Part::Text(trimmed.to_owned())],
            sent_at_ms: now_ms(),
        };
        self.deliver_incoming(bot_record, entry)
    }

    async fn message_peer_bot(
        self: Arc<Self>,
        target: &str,
        from_place: String,
        from_bot: Option<BotId>,
        from_name: String,
        message: &str,
    ) -> Result<BotsResponse, BotsError> {
        let trimmed = message.trim();
        if trimmed.is_empty() {
            return Err(BotsError::Refused("the message is empty".to_owned()));
        }
        if message.len() > MAX_TEXT_BYTES {
            return Err(BotsError::Refused("the message is too long".to_owned()));
        }
        let bots = self.all_peer_bots().await?;
        let destination = resolve_target(&bots, target)
            .map_err(BotsError::Refused)?
            .clone();
        if destination.local && from_bot == Some(destination.bot) {
            return Err(BotsError::Refused(
                "a bot cannot send a message to itself".to_owned(),
            ));
        }
        let origin_place = if from_place.trim().is_empty() {
            self.host.place_name().await
        } else {
            from_place.trim().to_owned()
        };
        let origin_bot = from_bot.unwrap_or(BotId(0));
        let origin_name = if from_name.trim().is_empty() {
            "owner".to_owned()
        } else {
            from_name.trim().to_owned()
        };
        if destination.local {
            self.receive_peer_message(
                destination.bot,
                origin_place,
                origin_bot,
                origin_name,
                trimmed,
            )?;
        } else {
            self.host
                .send_peer_bot_message(
                    &destination.place,
                    destination.bot,
                    &origin_place,
                    origin_bot,
                    &origin_name,
                    trimmed,
                )
                .await
                .map_err(BotsError::Agent)?;
        }
        Ok(BotsResponse::PeerBotDelivered {
            place: destination.place,
            bot: destination.bot,
            name: destination.name,
        })
    }

    fn watch(&self, events: EventSink<Bots>) -> BotsResponse {
        let mut receiver = self.reports.subscribe();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    () = events.closed() => break,
                    received = receiver.recv() => match received {
                        Ok((bot, message)) => {
                            if events.send(BotEvent::Report { bot, message }).await.is_err() {
                                break;
                            }
                        }
                        Err(broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(broadcast::error::RecvError::Closed) => break,
                    },
                }
            }
        });
        BotsResponse::Accepted
    }

    fn refresh(&self, bot: BotId) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        let mut live = self.live();
        let live = &mut *live;
        if let Some(state) = live.bots.get_mut(&bot) {
            if state.turn.is_some() {
                state.refresh = true;
            } else if let Some(running) = state.agent.take() {
                live.keys.remove(&running.key);
            }
        }
        Ok(BotsResponse::Accepted)
    }

    fn fallback_due(&self, running: &Running) -> bool {
        let policy = self.config.refresh;
        (running.fallback && policy.after_turns > 0 && running.turns >= policy.after_turns)
            || (!policy.after.is_zero() && running.started.elapsed() >= policy.after)
    }

    fn discard_agent(&self, bot: BotId) -> Option<Arc<Turn>> {
        let turn = self
            .live()
            .bots
            .get(&bot)
            .and_then(|state| state.turn.clone());
        if let Some(turn) = &turn {
            turn.discard.store(true, Ordering::Relaxed);
            turn.stop.cancel();
        }
        self.discard_idle_agent(bot);
        turn
    }

    fn listed(&self, bots: Vec<Bot>) -> BotsResponse {
        let live = self.live();
        BotsResponse::Bots(
            bots.into_iter()
                .map(|bot| ListedBot {
                    replying: live
                        .bots
                        .get(&bot.id)
                        .is_some_and(|state| state.turn.is_some()),
                    bot,
                })
                .collect(),
        )
    }

    fn discard_idle_agent(&self, bot: BotId) {
        let mut live = self.live();
        let running = live.bots.get_mut(&bot).and_then(|state| state.agent.take());
        if let Some(running) = running {
            live.keys.remove(&running.key);
        }
    }

    fn send(
        self: Arc<Self>,
        bot: BotId,
        text: String,
        images: Vec<BotImage>,
        videos: Vec<BotVideo>,
        files: Vec<BotFile>,
        events: EventSink<Bots>,
    ) -> Result<BotsResponse, BotsError> {
        validate_message_input(&text, &images, &videos, &files)?;
        let bot = self.store.bot(bot)?;
        let turn = Arc::new(Turn::new());
        let (replay, rx) = turn.subscribe();
        {
            let mut live = self.live();
            let state = live.bots.entry(bot.id).or_default();
            if state.turn.is_some() {
                return Err(BotsError::Busy(bot.id));
            }
            state.idle += 1;
            state.turn = Some(turn.clone());
        }
        let persisted_videos = match self.persist_video_attachments(bot.id, videos) {
            Ok(persisted) => persisted,
            Err(error) => {
                let mut live = self.live();
                if let Some(state) = live.bots.get_mut(&bot.id) {
                    state.turn = None;
                }
                return Err(error);
            }
        };
        let persisted_files = match self.persist_file_attachments(bot.id, files) {
            Ok(persisted) => persisted,
            Err(error) => {
                let mut live = self.live();
                if let Some(state) = live.bots.get_mut(&bot.id) {
                    state.turn = None;
                }
                return Err(error);
            }
        };
        tokio::spawn(forward_events(events, replay, rx));
        tokio::spawn(self.run_turn(
            bot,
            Some(MessageInput {
                text,
                images,
                videos: persisted_videos,
                files: persisted_files,
            }),
            turn,
        ));
        Ok(BotsResponse::Accepted)
    }

    fn read_attachment(&self, bot: BotId, id: &str) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        if !is_valid_attachment_id(id) {
            return Err(BotsError::Refused("invalid attachment id".to_owned()));
        }
        let mime_type = std::path::Path::new(id)
            .extension()
            .and_then(|ext| ext.to_str())
            .and_then(attachment_mime_from_extension)
            .unwrap_or("application/octet-stream");
        let path = self.workspace(bot).join("attachments").join(id);
        let file = std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32)
            .open(&path)
            .map_err(|error| {
                if error.kind() == io::ErrorKind::NotFound || error.raw_os_error() == Some(40) {
                    BotsError::Refused("attachment not found".to_owned())
                } else {
                    storage(error)
                }
            })?;
        let metadata = file.metadata().map_err(storage)?;
        if !metadata.is_file() {
            return Err(BotsError::Refused("attachment not found".to_owned()));
        }
        if metadata.len() > MAX_DOCUMENT_BYTES as u64 {
            return Err(BotsError::Refused(
                "attachment exceeds size limit".to_owned(),
            ));
        }
        let mut data = Vec::new();
        io::Read::read_to_end(&mut { file }, &mut data).map_err(storage)?;
        Ok(BotsResponse::Attachment {
            mime_type: mime_type.to_owned(),
            name: Some(id.to_owned()),
            data,
        })
    }

    fn subscribe(&self, bot: BotId, events: EventSink<Bots>) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        let turn = self
            .live()
            .bots
            .get(&bot)
            .and_then(|state| state.turn.clone());
        let Some(turn) = turn else {
            return Ok(BotsResponse::Idle);
        };
        let (replay, rx) = turn.subscribe();
        tokio::spawn(forward_events(events, replay, rx));
        Ok(BotsResponse::Accepted)
    }

    async fn run_turn(
        self: Arc<Self>,
        bot: Bot,
        mut input: Option<MessageInput>,
        mut turn: Arc<Turn>,
    ) {
        loop {
            let recent = self.store.history(bot.id, context::RECENT_MESSAGES);
            if let Some(message) = &input {
                let mut user_parts: Vec<Part> = message
                    .images
                    .iter()
                    .map(|image| Part::Image {
                        mime_type: image.mime_type.clone(),
                        name: image.name.clone(),
                        data: image.data.clone(),
                    })
                    .collect();
                user_parts.extend(message.videos.iter().map(|video| Part::Video {
                    mime_type: video.mime_type.clone(),
                    name: video.name.clone(),
                    size: video.size,
                    attachment_id: video.attachment_id.clone(),
                }));
                user_parts.extend(message.files.iter().map(|file| Part::File {
                    mime_type: file.mime_type.clone(),
                    name: file.name.clone(),
                    size: file.size,
                    attachment_id: file.attachment_id.clone(),
                }));
                if !message.text.is_empty() {
                    user_parts.push(Part::Text(message.text.clone()));
                }
                let user = ChatMessage {
                    role: Role::User,
                    parts: user_parts,
                    sent_at_ms: now_ms(),
                };
                if let Err(error) = self.store.add_message(bot.id, &user) {
                    eprintln!("bots cannot store a message of bot {}: {error:?}", bot.id.0);
                }
            }
            let limit = tokio::spawn({
                let turn = turn.clone();
                async move {
                    tokio::time::sleep(MAX_TURN).await;
                    turn.timed_out.store(true, Ordering::Relaxed);
                    turn.stop.cancel();
                }
            });
            let mut outcome = match recent {
                Ok(recent) => self.reply(&bot, input.as_ref(), &recent, &turn).await,
                Err(error) => Err(describe(&error)),
            };
            limit.abort();
            if turn.timed_out.load(Ordering::Relaxed) {
                outcome = Err(format!(
                    "stopped after {} minutes; a reply may run at most that long",
                    MAX_TURN.as_secs() / 60
                ));
            }
            let mut parts = turn.snapshot_parts();
            let reply_snippet = parts.iter().rev().find_map(|part| match part {
                Part::Text(text) => {
                    let trimmed = text.trim();
                    (!trimmed.is_empty()).then(|| trimmed.to_owned())
                }
                _ => None,
            });
            if let Err(error) = &outcome {
                parts.push(Part::Text(format!("\n\n[{error}]")));
            }
            if !parts.is_empty() {
                let reply = ChatMessage {
                    role: Role::Bot,
                    parts,
                    sent_at_ms: now_ms(),
                };
                if let Err(error) = self.store.add_message(bot.id, &reply) {
                    eprintln!("bots cannot store a reply of bot {}: {error:?}", bot.id.0);
                }
            }
            let discarded = turn.discard.load(Ordering::Relaxed);
            let timed_out = turn.timed_out.load(Ordering::Relaxed);
            let stopped_by_owner = turn.stop.is_cancelled() && !timed_out;
            let stopped_or_discarded = turn.stop.is_cancelled() || discarded || timed_out;
            let next = {
                let mut live = self.live();
                live.bots.get_mut(&bot.id).map(|state| {
                    state.idle += 1;
                    if input.is_none() && outcome.is_err() {
                        state.unseen_reports.clear();
                    }
                    if !stopped_or_discarded && outcome.is_ok() && !state.unseen_reports.is_empty()
                    {
                        let chained = Arc::new(Turn::new());
                        state.turn = Some(chained.clone());
                        Ok(chained)
                    } else {
                        state.turn = None;
                        Err((state.idle, state.unseen_reports.is_empty()))
                    }
                })
            };
            match &outcome {
                Ok(()) if !stopped_or_discarded && !matches!(next, Some(Ok(_))) => {
                    self.host.notify_bot(BotNotification {
                        bot: bot.id,
                        bot_name: bot.spec.name.clone(),
                        kind: BotNotificationKind::Finished {
                            snippet: reply_snippet,
                        },
                    });
                }
                Err(error) if !discarded && !stopped_by_owner => {
                    self.host.notify_bot(BotNotification {
                        bot: bot.id,
                        bot_name: bot.spec.name.clone(),
                        kind: BotNotificationKind::Failed {
                            error: error.clone(),
                        },
                    });
                }
                _ => {}
            }
            turn.finish(match outcome {
                Ok(()) => BotEvent::Finished,
                Err(error) => BotEvent::Failed(error),
            });
            turn.ended.cancel();
            match next {
                Some(Ok(chained)) => {
                    input = None;
                    turn = chained;
                }
                Some(Err((idle, can_compact))) => {
                    tokio::spawn(self.clone().stop_when_idle(bot.id, idle));
                    if can_compact {
                        tokio::spawn(self.compact_when_idle(bot.id, idle));
                    }
                    break;
                }
                None => break,
            }
        }
    }

    async fn stop_when_idle(self: Arc<Self>, bot: BotId, idle: u64) {
        tokio::time::sleep(IDLE_STOP).await;
        let still_idle = self
            .live()
            .bots
            .get(&bot)
            .is_some_and(|state| state.idle == idle && state.turn.is_none());
        if still_idle {
            self.discard_idle_agent(bot);
        }
    }

    async fn compact_when_idle(self: Arc<Self>, bot: BotId, idle: u64) {
        if self.config.compact_min_messages == 0 {
            return;
        }
        tokio::time::sleep(self.config.compact_after).await;
        self.compact_if_idle(bot, idle);
    }

    fn compact_if_idle(&self, bot: BotId, idle: u64) {
        let compacted = {
            let mut live = self.live();
            let still_idle = live.bots.get(&bot).is_some_and(|state| {
                state.idle == idle && state.turn.is_none() && state.unseen_reports.is_empty()
            });
            if !still_idle {
                return;
            }
            let Ok((previous, uncompacted)) = self.store.uncompacted(bot) else {
                return;
            };
            if uncompacted.len() < self.config.compact_min_messages {
                return;
            }
            let summary = context::compaction_summary(previous.as_ref(), &uncompacted);
            let entry = ChatMessage {
                role: Role::Compaction,
                parts: vec![Part::Text(summary)],
                sent_at_ms: now_ms(),
            };
            if let Err(error) = self.store.add_message(bot, &entry) {
                eprintln!("bots cannot store compaction for bot {}: {error:?}", bot.0);
                return;
            }
            let mut dropped_key = None;
            if let Some(state) = live.bots.get_mut(&bot) {
                state.idle += 1;
                state.unseen_reports.clear();
                if let Some(running) = state.agent.take() {
                    dropped_key = Some(running.key);
                }
            }
            if let Some(key) = dropped_key {
                live.keys.remove(&key);
            }
            entry
        };
        let _ = self.reports.send((bot, compacted));
    }

    async fn reply(
        &self,
        bot: &Bot,
        input: Option<&MessageInput>,
        recent: &[ChatMessage],
        turn: &Turn,
    ) -> Result<(), String> {
        let unseen = self
            .live()
            .bots
            .get_mut(&bot.id)
            .map(|state| std::mem::take(&mut state.unseen_reports))
            .unwrap_or_default();
        let mut attempt = 0;
        loop {
            match self.reply_once(bot, input, recent, &unseen, turn).await {
                Ok(()) => return Ok(()),
                Err(ReplyError::Transient(_))
                    if attempt < self.retry_delays.len()
                        && !turn.has_output()
                        && !turn.stop.is_cancelled()
                        && !turn.discard.load(Ordering::Relaxed)
                        && !turn.timed_out.load(Ordering::Relaxed) =>
                {
                    let delay = self.retry_delays[attempt];
                    attempt += 1;
                    tokio::select! {
                        () = tokio::time::sleep(delay) => {}
                        () = turn.stop.cancelled() => return Ok(()),
                    }
                    if turn.discard.load(Ordering::Relaxed)
                        || turn.timed_out.load(Ordering::Relaxed)
                    {
                        return Ok(());
                    }
                }
                Err(error) => return Err(error.into_message()),
            }
        }
    }

    async fn reply_once(
        &self,
        bot: &Bot,
        input: Option<&MessageInput>,
        recent: &[ChatMessage],
        unseen: &[ChatMessage],
        turn: &Turn,
    ) -> Result<(), ReplyError> {
        let idle = {
            let mut live = self.live();
            let state = live.bots.get_mut(&bot.id);
            let stale = state
                .as_ref()
                .is_some_and(|state| state.refresh && !turn.voice);
            let idle = state.and_then(|state| state.agent.take());
            match idle {
                Some(running) if stale || running.agent.is_stopped() => {
                    live.keys.remove(&running.key);
                    None
                }
                idle => idle,
            }
        };
        let mut running = match idle {
            Some(running) => running,
            None => tokio::select! {
                started = self.start(bot) => started?,
                () = turn.stop.cancelled() => return Ok(()),
            },
        };
        if turn.stop.is_cancelled() {
            if !turn.discard.load(Ordering::Relaxed) && !running.agent.is_stopped() {
                let mut live = self.live();
                if live.keys.contains_key(&running.key) {
                    live.bots.entry(bot.id).or_default().agent = Some(running);
                }
            } else {
                self.live().keys.remove(&running.key);
            }
            return Ok(());
        }
        let (body, images, videos, files) = match input {
            Some(message) => (
                context::with_reports(unseen, &message.text),
                message.images.as_slice(),
                message.videos.as_slice(),
                message.files.as_slice(),
            ),
            None => (context::report_prompt(unseen), &[][..], &[][..], &[][..]),
        };
        let body = context::with_turn_reminder(bot, &body);
        let prompt_text = if running.primed {
            body
        } else {
            let memory = match self.store.memory(bot.id) {
                Ok(memory) => memory,
                Err(error) => {
                    self.live().keys.remove(&running.key);
                    return Err(ReplyError::Fatal(describe(&error)));
                }
            };
            let mut system = context::system_prompt(bot, &self.workspace(bot.id));
            if let Ok(workers) = self.workers(bot.id).await
                && !workers.is_empty()
            {
                system.push_str(&context::live_workers(&workers));
            }
            let prior_recent = context::without_unseen(recent, unseen);
            context::first_prompt(Some(&system), &memory, &prior_recent, &body)
        };
        let blocks =
            match self.prompt_blocks(bot.id, running.caps, prompt_text, images, videos, files) {
                Ok(blocks) => blocks,
                Err(error) => {
                    self.live().keys.remove(&running.key);
                    return Err(ReplyError::Fatal(error));
                }
            };
        running.primed = true;
        let result = self.prompt(&mut running, blocks, turn).await;
        match result {
            Ok(()) if !turn.discard.load(Ordering::Relaxed) && !running.agent.is_stopped() => {
                running.turns += 1;
                let mut live = self.live();
                let refresh = live.bots.get_mut(&bot.id).is_some_and(|state| {
                    state.refresh |= turn.compacted.load(Ordering::Relaxed);
                    state.refresh
                });
                if !turn.voice && (refresh || self.fallback_due(&running)) {
                    live.keys.remove(&running.key);
                } else if live.keys.contains_key(&running.key) {
                    live.bots.entry(bot.id).or_default().agent = Some(running);
                }
                Ok(())
            }
            Ok(()) => {
                self.live().keys.remove(&running.key);
                Ok(())
            }
            Err(error) => {
                self.live().keys.remove(&running.key);
                Err(self.classify_agent_failure(&bot.spec.provider, error))
            }
        }
    }

    fn prompt_blocks(
        &self,
        bot: BotId,
        caps: PromptCaps,
        prompt_text: String,
        images: &[BotImage],
        videos: &[PersistedAttachment],
        files: &[PersistedAttachment],
    ) -> Result<Vec<Value>, String> {
        let mut notes = Vec::new();
        if !caps.image && !images.is_empty() {
            let paths = self.write_workspace_attachments(bot, images)?;
            notes.push(format!(
                "Attached image files in your workspace (read these files directly):\n{}",
                paths
                    .iter()
                    .map(|path| format!("- {path}"))
                    .collect::<Vec<_>>()
                    .join("\n")
            ));
        }
        if !videos.is_empty() {
            let lines = videos
                .iter()
                .map(|video| {
                    let display_name = video
                        .name
                        .as_deref()
                        .unwrap_or(video.attachment_id.as_str());
                    format!(
                        "- attachments/{} (name: {}, mime: {}, size: {} bytes, path: {})",
                        video.attachment_id,
                        display_name,
                        video.mime_type,
                        video.size,
                        video.abs_path.display()
                    )
                })
                .collect::<Vec<_>>()
                .join("\n");
            notes.push(format!(
                "Attached video files in your workspace (read or inspect these files directly, e.g. with ffprobe/ffmpeg):\n{lines}"
            ));
        }

        let (file_blocks, file_notes) = file_content_blocks(files, caps.embedded);
        if !file_notes.is_empty() {
            notes.push(format!(
                "Attached files in your workspace (read these files directly):\n{}",
                file_notes.join("\n")
            ));
        }

        let combined_text = if notes.is_empty() {
            prompt_text
        } else if prompt_text.trim().is_empty() {
            notes.join("\n\n")
        } else {
            format!("{prompt_text}\n\n{}", notes.join("\n\n"))
        };

        let mut blocks = Vec::new();
        let has_native_media =
            (caps.image && !images.is_empty()) || (caps.video && !videos.is_empty());
        if !combined_text.is_empty() || (!has_native_media && file_blocks.is_empty()) {
            blocks.push(json!({ "type": "text", "text": combined_text }));
        }
        if caps.image {
            for image in images {
                blocks.push(json!({
                    "type": "image",
                    "data": STANDARD.encode(&image.data),
                    "mimeType": image.mime_type,
                }));
            }
        }
        if caps.video {
            for video in videos {
                blocks.push(json!({
                    "type": "video",
                    "data": STANDARD.encode(&video.data),
                    "mimeType": video.mime_type,
                }));
            }
        }
        blocks.extend(file_blocks);
        Ok(blocks)
    }

    fn persist_video_attachments(
        &self,
        bot: BotId,
        videos: Vec<BotVideo>,
    ) -> Result<Vec<PersistedAttachment>, BotsError> {
        self.persist_attachment_items(
            bot,
            videos
                .into_iter()
                .map(|video| (video.mime_type, video.name, video.data))
                .collect(),
            |mime, _| video_extension(mime).unwrap_or("bin").to_owned(),
            "video",
        )
    }

    fn persist_file_attachments(
        &self,
        bot: BotId,
        files: Vec<BotFile>,
    ) -> Result<Vec<PersistedAttachment>, BotsError> {
        self.persist_attachment_items(
            bot,
            files
                .into_iter()
                .map(|file| (sanitize_mime_type(&file.mime_type), file.name, file.data))
                .collect(),
            attachment_extension,
            "file",
        )
    }

    fn persist_attachment_items(
        &self,
        bot: BotId,
        items: Vec<(String, Option<String>, Vec<u8>)>,
        ext_of: impl Fn(&str, Option<&str>) -> String,
        default_stem: &'static str,
    ) -> Result<Vec<PersistedAttachment>, BotsError> {
        if items.is_empty() {
            return Ok(Vec::new());
        }
        let dir = self.workspace(bot).join("attachments");
        private_dir(&dir).map_err(storage)?;
        let stamp = now_ms();
        let mut persisted = Vec::with_capacity(items.len());
        for (mime_type, name, data) in items {
            let ext = ext_of(&mime_type, name.as_deref());
            let seq = ATTACHMENT_SEQ.fetch_add(1, Ordering::Relaxed);
            let filename =
                safe_attachment_filename(stamp, seq, name.as_deref(), &ext, default_stem);
            let abs_path = dir.join(&filename);
            std::fs::write(&abs_path, &data).map_err(storage)?;
            let size = data.len() as u64;
            persisted.push(PersistedAttachment {
                mime_type,
                name,
                size,
                attachment_id: filename,
                abs_path,
                data,
            });
        }
        Ok(persisted)
    }

    fn write_workspace_attachments(
        &self,
        bot: BotId,
        images: &[BotImage],
    ) -> Result<Vec<String>, String> {
        let dir = self.workspace(bot).join("attachments");
        private_dir(&dir).map_err(|error| error.to_string())?;
        let stamp = now_ms();
        let mut paths = Vec::with_capacity(images.len());
        for image in images {
            let ext = image_extension(&image.mime_type).unwrap_or("bin");
            let seq = ATTACHMENT_SEQ.fetch_add(1, Ordering::Relaxed);
            let filename =
                safe_attachment_filename(stamp, seq, image.name.as_deref(), ext, "image");
            let target = dir.join(&filename);
            std::fs::write(&target, &image.data).map_err(|error| error.to_string())?;
            paths.push(target.display().to_string());
        }
        Ok(paths)
    }

    async fn prompt(
        &self,
        running: &mut Running,
        blocks: Vec<Value>,
        turn: &Turn,
    ) -> Result<(), AcpError> {
        let request = running.agent.request(
            "session/prompt",
            json!({
                "sessionId": running.session,
                "prompt": blocks,
            }),
        );
        tokio::pin!(request);
        let mut cancelled_at: Option<Instant> = None;
        let result = loop {
            let grace = async {
                match cancelled_at {
                    Some(at) => tokio::time::sleep_until(at + STOP_GRACE).await,
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                Some(update) = running.updates.recv() => self.apply(turn, &update),
                result = &mut request => break result.map(|_| ()),
                () = turn.stop.cancelled(), if cancelled_at.is_none() => {
                    running.agent.notify("session/cancel", json!({ "sessionId": running.session }));
                    cancelled_at = Some(Instant::now());
                }
                () = grace => break Err(AcpError::Stopped(" after it did not answer the stop".to_owned())),
            }
        };
        while let Ok(update) = running.updates.try_recv() {
            self.apply(turn, &update);
        }
        result
    }

    async fn start(&self, bot: &Bot) -> Result<Running, ReplyError> {
        let Usable { spec, program, env } = self
            .usable_provider(&bot.spec.provider)
            .await
            .map_err(|error| ReplyError::Fatal(describe(&error)))?;
        let private = self.workspace(bot.id);
        private_dir(&private).map_err(|error| ReplyError::Fatal(describe(&storage(error))))?;
        let workspace = match bot.spec.workspace.as_deref() {
            Some(dir) => {
                check_workspace(dir).map_err(ReplyError::Fatal)?;
                PathBuf::from(dir)
            }
            None => private,
        };
        let key = random_key().map_err(|error| ReplyError::Fatal(describe(&error)))?;
        let (agent, updates) = acp::spawn_driver(
            spec.transport,
            Launch {
                mango: &self.config.mango_program,
                program: &program,
                args: &spec.args,
                env,
                cwd: &workspace,
                runner: Runner::Bot(bot.id),
                restricted: spec.restricted,
            },
            &self.runners,
        )
        .map_err(|error| ReplyError::Fatal(describe(&agent_error(error))))?;
        let initialized = agent
            .initialize()
            .await
            .map_err(|error| self.classify_agent_failure(&spec.id, error))?;
        let capabilities = &initialized["agentCapabilities"]["promptCapabilities"];
        let caps = PromptCaps {
            image: capabilities["image"].as_bool().unwrap_or(false),
            video: capabilities["video"].as_bool().unwrap_or(false),
            embedded: capabilities["embeddedContext"].as_bool().unwrap_or(false),
        };
        let mode = context::system_prompt_mode(&initialized);
        let mut params = json!({
            "cwd": workspace,
            "mcpServers": [{
                "name": "mango",
                "command": self.config.mango_program,
                "args": ["bot-tools"],
                "env": [
                    { "name": "MANGO_BOT_KEY", "value": key },
                    { "name": "MANGO_SOCK", "value": self.config.daemon_socket },
                ],
            }],
        });
        if let Some(mode) = mode {
            params["systemPrompt"] = json!({
                "mode": mode,
                "content": [{ "type": "text", "text": context::system_prompt(bot, &self.workspace(bot.id)) }],
            });
        }
        if let Some(meta) = spec.session_meta(spec.restricted) {
            params["_meta"] = meta;
        }
        let session = agent
            .request("session/new", params)
            .await
            .map_err(|error| self.classify_agent_failure(&spec.id, error))?;
        let session_id = session
            .get("sessionId")
            .and_then(Value::as_str)
            .ok_or_else(|| ReplyError::Fatal("the agent returned no session".to_owned()))?
            .to_owned();
        let mut updated = None;
        if let Some(model) = &bot.spec.model
            && let Some((method, params)) = context::model_choice(&session, &session_id, model)
        {
            updated = Some(
                agent
                    .request(method, params)
                    .await
                    .map_err(|error| self.classify_agent_failure(&spec.id, error))?,
            );
        }
        if let Some(effort) = &bot.spec.effort
            && let Some((method, params)) = updated
                .as_ref()
                .and_then(|response| context::effort_choice(response, &session_id, effort))
                .or_else(|| context::effort_choice(&session, &session_id, effort))
        {
            agent
                .request(method, params)
                .await
                .map_err(|error| self.classify_agent_failure(&spec.id, error))?;
        }
        {
            let mut live = self.live();
            live.keys.insert(key.clone(), bot.id);
            if let Some(state) = live.bots.get_mut(&bot.id) {
                state.refresh = false;
            }
        }
        Ok(Running {
            agent,
            updates,
            session: session_id,
            key,
            primed: false,
            caps,
            started: Instant::now(),
            turns: 0,
            fallback: !spec.compaction,
        })
    }

    fn apply(&self, turn: &Turn, update: &Value) {
        let update = &update["update"];
        match update["sessionUpdate"].as_str() {
            Some("agent_message_chunk") => {
                let Some(delta) = update["content"]["text"].as_str() else {
                    return;
                };
                turn.push_text(false, delta);
            }
            Some("agent_thought_chunk") => {
                let Some(delta) = update["content"]["text"].as_str() else {
                    return;
                };
                turn.push_text(true, delta);
            }
            Some("tool_call" | "tool_call_update") => {
                self.apply_tool_update(turn, update);
            }
            Some("compaction_update") if update["status"] == "completed" => {
                turn.compacted.store(true, Ordering::Relaxed);
            }
            _ => {}
        }
    }

    fn apply_tool_update(&self, turn: &Turn, update: &Value) {
        let Some(call_id) = update["toolCallId"].as_str() else {
            return;
        };
        {
            let mut ignored = lock(&turn.ignored_acp_tools);
            if ignored.contains(call_id) {
                return;
            }
            if acp::is_mango_tool_update(update) {
                if ignored.len() >= MAX_ACP_TOOLS {
                    ignored.clear();
                }
                ignored.insert(call_id.to_owned());
                return;
            }
        }
        let name = extract_tool_name(update);
        let input = extract_tool_input(update, &name);
        let status = update["status"].as_str();
        let call = {
            let mut tools = lock(&turn.acp_tools);
            if let Some(existing) = tools.get(call_id) {
                let call = existing.call;
                if !input.is_empty() {
                    update_tool_input(turn, call, &input);
                }
                call
            } else {
                if tools.len() >= MAX_ACP_TOOLS {
                    tools.clear();
                }
                let call = turn.start_tool(Action::ToolCall { name, input });
                tools.insert(call_id.to_owned(), AcpTool { call, ended: false });
                call
            }
        };
        if matches!(status, Some("completed" | "failed")) {
            let should_end = {
                let mut tools = lock(&turn.acp_tools);
                match tools.get_mut(call_id) {
                    Some(entry) if !entry.ended => {
                        entry.ended = true;
                        true
                    }
                    _ => false,
                }
            };
            if should_end {
                let output = extract_tool_output(update);
                let outcome = if status == Some("failed") {
                    Outcome::Failed(output.unwrap_or_else(|| "tool call failed".to_owned()))
                } else {
                    Outcome::Text(output.unwrap_or_else(|| "done".to_owned()))
                };
                turn.end_tool(call, &outcome);
            }
        }
    }

    async fn act(self: Arc<Self>, key: &str, action: Action) -> Result<BotsResponse, BotsError> {
        let (bot, turn) = {
            let live = self.live();
            let bot = *live
                .keys
                .get(key)
                .ok_or_else(|| BotsError::Refused("unknown bot key".to_owned()))?;
            let turn = live
                .bots
                .get(&bot)
                .and_then(|state| state.turn.clone())
                .ok_or_else(|| BotsError::Refused("no reply is running".to_owned()))?;
            (bot, turn)
        };
        let call = turn.start_tool(action.clone());
        let outcome = tokio::select! {
            outcome = self.clone().perform(bot, action) => outcome.unwrap_or_else(Outcome::Failed),
            () = turn.stop.cancelled() => Outcome::Failed("stopped by the owner".to_owned()),
        };
        turn.end_tool(call, &outcome);
        Ok(BotsResponse::Acted(outcome))
    }

    async fn perform(self: Arc<Self>, bot: BotId, action: Action) -> Result<Outcome, String> {
        let done = |text: &str| Ok(Outcome::Text(text.to_owned()));
        match action {
            Action::Agents => Ok(Outcome::Text(context::agents(&self.workers(bot).await?))),
            Action::Prompt { agent, text } => {
                self.worker(bot, agent).await?;
                let record = self.store.bot(bot).map_err(|error| describe(&error))?;
                let delivered = context::delegation_prompt(&record, &text);
                self.host.prompt(agent, &delivered).await?;
                done(&format!(
                    "delegated to worker {}; you are free now and it will report back via `mango report {} \"<message>\"` only on critical events (failure, PR opened, blocker)",
                    agent.0, bot.0
                ))
            }
            Action::Read { agent, lines } => {
                self.worker(bot, agent).await?;
                Ok(Outcome::Text(
                    self.host
                        .read(agent, lines.clamp(1, MAX_READ_LINES))
                        .await?,
                ))
            }
            Action::Wait { agent, seconds } => {
                self.worker(bot, agent).await?;
                self.wait(agent, seconds).await.map(Outcome::Text)
            }
            Action::Show(artifact) => {
                if artifact.content.len() > MAX_ARTIFACT_BYTES {
                    return Err("the artifact is larger than 1 MiB".to_owned());
                }
                done("shown to the owner")
            }
            Action::Remember(text) => {
                let mut memory = self.store.memory(bot).map_err(|error| describe(&error))?;
                memory.push(text);
                self.store
                    .set_memory(bot, &memory)
                    .map_err(|error| describe(&error))?;
                Ok(Outcome::Text(format!("remembered as {}", memory.len())))
            }
            Action::Forget(number) => {
                let mut memory = self.store.memory(bot).map_err(|error| describe(&error))?;
                let index = usize::try_from(number)
                    .ok()
                    .and_then(|number| number.checked_sub(1))
                    .filter(|index| *index < memory.len())
                    .ok_or_else(|| format!("there is no memory {number}"))?;
                memory.remove(index);
                self.store
                    .set_memory(bot, &memory)
                    .map_err(|error| describe(&error))?;
                done("forgotten")
            }
            Action::Browse(url) => {
                let url = public_web_address(&url).await?;
                self.host.browse(bot, url.as_str()).await?;
                done("opened")
            }
            Action::Screenshot => Ok(Outcome::Image {
                png: self.host.screenshot(bot).await?,
            }),
            Action::Computer(action) => {
                self.host.computer(bot, action).await?;
                done("done")
            }
            Action::WebSearch { query, max_results } => {
                let keys = self.search_keys().await;
                web_search::search(&query, max_results, &keys)
                    .await
                    .map(Outcome::Text)
            }
            Action::WebFetch { url } => web_search::fetch(&url).await.map(Outcome::Text),
            Action::ToolCall { name, input } => {
                if knowledge::KNOWLEDGE_TOOLS.contains(&name.as_str()) {
                    let input = knowledge::with_default_path(&input, self.project(bot).as_deref())?;
                    self.knowledge(&name, &input).await.map(Outcome::Text)
                } else if local_mcp::LOCAL_MCP_TOOLS.contains(&name.as_str()) {
                    self.local_mcp_tool(bot, &name, &input)
                        .await
                        .map(Outcome::Text)
                } else {
                    Err("external tool calls cannot be invoked through mango".to_owned())
                }
            }
            Action::ComposioList => {
                let summary = self.composio_tool_list(bot).await?;
                Ok(Outcome::Text(summary))
            }
            Action::ComposioExecute {
                toolkit,
                action,
                params_json,
            } => {
                let output = self
                    .execute_composio_action(bot, &toolkit, &action, &params_json)
                    .await?;
                Ok(Outcome::Text(output))
            }
            Action::CreateAgent {
                name,
                program,
                args,
                cwd,
                parent: _,
                prompt,
                gh_user,
                trust,
            } => self
                .create_agent(
                    bot,
                    NewAgent {
                        name: &name,
                        program: &program,
                        args,
                        cwd: cwd.as_deref(),
                        prompt: prompt.as_deref(),
                        gh_user: gh_user.as_deref(),
                        trust,
                    },
                )
                .await
                .map(Outcome::Text),
            Action::Bots => {
                let bots = self
                    .all_peer_bots()
                    .await
                    .map_err(|error| describe(&error))?;
                Ok(Outcome::Text(format_peer_bots(&bots)))
            }
            Action::MessageBot { target, text } => {
                let sender = self.store.bot(bot).map_err(|error| describe(&error))?;
                let local_place = self.host.place_name().await;
                match self
                    .message_peer_bot(
                        &target,
                        local_place,
                        Some(sender.id),
                        sender.spec.name,
                        &text,
                    )
                    .await
                {
                    Ok(BotsResponse::PeerBotDelivered { place, bot, name }) => Ok(Outcome::Text(
                        format!("sent message to {name} ({place}:{})", bot.0),
                    )),
                    Ok(_) => Err("unexpected bot delivery response".to_owned()),
                    Err(error) => Err(describe(&error)),
                }
            }
            Action::CloseAgent { agent, tree } => {
                self.worker(bot, agent).await?;
                let closed = self.host.close_agent(agent, tree).await?;
                let message = match closed.as_slice() {
                    [] => format!("closed agent {}", agent.0),
                    [only] => format!("closed agent {}", only.0),
                    many => {
                        let ids = many
                            .iter()
                            .map(|id| id.0.to_string())
                            .collect::<Vec<_>>()
                            .join(", ");
                        format!("closed agents {ids}")
                    }
                };
                Ok(Outcome::Text(message))
            }
            Action::CallUser {
                reason,
                opening_line,
            } => {
                let bots_service = BotsService {
                    shared: self.clone(),
                };
                let status = bots_service
                    .start_bot_call(bot, reason, opening_line)
                    .await?;
                Ok(Outcome::Text(status))
            }
            Action::RenameAgent { agent, name } => {
                self.worker(bot, agent).await?;
                self.host.rename_agent(agent, &name).await?;
                Ok(Outcome::Text(format!(
                    "renamed agent {} to \"{}\"",
                    agent.0,
                    name.trim()
                )))
            }
            Action::SendKeys { agent, keys } => {
                self.worker(bot, agent).await?;
                if keys.is_empty() || keys.len() > MAX_SENT_KEYS {
                    return Err(format!("send between 1 and {MAX_SENT_KEYS} keys at a time"));
                }
                let record = self.store.bot(bot).map_err(|error| describe(&error))?;
                let sent = self
                    .host
                    .send_keys(agent, &keys, &record.spec.answer_prompts)
                    .await?;
                if let Some(kind) = sent.answered {
                    eprintln!(
                        "bot {} answered the {} prompt of session {} with {} of {keys:?}",
                        bot.0,
                        kind.label(),
                        agent.0,
                        sent.sent
                    );
                }
                Ok(Outcome::Text(
                    json!({
                        "agent": agent.0,
                        "requested": keys.len(),
                        "sent": sent.sent,
                        "answered": sent.answered,
                        "prompt": sent.prompt,
                    })
                    .to_string(),
                ))
            }
            Action::AgentPrompt { agent } => {
                self.worker(bot, agent).await?;
                let prompt = self.host.agent_prompt(agent).await?;
                Ok(Outcome::Text(prompt_report(agent, prompt.as_ref())))
            }
        }
    }

    async fn knowledge(&self, tool: &str, input: &str) -> Result<String, String> {
        let env = self.host.login_env().await;
        let clis = knowledge::resolve_clis(&env);
        match tool {
            "knowledge_for" => {
                let args = knowledge::parse_args::<knowledge::ForArgs>(tool, input)?;
                knowledge::knowledge_for(&clis, &env, &args).await
            }
            "knowledge_search" => {
                let args = knowledge::parse_args::<knowledge::SearchArgs>(tool, input)?;
                knowledge::knowledge_search(&clis, &env, &args).await
            }
            "knowledge_get" => {
                let args = knowledge::parse_args::<knowledge::GetArgs>(tool, input)?;
                knowledge::knowledge_get(&clis, &env, &args).await
            }
            "knowledge_save" => {
                let args = knowledge::parse_args::<knowledge::SaveArgs>(tool, input)?;
                knowledge::knowledge_save(&clis, &env, &args).await
            }
            other => Err(format!("unknown knowledge tool {other}")),
        }
    }

    async fn composio_api_key(&self) -> Result<Option<String>, BotsError> {
        self.host
            .password(COMPOSIO_VAULT_ENTRY)
            .await
            .map_err(BotsError::Storage)
    }

    async fn require_composio_key(&self) -> Result<String, BotsError> {
        self.composio_api_key().await?.ok_or_else(|| {
            BotsError::Refused(format!(
                "add the Composio API key to Vault under \"{COMPOSIO_VAULT_ENTRY}\" first"
            ))
        })
    }

    async fn local_servers(&self, bot: BotId) -> Result<Vec<LocalServer>, BotsError> {
        let enabled = self.store.local_mcps(bot)?;
        let env = self.host.login_env().await;
        let mut servers = local_mcp::servers(self.config.mcp_home.as_deref(), &env);
        for server in &mut servers {
            server.found.enabled = enabled
                .iter()
                .any(|(name, path)| *name == server.found.name && *path == server.found.path);
        }
        Ok(servers)
    }

    async fn local_mcp_overview(&self, bot: BotId) -> Result<Vec<DiscoveredMcp>, BotsError> {
        let servers = self.local_servers(bot).await?;
        let env = self.host.login_env().await;
        let probes = servers.iter().map(|server| async {
            let mut found = server.found.clone();
            if !found.enabled {
                return found;
            }
            let key = (bot, found.name.clone(), found.path.clone());
            let cached = self
                .local_probes
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .get(&key)
                .filter(|(at, _)| at.elapsed() < LOCAL_MCP_PROBE_TTL)
                .map(|(_, probe)| probe.clone());
            let probe = match cached {
                Some(probe) => probe,
                None => {
                    let probe = local_mcp::list_tools(server, &env)
                        .await
                        .map(|tools| u32::try_from(tools.len()).unwrap_or(u32::MAX));
                    self.local_probes
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner)
                        .insert(key, (Instant::now(), probe.clone()));
                    probe
                }
            };
            match probe {
                Ok(tools) => found.tools = Some(tools),
                Err(error) => found.error = Some(error),
            }
            found
        });
        Ok(futures_util::future::join_all(probes).await)
    }

    async fn local_mcp_set(
        &self,
        bot: BotId,
        name: &str,
        path: &str,
        enabled: bool,
    ) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        if enabled
            && !composio::discover_mcps(self.config.mcp_home.as_deref())
                .iter()
                .any(|found| found.name == name && found.path == path)
        {
            return Err(BotsError::Refused(format!(
                "no local MCP server {name} in {path}"
            )));
        }
        self.store.set_local_mcp(bot, name, path, enabled)?;
        self.local_probes
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&(bot, name.to_owned(), path.to_owned()));
        self.composio_status(bot).await
    }

    async fn local_mcp_tool(&self, bot: BotId, tool: &str, input: &str) -> Result<String, String> {
        let servers: Vec<LocalServer> = self
            .local_servers(bot)
            .await
            .map_err(|error| describe(&error))?
            .into_iter()
            .filter(|server| server.found.enabled)
            .collect();
        let env = self.host.login_env().await;
        if tool == "local_mcp_list" {
            let bindings = self
                .store
                .local_mcps(bot)
                .map_err(|error| describe(&error))?;
            return Ok(local_mcp::list_all(&bindings, &servers, &env).await);
        }
        let args: local_mcp::CallArgs = serde_json::from_str(input)
            .map_err(|error| format!("invalid local_mcp_call arguments: {error}"))?;
        let matching: Vec<&LocalServer> = servers
            .iter()
            .filter(|server| {
                server.found.name == args.server
                    && args
                        .path
                        .as_ref()
                        .is_none_or(|path| *path == server.found.path)
            })
            .collect();
        let server = match matching.as_slice() {
            [server] => *server,
            [] => {
                return Err(format!(
                    "the local MCP server {} is not enabled for this bot",
                    args.server
                ));
            }
            _ => {
                return Err(format!(
                    "{} is enabled from several config files; pass path as one of: {}",
                    args.server,
                    matching
                        .iter()
                        .map(|server| server.found.path.as_str())
                        .collect::<Vec<_>>()
                        .join(", ")
                ));
            }
        };
        local_mcp::call_tool(
            server,
            &env,
            &args.tool,
            Value::Object(args.arguments.unwrap_or_default()),
        )
        .await
        .map_err(|error| format!("local MCP {}: {error}", server.found.name))
    }

    async fn composio_status(&self, bot: BotId) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        let detected = self.local_mcp_overview(bot).await?;
        let api_key = match self.composio_api_key().await {
            Ok(key) => key,
            Err(error) => {
                let overview =
                    composio::build_overview(false, detected, &[], &[], vec![describe(&error)]);
                return Ok(BotsResponse::ComposioStatus(overview));
            }
        };
        let Some(api_key) = api_key
            .as_deref()
            .map(str::trim)
            .filter(|key| !key.is_empty())
        else {
            let overview = composio::build_overview(false, detected, &[], &[], Vec::new());
            return Ok(BotsResponse::ComposioStatus(overview));
        };
        let bound_toolkits: Vec<String> = self
            .store
            .composio_bindings(bot)?
            .into_iter()
            .map(|binding| binding.toolkit)
            .collect();
        let slugs = composio::connect_catalog_slugs(&bound_toolkits);
        let (accounts_result, toolkits_result) = tokio::join!(
            self.resolve_bot_accounts(api_key, bot, &slugs),
            self.composio.list_toolkits(api_key)
        );
        let mut errors = Vec::new();
        let accounts = match accounts_result {
            Ok(items) => items,
            Err(error) => {
                errors.push(error);
                Vec::new()
            }
        };
        let toolkits = match toolkits_result {
            Ok(items) => items,
            Err(error) => {
                errors.push(error);
                Vec::new()
            }
        };
        let overview = composio::build_overview(true, detected, &accounts, &toolkits, errors);
        Ok(BotsResponse::ComposioStatus(overview))
    }

    async fn composio_connect(&self, bot: BotId, toolkit: &str) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        let slug = composio::validate_slug(toolkit, "toolkit").map_err(BotsError::Refused)?;
        let api_key = self.require_composio_key().await?;
        let alias = if composio::is_connect_key(&api_key) {
            let scope_id = self.store.composio_scope_id()?;
            let nonce = random_hex::<4>().map_err(|error| BotsError::Storage(error.to_string()))?;
            Some(format!("mango-{scope_id}-bot-{}-{nonce}", bot.0))
        } else {
            None
        };
        let link = self
            .composio
            .initiate_connection(&api_key, bot, &slug, alias.as_deref())
            .await
            .map_err(BotsError::Agent)?;
        self.store.mark_legacy_toolkit_migrated(&slug)?;
        self.store.record_composio_binding(
            bot,
            &slug,
            link.connected_account_id.as_deref(),
            alias.as_deref(),
            now_ms(),
        )?;
        Ok(BotsResponse::ComposioAuthLink(link))
    }

    async fn composio_disconnect(
        &self,
        bot: BotId,
        toolkit: &str,
    ) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        let slug = composio::validate_slug(toolkit, "toolkit").map_err(BotsError::Refused)?;
        let api_key = self.require_composio_key().await?;
        self.store.mark_legacy_toolkit_migrated(&slug)?;
        let bindings = self.store.composio_bindings_for_toolkit(bot, &slug)?;
        let mut account_ids = Vec::new();
        if composio::is_connect_key(&api_key) {
            let needs_remote_lookup = bindings.iter().any(|binding| binding.account_id.is_none());
            let remote = if needs_remote_lookup {
                self.composio
                    .list_remote_accounts(&api_key, bot, std::slice::from_ref(&slug))
                    .await
                    .map_err(BotsError::Agent)?
            } else {
                Vec::new()
            };
            for binding in &bindings {
                let resolved_id = binding.account_id.clone().or_else(|| {
                    binding.alias.as_deref().and_then(|alias| {
                        remote
                            .iter()
                            .find(|acc| acc.toolkit == slug && acc.alias.as_deref() == Some(alias))
                            .map(|acc| acc.id.clone())
                    })
                });
                if let Some(id) = resolved_id
                    && !account_ids.contains(&id)
                {
                    account_ids.push(id);
                }
            }
        } else {
            let remote = self
                .composio
                .list_remote_accounts(&api_key, bot, &[])
                .await
                .map_err(BotsError::Agent)?;
            for account in remote {
                if account.toolkit == slug && !account_ids.contains(&account.id) {
                    account_ids.push(account.id);
                }
            }
            for binding in &bindings {
                if let Some(ref id) = binding.account_id
                    && !account_ids.contains(id)
                {
                    account_ids.push(id.clone());
                }
            }
        }
        for account_id in &account_ids {
            if !self.store.other_bots_using_account(bot, account_id)? {
                self.composio
                    .disconnect_account(&api_key, &slug, account_id)
                    .await
                    .map_err(BotsError::Agent)?;
            }
        }
        let _ = self.store.delete_composio_bindings(bot, &slug)?;
        Ok(BotsResponse::Accepted)
    }

    async fn composio_actions(&self, bot: BotId, toolkit: &str) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        let api_key = self.require_composio_key().await?;
        let actions = self
            .composio
            .list_actions(&api_key, toolkit)
            .await
            .map_err(BotsError::Agent)?;
        Ok(BotsResponse::ComposioActions(actions))
    }

    async fn resolve_bot_accounts(
        &self,
        api_key: &str,
        bot: BotId,
        connect_slugs: &[String],
    ) -> Result<Vec<composio::ConnectedAccount>, String> {
        let remote = self
            .composio
            .list_remote_accounts(api_key, bot, connect_slugs)
            .await?;
        let now = now_ms();
        if composio::is_connect_key(api_key) {
            let mut seen_toolkits = HashSet::new();
            for account in &remote {
                if account.state != ComposioConnectionState::Connected
                    || account.alias.is_some()
                    || !seen_toolkits.insert(account.toolkit.clone())
                {
                    continue;
                }
                let unaliased_count = remote
                    .iter()
                    .filter(|candidate| {
                        candidate.toolkit == account.toolkit
                            && candidate.state == ComposioConnectionState::Connected
                            && candidate.alias.is_none()
                    })
                    .count();
                if unaliased_count == 1 {
                    let _ =
                        self.store
                            .maybe_adopt_legacy_toolkit(&account.toolkit, &account.id, now);
                }
            }
            let bindings = self
                .store
                .composio_bindings(bot)
                .map_err(|error| describe(&error))?;
            return Ok(self.select_bound_accounts(bot, &bindings, &remote, now));
        }
        let bindings = self
            .store
            .composio_bindings(bot)
            .map_err(|error| describe(&error))?;
        let mut resolved = self.select_bound_accounts(bot, &bindings, &remote, now);
        let mut by_toolkit: HashMap<String, usize> = resolved
            .iter()
            .enumerate()
            .map(|(index, account)| (account.toolkit.clone(), index))
            .collect();
        for account in &remote {
            match by_toolkit.get(&account.toolkit).copied() {
                Some(index) => {
                    if resolved[index].state != ComposioConnectionState::Connected
                        && account.state == ComposioConnectionState::Connected
                    {
                        resolved[index] = account.clone();
                    }
                }
                None => {
                    by_toolkit.insert(account.toolkit.clone(), resolved.len());
                    resolved.push(account.clone());
                }
            }
        }
        Ok(resolved)
    }

    fn select_bound_accounts(
        &self,
        bot: BotId,
        bindings: &[BotComposioBinding],
        remote: &[composio::ConnectedAccount],
        now: u64,
    ) -> Vec<composio::ConnectedAccount> {
        let mut by_toolkit: HashMap<String, Vec<&BotComposioBinding>> = HashMap::new();
        for binding in bindings {
            by_toolkit
                .entry(binding.toolkit.clone())
                .or_default()
                .push(binding);
        }
        let mut selected = Vec::new();
        for (toolkit, toolkit_bindings) in by_toolkit {
            let mut best_connected: Option<(i64, composio::ConnectedAccount)> = None;
            let mut best_pending: Option<composio::ConnectedAccount> = None;
            for binding in toolkit_bindings {
                let matched = match_binding_account(binding, remote);
                let Some(account) = matched else {
                    continue;
                };
                if binding.account_id.as_deref() != Some(account.id.as_str()) {
                    let _ = self
                        .store
                        .backfill_composio_account_id(binding.id, &account.id, now);
                }
                match account.state {
                    ComposioConnectionState::Connected => {
                        best_connected = Some((binding.id, account.clone()));
                        break;
                    }
                    ComposioConnectionState::Pending => {
                        if best_pending.is_none() {
                            best_pending = Some(account.clone());
                        }
                    }
                    ComposioConnectionState::Disconnected => {}
                }
            }
            if let Some((winner_id, account)) = best_connected {
                let _ = self
                    .store
                    .promote_composio_binding(bot, &toolkit, winner_id);
                selected.push(account);
            } else if let Some(account) = best_pending {
                selected.push(account);
            }
        }
        selected
    }

    fn list_tasks(&self, bot: BotId) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        Ok(BotsResponse::Tasks(self.store.tasks(bot)?))
    }

    fn create_task(&self, bot: BotId, spec: AutomatedTaskSpec) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        let spec = normalize_task_spec(spec)?;
        Ok(BotsResponse::Task(self.store.create_task(bot, spec)?))
    }

    fn update_task(
        &self,
        bot: BotId,
        task_id: u64,
        spec: AutomatedTaskSpec,
    ) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        let spec = normalize_task_spec(spec)?;
        Ok(BotsResponse::Task(
            self.store.update_task(bot, task_id, spec)?,
        ))
    }

    fn delete_task(&self, bot: BotId, task_id: u64) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        self.store.delete_task(bot, task_id)?;
        Ok(BotsResponse::Accepted)
    }

    async fn run_task(&self, bot: BotId, task_id: u64) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        let task = self.store.task(bot, task_id)?;
        let updated = self.execute_automated_task(task).await?;
        Ok(BotsResponse::Task(updated))
    }

    async fn composio_tool_list(&self, bot: BotId) -> Result<String, String> {
        let Some(api_key) = self
            .composio_api_key()
            .await
            .map_err(|error| describe(&error))?
        else {
            return Ok(
                "Composio is not configured yet. Ask the owner to click \"Connect MCPs\" to add the Composio Vault key and authorize MCP integrations."
                    .to_owned(),
            );
        };
        let bound_toolkits: Vec<String> = self
            .store
            .composio_bindings(bot)
            .map_err(|error| describe(&error))?
            .into_iter()
            .map(|binding| binding.toolkit)
            .collect();
        let slugs = composio::connect_catalog_slugs(&bound_toolkits);
        let accounts = self.resolve_bot_accounts(&api_key, bot, &slugs).await?;
        let connected: Vec<_> = accounts
            .into_iter()
            .filter(|account| account.state == ComposioConnectionState::Connected)
            .collect();
        if connected.is_empty() {
            return Ok(
                "No Composio MCP accounts are connected for this bot yet. Ask the owner to authorize one in \"Connect MCPs\"."
                    .to_owned(),
            );
        }
        let mut entries = Vec::new();
        for account in connected {
            let actions = self
                .composio
                .list_actions(&api_key, &account.toolkit)
                .await
                .unwrap_or_default();
            let action_slugs: Vec<String> =
                actions.into_iter().take(20).map(|item| item.slug).collect();
            entries.push(json!({
                "toolkit": account.toolkit,
                "connectedAccountId": account.id,
                "actions": action_slugs,
            }));
        }
        Ok(Value::Array(entries).to_string())
    }

    async fn execute_composio_action(
        &self,
        bot: BotId,
        toolkit: &str,
        action: &str,
        params_json: &str,
    ) -> Result<String, String> {
        let toolkit_slug = composio::validate_slug(toolkit, "toolkit")?;
        let api_key = self
            .require_composio_key()
            .await
            .map_err(|error| describe(&error))?;
        let arguments = parse_params_json(params_json)?;
        let accounts = self
            .resolve_bot_accounts(&api_key, bot, std::slice::from_ref(&toolkit_slug))
            .await?;
        let connected = accounts
            .into_iter()
            .find(|account| {
                account.toolkit == toolkit_slug
                    && account.state == ComposioConnectionState::Connected
            })
            .ok_or_else(|| {
                format!(
                    "No connected Composio account for toolkit \"{toolkit_slug}\" on this bot. Ask the owner to authorize it in \"Connect MCPs\"."
                )
            })?;
        self.composio
            .execute_action(
                &api_key,
                bot,
                &toolkit_slug,
                action,
                arguments,
                &connected.id,
            )
            .await
    }

    async fn execute_automated_task(
        &self,
        task: AutomatedTask,
    ) -> Result<AutomatedTask, BotsError> {
        let Some(_guard) = TaskRunGuard::acquire(&self.running_tasks, task.id) else {
            return Err(BotsError::Refused(format!(
                "automated task \"{}\" is already running",
                task.spec.name
            )));
        };
        let _ = self
            .store
            .record_task_run(task.bot, task.id, None, TaskRunStatus::Running, None);
        let started_ms = now_ms();
        let execution = self
            .execute_composio_action(
                task.bot,
                &task.spec.toolkit,
                &task.spec.action,
                &task.spec.params_json,
            )
            .await;
        let (status, output, outcome) = match execution {
            Ok(result) => {
                let trimmed = composio::truncate_output(&result, MAX_TASK_OUTPUT_BYTES);
                (
                    TaskRunStatus::Succeeded,
                    trimmed.clone(),
                    Outcome::Text(trimmed),
                )
            }
            Err(error) => {
                let trimmed = composio::truncate_output(&error, MAX_TASK_OUTPUT_BYTES);
                (
                    TaskRunStatus::Failed,
                    trimmed.clone(),
                    Outcome::Failed(trimmed),
                )
            }
        };
        let updated = self.store.record_task_run(
            task.bot,
            task.id,
            Some(started_ms),
            status,
            Some(&output),
        )?;
        let action = Action::ComposioExecute {
            toolkit: task.spec.toolkit.clone(),
            action: task.spec.action.clone(),
            params_json: task.spec.params_json.clone(),
        };
        let summary_text = format_task_chat_summary(&task.spec, status, &output);
        let message = ChatMessage {
            role: Role::Bot,
            parts: vec![
                Part::Tool {
                    call: 1,
                    action: action.clone(),
                    outcome: Some(outcome.clone()),
                },
                Part::Text(summary_text.clone()),
            ],
            sent_at_ms: now_ms(),
        };
        if let Err(error) = self.store.add_message(task.bot, &message) {
            eprintln!(
                "bots cannot store automated task summary for bot {}: {error:?}",
                task.bot.0
            );
        }
        let active_turn = self
            .live()
            .bots
            .get(&task.bot)
            .and_then(|state| state.turn.clone());
        if let Some(turn) = active_turn {
            let call = turn.next_call.fetch_add(1, Ordering::Relaxed);
            turn.emit_live(BotEvent::ToolStarted { call, action });
            turn.emit_live(BotEvent::ToolEnded { call, outcome });
            turn.emit_live(BotEvent::Text(format!("\n\n{summary_text}")));
        }
        Ok(updated)
    }

    async fn run_due_tasks(&self) {
        let due = match self.store.due_tasks(now_ms()) {
            Ok(tasks) => tasks,
            Err(error) => {
                eprintln!("bots cannot query due automated tasks: {error:?}");
                return;
            }
        };
        for task in due {
            if let Err(error) = self.execute_automated_task(task).await
                && !matches!(error, BotsError::Refused(_))
            {
                eprintln!("bots automated task failed: {error:?}");
            }
        }
    }

    async fn search_keys(&self) -> web_search::SearchKeys {
        web_search::SearchKeys {
            tavily: self.optional_vault_key(web_search::TAVILY_VAULT_KEY).await,
            brave: self.optional_vault_key(web_search::BRAVE_VAULT_KEY).await,
            exa: self.optional_vault_key(web_search::EXA_VAULT_KEY).await,
        }
    }

    async fn optional_vault_key(&self, entry: &str) -> Option<String> {
        self.host.password(entry).await.ok().flatten()
    }

    async fn create_agent(&self, bot: BotId, spec: NewAgent<'_>) -> Result<String, String> {
        let name = spec.name.trim();
        if name.is_empty() {
            return Err("agent name cannot be empty".to_owned());
        }
        if spec.program.chars().any(char::is_control) {
            return Err("program cannot contain control characters".to_owned());
        }
        let program = spec.program.trim();
        if program.is_empty() {
            return Err("program cannot be empty".to_owned());
        }
        if spec.args.iter().any(|arg| arg.contains('\0')) {
            return Err("program arguments cannot contain null bytes".to_owned());
        }
        let default_cwd = match self.project(bot) {
            Some(dir) => Some(PathBuf::from(dir)),
            None => self.host.default_agent_cwd().await,
        };
        let home = match std::env::var_os("HOME").filter(|value| !value.is_empty()) {
            Some(value) => Some(PathBuf::from(value)),
            None => self
                .host
                .login_env()
                .await
                .into_iter()
                .find(|(key, value)| key == "HOME" && !value.is_empty())
                .map(|(_, value)| PathBuf::from(value)),
        };
        let cwd = resolve_agent_cwd(spec.cwd, default_cwd.as_deref(), home.as_deref())?;
        let mut command = Vec::with_capacity(1 + spec.args.len());
        command.push(program.to_owned());
        command.extend(spec.args);
        let allowed = self
            .store
            .bot(bot)
            .map_err(|error| describe(&error))?
            .spec
            .trust_worker_dirs;
        if spec.trust == Some(true) && !allowed {
            return Err("the owner has not allowed you to pre-accept folder trust for your workers; launch without trust, or ask the owner to enable it in your bot settings".to_owned());
        }
        let trust = spec.trust.unwrap_or(allowed);
        let gh_user = spec
            .gh_user
            .map(str::trim)
            .filter(|user| !user.is_empty())
            .map(str::to_owned);
        let account = gh_user
            .as_deref()
            .map(|user| format!(", GitHub account: {user}"))
            .unwrap_or_default();
        let created = self
            .spawn_worker(
                bot,
                NewWorker {
                    name: name.to_owned(),
                    cwd: Some(cwd),
                    command,
                    gh_user,
                },
            )
            .await?;
        let trusted = if trust {
            match self.host.accept_trust(created.id).await {
                Ok(Some(prompt)) => {
                    eprintln!(
                        "bot {} had the workspace trust prompt of session {} accepted in {}",
                        bot.0, created.id.0, created.cwd
                    );
                    format!(
                        "; its {} workspace trust prompt was accepted for you",
                        prompt.harness.as_deref().unwrap_or(program)
                    )
                }
                Ok(None) => String::new(),
                Err(reason) => format!("; folder trust was not pre-accepted: {reason}"),
            }
        } else {
            String::new()
        };
        let prompt_status = match spec.prompt.map(str::trim).filter(|text| !text.is_empty()) {
            Some(prompt_text) => {
                let record = self.store.bot(bot).map_err(|error| describe(&error))?;
                let delivered = context::delegation_prompt(&record, prompt_text);
                match self.prompt_created_agent(created.id, &delivered).await {
                    Ok(()) => format!(
                        "initial prompt delivered; it will report back via `mango report {} \"<message>\"` only on critical events (failure, PR opened, blocker)",
                        bot.0
                    ),
                    Err(reason) => format!(
                        "initial prompt was not delivered yet ({reason}); call prompt_agent once ready"
                    ),
                }
            }
            None => format!(
                "no initial prompt was sent; use prompt_agent to delegate work and it can report back via `mango report {} \"<message>\"`",
                bot.0
            ),
        };
        Ok(format!(
            "created worker {} (name: \"{}\", program: {}, cwd: {}{account}){trusted}; {prompt_status}",
            created.id.0, created.name, program, created.cwd
        ))
    }

    async fn create_worker(
        &self,
        bot: BotId,
        worker: NewWorker,
    ) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        self.spawn_worker(bot, worker)
            .await
            .map(BotsResponse::Worker)
            .map_err(BotsError::Refused)
    }

    async fn spawn_worker(&self, bot: BotId, worker: NewWorker) -> Result<SessionInfo, String> {
        let live = self
            .workers(bot)
            .await?
            .iter()
            .filter(|info| info.pid != 0)
            .count();
        if live >= self.config.max_workers {
            return Err(format!(
                "bot {} already runs {live} live workers (limit {}); close one with close_agent first",
                bot.0, self.config.max_workers
            ));
        }
        self.host.create_agent(bot, worker).await
    }

    async fn workers(&self, bot: BotId) -> Result<Vec<SessionInfo>, String> {
        Ok(self
            .host
            .agents()
            .await?
            .into_iter()
            .filter(|owned| owned.owner_bot == Some(bot))
            .map(|owned| owned.info)
            .collect())
    }

    async fn worker(&self, bot: BotId, session: SessionId) -> Result<SessionInfo, String> {
        self.workers(bot)
            .await?
            .into_iter()
            .find(|info| info.id == session)
            .ok_or_else(|| {
                format!(
                    "session {} is not one of your workers; you act only on workers you created with create_agent",
                    session.0
                )
            })
    }

    async fn close_workers(&self, bot: BotId) -> Result<(), String> {
        for worker in self.workers(bot).await? {
            self.host.close_agent(worker.id, true).await?;
        }
        Ok(())
    }

    async fn prompt_created_agent(&self, agent: SessionId, text: &str) -> Result<(), String> {
        let deadline = Instant::now() + INITIAL_PROMPT_WINDOW;
        let mut attempt = 0usize;
        loop {
            match self.host.prompt(agent, text).await {
                Ok(()) => return Ok(()),
                Err(error) if is_agent_not_ready(&error) => {
                    let now = Instant::now();
                    if now >= deadline {
                        return Err(error);
                    }
                    let delay_ms = INITIAL_PROMPT_DELAYS_MS
                        .get(attempt)
                        .copied()
                        .unwrap_or(500);
                    let delay = Duration::from_millis(delay_ms).min(deadline - now);
                    tokio::time::sleep(delay).await;
                    attempt = attempt.saturating_add(1);
                }
                Err(error) => return Err(error),
            }
        }
    }

    async fn wait(&self, agent: SessionId, seconds: u32) -> Result<String, String> {
        let deadline = Instant::now() + Duration::from_secs(seconds.min(MAX_WAIT_SECONDS).into());
        let mut screen = self.host.read(agent, WAIT_LINES).await?;
        let mut changed = Instant::now();
        loop {
            if changed.elapsed() >= WAIT_QUIET {
                return Ok(format!("The agent's terminal is quiet:\n{screen}"));
            }
            if Instant::now() >= deadline {
                return Ok(format!("The agent's terminal is still changing:\n{screen}"));
            }
            tokio::time::sleep(WAIT_POLL).await;
            let next = self.host.read(agent, WAIT_LINES).await?;
            if next != screen {
                screen = next;
                changed = Instant::now();
            }
        }
    }

    fn project(&self, bot: BotId) -> Option<String> {
        self.store
            .bot(bot)
            .ok()
            .and_then(|found| found.spec.workspace)
    }

    fn workspace(&self, bot: BotId) -> PathBuf {
        self.config
            .state_dir
            .join("workspace")
            .join(bot.0.to_string())
    }
}

struct TaskRunGuard<'a> {
    running: &'a Mutex<HashSet<u64>>,
    id: u64,
}

impl<'a> TaskRunGuard<'a> {
    fn acquire(running: &'a Mutex<HashSet<u64>>, id: u64) -> Option<Self> {
        let mut set = lock(running);
        set.insert(id).then_some(Self { running, id })
    }
}

impl Drop for TaskRunGuard<'_> {
    fn drop(&mut self) {
        lock(self.running).remove(&self.id);
    }
}

async fn run_task_scheduler<H: Host>(shared: Weak<Shared<H>>, interval: Duration) {
    let mut ticker = tokio::time::interval(interval);
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    ticker.tick().await;
    loop {
        ticker.tick().await;
        let Some(service) = shared.upgrade() else {
            break;
        };
        service.run_due_tasks().await;
    }
}

struct NewAgent<'a> {
    name: &'a str,
    program: &'a str,
    args: Vec<String>,
    cwd: Option<&'a str>,
    prompt: Option<&'a str>,
    gh_user: Option<&'a str>,
    trust: Option<bool>,
}

fn is_agent_not_ready(error: &str) -> bool {
    error.contains("not reading its input") || error.contains("has not reported a status")
}

fn resolve_agent_cwd(
    requested: Option<&str>,
    default_cwd: Option<&Path>,
    home: Option<&Path>,
) -> Result<String, String> {
    if let Some(dir) = requested {
        let trimmed = dir.trim();
        if trimmed.is_empty() {
            return Err("working directory cannot be empty".to_owned());
        }
        let expanded = expand_tilde(trimmed, home)?;
        if expanded.is_absolute() {
            return Ok(expanded.display().to_string());
        }
        if let Some(base) = default_cwd.filter(|dir| !is_home_or_root(dir, home)) {
            return Ok(base.join(expanded).display().to_string());
        }
        return Err(
            "working directory must be an absolute project path when no project workspace directory is available"
                .to_owned(),
        );
    }
    if let Some(default_dir) = default_cwd {
        if !is_home_or_root(default_dir, home) {
            return Ok(default_dir.display().to_string());
        }
        return Err(format!(
            "working directory (`dir`) is required when creating a top-level agent: refusing to default to `{}`; pass an explicit project directory in `dir`",
            default_dir.display()
        ));
    }
    Err(
        "working directory (`dir`) is required when creating a top-level agent; pass an explicit project directory in `dir`"
            .to_owned(),
    )
}

fn expand_tilde(path: &str, home: Option<&Path>) -> Result<PathBuf, String> {
    if path == "~" {
        return home
            .map(Path::to_path_buf)
            .ok_or_else(|| "cannot expand `~`: HOME is not set".to_owned());
    }
    if let Some(rest) = path.strip_prefix("~/") {
        return home
            .map(|dir| dir.join(rest))
            .ok_or_else(|| "cannot expand `~/`: HOME is not set".to_owned());
    }
    Ok(PathBuf::from(path))
}

fn is_home_or_root(dir: &Path, home: Option<&Path>) -> bool {
    if paths_equivalent(dir, Path::new("/")) {
        return true;
    }
    home.is_some_and(|home| paths_equivalent(dir, home))
}

fn paths_equivalent(left: &Path, right: &Path) -> bool {
    if normalized_path(left) == normalized_path(right) {
        return true;
    }
    match (std::fs::canonicalize(left), std::fs::canonicalize(right)) {
        (Ok(left), Ok(right)) => left == right,
        _ => false,
    }
}

fn normalized_path(path: &Path) -> PathBuf {
    path.components().collect()
}

fn match_binding_account<'a>(
    binding: &BotComposioBinding,
    remote: &'a [composio::ConnectedAccount],
) -> Option<&'a composio::ConnectedAccount> {
    if let Some(ref account_id) = binding.account_id
        && let Some(found) = remote
            .iter()
            .find(|account| account.toolkit == binding.toolkit && account.id == *account_id)
    {
        return Some(found);
    }
    if let Some(ref alias) = binding.alias
        && let Some(found) = remote.iter().find(|account| {
            account.toolkit == binding.toolkit && account.alias.as_deref() == Some(alias.as_str())
        })
    {
        return Some(found);
    }
    None
}

fn normalize_task_spec(mut spec: AutomatedTaskSpec) -> Result<AutomatedTaskSpec, BotsError> {
    spec.name = spec.name.trim().to_owned();
    spec.toolkit = composio::normalize_toolkit(&spec.toolkit);
    spec.action = spec.action.trim().to_owned();
    spec.params_json = if spec.params_json.trim().is_empty() {
        "{}".to_owned()
    } else {
        spec.params_json.trim().to_owned()
    };
    if spec.name.is_empty() {
        return Err(BotsError::Refused("a task needs a name".to_owned()));
    }
    if spec.toolkit.is_empty() {
        return Err(BotsError::Refused("a task needs an MCP toolkit".to_owned()));
    }
    if spec.action.is_empty() {
        return Err(BotsError::Refused("a task needs an MCP action".to_owned()));
    }
    if spec.name.len() > 256 || spec.params_json.len() > MAX_TASK_PARAMS_BYTES {
        return Err(BotsError::Refused("a task field is too long".to_owned()));
    }
    parse_params_json(&spec.params_json).map_err(BotsError::Refused)?;
    Ok(spec)
}

fn parse_params_json(raw: &str) -> Result<Value, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(json!({}));
    }
    let parsed: Value =
        serde_json::from_str(trimmed).map_err(|error| format!("invalid JSON params: {error}"))?;
    if !parsed.is_object() {
        return Err("task params must be a JSON object".to_owned());
    }
    Ok(parsed)
}

fn format_task_chat_summary(
    spec: &AutomatedTaskSpec,
    status: TaskRunStatus,
    output: &str,
) -> String {
    let state_label = match status {
        TaskRunStatus::Succeeded => "completed",
        TaskRunStatus::Failed => "failed",
        TaskRunStatus::Running => "running",
        TaskRunStatus::Idle => "idle",
    };
    if output.trim().is_empty() {
        format!(
            "Automated task **{}** (`{}` · `{}`) {state_label}.",
            spec.name, spec.toolkit, spec.action
        )
    } else {
        format!(
            "Automated task **{}** (`{}` · `{}`) {state_label}:\n\n{}",
            spec.name,
            spec.toolkit,
            spec.action,
            composio::truncate_output(output.trim(), 1200)
        )
    }
}

fn image_extension(mime_type: &str) -> Option<&'static str> {
    match mime_type {
        "image/png" => Some("png"),
        "image/jpeg" => Some("jpg"),
        "image/webp" => Some("webp"),
        "image/gif" => Some("gif"),
        _ => None,
    }
}

fn video_extension(mime_type: &str) -> Option<&'static str> {
    match mime_type {
        "video/mp4" => Some("mp4"),
        "video/webm" => Some("webm"),
        "video/quicktime" => Some("mov"),
        "video/x-matroska" => Some("mkv"),
        "video/ogg" => Some("ogv"),
        _ => None,
    }
}

fn attachment_mime_from_extension(ext: &str) -> Option<&'static str> {
    match ext {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "svg" => Some("image/svg+xml"),
        "mp4" => Some("video/mp4"),
        "webm" => Some("video/webm"),
        "mov" => Some("video/quicktime"),
        "mkv" => Some("video/x-matroska"),
        "ogv" | "ogg" => Some("video/ogg"),
        "mp3" => Some("audio/mpeg"),
        "wav" => Some("audio/wav"),
        "m4a" => Some("audio/mp4"),
        "pdf" => Some("application/pdf"),
        "txt" | "log" => Some("text/plain"),
        "md" => Some("text/markdown"),
        "csv" => Some("text/csv"),
        "json" => Some("application/json"),
        "xml" => Some("application/xml"),
        "html" | "htm" => Some("text/html"),
        "css" => Some("text/css"),
        "js" | "mjs" => Some("application/javascript"),
        "ts" | "tsx" => Some("text/plain"),
        "rs" | "py" | "go" | "java" | "c" | "h" | "cpp" | "rb" | "sh" | "zsh" => Some("text/plain"),
        "toml" => Some("application/toml"),
        "yaml" | "yml" => Some("application/yaml"),
        "doc" => Some("application/msword"),
        "docx" => Some("application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
        "xls" => Some("application/vnd.ms-excel"),
        "xlsx" => Some("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
        "ppt" => Some("application/vnd.ms-powerpoint"),
        "pptx" => Some("application/vnd.openxmlformats-officedocument.presentationml.presentation"),
        "zip" => Some("application/zip"),
        "tar" => Some("application/x-tar"),
        "gz" => Some("application/gzip"),
        _ => None,
    }
}

fn sanitize_mime_type(raw: &str) -> String {
    let mime = raw.trim();
    let valid = !mime.is_empty()
        && mime.len() <= 127
        && mime.bytes().all(|b| {
            b.is_ascii_alphanumeric()
                || matches!(
                    b,
                    b'/' | b'.' | b'-' | b'_' | b'+' | b'!' | b'#' | b'&' | b'^' | b'$' | b'*'
                )
        });
    if valid {
        mime.to_owned()
    } else {
        "application/octet-stream".to_owned()
    }
}

fn attachment_extension(mime_type: &str, name: Option<&str>) -> String {
    let from_mime = match mime_type {
        "application/pdf" => Some("pdf"),
        "application/msword" => Some("doc"),
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" => Some("docx"),
        "application/vnd.ms-excel" => Some("xls"),
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" => Some("xlsx"),
        "application/vnd.ms-powerpoint" => Some("ppt"),
        "application/vnd.openxmlformats-officedocument.presentationml.presentation" => Some("pptx"),
        "application/zip" => Some("zip"),
        "application/x-tar" => Some("tar"),
        "application/gzip" => Some("gz"),
        "application/json" => Some("json"),
        "application/xml" => Some("xml"),
        "application/javascript" => Some("js"),
        "application/toml" => Some("toml"),
        "application/yaml" => Some("yaml"),
        "audio/mpeg" => Some("mp3"),
        "audio/wav" => Some("wav"),
        "audio/mp4" => Some("m4a"),
        _ => None,
    };
    let raw = from_mime.map(str::to_owned).or_else(|| {
        name.and_then(|value| std::path::Path::new(value).extension())
            .and_then(|ext| ext.to_str())
            .map(str::to_owned)
    });
    let sanitized: String = raw
        .unwrap_or_else(|| "bin".to_owned())
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .take(10)
        .collect::<String>()
        .to_lowercase();
    if sanitized.is_empty() {
        "bin".to_owned()
    } else {
        sanitized
    }
}

const TEXT_PAYLOAD_MIMES: &[&str] = &[
    "application/json",
    "application/xml",
    "application/javascript",
    "application/x-javascript",
    "application/toml",
    "application/yaml",
    "application/x-yaml",
    "application/sql",
    "application/x-sh",
    "application/xhtml+xml",
];

const TEXT_PAYLOAD_EXTENSIONS: &[&str] = &[
    "c", "cc", "cfg", "conf", "cpp", "css", "csv", "diff", "env", "go", "h", "hh", "hpp", "html",
    "htm", "ini", "java", "js", "json", "jsx", "log", "md", "mjs", "patch", "py", "rb", "rs", "sh",
    "sql", "svg", "toml", "ts", "tsx", "txt", "xml", "yaml", "yml", "zsh",
];

fn is_text_payload(mime_type: &str, name: Option<&str>) -> bool {
    let mime = mime_type.trim().to_lowercase();
    if mime.starts_with("text/") {
        return true;
    }
    if TEXT_PAYLOAD_MIMES.contains(&mime.as_str()) {
        return true;
    }
    name.and_then(|value| std::path::Path::new(value).extension())
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| TEXT_PAYLOAD_EXTENSIONS.contains(&ext.to_lowercase().as_str()))
}

fn file_uri(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let mut encoded = String::with_capacity(raw.len() + 8);
    encoded.push_str("file://");
    for byte in raw.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'/' | b'-' | b'_' | b'.' | b'~') {
            encoded.push(byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

fn file_content_blocks(
    files: &[PersistedAttachment],
    supports_embedded: bool,
) -> (Vec<Value>, Vec<String>) {
    let mut blocks = Vec::new();
    let mut notes = Vec::new();
    let mut text_budget = MAX_EMBEDDED_TEXT_TOTAL_BYTES;
    for file in files {
        let display_name = context::sanitize_display_name(
            file.name
                .as_deref()
                .filter(|value| !value.trim().is_empty())
                .unwrap_or(file.attachment_id.as_str()),
        );
        let uri = file_uri(&file.abs_path);
        notes.push(format!(
            "- attachments/{} (name: {}, mime: {}, size: {} bytes, path: {})",
            file.attachment_id,
            display_name,
            file.mime_type,
            file.size,
            file.abs_path.display()
        ));
        let text_kind = is_text_payload(&file.mime_type, file.name.as_deref());
        let text_payload = text_kind
            && file.data.len() <= MAX_EMBEDDED_TEXT_BYTES
            && file.data.len() <= text_budget
            && std::str::from_utf8(&file.data).is_ok();
        if supports_embedded && text_payload {
            text_budget = text_budget.saturating_sub(file.data.len());
            let text = std::str::from_utf8(&file.data).unwrap_or_default();
            blocks.push(json!({
                "type": "resource",
                "resource": {
                    "uri": uri,
                    "mimeType": file.mime_type,
                    "text": text,
                },
            }));
        } else if supports_embedded && !text_kind {
            blocks.push(json!({
                "type": "resource",
                "resource": {
                    "uri": uri,
                    "mimeType": file.mime_type,
                    "blob": STANDARD.encode(&file.data),
                },
            }));
        } else {
            blocks.push(json!({
                "type": "resource_link",
                "uri": uri,
                "name": display_name,
                "mimeType": file.mime_type,
                "size": file.size,
            }));
        }
    }
    (blocks, notes)
}

fn is_valid_attachment_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_ATTACHMENT_ID_LEN
        && !id.starts_with('.')
        && !id.contains("..")
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_'))
}

fn safe_attachment_filename(
    stamp: u64,
    seq: u64,
    name: Option<&str>,
    ext: &str,
    default_stem: &str,
) -> String {
    let raw_stem = name
        .and_then(|value| std::path::Path::new(value).file_stem())
        .and_then(|value| value.to_str())
        .unwrap_or(default_stem);
    let sanitized: String = raw_stem
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
                ch
            } else {
                '_'
            }
        })
        .take(40)
        .collect();
    let stem = if sanitized.trim_matches('_').is_empty() {
        default_stem
    } else {
        sanitized.as_str()
    };
    format!("{stamp}-{seq}-{stem}.{ext}")
}

fn validate_message_input(
    text: &str,
    images: &[BotImage],
    videos: &[BotVideo],
    files: &[BotFile],
) -> Result<(), BotsError> {
    if text.len() > MAX_TEXT_BYTES {
        return Err(BotsError::Refused("the message is too long".to_owned()));
    }
    if text.trim().is_empty() && images.is_empty() && videos.is_empty() && files.is_empty() {
        return Err(BotsError::Refused("the message is empty".to_owned()));
    }
    if images.len() > MAX_IMAGES_PER_MESSAGE {
        return Err(BotsError::Refused(format!(
            "attach at most {MAX_IMAGES_PER_MESSAGE} images per message"
        )));
    }
    if videos.len() > MAX_VIDEOS_PER_MESSAGE {
        return Err(BotsError::Refused(format!(
            "attach at most {MAX_VIDEOS_PER_MESSAGE} videos per message"
        )));
    }
    if files.len() > MAX_DOCUMENTS_PER_MESSAGE {
        return Err(BotsError::Refused(format!(
            "attach at most {MAX_DOCUMENTS_PER_MESSAGE} files per message"
        )));
    }
    let mut total = 0usize;
    for image in images {
        if image_extension(&image.mime_type).is_none() {
            return Err(BotsError::Refused(format!(
                "unsupported image type {}",
                image.mime_type
            )));
        }
        if image.data.is_empty() {
            return Err(BotsError::Refused("the attached image is empty".to_owned()));
        }
        if image.data.len() > MAX_IMAGE_BYTES {
            return Err(BotsError::Refused(
                "an attached image exceeds the 8 MiB limit".to_owned(),
            ));
        }
        total = total.saturating_add(image.data.len());
        if total > MAX_TOTAL_ATTACHMENT_BYTES {
            return Err(BotsError::Refused(
                "the attached files exceed the 12 MiB message limit".to_owned(),
            ));
        }
    }
    for video in videos {
        if video_extension(&video.mime_type).is_none() {
            return Err(BotsError::Refused(format!(
                "unsupported video type {}",
                video.mime_type
            )));
        }
        if video.data.is_empty() {
            return Err(BotsError::Refused("the attached video is empty".to_owned()));
        }
        if video.data.len() > MAX_VIDEO_BYTES {
            return Err(BotsError::Refused(
                "an attached video exceeds the 12 MiB limit".to_owned(),
            ));
        }
        total = total.saturating_add(video.data.len());
        if total > MAX_TOTAL_ATTACHMENT_BYTES {
            return Err(BotsError::Refused(
                "the attached files exceed the 12 MiB message limit".to_owned(),
            ));
        }
    }
    for file in files {
        if file.data.is_empty() {
            return Err(BotsError::Refused("the attached file is empty".to_owned()));
        }
        if file.data.len() > MAX_DOCUMENT_BYTES {
            return Err(BotsError::Refused(
                "an attached file exceeds the 12 MiB limit".to_owned(),
            ));
        }
        total = total.saturating_add(file.data.len());
        if total > MAX_TOTAL_ATTACHMENT_BYTES {
            return Err(BotsError::Refused(
                "the attached files exceed the 12 MiB message limit".to_owned(),
            ));
        }
    }
    Ok(())
}

fn prepare_spec(spec: &mut BotSpec) -> Result<(), BotsError> {
    crate::store::normalize_legacy_defaults(spec);
    spec.workspace = spec
        .workspace
        .take()
        .map(|dir| dir.trim().to_owned())
        .filter(|dir| !dir.is_empty());
    check_spec(spec)
}

fn check_spec(spec: &BotSpec) -> Result<(), BotsError> {
    if spec.name.trim().is_empty() {
        return Err(BotsError::Refused("a bot needs a name".to_owned()));
    }
    let long = [&spec.name, &spec.soul, &spec.instructions]
        .iter()
        .any(|text| text.len() > MAX_TEXT_BYTES);
    if long {
        return Err(BotsError::Refused("a bot field is too long".to_owned()));
    }
    if let Some(dir) = &spec.workspace {
        check_workspace(dir).map_err(BotsError::Refused)?;
    }
    Ok(())
}

fn check_workspace(dir: &str) -> Result<(), String> {
    let path = Path::new(dir);
    if !path.is_absolute() {
        return Err(format!(
            "the project folder must be an absolute path: {dir}"
        ));
    }
    if !path.is_dir() {
        return Err(format!("the project folder is not a directory: {dir}"));
    }
    Ok(())
}

fn random_key() -> Result<String, BotsError> {
    random_hex::<32>().map_err(|error| BotsError::Agent(error.to_string()))
}

fn private_dir(path: &std::path::Path) -> io::Result<()> {
    DirBuilder::new().recursive(true).mode(0o700).create(path)
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

struct Usable {
    spec: ProviderSpec,
    program: PathBuf,
    env: Vec<(String, String)>,
}

fn path_of(env: &[(String, String)]) -> Option<&str> {
    env.iter()
        .find_map(|(key, value)| (key == "PATH").then_some(value.as_str()))
}

fn unusable_reason(status: &ProviderStatus) -> String {
    match status {
        ProviderStatus::Ready => "ready".to_owned(),
        ProviderStatus::TurnedOff => {
            "turned off in Settings, because it keeps its own shell and file tools".to_owned()
        }
        ProviderStatus::NotFound { command, .. } => {
            format!("{command} is not on the login shell PATH")
        }
        ProviderStatus::NeedsVaultEntry { entry } => format!("add the vault entry {entry}"),
        ProviderStatus::VaultUnreadable(error) | ProviderStatus::CannotStart(error) => {
            error.clone()
        }
        ProviderStatus::NeedsLogin(_) => NEEDS_LOGIN.to_owned(),
    }
}

fn logins(spec: &ProviderSpec, initialized: &Value) -> Vec<Login> {
    let methods = initialized["authMethods"]
        .as_array()
        .map_or(&[][..], Vec::as_slice);
    let terminal: Vec<Login> = methods
        .iter()
        .filter(|method| method["type"] == "terminal")
        .map(|method| {
            let text = |key: &str| method[key].as_str().unwrap_or_default().trim().to_owned();
            let extra = method["args"].as_array().map_or(&[][..], Vec::as_slice);
            let command = std::iter::once(spec.command.clone())
                .chain(spec.args.iter().cloned())
                .chain(
                    extra
                        .iter()
                        .filter_map(|arg| arg.as_str().map(str::to_owned)),
                )
                .collect();
            Login {
                name: text("name"),
                description: text("description"),
                command,
            }
        })
        .collect();
    if !terminal.is_empty() || spec.login.is_empty() {
        return terminal;
    }
    let first = methods.first();
    let text = |key: &str| {
        first
            .and_then(|method| method[key].as_str())
            .unwrap_or_default()
            .trim()
            .to_owned()
    };
    let name = text("name");
    vec![Login {
        name: if name.is_empty() {
            "Log in".to_owned()
        } else {
            name
        },
        description: text("description"),
        command: spec.login.clone(),
    }]
}

enum ReplyError {
    Transient(String),
    Fatal(String),
}

impl ReplyError {
    fn into_message(self) -> String {
        match self {
            Self::Transient(message) | Self::Fatal(message) => message,
        }
    }
}

fn agent_error(error: AcpError) -> BotsError {
    BotsError::Agent(sanitize_provider_error(&error.to_string()))
}

fn storage(error: io::Error) -> BotsError {
    BotsError::Storage(error.to_string())
}

fn describe(error: &BotsError) -> String {
    match error {
        BotsError::NotFound(bot) => format!("there is no bot {}", bot.0),
        BotsError::UnknownProvider(provider) => format!("there is no provider {provider}"),
        BotsError::Unusable { provider, reason } => format!("{provider} cannot run: {reason}"),
        BotsError::Busy(_) => "the bot is already replying".to_owned(),
        BotsError::Agent(reason) | BotsError::Refused(reason) | BotsError::Storage(reason) => {
            reason.clone()
        }
    }
}

fn update_tool_input(turn: &Turn, call: u64, input: &str) {
    for part in lock(&turn.log).parts.iter_mut() {
        if let Part::Tool {
            call: id,
            action: Action::ToolCall { input: slot, .. },
            ..
        } = part
            && *id == call
            && slot.is_empty()
        {
            *slot = input.to_owned();
        }
    }
}

fn extract_tool_name(update: &Value) -> String {
    acp::explicit_tool_name(update)
        .or_else(|| update["title"].as_str())
        .or_else(|| update["kind"].as_str())
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .unwrap_or("tool")
        .to_owned()
}

fn extract_tool_input(update: &Value, name: &str) -> String {
    if let Some(raw) = update.get("rawInput").filter(|value| !value.is_null()) {
        return match raw {
            Value::String(text) => text.trim().to_owned(),
            Value::Object(map) if map.is_empty() => String::new(),
            other => serde_json::to_string(other).unwrap_or_default(),
        };
    }
    update["title"]
        .as_str()
        .map(str::trim)
        .filter(|title| !title.is_empty() && *title != name)
        .unwrap_or_default()
        .to_owned()
}

fn extract_tool_output(update: &Value) -> Option<String> {
    let mut blocks = Vec::new();
    if let Some(items) = update["content"].as_array() {
        for item in items {
            if let Some(text) = item["content"]["text"]
                .as_str()
                .or_else(|| item["text"].as_str())
                .map(str::trim)
                .filter(|text| !text.is_empty())
            {
                blocks.push(text.to_owned());
            } else if item["type"].as_str() == Some("diff")
                && let Some(path) = item["path"].as_str()
            {
                blocks.push(format!("edited {path}"));
            }
        }
    }
    if !blocks.is_empty() {
        return Some(truncate_output(&blocks.join("\n")));
    }
    let raw = update.get("rawOutput").filter(|value| !value.is_null())?;
    let formatted = match raw {
        Value::String(text) => text.trim().to_owned(),
        other => serde_json::to_string_pretty(other).unwrap_or_default(),
    };
    (!formatted.is_empty()).then(|| truncate_output(&formatted))
}

fn truncate_output(text: &str) -> String {
    if text.len() <= MAX_TOOL_OUTPUT_BYTES {
        return text.to_owned();
    }
    let mut end = MAX_TOOL_OUTPUT_BYTES;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_owned()
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|elapsed| u64::try_from(elapsed.as_millis()).ok())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;

    fn test_spec(login: Vec<String>) -> ProviderSpec {
        ProviderSpec {
            id: "example".to_owned(),
            label: "Example".to_owned(),
            command: "example-acp".to_owned(),
            args: Vec::new(),
            install: None,
            transport: crate::providers::TransportKind::Acp,
            env: BTreeMap::new(),
            vault_env: BTreeMap::new(),
            optional_vault_env: BTreeMap::new(),
            login,
            meta: None,
            restricted_meta: None,
            restricted: false,
            enabled: true,
            compaction: false,
        }
    }

    #[test]
    fn refresh_limits_come_from_the_bots_section_and_zero_disables_them() {
        let dir = std::env::temp_dir().join(format!("mango-refresh-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let config = dir.join("config.toml");
        assert_eq!(read_refresh(&config), DEFAULT_REFRESH);
        std::fs::write(
            &config,
            "[bots]\nmax_workers = 3\nrefresh_after_turns = 0\nrefresh_after_minutes = 15\n",
        )
        .unwrap();
        let policy = read_refresh(&config);
        let workers = read_max_workers(&config);
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(
            policy,
            RefreshPolicy {
                after_turns: 0,
                after: Duration::from_secs(15 * 60),
            }
        );
        assert_eq!(workers, 3);
    }

    #[test]
    fn logins_fall_back_to_spec_command_when_no_terminal_auth_method_exists() {
        let spec = test_spec(vec!["example-login".to_owned()]);
        let browser = json!({
            "authMethods": [{
                "id": "browser-auth",
                "name": "Browser Auth",
                "description": "Sign in with browser"
            }]
        });
        assert_eq!(
            logins(&spec, &browser),
            vec![Login {
                name: "Browser Auth".to_owned(),
                description: "Sign in with browser".to_owned(),
                command: vec!["example-login".to_owned()],
            }]
        );

        let empty = json!({ "authMethods": [] });
        assert_eq!(
            logins(&spec, &empty),
            vec![Login {
                name: "Log in".to_owned(),
                description: String::new(),
                command: vec!["example-login".to_owned()],
            }]
        );
    }

    #[test]
    fn validate_message_input_enforces_mime_count_and_size_limits() {
        use mango_protocol::bots::{BotImage, BotVideo};

        let ok = BotImage {
            mime_type: "image/png".to_owned(),
            name: Some("a.png".to_owned()),
            data: vec![1, 2, 3],
        };
        assert!(validate_message_input("", std::slice::from_ref(&ok), &[], &[]).is_ok());
        assert!(validate_message_input("   ", &[], &[], &[]).is_err());

        let bad_mime = BotImage {
            mime_type: "image/svg+xml".to_owned(),
            name: None,
            data: vec![1, 2, 3],
        };
        assert!(validate_message_input("hi", &[bad_mime], &[], &[]).is_err());

        let empty_bytes = BotImage {
            mime_type: "image/png".to_owned(),
            name: None,
            data: Vec::new(),
        };
        assert!(validate_message_input("hi", &[empty_bytes], &[], &[]).is_err());

        let too_many = vec![ok.clone(); MAX_IMAGES_PER_MESSAGE + 1];
        assert!(validate_message_input("hi", &too_many, &[], &[]).is_err());

        let oversized = BotImage {
            mime_type: "image/jpeg".to_owned(),
            name: None,
            data: vec![0; MAX_IMAGE_BYTES + 1],
        };
        assert!(validate_message_input("hi", &[oversized], &[], &[]).is_err());

        let ok_video = BotVideo {
            mime_type: "video/mp4".to_owned(),
            name: Some("clip.mp4".to_owned()),
            data: vec![0, 0, 0, 24, b'f', b't', b'y', b'p'],
        };
        assert!(validate_message_input("", &[], std::slice::from_ref(&ok_video), &[]).is_ok());
        for mime in [
            "video/mp4",
            "video/webm",
            "video/quicktime",
            "video/x-matroska",
            "video/ogg",
        ] {
            let v = BotVideo {
                mime_type: mime.to_owned(),
                name: None,
                data: vec![1, 2, 3],
            };
            assert!(validate_message_input("", &[], &[v], &[]).is_ok(), "{mime}");
        }

        let bad_video_mime = BotVideo {
            mime_type: "video/x-msvideo".to_owned(),
            name: Some("clip.avi".to_owned()),
            data: vec![1, 2, 3],
        };
        assert!(validate_message_input("hi", &[], &[bad_video_mime], &[]).is_err());

        let empty_video = BotVideo {
            mime_type: "video/mp4".to_owned(),
            name: None,
            data: Vec::new(),
        };
        assert!(validate_message_input("hi", &[], &[empty_video], &[]).is_err());

        let too_many_videos = vec![ok_video.clone(); MAX_VIDEOS_PER_MESSAGE + 1];
        assert!(validate_message_input("hi", &[], &too_many_videos, &[]).is_err());

        let oversized_video = BotVideo {
            mime_type: "video/webm".to_owned(),
            name: None,
            data: vec![0; MAX_VIDEO_BYTES + 1],
        };
        assert!(validate_message_input("hi", &[], &[oversized_video], &[]).is_err());

        let combined_img = BotImage {
            mime_type: "image/png".to_owned(),
            name: None,
            data: vec![0; 7 * 1024 * 1024],
        };
        let combined_vid = BotVideo {
            mime_type: "video/mp4".to_owned(),
            name: None,
            data: vec![0; 6 * 1024 * 1024],
        };
        assert!(validate_message_input("hi", &[combined_img], &[combined_vid], &[]).is_err());

        assert!(is_valid_attachment_id("1700000000000-0-clip.mp4"));
        assert!(!is_valid_attachment_id("../secret.mp4"));
        assert!(!is_valid_attachment_id("sub/clip.mp4"));
        assert!(!is_valid_attachment_id(".hidden.mp4"));
        assert!(!is_valid_attachment_id(""));
    }

    #[test]
    fn validate_message_input_enforces_file_limits() {
        use mango_protocol::bots::BotFile;

        let ok = BotFile {
            mime_type: "application/pdf".to_owned(),
            name: Some("doc.pdf".to_owned()),
            data: vec![37, 80, 68, 70],
        };
        assert!(validate_message_input("", &[], &[], std::slice::from_ref(&ok)).is_ok());
        assert!(validate_message_input("   ", &[], &[], &[]).is_err());

        let empty = BotFile {
            mime_type: "text/plain".to_owned(),
            name: None,
            data: Vec::new(),
        };
        assert!(validate_message_input("hi", &[], &[], &[empty]).is_err());

        let too_many = vec![ok.clone(); MAX_DOCUMENTS_PER_MESSAGE + 1];
        assert!(validate_message_input("hi", &[], &[], &too_many).is_err());

        let oversized = BotFile {
            mime_type: "application/zip".to_owned(),
            name: Some("big.zip".to_owned()),
            data: vec![0; MAX_DOCUMENT_BYTES + 1],
        };
        assert!(validate_message_input("hi", &[], &[], &[oversized]).is_err());

        let img = BotImage {
            mime_type: "image/png".to_owned(),
            name: None,
            data: vec![0; 7 * 1024 * 1024],
        };
        let doc = BotFile {
            mime_type: "application/pdf".to_owned(),
            name: None,
            data: vec![0; 6 * 1024 * 1024],
        };
        assert!(validate_message_input("hi", &[img], &[], &[doc]).is_err());
    }

    fn persisted_file(mime: &str, name: Option<&str>, data: Vec<u8>) -> PersistedAttachment {
        let ext = attachment_extension(mime, name);
        let attachment_id = safe_attachment_filename(1, 0, name, &ext, "file");
        let abs_path = PathBuf::from("/tmp/ws/attachments").join(&attachment_id);
        PersistedAttachment {
            mime_type: mime.to_owned(),
            name: name.map(str::to_owned),
            size: data.len() as u64,
            attachment_id,
            abs_path,
            data,
        }
    }

    #[test]
    fn file_content_blocks_embed_text_and_blob_when_capable_and_link_otherwise() {
        let text = persisted_file("text/markdown", Some("notes.md"), b"# Hello\n".to_vec());
        let pdf = persisted_file("application/pdf", Some("doc.pdf"), vec![37, 80, 68, 70, 45]);
        let zip = persisted_file("application/zip", Some("a.zip"), vec![80, 75, 3, 4]);
        let files = vec![text.clone(), pdf.clone(), zip.clone()];

        let (blocks, notes) = file_content_blocks(&files, true);
        assert_eq!(blocks.len(), 3);
        assert_eq!(notes.len(), 3);
        assert_eq!(blocks[0]["type"], "resource");
        assert_eq!(blocks[0]["resource"]["text"], "# Hello\n");
        assert_eq!(blocks[0]["resource"]["mimeType"], "text/markdown");
        assert!(
            blocks[0]["resource"]["uri"]
                .as_str()
                .unwrap()
                .starts_with("file:///tmp/ws/attachments/")
        );
        assert_eq!(blocks[1]["type"], "resource");
        assert_eq!(blocks[1]["resource"]["mimeType"], "application/pdf");
        assert_eq!(
            blocks[1]["resource"]["blob"],
            STANDARD.encode([37, 80, 68, 70, 45])
        );
        assert_eq!(blocks[2]["type"], "resource");
        assert!(blocks[2]["resource"]["blob"].is_string());
        assert!(notes[0].contains("name: notes.md"));
        assert!(notes[0].contains("mime: text/markdown"));
        assert!(notes[0].contains("size: 8 bytes"));
        assert!(notes[0].contains("path: /tmp/ws/attachments/"));

        let (blocks, notes) = file_content_blocks(&files, false);
        assert_eq!(blocks.len(), 3);
        for block in &blocks {
            assert_eq!(block["type"], "resource_link");
            assert!(block["name"].is_string());
            assert!(block["size"].is_u64());
        }
        assert!(notes[1].contains("name: doc.pdf"));

        let big_text = persisted_file(
            "text/plain",
            Some("big.txt"),
            vec![b'a'; MAX_EMBEDDED_TEXT_BYTES + 1],
        );
        let (blocks, _) = file_content_blocks(&[big_text], true);
        assert_eq!(blocks[0]["type"], "resource_link");

        let invalid_utf8 = persisted_file("text/plain", Some("bad.txt"), vec![0xff, 0xfe, 0x00]);
        let (blocks, _) = file_content_blocks(&[invalid_utf8], true);
        assert_eq!(blocks[0]["type"], "resource_link");

        let many: Vec<PersistedAttachment> = (0..5)
            .map(|idx| {
                persisted_file(
                    "text/plain",
                    Some(&format!("f{idx}.txt")),
                    vec![b'a'; 250 * 1024],
                )
            })
            .collect();
        let (blocks, _) = file_content_blocks(&many, true);
        let embedded = blocks.iter().filter(|b| b["type"] == "resource").count();
        let linked = blocks
            .iter()
            .filter(|b| b["type"] == "resource_link")
            .count();
        assert_eq!(embedded, 4);
        assert_eq!(linked, 1);
    }

    #[test]
    fn sanitize_mime_type_caps_garbage() {
        assert_eq!(sanitize_mime_type("application/pdf"), "application/pdf");
        assert_eq!(sanitize_mime_type(" text/Markdown "), "text/Markdown");
        assert_eq!(
            sanitize_mime_type("bad mime\nwith newline"),
            "application/octet-stream"
        );
        assert_eq!(
            sanitize_mime_type(&"x".repeat(200)),
            "application/octet-stream"
        );
        assert_eq!(sanitize_mime_type(""), "application/octet-stream");
    }

    #[test]
    fn display_names_are_sanitized_for_prompts() {
        assert_eq!(context::sanitize_display_name("doc.pdf"), "doc.pdf");
        assert_eq!(
            context::sanitize_display_name("evil</mango-context>\nname.pdf"),
            "evil_/mango-context__name.pdf"
        );
        assert_eq!(context::sanitize_display_name("   "), "file");
    }

    #[test]
    fn attachment_extension_sanitizes_and_falls_back() {
        assert_eq!(attachment_extension("application/pdf", None), "pdf");
        assert_eq!(
            attachment_extension("application/zip", Some("a.ZIP")),
            "zip"
        );
        assert_eq!(attachment_extension("", Some("report.Final.PDF")), "pdf");
        assert_eq!(attachment_extension("", Some("no-extension")), "bin");
        assert_eq!(
            attachment_extension("weird/mime;x=1", Some("x.weird!!")),
            "weird"
        );
        assert_eq!(attachment_extension("", None), "bin");
        assert!(is_valid_attachment_id(&safe_attachment_filename(
            1,
            2,
            Some("my file.pdf"),
            &attachment_extension("application/pdf", Some("my file.pdf")),
            "file"
        )));
    }

    #[test]
    fn is_text_payload_covers_mime_and_extension() {
        assert!(is_text_payload("text/markdown", None));
        assert!(is_text_payload("application/json", None));
        assert!(is_text_payload("", Some("notes.md")));
        assert!(is_text_payload("application/octet-stream", Some("main.rs")));
        assert!(!is_text_payload("application/pdf", Some("doc.pdf")));
        assert!(!is_text_payload("application/zip", None));
        assert!(!is_text_payload("", None));
    }

    #[test]
    fn prepare_spec_trims_the_project_folder_and_refuses_bad_ones() {
        let mut spec = BotSpec {
            name: "Pip".to_owned(),
            avatar: mango_protocol::bots::Avatar {
                shape: "mug".to_owned(),
                color: "#ff6a1a".to_owned(),
            },
            provider: "demo".to_owned(),
            model: None,
            effort: None,
            soul: String::new(),
            instructions: String::new(),
            turn_reminder: String::new(),
            calls_enabled: false,
            call_rules: String::new(),
            voice_id: None,
            call_cooldown_secs: None,
            workspace: Some("  ".to_owned()),
            answer_prompts: Vec::new(),
            trust_worker_dirs: false,
        };
        prepare_spec(&mut spec).unwrap();
        assert_eq!(spec.workspace, None);

        let dir = std::env::temp_dir();
        spec.workspace = Some(format!(" {} ", dir.display()));
        prepare_spec(&mut spec).unwrap();
        assert_eq!(spec.workspace.as_deref(), Some(dir.to_str().unwrap()));

        spec.workspace = Some("relative/dir".to_owned());
        assert!(
            matches!(prepare_spec(&mut spec), Err(BotsError::Refused(reason)) if reason.contains("absolute"))
        );

        spec.workspace = Some(dir.join("mango-no-such-folder").display().to_string());
        assert!(
            matches!(prepare_spec(&mut spec), Err(BotsError::Refused(reason)) if reason.contains("not a directory"))
        );
    }

    #[test]
    fn resolve_agent_cwd_refuses_home_or_root_default_and_uses_project() {
        let home = Path::new("/home/alice");
        let project = Path::new("/home/alice/worktrees/app");

        let home_err = resolve_agent_cwd(None, Some(home), Some(home)).unwrap_err();
        assert!(home_err.contains("refusing to default"), "{home_err}");

        let root_err = resolve_agent_cwd(None, Some(Path::new("/")), Some(home)).unwrap_err();
        assert!(root_err.contains("refusing to default"), "{root_err}");

        let missing_err = resolve_agent_cwd(None, None, Some(home)).unwrap_err();
        assert!(missing_err.contains("is required"), "{missing_err}");

        assert_eq!(
            resolve_agent_cwd(None, Some(project), Some(home)).unwrap(),
            "/home/alice/worktrees/app"
        );
        assert_eq!(
            resolve_agent_cwd(Some("~/repos/demo"), Some(home), Some(home)).unwrap(),
            "/home/alice/repos/demo"
        );
        assert_eq!(
            resolve_agent_cwd(Some("sub"), Some(project), Some(home)).unwrap(),
            "/home/alice/worktrees/app/sub"
        );
        assert!(resolve_agent_cwd(Some("sub"), Some(home), Some(home)).is_err());
        assert!(resolve_agent_cwd(Some("   "), Some(project), Some(home)).is_err());
    }
}
