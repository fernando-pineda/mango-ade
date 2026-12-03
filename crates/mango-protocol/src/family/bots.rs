use serde::{Deserialize, Serialize};

use super::session::{SessionId, SessionInfo};
use super::{Family, FamilyId, bytes_or_base64};

pub enum Bots {}

pub const DEFAULT_INITIAL_INSTRUCTIONS: &str = "\
You are a Mango bot assisting the owner across their workspace.

Capabilities:
- Per-bot Composio MCP connectors (`composio_list`, `composio_execute`): each bot has its own scoped connections.
- Automated tasks: scheduled or manually triggered Composio tasks configured for this bot.
- Orchestration of your own workers: launch terminal workers in a project directory (`create_agent`, you pick the coding agent program), list them (`agents`), send non-blocking tasks (`prompt_agent`), inspect or wait when asked (`read_agent`, `wait_agent`), and close finished or unneeded workers (`close_agent`). You see and act only on your own workers. Workers cannot start sessions of their own; they may use their own in-process subagents.
- Critical-only reporting: your workers report back via `mango report` only on failures, opened PRs, or blockers.
- Built-in tools: `web_search`, `web_fetch`, `browser_open`, `screenshot`, `computer`, `show_artifact`, `remember`/`forget`, and cross-machine bot discovery and messaging (`bots`, `message_bot`).

Workflow preference:
- Prefer delegating coding and implementation work to your workers (`create_agent`, `prompt_agent`) rather than doing it directly, unless the owner explicitly instructs you to do it directly.";

pub const DEFAULT_TURN_REMINDER: &str = "\
Mango bot reminder: Prefer delegating coding/implementation work to your own workers (`create_agent`, `prompt_agent`, `close_agent`) rather than doing it directly. You also have per-bot Composio MCP connectors (`composio_list`, `composio_execute`), automated tasks, web/browser/computer tools (`web_search`, `web_fetch`, `browser_open`, `screenshot`, `computer`, `show_artifact`, `remember`/`forget`), and cross-machine bot messaging (`bots`, `message_bot`). If the owner explicitly instructs you to do something directly, do it directly — the user's explicit instructions take priority over this preference.";

impl Family for Bots {
    const ID: FamilyId = FamilyId::BOTS;
    const VERSION: u16 = 7;
    type Request = BotsRequest;
    type Response = BotsResponse;
    type Event = BotEvent;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct BotId(pub u64);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Avatar {
    pub shape: String,
    pub color: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BotSpec {
    pub name: String,
    pub avatar: Avatar,
    pub provider: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub soul: String,
    pub instructions: String,
    #[serde(default)]
    pub turn_reminder: String,
    #[serde(default)]
    pub calls_enabled: bool,
    #[serde(default)]
    pub call_rules: String,
    #[serde(default)]
    pub voice_id: Option<String>,
    #[serde(default)]
    pub call_cooldown_secs: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Bot {
    pub id: BotId,
    pub spec: BotSpec,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ListedBot {
    pub bot: Bot,
    pub replying: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PeerBot {
    pub place: String,
    pub bot: BotId,
    pub name: String,
    pub provider: String,
    pub replying: bool,
    pub local: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Provider {
    pub id: String,
    pub label: String,
    pub restricted: bool,
    pub status: ProviderStatus,
    pub efforts: Vec<Effort>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum ProviderStatus {
    Ready,
    TurnedOff,
    NotFound {
        command: String,
        install: Option<String>,
    },
    NeedsVaultEntry {
        entry: String,
    },
    VaultUnreadable(String),
    NeedsLogin(Vec<Login>),
    CannotStart(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Login {
    pub name: String,
    pub description: String,
    pub command: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Model {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Effort {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum Role {
    User,
    Bot,
    Agent {
        session: SessionId,
        name: String,
        #[serde(default)]
        program: Option<String>,
    },
    Compaction,
    PeerBot {
        place: String,
        bot: BotId,
        name: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: Role,
    pub parts: Vec<Part>,
    pub sent_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BotImage {
    pub mime_type: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(with = "bytes_or_base64")]
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BotVideo {
    pub mime_type: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(with = "bytes_or_base64")]
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BotFile {
    pub mime_type: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(with = "bytes_or_base64")]
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum Part {
    Text(String),
    Reasoning(String),
    Tool {
        call: u64,
        action: Action,
        outcome: Option<Outcome>,
    },
    Image {
        mime_type: String,
        #[serde(default)]
        name: Option<String>,
        #[serde(with = "bytes_or_base64")]
        data: Vec<u8>,
    },
    Video {
        mime_type: String,
        #[serde(default)]
        name: Option<String>,
        size: u64,
        attachment_id: String,
    },
    File {
        mime_type: String,
        #[serde(default)]
        name: Option<String>,
        size: u64,
        attachment_id: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ArtifactKind {
    Markdown,
    Html,
    Code,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Artifact {
    pub title: String,
    pub kind: ArtifactKind,
    pub language: Option<String>,
    pub content: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ScrollDirection {
    Up,
    Down,
    Left,
    Right,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum Computer {
    Click {
        x: u16,
        y: u16,
    },
    Move {
        x: u16,
        y: u16,
    },
    Type(String),
    Key(String),
    Scroll {
        direction: ScrollDirection,
        x: u16,
        y: u16,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum Action {
    Agents,
    Prompt {
        agent: SessionId,
        text: String,
    },
    Read {
        agent: SessionId,
        lines: u32,
    },
    Wait {
        agent: SessionId,
        seconds: u32,
    },
    Show(Artifact),
    Remember(String),
    Forget(u32),
    Browse(String),
    Screenshot,
    Computer(Computer),
    WebSearch {
        query: String,
        max_results: u32,
    },
    WebFetch {
        url: String,
    },
    ToolCall {
        name: String,
        input: String,
    },
    ComposioList,
    ComposioExecute {
        toolkit: String,
        action: String,
        params_json: String,
    },
    CreateAgent {
        name: String,
        program: String,
        args: Vec<String>,
        cwd: Option<String>,
        parent: Option<SessionId>,
        prompt: Option<String>,
    },
    Bots,
    MessageBot {
        target: String,
        text: String,
    },
    CloseAgent {
        agent: SessionId,
        tree: bool,
    },
    CallUser {
        reason: String,
        opening_line: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiscoveredMcp {
    pub name: String,
    pub toolkit: String,
    pub source: String,
    pub transport: String,
    pub target: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ComposioConnectionState {
    Connected,
    Pending,
    Disconnected,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ComposioIntegration {
    pub toolkit: String,
    pub label: String,
    pub logo: Option<String>,
    pub description: Option<String>,
    pub category: Option<String>,
    pub detected_from: Vec<String>,
    pub state: ComposioConnectionState,
    pub connected_account_id: Option<String>,
    pub auth_config_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ComposioActionInfo {
    pub slug: String,
    pub name: String,
    pub description: String,
    pub toolkit: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ComposioOverview {
    pub configured: bool,
    pub vault_entry: String,
    pub detected_mcps: Vec<DiscoveredMcp>,
    pub integrations: Vec<ComposioIntegration>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ComposioAuthLink {
    pub toolkit: String,
    pub redirect_url: String,
    pub connected_account_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum TaskRunStatus {
    Idle,
    Running,
    Succeeded,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AutomatedTaskSpec {
    pub name: String,
    pub toolkit: String,
    pub action: String,
    pub params_json: String,
    pub schedule_secs: u64,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AutomatedTask {
    pub id: u64,
    pub bot: BotId,
    pub spec: AutomatedTaskSpec,
    pub last_run_ms: Option<u64>,
    pub last_status: TaskRunStatus,
    pub last_output: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum Outcome {
    Text(String),
    Image {
        #[serde(with = "serde_bytes")]
        png: Vec<u8>,
    },
    Failed(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum BotsRequest {
    List,
    Providers,
    Models {
        provider: String,
    },
    Create(BotSpec),
    Update {
        bot: BotId,
        spec: BotSpec,
    },
    Delete(BotId),
    History(BotId),
    Send {
        bot: BotId,
        text: String,
        #[serde(default)]
        images: Vec<BotImage>,
    },
    Subscribe(BotId),
    Stop(BotId),
    Clear(BotId),
    Memory(BotId),
    SetMemory {
        bot: BotId,
        memory: Vec<String>,
    },
    Screen(BotId),
    Act {
        key: String,
        action: Action,
    },
    SetProviderEnabled {
        provider: String,
        enabled: bool,
    },
    CheckProviders,
    ComposioStatus(BotId),
    ComposioConnect {
        bot: BotId,
        toolkit: String,
    },
    ComposioActions {
        bot: BotId,
        toolkit: String,
    },
    ListTasks(BotId),
    CreateTask {
        bot: BotId,
        spec: AutomatedTaskSpec,
    },
    UpdateTask {
        bot: BotId,
        task: u64,
        spec: AutomatedTaskSpec,
    },
    DeleteTask {
        bot: BotId,
        task: u64,
    },
    RunTask {
        bot: BotId,
        task: u64,
    },
    Report {
        bot: BotId,
        session: SessionId,
        message: String,
    },
    Watch,
    ComposioDisconnect {
        bot: BotId,
        toolkit: String,
    },
    ListPeers,
    ReceivePeerMessage {
        bot: BotId,
        from_place: String,
        from_bot: BotId,
        from_name: String,
        message: String,
    },
    MessagePeerBot {
        target: String,
        from_place: String,
        from_bot: Option<BotId>,
        from_name: String,
        message: String,
    },
    SendWithAttachments {
        bot: BotId,
        text: String,
        #[serde(default)]
        images: Vec<BotImage>,
        #[serde(default)]
        videos: Vec<BotVideo>,
    },
    Attachment {
        bot: BotId,
        id: String,
    },
    CreateWorker {
        bot: BotId,
        name: String,
        cwd: Option<String>,
        command: Vec<String>,
    },
    SendWithFiles {
        bot: BotId,
        text: String,
        #[serde(default)]
        images: Vec<BotImage>,
        #[serde(default)]
        videos: Vec<BotVideo>,
        #[serde(default)]
        files: Vec<BotFile>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum BotsResponse {
    Bots(Vec<ListedBot>),
    Providers(Vec<Provider>),
    Models(Vec<Model>),
    Bot(Bot),
    Accepted,
    Idle,
    History {
        messages: Vec<ChatMessage>,
        replying: Option<Vec<Part>>,
    },
    Memory(Vec<String>),
    Acted(Outcome),
    ComposioStatus(ComposioOverview),
    ComposioAuthLink(ComposioAuthLink),
    ComposioActions(Vec<ComposioActionInfo>),
    Tasks(Vec<AutomatedTask>),
    Task(AutomatedTask),
    Error(BotsError),
    PeerBots(Vec<PeerBot>),
    PeerBotDelivered {
        place: String,
        bot: BotId,
        name: String,
    },
    Attachment {
        mime_type: String,
        #[serde(default)]
        name: Option<String>,
        #[serde(with = "bytes_or_base64")]
        data: Vec<u8>,
    },
    Worker(SessionInfo),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum BotEvent {
    Text(String),
    Reasoning(String),
    ToolStarted { call: u64, action: Action },
    ToolEnded { call: u64, outcome: Outcome },
    Finished,
    Failed(String),
    Report { bot: BotId, message: ChatMessage },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum BotsError {
    NotFound(BotId),
    UnknownProvider(String),
    Unusable { provider: String, reason: String },
    Busy(BotId),
    Agent(String),
    Refused(String),
    Storage(String),
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn postcard_discriminants_remain_backwards_compatible() {
        assert_eq!(postcard::to_stdvec(&BotsRequest::List).unwrap(), vec![0]);
        assert_eq!(postcard::to_stdvec(&BotsRequest::Watch).unwrap(), vec![26]);
        assert_eq!(
            postcard::to_stdvec(&BotsRequest::ComposioDisconnect {
                bot: BotId(1),
                toolkit: "github".to_owned(),
            })
            .unwrap()[0],
            27
        );
        assert_eq!(
            postcard::to_stdvec(&BotsRequest::ListPeers).unwrap(),
            vec![28]
        );
        assert_eq!(postcard::to_stdvec(&Role::User).unwrap(), vec![0]);
        assert_eq!(postcard::to_stdvec(&Role::Compaction).unwrap(), vec![3]);
        assert_eq!(postcard::to_stdvec(&Action::Agents).unwrap(), vec![0]);
        assert_eq!(postcard::to_stdvec(&Action::Bots).unwrap(), vec![16]);

        let incoming = BotsRequest::ReceivePeerMessage {
            bot: BotId(2),
            from_place: "mac".to_owned(),
            from_bot: BotId(1),
            from_name: "Alpha".to_owned(),
            message: "ping from mac".to_owned(),
        };
        let encoded = postcard::to_stdvec(&incoming).unwrap();
        let decoded: BotsRequest = postcard::from_bytes(&encoded).unwrap();
        assert_eq!(decoded, incoming);

        let delivered = BotsResponse::PeerBotDelivered {
            place: "vps".to_owned(),
            bot: BotId(3),
            name: "Beta".to_owned(),
        };
        let encoded = postcard::to_stdvec(&delivered).unwrap();
        let decoded: BotsResponse = postcard::from_bytes(&encoded).unwrap();
        assert_eq!(decoded, delivered);

        let legacy_send = BotsRequest::Send {
            bot: BotId(1),
            text: "hi".to_owned(),
            images: Vec::new(),
        };
        assert_eq!(postcard::to_stdvec(&legacy_send).unwrap()[0], 7);

        let video_send = BotsRequest::SendWithAttachments {
            bot: BotId(1),
            text: "check clip".to_owned(),
            images: Vec::new(),
            videos: vec![BotVideo {
                mime_type: "video/mp4".to_owned(),
                name: Some("clip.mp4".to_owned()),
                data: vec![0, 0, 0, 24, b'f', b't', b'y', b'p'],
            }],
        };
        let encoded = postcard::to_stdvec(&video_send).unwrap();
        assert_eq!(encoded[0], 31);
        let decoded: BotsRequest = postcard::from_bytes(&encoded).unwrap();
        assert_eq!(decoded, video_send);

        let fetch = BotsRequest::Attachment {
            bot: BotId(1),
            id: "100-0-clip.mp4".to_owned(),
        };
        let encoded = postcard::to_stdvec(&fetch).unwrap();
        assert_eq!(encoded[0], 32);
        let decoded: BotsRequest = postcard::from_bytes(&encoded).unwrap();
        assert_eq!(decoded, fetch);

        let attachment = BotsResponse::Attachment {
            mime_type: "video/mp4".to_owned(),
            name: Some("100-0-clip.mp4".to_owned()),
            data: vec![1, 2, 3, 4],
        };
        let encoded = postcard::to_stdvec(&attachment).unwrap();
        assert_eq!(encoded[0], 17);
        let decoded: BotsResponse = postcard::from_bytes(&encoded).unwrap();
        assert_eq!(decoded, attachment);

        let create_worker = BotsRequest::CreateWorker {
            bot: BotId(1),
            name: "builder".to_owned(),
            cwd: Some("/tmp".to_owned()),
            command: vec!["cat".to_owned()],
        };
        let encoded = postcard::to_stdvec(&create_worker).unwrap();
        assert_eq!(encoded[0], 33);
        let decoded: BotsRequest = postcard::from_bytes(&encoded).unwrap();
        assert_eq!(decoded, create_worker);

        let with_files = BotsRequest::SendWithFiles {
            bot: BotId(1),
            text: "read this".to_owned(),
            images: Vec::new(),
            videos: Vec::new(),
            files: vec![BotFile {
                mime_type: "application/pdf".to_owned(),
                name: Some("doc.pdf".to_owned()),
                data: vec![37, 80, 68, 70],
            }],
        };
        let encoded = postcard::to_stdvec(&with_files).unwrap();
        assert_eq!(encoded[0], 34);
        let decoded: BotsRequest = postcard::from_bytes(&encoded).unwrap();
        assert_eq!(decoded, with_files);

        let image_part = Part::Image {
            mime_type: "image/png".to_owned(),
            name: None,
            data: vec![1, 2],
        };
        assert_eq!(postcard::to_stdvec(&image_part).unwrap()[0], 3);

        let video_part = Part::Video {
            mime_type: "video/mp4".to_owned(),
            name: Some("clip.mp4".to_owned()),
            size: 1024,
            attachment_id: "100-0-clip.mp4".to_owned(),
        };
        let encoded = postcard::to_stdvec(&video_part).unwrap();
        assert_eq!(encoded[0], 4);
        let decoded: Part = postcard::from_bytes(&encoded).unwrap();
        assert_eq!(decoded, video_part);

        let file_part = Part::File {
            mime_type: "application/pdf".to_owned(),
            name: Some("doc.pdf".to_owned()),
            size: 4096,
            attachment_id: "100-0-doc.pdf".to_owned(),
        };
        let encoded = postcard::to_stdvec(&file_part).unwrap();
        assert_eq!(encoded[0], 5);
        let decoded: Part = postcard::from_bytes(&encoded).unwrap();
        assert_eq!(decoded, file_part);

        let spec = BotSpec {
            name: "Pip".to_owned(),
            avatar: Avatar {
                shape: "mug".to_owned(),
                color: "#ff6a1a".to_owned(),
            },
            provider: "demo".to_owned(),
            model: Some("m1".to_owned()),
            effort: Some("high".to_owned()),
            soul: "concise".to_owned(),
            instructions: "custom instructions".to_owned(),
            turn_reminder: "custom reminder".to_owned(),
            calls_enabled: true,
            call_rules: "Call me if prod goes down.".to_owned(),
            voice_id: Some("voice-1".to_owned()),
            call_cooldown_secs: None,
        };
        let create = BotsRequest::Create(spec.clone());
        let encoded = postcard::to_stdvec(&create).unwrap();
        assert_eq!(encoded[0], 3);
        let decoded: BotsRequest = postcard::from_bytes(&encoded).unwrap();
        assert_eq!(decoded, create);

        let close_agent = Action::CloseAgent {
            agent: SessionId(4),
            tree: true,
        };
        let encoded = postcard::to_stdvec(&close_agent).unwrap();
        assert_eq!(encoded[0], 18);
        let decoded: Action = postcard::from_bytes(&encoded).unwrap();
        assert_eq!(decoded, close_agent);

        let call_user = Action::CallUser {
            reason: "Production alert".to_owned(),
            opening_line: "Hey, prod API is returning 500s. Want me to check?".to_owned(),
        };
        let encoded = postcard::to_stdvec(&call_user).unwrap();
        assert_eq!(encoded[0], 19);
        let decoded: Action = postcard::from_bytes(&encoded).unwrap();
        assert_eq!(decoded, call_user);
    }
}
