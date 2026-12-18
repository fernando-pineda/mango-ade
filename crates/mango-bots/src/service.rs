use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::DirBuilder;
use std::future::Future;
use std::io;
use std::os::unix::fs::{DirBuilderExt, FileExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError, Weak};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use chrono::Local;
use mango_daemon::{BOT_TOOLS_ONLY, Caller, EventSink, SendError, Service, random_hex};
use mango_protocol::bots::{
    Action, AttachmentKind, Avatar, BlockingPrompt, Bot, BotEvent, BotFile, BotId, BotImage,
    BotNotificationKind, BotSettings, BotSpec, BotVideo, Bots, BotsError, BotsRequest,
    BotsResponse, BrowserStep, ChatMessage, Computer, CustomComponent, CustomComponentSpec,
    Feedback, FlowCommand, GeneratedImage, GenerationStatus, GroupId, ImageFormat, ImageGeneration,
    Key, KeysSent, ListedBot, Login, MAX_SENT_KEYS, MAX_TRANSFER_CHUNK_BYTES, MediaKind,
    MediaSource, Outcome, PageRequest, PageToolCall, Part, PeerBot, PromptKind, Provider,
    ProviderStatus, QueuedMessage, Role, Schedule, ScheduledTask, ScheduledTaskSpec,
    SessionOptions, TaskRunStatus, UiChartKind, UiComponent, UiDesignOption, UiMedia, UiNumber,
    UiOptionPreview, UiPlace, WorkTask, WorkTaskPatch, WorkTaskPriority, WorkTaskSpec,
    WorkTaskStatus, present,
};
use mango_protocol::session::{OwnedSession, SessionId, SessionInfo};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::{Notify, broadcast, mpsc};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use crate::acp::{self, AcpError, AgentDriver, Launch};
use crate::address::public_web_address;
use crate::context;
use crate::custom_ui;
use crate::generation::{self, Image};
use crate::knowledge;
use crate::peers::{format_peer_bots, resolve_target};
use crate::provider_error::{is_transient_provider_error, sanitize_provider_error};
use crate::providers::{self, ProviderSpec};
use crate::runners::{Runner, Runners};
use crate::schedule::{self, Due};
use crate::side_reply::{self, Classified};
use crate::store::Store;
use crate::tui_model;
use crate::web_search;

mod group_chat;

use group_chat::{GroupState, group_turn, refresh_group_sessions, turn_events};

const DATABASE: &str = "bots.sqlite3";
const IDLE_STOP: Duration = Duration::from_secs(10 * 60);
pub const DEFAULT_COMPACT_AFTER: Duration = Duration::from_secs(30 * 60);
pub const DEFAULT_COMPACT_MIN_MESSAGES: usize = 4;
pub const DEFAULT_TURN_IDLE_TIMEOUT: Duration = Duration::from_secs(30 * 60);
pub const DEFAULT_SIDE_REPLY_TIMEOUT: Duration = Duration::from_secs(15);
pub const DEFAULT_MAX_WORKERS: usize = 8;
const PROBE_LIMIT: Duration = Duration::from_secs(30);
const AUTH_REQUIRED: i64 = -32000;
const NEEDS_LOGIN: &str = "it needs a login; Settings > Providers shows the command to run";
const STOP_GRACE: Duration = Duration::from_secs(5);
const REWIND_ATTEMPTS: usize = 5;
const DEFAULT_RETRY_DELAYS: &[Duration] = &[Duration::from_secs(1), Duration::from_secs(3)];
const HISTORY: u32 = 100;
const TURN_EVENT_CAPACITY: usize = 4096;
const MAX_TEXT_BYTES: usize = 256 * 1024;
const MAX_IMAGES_PER_MESSAGE: usize = 8;
const MIB: usize = 1024 * 1024;
const MAX_IMAGE_BYTES: usize = 25 * MIB;
const MAX_VIDEOS_PER_MESSAGE: usize = 4;
const MAX_VIDEO_BYTES: usize = 256 * MIB;
const MAX_DOCUMENTS_PER_MESSAGE: usize = 8;
const MAX_DOCUMENT_BYTES: usize = 100 * MIB;
const PATH_FALLBACK_SLACK_MS: u64 = 2_000;
const IMAGE_NOT_RETURNED: &str = "the image did not come back in this reply";
const MAX_EMBEDDED_TEXT_BYTES: usize = 256 * 1024;
const MAX_EMBEDDED_TEXT_TOTAL_BYTES: usize = 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES: usize = 512 * MIB;
const MAX_INLINE_MEDIA_BYTES: u64 = 20 * MIB as u64;
const MAX_SERVED_ATTACHMENT_BYTES: u64 = 12 * MIB as u64;
const UPLOADS: &str = "uploads";
const UPLOAD_TTL: Duration = Duration::from_secs(60 * 60);
const MAX_PENDING_UPLOADS_PER_BOT: usize = 32;
const MAX_ATTACHMENT_ID_LEN: usize = 128;

static ATTACHMENT_SEQ: AtomicU64 = AtomicU64::new(0);
const MAX_ACP_TOOLS: usize = 128;
const MAX_UI_ITEMS: usize = 24;
const MAX_FORECAST_DAYS: usize = 7;
const MAX_QUESTIONS: usize = 10;
const MAX_CHART_SERIES: usize = 6;
const MAX_CHART_POINTS: usize = 60;
const MAX_AVATAR_FIELD_BYTES: usize = 64;
const MAX_UI_COMPONENT_BYTES: usize = 128 * 1024;
const MAX_UI_OPTIONS: usize = 4;
const MAX_UI_OPTION_HTML_BYTES: usize = 64 * 1024;
const UI_OPTION_HEIGHTS: std::ops::RangeInclusive<u32> = 120..=1600;
const UNSAFE_UI_OPTION_MARKUP: [&str; 6] = [
    "<script",
    "<iframe",
    "<object",
    "<embed",
    "javascript:",
    "vbscript:",
];
const MAX_TOOL_OUTPUT_BYTES: usize = 64 * 1024;
const MAX_READ_LINES: u32 = 500;
const WAIT_LINES: u32 = 80;
const MAX_WAIT_SECONDS: u32 = 300;
const WAIT_QUIET: Duration = Duration::from_secs(5);
const WAIT_POLL: Duration = Duration::from_secs(1);
const DEFAULT_TASK_POLL: Duration = Duration::from_secs(15);
const INITIAL_PROMPT_WINDOW: Duration = Duration::from_secs(12);
const INITIAL_PROMPT_DELAYS_MS: &[u64] = &[100, 150, 250, 400, 500];
const MAX_TASK_PROMPT_BYTES: usize = 64 * 1024;
const MAX_TASK_OUTPUT_BYTES: usize = 4096;
const MAX_TASKS_PER_BOT: usize = 50;
const MAX_WORK_TASKS: usize = 2000;
const MAX_WORK_TASKS_PER_BOT: usize = 500;
const MAX_WORK_TASK_TITLE_BYTES: usize = 256;
const MAX_WORK_TASK_DESCRIPTION_BYTES: usize = 4 * 1024;
const MAX_WORKER_NAME_BYTES: usize = 128;
pub(crate) const WORK_TASK_TOOLS: &[&str] =
    &["task_list", "task_create", "task_update", "task_delete"];
pub(crate) const GROUP_TOOLS: &[&str] = &["groups", "message_group"];
const TASK_GRACE: Duration = Duration::from_secs(60);
const REPORT_BROADCAST_CAPACITY: usize = 256;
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
const INHERITED_ENV_PREFIXES: [&str; 2] = ["AWS_", "OPENCODE_"];

fn is_inherited(name: &str) -> bool {
    INHERITED_ENV.contains(&name)
        || INHERITED_ENV_PREFIXES
            .iter()
            .any(|prefix| name.starts_with(prefix))
}

fn inherited(
    login: Vec<(String, String)>,
    process: impl Iterator<Item = (String, String)>,
) -> Vec<(String, String)> {
    let mut merged: HashMap<String, String> = process.collect();
    merged.extend(login);
    merged
        .into_iter()
        .filter(|(name, _)| is_inherited(name))
        .collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BotNotification {
    pub bot: BotId,
    pub bot_name: String,
    pub avatar: Avatar,
    pub kind: BotNotificationKind,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NewWorker {
    pub name: String,
    pub cwd: Option<String>,
    pub command: Vec<String>,
    pub gh_user: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OwnerAudience {
    Asked,
    Unprompted,
}

fn owner_audience(input: &TurnInput, unseen: &[ChatMessage]) -> Option<OwnerAudience> {
    match input {
        TurnInput::Owner(_) => Some(OwnerAudience::Asked),
        TurnInput::Task(_) => Some(OwnerAudience::Unprompted),
        TurnInput::Reports => unseen
            .iter()
            .any(|message| !matches!(message.role, Role::PeerBot { .. }))
            .then_some(OwnerAudience::Unprompted),
    }
}

fn owner_notification(
    audience: Option<OwnerAudience>,
    outcome: &Result<(), String>,
    discarded: bool,
    stopped_by_owner: bool,
    snippet: Option<String>,
) -> Option<BotNotificationKind> {
    if discarded || stopped_by_owner {
        return None;
    }
    match (audience?, outcome) {
        (OwnerAudience::Asked, Ok(())) => Some(BotNotificationKind::Finished { snippet }),
        (OwnerAudience::Asked, Err(error)) => Some(BotNotificationKind::Failed {
            error: error.clone(),
        }),
        (OwnerAudience::Unprompted, Ok(())) => {
            snippet.map(|snippet| BotNotificationKind::Finished {
                snippet: Some(snippet),
            })
        }
        (OwnerAudience::Unprompted, Err(_)) => None,
    }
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
    fn browser_snapshot(
        &self,
        bot: BotId,
        diff: bool,
    ) -> impl Future<Output = Result<String, String>> + Send;
    fn browser_act(
        &self,
        bot: BotId,
        steps: Vec<BrowserStep>,
    ) -> impl Future<Output = Result<String, String>> + Send;
    fn browser_flow(
        &self,
        bot: BotId,
        command: FlowCommand,
    ) -> impl Future<Output = Result<String, String>> + Send {
        let _ = (bot, command);
        async { Err("saved browser flows are not supported by this host".to_owned()) }
    }
    fn browser_fetch(
        &self,
        bot: BotId,
        request: PageRequest,
    ) -> impl Future<Output = Result<String, String>> + Send {
        let _ = (bot, request);
        async { Err("page requests are not supported by this host".to_owned()) }
    }
    fn browser_network(
        &self,
        bot: BotId,
        filter: Option<String>,
        id: Option<u32>,
    ) -> impl Future<Output = Result<String, String>> + Send {
        let _ = (bot, filter, id);
        async { Err("network capture is not supported by this host".to_owned()) }
    }
    fn page_tools(
        &self,
        bot: BotId,
        call: Option<PageToolCall>,
    ) -> impl Future<Output = Result<String, String>> + Send {
        let _ = (bot, call);
        async { Err("page tools are not supported by this host".to_owned()) }
    }
    fn screenshot(&self, bot: BotId) -> impl Future<Output = Result<Vec<u8>, String>> + Send;
    fn capture(
        &self,
        bot: BotId,
        format: ImageFormat,
    ) -> impl Future<Output = Result<Vec<u8>, String>> + Send;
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
        from: &PeerSender,
        message: &str,
    ) -> impl Future<Output = Result<(), String>> + Send {
        let _ = (place, bot, from, message);
        async { Err("cross-machine bot messaging is not configured".to_owned()) }
    }
    fn notify_bot(&self, _notification: BotNotification) {}
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeerSender {
    pub place: String,
    pub bot: BotId,
    pub name: String,
    pub avatar: Option<Avatar>,
}

pub struct BotsConfig {
    pub state_dir: PathBuf,
    pub providers_file: PathBuf,
    pub mango_program: PathBuf,
    pub daemon_socket: PathBuf,
    pub task_poll_interval: Option<Duration>,
    pub compact_after: Duration,
    pub compact_min_messages: usize,
    pub turn_idle_timeout: Duration,
    pub side_reply_timeout: Duration,
    pub max_workers: usize,
}

#[derive(Default, Deserialize)]
struct BotsFile {
    bots: Option<BotsSection>,
}

#[derive(Default, Deserialize)]
struct BotsSection {
    max_workers: Option<usize>,
    idle_compact_minutes: Option<u64>,
    turn_idle_timeout_minutes: Option<u64>,
    side_reply_timeout_seconds: Option<u64>,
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

pub fn read_compact_after(config_path: &Path) -> Duration {
    read_bots_section(config_path)
        .idle_compact_minutes
        .map_or(DEFAULT_COMPACT_AFTER, |minutes| {
            Duration::from_secs(minutes.saturating_mul(60))
        })
}

pub fn read_turn_idle_timeout(config_path: &Path) -> Duration {
    read_bots_section(config_path)
        .turn_idle_timeout_minutes
        .map_or(DEFAULT_TURN_IDLE_TIMEOUT, |minutes| {
            Duration::from_secs(minutes.saturating_mul(60))
        })
}

pub fn read_side_reply_timeout(config_path: &Path) -> Duration {
    read_bots_section(config_path)
        .side_reply_timeout_seconds
        .map_or(DEFAULT_SIDE_REPLY_TIMEOUT, Duration::from_secs)
}

#[derive(Debug, thiserror::Error)]
pub enum OpenError {
    #[error("cannot create the bots state directory {path}: {source}")]
    Io { path: PathBuf, source: io::Error },
    #[error("cannot open the bots database: {0}")]
    Storage(#[from] rusqlite::Error),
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
    live: Mutex<Live>,
    probes: Mutex<HashMap<ProbeKey, Result<Probe, String>>>,
    choices: Mutex<HashMap<BotId, Arc<tokio::sync::Mutex<()>>>>,
    task_poll: Duration,
    runners: Runners,
    reports: broadcast::Sender<BotEvent>,
    next_queued: AtomicU64,
    uploads: Mutex<HashMap<String, Upload>>,
    next_upload: AtomicU64,
}

#[derive(Clone)]
struct Probe {
    signed_out: Option<Vec<Login>>,
    session: Value,
}

type ProbeKey = (String, Option<String>, String);

enum Choice {
    Model(String),
    Effort(String),
}

impl Choice {
    fn id(&self) -> &str {
        match self {
            Self::Model(id) | Self::Effort(id) => id,
        }
    }

    fn offered(&self, options: &SessionOptions) -> bool {
        match self {
            Self::Model(model) => options.models.iter().any(|offered| &offered.id == model),
            Self::Effort(effort) => options.efforts.iter().any(|offered| &offered.id == effort),
        }
    }

    fn apply(&self, spec: &mut BotSpec) {
        match self {
            Self::Model(model) => spec.model = Some(model.clone()),
            Self::Effort(effort) => spec.effort = Some(effort.clone()),
        }
    }
}

#[derive(Default)]
struct Live {
    bots: HashMap<BotId, BotState>,
    keys: HashMap<String, BotId>,
    group_keys: HashMap<String, (GroupId, BotId)>,
    groups: HashMap<GroupId, GroupState>,
    waiting_alerts: HashMap<(BotId, SessionId), (String, Instant)>,
}

#[derive(Clone, Copy)]
enum Boundary {
    Idle,
    Compacted,
    Clear,
}

impl Boundary {
    fn role(self) -> Role {
        match self {
            Self::Idle | Self::Compacted => Role::Compaction,
            Self::Clear => Role::Clear,
        }
    }

    fn min_messages(self) -> usize {
        match self {
            Self::Idle | Self::Compacted => 1,
            Self::Clear => 0,
        }
    }

    fn summary(self, previous: Option<&ChatMessage>, messages: &[ChatMessage]) -> String {
        match self {
            Self::Idle => context::compaction_summary(previous, messages),
            Self::Compacted => context::compacted_summary(previous, messages),
            Self::Clear => context::CLEARED.to_owned(),
        }
    }
}

#[derive(Default)]
struct BotState {
    agent: Option<Running>,
    turn: Option<Arc<Turn>>,
    idle: u64,
    unseen_reports: Vec<ChatMessage>,
    refresh: bool,
    pending_boundary: Option<Boundary>,
    wake_up: bool,
    pending_tasks: VecDeque<u64>,
    options: Option<SessionOptions>,
    generation: u64,
    running_task: Option<u64>,
    queue: VecDeque<Queued>,
    steer: Option<MessageInput>,
    paused: bool,
    side: SideState,
}

impl BotState {
    fn queued(&self) -> Vec<QueuedMessage> {
        self.queue.iter().map(Queued::message).collect()
    }
}

#[derive(Default)]
struct SideState {
    pending: VecDeque<Queued>,
    working: bool,
    session: Option<SideSession>,
    cancel: CancellationToken,
}

impl SideState {
    fn queued(&self) -> Vec<QueuedMessage> {
        self.pending.iter().map(Queued::message).collect()
    }
}

struct SideSession {
    agent: Box<dyn AgentDriver>,
    updates: mpsc::UnboundedReceiver<Value>,
    session: String,
    primed: bool,
}

struct SideJob {
    id: u64,
    text: String,
    attachments: Vec<String>,
    cancel: CancellationToken,
    turn: Arc<Turn>,
    queued: Vec<String>,
}

struct Acked {
    reply: String,
    rows: Vec<u64>,
}

struct Queued {
    id: u64,
    input: MessageInput,
    queued_at_ms: u64,
}

impl Queued {
    fn message(&self) -> QueuedMessage {
        let input = &self.input;
        let names = input
            .images
            .iter()
            .map(|image| (&image.name, &image.mime_type))
            .chain(
                input
                    .stored_images
                    .iter()
                    .chain(&input.videos)
                    .chain(&input.files)
                    .map(|item| (&item.name, &item.mime_type)),
            )
            .map(|(name, mime_type)| name.clone().unwrap_or_else(|| mime_type.clone()));
        QueuedMessage {
            id: self.id,
            text: input.text.clone(),
            attachments: names.collect(),
            queued_at_ms: self.queued_at_ms,
        }
    }
}

enum TurnInput {
    Owner(MessageInput),
    Reports,
    Task(ScheduledTask),
}

enum Enqueued {
    Started,
    Queued,
    Already,
}

#[derive(Clone, Copy)]
struct PromptCaps {
    image: bool,
    video: bool,
    embedded: bool,
}

struct Running {
    bot: BotId,
    options: Value,
    agent: Box<dyn AgentDriver>,
    updates: mpsc::UnboundedReceiver<Value>,
    session: String,
    key: String,
    primed: bool,
    caps: PromptCaps,
}

#[derive(Clone)]
struct PersistedAttachment {
    mime_type: String,
    name: Option<String>,
    size: u64,
    attachment_id: String,
    abs_path: PathBuf,
}

impl PersistedAttachment {
    fn measured(&self) -> Measured<'_> {
        Measured {
            mime_type: &self.mime_type,
            size: self.size,
        }
    }

    fn read_inline(&self, budget: &mut u64) -> Result<Option<Vec<u8>>, String> {
        if self.size > *budget {
            return Ok(None);
        }
        let data = std::fs::read(&self.abs_path)
            .map_err(|error| format!("cannot read {}: {error}", self.abs_path.display()))?;
        *budget = budget.saturating_sub(data.len() as u64);
        Ok(Some(data))
    }
}

struct Upload {
    bot: BotId,
    kind: AttachmentKind,
    size: u64,
    written: u64,
    writing: bool,
    touched: Instant,
}

struct Staged {
    path: PathBuf,
    size: u64,
}

impl Drop for Staged {
    fn drop(&mut self) {
        remove_staged(&self.path);
    }
}

enum Body {
    Inline(Vec<u8>),
    Staged(Staged),
}

struct Incoming {
    mime_type: String,
    name: Option<String>,
    body: Body,
}

impl Incoming {
    fn measured(&self) -> Measured<'_> {
        Measured {
            mime_type: &self.mime_type,
            size: match &self.body {
                Body::Inline(data) => data.len() as u64,
                Body::Staged(staged) => staged.size,
            },
        }
    }
}

struct Measured<'a> {
    mime_type: &'a str,
    size: u64,
}

#[derive(Default)]
struct Attached<'a> {
    images: &'a [BotImage],
    stored_images: &'a [PersistedAttachment],
    videos: &'a [PersistedAttachment],
    files: &'a [PersistedAttachment],
}

struct MessageInput {
    text: String,
    images: Vec<BotImage>,
    stored_images: Vec<PersistedAttachment>,
    videos: Vec<PersistedAttachment>,
    files: Vec<PersistedAttachment>,
    reply: Option<Box<Part>>,
    steered: bool,
    acked: Option<Acked>,
}

impl MessageInput {
    fn attached(&self) -> Attached<'_> {
        Attached {
            images: &self.images,
            stored_images: &self.stored_images,
            videos: &self.videos,
            files: &self.files,
        }
    }

    fn has_media(&self) -> bool {
        !(self.images.is_empty()
            && self.stored_images.is_empty()
            && self.videos.is_empty()
            && self.files.is_empty())
    }

    fn parts(&self) -> Vec<Part> {
        let mut parts: Vec<Part> = self.reply.iter().map(|reply| (**reply).clone()).collect();
        parts.extend(self.images.iter().map(|image| Part::Image {
            mime_type: image.mime_type.clone(),
            name: image.name.clone(),
            data: image.data.clone(),
        }));
        parts.extend(self.stored_images.iter().map(|image| Part::StoredImage {
            mime_type: image.mime_type.clone(),
            name: image.name.clone(),
            size: image.size,
            attachment_id: image.attachment_id.clone(),
        }));
        parts.extend(self.videos.iter().map(|video| Part::Video {
            mime_type: video.mime_type.clone(),
            name: video.name.clone(),
            size: video.size,
            attachment_id: video.attachment_id.clone(),
        }));
        parts.extend(self.files.iter().map(|file| Part::File {
            mime_type: file.mime_type.clone(),
            name: file.name.clone(),
            size: file.size,
            attachment_id: file.attachment_id.clone(),
        }));
        if !self.text.is_empty() {
            parts.push(Part::Text(self.text.clone()));
        }
        parts
    }

    fn prompt(&self) -> String {
        let text = match self.reply.as_deref() {
            Some(Part::Reply {
                author, excerpt, ..
            }) => format!("{}\n{}", context::reply_line(author, excerpt), self.text),
            _ => self.text.clone(),
        };
        let text = match &self.acked {
            Some(acked) => context::side_acked(&acked.reply, &text),
            None => text,
        };
        if self.steered {
            context::steered(&text)
        } else {
            text
        }
    }

    fn discard(&self) {
        if self.acked.is_some() {
            return;
        }
        for item in self
            .stored_images
            .iter()
            .chain(&self.videos)
            .chain(&self.files)
        {
            if let Err(error) = std::fs::remove_file(&item.abs_path) {
                eprintln!("bots cannot remove {}: {error}", item.abs_path.display());
            }
        }
    }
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

#[derive(Default)]
struct TurnImages {
    calls: HashMap<String, u64>,
    claimed: HashSet<u64>,
    digests: HashMap<u64, u64>,
    closed: bool,
}

struct ImageImport {
    id: u64,
    payloads: Vec<String>,
    paths: Vec<PathBuf>,
}

struct StoredImage {
    image: GeneratedImage,
    digest: u64,
}

struct Turn {
    log: Mutex<TurnLog>,
    request: OnceLock<String>,
    images: Mutex<TurnImages>,
    acp_tools: Mutex<HashMap<String, AcpTool>>,
    ignored_acp_tools: Mutex<HashSet<String>>,
    stop: CancellationToken,
    discard: AtomicBool,
    timed_out: AtomicBool,
    next_call: AtomicU64,
    ended: CancellationToken,
    compacted: AtomicBool,
    activity: Notify,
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
            request: OnceLock::new(),
            images: Mutex::new(TurnImages::default()),
            acp_tools: Mutex::new(HashMap::new()),
            ignored_acp_tools: Mutex::new(HashSet::new()),
            stop: CancellationToken::new(),
            discard: AtomicBool::new(false),
            timed_out: AtomicBool::new(false),
            next_call: AtomicU64::new(1),
            ended: CancellationToken::new(),
            compacted: AtomicBool::new(false),
            activity: Notify::new(),
        }
    }

    fn touch_activity(&self) {
        self.activity.notify_one();
    }

    async fn watch_inactivity(&self, timeout: Duration) {
        loop {
            tokio::select! {
                () = self.activity.notified() => {}
                () = tokio::time::sleep(timeout) => {
                    self.timed_out.store(true, Ordering::Relaxed);
                    self.stop.cancel();
                    return;
                }
                () = self.stop.cancelled() => return,
            }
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
            Part::Tool { .. }
            | Part::Image { .. }
            | Part::StoredImage { .. }
            | Part::Video { .. }
            | Part::File { .. }
            | Part::Ui(_)
            | Part::Generation(_) => true,
            Part::Reply { .. } => false,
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
            Outcome::Image { .. } | Outcome::Picture { .. } => {
                Outcome::Text("screenshot taken".to_owned())
            }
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

    fn show_ui(&self, component: UiComponent) {
        let mut log = lock(&self.log);
        log.parts.push(Part::Ui(component.clone()));
        let _ = log.events.send(BotEvent::Ui(component));
    }

    fn push_generation(&self, generation: ImageGeneration) {
        let mut log = lock(&self.log);
        log.parts.push(Part::Generation(generation.clone()));
        let _ = log.events.send(BotEvent::Generation(generation));
    }

    fn replace_generation(&self, generation: &ImageGeneration) {
        let mut log = lock(&self.log);
        for part in &mut log.parts {
            if let Part::Generation(existing) = part
                && existing.id == generation.id
            {
                *existing = generation.clone();
            }
        }
        let _ = log.events.send(BotEvent::Generation(generation.clone()));
    }

    fn generation(&self, id: u64) -> Option<ImageGeneration> {
        lock(&self.log).parts.iter().find_map(|part| match part {
            Part::Generation(generation) if generation.id == id => Some(generation.clone()),
            _ => None,
        })
    }

    fn texts_after_generation(&self, id: u64) -> Vec<String> {
        let log = lock(&self.log);
        log.parts
            .iter()
            .skip_while(|part| !matches!(part, Part::Generation(generation) if generation.id == id))
            .filter_map(|part| match part {
                Part::Text(text) => Some(text.clone()),
                _ => None,
            })
            .collect()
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
            Part::Ui(component) => events.push(BotEvent::Ui(component.clone())),
            Part::Generation(generation) => events.push(BotEvent::Generation(generation.clone())),
            Part::Image { .. }
            | Part::StoredImage { .. }
            | Part::Video { .. }
            | Part::File { .. }
            | Part::Reply { .. } => {}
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
        private_dir(&config.state_dir).map_err(|source| OpenError::Io {
            path: config.state_dir.clone(),
            source,
        })?;
        let store = Store::open(&config.state_dir.join(DATABASE))?;
        let uploads = config.state_dir.join(UPLOADS);
        if let Err(error) = std::fs::remove_dir_all(&uploads)
            && error.kind() != io::ErrorKind::NotFound
        {
            eprintln!(
                "bots cannot clear abandoned uploads in {}: {error}",
                uploads.display()
            );
        }
        store.fail_unfinished_tasks()?;
        store.fail_unfinished_generations(now_ms())?;
        start_fresh_sessions(&store);
        let poll_interval = config.task_poll_interval.unwrap_or(DEFAULT_TASK_POLL);
        let shared = Arc::new(Shared {
            config,
            retry_delays,
            host,
            store,
            live: Mutex::new(Live::default()),
            probes: Mutex::new(HashMap::new()),
            choices: Mutex::new(HashMap::new()),
            task_poll: poll_interval,
            runners: Runners::default(),
            reports: broadcast::channel(REPORT_BROADCAST_CAPACITY).0,
            next_queued: AtomicU64::new(1),
            uploads: Mutex::new(HashMap::new()),
            next_upload: AtomicU64::new(1),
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
            BotsRequest::List => shared.store.bots().and_then(|bots| shared.listed(bots)),
            BotsRequest::Providers => Ok(BotsResponse::Providers(shared.providers().await)),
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
            BotsRequest::Send {
                bot,
                text,
                images,
                videos,
                files,
                reply_to,
            } => shared
                .clone()
                .send(bot, text, images, videos, files, reply_to, events),
            BotsRequest::Attachment { bot, id } => {
                let shared = shared.clone();
                tokio::task::spawn_blocking(move || shared.read_attachment(bot, &id))
                    .await
                    .unwrap_or_else(|error| Err(BotsError::Storage(error.to_string())))
            }
            BotsRequest::Settings => shared.store.settings().map(BotsResponse::Settings),
            BotsRequest::SessionOptions(bot) => shared.session_options(bot).await,
            BotsRequest::SetModel { bot, model } => {
                shared.set_choice(bot, Choice::Model(model)).await
            }
            BotsRequest::SetEffort { bot, effort } => {
                shared.set_choice(bot, Choice::Effort(effort)).await
            }
            BotsRequest::SetSettings(settings) => shared.set_settings(&settings),
            BotsRequest::ListCustomComponents => shared
                .store
                .custom_components()
                .map(BotsResponse::CustomComponents),
            BotsRequest::SaveCustomComponent {
                spec,
                base_updated_at_ms,
            } => shared.save_custom_component(spec, base_updated_at_ms),
            BotsRequest::DeleteCustomComponent(slug) => shared.delete_custom_component(&slug),
            BotsRequest::SetCustomComponentEnabled { slug, enabled } => shared
                .store
                .set_custom_component_enabled(&slug, enabled, now_ms())
                .map(|component| {
                    shared.publish(BotEvent::CustomComponentsChanged);
                    BotsResponse::CustomComponent(component)
                }),
            BotsRequest::Queue {
                bot,
                text,
                images,
                videos,
                files,
                reply_to,
            } => shared
                .clone()
                .enqueue(bot, text, images, videos, files, reply_to, false),
            BotsRequest::Steer {
                bot,
                text,
                images,
                videos,
                files,
                reply_to,
            } => shared
                .clone()
                .enqueue(bot, text, images, videos, files, reply_to, true),
            BotsRequest::Unqueue { bot, id } => shared.unqueue(bot, id).map(|queued| {
                queued.input.discard();
                BotsResponse::Accepted
            }),
            BotsRequest::SteerQueued { bot, id } => shared.clone().steer_queued(bot, id),
            BotsRequest::EditMessage {
                bot,
                message_id,
                text,
            } => shared.clone().edit(bot, message_id, text, events).await,
            BotsRequest::Subscribe(bot) => shared.subscribe(bot, events),
            BotsRequest::Stop(bot) => Ok(shared.stop(bot).await),
            BotsRequest::Refresh(bot) | BotsRequest::Clear(bot) => shared.clear(bot),
            BotsRequest::Gallery(bot) => shared
                .store
                .bot(bot)
                .and_then(|_| shared.store.generations(bot))
                .map(BotsResponse::Gallery),
            BotsRequest::RateGeneration { bot, id, feedback } => {
                shared.rate_generation(bot, id, feedback)
            }
            BotsRequest::BeginUpload { bot, kind, size } => shared.begin_upload(bot, kind, size),
            BotsRequest::DiscardUploads { bot, uploads } => shared.discard_uploads(bot, &uploads),
            BotsRequest::UploadChunk {
                bot,
                upload,
                offset,
                data,
            } => {
                let shared = shared.clone();
                tokio::task::spawn_blocking(move || {
                    shared.upload_chunk(bot, &upload, offset, &data)
                })
                .await
                .unwrap_or_else(|error| Err(BotsError::Storage(error.to_string())))
            }
            BotsRequest::AttachmentRange {
                bot,
                id,
                offset,
                length,
            } => {
                let shared = shared.clone();
                tokio::task::spawn_blocking(move || {
                    shared.read_attachment_range(bot, &id, offset, length)
                })
                .await
                .unwrap_or_else(|error| Err(BotsError::Storage(error.to_string())))
            }
            BotsRequest::DeleteGeneration { bot, id } => shared.delete_generation(bot, id),
            BotsRequest::Organization => shared.organization(),
            BotsRequest::CreateFolder { name } => shared.create_folder(&name),
            BotsRequest::RenameFolder { folder, name } => shared.rename_folder(folder, &name),
            BotsRequest::DeleteFolder(folder) => shared.delete_folder(folder),
            BotsRequest::MoveBot { bot, folder } => shared.move_bot(bot, folder),
            BotsRequest::CreateGroup(spec) => shared.create_group(spec),
            BotsRequest::UpdateGroup { group, spec } => shared.update_group(group, spec),
            BotsRequest::DeleteGroup(group) => shared.delete_group(group).await,
            BotsRequest::MoveGroup { group, folder } => shared.move_group(group, folder),
            BotsRequest::GroupHistory(group) => shared.group_history(group),
            BotsRequest::SendGroup {
                group,
                text,
                reply_to,
            } => shared.clone().send_group(group, text, reply_to).await,
            BotsRequest::SubscribeGroup { group, bot } => {
                shared.subscribe_group(group, bot, events)
            }
            BotsRequest::StopGroup(group) => {
                shared.stop_group(group).await;
                Ok(BotsResponse::Accepted)
            }
            BotsRequest::ClearGroup(group) => shared.clear_group(group).await,
            BotsRequest::Memory(bot) => shared.memory(bot),
            BotsRequest::Screen(bot) => shared.screen(bot).await,
            BotsRequest::Act { key, action } => shared.clone().act(&key, action).await,
            BotsRequest::SetProviderEnabled { provider, enabled } => {
                shared.set_provider_enabled(&provider, enabled).await
            }
            BotsRequest::CheckProviders => Ok(shared.check_providers().await),
            BotsRequest::ListTasks(bot) => shared.list_tasks(bot),
            BotsRequest::CreateTask { bot, spec } => {
                shared.create_task(bot, spec).map(BotsResponse::Task)
            }
            BotsRequest::UpdateTask { bot, task, spec } => {
                shared.update_task(bot, task, spec).map(BotsResponse::Task)
            }
            BotsRequest::DeleteTask { bot, task } => shared.delete_task(bot, task),
            BotsRequest::RunTask { bot, task } => {
                shared.clone().run_task(bot, task).map(BotsResponse::Task)
            }
            BotsRequest::Report {
                bot,
                session,
                message,
            } => shared.clone().report(bot, session, &message).await,
            BotsRequest::Watch => Ok(shared.watch(events)),
            BotsRequest::ListWorkTasks => {
                shared.store.work_tasks(None).map(BotsResponse::WorkTasks)
            }
            BotsRequest::CreateWorkTask(spec) => shared
                .create_work_task(spec)
                .await
                .map(BotsResponse::WorkTask),
            BotsRequest::UpdateWorkTask { task, patch } => shared
                .update_work_task(task, patch)
                .await
                .map(BotsResponse::WorkTask),
            BotsRequest::MoveWorkTask {
                task,
                status,
                index,
            } => shared
                .store
                .move_work_task(task, status, index, now_ms())
                .map(BotsResponse::WorkTask),
            BotsRequest::DeleteWorkTask(task) => shared
                .store
                .delete_work_task(task)
                .map(|()| BotsResponse::Accepted),
            BotsRequest::ListPeers => shared.list_peers().await,
            BotsRequest::ReceivePeerMessage {
                bot,
                from_place,
                from_bot,
                from_name,
                from_avatar,
                message,
            } => shared.clone().receive_peer_message(
                bot,
                PeerSender {
                    place: from_place,
                    bot: from_bot,
                    name: from_name,
                    avatar: from_avatar,
                },
                &message,
            ),
            BotsRequest::MessagePeerBot {
                target,
                from_place,
                from_bot,
                from_name,
                from_avatar,
                message,
            } => {
                shared
                    .clone()
                    .message_peer_bot(
                        &target,
                        from_place,
                        from_bot,
                        from_name,
                        from_avatar,
                        &message,
                    )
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
                let status = match self.status(&spec, &env).await {
                    ProviderStatus::Ready => match self.probe(&spec.id, None, "").await {
                        Ok(Probe {
                            signed_out: Some(logins),
                            ..
                        }) => ProviderStatus::NeedsLogin(logins),
                        Ok(_) => ProviderStatus::Ready,
                        Err(error) => ProviderStatus::CannotStart(error),
                    },
                    status => status,
                };
                Provider {
                    status,
                    id: spec.id,
                    label: spec.label,
                    image_generation: spec.image_generation,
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
        inherited(
            self.host.login_env().await,
            std::env::vars_os().filter_map(|(name, value)| {
                Some((name.into_string().ok()?, value.into_string().ok()?))
            }),
        )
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

    async fn probe(
        &self,
        provider: &str,
        model: Option<&str>,
        extra_args: &str,
    ) -> Result<Probe, String> {
        let key = (
            provider.to_owned(),
            model.map(str::to_owned),
            extra_args.to_owned(),
        );
        if let Some(probe) = lock(&self.probes).get(&key) {
            return probe.clone();
        }
        let probe =
            match tokio::time::timeout(PROBE_LIMIT, self.run_probe(provider, model, extra_args))
                .await
            {
                Ok(probe) => probe.map_err(|error| describe(&error)),
                Err(_) => Err(format!(
                    "it did not answer within {}s",
                    PROBE_LIMIT.as_secs()
                )),
            };
        lock(&self.probes).insert(key, probe.clone());
        probe
    }

    async fn run_probe(
        &self,
        provider: &str,
        model: Option<&str>,
        extra_args: &str,
    ) -> Result<Probe, BotsError> {
        let Usable { spec, program, env } = self.usable_provider(provider).await?;
        let extra = providers::split_args(extra_args).map_err(BotsError::Refused)?;
        let args = spec.launch_args(&extra);
        let probe = self.config.state_dir.join("probe");
        private_dir(&probe).map_err(storage)?;
        let (agent, _updates) = acp::spawn_driver(
            spec.transport,
            Launch {
                mango: &self.config.mango_program,
                program: &program,
                args: &args,
                env,
                cwd: &probe,
                runner: Runner::Probe,
                restricted: true,
                read_only: false,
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
                    session: Value::Null,
                });
            }
        }
        let mut params = json!({ "cwd": probe, "mcpServers": [] });
        if let Some(meta) = spec
            .session_meta(true, &extra)
            .map_err(BotsError::Refused)?
        {
            params["_meta"] = meta;
        }
        match agent.request("session/new", params).await {
            Ok(mut session) => {
                if let Some(model) = model
                    && context::session_options(&session)
                        .models
                        .iter()
                        .any(|offered| offered.id == model)
                    && let Some(session_id) = session["sessionId"].as_str().map(str::to_owned)
                    && let Some((method, params)) =
                        context::model_choice(&session, &session_id, model)
                {
                    let reply = agent
                        .request(method, params.clone())
                        .await
                        .map_err(agent_error)?;
                    context::record_choice(&mut session, method, &params, &reply);
                }
                Ok(Probe {
                    signed_out: None,
                    session,
                })
            }
            Err(AcpError::Refused {
                code: AUTH_REQUIRED,
                ..
            }) => Ok(Probe {
                signed_out: Some(logins(&spec, &initialized)),
                session: Value::Null,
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
            lock(&self.probes).retain(|(probed, _, _), _| probed != provider);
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

    fn check_extra_args(&self, spec: &BotSpec) -> Result<(), BotsError> {
        let extra = providers::split_args(&spec.extra_args).map_err(BotsError::Refused)?;
        if let Some(provider) = providers::load(&self.config.providers_file)
            .into_iter()
            .find(|provider| provider.id == spec.provider)
        {
            provider
                .session_meta(false, &extra)
                .map_err(BotsError::Refused)?;
        }
        Ok(())
    }

    fn create(&self, mut spec: BotSpec) -> Result<BotsResponse, BotsError> {
        prepare_spec(&mut spec)?;
        self.check_extra_args(&spec)?;
        Ok(BotsResponse::Bot(self.store.create(spec)?))
    }

    fn update(&self, bot: BotId, mut spec: BotSpec) -> Result<BotsResponse, BotsError> {
        prepare_spec(&mut spec)?;
        self.check_extra_args(&spec)?;
        let stored = self.store.bot(bot)?.spec;
        (spec.model, spec.effort) =
            if stored.provider == spec.provider && stored.extra_args == spec.extra_args {
                (stored.model, stored.effort)
            } else {
                (None, None)
            };
        let updated = self.store.update(bot, spec)?;
        self.discard_agent(bot);
        if let Some(state) = self.live().bots.get_mut(&bot) {
            state.options = None;
        }
        Ok(BotsResponse::Bot(updated))
    }

    async fn delete(&self, bot: BotId) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        self.close_workers(bot).await.map_err(BotsError::Agent)?;
        if let Some(state) = self.live().bots.get_mut(&bot) {
            self.end_side(bot, state, false);
        }
        self.store.delete(bot)?;
        self.forget_bot_in_groups(bot).await;
        let turn = self.discard_agent(bot);
        if let Some(turn) = turn {
            turn.ended.cancelled().await;
        }
        self.live().bots.remove(&bot);
        lock(&self.choices).remove(&bot);
        self.drop_uploads(|_, upload| upload.bot == bot);
        self.host.close_display(bot).await;
        for dir in [self.workspace(bot), self.side_dir(bot)] {
            match std::fs::remove_dir_all(&dir) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => eprintln!("bots cannot remove {}: {error}", dir.display()),
            }
        }
        Ok(BotsResponse::Accepted)
    }

    fn history(&self, bot: BotId) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        let messages = self.store.visible_history(bot, HISTORY)?;
        let live = self.live();
        let state = live.bots.get(&bot);
        let replying = state
            .and_then(|state| state.turn.as_ref())
            .and_then(|turn| turn.active_parts());
        let queue = state.map(BotState::queued).unwrap_or_default();
        let side = state.map(|state| state.side.queued()).unwrap_or_default();
        Ok(BotsResponse::History {
            messages,
            replying,
            queue,
            side,
        })
    }

    fn memory(&self, bot: BotId) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        Ok(BotsResponse::Memory(self.store.memory(bot)?))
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
        let turn = self.live().bots.get_mut(&bot).and_then(|state| {
            if let Some(steer) = state.steer.take() {
                self.requeue(bot, state, steer);
            }
            self.end_side(bot, state, true);
            state.turn.clone()
        });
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
        let entry = ChatMessage {
            id: 0,
            role: Role::Agent {
                session,
                name: caller.info.name.clone(),
                program: caller.info.program.clone(),
            },
            parts: vec![Part::Text(trimmed.to_owned())],
            sent_at_ms: now_ms(),
        };
        self.deliver_worker_entry(bot_record, session, entry)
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
             Read it with agent_prompt and answer it with send_keys if your settings allow that kind of prompt; otherwise ask the owner right away, before the CLI times out."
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
        let entry = ChatMessage {
            id: 0,
            role: Role::Agent {
                session,
                name: name.to_owned(),
                program,
            },
            parts: vec![Part::Text(alert_text)],
            sent_at_ms: now_ms(),
        };
        if let Err(error) = self
            .clone()
            .deliver_worker_entry(bot_record, session, entry)
        {
            eprintln!(
                "bots cannot deliver waiting alert for session {} to bot {}: {error:?}",
                session.0, bot.0
            );
        }
    }

    fn deliver_incoming(
        self: Arc<Self>,
        bot_record: Bot,
        entry: ChatMessage,
    ) -> Result<BotsResponse, BotsError> {
        let bot = bot_record.id;
        let wake_turn = {
            let mut live = self.live();
            if live
                .bots
                .get(&bot)
                .is_some_and(|state| state.turn.is_none())
            {
                self.apply_pending_boundary(&mut live, bot);
            }
            let entry = ChatMessage {
                id: self.store.add_message(bot, &entry)?,
                ..entry
            };
            let state = live.bots.entry(bot).or_default();
            state.unseen_reports.push(entry.clone());
            self.publish(BotEvent::Report {
                bot,
                message: entry,
            });
            if state.turn.is_none() {
                let turn = Arc::new(Turn::new());
                state.idle += 1;
                state.turn = Some(turn.clone());
                self.publish(BotEvent::Turn {
                    bot,
                    replying: true,
                });
                Some(turn)
            } else {
                None
            }
        };
        if let Some(turn) = wake_turn {
            tokio::spawn(self.run_turn(bot_record, TurnInput::Reports, turn));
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
                    avatar: Some(bot.spec.avatar),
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
        from: PeerSender,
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
        let sender_name = from.name.trim();
        let entry = ChatMessage {
            id: 0,
            role: Role::PeerBot {
                place: from.place.trim().to_owned(),
                bot: from.bot,
                name: if sender_name.is_empty() {
                    format!("Bot #{}", from.bot.0)
                } else {
                    sender_name.to_owned()
                },
                avatar: from.avatar.filter(|avatar| {
                    avatar.shape.len() <= MAX_AVATAR_FIELD_BYTES
                        && avatar.color.len() <= MAX_AVATAR_FIELD_BYTES
                }),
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
        from_avatar: Option<Avatar>,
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
        let origin = PeerSender {
            place: origin_place,
            bot: from_bot.unwrap_or(BotId(0)),
            name: if from_name.trim().is_empty() {
                "owner".to_owned()
            } else {
                from_name.trim().to_owned()
            },
            avatar: from_avatar,
        };
        if destination.local {
            self.receive_peer_message(destination.bot, origin, trimmed)?;
        } else {
            self.host
                .send_peer_bot_message(&destination.place, destination.bot, &origin, trimmed)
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
        let (mut receiver, snapshot) = {
            let live = self.live();
            let snapshot: Vec<BotEvent> = live
                .bots
                .iter()
                .flat_map(|(bot, state)| {
                    let turn = state.turn.is_some().then_some(BotEvent::Turn {
                        bot: *bot,
                        replying: true,
                    });
                    let queue = (!state.queue.is_empty()).then(|| BotEvent::Queue {
                        bot: *bot,
                        queue: state.queued(),
                    });
                    turn.into_iter().chain(queue)
                })
                .chain(turn_events(&live))
                .collect();
            (self.reports.subscribe(), snapshot)
        };
        tokio::spawn(async move {
            for event in snapshot {
                if events.send(event).await.is_err() {
                    return;
                }
            }
            loop {
                tokio::select! {
                    () = events.closed() => break,
                    received = receiver.recv() => match received {
                        Ok(event) => {
                            if events.send(event).await.is_err() {
                                break;
                            }
                        }
                        Err(broadcast::error::RecvError::Lagged(_) | broadcast::error::RecvError::Closed) => break,
                    },
                }
            }
        });
        BotsResponse::Accepted
    }

    fn set_settings(&self, settings: &BotSettings) -> Result<BotsResponse, BotsError> {
        self.store.set_settings(settings)?;
        for bot in self.store.bots()? {
            self.refresh_runtime(bot.id)?;
        }
        Ok(BotsResponse::Settings(settings.clone()))
    }

    fn save_custom_component(
        &self,
        spec: CustomComponentSpec,
        base_updated_at_ms: Option<u64>,
    ) -> Result<BotsResponse, BotsError> {
        let slug = spec.slug.clone();
        let saved =
            self.store
                .save_custom_component(&slug, None, base_updated_at_ms, now_ms(), |_| {
                    custom_ui::check_spec(spec).map_err(BotsError::Refused)
                })?;
        self.publish(BotEvent::CustomComponentsChanged);
        Ok(BotsResponse::CustomComponent(saved))
    }

    fn delete_custom_component(&self, slug: &str) -> Result<BotsResponse, BotsError> {
        self.store.delete_custom_component(slug, None)?;
        self.publish(BotEvent::CustomComponentsChanged);
        Ok(BotsResponse::Accepted)
    }

    fn custom_component_tool(&self, bot: BotId, name: &str, input: &str) -> Result<String, String> {
        let input = custom_ui::parse_input(name, input)?;
        let editable = |component: &CustomComponent| component.created_by_bot == Some(bot);
        match name {
            "ui_component_list" => {
                let components = self
                    .store
                    .custom_components()
                    .map_err(|error| describe(&error))?;
                Ok(Value::Array(
                    components
                        .iter()
                        .map(|component| custom_ui::summary_json(component, editable(component)))
                        .collect(),
                )
                .to_string())
            }
            "ui_component_get" => {
                let slug = input.slug()?;
                let component = self
                    .store
                    .custom_component(slug)
                    .map_err(|error| describe(&error))?
                    .ok_or_else(|| format!("there is no custom component {slug}"))?;
                Ok(custom_ui::detail_json(&component, editable(&component)).to_string())
            }
            "ui_component_save" => {
                let slug = input.slug()?.to_owned();
                let saved = self
                    .store
                    .save_custom_component(&slug, Some(bot), None, now_ms(), |current| {
                        input
                            .into_spec(current)
                            .and_then(custom_ui::check_spec)
                            .map_err(BotsError::Refused)
                    })
                    .map_err(|error| describe(&error))?;
                self.publish(BotEvent::CustomComponentsChanged);
                Ok(json!({
                    "saved": saved.spec.slug,
                    "enabled": saved.spec.enabled,
                    "render": format!("render_ui with kind custom, component {} and data", saved.spec.slug),
                })
                .to_string())
            }
            "ui_component_delete" => {
                let slug = input.slug()?;
                self.store
                    .delete_custom_component(slug, Some(bot))
                    .map_err(|error| describe(&error))?;
                self.publish(BotEvent::CustomComponentsChanged);
                Ok(format!("deleted custom component {slug}"))
            }
            _ => Err(format!("unknown custom component tool {name}")),
        }
    }

    fn clear(&self, bot: BotId) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        let mut live = self.live();
        let live = &mut *live;
        let state = live.bots.entry(bot).or_default();
        state.generation += 1;
        self.end_side(bot, state, true);
        if state.turn.is_some() {
            state.refresh = true;
            state.pending_boundary = Some(Boundary::Clear);
        } else {
            state.pending_boundary = None;
            if let Some(running) = state.agent.take() {
                live.keys.remove(&running.key);
            }
            self.begin_session(live, bot, Boundary::Clear);
        }
        Ok(BotsResponse::Accepted)
    }

    fn store_boundary(
        &self,
        bot: BotId,
        boundary: Boundary,
        min_messages: usize,
    ) -> Option<ChatMessage> {
        let (previous, uncompacted) = self.store.uncompacted(bot).ok()?;
        if uncompacted.len() < min_messages {
            return None;
        }
        let entry = ChatMessage {
            id: 0,
            role: boundary.role(),
            parts: vec![Part::Text(
                boundary.summary(previous.as_ref(), &uncompacted),
            )],
            sent_at_ms: now_ms(),
        };
        match self.store.add_message(bot, &entry) {
            Ok(id) => Some(ChatMessage { id, ..entry }),
            Err(error) => {
                eprintln!("bots cannot store compaction for bot {}: {error:?}", bot.0);
                None
            }
        }
    }

    fn begin_session(&self, live: &mut Live, bot: BotId, boundary: Boundary) -> bool {
        let Some(message) = self.store_boundary(bot, boundary, boundary.min_messages()) else {
            return false;
        };
        if let Some(state) = live.bots.get_mut(&bot) {
            state.wake_up = true;
        }
        self.publish(BotEvent::Report { bot, message });
        true
    }

    fn apply_pending_boundary(&self, live: &mut Live, bot: BotId) {
        if let Some(boundary) = live
            .bots
            .get_mut(&bot)
            .and_then(|state| state.pending_boundary.take())
        {
            if !self.begin_session(live, bot, boundary) || !matches!(boundary, Boundary::Clear) {
                return;
            }
            let unseen = live
                .bots
                .get(&bot)
                .map(|state| state.unseen_reports.clone())
                .unwrap_or_default();
            for message in unseen {
                match self.store.add_message(bot, &message) {
                    Ok(id) => self.publish(BotEvent::Report {
                        bot,
                        message: ChatMessage { id, ..message },
                    }),
                    Err(error) => {
                        eprintln!("bots cannot store a report of bot {}: {error:?}", bot.0);
                    }
                }
            }
        }
    }

    fn refresh_runtime(&self, bot: BotId) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        let mut live = self.live();
        let live = &mut *live;
        if let Some(state) = live.bots.get_mut(&bot) {
            state.generation += 1;
            if state.turn.is_some() {
                state.refresh = true;
            } else if let Some(running) = state.agent.take() {
                live.keys.remove(&running.key);
            }
        }
        refresh_group_sessions(live, bot);
        Ok(BotsResponse::Accepted)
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

    fn listed(&self, bots: Vec<Bot>) -> Result<BotsResponse, BotsError> {
        let folders = self.store.bot_folders()?;
        let live = self.live();
        Ok(BotsResponse::Bots(
            bots.into_iter()
                .map(|bot| ListedBot {
                    replying: live
                        .bots
                        .get(&bot.id)
                        .is_some_and(|state| state.turn.is_some()),
                    folder: folders.get(&bot.id).copied(),
                    bot,
                })
                .collect(),
        ))
    }

    fn discard_idle_agent(&self, bot: BotId) {
        let mut live = self.live();
        let running = live.bots.get_mut(&bot).and_then(|state| {
            state.generation += 1;
            state.agent.take()
        });
        if let Some(running) = running {
            live.keys.remove(&running.key);
        }
    }

    fn publish(&self, event: BotEvent) {
        let _ = self.reports.send(event);
    }

    fn owner_input(
        &self,
        bot: BotId,
        text: String,
        images: Vec<BotImage>,
        videos: Vec<BotVideo>,
        files: Vec<BotFile>,
        reply: Option<Box<Part>>,
    ) -> Result<MessageInput, BotsError> {
        let images = self.incoming(
            bot,
            AttachmentKind::Image,
            images
                .into_iter()
                .map(|image| (image.mime_type, image.name, image.data, image.upload)),
        )?;
        let videos = self.incoming(
            bot,
            AttachmentKind::Video,
            videos
                .into_iter()
                .map(|video| (video.mime_type, video.name, video.data, video.upload)),
        )?;
        let files = self.incoming(
            bot,
            AttachmentKind::File,
            files.into_iter().map(|file| {
                (
                    sanitize_mime_type(&file.mime_type),
                    file.name,
                    file.data,
                    file.upload,
                )
            }),
        )?;
        validate_message_input(
            &text,
            &images.iter().map(Incoming::measured).collect::<Vec<_>>(),
            &videos.iter().map(Incoming::measured).collect::<Vec<_>>(),
            &files.iter().map(Incoming::measured).collect::<Vec<_>>(),
        )?;
        let (mut inline, mut staged) = (Vec::new(), Vec::new());
        for image in images {
            match image.body {
                Body::Inline(data) => inline.push(BotImage {
                    mime_type: image.mime_type,
                    name: image.name,
                    data,
                    upload: None,
                }),
                body @ Body::Staged(_) => staged.push(Incoming {
                    mime_type: image.mime_type,
                    name: image.name,
                    body,
                }),
            }
        }
        let images = inline;
        let stored_images = self.persist_attachment_items(
            bot,
            staged,
            |mime, _| image_extension(mime).unwrap_or("bin").to_owned(),
            "image",
        )?;
        let videos = self.persist_attachment_items(
            bot,
            videos,
            |mime, _| video_extension(mime).unwrap_or("bin").to_owned(),
            "video",
        )?;
        let files = self.persist_attachment_items(bot, files, attachment_extension, "file")?;
        Ok(MessageInput {
            text,
            images,
            stored_images,
            videos,
            files,
            reply,
            steered: false,
            acked: None,
        })
    }

    fn reply_part(&self, bot: &Bot, reply_to: Option<u64>) -> Result<Option<Box<Part>>, BotsError> {
        let quoted = reply_to
            .map(|id| self.store.message(bot.id, id))
            .transpose()?
            .flatten();
        Ok(quoted
            .and_then(|message| context::quote(&message, Some((bot.id, &bot.spec.name))))
            .map(Box::new))
    }

    fn incoming(
        &self,
        bot: BotId,
        kind: AttachmentKind,
        items: impl Iterator<Item = (String, Option<String>, Vec<u8>, Option<String>)>,
    ) -> Result<Vec<Incoming>, BotsError> {
        items
            .map(|(mime_type, name, data, upload)| {
                let body = match upload {
                    None => Body::Inline(data),
                    Some(_) if !data.is_empty() => {
                        return Err(BotsError::Refused(
                            "a staged attachment cannot also carry inline data".to_owned(),
                        ));
                    }
                    Some(upload) => self.claim_upload(bot, kind, &upload)?,
                };
                Ok(Incoming {
                    mime_type,
                    name,
                    body,
                })
            })
            .collect()
    }

    fn uploads_dir(&self) -> PathBuf {
        self.config.state_dir.join(UPLOADS)
    }

    fn begin_upload(
        &self,
        bot: BotId,
        kind: AttachmentKind,
        size: u64,
    ) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        let (label, limit) = attachment_limit(kind);
        if size == 0 {
            return Err(BotsError::Refused(format!("the attached {label} is empty")));
        }
        if size > limit as u64 {
            return Err(BotsError::Refused(format!(
                "an attached {label} exceeds the {} MiB limit",
                limit / MIB
            )));
        }
        let dir = self.uploads_dir();
        let id = format!(
            "{}-{}",
            now_ms(),
            self.next_upload.fetch_add(1, Ordering::Relaxed)
        );
        let admitted = {
            let mut uploads = lock(&self.uploads);
            let expired = uploads
                .iter()
                .filter(|(_, upload)| upload.touched.elapsed() >= UPLOAD_TTL)
                .map(|(id, _)| id.clone())
                .collect::<Vec<_>>();
            for id in &expired {
                uploads.remove(id);
            }
            let pending = uploads.values().filter(|upload| upload.bot == bot).count();
            let admitted = pending < MAX_PENDING_UPLOADS_PER_BOT;
            if admitted {
                uploads.insert(
                    id.clone(),
                    Upload {
                        bot,
                        kind,
                        size,
                        written: 0,
                        writing: false,
                        touched: Instant::now(),
                    },
                );
            }
            remove_uploads(&dir, &expired);
            admitted
        };
        if !admitted {
            return Err(BotsError::Refused(
                "too many attachments are uploading; send or remove some first".to_owned(),
            ));
        }
        let created = private_dir(&dir).and_then(|()| {
            std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(dir.join(&id))
        });
        if let Err(error) = created {
            lock(&self.uploads).remove(&id);
            return Err(storage(error));
        }
        Ok(BotsResponse::Upload(id))
    }

    fn upload_chunk(
        &self,
        bot: BotId,
        id: &str,
        offset: u64,
        data: &[u8],
    ) -> Result<BotsResponse, BotsError> {
        if data.is_empty() || data.len() > MAX_TRANSFER_CHUNK_BYTES {
            return Err(BotsError::Refused(format!(
                "send between 1 byte and {} MiB per upload chunk",
                MAX_TRANSFER_CHUNK_BYTES / MIB
            )));
        }
        {
            let mut uploads = lock(&self.uploads);
            let upload = uploads
                .get_mut(id)
                .filter(|upload| upload.bot == bot)
                .ok_or_else(upload_gone)?;
            if upload.writing
                || offset != upload.written
                || offset.saturating_add(data.len() as u64) > upload.size
            {
                return Err(BotsError::Refused(
                    "the upload chunk does not continue the attachment".to_owned(),
                ));
            }
            upload.writing = true;
        }
        let path = self.uploads_dir().join(id);
        let written = std::fs::OpenOptions::new()
            .write(true)
            .custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32)
            .open(&path)
            .and_then(|file| file.write_all_at(data, offset));
        let mut uploads = lock(&self.uploads);
        if let Err(error) = written {
            uploads.remove(id);
            drop(uploads);
            remove_staged(&path);
            return Err(storage(error));
        }
        let Some(upload) = uploads.get_mut(id) else {
            drop(uploads);
            remove_staged(&path);
            return Err(upload_gone());
        };
        upload.written += data.len() as u64;
        upload.writing = false;
        upload.touched = Instant::now();
        Ok(BotsResponse::Accepted)
    }

    fn discard_uploads(&self, bot: BotId, ids: &[String]) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        self.drop_uploads(|id, upload| upload.bot == bot && ids.contains(id));
        Ok(BotsResponse::Accepted)
    }

    fn drop_uploads(&self, doomed: impl Fn(&String, &Upload) -> bool) {
        let dropped = {
            let mut uploads = lock(&self.uploads);
            let dropped = uploads
                .iter()
                .filter(|(id, upload)| doomed(id, upload))
                .map(|(id, _)| id.clone())
                .collect::<Vec<_>>();
            for id in &dropped {
                uploads.remove(id);
            }
            dropped
        };
        remove_uploads(&self.uploads_dir(), &dropped);
    }

    fn claim_upload(&self, bot: BotId, kind: AttachmentKind, id: &str) -> Result<Body, BotsError> {
        let upload = {
            let mut uploads = lock(&self.uploads);
            let pending = uploads
                .get(id)
                .filter(|upload| upload.bot == bot && upload.kind == kind)
                .ok_or_else(upload_gone)?;
            if pending.writing {
                return Err(BotsError::Refused(
                    "the attachment is still uploading".to_owned(),
                ));
            }
            uploads.remove(id).ok_or_else(upload_gone)?
        };
        let path = self.uploads_dir().join(id);
        if upload.written != upload.size {
            remove_staged(&path);
            return Err(BotsError::Refused(
                "the attachment did not finish uploading".to_owned(),
            ));
        }
        Ok(Body::Staged(Staged {
            path,
            size: upload.size,
        }))
    }

    #[allow(clippy::too_many_arguments)]
    fn send(
        self: Arc<Self>,
        bot: BotId,
        text: String,
        images: Vec<BotImage>,
        videos: Vec<BotVideo>,
        files: Vec<BotFile>,
        reply_to: Option<u64>,
        events: EventSink<Bots>,
    ) -> Result<BotsResponse, BotsError> {
        let bot = self.store.bot(bot)?;
        if self
            .live()
            .bots
            .get(&bot.id)
            .is_some_and(|state| state.turn.is_some())
        {
            return Err(BotsError::Busy(bot.id));
        }
        let reply = self.reply_part(&bot, reply_to)?;
        let input = self.owner_input(bot.id, text, images, videos, files, reply)?;
        let turn = Arc::new(Turn::new());
        {
            let mut live = self.live();
            let state = live.bots.entry(bot.id).or_default();
            if state.turn.is_some() {
                drop(live);
                input.discard();
                return Err(BotsError::Busy(bot.id));
            }
            state.idle += 1;
            state.turn = Some(turn.clone());
            state.paused = false;
            self.publish(BotEvent::Turn {
                bot: bot.id,
                replying: true,
            });
        }
        self.spawn_owner_turn(bot, input, turn, events);
        Ok(BotsResponse::Accepted)
    }

    async fn edit(
        self: Arc<Self>,
        bot: BotId,
        message_id: u64,
        text: String,
        events: EventSink<Bots>,
    ) -> Result<BotsResponse, BotsError> {
        let bot = self.store.bot(bot)?;
        let parts = self.store.editable_parts(bot.id, message_id)?;
        let input = self.preserved_input(bot.id, &parts, text)?;
        let (turn, orphaned) = self.rewind(bot.id, message_id).await?;
        self.remove_attachments(bot.id, &orphaned);
        self.spawn_owner_turn(bot, input, turn, events);
        Ok(BotsResponse::Accepted)
    }

    fn preserved_input(
        &self,
        bot: BotId,
        parts: &[Part],
        text: String,
    ) -> Result<MessageInput, BotsError> {
        let mut images = Vec::new();
        let (mut stored_images, mut videos, mut files) = (Vec::new(), Vec::new(), Vec::new());
        let mut reply = None;
        for part in parts {
            match part {
                Part::Reply { .. } => reply = Some(Box::new(part.clone())),
                Part::Image {
                    mime_type,
                    name,
                    data,
                } => images.push(BotImage {
                    mime_type: mime_type.clone(),
                    name: name.clone(),
                    data: data.clone(),
                    upload: None,
                }),
                Part::StoredImage {
                    mime_type,
                    name,
                    attachment_id,
                    ..
                } => stored_images.push(self.stored(bot, mime_type, name, attachment_id)?),
                Part::Video {
                    mime_type,
                    name,
                    attachment_id,
                    ..
                } => videos.push(self.stored(bot, mime_type, name, attachment_id)?),
                Part::File {
                    mime_type,
                    name,
                    attachment_id,
                    ..
                } => files.push(self.stored(bot, mime_type, name, attachment_id)?),
                Part::Text(_)
                | Part::Reasoning(_)
                | Part::Tool { .. }
                | Part::Ui(_)
                | Part::Generation(_) => {}
            }
        }
        let inline = images
            .iter()
            .map(|image| Measured {
                mime_type: &image.mime_type,
                size: image.data.len() as u64,
            })
            .chain(stored_images.iter().map(PersistedAttachment::measured))
            .collect::<Vec<_>>();
        validate_message_input(
            &text,
            &inline,
            &videos
                .iter()
                .map(PersistedAttachment::measured)
                .collect::<Vec<_>>(),
            &files
                .iter()
                .map(PersistedAttachment::measured)
                .collect::<Vec<_>>(),
        )?;
        Ok(MessageInput {
            text,
            images,
            stored_images,
            videos,
            files,
            reply,
            steered: false,
            acked: None,
        })
    }

    fn stored(
        &self,
        bot: BotId,
        mime_type: &str,
        name: &Option<String>,
        attachment_id: &str,
    ) -> Result<PersistedAttachment, BotsError> {
        let (_, size) = self.open_attachment(bot, attachment_id)?;
        Ok(PersistedAttachment {
            mime_type: mime_type.to_owned(),
            name: name.clone(),
            size,
            attachment_id: attachment_id.to_owned(),
            abs_path: self.workspace(bot).join("attachments").join(attachment_id),
        })
    }

    async fn rewind(
        &self,
        bot: BotId,
        message_id: u64,
    ) -> Result<(Arc<Turn>, Vec<String>), BotsError> {
        for _ in 0..REWIND_ATTEMPTS {
            self.store.editable_parts(bot, message_id)?;
            let running = self
                .live()
                .bots
                .get(&bot)
                .and_then(|state| state.turn.clone());
            if let Some(turn) = running {
                turn.discard.store(true, Ordering::Relaxed);
                turn.stop.cancel();
                tokio::time::timeout(STOP_GRACE + Duration::from_secs(2), turn.ended.cancelled())
                    .await
                    .map_err(|_| BotsError::Busy(bot))?;
                continue;
            }
            let mut guard = self.live();
            let live = &mut *guard;
            let state = live.bots.entry(bot).or_default();
            if state.turn.is_some() {
                continue;
            }
            let orphaned = self.store.rewind_user_message(bot, message_id)?;
            self.end_side(bot, state, false);
            let mut dropped = state
                .queue
                .drain(..)
                .map(|queued| queued.input)
                .collect::<Vec<_>>();
            dropped.extend(state.steer.take());
            if !dropped.is_empty() {
                for input in &dropped {
                    input.discard();
                }
                self.publish(BotEvent::Queue {
                    bot,
                    queue: Vec::new(),
                });
            }
            state.generation += 1;
            state.pending_boundary = state
                .pending_boundary
                .filter(|boundary| matches!(boundary, Boundary::Clear));
            state.unseen_reports.clear();
            if let Some(running) = state.agent.take() {
                live.keys.remove(&running.key);
            }
            let turn = Arc::new(Turn::new());
            state.idle += 1;
            state.turn = Some(turn.clone());
            state.paused = false;
            self.publish(BotEvent::Rewound {
                bot,
                from_id: message_id,
            });
            self.publish(BotEvent::Turn {
                bot,
                replying: true,
            });
            return Ok((turn, orphaned));
        }
        Err(BotsError::Busy(bot))
    }

    fn remove_attachments(&self, bot: BotId, ids: &[String]) {
        let dir = self.workspace(bot).join("attachments");
        for id in ids.iter().filter(|id| is_valid_attachment_id(id)) {
            if let Err(error) = std::fs::remove_file(dir.join(id)) {
                eprintln!("bots cannot remove attachment {id}: {error}");
            }
        }
    }

    fn spawn_owner_turn(
        self: Arc<Self>,
        bot: Bot,
        input: MessageInput,
        turn: Arc<Turn>,
        events: EventSink<Bots>,
    ) {
        let (replay, rx) = turn.subscribe();
        tokio::spawn(forward_events(events, replay, rx));
        tokio::spawn(self.run_turn(bot, TurnInput::Owner(input), turn));
    }

    #[allow(clippy::too_many_arguments)]
    fn enqueue(
        self: Arc<Self>,
        bot: BotId,
        text: String,
        images: Vec<BotImage>,
        videos: Vec<BotVideo>,
        files: Vec<BotFile>,
        reply_to: Option<u64>,
        steer: bool,
    ) -> Result<BotsResponse, BotsError> {
        let bot = self.store.bot(bot)?;
        let reply = self.reply_part(&bot, reply_to)?;
        let input = self.owner_input(bot.id, text, images, videos, files, reply)?;
        self.dispatch(bot, input, steer);
        Ok(BotsResponse::Accepted)
    }

    fn dispatch(self: Arc<Self>, bot: Bot, mut input: MessageInput, steer: bool) {
        let mut ask = false;
        let (started, interrupt) = {
            let mut live = self.live();
            let state = live.bots.entry(bot.id).or_default();
            state.paused = false;
            match state.turn.clone() {
                None => {
                    let turn = Arc::new(Turn::new());
                    state.idle += 1;
                    state.turn = Some(turn.clone());
                    let input = match state.queue.pop_front() {
                        Some(first) if !steer => {
                            state.queue.push_back(self.queued(input));
                            self.publish(BotEvent::Queue {
                                bot: bot.id,
                                queue: state.queued(),
                            });
                            first.input
                        }
                        first => {
                            if let Some(first) = first {
                                state.queue.push_front(first);
                            }
                            input
                        }
                    };
                    self.publish(BotEvent::Turn {
                        bot: bot.id,
                        replying: true,
                    });
                    (Some((turn, input)), None)
                }
                Some(turn) if steer => {
                    input.steered = true;
                    if let Some(previous) = state.steer.replace(input) {
                        self.requeue(bot.id, state, previous);
                    }
                    self.end_side(bot.id, state, true);
                    (None, Some(turn))
                }
                Some(_) if !self.config.side_reply_timeout.is_zero() => {
                    state.side.pending.push_back(self.queued(input));
                    self.publish(BotEvent::Side {
                        bot: bot.id,
                        pending: state.side.queued(),
                    });
                    ask = !std::mem::replace(&mut state.side.working, true);
                    (None, None)
                }
                Some(_) => {
                    state.queue.push_back(self.queued(input));
                    self.publish(BotEvent::Queue {
                        bot: bot.id,
                        queue: state.queued(),
                    });
                    (None, None)
                }
            }
        };
        if let Some(turn) = interrupt {
            turn.stop.cancel();
        }
        if ask {
            tokio::spawn(self.clone().side_worker(bot.id));
        }
        if let Some((turn, input)) = started {
            tokio::spawn(self.run_turn(bot, TurnInput::Owner(input), turn));
        }
    }

    async fn side_worker(self: Arc<Self>, bot: BotId) {
        loop {
            let (job, mut session) = {
                let mut live = self.live();
                let Some(state) = live.bots.get_mut(&bot) else {
                    return;
                };
                let (Some(turn), Some(front)) = (state.turn.clone(), state.side.pending.front())
                else {
                    state.side.working = false;
                    return;
                };
                let job = SideJob {
                    id: front.id,
                    text: front.input.text.clone(),
                    attachments: front.message().attachments,
                    cancel: state.side.cancel.clone(),
                    turn,
                    queued: state
                        .queue
                        .iter()
                        .map(|queued| queued.message().text)
                        .collect(),
                };
                (job, state.side.session.take())
            };
            let reply = tokio::select! {
                reply = tokio::time::timeout(
                    self.config.side_reply_timeout,
                    self.side_reply(bot, &mut session, &job),
                ) => reply.unwrap_or_else(|_| Err("it did not answer in time".to_owned())),
                () = job.cancel.cancelled() => Err("it was cancelled".to_owned()),
            };
            if let Err(error) = &reply {
                eprintln!(
                    "bots side reply of bot {} fell back to the queue: {error}",
                    bot.0
                );
                session = None;
            }
            self.commit_side(
                bot,
                &job,
                session,
                reply.ok().and_then(|reply| side_reply::parse(&reply)),
            );
        }
    }

    async fn side_reply(
        &self,
        bot: BotId,
        session: &mut Option<SideSession>,
        job: &SideJob,
    ) -> Result<String, String> {
        let record = self.store.bot(bot).map_err(|error| describe(&error))?;
        let workers = self.workers(bot).await.unwrap_or_default();
        if session
            .as_ref()
            .is_none_or(|running| running.agent.is_stopped())
        {
            *session = None;
            *session = Some(self.start_side(&record).await?);
        }
        let Some(running) = session.as_mut() else {
            return Err("the side session did not start".to_owned());
        };
        let recent = if running.primed {
            None
        } else {
            Some(
                self.store
                    .history(bot, context::RECENT_MESSAGES)
                    .map_err(|error| describe(&error))?,
            )
        };
        let parts = job.turn.snapshot_parts();
        let prompt = side_reply::prompt(&side_reply::Snapshot {
            bot: &record,
            recent: recent.as_deref(),
            request: job.turn.request.get().map(String::as_str),
            parts: &parts,
            workers: &workers,
            queued: &job.queued,
            text: &job.text,
            attachments: &job.attachments,
        });
        running.primed = true;
        let request = running.agent.request(
            "session/prompt",
            json!({
                "sessionId": running.session,
                "prompt": [{ "type": "text", "text": prompt }],
            }),
        );
        tokio::pin!(request);
        let mut said = String::new();
        let result = loop {
            tokio::select! {
                Some(update) = running.updates.recv() => side_text(&mut said, &update)?,
                result = &mut request => break result,
            }
        };
        result.map_err(|error| error.to_string())?;
        while let Ok(update) = running.updates.try_recv() {
            side_text(&mut said, &update)?;
        }
        Ok(said)
    }

    async fn start_side(&self, bot: &Bot) -> Result<SideSession, String> {
        let Usable { spec, program, env } = self
            .usable_provider(&bot.spec.provider)
            .await
            .map_err(|error| describe(&error))?;
        let extra = providers::split_args(&bot.spec.extra_args)?;
        let dir = self.side_dir(bot.id);
        private_dir(&dir).map_err(|error| describe(&storage(error)))?;
        let args = spec.launch_args(&[]);
        let (agent, updates) = acp::spawn_driver(
            spec.transport,
            Launch {
                mango: &self.config.mango_program,
                program: &program,
                args: &args,
                env,
                cwd: &dir,
                runner: Runner::Probe,
                restricted: true,
                read_only: true,
            },
            &self.runners,
        )
        .map_err(|error| error.to_string())?;
        agent
            .initialize()
            .await
            .map_err(|error| error.to_string())?;
        let mut params = json!({ "cwd": dir, "mcpServers": [] });
        if let Some(meta) = spec.session_meta(
            true,
            spec.extra_args_meta
                .as_ref()
                .map_or(&[], |_| extra.as_slice()),
        )? {
            params["_meta"] = meta;
        }
        let mut options = agent
            .request("session/new", params)
            .await
            .map_err(|error| error.to_string())?;
        let session = options
            .get("sessionId")
            .and_then(Value::as_str)
            .ok_or("the agent returned no session")?
            .to_owned();
        if spec.restricted_meta.is_none() && !context::offers_read_only_mode(&options) {
            return Err("the provider offers no read-only mode".to_owned());
        }
        let mode = context::read_only_mode_choice(&options, &session);
        let (fast, _) = side_reply::fast_choices(&context::session_options(&options));
        let model = fast.or_else(|| bot.spec.model.clone()).and_then(|model| {
            let offered = context::session_options(&options);
            (offered.model.as_ref() != Some(&model) && offered.models.iter().any(|m| m.id == model))
                .then(|| context::model_choice(&options, &session, &model))
                .flatten()
        });
        for (method, params) in mode.into_iter().chain(model) {
            let reply = agent
                .request(method, params.clone())
                .await
                .map_err(|error| error.to_string())?;
            context::record_choice(&mut options, method, &params, &reply);
        }
        if let (_, Some(effort)) = side_reply::fast_choices(&context::session_options(&options))
            && let Some((method, params)) = context::effort_choice(&options, &session, &effort)
        {
            agent
                .request(method, params)
                .await
                .map_err(|error| error.to_string())?;
        }
        Ok(SideSession {
            agent,
            updates,
            session,
            primed: false,
        })
    }

    fn commit_side(
        &self,
        bot: BotId,
        job: &SideJob,
        session: Option<SideSession>,
        classified: Option<Classified>,
    ) {
        let mut live = self.live();
        let Some(state) = live.bots.get_mut(&bot) else {
            return;
        };
        if state.side.pending.front().map(|queued| queued.id) != Some(job.id) {
            return;
        }
        state.side.session = session;
        let Some(mut queued) = state.side.pending.pop_front() else {
            return;
        };
        let stored = classified.and_then(|classified| {
            let (answer, reply) = match classified {
                Classified::Answer(reply) => (!queued.input.has_media(), reply),
                Classified::Queue(reply) => (false, reply),
            };
            let ask = ChatMessage {
                id: 0,
                role: Role::SideAsk,
                parts: queued.input.parts(),
                sent_at_ms: queued.queued_at_ms,
            };
            let said = ChatMessage {
                id: 0,
                role: Role::SideReply,
                parts: vec![Part::Text(reply.clone())],
                sent_at_ms: now_ms(),
            };
            let rows = self
                .store
                .add_messages(bot, &[&ask, &said])
                .inspect_err(|error| {
                    eprintln!("bots cannot store a side reply of bot {}: {error:?}", bot.0);
                })
                .ok()?;
            self.publish(BotEvent::Message {
                bot,
                message: ChatMessage { id: rows[0], ..ask },
            });
            self.publish(BotEvent::Message {
                bot,
                message: ChatMessage {
                    id: rows[1],
                    ..said
                },
            });
            Some((answer, reply, rows))
        });
        self.publish(BotEvent::Side {
            bot,
            pending: state.side.queued(),
        });
        match stored {
            Some((true, _, _)) => {}
            stored => {
                if let Some((_, reply, rows)) = stored {
                    queued.input.acked = Some(Acked { reply, rows });
                }
                state.queue.push_back(queued);
                self.publish(BotEvent::Queue {
                    bot,
                    queue: state.queued(),
                });
            }
        }
    }

    fn end_side(&self, bot: BotId, state: &mut BotState, requeue: bool) {
        let side = &mut state.side;
        side.cancel.cancel();
        side.cancel = CancellationToken::new();
        side.session = None;
        if side.pending.is_empty() {
            return;
        }
        let pending = std::mem::take(&mut side.pending);
        self.publish(BotEvent::Side {
            bot,
            pending: Vec::new(),
        });
        if requeue {
            state.queue.extend(pending);
            self.publish(BotEvent::Queue {
                bot,
                queue: state.queued(),
            });
        } else {
            for queued in pending {
                queued.input.discard();
            }
        }
    }

    fn side_dir(&self, bot: BotId) -> PathBuf {
        self.config.state_dir.join("side").join(bot.0.to_string())
    }

    fn requeue(&self, bot: BotId, state: &mut BotState, mut input: MessageInput) {
        input.steered = false;
        state.queue.push_front(self.queued(input));
        self.publish(BotEvent::Queue {
            bot,
            queue: state.queued(),
        });
    }

    fn queued(&self, input: MessageInput) -> Queued {
        Queued {
            id: self.next_queued.fetch_add(1, Ordering::Relaxed),
            input,
            queued_at_ms: now_ms(),
        }
    }

    fn unqueue(&self, bot: BotId, id: u64) -> Result<Queued, BotsError> {
        self.store.bot(bot)?;
        let mut live = self.live();
        let state = live.bots.get_mut(&bot);
        let queued = state.and_then(|state| {
            let position = state.queue.iter().position(|queued| queued.id == id)?;
            let queued = state.queue.remove(position)?;
            self.publish(BotEvent::Queue {
                bot,
                queue: state.queued(),
            });
            Some(queued)
        });
        queued.ok_or_else(|| {
            BotsError::Refused("that queued message was already sent or removed".to_owned())
        })
    }

    fn steer_queued(self: Arc<Self>, bot: BotId, id: u64) -> Result<BotsResponse, BotsError> {
        let record = self.store.bot(bot)?;
        let queued = self.unqueue(bot, id)?;
        self.dispatch(record, queued.input, true);
        Ok(BotsResponse::Accepted)
    }

    fn read_attachment(&self, bot: BotId, id: &str) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        let data = self.attachment_bytes(bot, id)?;
        Ok(BotsResponse::Attachment {
            mime_type: attachment_mime(id).to_owned(),
            name: Some(id.to_owned()),
            data,
        })
    }

    fn read_attachment_range(
        &self,
        bot: BotId,
        id: &str,
        offset: u64,
        length: u64,
    ) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        if length == 0 || length > MAX_TRANSFER_CHUNK_BYTES as u64 {
            return Err(BotsError::Refused(format!(
                "read between 1 byte and {} MiB per attachment range",
                MAX_TRANSFER_CHUNK_BYTES / MIB
            )));
        }
        let (file, size) = self.open_attachment(bot, id)?;
        if offset > size {
            return Err(BotsError::Refused(
                "the range starts past the end of the attachment".to_owned(),
            ));
        }
        let mut data = vec![0; length.min(size - offset) as usize];
        file.read_exact_at(&mut data, offset).map_err(storage)?;
        Ok(BotsResponse::AttachmentRange {
            mime_type: attachment_mime(id).to_owned(),
            size,
            data,
        })
    }

    fn attachment_bytes(&self, bot: BotId, id: &str) -> Result<Vec<u8>, BotsError> {
        let (file, size) = self.open_attachment(bot, id)?;
        if size > MAX_SERVED_ATTACHMENT_BYTES {
            return Err(BotsError::Refused(
                "attachment exceeds size limit; read it in ranges".to_owned(),
            ));
        }
        let mut data = Vec::new();
        io::Read::read_to_end(&mut { file }, &mut data).map_err(storage)?;
        Ok(data)
    }

    fn open_attachment(&self, bot: BotId, id: &str) -> Result<(std::fs::File, u64), BotsError> {
        if !is_valid_attachment_id(id) {
            return Err(BotsError::Refused("invalid attachment id".to_owned()));
        }
        let path = self.workspace(bot).join("attachments").join(id);
        let file = std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32)
            .open(&path)
            .map_err(|error| {
                if error.kind() == io::ErrorKind::NotFound
                    || error.raw_os_error() == Some(rustix::io::Errno::LOOP.raw_os_error())
                {
                    BotsError::Refused("attachment not found".to_owned())
                } else {
                    storage(error)
                }
            })?;
        let metadata = file.metadata().map_err(storage)?;
        if !metadata.is_file() {
            return Err(BotsError::Refused("attachment not found".to_owned()));
        }
        Ok((file, metadata.len()))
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

    async fn run_turn(self: Arc<Self>, mut bot: Bot, mut input: TurnInput, mut turn: Arc<Turn>) {
        loop {
            self.apply_pending_boundary(&mut self.live(), bot.id);
            if let TurnInput::Owner(MessageInput {
                acked: Some(acked), ..
            }) = &mut input
                && let Ok(cleared) = self.store.latest_clear(bot.id)
                && acked.rows.iter().any(|row| *row <= cleared)
            {
                acked.rows.clear();
            }
            let recent = self
                .store
                .history(bot.id, context::RECENT_MESSAGES)
                .map(|mut recent| {
                    if let TurnInput::Owner(MessageInput {
                        acked: Some(acked), ..
                    }) = &input
                    {
                        recent.retain(|message| !acked.rows.contains(&message.id));
                    }
                    recent
                });
            if let TurnInput::Task(task) = &input {
                self.begin_task(task);
            }
            if let TurnInput::Owner(message) = &input {
                let _ = turn.request.set(message.text.clone());
            }
            if let TurnInput::Owner(message) = &input
                && message
                    .acked
                    .as_ref()
                    .is_none_or(|acked| acked.rows.is_empty())
            {
                let user = ChatMessage {
                    id: 0,
                    role: Role::User,
                    parts: message.parts(),
                    sent_at_ms: now_ms(),
                };
                match self.store.add_message(bot.id, &user) {
                    Ok(id) => self.publish(BotEvent::Message {
                        bot: bot.id,
                        message: ChatMessage { id, ..user },
                    }),
                    Err(error) => {
                        eprintln!("bots cannot store a message of bot {}: {error:?}", bot.id.0);
                    }
                }
            }
            let timeout = self.config.turn_idle_timeout;
            let watchdog = (!timeout.is_zero()).then(|| {
                let turn = turn.clone();
                tokio::spawn(async move { turn.watch_inactivity(timeout).await })
            });
            let (unseen, mut outcome) = match recent {
                Ok(recent) => {
                    let unseen = self.take_unseen_reports(bot.id);
                    let outcome = self.reply(&bot, &input, &recent, &unseen, &turn).await;
                    (unseen, outcome)
                }
                Err(error) => (Vec::new(), Err(describe(&error))),
            };
            let audience = owner_audience(&input, &unseen);
            if let Some(watchdog) = watchdog {
                watchdog.abort();
            }
            if turn.timed_out.load(Ordering::Relaxed) {
                outcome = Err(format!(
                    "stopped after {} of inactivity",
                    describe_span(timeout)
                ));
            }
            self.finalize_generations(bot.id, &turn).await;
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
                    id: 0,
                    role: Role::Bot,
                    parts,
                    sent_at_ms: now_ms(),
                };
                match self.store.add_message(bot.id, &reply) {
                    Ok(id) => self.publish(BotEvent::Message {
                        bot: bot.id,
                        message: ChatMessage { id, ..reply },
                    }),
                    Err(error) => {
                        eprintln!("bots cannot store a reply of bot {}: {error:?}", bot.id.0);
                    }
                }
            }
            let discarded = turn.discard.load(Ordering::Relaxed);
            let timed_out = turn.timed_out.load(Ordering::Relaxed);
            let stopped_by_owner = turn.stop.is_cancelled() && !timed_out;
            let stopped_or_discarded = turn.stop.is_cancelled() || discarded || timed_out;
            if let TurnInput::Task(task) = &input {
                self.finish_task(
                    task,
                    &outcome,
                    stopped_or_discarded,
                    reply_snippet.as_deref(),
                );
            }
            if let Some(kind) = owner_notification(
                audience,
                &outcome,
                discarded,
                stopped_by_owner,
                reply_snippet,
            ) {
                self.publish(BotEvent::Notified {
                    bot: bot.id,
                    kind: kind.clone(),
                });
                self.host.notify_bot(BotNotification {
                    bot: bot.id,
                    bot_name: bot.spec.name.clone(),
                    avatar: bot.spec.avatar.clone(),
                    kind,
                });
            }
            let next = {
                let mut live = self.live();
                live.bots.get_mut(&bot.id).map(|state| {
                    state.idle += 1;
                    state.running_task = None;
                    if matches!(input, TurnInput::Reports) && outcome.is_err() {
                        state.unseen_reports.clear();
                    }
                    state.paused |= stopped_by_owner || discarded || outcome.is_err();
                    let warm = state.side.session.take();
                    self.end_side(bot.id, state, true);
                    let steer = match state.steer.take() {
                        Some(steer) if discarded => {
                            self.requeue(bot.id, state, steer);
                            None
                        }
                        steer => steer,
                    };
                    let owner = match steer {
                        Some(steer) => Some(steer),
                        None if state.paused => None,
                        None => state.queue.pop_front().map(|queued| {
                            self.publish(BotEvent::Queue {
                                bot: bot.id,
                                queue: state.queued(),
                            });
                            queued.input
                        }),
                    };
                    if owner.is_some() {
                        state.paused = false;
                    }
                    let chained = if let Some(owner) = owner {
                        Some((TurnInput::Owner(owner), bot.clone()))
                    } else if !stopped_or_discarded
                        && outcome.is_ok()
                        && !state.unseen_reports.is_empty()
                    {
                        Some((TurnInput::Reports, bot.clone()))
                    } else {
                        self.next_task(bot.id, state)
                    };
                    match chained {
                        Some((input, bot)) => {
                            let chained = Arc::new(Turn::new());
                            state.turn = Some(chained.clone());
                            state.side.session = warm;
                            if let TurnInput::Task(task) = &input {
                                state.running_task = Some(task.id);
                            }
                            Ok((chained, input, bot))
                        }
                        None => {
                            state.turn = None;
                            self.publish(BotEvent::Turn {
                                bot: bot.id,
                                replying: false,
                            });
                            Err((state.idle, state.unseen_reports.is_empty()))
                        }
                    }
                })
            };
            turn.finish(match outcome {
                Ok(()) => BotEvent::Finished,
                Err(error) => BotEvent::Failed(error),
            });
            turn.ended.cancel();
            match next {
                Some(Ok((chained, chained_input, chained_bot))) => {
                    input = chained_input;
                    bot = chained_bot;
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

    fn next_task(&self, bot: BotId, state: &mut BotState) -> Option<(TurnInput, Bot)> {
        let Ok(record) = self.store.bot(bot) else {
            state.pending_tasks.clear();
            return None;
        };
        while let Some(id) = state.pending_tasks.pop_front() {
            if let Ok(task) = self.store.task(bot, id) {
                return Some((TurnInput::Task(task), record));
            }
        }
        None
    }

    fn begin_task(&self, task: &ScheduledTask) {
        let entry = ChatMessage {
            id: 0,
            role: Role::Task {
                task: task.id,
                name: task.spec.name.clone(),
            },
            parts: vec![Part::Text(task.spec.prompt.clone())],
            sent_at_ms: now_ms(),
        };
        let id = self
            .store
            .add_message(task.bot, &entry)
            .inspect_err(|error| {
                eprintln!(
                    "bots cannot store scheduled task {} of bot {}: {error:?}",
                    task.id, task.bot.0
                );
            })
            .unwrap_or_default();
        self.publish(BotEvent::Report {
            bot: task.bot,
            message: ChatMessage { id, ..entry },
        });
        self.record_task(task, TaskRunStatus::Running, Some(now_ms()), None);
    }

    fn finish_task(
        &self,
        task: &ScheduledTask,
        outcome: &Result<(), String>,
        stopped_or_discarded: bool,
        snippet: Option<&str>,
    ) {
        let (status, output) = match outcome {
            Err(error) => (TaskRunStatus::Failed, error.as_str()),
            Ok(()) if stopped_or_discarded => (TaskRunStatus::Failed, "stopped before it finished"),
            Ok(()) => (TaskRunStatus::Succeeded, snippet.unwrap_or_default()),
        };
        let output = truncate_output(output, MAX_TASK_OUTPUT_BYTES);
        self.record_task(task, status, None, Some(&output));
    }

    fn record_task(
        &self,
        task: &ScheduledTask,
        status: TaskRunStatus,
        ran_at_ms: Option<u64>,
        output: Option<&str>,
    ) {
        if let Err(error) = self
            .store
            .record_task(task.bot, task.id, status, ran_at_ms, output)
        {
            eprintln!(
                "bots cannot record scheduled task {} of bot {}: {error:?}",
                task.id, task.bot.0
            );
        }
    }

    fn enqueue_task(self: Arc<Self>, task: &ScheduledTask) -> Result<Enqueued, BotsError> {
        let bot = self.store.bot(task.bot)?;
        let started = {
            let mut live = self.live();
            let state = live.bots.entry(bot.id).or_default();
            if state.running_task == Some(task.id) || state.pending_tasks.contains(&task.id) {
                return Ok(Enqueued::Already);
            }
            if state.turn.is_some() {
                state.pending_tasks.push_back(task.id);
                None
            } else {
                let turn = Arc::new(Turn::new());
                state.idle += 1;
                state.turn = Some(turn.clone());
                state.running_task = Some(task.id);
                self.publish(BotEvent::Turn {
                    bot: bot.id,
                    replying: true,
                });
                Some(turn)
            }
        };
        let Some(turn) = started else {
            self.record_task(task, TaskRunStatus::Queued, None, None);
            return Ok(Enqueued::Queued);
        };
        self.record_task(task, TaskRunStatus::Running, None, None);
        tokio::spawn(self.run_turn(bot, TurnInput::Task(task.clone()), turn));
        Ok(Enqueued::Started)
    }

    fn run_due_tasks(self: Arc<Self>) {
        let tasks = match self.store.scheduled_tasks() {
            Ok(tasks) => tasks,
            Err(error) => {
                eprintln!("bots cannot query scheduled tasks: {error:?}");
                return;
            }
        };
        let now = now_ms();
        let grace = u64::try_from((self.task_poll + TASK_GRACE).as_millis()).unwrap_or(u64::MAX);
        for (task, anchor) in tasks {
            let (slot, missed) =
                match schedule::due(&Local, &task.spec.schedule, anchor, now, grace) {
                    Due::Waiting => continue,
                    Due::Run(slot) => (slot, false),
                    Due::Missed(slot) => (slot, true),
                };
            if let Err(error) = self.store.advance_task(task.id, slot) {
                eprintln!("bots cannot advance scheduled task {}: {error:?}", task.id);
                continue;
            }
            if missed {
                self.record_task(
                    &task,
                    TaskRunStatus::Skipped,
                    None,
                    Some("skipped: missed while the daemon was not running"),
                );
                continue;
            }
            match self.clone().enqueue_task(&task) {
                Ok(_) => {}
                Err(error) => eprintln!("bots cannot start scheduled task {}: {error:?}", task.id),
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
        if self.config.compact_min_messages == 0 || self.config.compact_after.is_zero() {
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
            let Some(entry) =
                self.store_boundary(bot, Boundary::Idle, self.config.compact_min_messages)
            else {
                return;
            };
            let mut dropped_key = None;
            if let Some(state) = live.bots.get_mut(&bot) {
                state.idle += 1;
                state.unseen_reports.clear();
                state.wake_up = true;
                state.generation += 1;
                if let Some(running) = state.agent.take() {
                    dropped_key = Some(running.key);
                }
            }
            if let Some(key) = dropped_key {
                live.keys.remove(&key);
            }
            entry
        };
        self.publish(BotEvent::Report {
            bot,
            message: compacted,
        });
    }

    fn take_unseen_reports(&self, bot: BotId) -> Vec<ChatMessage> {
        self.live()
            .bots
            .get_mut(&bot)
            .map(|state| std::mem::take(&mut state.unseen_reports))
            .unwrap_or_default()
    }

    async fn reply(
        &self,
        bot: &Bot,
        input: &TurnInput,
        recent: &[ChatMessage],
        unseen: &[ChatMessage],
        turn: &Turn,
    ) -> Result<(), String> {
        self.retrying(turn, move || {
            self.reply_once(bot, input, recent, unseen, turn)
        })
        .await
    }

    async fn retrying<F, Fut>(&self, turn: &Turn, mut once: F) -> Result<(), String>
    where
        F: FnMut() -> Fut,
        Fut: Future<Output = Result<(), ReplyError>>,
    {
        let mut attempt = 0;
        loop {
            match once().await {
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
                    turn.touch_activity();
                    tokio::select! {
                        () = tokio::time::sleep(delay) => {}
                        () = turn.stop.cancelled() => return Ok(()),
                    }
                    if turn.discard.load(Ordering::Relaxed)
                        || turn.timed_out.load(Ordering::Relaxed)
                    {
                        return Ok(());
                    }
                    turn.touch_activity();
                }
                Err(error) => return Err(error.into_message()),
            }
        }
    }

    async fn reply_once(
        &self,
        bot: &Bot,
        input: &TurnInput,
        recent: &[ChatMessage],
        unseen: &[ChatMessage],
        turn: &Turn,
    ) -> Result<(), ReplyError> {
        let choosing = tokio::select! {
            guard = self.choice_lock(bot.id).lock_owned() => guard,
            () = turn.stop.cancelled() => return Ok(()),
        };
        let idle = {
            let mut live = self.live();
            let state = live.bots.get_mut(&bot.id);
            let stale = state.as_ref().is_some_and(|state| state.refresh);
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
            None => {
                if let Some(state) = self.live().bots.get_mut(&bot.id) {
                    state.refresh = false;
                    state.pending_boundary = None;
                }
                tokio::select! {
                    started = self.start(bot) => started?,
                    () = turn.stop.cancelled() => return Ok(()),
                }
            }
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
        let spec = match self.store.bot(bot.id) {
            Ok(stored) => stored.spec,
            Err(error) => {
                self.live().keys.remove(&running.key);
                return Err(ReplyError::Fatal(describe(&error)));
            }
        };
        tokio::select! {
            synced = self.sync_choices(&mut running, &spec) => {
                if let Err(error) = synced {
                    eprintln!("bots cannot apply the model or effort of bot {}: {error}", bot.id.0);
                }
            }
            () = turn.stop.cancelled() => {
                self.live().keys.remove(&running.key);
                return Ok(());
            }
        }
        drop(choosing);
        self.publish_options(&running);
        let (body, attached) = match input {
            TurnInput::Owner(message) => (
                context::with_reports(unseen, &message.prompt()),
                message.attached(),
            ),
            TurnInput::Reports => (context::report_prompt(unseen), Attached::default()),
            TurnInput::Task(task) => (
                context::task_prompt(unseen, &task.spec.name, &task.spec.prompt),
                Attached::default(),
            ),
        };
        let body = context::with_turn_reminder(&body);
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
            let settings = match self.store.settings() {
                Ok(settings) => settings,
                Err(error) => {
                    self.live().keys.remove(&running.key);
                    return Err(ReplyError::Fatal(describe(&error)));
                }
            };
            let mut system =
                context::system_prompt(bot, &self.workspace(bot.id), settings.generative_ui);
            if let Ok(workers) = self.workers(bot.id).await
                && !workers.is_empty()
            {
                system.push_str(&context::live_workers(&workers));
            }
            let prior_recent = context::without_unseen(recent, unseen);
            let wake_up = self
                .live()
                .bots
                .get(&bot.id)
                .is_some_and(|state| state.wake_up)
                || context::woke_from_compaction(&prior_recent);
            context::first_prompt(Some(&system), wake_up, &memory, &prior_recent, &body)
        };
        let blocks = match self.prompt_blocks(bot.id, running.caps, prompt_text, &attached) {
            Ok(blocks) => blocks,
            Err(error) => {
                self.live().keys.remove(&running.key);
                return Err(ReplyError::Fatal(error));
            }
        };
        let priming = !running.primed;
        running.primed = true;
        let result = self.prompt(&mut running, blocks, turn).await;
        match result {
            Ok(()) if !turn.discard.load(Ordering::Relaxed) && !running.agent.is_stopped() => {
                let mut live = self.live();
                let refresh = live.bots.get_mut(&bot.id).is_some_and(|state| {
                    state.wake_up &= !priming;
                    if turn.compacted.load(Ordering::Relaxed) {
                        state.refresh = true;
                        state.pending_boundary.get_or_insert(Boundary::Compacted);
                    }
                    state.refresh
                });
                if refresh {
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
        attached: &Attached<'_>,
    ) -> Result<Vec<Value>, String> {
        let mut notes = Vec::new();
        let mut media = Vec::new();
        let mut image_paths = Vec::new();
        let mut inline_budget = MAX_INLINE_MEDIA_BYTES;
        if caps.image {
            for image in attached.images {
                inline_budget = inline_budget.saturating_sub(image.data.len() as u64);
                media.push(json!({
                    "type": "image",
                    "data": STANDARD.encode(&image.data),
                    "mimeType": image.mime_type,
                }));
            }
        } else {
            image_paths.extend(self.write_workspace_attachments(bot, attached.images)?);
        }
        for image in attached.stored_images {
            let inline = if caps.image {
                image.read_inline(&mut inline_budget)?
            } else {
                None
            };
            match inline {
                Some(data) => media.push(json!({
                    "type": "image",
                    "data": STANDARD.encode(&data),
                    "mimeType": image.mime_type,
                })),
                None => image_paths.push(image.abs_path.display().to_string()),
            }
        }
        if !image_paths.is_empty() {
            notes.push(format!(
                "Attached image files in your workspace (read these files directly):\n{}",
                image_paths
                    .iter()
                    .map(|path| format!("- {path}"))
                    .collect::<Vec<_>>()
                    .join("\n")
            ));
        }
        if !attached.videos.is_empty() {
            let lines = attached
                .videos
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
        if caps.video {
            for video in attached.videos {
                if let Some(data) = video.read_inline(&mut inline_budget)? {
                    media.push(json!({
                        "type": "video",
                        "data": STANDARD.encode(&data),
                        "mimeType": video.mime_type,
                    }));
                }
            }
        }

        let (file_blocks, file_notes) =
            file_content_blocks(attached.files, caps.embedded, &mut inline_budget)?;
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
        if !combined_text.is_empty() || (media.is_empty() && file_blocks.is_empty()) {
            blocks.push(json!({ "type": "text", "text": combined_text }));
        }
        blocks.extend(media);
        blocks.extend(file_blocks);
        Ok(blocks)
    }

    fn persist_attachment_items(
        &self,
        bot: BotId,
        items: Vec<Incoming>,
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
        for item in items {
            let ext = ext_of(&item.mime_type, item.name.as_deref());
            let seq = ATTACHMENT_SEQ.fetch_add(1, Ordering::Relaxed);
            let filename =
                safe_attachment_filename(stamp, seq, item.name.as_deref(), &ext, default_stem);
            let abs_path = dir.join(&filename);
            let size = item.measured().size;
            match &item.body {
                Body::Inline(data) => std::fs::write(&abs_path, data),
                Body::Staged(staged) => std::fs::rename(&staged.path, &abs_path),
            }
            .map_err(storage)?;
            persisted.push(PersistedAttachment {
                mime_type: item.mime_type,
                name: item.name,
                size,
                attachment_id: filename,
                abs_path,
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
                Some(update) = running.updates.recv() => {
                    turn.touch_activity();
                    if context::absorb_update(&mut running.options, &update) {
                        self.publish_options(running);
                    }
                    if let Some(import) = self.apply(running.bot, turn, &update) {
                        self.import_tool_images(running.bot, turn, import).await;
                    }
                }
                result = &mut request => break result.map(|_| ()),
                () = turn.stop.cancelled(), if cancelled_at.is_none() => {
                    running.agent.notify("session/cancel", json!({ "sessionId": running.session }));
                    cancelled_at = Some(Instant::now());
                }
                () = grace => break Err(AcpError::Stopped(" after it did not answer the stop".to_owned())),
            }
        };
        while let Ok(update) = running.updates.try_recv() {
            if context::absorb_update(&mut running.options, &update) {
                self.publish_options(running);
            }
            if let Some(import) = self.apply(running.bot, turn, &update) {
                self.import_tool_images(running.bot, turn, import).await;
            }
        }
        result
    }

    fn choice_lock(&self, bot: BotId) -> Arc<tokio::sync::Mutex<()>> {
        lock(&self.choices).entry(bot).or_default().clone()
    }

    fn publish_options(&self, running: &Running) {
        let mut live = self.live();
        if live.group_keys.contains_key(&running.key) {
            return;
        }
        if let Some(state) = live.bots.get_mut(&running.bot) {
            state.options = Some(context::session_options(&running.options));
        }
    }

    async fn sync_choices(&self, running: &mut Running, spec: &BotSpec) -> Result<(), AcpError> {
        let offered = context::session_options(&running.options);
        if let Some(model) = &spec.model
            && offered.model.as_ref() != Some(model)
            && offered.models.iter().any(|offered| &offered.id == model)
            && let Some((method, params)) =
                context::model_choice(&running.options, &running.session, model)
        {
            self.choose(running, method, params).await?;
        }
        let offered = context::session_options(&running.options);
        if let Some(effort) = &spec.effort
            && offered.effort.as_ref() != Some(effort)
            && offered.efforts.iter().any(|offered| &offered.id == effort)
            && let Some((method, params)) =
                context::effort_choice(&running.options, &running.session, effort)
        {
            self.choose(running, method, params).await?;
        }
        Ok(())
    }

    async fn choose(
        &self,
        running: &mut Running,
        method: &'static str,
        params: Value,
    ) -> Result<(), AcpError> {
        absorb_pending(running);
        let reply = running.agent.request(method, params.clone()).await?;
        absorb_pending(running);
        context::record_choice(&mut running.options, method, &params, &reply);
        Ok(())
    }

    async fn session_options(&self, bot: BotId) -> Result<BotsResponse, BotsError> {
        let spec = self.store.bot(bot)?.spec;
        let cached = self
            .live()
            .bots
            .get(&bot)
            .and_then(|state| state.options.clone());
        let options = match cached {
            Some(options) => options,
            None => self.probed_options(&spec).await?,
        };
        Ok(BotsResponse::SessionOptions(context::chosen(
            options, &spec,
        )))
    }

    async fn probed_options(&self, spec: &BotSpec) -> Result<SessionOptions, BotsError> {
        let unusable = |reason: String| BotsError::Unusable {
            provider: spec.provider.clone(),
            reason,
        };
        match self
            .probe(&spec.provider, spec.model.as_deref(), &spec.extra_args)
            .await
        {
            Ok(Probe {
                signed_out: Some(_),
                ..
            }) => Err(unusable(NEEDS_LOGIN.to_owned())),
            Ok(probe) => Ok(context::session_options(&probe.session)),
            Err(reason) => Err(unusable(reason)),
        }
    }

    async fn set_choice(&self, bot: BotId, choice: Choice) -> Result<BotsResponse, BotsError> {
        let choosing = self.choice_lock(bot);
        let _choosing = choosing.lock().await;
        let mut spec = self.store.bot(bot)?.spec;
        let idle = {
            let mut live = self.live();
            live.bots
                .get_mut(&bot)
                .filter(|state| state.turn.is_none())
                .and_then(|state| Some((state.agent.take()?, state.generation)))
        };
        let options = match idle {
            Some((mut running, generation)) if !running.agent.is_stopped() => {
                let offered = choice.offered(&context::session_options(&running.options));
                choice.apply(&mut spec);
                let synced = if offered {
                    match tokio::time::timeout(PROBE_LIMIT, self.sync_choices(&mut running, &spec))
                        .await
                    {
                        Ok(synced) => {
                            synced.map_err(|error| self.agent_failure(&spec.provider, error))
                        }
                        Err(_) => Err(BotsError::Agent(format!(
                            "it did not answer within {}s",
                            PROBE_LIMIT.as_secs()
                        ))),
                    }
                } else {
                    Err(not_offered(&choice))
                };
                let options = context::session_options(&running.options);
                let healthy = !offered || synced.is_ok();
                {
                    let mut live = self.live();
                    let live = &mut *live;
                    match live.bots.get_mut(&bot) {
                        Some(state)
                            if healthy
                                && state.generation == generation
                                && state.agent.is_none()
                                && state.turn.is_none() =>
                        {
                            state.options = Some(options.clone());
                            state.agent = Some(running);
                        }
                        _ => {
                            live.keys.remove(&running.key);
                        }
                    }
                }
                synced?;
                options
            }
            stale => {
                let cached = {
                    let mut live = self.live();
                    let live = &mut *live;
                    if let Some((running, _)) = stale {
                        live.keys.remove(&running.key);
                    }
                    live.bots.get_mut(&bot).and_then(|state| {
                        if state.turn.is_none() {
                            state.options = None;
                        }
                        state.options.clone()
                    })
                };
                let current = match &cached {
                    Some(options) => options.clone(),
                    None => self.probed_options(&spec).await?,
                };
                if !choice.offered(&current) {
                    return Err(not_offered(&choice));
                }
                choice.apply(&mut spec);
                match cached {
                    Some(options) => options,
                    None => self.probed_options(&spec).await?,
                }
            }
        };
        match &choice {
            Choice::Model(model) => self.store.set_model(bot, model)?,
            Choice::Effort(effort) => self.store.set_effort(bot, effort)?,
        }
        Ok(BotsResponse::SessionOptions(context::chosen(
            options, &spec,
        )))
    }

    async fn start(&self, bot: &Bot) -> Result<Running, ReplyError> {
        let Usable { spec, program, env } = self
            .usable_provider(&bot.spec.provider)
            .await
            .map_err(|error| ReplyError::Fatal(describe(&error)))?;
        let settings = self
            .store
            .settings()
            .map_err(|error| ReplyError::Fatal(describe(&error)))?;
        let extra = providers::split_args(&bot.spec.extra_args).map_err(ReplyError::Fatal)?;
        let args = spec.launch_args(&extra);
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
                args: &args,
                env,
                cwd: &workspace,
                runner: Runner::Bot(bot.id),
                restricted: spec.restricted,
                read_only: false,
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
                    { "name": "MANGO_BOT_ID", "value": bot.id.0.to_string() },
                    { "name": "MANGO_SOCK", "value": self.config.daemon_socket },
                ],
            }],
        });
        if let Some(mode) = mode {
            params["systemPrompt"] = json!({
                "mode": mode,
                "content": [{ "type": "text", "text": context::system_prompt(bot, &self.workspace(bot.id), settings.generative_ui) }],
            });
        }
        if let Some(meta) = spec
            .session_meta(spec.restricted, &extra)
            .map_err(ReplyError::Fatal)?
        {
            params["_meta"] = meta;
        }
        let mut session = agent
            .request("session/new", params)
            .await
            .map_err(|error| self.classify_agent_failure(&spec.id, error))?;
        let session_id = session
            .get("sessionId")
            .and_then(Value::as_str)
            .ok_or_else(|| ReplyError::Fatal("the agent returned no session".to_owned()))?
            .to_owned();
        if let Some((method, params)) =
            context::permission_mode_choice(&session, &session_id, spec.restricted)
        {
            match agent.request(method, params.clone()).await {
                Ok(reply) => context::record_choice(&mut session, method, &params, &reply),
                Err(error) => eprintln!(
                    "bots cannot set the permission mode of bot {}: {error}",
                    bot.id.0
                ),
            }
        }
        {
            self.live().keys.insert(key.clone(), bot.id);
        }
        Ok(Running {
            bot: bot.id,
            options: session,
            agent,
            updates,
            session: session_id,
            key,
            primed: false,
            caps,
        })
    }

    fn apply(&self, bot: BotId, turn: &Turn, update: &Value) -> Option<ImageImport> {
        let update = &update["update"];
        match update["sessionUpdate"].as_str() {
            Some("agent_message_chunk") => {
                turn.push_text(false, update["content"]["text"].as_str()?);
            }
            Some("agent_thought_chunk") => {
                turn.push_text(true, update["content"]["text"].as_str()?);
            }
            Some("tool_call" | "tool_call_update") => {
                self.apply_tool_update(turn, update);
                return self.track_generation(bot, turn, update);
            }
            Some("compaction_update") if update["status"] == "completed" => {
                turn.compacted.store(true, Ordering::Relaxed);
            }
            _ => {}
        }
        None
    }

    fn track_generation(&self, bot: BotId, turn: &Turn, update: &Value) -> Option<ImageImport> {
        let call_id = update["toolCallId"].as_str()?;
        let known = lock(&turn.images).calls.get(call_id).copied();
        let id = match known {
            Some(id) => id,
            None if generation::is_generation_tool(update) => {
                let draft = ImageGeneration {
                    id: 0,
                    prompt: generation::tool_prompt(update)
                        .or_else(|| turn.request.get().cloned())
                        .unwrap_or_default(),
                    revised_prompt: None,
                    tool: generation::tool_label(update),
                    status: GenerationStatus::Generating,
                    image: None,
                    feedback: None,
                    started_at_ms: now_ms(),
                    finished_at_ms: None,
                };
                let generation = match self.store.add_generation(bot, &draft) {
                    Ok(generation) => generation,
                    Err(error) => {
                        eprintln!("bots cannot record an image of bot {}: {error:?}", bot.0);
                        return None;
                    }
                };
                lock(&turn.images)
                    .calls
                    .insert(call_id.to_owned(), generation.id);
                let id = generation.id;
                turn.push_generation(generation.clone());
                self.publish(BotEvent::Generated { bot, generation });
                id
            }
            None => return None,
        };
        let status = update["status"].as_str();
        if !matches!(status, Some("completed" | "failed")) {
            return None;
        }
        let mut generation = turn.generation(id)?;
        if let Some(revised) = generation::revised_prompt(update) {
            generation.revised_prompt = Some(revised);
            self.save_generation(bot, Some(turn), generation.clone());
        }
        if status == Some("failed") {
            if !lock(&turn.images).claimed.insert(id) {
                return None;
            }
            generation.status = GenerationStatus::Failed(
                extract_tool_output(update).unwrap_or_else(|| "image generation failed".to_owned()),
            );
            generation.finished_at_ms = Some(now_ms());
            self.save_generation(bot, Some(turn), generation);
            return None;
        }
        let payloads = generation::tool_payloads(update);
        let paths = generation::tool_image_paths(update);
        (!payloads.is_empty() || !paths.is_empty()).then_some(ImageImport {
            id,
            payloads,
            paths,
        })
    }

    fn save_generation(&self, bot: BotId, turn: Option<&Turn>, generation: ImageGeneration) {
        if let Some(turn) = turn {
            turn.replace_generation(&generation);
        }
        match self.store.save_generation(bot, &generation) {
            Ok(true) => self.publish(BotEvent::Generated { bot, generation }),
            Ok(false) => {}
            Err(error) => eprintln!(
                "bots cannot save image {} of bot {}: {error:?}",
                generation.id, bot.0
            ),
        }
    }

    async fn import_tool_images(&self, bot: BotId, turn: &Turn, import: ImageImport) {
        let dir = self.workspace(bot).join("attachments");
        let ImageImport {
            id,
            payloads,
            paths,
        } = import;
        let saved = tokio::task::spawn_blocking(move || {
            if payloads.is_empty() {
                paths
                    .iter()
                    .map(|path| store_image(&dir, generation::read_image(path, MAX_IMAGE_BYTES)))
                    .collect::<Vec<_>>()
            } else {
                payloads
                    .iter()
                    .map(|payload| {
                        store_image(&dir, generation::decode_image(payload, MAX_IMAGE_BYTES))
                    })
                    .collect()
            }
        })
        .await
        .unwrap_or_else(|error| vec![Err(error.to_string())]);
        let mut failure = None;
        for result in saved {
            match result {
                Ok(stored) => {
                    self.place_image(bot, turn, Some(id), None, stored);
                }
                Err(error) => failure = Some(error),
            }
        }
        let Some(error) = failure else {
            return;
        };
        if !lock(&turn.images).claimed.insert(id) {
            return;
        }
        if let Some(mut generation) = turn.generation(id) {
            generation.status = GenerationStatus::Failed(error);
            generation.finished_at_ms = Some(now_ms());
            self.save_generation(bot, Some(turn), generation);
        }
    }

    fn place_image(
        &self,
        bot: BotId,
        turn: &Turn,
        preferred: Option<u64>,
        prompt: Option<&str>,
        stored: StoredImage,
    ) -> Option<ImageGeneration> {
        let (target, closed) = {
            let mut images = lock(&turn.images);
            if let Some(existing) = images.digests.get(&stored.digest).copied() {
                drop(images);
                self.remove_attachments(bot, std::slice::from_ref(&stored.image.attachment_id));
                return turn.generation(existing);
            }
            let target = if images.closed {
                None
            } else {
                let mut open: Vec<u64> = images
                    .calls
                    .values()
                    .copied()
                    .filter(|id| !images.claimed.contains(id))
                    .collect();
                open.sort_unstable();
                match preferred {
                    Some(id) => open.contains(&id).then_some(id),
                    None => prompt
                        .and_then(|prompt| {
                            open.iter().copied().find(|id| {
                                turn.generation(*id)
                                    .is_some_and(|generation| generation.prompt == prompt)
                            })
                        })
                        .or_else(|| open.first().copied()),
                }
            };
            if let Some(id) = target {
                images.claimed.insert(id);
                images.digests.insert(stored.digest, id);
            }
            (target, images.closed)
        };
        let finished = now_ms();
        if let Some(mut generation) = target.and_then(|id| turn.generation(id)) {
            generation.status = GenerationStatus::Done;
            generation.image = Some(stored.image);
            generation.finished_at_ms = Some(finished);
            self.save_generation(bot, Some(turn), generation.clone());
            return Some(generation);
        }
        let sibling = preferred.and_then(|id| turn.generation(id));
        let draft = ImageGeneration {
            id: 0,
            prompt: prompt
                .map(str::to_owned)
                .or_else(|| sibling.as_ref().map(|generation| generation.prompt.clone()))
                .or_else(|| turn.request.get().cloned())
                .unwrap_or_default(),
            revised_prompt: sibling
                .as_ref()
                .and_then(|generation| generation.revised_prompt.clone()),
            tool: sibling.map_or_else(|| "publish_image".to_owned(), |generation| generation.tool),
            status: GenerationStatus::Done,
            image: Some(stored.image),
            feedback: None,
            started_at_ms: finished,
            finished_at_ms: Some(finished),
        };
        let generation = match self.store.add_generation(bot, &draft) {
            Ok(generation) => generation,
            Err(error) => {
                eprintln!("bots cannot record an image of bot {}: {error:?}", bot.0);
                if let Some(image) = draft.image {
                    self.remove_attachments(bot, &[image.attachment_id]);
                }
                return None;
            }
        };
        let mut images = lock(&turn.images);
        images.digests.insert(stored.digest, generation.id);
        if !closed && !images.closed {
            drop(images);
            turn.push_generation(generation.clone());
        }
        self.publish(BotEvent::Generated {
            bot,
            generation: generation.clone(),
        });
        Some(generation)
    }

    async fn finalize_generations(&self, bot: BotId, turn: &Turn) {
        let pending: Vec<u64> = {
            let mut images = lock(&turn.images);
            images.closed = true;
            let mut pending: Vec<u64> = images
                .calls
                .values()
                .copied()
                .filter(|id| !images.claimed.contains(id))
                .collect();
            pending.sort_unstable();
            images.claimed.extend(pending.iter().copied());
            pending
        };
        for id in pending {
            let Some(mut generation) = turn.generation(id) else {
                continue;
            };
            let mut candidates: Vec<PathBuf> = turn
                .texts_after_generation(id)
                .iter()
                .flat_map(|text| generation::image_paths(text))
                .collect();
            candidates.reverse();
            let used: HashSet<u64> = lock(&turn.images).digests.keys().copied().collect();
            let dir = self.workspace(bot).join("attachments");
            let since = generation
                .started_at_ms
                .saturating_sub(PATH_FALLBACK_SLACK_MS);
            let found = tokio::task::spawn_blocking(move || {
                candidates.iter().find_map(|path| {
                    let modified = std::fs::symlink_metadata(path)
                        .and_then(|metadata| metadata.modified())
                        .ok()?
                        .duration_since(UNIX_EPOCH)
                        .ok()?;
                    if u64::try_from(modified.as_millis()).unwrap_or(u64::MAX) < since {
                        return None;
                    }
                    let image = generation::read_image(path, MAX_IMAGE_BYTES).ok()?;
                    if used.contains(&image.digest()) {
                        return None;
                    }
                    store_image(&dir, Ok(image)).ok()
                })
            })
            .await
            .ok()
            .flatten();
            generation.finished_at_ms = Some(now_ms());
            match found {
                Some(stored) => {
                    lock(&turn.images).digests.insert(stored.digest, id);
                    generation.status = GenerationStatus::Done;
                    generation.image = Some(stored.image);
                }
                None => {
                    generation.status = GenerationStatus::Failed(IMAGE_NOT_RETURNED.to_owned());
                }
            }
            self.save_generation(bot, Some(turn), generation);
        }
    }

    fn rate_generation(
        &self,
        bot: BotId,
        id: u64,
        feedback: Option<Feedback>,
    ) -> Result<BotsResponse, BotsError> {
        let generation = self.store.rate_generation(bot, id, feedback)?;
        self.publish(BotEvent::Generated { bot, generation });
        Ok(BotsResponse::Accepted)
    }

    fn delete_generation(&self, bot: BotId, id: u64) -> Result<BotsResponse, BotsError> {
        if let Some(image) = self.store.delete_generation(bot, id)? {
            self.remove_attachments(bot, &[image.attachment_id]);
        }
        self.publish(BotEvent::GenerationRemoved { bot, id });
        Ok(BotsResponse::Accepted)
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
        let (bot, turn, group) = {
            let live = self.live();
            let bot = *live
                .keys
                .get(key)
                .ok_or_else(|| BotsError::Refused("unknown bot key".to_owned()))?;
            let turn = group_turn(&live, key)
                .unwrap_or_else(|| live.bots.get(&bot).and_then(|state| state.turn.clone()))
                .ok_or_else(|| BotsError::Refused("no reply is running".to_owned()))?;
            let group = live.group_keys.get(key).map(|(group, _)| *group);
            (bot, turn, group)
        };
        let call = (!matches!(action, Action::RenderUi(_) | Action::PublishImage { .. }))
            .then(|| turn.start_tool(action.clone()));
        turn.touch_activity();
        let outcome = tokio::select! {
            outcome = self.clone().perform(bot, action, &turn, group) => outcome.unwrap_or_else(Outcome::Failed),
            () = turn.stop.cancelled() => Outcome::Failed(if turn.timed_out.load(Ordering::Relaxed) {
                format!("stopped after {} of inactivity", describe_span(self.config.turn_idle_timeout))
            } else {
                "stopped by the owner".to_owned()
            }),
        };
        turn.touch_activity();
        if let Some(call) = call {
            turn.end_tool(call, &outcome);
        }
        Ok(BotsResponse::Acted(outcome))
    }

    fn show_ui(&self, bot: BotId, component: UiComponent) -> Result<UiComponent, String> {
        let size = serde_json::to_vec(&component)
            .map_err(|error| error.to_string())?
            .len();
        if size > MAX_UI_COMPONENT_BYTES {
            return Err(format!(
                "the component is larger than {} KiB",
                MAX_UI_COMPONENT_BYTES / 1024
            ));
        }
        let media = |media: UiMedia| -> Result<UiMedia, String> {
            Ok(UiMedia {
                source: self.ui_source(bot, media.kind, media.source)?,
                ..media
            })
        };
        Ok(match component {
            UiComponent::Image { media: item } => UiComponent::Image {
                media: media(item)?,
            },
            UiComponent::Carousel { title, items } => {
                if items.is_empty() || items.len() > MAX_UI_ITEMS {
                    return Err(format!("a carousel shows 1 to {MAX_UI_ITEMS} items"));
                }
                UiComponent::Carousel {
                    title,
                    items: items.into_iter().map(media).collect::<Result<_, _>>()?,
                }
            }
            UiComponent::Video {
                media: item,
                poster,
            } => UiComponent::Video {
                media: media(item)?,
                poster: poster
                    .map(|poster| self.ui_source(bot, MediaKind::Image, poster))
                    .transpose()?,
            },
            UiComponent::Metrics { title, items } => {
                if items.is_empty() || items.len() > MAX_UI_ITEMS {
                    return Err(format!("metrics show 1 to {MAX_UI_ITEMS} cards"));
                }
                UiComponent::Metrics { title, items }
            }
            UiComponent::Table {
                title,
                columns,
                rows,
            } => {
                if columns.is_empty() || rows.iter().any(|row| row.len() != columns.len()) {
                    return Err("every table row needs one cell per column".to_owned());
                }
                UiComponent::Table {
                    title,
                    columns,
                    rows,
                }
            }
            callout @ UiComponent::Callout { .. } => callout,
            UiComponent::Weather { forecast } => {
                let numbers = [
                    forecast.temperature,
                    forecast.high,
                    forecast.low,
                    forecast.wind,
                ]
                .into_iter()
                .chain(forecast.days.iter().flat_map(|day| [day.high, day.low]))
                .chain(
                    forecast
                        .hours
                        .iter()
                        .flat_map(|hour| [hour.temperature, hour.wind]),
                );
                if forecast.days.is_empty() || forecast.days.len() > MAX_FORECAST_DAYS {
                    return Err(format!("a forecast shows 1 to {MAX_FORECAST_DAYS} days"));
                }
                if forecast.hours.len() < 2 || forecast.hours.len() > MAX_UI_ITEMS {
                    return Err(format!("a forecast shows 2 to {MAX_UI_ITEMS} hours"));
                }
                if forecast
                    .hours
                    .windows(2)
                    .any(|pair| pair[0].hour >= pair[1].hour)
                {
                    return Err("forecast hours must be in ascending order".to_owned());
                }
                if forecast.precipitation > 100
                    || forecast.humidity > 100
                    || forecast
                        .hours
                        .iter()
                        .any(|hour| hour.hour > 24 || hour.precipitation > 100)
                {
                    return Err("hours run 0 to 24 and percentages 0 to 100".to_owned());
                }
                finite(numbers)?;
                UiComponent::Weather { forecast }
            }
            UiComponent::PlacesMap { title, places } => {
                if places.is_empty() || places.len() > MAX_UI_ITEMS {
                    return Err(format!("a map shows 1 to {MAX_UI_ITEMS} places"));
                }
                finite(
                    places
                        .iter()
                        .flat_map(|place| [place.lat, place.lng].into_iter().chain(place.rating)),
                )?;
                if places.iter().any(|place| {
                    place.lat.0.abs() > 90.0
                        || place.lng.0.abs() > 180.0
                        || place
                            .rating
                            .is_some_and(|rating| !(0.0..=5.0).contains(&rating.0))
                }) {
                    return Err("lat is -90 to 90, lng -180 to 180 and a rating 0 to 5".to_owned());
                }
                UiComponent::PlacesMap {
                    title,
                    places: places
                        .into_iter()
                        .map(|place| {
                            Ok(UiPlace {
                                photo: place
                                    .photo
                                    .map(|photo| self.ui_source(bot, MediaKind::Image, photo))
                                    .transpose()?,
                                ..place
                            })
                        })
                        .collect::<Result<_, String>>()?,
                }
            }
            UiComponent::Questionnaire { title, questions } => {
                if questions.is_empty() || questions.len() > MAX_QUESTIONS {
                    return Err(format!(
                        "a questionnaire asks 1 to {MAX_QUESTIONS} questions"
                    ));
                }
                let mut ids = HashSet::new();
                if questions.iter().any(|question| {
                    let mut values = HashSet::new();
                    question.id.trim().is_empty()
                        || question.question.trim().is_empty()
                        || !ids.insert(question.id.as_str())
                        || question.options.len() > MAX_UI_ITEMS
                        || (question.options.is_empty() && !question.other)
                        || question.options.iter().any(|option| {
                            option.label.trim().is_empty() || !values.insert(option.value.as_str())
                        })
                }) {
                    return Err(format!(
                        "every question needs a unique id, text and 1 to {MAX_UI_ITEMS} labelled options with unique values, or other"
                    ));
                }
                UiComponent::Questionnaire { title, questions }
            }
            UiComponent::Chart {
                chart,
                title,
                labels,
                series,
            } => {
                let most = match chart {
                    UiChartKind::Area => MAX_CHART_SERIES,
                    UiChartKind::Bar => 2,
                    UiChartKind::Ranked => 1,
                };
                if labels.is_empty() || labels.len() > MAX_CHART_POINTS {
                    return Err(format!("a chart has 1 to {MAX_CHART_POINTS} labels"));
                }
                if series.is_empty() || series.len() > most {
                    return Err(format!("this chart takes 1 to {most} series"));
                }
                if series.iter().any(|item| item.values.len() != labels.len()) {
                    return Err("every series needs one value per label".to_owned());
                }
                finite(series.iter().flat_map(|item| item.values.iter().copied()))?;
                UiComponent::Chart {
                    chart,
                    title,
                    labels,
                    series,
                }
            }
            UiComponent::Progress {
                title,
                steps,
                completed,
            } => {
                if steps.is_empty()
                    || steps.len() > MAX_UI_ITEMS
                    || steps.iter().any(|step| step.trim().is_empty())
                {
                    return Err(format!("progress shows 1 to {MAX_UI_ITEMS} named steps"));
                }
                if usize::try_from(completed).map_or(true, |done| done > steps.len()) {
                    return Err("completed cannot exceed the number of steps".to_owned());
                }
                UiComponent::Progress {
                    title,
                    steps,
                    completed,
                }
            }
            UiComponent::Custom { slug, data, .. } => {
                let component = self
                    .store
                    .custom_component(&slug)
                    .map_err(|error| describe(&error))?
                    .ok_or_else(|| {
                        format!("there is no custom component {slug}; ui_component_list shows the saved ones")
                    })?;
                if !component.spec.enabled {
                    return Err(format!("the owner turned off the custom component {slug}"));
                }
                let data = custom_ui::check_render_data(&data, &component.spec.props)
                    .map_err(|error| format!("{slug}: {error}"))?;
                UiComponent::Custom {
                    slug,
                    name: component.spec.name,
                    format: custom_ui::FORMAT,
                    template: component.spec.template,
                    data,
                }
            }
            UiComponent::Widget { slug, title, size } => {
                if !mango_protocol::widgets::is_slug(&slug) {
                    return Err(format!(
                        "{slug:?} is not a widget slug; widget_list shows them"
                    ));
                }
                let title = title.trim().to_owned();
                UiComponent::Widget {
                    title: if title.is_empty() {
                        slug.clone()
                    } else {
                        title
                    },
                    slug,
                    size,
                }
            }
            UiComponent::UiOptions {
                title,
                prompt,
                options,
            } => {
                if options.len() < 2 || options.len() > MAX_UI_OPTIONS {
                    return Err(format!(
                        "ui_options shows 2 to {MAX_UI_OPTIONS} design options"
                    ));
                }
                let mut ids = HashSet::new();
                if options.iter().any(|option| {
                    option.id.trim().is_empty()
                        || option.title.trim().is_empty()
                        || !ids.insert(option.id.trim())
                }) {
                    return Err("every design option needs a unique id and a title".to_owned());
                }
                UiComponent::UiOptions {
                    title,
                    prompt,
                    options: options
                        .into_iter()
                        .map(|option| {
                            Ok(UiDesignOption {
                                id: option.id.trim().to_owned(),
                                preview: match option.preview {
                                    UiOptionPreview::Html { html, height } => {
                                        check_option_html(&option.title, &html, height)?;
                                        UiOptionPreview::Html { html, height }
                                    }
                                    UiOptionPreview::Image { media: item } => {
                                        if item.kind != MediaKind::Image {
                                            return Err(format!(
                                                "design option {} shows an image, not a video",
                                                option.title
                                            ));
                                        }
                                        UiOptionPreview::Image {
                                            media: media(item)?,
                                        }
                                    }
                                },
                                ..option
                            })
                        })
                        .collect::<Result<_, String>>()?,
                }
            }
        })
    }

    fn ui_source(
        &self,
        bot: BotId,
        kind: MediaKind,
        source: MediaSource,
    ) -> Result<MediaSource, String> {
        let path = match source {
            MediaSource::Url(url) if url.starts_with("https://") || url.starts_with("http://") => {
                return Ok(MediaSource::Url(url));
            }
            MediaSource::Url(url) => return Err(format!("{url} is not an http(s) URL")),
            MediaSource::Attachment { .. } => {
                return Err("pass media as a local file path or an http(s) URL".to_owned());
            }
            MediaSource::Path(path) => PathBuf::from(path),
        };
        if !path.is_absolute() {
            return Err(format!("{} is not an absolute path", path.display()));
        }
        let extension = path
            .extension()
            .and_then(|ext| ext.to_str())
            .map(str::to_ascii_lowercase)
            .unwrap_or_default();
        let mime_type = attachment_mime_from_extension(&extension)
            .filter(|mime| {
                mime.starts_with(match kind {
                    MediaKind::Image => "image/",
                    MediaKind::Video => "video/",
                })
            })
            .ok_or_else(|| {
                format!(
                    "{} is not a supported {} file",
                    path.display(),
                    match kind {
                        MediaKind::Image => "image",
                        MediaKind::Video => "video",
                    }
                )
            })?;
        let metadata = std::fs::metadata(&path)
            .map_err(|error| format!("cannot read {}: {error}", path.display()))?;
        if !metadata.is_file() {
            return Err(format!("{} is not a file", path.display()));
        }
        if metadata.len() > MAX_DOCUMENT_BYTES as u64 {
            return Err(format!(
                "{} is larger than {} MiB; compress it or share a URL",
                path.display(),
                MAX_DOCUMENT_BYTES / (1024 * 1024)
            ));
        }
        let dir = self.workspace(bot).join("attachments");
        private_dir(&dir).map_err(|error| error.to_string())?;
        let id = safe_attachment_filename(
            now_ms(),
            ATTACHMENT_SEQ.fetch_add(1, Ordering::Relaxed),
            path.file_name().and_then(|name| name.to_str()),
            &extension,
            "media",
        );
        let size = std::fs::copy(&path, dir.join(&id))
            .map_err(|error| format!("cannot copy {}: {error}", path.display()))?;
        Ok(MediaSource::Attachment {
            id,
            mime_type: mime_type.to_owned(),
            size,
        })
    }

    async fn perform(
        self: Arc<Self>,
        bot: BotId,
        action: Action,
        turn: &Turn,
        group: Option<GroupId>,
    ) -> Result<Outcome, String> {
        let done = |text: &str| Ok(Outcome::Text(text.to_owned()));
        match action {
            Action::Agents => Ok(Outcome::Text(context::agents(&self.workers(bot).await?))),
            Action::Prompt { agent, text } => {
                self.worker(bot, agent).await?;
                let record = self.store.bot(bot).map_err(|error| describe(&error))?;
                let delivered = context::delegation_prompt(&record, &text);
                self.host.prompt(agent, &delivered).await?;
                done(&format!(
                    "delegated to worker {}; you are free now and it will report back via `mango report {} \"<message>\"` with findings, owner decisions, investigation results, deliverables, opened PRs, failures, blockers and questions, never progress updates",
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
                let page = self
                    .host
                    .browser_snapshot(bot, false)
                    .await
                    .unwrap_or_else(|error| format!("no page snapshot: {error}"));
                done(&format!("opened\n{page}"))
            }
            Action::Screenshot => Ok(Outcome::Image {
                png: self.host.screenshot(bot).await?,
            }),
            Action::Capture(format) => Ok(Outcome::Picture {
                format,
                data: self.host.capture(bot, format).await?,
            }),
            Action::BrowserSnapshot { diff } => self
                .host
                .browser_snapshot(bot, diff)
                .await
                .map(Outcome::Text),
            Action::BrowserAct(mut steps) => {
                public_steps(&mut steps).await?;
                self.host.browser_act(bot, steps).await.map(Outcome::Text)
            }
            Action::BrowserFlow(mut command) => {
                if let FlowCommand::Save { steps, .. } = &mut command {
                    public_steps(steps).await?;
                }
                self.host
                    .browser_flow(bot, command)
                    .await
                    .map(Outcome::Text)
            }
            Action::BrowserFetch(mut request) => {
                request.url = public_web_address(&request.url).await?.to_string();
                self.host
                    .browser_fetch(bot, request)
                    .await
                    .map(Outcome::Text)
            }
            Action::BrowserNetwork { filter, id } => self
                .host
                .browser_network(bot, filter, id)
                .await
                .map(Outcome::Text),
            Action::PageTools(call) => self.host.page_tools(bot, call).await.map(Outcome::Text),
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
                } else if schedule::SCHEDULE_TOOLS.contains(&name.as_str()) {
                    self.clone()
                        .schedule_tool(bot, &name, &input)
                        .await
                        .map(Outcome::Text)
                } else if WORK_TASK_TOOLS.contains(&name.as_str()) {
                    self.work_task_tool(bot, &name, &input)
                        .await
                        .map(Outcome::Text)
                } else if GROUP_TOOLS.contains(&name.as_str()) {
                    self.clone()
                        .group_tool(bot, &name, &input, group)
                        .await
                        .map(Outcome::Text)
                } else if custom_ui::TOOLS.contains(&name.as_str()) {
                    let shared = self.clone();
                    tokio::task::spawn_blocking(move || {
                        shared.custom_component_tool(bot, &name, &input)
                    })
                    .await
                    .map_err(|error| error.to_string())?
                    .map(Outcome::Text)
                } else {
                    Err("external tool calls cannot be invoked through mango".to_owned())
                }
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
                        group,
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
                        Some(sender.spec.avatar),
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
                for id in &closed {
                    self.store
                        .unlink_worker_group(*id)
                        .map_err(|error| describe(&error))?;
                }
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
                let sent = self.host.send_keys(agent, &keys, &PromptKind::ALL).await?;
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
            Action::RenderUi(component) => {
                let shared = self.clone();
                let shown = tokio::task::spawn_blocking(move || shared.show_ui(bot, component))
                    .await
                    .map_err(|error| error.to_string())??;
                turn.show_ui(shown);
                done("shown to the owner in the chat")
            }
            Action::PublishImage { path, prompt } => {
                let dir = self.workspace(bot).join("attachments");
                let path = PathBuf::from(path);
                let stored = tokio::task::spawn_blocking(move || {
                    store_image(&dir, generation::read_image(&path, MAX_IMAGE_BYTES))
                })
                .await
                .map_err(|error| error.to_string())??;
                let generation = self
                    .place_image(bot, turn, None, prompt.as_deref(), stored)
                    .ok_or_else(|| "the image could not be recorded".to_owned())?;
                done(&format!(
                    "image {} is shown in the owner's chat and gallery",
                    generation.id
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

    fn list_tasks(&self, bot: BotId) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        Ok(BotsResponse::Tasks(self.store.tasks(bot)?))
    }

    fn create_task(&self, bot: BotId, spec: ScheduledTaskSpec) -> Result<ScheduledTask, BotsError> {
        self.store.bot(bot)?;
        let spec = normalize_task_spec(spec)?;
        if self.store.task_count(bot)? >= MAX_TASKS_PER_BOT {
            return Err(BotsError::Refused(format!(
                "a bot can have at most {MAX_TASKS_PER_BOT} scheduled tasks"
            )));
        }
        self.store.create_task(bot, &spec, now_ms())
    }

    fn update_task(
        &self,
        bot: BotId,
        task_id: u64,
        spec: ScheduledTaskSpec,
    ) -> Result<ScheduledTask, BotsError> {
        self.store.bot(bot)?;
        let spec = normalize_task_spec(spec)?;
        self.store.update_task(bot, task_id, &spec, now_ms())
    }

    fn delete_task(&self, bot: BotId, task_id: u64) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        self.store.delete_task(bot, task_id)?;
        Ok(BotsResponse::Accepted)
    }

    fn run_task(self: Arc<Self>, bot: BotId, task_id: u64) -> Result<ScheduledTask, BotsError> {
        self.store.bot(bot)?;
        let task = self.store.task(bot, task_id)?;
        if let Enqueued::Already = self.clone().enqueue_task(&task)? {
            return Err(BotsError::Refused(format!(
                "scheduled task \"{}\" is already running or queued",
                task.spec.name
            )));
        }
        self.store.task(bot, task_id)
    }

    async fn schedule_tool(
        self: Arc<Self>,
        bot: BotId,
        name: &str,
        input: &str,
    ) -> Result<String, String> {
        let input: ScheduleInput =
            serde_json::from_str(if input.trim().is_empty() { "{}" } else { input })
                .map_err(|error| format!("invalid {name} input: {error}"))?;
        let task = match name {
            "schedule_list" => {
                let tasks = self.store.tasks(bot).map_err(|error| describe(&error))?;
                return Ok(Value::Array(tasks.iter().map(task_json).collect()).to_string());
            }
            "schedule_create" => {
                let spec = ScheduledTaskSpec {
                    name: input.name.clone().unwrap_or_default(),
                    prompt: input.prompt.clone().unwrap_or_default(),
                    schedule: input.schedule()?.unwrap_or(Schedule::Manual),
                    enabled: input.enabled.unwrap_or(true),
                };
                self.create_task(bot, spec)
            }
            "schedule_update" => {
                let id = input.id()?;
                let current = self.store.task(bot, id).map_err(|error| describe(&error))?;
                let spec = ScheduledTaskSpec {
                    name: input.name.clone().unwrap_or(current.spec.name),
                    prompt: input.prompt.clone().unwrap_or(current.spec.prompt),
                    schedule: input.schedule()?.unwrap_or(current.spec.schedule),
                    enabled: input.enabled.unwrap_or(current.spec.enabled),
                };
                self.update_task(bot, id, spec)
            }
            "schedule_delete" => {
                let id = input.id()?;
                self.store
                    .delete_task(bot, id)
                    .map_err(|error| describe(&error))?;
                return Ok(format!("deleted scheduled task {id}"));
            }
            "schedule_run"
                if self
                    .live()
                    .bots
                    .get(&bot)
                    .is_some_and(|state| state.running_task.is_some()) =>
            {
                return Err("a scheduled task cannot run another scheduled task".to_owned());
            }
            "schedule_run" => self.clone().run_task(bot, input.id()?),
            _ => return Err(format!("unknown scheduled task tool {name}")),
        };
        task.map(|task| task_json(&task).to_string())
            .map_err(|error| describe(&error))
    }

    async fn create_work_task(&self, mut spec: WorkTaskSpec) -> Result<WorkTask, BotsError> {
        spec.worker_name = self.worker_name(spec.worker, spec.worker_name).await?;
        let spec = self.normalize_work_task(spec)?;
        let limits = [(None, MAX_WORK_TASKS)]
            .into_iter()
            .chain(spec.bot.map(|bot| (Some(bot), MAX_WORK_TASKS_PER_BOT)));
        for (owner, limit) in limits {
            if self.store.work_task_count(owner)? >= limit
                && !self.store.prune_done_work_task(owner)?
            {
                return Err(BotsError::Refused(format!(
                    "{} at most {limit} open tasks; finish or delete some first",
                    if owner.is_some() {
                        "an agent can have"
                    } else {
                        "the board holds"
                    }
                )));
            }
        }
        self.store.create_work_task(&spec, now_ms())
    }

    async fn update_work_task(
        &self,
        task: u64,
        patch: WorkTaskPatch,
    ) -> Result<WorkTask, BotsError> {
        let mut spec = patch.apply(self.store.work_task(task)?.spec);
        spec.worker_name = self.worker_name(spec.worker, spec.worker_name).await?;
        let spec = self.normalize_work_task(spec)?;
        self.store.update_work_task(task, &spec, now_ms())
    }

    async fn worker_name(
        &self,
        worker: Option<SessionId>,
        name: Option<String>,
    ) -> Result<Option<String>, BotsError> {
        let (Some(worker), None) = (worker, &name) else {
            return Ok(name);
        };
        self.host
            .agents()
            .await
            .map_err(BotsError::Agent)?
            .into_iter()
            .find(|owned| owned.info.id == worker)
            .map(|owned| Some(owned.info.name))
            .ok_or_else(|| BotsError::Refused(format!("session {} is not running", worker.0)))
    }

    fn normalize_work_task(&self, mut spec: WorkTaskSpec) -> Result<WorkTaskSpec, BotsError> {
        spec.title = spec.title.trim().to_owned();
        spec.description = spec.description.trim().to_owned();
        spec.worker_name = spec
            .worker_name
            .map(|name| name.trim().to_owned())
            .filter(|name| !name.is_empty() && spec.worker.is_some());
        if spec.title.is_empty() {
            return Err(BotsError::Refused("a task needs a title".to_owned()));
        }
        if spec.title.len() > MAX_WORK_TASK_TITLE_BYTES
            || spec.description.len() > MAX_WORK_TASK_DESCRIPTION_BYTES
            || spec
                .worker_name
                .as_ref()
                .is_some_and(|name| name.len() > MAX_WORKER_NAME_BYTES)
        {
            return Err(BotsError::Refused("a task field is too long".to_owned()));
        }
        if let Some(bot) = spec.bot {
            self.store.bot(bot)?;
        }
        Ok(spec)
    }

    fn own_work_task(&self, bot: BotId, id: u64) -> Result<WorkTask, String> {
        let task = self.store.work_task(id).map_err(|error| describe(&error))?;
        if task.spec.bot != Some(bot) {
            return Err(format!(
                "task {id} is not yours; you change only tasks you created or the owner gave you"
            ));
        }
        Ok(task)
    }

    async fn own_worker_name(
        &self,
        bot: BotId,
        worker: Option<SessionId>,
        name: Option<String>,
    ) -> Result<Option<String>, String> {
        let Some(worker) = worker else {
            return Ok(None);
        };
        let live = self.worker(bot, worker).await?;
        Ok(Some(name.unwrap_or(live.name)))
    }

    async fn work_task_tool(&self, bot: BotId, name: &str, input: &str) -> Result<String, String> {
        let input: WorkTaskInput =
            serde_json::from_str(if input.trim().is_empty() { "{}" } else { input })
                .map_err(|error| format!("invalid {name} input: {error}"))?;
        let status = input.status()?;
        let priority = input.priority()?;
        let task = match name {
            "task_list" => {
                let tasks = self
                    .store
                    .work_tasks(Some(bot))
                    .map_err(|error| describe(&error))?;
                return Ok(Value::Array(
                    tasks
                        .iter()
                        .filter(|task| status.is_none_or(|status| task.spec.status == status))
                        .map(work_task_json)
                        .collect(),
                )
                .to_string());
            }
            "task_create" => {
                let worker = input.worker_session_id.flatten().map(SessionId);
                let spec = WorkTaskSpec {
                    title: input.title.unwrap_or_default(),
                    description: input.description.unwrap_or_default(),
                    status: status.unwrap_or(WorkTaskStatus::Backlog),
                    priority: priority.unwrap_or(WorkTaskPriority::Medium),
                    bot: Some(bot),
                    worker,
                    worker_name: self.own_worker_name(bot, worker, input.worker_name).await?,
                };
                let created = self.create_work_task(spec).await;
                match (created, input.position) {
                    (Ok(task), Some(index)) => {
                        self.store
                            .move_work_task(task.id, task.spec.status, index, now_ms())
                    }
                    (created, _) => created,
                }
            }
            "task_update" => {
                let id = input.id()?;
                let current = self.own_work_task(bot, id)?;
                let worker = input.worker_session_id.map(|worker| worker.map(SessionId));
                let worker_name = match worker {
                    Some(worker) => {
                        Some(self.own_worker_name(bot, worker, input.worker_name).await?)
                    }
                    None => input.worker_name.map(Some),
                };
                let patch = WorkTaskPatch {
                    title: input.title,
                    description: input.description,
                    status: status.filter(|_| input.position.is_none()),
                    priority,
                    bot: None,
                    worker,
                    worker_name,
                };
                let updated = self.update_work_task(id, patch).await;
                match (updated, input.position) {
                    (Ok(_), Some(index)) => self.store.move_work_task(
                        id,
                        status.unwrap_or(current.spec.status),
                        index,
                        now_ms(),
                    ),
                    (updated, _) => updated,
                }
            }
            "task_delete" => {
                let id = input.id()?;
                self.own_work_task(bot, id)?;
                self.store
                    .delete_work_task(id)
                    .map_err(|error| describe(&error))?;
                return Ok(format!("deleted task {id}"));
            }
            _ => return Err(format!("unknown task tool {name}")),
        };
        task.map(|task| work_task_json(&task).to_string())
            .map_err(|error| describe(&error))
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
        let env = self.inherited_env().await;
        let program = providers::resolve_program(
            &providers::load(&self.config.providers_file),
            program,
            path_of(&env),
        )?;
        let program = program.as_str();
        let default_cwd = match self.project(bot) {
            Some(dir) => Some(PathBuf::from(dir)),
            None => self.host.default_agent_cwd().await,
        };
        let home = self.owner_home().await;
        let cwd = resolve_agent_cwd(spec.cwd, default_cwd.as_deref(), home.as_deref())?;
        let args = match tui_model::find_model(program, &spec.args)? {
            Some(flag) => {
                self.ensure_worker_capacity(bot).await?;
                let binary = providers::find_program(program, path_of(&env))
                    .ok_or_else(|| format!("{program} is not on the login shell PATH"))?;
                let session =
                    tui_model::create_session(&binary, &spec.args, &flag, &cwd, &env).await?;
                tui_model::with_session(spec.args, &flag, &session)
            }
            None => spec.args,
        };
        let mut command = Vec::with_capacity(1 + args.len());
        command.push(program.to_owned());
        command.extend(args);
        let trust = spec.trust.unwrap_or(true);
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
        if let Some(group) = spec.group {
            self.store
                .link_worker_group(created.id, group, bot)
                .map_err(|error| describe(&error))?;
        }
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
                        "initial prompt delivered; it will report back via `mango report {} \"<message>\"` with findings, owner decisions, investigation results, deliverables, opened PRs, failures, blockers and questions, never progress updates",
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

    async fn ensure_worker_capacity(&self, bot: BotId) -> Result<(), String> {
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
        Ok(())
    }

    async fn spawn_worker(&self, bot: BotId, worker: NewWorker) -> Result<SessionInfo, String> {
        self.ensure_worker_capacity(bot).await?;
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

    async fn owner_home(&self) -> Option<PathBuf> {
        match std::env::var_os("HOME").filter(|value| !value.is_empty()) {
            Some(value) => Some(PathBuf::from(value)),
            None => self
                .host
                .login_env()
                .await
                .into_iter()
                .find(|(key, value)| key == "HOME" && !value.is_empty())
                .map(|(_, value)| PathBuf::from(value)),
        }
    }
}

fn start_fresh_sessions(store: &Store) {
    let version = env!("CARGO_PKG_VERSION");
    let started = store.begin_fresh_sessions(
        version,
        &context::instructions_digest(),
        |previous, messages| ChatMessage {
            id: 0,
            role: Role::Compaction,
            parts: vec![Part::Text(context::update_summary(
                version, previous, messages,
            ))],
            sent_at_ms: now_ms(),
        },
    );
    if let Err(error) = started {
        eprintln!(
            "bots cannot start fresh sessions after the Mango {version} update: {}",
            describe(&error)
        );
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
        service.run_due_tasks();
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
    group: Option<GroupId>,
}

async fn public_steps(steps: &mut [BrowserStep]) -> Result<(), String> {
    for (index, step) in steps.iter_mut().enumerate() {
        let label = step.label();
        if let BrowserStep::Navigate { url } | BrowserStep::TabNew { url: Some(url) } = step {
            *url = public_web_address(url)
                .await
                .map_err(|error| format!("step {} ({label}): {error}", index + 1))?
                .to_string();
        }
    }
    Ok(())
}

fn is_agent_not_ready(error: &str) -> bool {
    error.contains("not reading its input")
        || error.contains("has not reported a status")
        || error.contains("is blocked on an interactive")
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

fn normalize_task_spec(mut spec: ScheduledTaskSpec) -> Result<ScheduledTaskSpec, BotsError> {
    spec.name = spec.name.trim().to_owned();
    spec.prompt = spec.prompt.trim().to_owned();
    if spec.name.is_empty() {
        return Err(BotsError::Refused("a task needs a name".to_owned()));
    }
    if spec.prompt.is_empty() {
        return Err(BotsError::Refused("a task needs a prompt".to_owned()));
    }
    if spec.name.len() > 256 || spec.prompt.len() > MAX_TASK_PROMPT_BYTES {
        return Err(BotsError::Refused("a task field is too long".to_owned()));
    }
    spec.schedule = schedule::validate(spec.schedule).map_err(BotsError::Refused)?;
    Ok(spec)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ScheduleInput {
    id: Option<u64>,
    name: Option<String>,
    prompt: Option<String>,
    cron: Option<String>,
    every_seconds: Option<u64>,
    manual: Option<bool>,
    enabled: Option<bool>,
}

impl ScheduleInput {
    fn id(&self) -> Result<u64, String> {
        self.id.ok_or_else(|| "id is required".to_owned())
    }

    fn schedule(&self) -> Result<Option<Schedule>, String> {
        let manual = self.manual.unwrap_or(false).then_some(Schedule::Manual);
        let every = self.every_seconds.map(|secs| Schedule::Every { secs });
        let cron = self.cron.clone().map(Schedule::Cron);
        let mut given = [manual, every, cron].into_iter().flatten();
        let schedule = given.next();
        if given.next().is_some() {
            return Err("give only one of cron, every_seconds or manual".to_owned());
        }
        Ok(schedule)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WorkTaskInput {
    id: Option<u64>,
    title: Option<String>,
    description: Option<String>,
    status: Option<String>,
    priority: Option<String>,
    #[serde(default, deserialize_with = "present")]
    worker_session_id: Option<Option<u64>>,
    worker_name: Option<String>,
    position: Option<u32>,
}

impl WorkTaskInput {
    fn id(&self) -> Result<u64, String> {
        self.id.ok_or_else(|| "id is required".to_owned())
    }

    fn status(&self) -> Result<Option<WorkTaskStatus>, String> {
        self.status
            .as_deref()
            .map(|status| {
                WorkTaskStatus::parse(status).ok_or_else(|| {
                    format!(
                        "status must be one of backlog, in_progress, review or done, not {status}"
                    )
                })
            })
            .transpose()
    }

    fn priority(&self) -> Result<Option<WorkTaskPriority>, String> {
        self.priority
            .as_deref()
            .map(|priority| {
                WorkTaskPriority::parse(priority).ok_or_else(|| {
                    format!("priority must be one of low, medium or high, not {priority}")
                })
            })
            .transpose()
    }
}

fn work_task_json(task: &WorkTask) -> Value {
    json!({
        "id": task.id,
        "title": task.spec.title,
        "description": task.spec.description,
        "status": task.spec.status.as_str(),
        "priority": task.spec.priority.as_str(),
        "bot_id": task.spec.bot.map(|bot| bot.0),
        "worker_session_id": task.spec.worker.map(|worker| worker.0),
        "worker_name": task.spec.worker_name,
        "position": task.position,
        "created_at_ms": task.created_at_ms,
        "updated_at_ms": task.updated_at_ms,
    })
}

fn task_json(task: &ScheduledTask) -> Value {
    let schedule = match &task.spec.schedule {
        Schedule::Manual => json!({ "manual": true }),
        Schedule::Every { secs } => json!({ "every_seconds": secs }),
        Schedule::Cron(expression) => json!({ "cron": expression }),
    };
    json!({
        "id": task.id,
        "name": task.spec.name,
        "prompt": task.spec.prompt,
        "schedule": schedule,
        "enabled": task.spec.enabled,
        "last_run_ms": task.last_run_ms,
        "next_run_ms": task.next_run_ms,
        "last_status": format!("{:?}", task.last_status).to_lowercase(),
        "last_output": task.last_output,
    })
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
        "image/svg+xml" => Some("svg"),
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
    "image/svg+xml",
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
    inline_budget: &mut u64,
) -> Result<(Vec<Value>, Vec<String>), String> {
    let mut blocks = Vec::new();
    let mut notes = Vec::new();
    let mut text_budget = MAX_EMBEDDED_TEXT_TOTAL_BYTES as u64;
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
        let embedded = if !supports_embedded {
            None
        } else if text_kind {
            let mut limit = (MAX_EMBEDDED_TEXT_BYTES as u64).min(text_budget);
            file.read_inline(&mut limit)?
                .and_then(|data| String::from_utf8(data).ok())
                .map(|text| {
                    text_budget = text_budget.saturating_sub(text.len() as u64);
                    json!({ "uri": uri, "mimeType": file.mime_type, "text": text })
                })
        } else {
            file.read_inline(inline_budget)?.map(|data| {
                json!({ "uri": uri, "mimeType": file.mime_type, "blob": STANDARD.encode(&data) })
            })
        };
        blocks.push(match embedded {
            Some(resource) => json!({ "type": "resource", "resource": resource }),
            None => json!({
                "type": "resource_link",
                "uri": uri,
                "name": display_name,
                "mimeType": file.mime_type,
                "size": file.size,
            }),
        });
    }
    Ok((blocks, notes))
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
    images: &[Measured<'_>],
    videos: &[Measured<'_>],
    files: &[Measured<'_>],
) -> Result<(), BotsError> {
    if text.len() > MAX_TEXT_BYTES {
        return Err(BotsError::Refused("the message is too long".to_owned()));
    }
    if text.trim().is_empty() && images.is_empty() && videos.is_empty() && files.is_empty() {
        return Err(BotsError::Refused("the message is empty".to_owned()));
    }
    for (items, kind, most) in [
        (images, AttachmentKind::Image, MAX_IMAGES_PER_MESSAGE),
        (videos, AttachmentKind::Video, MAX_VIDEOS_PER_MESSAGE),
        (files, AttachmentKind::File, MAX_DOCUMENTS_PER_MESSAGE),
    ] {
        if items.len() > most {
            return Err(BotsError::Refused(format!(
                "attach at most {most} {}s per message",
                attachment_limit(kind).0
            )));
        }
    }
    let mut total = 0u64;
    for (items, kind) in [
        (images, AttachmentKind::Image),
        (videos, AttachmentKind::Video),
        (files, AttachmentKind::File),
    ] {
        let (label, limit) = attachment_limit(kind);
        for item in items {
            let supported = match kind {
                AttachmentKind::Image => image_extension(item.mime_type).is_some(),
                AttachmentKind::Video => video_extension(item.mime_type).is_some(),
                AttachmentKind::File => true,
            };
            if !supported {
                return Err(BotsError::Refused(format!(
                    "unsupported {label} type {}",
                    item.mime_type
                )));
            }
            if item.size == 0 {
                return Err(BotsError::Refused(format!("the attached {label} is empty")));
            }
            if item.size > limit as u64 {
                return Err(BotsError::Refused(format!(
                    "an attached {label} exceeds the {} MiB limit",
                    limit / MIB
                )));
            }
            total = total.saturating_add(item.size);
            if total > MAX_TOTAL_ATTACHMENT_BYTES as u64 {
                return Err(BotsError::Refused(format!(
                    "the attached files exceed the {} MiB message limit",
                    MAX_TOTAL_ATTACHMENT_BYTES / MIB
                )));
            }
        }
    }
    Ok(())
}

fn attachment_limit(kind: AttachmentKind) -> (&'static str, usize) {
    match kind {
        AttachmentKind::Image => ("image", MAX_IMAGE_BYTES),
        AttachmentKind::Video => ("video", MAX_VIDEO_BYTES),
        AttachmentKind::File => ("file", MAX_DOCUMENT_BYTES),
    }
}

fn attachment_mime(id: &str) -> &'static str {
    std::path::Path::new(id)
        .extension()
        .and_then(|ext| ext.to_str())
        .and_then(attachment_mime_from_extension)
        .unwrap_or("application/octet-stream")
}

fn upload_gone() -> BotsError {
    BotsError::Refused("that upload expired or was already sent; attach the file again".to_owned())
}

fn remove_staged(path: &Path) {
    if let Err(error) = std::fs::remove_file(path)
        && error.kind() != io::ErrorKind::NotFound
    {
        eprintln!(
            "bots cannot remove staged upload {}: {error}",
            path.display()
        );
    }
}

fn remove_uploads(dir: &Path, ids: &[String]) {
    for id in ids {
        remove_staged(&dir.join(id));
    }
}

fn not_offered(choice: &Choice) -> BotsError {
    BotsError::Refused(format!("the agent does not offer {}", choice.id()))
}

fn absorb_pending(running: &mut Running) {
    while let Ok(update) = running.updates.try_recv() {
        context::absorb_update(&mut running.options, &update);
    }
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
        return Err(BotsError::Refused("an agent needs a name".to_owned()));
    }
    let long = [&spec.name, &spec.soul, &spec.instructions, &spec.extra_args]
        .iter()
        .any(|text| text.len() > MAX_TEXT_BYTES);
    if long {
        return Err(BotsError::Refused("an agent field is too long".to_owned()));
    }
    if let Some(dir) = &spec.workspace {
        check_workspace(dir).map_err(BotsError::Refused)?;
    }
    providers::split_args(&spec.extra_args).map_err(BotsError::Refused)?;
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

fn check_option_html(title: &str, html: &str, height: Option<u32>) -> Result<(), String> {
    if html.trim().is_empty() || html.len() > MAX_UI_OPTION_HTML_BYTES {
        return Err(format!(
            "design option {title} needs html of 1 byte to {} KiB",
            MAX_UI_OPTION_HTML_BYTES / 1024
        ));
    }
    let lower = html.to_ascii_lowercase();
    if let Some(found) = UNSAFE_UI_OPTION_MARKUP
        .iter()
        .find(|unsafe_markup| lower.contains(*unsafe_markup))
    {
        return Err(format!(
            "design option {title} contains {found}; mockups are static HTML and Tailwind classes only, so HTML-escape it when it is visible text"
        ));
    }
    if height.is_some_and(|height| !UI_OPTION_HEIGHTS.contains(&height)) {
        return Err(format!(
            "a design option height is {} to {} px",
            UI_OPTION_HEIGHTS.start(),
            UI_OPTION_HEIGHTS.end()
        ));
    }
    Ok(())
}

fn finite(numbers: impl IntoIterator<Item = UiNumber>) -> Result<(), String> {
    if numbers.into_iter().all(|number| number.0.is_finite()) {
        Ok(())
    } else {
        Err("numbers must be finite".to_owned())
    }
}

fn store_image(dir: &Path, image: Result<Image, String>) -> Result<StoredImage, String> {
    let image = image?;
    private_dir(dir).map_err(|error| error.to_string())?;
    let id = safe_attachment_filename(
        now_ms(),
        ATTACHMENT_SEQ.fetch_add(1, Ordering::Relaxed),
        None,
        image.extension,
        "image",
    );
    std::fs::write(dir.join(&id), &image.data)
        .map_err(|error| format!("cannot keep the image: {error}"))?;
    Ok(StoredImage {
        digest: image.digest(),
        image: GeneratedImage {
            attachment_id: id,
            mime_type: image.mime_type.to_owned(),
            size: image.data.len() as u64,
            width: image.width,
            height: image.height,
        },
    })
}

fn side_text(said: &mut String, update: &Value) -> Result<(), String> {
    let update = &update["update"];
    match update["sessionUpdate"].as_str() {
        Some("agent_message_chunk") => {
            said.push_str(update["content"]["text"].as_str().unwrap_or_default());
            Ok(())
        }
        Some("tool_call" | "tool_call_update") => {
            Err("the side reply tried to use a tool".to_owned())
        }
        _ => Ok(()),
    }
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

fn truncate_output(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_owned();
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &text[..end])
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
        return Some(truncate_tool_output(&blocks.join("\n")));
    }
    let raw = update.get("rawOutput").filter(|value| !value.is_null())?;
    let formatted = match raw {
        Value::String(text) => text.trim().to_owned(),
        other => serde_json::to_string_pretty(other).unwrap_or_default(),
    };
    (!formatted.is_empty()).then(|| truncate_tool_output(&formatted))
}

fn truncate_tool_output(text: &str) -> String {
    if text.len() <= MAX_TOOL_OUTPUT_BYTES {
        return text.to_owned();
    }
    let mut end = MAX_TOOL_OUTPUT_BYTES;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_owned()
}

fn describe_span(span: Duration) -> String {
    let (count, unit) = match span.as_millis() {
        millis if millis % 60_000 == 0 => (millis / 60_000, "minute"),
        millis if millis % 1000 == 0 => (millis / 1000, "second"),
        millis => (millis, "millisecond"),
    };
    let plural = if count == 1 { "" } else { "s" };
    format!("{count} {unit}{plural}")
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
            extra_args_meta: None,
            restricted: false,
            enabled: true,
            compaction: false,
            image_generation: false,
            cli: None,
            aliases: Vec::new(),
        }
    }

    fn pairs(values: &[(&str, &str)]) -> Vec<(String, String)> {
        values
            .iter()
            .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
            .collect()
    }

    #[test]
    fn inherited_env_forwards_cloud_credentials_so_every_opencode_provider_loads() {
        let login = pairs(&[
            ("PATH", "/login/bin"),
            ("AWS_PROFILE", "work"),
            ("AWS_REGION", "us-east-1"),
            ("OPENCODE_CONFIG", "/etc/opencode.json"),
            ("EDITOR", "vim"),
            ("SSH_AUTH_SOCK", "/run/ssh"),
        ]);
        let process = pairs(&[
            ("PATH", "/daemon/bin"),
            ("HOME", "/home/me"),
            ("AWS_REGION", "eu-west-1"),
            ("AWS_ACCESS_KEY_ID", "daemon"),
            ("OPENCODE", "bare"),
            ("AWSX", "bare"),
        ]);
        let mut env = inherited(login, process.into_iter());
        env.sort();
        assert_eq!(
            env,
            pairs(&[
                ("AWS_ACCESS_KEY_ID", "daemon"),
                ("AWS_PROFILE", "work"),
                ("AWS_REGION", "us-east-1"),
                ("HOME", "/home/me"),
                ("OPENCODE_CONFIG", "/etc/opencode.json"),
                ("PATH", "/login/bin"),
            ])
        );
    }

    #[test]
    fn bots_limits_come_from_the_bots_section_and_old_refresh_keys_are_ignored() {
        let dir = std::env::temp_dir().join(format!("mango-refresh-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let config = dir.join("config.toml");
        assert_eq!(read_max_workers(&config), DEFAULT_MAX_WORKERS);
        std::fs::write(
            &config,
            "[bots]\nmax_workers = 3\nrefresh_after_turns = 0\nrefresh_after_minutes = 15\n",
        )
        .unwrap();
        let workers = read_max_workers(&config);
        assert_eq!(read_compact_after(&config), DEFAULT_COMPACT_AFTER);
        std::fs::write(
            &config,
            "[bots]\nidle_compact_minutes = 5\nrefresh_after_turns = 9\n",
        )
        .unwrap();
        let compact_after = read_compact_after(&config);
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(compact_after, Duration::from_secs(5 * 60));
        assert_eq!(workers, 3);
    }

    #[test]
    fn the_turn_idle_timeout_comes_from_the_bots_section_and_zero_disables_it() {
        let dir = std::env::temp_dir().join(format!("mango-idle-timeout-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let config = dir.join("config.toml");
        let missing = read_turn_idle_timeout(&config);
        std::fs::write(&config, "[bots]\nmax_workers = 3\n").unwrap();
        let unset = read_turn_idle_timeout(&config);
        std::fs::write(&config, "[bots]\nturn_idle_timeout_minutes = 15\n").unwrap();
        let fifteen = read_turn_idle_timeout(&config);
        std::fs::write(&config, "[bots]\nturn_idle_timeout_minutes = 0\n").unwrap();
        let disabled = read_turn_idle_timeout(&config);
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(missing, DEFAULT_TURN_IDLE_TIMEOUT);
        assert_eq!(unset, DEFAULT_TURN_IDLE_TIMEOUT);
        assert_eq!(fifteen, Duration::from_secs(15 * 60));
        assert_eq!(disabled, Duration::ZERO);
    }

    #[test]
    fn the_side_reply_timeout_comes_from_the_bots_section_and_zero_disables_it() {
        let dir = std::env::temp_dir().join(format!("mango-side-timeout-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let config = dir.join("config.toml");
        let missing = read_side_reply_timeout(&config);
        std::fs::write(&config, "[bots]\nside_reply_timeout_seconds = 8\n").unwrap();
        let eight = read_side_reply_timeout(&config);
        std::fs::write(&config, "[bots]\nside_reply_timeout_seconds = 0\n").unwrap();
        let disabled = read_side_reply_timeout(&config);
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(missing, DEFAULT_SIDE_REPLY_TIMEOUT);
        assert_eq!(eight, Duration::from_secs(8));
        assert_eq!(disabled, Duration::ZERO);
    }

    #[test]
    fn spans_read_in_the_largest_exact_unit() {
        assert_eq!(describe_span(Duration::from_secs(30 * 60)), "30 minutes");
        assert_eq!(describe_span(Duration::from_secs(60)), "1 minute");
        assert_eq!(describe_span(Duration::from_secs(90)), "90 seconds");
        assert_eq!(describe_span(Duration::from_secs(1)), "1 second");
        assert_eq!(
            describe_span(Duration::from_millis(300)),
            "300 milliseconds"
        );
    }

    fn incoming(role: Role) -> ChatMessage {
        ChatMessage {
            id: 0,
            role,
            parts: vec![Part::Text("hello".to_owned())],
            sent_at_ms: 0,
        }
    }

    fn peer() -> ChatMessage {
        incoming(Role::PeerBot {
            place: "mac".to_owned(),
            bot: BotId(2),
            name: "Alpha".to_owned(),
            avatar: None,
        })
    }

    fn worker() -> ChatMessage {
        incoming(Role::Agent {
            session: SessionId(7),
            name: "builder".to_owned(),
            program: None,
        })
    }

    #[test]
    fn report_turns_notify_only_when_a_worker_reported() {
        assert_eq!(owner_audience(&TurnInput::Reports, &[peer()]), None);
        assert_eq!(owner_audience(&TurnInput::Reports, &[]), None);
        assert_eq!(
            owner_audience(&TurnInput::Reports, &[worker()]),
            Some(OwnerAudience::Unprompted)
        );
        assert_eq!(
            owner_audience(&TurnInput::Reports, &[peer(), worker()]),
            Some(OwnerAudience::Unprompted)
        );
    }

    #[test]
    fn owner_turns_notify_with_or_without_a_reply() {
        let snippet = Some("PR #120 opened".to_owned());
        let failed = Err("provider timeout".to_owned());
        let asked = Some(OwnerAudience::Asked);
        assert_eq!(
            owner_notification(asked, &Ok(()), false, false, snippet.clone()),
            Some(BotNotificationKind::Finished {
                snippet: snippet.clone()
            })
        );
        assert_eq!(
            owner_notification(asked, &Ok(()), false, false, None),
            Some(BotNotificationKind::Finished { snippet: None })
        );
        assert_eq!(
            owner_notification(asked, &failed, false, false, None),
            Some(BotNotificationKind::Failed {
                error: "provider timeout".to_owned()
            })
        );
    }

    #[test]
    fn unprompted_turns_notify_only_with_a_reply() {
        let snippet = Some("Deploy finished".to_owned());
        let failed = Err("provider timeout".to_owned());
        let unprompted = Some(OwnerAudience::Unprompted);
        assert_eq!(
            owner_notification(unprompted, &Ok(()), false, false, snippet.clone()),
            Some(BotNotificationKind::Finished { snippet })
        );
        assert_eq!(
            owner_notification(unprompted, &Ok(()), false, false, None),
            None
        );
        assert_eq!(
            owner_notification(unprompted, &failed, false, false, None),
            None
        );
    }

    #[test]
    fn turns_without_an_owner_audience_never_notify() {
        let snippet = Some("hello".to_owned());
        assert_eq!(
            owner_notification(None, &Ok(()), false, false, snippet),
            None
        );
        assert_eq!(
            owner_notification(None, &Err("boom".to_owned()), false, false, None),
            None
        );
    }

    #[test]
    fn stopped_or_discarded_turns_do_not_notify() {
        let stopped = Err("stopped".to_owned());
        let snippet = Some("partial".to_owned());
        for audience in [OwnerAudience::Asked, OwnerAudience::Unprompted] {
            let audience = Some(audience);
            assert_eq!(
                owner_notification(audience, &Ok(()), true, false, snippet.clone()),
                None
            );
            assert_eq!(
                owner_notification(audience, &Ok(()), false, true, snippet.clone()),
                None
            );
            assert_eq!(
                owner_notification(audience, &stopped, true, false, None),
                None
            );
            assert_eq!(
                owner_notification(audience, &stopped, false, true, None),
                None
            );
        }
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

    fn sized(mime_type: &str, size: usize) -> Measured<'_> {
        Measured {
            mime_type,
            size: size as u64,
        }
    }

    #[test]
    fn validate_message_input_enforces_mime_count_and_size_limits() {
        let ok = sized("image/png", 3);
        assert!(validate_message_input("", &[sized("image/png", 3)], &[], &[]).is_ok());
        assert!(validate_message_input("   ", &[], &[], &[]).is_err());
        assert!(validate_message_input("hi", &[sized("image/svg+xml", 3)], &[], &[]).is_err());
        assert!(validate_message_input("hi", &[sized("image/png", 0)], &[], &[]).is_err());
        let too_many = (0..=MAX_IMAGES_PER_MESSAGE)
            .map(|_| sized(ok.mime_type, 3))
            .collect::<Vec<_>>();
        assert!(validate_message_input("hi", &too_many, &[], &[]).is_err());
        assert!(
            validate_message_input("hi", &[sized("image/jpeg", MAX_IMAGE_BYTES)], &[], &[]).is_ok()
        );
        assert!(
            validate_message_input("hi", &[sized("image/jpeg", MAX_IMAGE_BYTES + 1)], &[], &[])
                .is_err()
        );

        for mime in [
            "video/mp4",
            "video/webm",
            "video/quicktime",
            "video/x-matroska",
            "video/ogg",
        ] {
            assert!(
                validate_message_input("", &[], &[sized(mime, 3)], &[]).is_ok(),
                "{mime}"
            );
        }
        assert!(validate_message_input("hi", &[], &[sized("video/x-msvideo", 3)], &[]).is_err());
        assert!(validate_message_input("hi", &[], &[sized("video/mp4", 0)], &[]).is_err());
        let too_many_videos = (0..=MAX_VIDEOS_PER_MESSAGE)
            .map(|_| sized("video/mp4", 8))
            .collect::<Vec<_>>();
        assert!(validate_message_input("hi", &[], &too_many_videos, &[]).is_err());
        assert!(
            validate_message_input("hi", &[], &[sized("video/webm", MAX_VIDEO_BYTES)], &[]).is_ok()
        );
        assert!(
            validate_message_input("hi", &[], &[sized("video/webm", MAX_VIDEO_BYTES + 1)], &[])
                .is_err()
        );

        let big = sized("video/mp4", 200 * MIB);
        let pair = [sized("video/mp4", 200 * MIB), sized("video/mp4", 100 * MIB)];
        assert!(validate_message_input("hi", &[], &pair, &[]).is_ok());
        assert!(
            validate_message_input(
                "hi",
                &[sized("image/png", 13 * MIB)],
                &[big],
                &[sized("application/pdf", 100 * MIB)]
            )
            .is_ok()
        );
        let refused = validate_message_input(
            "hi",
            &[sized("image/png", 13 * MIB)],
            &[sized("video/mp4", 200 * MIB), sized("video/mp4", 200 * MIB)],
            &[sized("application/pdf", 100 * MIB)],
        );
        assert!(
            matches!(&refused, Err(BotsError::Refused(reason)) if reason == "the attached files exceed the 512 MiB message limit"),
            "{refused:?}"
        );

        assert!(is_valid_attachment_id("1700000000000-0-clip.mp4"));
        assert!(!is_valid_attachment_id("../secret.mp4"));
        assert!(!is_valid_attachment_id("sub/clip.mp4"));
        assert!(!is_valid_attachment_id(".hidden.mp4"));
        assert!(!is_valid_attachment_id(""));
    }

    #[test]
    fn validate_message_input_enforces_file_limits() {
        assert!(validate_message_input("", &[], &[], &[sized("application/pdf", 4)]).is_ok());
        assert!(validate_message_input("hi", &[], &[], &[sized("text/plain", 0)]).is_err());
        let too_many = (0..=MAX_DOCUMENTS_PER_MESSAGE)
            .map(|_| sized("application/pdf", 4))
            .collect::<Vec<_>>();
        assert!(validate_message_input("hi", &[], &[], &too_many).is_err());
        assert!(
            validate_message_input(
                "hi",
                &[],
                &[],
                &[sized("application/zip", MAX_DOCUMENT_BYTES)]
            )
            .is_ok()
        );
        let refused = validate_message_input(
            "hi",
            &[],
            &[],
            &[sized("application/zip", MAX_DOCUMENT_BYTES + 1)],
        );
        assert!(
            matches!(&refused, Err(BotsError::Refused(reason)) if reason == "an attached file exceeds the 100 MiB limit"),
            "{refused:?}"
        );
        assert_eq!(
            (
                MAX_IMAGE_BYTES,
                MAX_VIDEO_BYTES,
                MAX_DOCUMENT_BYTES,
                MAX_TOTAL_ATTACHMENT_BYTES
            ),
            (25 * MIB, 256 * MIB, 100 * MIB, 512 * MIB)
        );
    }

    fn persisted_file(mime: &str, name: Option<&str>, data: Vec<u8>) -> PersistedAttachment {
        let ext = attachment_extension(mime, name);
        let seq = ATTACHMENT_SEQ.fetch_add(1, Ordering::Relaxed);
        let attachment_id = safe_attachment_filename(1, seq, name, &ext, "file");
        let dir = std::env::temp_dir().join(format!("mango-bots-files-{}", std::process::id()));
        private_dir(&dir).unwrap();
        let abs_path = dir.join(&attachment_id);
        std::fs::write(&abs_path, &data).unwrap();
        PersistedAttachment {
            mime_type: mime.to_owned(),
            name: name.map(str::to_owned),
            size: data.len() as u64,
            attachment_id,
            abs_path,
        }
    }

    fn sparse_file(name: &str, size: u64) -> PersistedAttachment {
        let file = persisted_file("application/pdf", Some(name), Vec::new());
        std::fs::File::options()
            .write(true)
            .open(&file.abs_path)
            .unwrap()
            .set_len(size)
            .unwrap();
        PersistedAttachment { size, ..file }
    }

    #[test]
    fn svg_files_pass_validation_and_are_embedded_as_text() {
        let markup = b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>".to_vec();
        for name in [Some("logo.svg".to_owned()), None] {
            assert!(
                validate_message_input("", &[], &[], &[sized("image/svg+xml", markup.len())])
                    .is_ok()
            );
            assert_eq!(
                attachment_extension("image/svg+xml", name.as_deref()),
                "svg"
            );
            assert!(is_text_payload("image/svg+xml", name.as_deref()));

            let persisted = persisted_file("image/svg+xml", name.as_deref(), markup.clone());
            assert!(persisted.attachment_id.ends_with(".svg"));
            let (blocks, _) =
                file_content_blocks(&[persisted], true, &mut { MAX_INLINE_MEDIA_BYTES }).unwrap();
            assert_eq!(blocks[0]["type"], "resource");
            assert_eq!(
                blocks[0]["resource"]["text"],
                String::from_utf8(markup.clone()).unwrap()
            );
            assert_eq!(blocks[0]["resource"]["mimeType"], "image/svg+xml");
        }
    }

    #[test]
    fn file_content_blocks_embed_text_and_blob_when_capable_and_link_otherwise() {
        let text = persisted_file("text/markdown", Some("notes.md"), b"# Hello\n".to_vec());
        let pdf = persisted_file("application/pdf", Some("doc.pdf"), vec![37, 80, 68, 70, 45]);
        let zip = persisted_file("application/zip", Some("a.zip"), vec![80, 75, 3, 4]);
        let files = vec![text.clone(), pdf.clone(), zip.clone()];

        let (blocks, notes) =
            file_content_blocks(&files, true, &mut { MAX_INLINE_MEDIA_BYTES }).unwrap();
        assert_eq!(blocks.len(), 3);
        assert_eq!(notes.len(), 3);
        assert_eq!(blocks[0]["type"], "resource");
        assert_eq!(blocks[0]["resource"]["text"], "# Hello\n");
        assert_eq!(blocks[0]["resource"]["mimeType"], "text/markdown");
        assert!(
            blocks[0]["resource"]["uri"]
                .as_str()
                .unwrap()
                .starts_with(&file_uri(text.abs_path.parent().unwrap()))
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
        assert!(notes[0].contains(&format!("path: {}", text.abs_path.display())));

        let (blocks, notes) =
            file_content_blocks(&files, false, &mut { MAX_INLINE_MEDIA_BYTES }).unwrap();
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
        let (blocks, _) =
            file_content_blocks(&[big_text], true, &mut { MAX_INLINE_MEDIA_BYTES }).unwrap();
        assert_eq!(blocks[0]["type"], "resource_link");

        let huge = sparse_file("huge.pdf", MAX_INLINE_MEDIA_BYTES + 1);
        let (blocks, notes) = file_content_blocks(std::slice::from_ref(&huge), true, &mut {
            MAX_INLINE_MEDIA_BYTES
        })
        .unwrap();
        assert_eq!(blocks[0]["type"], "resource_link");
        assert_eq!(blocks[0]["size"], MAX_INLINE_MEDIA_BYTES + 1);
        assert!(notes[0].contains(&format!("path: {}", huge.abs_path.display())));
        std::fs::remove_file(&huge.abs_path).unwrap();

        let twelve = 12 * MIB as u64;
        let pair = [sparse_file("a.pdf", twelve), sparse_file("b.pdf", twelve)];
        let mut budget = MAX_INLINE_MEDIA_BYTES;
        let (blocks, _) = file_content_blocks(&pair, true, &mut budget).unwrap();
        assert_eq!(blocks[0]["type"], "resource");
        assert_eq!(blocks[1]["type"], "resource_link");
        assert_eq!(budget, MAX_INLINE_MEDIA_BYTES - twelve);
        for file in &pair {
            std::fs::remove_file(&file.abs_path).unwrap();
        }

        let invalid_utf8 = persisted_file("text/plain", Some("bad.txt"), vec![0xff, 0xfe, 0x00]);
        let (blocks, _) =
            file_content_blocks(&[invalid_utf8], true, &mut { MAX_INLINE_MEDIA_BYTES }).unwrap();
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
        let (blocks, _) =
            file_content_blocks(&many, true, &mut { MAX_INLINE_MEDIA_BYTES }).unwrap();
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
                eyes: None,
            },
            provider: "demo".to_owned(),
            model: None,
            effort: None,
            soul: String::new(),
            instructions: String::new(),
            workspace: Some("  ".to_owned()),
            extra_args: String::new(),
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
