use serde::{Deserialize, Serialize};

use super::session::{SessionId, SessionInfo};
use super::{Family, FamilyId, bytes_or_base64};

pub enum Bots {}

impl Family for Bots {
    const ID: FamilyId = FamilyId::BOTS;
    const VERSION: u16 = 11;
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
    pub workspace: Option<String>,
    #[serde(default = "PromptKind::all")]
    pub answer_prompts: Vec<PromptKind>,
    #[serde(default)]
    pub trust_worker_dirs: bool,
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
    Task {
        task: u64,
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PromptKind {
    Trust,
    Permission,
    #[serde(rename = "login")]
    Auth,
}

impl PromptKind {
    pub const ALL: [Self; 3] = [Self::Trust, Self::Permission, Self::Auth];

    pub fn all() -> Vec<Self> {
        Self::ALL.to_vec()
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Trust => "workspace trust",
            Self::Permission => "permission/approval",
            Self::Auth => "login/authentication",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PromptOption {
    pub index: u32,
    pub label: String,
    pub selected: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlockingPrompt {
    pub harness: Option<String>,
    pub kind: PromptKind,
    pub options: Vec<PromptOption>,
    pub excerpt: String,
}

pub const MAX_SENT_KEYS: usize = 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Key {
    Enter,
    Esc,
    Tab,
    Space,
    Backspace,
    Up,
    Down,
    Left,
    Right,
    Y,
    N,
    Digit(u8),
    CtrlC,
}

impl Key {
    pub const NAMES: &[&str] = &[
        "enter",
        "esc",
        "tab",
        "space",
        "backspace",
        "up",
        "down",
        "left",
        "right",
        "y",
        "n",
        "0",
        "1",
        "2",
        "3",
        "4",
        "5",
        "6",
        "7",
        "8",
        "9",
        "ctrl+c",
    ];

    pub fn parse(name: &str) -> Option<Self> {
        Some(match name.trim().to_ascii_lowercase().as_str() {
            "enter" => Self::Enter,
            "esc" => Self::Esc,
            "tab" => Self::Tab,
            "space" => Self::Space,
            "backspace" => Self::Backspace,
            "up" => Self::Up,
            "down" => Self::Down,
            "left" => Self::Left,
            "right" => Self::Right,
            "y" => Self::Y,
            "n" => Self::N,
            "ctrl+c" => Self::CtrlC,
            digit => match digit.as_bytes() {
                [byte] if byte.is_ascii_digit() => Self::Digit(byte - b'0'),
                _ => return None,
            },
        })
    }

    pub fn moves_selection(self) -> bool {
        matches!(
            self,
            Self::Up | Self::Down | Self::Left | Self::Right | Self::Tab
        )
    }

    pub fn bytes(self) -> Vec<u8> {
        match self {
            Self::Enter => b"\r".to_vec(),
            Self::Esc => b"\x1b".to_vec(),
            Self::Tab => b"\t".to_vec(),
            Self::Space => b" ".to_vec(),
            Self::Backspace => b"\x7f".to_vec(),
            Self::Up => b"\x1b[A".to_vec(),
            Self::Down => b"\x1b[B".to_vec(),
            Self::Right => b"\x1b[C".to_vec(),
            Self::Left => b"\x1b[D".to_vec(),
            Self::Y => b"y".to_vec(),
            Self::N => b"n".to_vec(),
            Self::Digit(digit) => vec![b'0' + digit.min(9)],
            Self::CtrlC => b"\x03".to_vec(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KeysSent {
    pub sent: u32,
    pub answered: Option<PromptKind>,
    pub prompt: Option<BlockingPrompt>,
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
        #[serde(default)]
        gh_user: Option<String>,
        #[serde(default)]
        trust: Option<bool>,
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
    RenameAgent {
        agent: SessionId,
        name: String,
    },
    AgentPrompt {
        agent: SessionId,
    },
    SendKeys {
        agent: SessionId,
        keys: Vec<Key>,
    },
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiscoveredMcp {
    pub name: String,
    pub source: String,
    #[serde(default)]
    pub path: String,
    pub transport: String,
    pub target: String,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub tools: Option<u32>,
    #[serde(default)]
    pub error: Option<String>,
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
    Queued,
    Skipped,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum Schedule {
    Manual,
    Every { secs: u64 },
    Cron(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScheduledTaskSpec {
    pub name: String,
    pub prompt: String,
    pub schedule: Schedule,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScheduledTask {
    pub id: u64,
    pub bot: BotId,
    pub spec: ScheduledTaskSpec,
    pub last_run_ms: Option<u64>,
    pub next_run_ms: Option<u64>,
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
        spec: ScheduledTaskSpec,
    },
    UpdateTask {
        bot: BotId,
        task: u64,
        spec: ScheduledTaskSpec,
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
    LocalMcpSet {
        bot: BotId,
        name: String,
        path: String,
        enabled: bool,
    },
    Refresh(BotId),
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
    Tasks(Vec<ScheduledTask>),
    Task(ScheduledTask),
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
    fn only_allowlisted_keys_parse_and_each_has_its_bytes() {
        for name in Key::NAMES {
            assert!(Key::parse(name).is_some(), "{name}");
        }
        for name in [
            "ctrl+z",
            "ctrl+d",
            "f1",
            "a",
            "10",
            "",
            "enter enter",
            "\u{1b}",
        ] {
            assert_eq!(Key::parse(name), None, "{name}");
        }
        assert_eq!(Key::parse(" Down ").unwrap().bytes(), b"\x1b[B");
        assert_eq!(Key::parse("7").unwrap().bytes(), b"7");
        assert_eq!(Key::parse("ctrl+c").unwrap().bytes(), b"\x03");
        assert_eq!(Key::Digit(200).bytes(), b"9");
    }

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
        assert_eq!(
            postcard::to_stdvec(&Role::Task {
                task: 1,
                name: String::new(),
            })
            .unwrap()[0],
            5
        );
        assert_eq!(
            postcard::to_stdvec(&TaskRunStatus::Skipped).unwrap(),
            vec![5]
        );
        let create_task = BotsRequest::CreateTask {
            bot: BotId(1),
            spec: ScheduledTaskSpec {
                name: "Digest".to_owned(),
                prompt: "Summarize the inbox".to_owned(),
                schedule: Schedule::Cron("0 9 * * 1-5".to_owned()),
                enabled: true,
            },
        };
        let encoded = postcard::to_stdvec(&create_task).unwrap();
        let decoded: BotsRequest = postcard::from_bytes(&encoded).unwrap();
        assert_eq!(decoded, create_task);
        assert_eq!(postcard::to_stdvec(&Action::Agents).unwrap(), vec![0]);
        assert_eq!(postcard::to_stdvec(&Action::Bots).unwrap(), vec![16]);
        let agent = SessionId(1);
        assert_eq!(
            postcard::to_stdvec(&Action::RenameAgent {
                agent,
                name: String::new(),
            })
            .unwrap()[0],
            19
        );
        assert_eq!(
            postcard::to_stdvec(&Action::AgentPrompt { agent }).unwrap()[0],
            20
        );
        assert_eq!(
            postcard::to_stdvec(&Action::SendKeys {
                agent,
                keys: vec![Key::Enter, Key::CtrlC],
            })
            .unwrap(),
            vec![21, 1, 2, 0, 12]
        );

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
            workspace: Some("/home/alice/repo".to_owned()),
            answer_prompts: Vec::new(),
            trust_worker_dirs: false,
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
    }
}
