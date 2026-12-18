use std::collections::BTreeMap;

use serde::{Deserialize, Deserializer, Serialize};

use super::session::{SessionId, SessionInfo};
use super::widgets::WidgetSize;
use super::{Family, FamilyId, bytes_or_base64};

pub enum Bots {}

impl Family for Bots {
    const ID: FamilyId = FamilyId::BOTS;
    const VERSION: u16 = 28;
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
    #[serde(default)]
    pub eyes: Option<String>,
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
    pub workspace: Option<String>,
    #[serde(default)]
    pub extra_args: String,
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
    #[serde(default)]
    pub folder: Option<FolderId>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
pub struct FolderId(pub u64);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
pub struct GroupId(pub u64);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Folder {
    pub id: FolderId,
    pub name: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupMember {
    pub bot: BotId,
    pub reply_without_mention: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupSpec {
    pub name: String,
    pub members: Vec<GroupMember>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Group {
    pub id: GroupId,
    pub spec: GroupSpec,
    pub folder: Option<FolderId>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ListedGroup {
    pub group: Group,
    pub replying: Vec<BotId>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PeerBot {
    pub place: String,
    pub bot: BotId,
    pub name: String,
    pub provider: String,
    pub replying: bool,
    pub local: bool,
    pub avatar: Option<Avatar>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Provider {
    pub id: String,
    pub label: String,
    pub status: ProviderStatus,
    #[serde(default)]
    pub image_generation: bool,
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
pub struct Effort {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Model {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionOptions {
    pub models: Vec<Model>,
    pub model: Option<String>,
    pub efforts: Vec<Effort>,
    pub effort: Option<String>,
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
        #[serde(default)]
        avatar: Option<Avatar>,
    },
    Task {
        task: u64,
        name: String,
    },
    Clear,
    SideAsk,
    SideReply,
    Member {
        bot: BotId,
        name: String,
        avatar: Option<Avatar>,
    },
    Notice,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatMessage {
    #[serde(default)]
    pub id: u64,
    pub role: Role,
    pub parts: Vec<Part>,
    pub sent_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QueuedMessage {
    pub id: u64,
    pub text: String,
    pub attachments: Vec<String>,
    pub queued_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BotImage {
    pub mime_type: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(with = "bytes_or_base64")]
    pub data: Vec<u8>,
    #[serde(default)]
    pub upload: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BotVideo {
    pub mime_type: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(with = "bytes_or_base64")]
    pub data: Vec<u8>,
    #[serde(default)]
    pub upload: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BotFile {
    pub mime_type: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(with = "bytes_or_base64")]
    pub data: Vec<u8>,
    #[serde(default)]
    pub upload: Option<String>,
}

pub const MAX_TRANSFER_CHUNK_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum AttachmentKind {
    Image,
    Video,
    File,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum GenerationStatus {
    Generating,
    Done,
    Failed(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Feedback {
    Good,
    Bad,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GeneratedImage {
    pub attachment_id: String,
    pub mime_type: String,
    pub size: u64,
    #[serde(default)]
    pub width: u32,
    #[serde(default)]
    pub height: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImageGeneration {
    pub id: u64,
    pub prompt: String,
    #[serde(default)]
    pub revised_prompt: Option<String>,
    pub tool: String,
    pub status: GenerationStatus,
    #[serde(default)]
    pub image: Option<GeneratedImage>,
    #[serde(default)]
    pub feedback: Option<Feedback>,
    pub started_at_ms: u64,
    #[serde(default)]
    pub finished_at_ms: Option<u64>,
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
    Ui(UiComponent),
    Generation(ImageGeneration),
    StoredImage {
        mime_type: String,
        #[serde(default)]
        name: Option<String>,
        size: u64,
        attachment_id: String,
    },
    Reply {
        message_id: u64,
        author: String,
        #[serde(default)]
        bot: Option<BotId>,
        excerpt: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum MediaSource {
    Url(String),
    Path(String),
    Attachment {
        id: String,
        mime_type: String,
        size: u64,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum MediaKind {
    Image,
    Video,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UiMedia {
    pub kind: MediaKind,
    pub source: MediaSource,
    pub alt: String,
    pub title: Option<String>,
    pub caption: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Tone {
    Neutral,
    Info,
    Success,
    Warning,
    Danger,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Metric {
    pub label: String,
    pub value: String,
    pub delta: Option<String>,
    pub tone: Option<Tone>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(transparent)]
pub struct UiNumber(pub f64);

impl PartialEq for UiNumber {
    fn eq(&self, other: &Self) -> bool {
        self.0.total_cmp(&other.0).is_eq()
    }
}

impl Eq for UiNumber {}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum UiSky {
    Sunny,
    Cloudy,
    Rain,
    Snow,
    Storm,
    Fog,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum UiWeatherCondition {
    Sunny,
    PartlyCloudy,
    Cloudy,
    Rain,
    Storm,
    Snow,
    Fog,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UiWeatherDay {
    pub day: String,
    pub name: String,
    pub condition: UiWeatherCondition,
    pub high: UiNumber,
    pub low: UiNumber,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UiWeatherHour {
    pub hour: u8,
    pub temperature: UiNumber,
    pub precipitation: u8,
    pub wind: UiNumber,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UiWeather {
    pub sky: UiSky,
    pub place: String,
    pub time: String,
    pub temperature: UiNumber,
    pub summary: String,
    pub high: UiNumber,
    pub low: UiNumber,
    pub precipitation: u8,
    pub humidity: u8,
    pub wind: UiNumber,
    pub days: Vec<UiWeatherDay>,
    pub hours: Vec<UiWeatherHour>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UiPlace {
    pub name: String,
    pub lat: UiNumber,
    pub lng: UiNumber,
    pub address: Option<String>,
    pub category: Option<String>,
    pub rating: Option<UiNumber>,
    pub description: Option<String>,
    pub url: Option<String>,
    pub photo: Option<MediaSource>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum UiSelect {
    Single,
    Multiple,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UiOption {
    pub value: String,
    pub label: String,
    pub description: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UiQuestion {
    pub id: String,
    pub question: String,
    pub select: UiSelect,
    pub options: Vec<UiOption>,
    pub other: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum UiChartKind {
    Area,
    Bar,
    Ranked,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UiSeries {
    pub label: String,
    pub values: Vec<UiNumber>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum UiComponent {
    Image {
        media: UiMedia,
    },
    Carousel {
        title: Option<String>,
        items: Vec<UiMedia>,
    },
    Video {
        media: UiMedia,
        poster: Option<MediaSource>,
    },
    Metrics {
        title: Option<String>,
        items: Vec<Metric>,
    },
    Table {
        title: Option<String>,
        columns: Vec<String>,
        rows: Vec<Vec<String>>,
    },
    Callout {
        tone: Tone,
        title: String,
        body: String,
    },
    Weather {
        forecast: UiWeather,
    },
    PlacesMap {
        title: Option<String>,
        places: Vec<UiPlace>,
    },
    Questionnaire {
        title: Option<String>,
        questions: Vec<UiQuestion>,
    },
    Chart {
        chart: UiChartKind,
        title: Option<String>,
        labels: Vec<String>,
        series: Vec<UiSeries>,
    },
    Progress {
        title: Option<String>,
        steps: Vec<String>,
        completed: u32,
    },
    Custom {
        slug: String,
        name: String,
        format: u16,
        template: String,
        data: String,
    },
    Widget {
        slug: String,
        title: String,
        size: Option<WidgetSize>,
    },
    UiOptions {
        title: Option<String>,
        prompt: Option<String>,
        options: Vec<UiDesignOption>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UiDesignOption {
    pub id: String,
    pub title: String,
    pub description: Option<String>,
    pub preview: UiOptionPreview,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum UiOptionPreview {
    Html { html: String, height: Option<u32> },
    Image { media: UiMedia },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum PropKind {
    Text,
    Number,
    Boolean,
    List,
    Object,
}

impl PropKind {
    pub const ALL: [Self; 5] = [
        Self::Text,
        Self::Number,
        Self::Boolean,
        Self::List,
        Self::Object,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Text => "text",
            Self::Number => "number",
            Self::Boolean => "boolean",
            Self::List => "list",
            Self::Object => "object",
        }
    }

    pub fn parse(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|kind| kind.as_str() == name)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ComponentProp {
    pub name: String,
    pub kind: PropKind,
    pub required: bool,
    pub description: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CustomComponentSpec {
    pub slug: String,
    pub name: String,
    pub description: String,
    pub props: Vec<ComponentProp>,
    pub template: String,
    pub sample_data: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CustomComponent {
    pub spec: CustomComponentSpec,
    pub created_by_bot: Option<BotId>,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BotSettings {
    pub generative_ui: bool,
}

impl Default for BotSettings {
    fn default() -> Self {
        Self {
            generative_ui: true,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ScrollDirection {
    Up,
    Down,
    Left,
    Right,
}

impl ScrollDirection {
    pub fn name(self) -> &'static str {
        match self {
            Self::Up => "up",
            Self::Down => "down",
            Self::Left => "left",
            Self::Right => "right",
        }
    }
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
        #[serde(default)]
        amount: Option<u8>,
    },
    DoubleClick {
        x: u16,
        y: u16,
    },
    RightClick {
        x: u16,
        y: u16,
    },
    Drag {
        start_x: u16,
        start_y: u16,
        x: u16,
        y: u16,
    },
    Wait {
        ms: u32,
    },
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum ImageFormat {
    #[default]
    Jpeg,
    Png,
    Webp,
}

impl ImageFormat {
    pub fn mime_type(self) -> &'static str {
        match self {
            Self::Jpeg => "image/jpeg",
            Self::Png => "image/png",
            Self::Webp => "image/webp",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum BrowserStep {
    Click {
        element: String,
    },
    DoubleClick {
        element: String,
    },
    Hover {
        element: String,
    },
    Fill {
        element: String,
        value: String,
    },
    Type {
        element: Option<String>,
        text: String,
    },
    Select {
        element: String,
        value: String,
    },
    Press {
        key: String,
    },
    Scroll {
        direction: ScrollDirection,
        amount: Option<u8>,
        element: Option<String>,
    },
    Wait {
        until: BrowserWait,
        timeout_ms: Option<u32>,
    },
    Extract {
        element: Option<String>,
        selector: Option<String>,
    },
    Navigate {
        url: String,
    },
    Back,
    Forward,
    Reload,
    TabNew {
        url: Option<String>,
    },
    TabSwitch {
        index: u32,
    },
    TabClose {
        index: Option<u32>,
    },
}

impl BrowserStep {
    pub fn label(&self) -> String {
        match self {
            BrowserStep::Click { element } => format!("click {element}"),
            BrowserStep::DoubleClick { element } => format!("double_click {element}"),
            BrowserStep::Hover { element } => format!("hover {element}"),
            BrowserStep::Fill { element, .. } => format!("fill {element}"),
            BrowserStep::Type { element, .. } => match element {
                Some(element) => format!("type into {element}"),
                None => "type".to_owned(),
            },
            BrowserStep::Select { element, value } => format!("select {value:?} in {element}"),
            BrowserStep::Press { key } => format!("press {key}"),
            BrowserStep::Scroll {
                direction, element, ..
            } => {
                let direction = direction.name();
                match element {
                    Some(element) => format!("scroll {direction} at {element}"),
                    None => format!("scroll {direction}"),
                }
            }
            BrowserStep::Wait { until, .. } => match until {
                BrowserWait::Text(text) => format!("wait for text {text:?}"),
                BrowserWait::Selector(selector) => format!("wait for {selector}"),
                BrowserWait::ElementGone(element) => format!("wait for {element} to go away"),
                BrowserWait::Idle => "wait for idle".to_owned(),
                BrowserWait::Ms(ms) => format!("wait {ms} ms"),
            },
            BrowserStep::Extract { element, selector } => match (element, selector) {
                (Some(element), _) => format!("extract {element}"),
                (None, Some(selector)) => format!("extract {selector}"),
                (None, None) => "extract page".to_owned(),
            },
            BrowserStep::Navigate { url } => format!("navigate {url}"),
            BrowserStep::Back => "back".to_owned(),
            BrowserStep::Forward => "forward".to_owned(),
            BrowserStep::Reload => "reload".to_owned(),
            BrowserStep::TabNew { .. } => "tab_new".to_owned(),
            BrowserStep::TabSwitch { index } => format!("tab_switch {index}"),
            BrowserStep::TabClose { index } => match index {
                Some(index) => format!("tab_close {index}"),
                None => "tab_close".to_owned(),
            },
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum BrowserWait {
    Text(String),
    Selector(String),
    ElementGone(String),
    Idle,
    Ms(u32),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum FlowCommand {
    Save {
        name: String,
        steps: Vec<BrowserStep>,
        params: BTreeMap<String, String>,
    },
    Run {
        name: String,
        params: BTreeMap<String, String>,
    },
    List,
    Delete {
        name: String,
    },
}

impl FlowCommand {
    pub fn label(&self) -> String {
        match self {
            FlowCommand::Save { name, steps, .. } => {
                format!("save flow {name:?} ({} steps)", steps.len())
            }
            FlowCommand::Run { name, .. } => format!("run flow {name:?}"),
            FlowCommand::List => "list flows".to_owned(),
            FlowCommand::Delete { name } => format!("delete flow {name:?}"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PageRequest {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<String>,
    pub timeout_ms: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PageToolCall {
    pub name: String,
    pub input: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PromptKind {
    Trust,
    Permission,
    #[serde(rename = "login")]
    Auth,
    Question,
}

impl PromptKind {
    pub const ALL: [Self; 4] = [Self::Trust, Self::Permission, Self::Auth, Self::Question];

    pub fn all() -> Vec<Self> {
        Self::ALL.to_vec()
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Trust => "workspace trust",
            Self::Permission => "permission/approval",
            Self::Auth => "login/authentication",
            Self::Question => "question/input",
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
    RenderUi(UiComponent),
    PublishImage {
        path: String,
        prompt: Option<String>,
    },
    Capture(ImageFormat),
    BrowserSnapshot {
        diff: bool,
    },
    BrowserAct(Vec<BrowserStep>),
    BrowserFlow(FlowCommand),
    BrowserFetch(PageRequest),
    BrowserNetwork {
        filter: Option<String>,
        id: Option<u32>,
    },
    PageTools(Option<PageToolCall>),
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum WorkTaskStatus {
    Backlog,
    InProgress,
    Review,
    Done,
}

impl WorkTaskStatus {
    pub const ALL: [Self; 4] = [Self::Backlog, Self::InProgress, Self::Review, Self::Done];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Backlog => "backlog",
            Self::InProgress => "in_progress",
            Self::Review => "review",
            Self::Done => "done",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Self::ALL
            .into_iter()
            .find(|status| status.as_str() == value.trim())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum WorkTaskPriority {
    Low,
    Medium,
    High,
}

impl WorkTaskPriority {
    pub const ALL: [Self; 3] = [Self::Low, Self::Medium, Self::High];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Self::ALL
            .into_iter()
            .find(|priority| priority.as_str() == value.trim())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkTaskSpec {
    pub title: String,
    pub description: String,
    pub status: WorkTaskStatus,
    pub priority: WorkTaskPriority,
    pub bot: Option<BotId>,
    pub worker: Option<SessionId>,
    pub worker_name: Option<String>,
}

pub fn present<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkTaskPatch {
    pub title: Option<String>,
    pub description: Option<String>,
    pub status: Option<WorkTaskStatus>,
    pub priority: Option<WorkTaskPriority>,
    pub bot: Option<Option<BotId>>,
    pub worker: Option<Option<SessionId>>,
    pub worker_name: Option<Option<String>>,
}

impl WorkTaskPatch {
    pub fn apply(self, mut spec: WorkTaskSpec) -> WorkTaskSpec {
        if let Some(title) = self.title {
            spec.title = title;
        }
        if let Some(description) = self.description {
            spec.description = description;
        }
        if let Some(status) = self.status {
            spec.status = status;
        }
        if let Some(priority) = self.priority {
            spec.priority = priority;
        }
        if let Some(bot) = self.bot {
            spec.bot = bot;
        }
        if let Some(worker) = self.worker {
            spec.worker = worker;
            spec.worker_name = None;
        }
        if let Some(worker_name) = self.worker_name {
            spec.worker_name = worker_name;
        }
        spec
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkTask {
    pub id: u64,
    pub spec: WorkTaskSpec,
    pub position: i64,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum Outcome {
    Text(String),
    Image {
        #[serde(with = "serde_bytes")]
        png: Vec<u8>,
    },
    Failed(String),
    Picture {
        format: ImageFormat,
        #[serde(with = "serde_bytes")]
        data: Vec<u8>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum BotsRequest {
    List,
    Providers,
    Create(BotSpec),
    Update {
        bot: BotId,
        spec: BotSpec,
    },
    Delete(BotId),
    History(BotId),
    Memory(BotId),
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
    ListPeers,
    ReceivePeerMessage {
        bot: BotId,
        from_place: String,
        from_bot: BotId,
        from_name: String,
        from_avatar: Option<Avatar>,
        message: String,
    },
    MessagePeerBot {
        target: String,
        from_place: String,
        from_bot: Option<BotId>,
        from_name: String,
        from_avatar: Option<Avatar>,
        message: String,
    },
    CreateWorker {
        bot: BotId,
        name: String,
        cwd: Option<String>,
        command: Vec<String>,
    },
    Refresh(BotId),
    ListWorkTasks,
    CreateWorkTask(WorkTaskSpec),
    UpdateWorkTask {
        task: u64,
        patch: WorkTaskPatch,
    },
    MoveWorkTask {
        task: u64,
        status: WorkTaskStatus,
        index: u32,
    },
    DeleteWorkTask(u64),
    Send {
        bot: BotId,
        text: String,
        #[serde(default)]
        images: Vec<BotImage>,
        #[serde(default)]
        videos: Vec<BotVideo>,
        #[serde(default)]
        files: Vec<BotFile>,
        #[serde(default)]
        reply_to: Option<u64>,
    },
    Subscribe(BotId),
    Stop(BotId),
    Watch,
    Attachment {
        bot: BotId,
        id: String,
    },
    Settings,
    SetSettings(BotSettings),
    SessionOptions(BotId),
    SetModel {
        bot: BotId,
        model: String,
    },
    SetEffort {
        bot: BotId,
        effort: String,
    },
    Queue {
        bot: BotId,
        text: String,
        #[serde(default)]
        images: Vec<BotImage>,
        #[serde(default)]
        videos: Vec<BotVideo>,
        #[serde(default)]
        files: Vec<BotFile>,
        #[serde(default)]
        reply_to: Option<u64>,
    },
    Unqueue {
        bot: BotId,
        id: u64,
    },
    Steer {
        bot: BotId,
        text: String,
        #[serde(default)]
        images: Vec<BotImage>,
        #[serde(default)]
        videos: Vec<BotVideo>,
        #[serde(default)]
        files: Vec<BotFile>,
        #[serde(default)]
        reply_to: Option<u64>,
    },
    SteerQueued {
        bot: BotId,
        id: u64,
    },
    EditMessage {
        bot: BotId,
        message_id: u64,
        text: String,
    },
    Clear(BotId),
    ListCustomComponents,
    SaveCustomComponent {
        spec: CustomComponentSpec,
        base_updated_at_ms: Option<u64>,
    },
    DeleteCustomComponent(String),
    SetCustomComponentEnabled {
        slug: String,
        enabled: bool,
    },
    Gallery(BotId),
    RateGeneration {
        bot: BotId,
        id: u64,
        feedback: Option<Feedback>,
    },
    DeleteGeneration {
        bot: BotId,
        id: u64,
    },
    BeginUpload {
        bot: BotId,
        kind: AttachmentKind,
        size: u64,
    },
    UploadChunk {
        bot: BotId,
        upload: String,
        offset: u64,
        #[serde(with = "bytes_or_base64")]
        data: Vec<u8>,
    },
    AttachmentRange {
        bot: BotId,
        id: String,
        offset: u64,
        length: u64,
    },
    DiscardUploads {
        bot: BotId,
        uploads: Vec<String>,
    },
    Organization,
    CreateFolder {
        name: String,
    },
    RenameFolder {
        folder: FolderId,
        name: String,
    },
    DeleteFolder(FolderId),
    MoveBot {
        bot: BotId,
        folder: Option<FolderId>,
    },
    CreateGroup(GroupSpec),
    UpdateGroup {
        group: GroupId,
        spec: GroupSpec,
    },
    DeleteGroup(GroupId),
    MoveGroup {
        group: GroupId,
        folder: Option<FolderId>,
    },
    GroupHistory(GroupId),
    SendGroup {
        group: GroupId,
        text: String,
        #[serde(default)]
        reply_to: Option<u64>,
    },
    SubscribeGroup {
        group: GroupId,
        bot: BotId,
    },
    StopGroup(GroupId),
    ClearGroup(GroupId),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum BotsResponse {
    Bots(Vec<ListedBot>),
    Providers(Vec<Provider>),
    Bot(Bot),
    Accepted,
    History {
        messages: Vec<ChatMessage>,
        replying: Option<Vec<Part>>,
        queue: Vec<QueuedMessage>,
        side: Vec<QueuedMessage>,
    },
    Memory(Vec<String>),
    Acted(Outcome),
    Tasks(Vec<ScheduledTask>),
    Task(ScheduledTask),
    Error(BotsError),
    PeerBots(Vec<PeerBot>),
    PeerBotDelivered {
        place: String,
        bot: BotId,
        name: String,
    },
    Worker(SessionInfo),
    WorkTasks(Vec<WorkTask>),
    WorkTask(WorkTask),
    Idle,
    Attachment {
        mime_type: String,
        #[serde(default)]
        name: Option<String>,
        #[serde(with = "bytes_or_base64")]
        data: Vec<u8>,
    },
    Settings(BotSettings),
    SessionOptions(SessionOptions),
    CustomComponents(Vec<CustomComponent>),
    CustomComponent(CustomComponent),
    Gallery(Vec<ImageGeneration>),
    Upload(String),
    AttachmentRange {
        mime_type: String,
        size: u64,
        #[serde(with = "bytes_or_base64")]
        data: Vec<u8>,
    },
    Organization {
        folders: Vec<Folder>,
        groups: Vec<ListedGroup>,
    },
    Folder(Folder),
    Group(Group),
    GroupHistory {
        messages: Vec<ChatMessage>,
        replying: Vec<BotId>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum BotNotificationKind {
    Finished { snippet: Option<String> },
    Failed { error: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum BotEvent {
    Text(String),
    Reasoning(String),
    ToolStarted {
        call: u64,
        action: Action,
    },
    ToolEnded {
        call: u64,
        outcome: Outcome,
    },
    Finished,
    Failed(String),
    Report {
        bot: BotId,
        message: ChatMessage,
    },
    Ui(UiComponent),
    Message {
        bot: BotId,
        message: ChatMessage,
    },
    Turn {
        bot: BotId,
        replying: bool,
    },
    Queue {
        bot: BotId,
        queue: Vec<QueuedMessage>,
    },
    Rewound {
        bot: BotId,
        from_id: u64,
    },
    CustomComponentsChanged,
    Generation(ImageGeneration),
    Generated {
        bot: BotId,
        generation: ImageGeneration,
    },
    GenerationRemoved {
        bot: BotId,
        id: u64,
    },
    Side {
        bot: BotId,
        pending: Vec<QueuedMessage>,
    },
    Notified {
        bot: BotId,
        kind: BotNotificationKind,
    },
    OrganizationChanged,
    GroupMessage {
        group: GroupId,
        message: ChatMessage,
    },
    GroupTurn {
        group: GroupId,
        bot: BotId,
        replying: bool,
    },
    GroupCleared(GroupId),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum BotsError {
    NotFound(BotId),
    UnknownProvider(String),
    Unusable { provider: String, reason: String },
    Agent(String),
    Refused(String),
    Storage(String),
    Busy(BotId),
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
    fn avatar_eyes_roundtrip_through_postcard() {
        for eyes in [None, Some("wink".to_owned())] {
            let spec = BotSpec {
                name: "Pip".to_owned(),
                avatar: Avatar {
                    shape: "petal".to_owned(),
                    color: "#ff6a1a".to_owned(),
                    eyes: eyes.clone(),
                },
                provider: "demo".to_owned(),
                model: None,
                effort: None,
                soul: String::new(),
                instructions: String::new(),
                workspace: None,
                extra_args: String::new(),
            };
            let decoded: BotSpec =
                postcard::from_bytes(&postcard::to_stdvec(&spec).unwrap()).unwrap();
            assert_eq!(decoded, spec);
        }
    }

    #[test]
    fn postcard_discriminants_stay_stable() {
        assert_eq!(postcard::to_stdvec(&BotsRequest::List).unwrap(), vec![0]);
        assert_eq!(
            postcard::to_stdvec(&BotsRequest::ListPeers).unwrap(),
            vec![17]
        );
        assert_eq!(postcard::to_stdvec(&Role::User).unwrap(), vec![0]);
        assert_eq!(postcard::to_stdvec(&Role::Compaction).unwrap(), vec![3]);
        assert_eq!(postcard::to_stdvec(&Role::Clear).unwrap(), vec![6]);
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
        assert_eq!(postcard::to_stdvec(&Action::Bots).unwrap(), vec![13]);
        let agent = SessionId(1);
        assert_eq!(
            postcard::to_stdvec(&Action::RenameAgent {
                agent,
                name: String::new(),
            })
            .unwrap()[0],
            16
        );
        assert_eq!(
            postcard::to_stdvec(&Action::AgentPrompt { agent }).unwrap()[0],
            17
        );
        assert_eq!(
            postcard::to_stdvec(&Action::SendKeys {
                agent,
                keys: vec![Key::Enter, Key::CtrlC],
            })
            .unwrap(),
            vec![18, 1, 2, 0, 12]
        );

        let incoming = BotsRequest::ReceivePeerMessage {
            bot: BotId(2),
            from_place: "mac".to_owned(),
            from_bot: BotId(1),
            from_name: "Alpha".to_owned(),
            from_avatar: Some(Avatar {
                shape: "bolt".to_owned(),
                color: "#22aa88".to_owned(),
                eyes: None,
            }),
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

        let create_worker = BotsRequest::CreateWorker {
            bot: BotId(1),
            name: "builder".to_owned(),
            cwd: Some("/tmp".to_owned()),
            command: vec!["cat".to_owned()],
        };
        let encoded = postcard::to_stdvec(&create_worker).unwrap();
        assert_eq!(encoded[0], 20);
        let decoded: BotsRequest = postcard::from_bytes(&encoded).unwrap();
        assert_eq!(decoded, create_worker);

        for request in [
            BotsRequest::Refresh(BotId(1)),
            BotsRequest::Act {
                key: "k".to_owned(),
                action: Action::Agents,
            },
        ] {
            let encoded = postcard::to_stdvec(&request).unwrap();
            let decoded: BotsRequest = postcard::from_bytes(&encoded).unwrap();
            assert_eq!(decoded, request);
        }

        let generation = ImageGeneration {
            id: 7,
            prompt: "a red apple".to_owned(),
            revised_prompt: None,
            tool: "image tool".to_owned(),
            status: GenerationStatus::Done,
            image: Some(GeneratedImage {
                attachment_id: "1-0-image.png".to_owned(),
                mime_type: "image/png".to_owned(),
                size: 68,
                width: 1,
                height: 2,
            }),
            feedback: Some(Feedback::Good),
            started_at_ms: 1,
            finished_at_ms: Some(2),
        };
        for (encoded, tag) in [
            (
                postcard::to_stdvec(&Part::Generation(generation.clone())).unwrap(),
                7,
            ),
            (
                postcard::to_stdvec(&Action::PublishImage {
                    path: "/tmp/a.png".to_owned(),
                    prompt: None,
                })
                .unwrap(),
                20,
            ),
            (
                postcard::to_stdvec(&BotsRequest::Gallery(BotId(1))).unwrap(),
                47,
            ),
            (
                postcard::to_stdvec(&BotsRequest::DeleteGeneration {
                    bot: BotId(1),
                    id: 7,
                })
                .unwrap(),
                49,
            ),
            (
                postcard::to_stdvec(&BotsResponse::Gallery(Vec::new())).unwrap(),
                21,
            ),
            (
                postcard::to_stdvec(&BotEvent::Generation(generation.clone())).unwrap(),
                13,
            ),
            (
                postcard::to_stdvec(&BotEvent::GenerationRemoved {
                    bot: BotId(1),
                    id: 7,
                })
                .unwrap(),
                15,
            ),
        ] {
            assert_eq!(encoded[0], tag);
        }
        let watched = BotEvent::Generated {
            bot: BotId(3),
            generation,
        };
        let decoded: BotEvent =
            postcard::from_bytes(&postcard::to_stdvec(&watched).unwrap()).unwrap();
        assert_eq!(decoded, watched);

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
                eyes: None,
            },
            provider: "demo".to_owned(),
            model: Some("m1".to_owned()),
            effort: Some("high".to_owned()),
            soul: "concise".to_owned(),
            instructions: "custom instructions".to_owned(),
            workspace: Some("/home/alice/repo".to_owned()),
            extra_args: "--model glm-5 --settings '{\"a\":1}'".to_owned(),
        };
        let create = BotsRequest::Create(spec.clone());
        let encoded = postcard::to_stdvec(&create).unwrap();
        assert_eq!(encoded[0], 2);
        let decoded: BotsRequest = postcard::from_bytes(&encoded).unwrap();
        assert_eq!(decoded, create);

        let close_agent = Action::CloseAgent {
            agent: SessionId(4),
            tree: true,
        };
        let encoded = postcard::to_stdvec(&close_agent).unwrap();
        assert_eq!(encoded[0], 15);
        let decoded: Action = postcard::from_bytes(&encoded).unwrap();
        assert_eq!(decoded, close_agent);
    }

    #[test]
    fn session_option_requests_and_responses_are_appended_after_the_existing_ones() {
        let set_model = BotsRequest::SetModel {
            bot: BotId(1),
            model: "m2".to_owned(),
        };
        let encoded = postcard::to_stdvec(&set_model).unwrap();
        assert_eq!(encoded[0], 35);
        assert_eq!(
            postcard::from_bytes::<BotsRequest>(&encoded).unwrap(),
            set_model
        );
        assert_eq!(
            postcard::to_stdvec(&BotsRequest::SessionOptions(BotId(1))).unwrap()[0],
            34
        );
        let options = BotsResponse::SessionOptions(SessionOptions {
            models: vec![Model {
                id: "m1".to_owned(),
                name: "M1".to_owned(),
                description: Some("fast".to_owned()),
            }],
            model: Some("m1".to_owned()),
            efforts: vec![Effort {
                id: "high".to_owned(),
                name: "High".to_owned(),
                description: None,
            }],
            effort: None,
        });
        let encoded = postcard::to_stdvec(&options).unwrap();
        assert_eq!(encoded[0], 18);
        assert_eq!(
            postcard::from_bytes::<BotsResponse>(&encoded).unwrap(),
            options
        );
    }

    #[test]
    fn work_task_requests_and_responses_are_appended_after_the_existing_ones() {
        assert_eq!(
            postcard::to_stdvec(&BotsRequest::Refresh(BotId(1))).unwrap()[0],
            21
        );
        let spec = WorkTaskSpec {
            title: "Ship the board".to_owned(),
            description: "Kanban".to_owned(),
            status: WorkTaskStatus::Review,
            priority: WorkTaskPriority::High,
            bot: Some(BotId(2)),
            worker: Some(SessionId(9)),
            worker_name: Some("builder".to_owned()),
        };
        let requests = [
            (BotsRequest::ListWorkTasks, 22),
            (BotsRequest::CreateWorkTask(spec.clone()), 23),
            (
                BotsRequest::UpdateWorkTask {
                    task: 1,
                    patch: WorkTaskPatch {
                        title: Some("Renamed".to_owned()),
                        worker: Some(None),
                        ..WorkTaskPatch::default()
                    },
                },
                24,
            ),
            (
                BotsRequest::MoveWorkTask {
                    task: 1,
                    status: WorkTaskStatus::Done,
                    index: 0,
                },
                25,
            ),
            (BotsRequest::DeleteWorkTask(1), 26),
        ];
        for (request, index) in requests {
            let encoded = postcard::to_stdvec(&request).unwrap();
            assert_eq!(encoded[0], index, "{request:?}");
            let decoded: BotsRequest = postcard::from_bytes(&encoded).unwrap();
            assert_eq!(decoded, request);
        }
        assert_eq!(
            postcard::to_stdvec(&BotsResponse::Accepted).unwrap(),
            vec![3]
        );
        let task = WorkTask {
            id: 1,
            spec,
            position: 3,
            created_at_ms: 10,
            updated_at_ms: 20,
        };
        for (response, index) in [
            (BotsResponse::WorkTasks(vec![task.clone()]), 13),
            (BotsResponse::WorkTask(task), 14),
        ] {
            let encoded = postcard::to_stdvec(&response).unwrap();
            assert_eq!(encoded[0], index);
            let decoded: BotsResponse = postcard::from_bytes(&encoded).unwrap();
            assert_eq!(decoded, response);
        }
    }

    #[test]
    fn chat_requests_events_and_ui_parts_are_appended_after_the_work_tasks() {
        let requests = [
            (
                BotsRequest::Send {
                    bot: BotId(1),
                    text: "hi".to_owned(),
                    images: Vec::new(),
                    videos: Vec::new(),
                    files: vec![BotFile {
                        mime_type: "text/plain".to_owned(),
                        name: Some("a.txt".to_owned()),
                        data: b"a".to_vec(),
                        upload: None,
                    }],
                    reply_to: None,
                },
                27,
            ),
            (BotsRequest::Subscribe(BotId(1)), 28),
            (BotsRequest::Stop(BotId(1)), 29),
            (BotsRequest::Watch, 30),
            (
                BotsRequest::Attachment {
                    bot: BotId(1),
                    id: "1-0-shot.png".to_owned(),
                },
                31,
            ),
            (BotsRequest::Settings, 32),
            (
                BotsRequest::SetSettings(BotSettings {
                    generative_ui: false,
                }),
                33,
            ),
        ];
        for (request, index) in requests {
            let encoded = postcard::to_stdvec(&request).unwrap();
            assert_eq!(encoded[0], index, "{request:?}");
            assert_eq!(
                postcard::from_bytes::<BotsRequest>(&encoded).unwrap(),
                request
            );
        }
        for (response, index) in [
            (BotsResponse::Idle, 15),
            (BotsResponse::Settings(BotSettings::default()), 17),
        ] {
            let encoded = postcard::to_stdvec(&response).unwrap();
            assert_eq!(encoded[0], index);
            assert_eq!(
                postcard::from_bytes::<BotsResponse>(&encoded).unwrap(),
                response
            );
        }
        assert!(BotSettings::default().generative_ui);
        let component = UiComponent::Carousel {
            title: Some("Evidence".to_owned()),
            items: vec![UiMedia {
                kind: MediaKind::Video,
                source: MediaSource::Attachment {
                    id: "1-0-run.mp4".to_owned(),
                    mime_type: "video/mp4".to_owned(),
                    size: 9,
                },
                alt: "run".to_owned(),
                title: None,
                caption: Some("after".to_owned()),
            }],
        };
        let part = Part::Ui(component.clone());
        let encoded = postcard::to_stdvec(&part).unwrap();
        assert_eq!(encoded[0], 6);
        assert_eq!(postcard::from_bytes::<Part>(&encoded).unwrap(), part);
        let action = Action::RenderUi(component.clone());
        assert_eq!(postcard::to_stdvec(&action).unwrap()[0], 19);
        let event = BotEvent::Ui(component);
        let encoded = postcard::to_stdvec(&event).unwrap();
        assert_eq!(postcard::from_bytes::<BotEvent>(&encoded).unwrap(), event);
        let peer = Role::PeerBot {
            place: "vps".to_owned(),
            bot: BotId(3),
            name: "Kinal".to_owned(),
            avatar: Some(Avatar {
                shape: "mug".to_owned(),
                color: "#ff6a1a".to_owned(),
                eyes: None,
            }),
        };
        let encoded = postcard::to_stdvec(&peer).unwrap();
        assert_eq!(postcard::from_bytes::<Role>(&encoded).unwrap(), peer);
    }

    #[test]
    fn queue_and_steer_requests_and_live_chat_events_are_appended_after_the_session_options() {
        let requests = [
            (
                BotsRequest::Queue {
                    bot: BotId(1),
                    text: "next".to_owned(),
                    images: Vec::new(),
                    videos: Vec::new(),
                    files: Vec::new(),
                    reply_to: None,
                },
                37,
            ),
            (
                BotsRequest::Unqueue {
                    bot: BotId(1),
                    id: 2,
                },
                38,
            ),
            (
                BotsRequest::Steer {
                    bot: BotId(1),
                    text: "instead".to_owned(),
                    images: Vec::new(),
                    videos: Vec::new(),
                    files: Vec::new(),
                    reply_to: None,
                },
                39,
            ),
            (
                BotsRequest::SteerQueued {
                    bot: BotId(1),
                    id: 2,
                },
                40,
            ),
        ];
        for (request, index) in requests {
            let encoded = postcard::to_stdvec(&request).unwrap();
            assert_eq!(encoded[0], index, "{request:?}");
            assert_eq!(
                postcard::from_bytes::<BotsRequest>(&encoded).unwrap(),
                request
            );
        }
        let queued = QueuedMessage {
            id: 2,
            text: "next".to_owned(),
            attachments: vec!["a.txt".to_owned()],
            queued_at_ms: 9,
        };
        let message = ChatMessage {
            id: 7,
            role: Role::User,
            parts: vec![Part::Text("hi".to_owned())],
            sent_at_ms: 1,
        };
        for (event, index) in [
            (
                BotEvent::Rewound {
                    bot: BotId(1),
                    from_id: 7,
                },
                11,
            ),
            (
                BotEvent::Message {
                    bot: BotId(1),
                    message,
                },
                8,
            ),
            (
                BotEvent::Turn {
                    bot: BotId(1),
                    replying: true,
                },
                9,
            ),
            (
                BotEvent::Queue {
                    bot: BotId(1),
                    queue: vec![queued.clone()],
                },
                10,
            ),
        ] {
            let encoded = postcard::to_stdvec(&event).unwrap();
            assert_eq!(encoded[0], index, "{event:?}");
            assert_eq!(postcard::from_bytes::<BotEvent>(&encoded).unwrap(), event);
        }
        let edit = BotsRequest::EditMessage {
            bot: BotId(1),
            message_id: 7,
            text: "fixed".to_owned(),
        };
        let encoded = postcard::to_stdvec(&edit).unwrap();
        assert_eq!(encoded[0], 41);
        assert_eq!(postcard::from_bytes::<BotsRequest>(&encoded).unwrap(), edit);
        let clear = BotsRequest::Clear(BotId(1));
        let encoded = postcard::to_stdvec(&clear).unwrap();
        assert_eq!(encoded[0], 42);
        assert_eq!(
            postcard::from_bytes::<BotsRequest>(&encoded).unwrap(),
            clear
        );
        let history = BotsResponse::History {
            messages: Vec::new(),
            replying: None,
            queue: vec![queued.clone()],
            side: vec![queued],
        };
        let encoded = postcard::to_stdvec(&history).unwrap();
        assert_eq!(
            postcard::from_bytes::<BotsResponse>(&encoded).unwrap(),
            history
        );
    }

    #[test]
    fn a_patch_changes_only_its_fields_and_a_new_worker_drops_the_old_name() {
        let spec = WorkTaskSpec {
            title: "Board".to_owned(),
            description: "columns".to_owned(),
            status: WorkTaskStatus::InProgress,
            priority: WorkTaskPriority::Low,
            bot: Some(BotId(1)),
            worker: Some(SessionId(4)),
            worker_name: Some("old".to_owned()),
        };
        let titled = WorkTaskPatch {
            title: Some("Kanban".to_owned()),
            ..WorkTaskPatch::default()
        }
        .apply(spec.clone());
        assert_eq!(
            titled,
            WorkTaskSpec {
                title: "Kanban".to_owned(),
                ..spec.clone()
            }
        );
        let unassigned = WorkTaskPatch {
            worker: Some(None),
            bot: Some(None),
            ..WorkTaskPatch::default()
        }
        .apply(spec);
        assert_eq!(
            (unassigned.worker, unassigned.worker_name, unassigned.bot),
            (None, None, None)
        );
    }

    #[test]
    fn work_task_status_and_priority_names_round_trip() {
        for status in WorkTaskStatus::ALL {
            assert_eq!(WorkTaskStatus::parse(status.as_str()), Some(status));
        }
        for priority in WorkTaskPriority::ALL {
            assert_eq!(WorkTaskPriority::parse(priority.as_str()), Some(priority));
        }
        assert_eq!(WorkTaskStatus::parse("doing"), None);
    }

    #[test]
    fn generative_ui_components_are_appended_after_the_callout() {
        let callout = UiComponent::Callout {
            tone: Tone::Info,
            title: "t".to_owned(),
            body: "b".to_owned(),
        };
        assert_eq!(postcard::to_stdvec(&callout).unwrap()[0], 5);
        let components = [
            UiComponent::Weather {
                forecast: UiWeather {
                    sky: UiSky::Rain,
                    place: "Oslo".to_owned(),
                    time: "Monday 15:32".to_owned(),
                    temperature: UiNumber(-2.5),
                    summary: "Light rain".to_owned(),
                    high: UiNumber(1.0),
                    low: UiNumber(-4.0),
                    precipitation: 80,
                    humidity: 91,
                    wind: UiNumber(14.0),
                    days: vec![UiWeatherDay {
                        day: "Mon".to_owned(),
                        name: "Monday".to_owned(),
                        condition: UiWeatherCondition::PartlyCloudy,
                        high: UiNumber(1.0),
                        low: UiNumber(-4.0),
                    }],
                    hours: vec![UiWeatherHour {
                        hour: 12,
                        temperature: UiNumber(0.5),
                        precipitation: 60,
                        wind: UiNumber(12.0),
                    }],
                },
            },
            UiComponent::PlacesMap {
                title: Some("Coffee".to_owned()),
                places: vec![UiPlace {
                    name: "Tim Wendelboe".to_owned(),
                    lat: UiNumber(59.9233),
                    lng: UiNumber(10.7564),
                    address: Some("Grüners gate 1".to_owned()),
                    category: Some("Cafe".to_owned()),
                    rating: Some(UiNumber(4.7)),
                    description: None,
                    url: Some("https://timwendelboe.no".to_owned()),
                    photo: Some(MediaSource::Attachment {
                        id: "1-0-cafe.jpg".to_owned(),
                        mime_type: "image/jpeg".to_owned(),
                        size: 4,
                    }),
                }],
            },
            UiComponent::Questionnaire {
                title: None,
                questions: vec![UiQuestion {
                    id: "scope".to_owned(),
                    question: "Which scope?".to_owned(),
                    select: UiSelect::Multiple,
                    options: vec![UiOption {
                        value: "api".to_owned(),
                        label: "API".to_owned(),
                        description: Some("Server only".to_owned()),
                    }],
                    other: true,
                }],
            },
            UiComponent::Chart {
                chart: UiChartKind::Bar,
                title: Some("Builds".to_owned()),
                labels: vec!["Mon".to_owned(), "Tue".to_owned()],
                series: vec![UiSeries {
                    label: "Minutes".to_owned(),
                    values: vec![UiNumber(3.5), UiNumber(2.25)],
                }],
            },
            UiComponent::Progress {
                title: Some("Release".to_owned()),
                steps: vec!["Build".to_owned(), "Ship".to_owned()],
                completed: 1,
            },
        ];
        for (offset, component) in components.into_iter().enumerate() {
            let encoded = postcard::to_stdvec(&component).unwrap();
            assert_eq!(usize::from(encoded[0]), 6 + offset, "{component:?}");
            assert_eq!(
                postcard::from_bytes::<UiComponent>(&encoded).unwrap(),
                component
            );
            let part = Part::Ui(component);
            let encoded = postcard::to_stdvec(&part).unwrap();
            assert_eq!(postcard::from_bytes::<Part>(&encoded).unwrap(), part);
        }
        let old = postcard::to_stdvec(&BotSettings {
            generative_ui: false,
        })
        .unwrap();
        assert_eq!(old, vec![0]);
    }

    #[test]
    fn custom_components_are_appended_after_every_earlier_variant() {
        let spec = CustomComponentSpec {
            slug: "deploy-status".to_owned(),
            name: "Deploy status".to_owned(),
            description: "One deploy".to_owned(),
            props: vec![ComponentProp {
                name: "service".to_owned(),
                kind: PropKind::Text,
                required: true,
                description: String::new(),
            }],
            template: r#"{"type":"text","text":"{{service}}"}"#.to_owned(),
            sample_data: r#"{"service":"api"}"#.to_owned(),
            enabled: true,
        };
        let component = CustomComponent {
            spec: spec.clone(),
            created_by_bot: Some(BotId(2)),
            created_at_ms: 1,
            updated_at_ms: 2,
        };
        for (request, index) in [
            (BotsRequest::ListCustomComponents, 43),
            (
                BotsRequest::SaveCustomComponent {
                    spec,
                    base_updated_at_ms: Some(2),
                },
                44,
            ),
            (
                BotsRequest::DeleteCustomComponent("deploy-status".to_owned()),
                45,
            ),
            (
                BotsRequest::SetCustomComponentEnabled {
                    slug: "deploy-status".to_owned(),
                    enabled: false,
                },
                46,
            ),
        ] {
            let encoded = postcard::to_stdvec(&request).unwrap();
            assert_eq!(encoded[0], index, "{request:?}");
            assert_eq!(
                postcard::from_bytes::<BotsRequest>(&encoded).unwrap(),
                request
            );
        }
        for (response, index) in [
            (BotsResponse::CustomComponents(vec![component.clone()]), 19),
            (BotsResponse::CustomComponent(component), 20),
        ] {
            let encoded = postcard::to_stdvec(&response).unwrap();
            assert_eq!(encoded[0], index, "{response:?}");
            assert_eq!(
                postcard::from_bytes::<BotsResponse>(&encoded).unwrap(),
                response
            );
        }
        let event = postcard::to_stdvec(&BotEvent::CustomComponentsChanged).unwrap();
        assert_eq!(event, vec![12]);
        let custom = UiComponent::Custom {
            slug: "deploy-status".to_owned(),
            name: "Deploy status".to_owned(),
            format: 1,
            template: "{}".to_owned(),
            data: "{}".to_owned(),
        };
        let encoded = postcard::to_stdvec(&custom).unwrap();
        assert_eq!(encoded[0], 11);
        assert_eq!(
            postcard::from_bytes::<UiComponent>(&encoded).unwrap(),
            custom
        );
        for kind in PropKind::ALL {
            assert_eq!(PropKind::parse(kind.as_str()), Some(kind));
        }
        let widget = UiComponent::Widget {
            slug: "pickleball".to_owned(),
            title: "Pickleball".to_owned(),
            size: Some(WidgetSize::Medium),
        };
        let encoded = postcard::to_stdvec(&widget).unwrap();
        assert_eq!(encoded[0], 12);
        assert_eq!(
            postcard::from_bytes::<UiComponent>(&encoded).unwrap(),
            widget
        );
        assert_eq!(Bots::VERSION, 28);
    }

    #[test]
    fn owner_notifications_append_a_live_event() {
        let event = BotEvent::Notified {
            bot: BotId(1),
            kind: BotNotificationKind::Finished {
                snippet: Some("PR opened".to_owned()),
            },
        };
        let encoded = postcard::to_stdvec(&event).unwrap();
        assert_eq!(encoded[0], 17);
        assert_eq!(postcard::from_bytes::<BotEvent>(&encoded).unwrap(), event);
    }

    #[test]
    fn ui_options_are_appended_after_the_widget() {
        let options = UiComponent::UiOptions {
            title: Some("Sidebar".to_owned()),
            prompt: Some("Pick a direction".to_owned()),
            options: vec![
                UiDesignOption {
                    id: "option-a".to_owned(),
                    title: "Compact".to_owned(),
                    description: Some("Dense rows".to_owned()),
                    preview: UiOptionPreview::Html {
                        html: r#"<div class="flex gap-2">A</div>"#.to_owned(),
                        height: Some(240),
                    },
                },
                UiDesignOption {
                    id: "option-b".to_owned(),
                    title: "Airy".to_owned(),
                    description: None,
                    preview: UiOptionPreview::Image {
                        media: UiMedia {
                            kind: MediaKind::Image,
                            source: MediaSource::Attachment {
                                id: "1-0-b.png".to_owned(),
                                mime_type: "image/png".to_owned(),
                                size: 4,
                            },
                            alt: "Airy sidebar".to_owned(),
                            title: None,
                            caption: None,
                        },
                    },
                },
            ],
        };
        let encoded = postcard::to_stdvec(&options).unwrap();
        assert_eq!(encoded[0], 13);
        assert_eq!(
            postcard::from_bytes::<UiComponent>(&encoded).unwrap(),
            options
        );
        let part = Part::Ui(options);
        let encoded = postcard::to_stdvec(&part).unwrap();
        assert_eq!(postcard::from_bytes::<Part>(&encoded).unwrap(), part);
        assert_eq!(Bots::VERSION, 28);
    }

    #[test]
    fn side_replies_append_a_role_and_a_live_event() {
        for (role, index) in [(Role::SideAsk, 7), (Role::SideReply, 8)] {
            let encoded = postcard::to_stdvec(&role).unwrap();
            assert_eq!(encoded[0], index);
            assert_eq!(postcard::from_bytes::<Role>(&encoded).unwrap(), role);
        }
        let event = BotEvent::Side {
            bot: BotId(1),
            pending: vec![QueuedMessage {
                id: 3,
                text: "how is it going?".to_owned(),
                attachments: Vec::new(),
                queued_at_ms: 4,
            }],
        };
        let encoded = postcard::to_stdvec(&event).unwrap();
        assert_eq!(encoded[0], 16);
        assert_eq!(postcard::from_bytes::<BotEvent>(&encoded).unwrap(), event);
    }

    #[test]
    fn browser_actions_pictures_and_computer_moves_are_appended() {
        for (action, index) in [
            (Action::Capture(ImageFormat::Jpeg), 21),
            (Action::BrowserSnapshot { diff: true }, 22),
            (
                Action::BrowserAct(vec![
                    BrowserStep::Fill {
                        element: "e2".to_owned(),
                        value: "a@b.c".to_owned(),
                    },
                    BrowserStep::Wait {
                        until: BrowserWait::ElementGone("e3".to_owned()),
                        timeout_ms: Some(500),
                    },
                    BrowserStep::TabClose { index: None },
                ]),
                23,
            ),
        ] {
            let encoded = postcard::to_stdvec(&action).unwrap();
            assert_eq!(encoded[0], index, "{action:?}");
            assert_eq!(postcard::from_bytes::<Action>(&encoded).unwrap(), action);
        }
        let picture = Outcome::Picture {
            format: ImageFormat::Png,
            data: vec![1, 2],
        };
        let encoded = postcard::to_stdvec(&picture).unwrap();
        assert_eq!(encoded[0], 3);
        assert_eq!(postcard::from_bytes::<Outcome>(&encoded).unwrap(), picture);
        for (computer, index) in [
            (Computer::DoubleClick { x: 1, y: 2 }, 5),
            (Computer::RightClick { x: 1, y: 2 }, 6),
            (
                Computer::Drag {
                    start_x: 1,
                    start_y: 2,
                    x: 3,
                    y: 4,
                },
                7,
            ),
            (Computer::Wait { ms: 300 }, 8),
        ] {
            let encoded = postcard::to_stdvec(&computer).unwrap();
            assert_eq!(encoded[0], index, "{computer:?}");
            assert_eq!(
                postcard::from_bytes::<Computer>(&encoded).unwrap(),
                computer
            );
        }
        assert_eq!(ImageFormat::default().mime_type(), "image/jpeg");
    }

    #[test]
    fn chunked_transfers_and_stored_images_are_appended() {
        for (request, index) in [
            (
                BotsRequest::BeginUpload {
                    bot: BotId(1),
                    kind: AttachmentKind::Video,
                    size: 20 * 1024 * 1024,
                },
                50,
            ),
            (
                BotsRequest::UploadChunk {
                    bot: BotId(1),
                    upload: "u1".to_owned(),
                    offset: 4,
                    data: vec![1, 2],
                },
                51,
            ),
            (
                BotsRequest::AttachmentRange {
                    bot: BotId(1),
                    id: "1-0-clip.mp4".to_owned(),
                    offset: 0,
                    length: 4,
                },
                52,
            ),
            (
                BotsRequest::DiscardUploads {
                    bot: BotId(1),
                    uploads: vec!["u1".to_owned()],
                },
                53,
            ),
        ] {
            let encoded = postcard::to_stdvec(&request).unwrap();
            assert_eq!(encoded[0], index, "{request:?}");
            assert_eq!(
                postcard::from_bytes::<BotsRequest>(&encoded).unwrap(),
                request
            );
        }
        for (response, index) in [
            (BotsResponse::Upload("u1".to_owned()), 22),
            (
                BotsResponse::AttachmentRange {
                    mime_type: "video/mp4".to_owned(),
                    size: 9,
                    data: vec![3],
                },
                23,
            ),
        ] {
            let encoded = postcard::to_stdvec(&response).unwrap();
            assert_eq!(encoded[0], index, "{response:?}");
            assert_eq!(
                postcard::from_bytes::<BotsResponse>(&encoded).unwrap(),
                response
            );
        }
        let stored = Part::StoredImage {
            mime_type: "image/png".to_owned(),
            name: None,
            size: 3,
            attachment_id: "1-0-shot.png".to_owned(),
        };
        assert_eq!(postcard::to_stdvec(&stored).unwrap()[0], 8);
        const { assert!(MAX_TRANSFER_CHUNK_BYTES * 3 < crate::MAX_FRAME_LENGTH) };
    }

    #[test]
    fn flows_fetch_network_page_tools_and_webp_are_appended() {
        let params = BTreeMap::from([("query".to_owned(), "rust".to_owned())]);
        for (action, index) in [
            (
                Action::BrowserFlow(FlowCommand::Save {
                    name: "search".to_owned(),
                    steps: vec![BrowserStep::Fill {
                        element: "e2".to_owned(),
                        value: "{{query}}".to_owned(),
                    }],
                    params: params.clone(),
                }),
                24,
            ),
            (
                Action::BrowserFetch(PageRequest {
                    method: "POST".to_owned(),
                    url: "https://example.com/api".to_owned(),
                    headers: vec![("content-type".to_owned(), "application/json".to_owned())],
                    body: Some("{}".to_owned()),
                    timeout_ms: Some(500),
                }),
                25,
            ),
            (
                Action::BrowserNetwork {
                    filter: Some("graphql".to_owned()),
                    id: None,
                },
                26,
            ),
            (
                Action::PageTools(Some(PageToolCall {
                    name: "search".to_owned(),
                    input: "{}".to_owned(),
                })),
                27,
            ),
        ] {
            let encoded = postcard::to_stdvec(&action).unwrap();
            assert_eq!(encoded[0], index, "{action:?}");
            assert_eq!(postcard::from_bytes::<Action>(&encoded).unwrap(), action);
        }
        for (command, index) in [
            (
                FlowCommand::Save {
                    name: "search".to_owned(),
                    steps: Vec::new(),
                    params: params.clone(),
                },
                0,
            ),
            (
                FlowCommand::Run {
                    name: "search".to_owned(),
                    params,
                },
                1,
            ),
            (FlowCommand::List, 2),
            (
                FlowCommand::Delete {
                    name: "search".to_owned(),
                },
                3,
            ),
        ] {
            assert_eq!(
                postcard::to_stdvec(&command).unwrap()[0],
                index,
                "{command:?}"
            );
        }
        assert_eq!(postcard::to_stdvec(&ImageFormat::Webp).unwrap(), [2]);
        assert_eq!(ImageFormat::Webp.mime_type(), "image/webp");
    }

    #[test]
    fn folders_and_groups_are_appended_after_every_earlier_variant() {
        let spec = GroupSpec {
            name: "Launch".to_owned(),
            members: vec![GroupMember {
                bot: BotId(1),
                reply_without_mention: true,
            }],
        };
        for (request, index) in [
            (BotsRequest::Organization, 54),
            (
                BotsRequest::CreateFolder {
                    name: "Ops".to_owned(),
                },
                55,
            ),
            (
                BotsRequest::RenameFolder {
                    folder: FolderId(1),
                    name: "Ops".to_owned(),
                },
                56,
            ),
            (BotsRequest::DeleteFolder(FolderId(1)), 57),
            (
                BotsRequest::MoveBot {
                    bot: BotId(1),
                    folder: Some(FolderId(2)),
                },
                58,
            ),
            (BotsRequest::CreateGroup(spec.clone()), 59),
            (
                BotsRequest::UpdateGroup {
                    group: GroupId(1),
                    spec: spec.clone(),
                },
                60,
            ),
            (BotsRequest::DeleteGroup(GroupId(1)), 61),
            (
                BotsRequest::MoveGroup {
                    group: GroupId(1),
                    folder: None,
                },
                62,
            ),
            (BotsRequest::GroupHistory(GroupId(1)), 63),
            (
                BotsRequest::SendGroup {
                    group: GroupId(1),
                    text: "hi".to_owned(),
                    reply_to: None,
                },
                64,
            ),
            (
                BotsRequest::SubscribeGroup {
                    group: GroupId(1),
                    bot: BotId(2),
                },
                65,
            ),
            (BotsRequest::StopGroup(GroupId(1)), 66),
            (BotsRequest::ClearGroup(GroupId(1)), 67),
        ] {
            let encoded = postcard::to_stdvec(&request).unwrap();
            assert_eq!(encoded[0], index, "{request:?}");
            assert_eq!(
                postcard::from_bytes::<BotsRequest>(&encoded).unwrap(),
                request
            );
        }
        let group = Group {
            id: GroupId(3),
            spec,
            folder: Some(FolderId(4)),
        };
        for (response, index) in [
            (
                BotsResponse::Organization {
                    folders: vec![Folder {
                        id: FolderId(4),
                        name: "Ops".to_owned(),
                    }],
                    groups: vec![ListedGroup {
                        group: group.clone(),
                        replying: vec![BotId(1)],
                    }],
                },
                24,
            ),
            (
                BotsResponse::Folder(Folder {
                    id: FolderId(4),
                    name: "Ops".to_owned(),
                }),
                25,
            ),
            (BotsResponse::Group(group), 26),
            (
                BotsResponse::GroupHistory {
                    messages: Vec::new(),
                    replying: vec![BotId(1)],
                },
                27,
            ),
        ] {
            let encoded = postcard::to_stdvec(&response).unwrap();
            assert_eq!(encoded[0], index, "{response:?}");
            assert_eq!(
                postcard::from_bytes::<BotsResponse>(&encoded).unwrap(),
                response
            );
        }
        let member = Role::Member {
            bot: BotId(1),
            name: "Ada".to_owned(),
            avatar: None,
        };
        for (role, index) in [(member.clone(), 9), (Role::Notice, 10)] {
            let encoded = postcard::to_stdvec(&role).unwrap();
            assert_eq!(encoded[0], index);
            assert_eq!(postcard::from_bytes::<Role>(&encoded).unwrap(), role);
        }
        for (event, index) in [
            (BotEvent::OrganizationChanged, 18),
            (
                BotEvent::GroupMessage {
                    group: GroupId(1),
                    message: ChatMessage {
                        id: 2,
                        role: member,
                        parts: vec![Part::Text("on it".to_owned())],
                        sent_at_ms: 3,
                    },
                },
                19,
            ),
            (
                BotEvent::GroupTurn {
                    group: GroupId(1),
                    bot: BotId(1),
                    replying: true,
                },
                20,
            ),
            (BotEvent::GroupCleared(GroupId(1)), 21),
        ] {
            let encoded = postcard::to_stdvec(&event).unwrap();
            assert_eq!(encoded[0], index, "{event:?}");
            assert_eq!(postcard::from_bytes::<BotEvent>(&encoded).unwrap(), event);
        }
    }
}
