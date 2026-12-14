use mango_protocol::bots::BotId;
use mango_protocol::session::SessionId;
use mango_protocol::{Family, FamilyId};
use serde::{Deserialize, Serialize};

pub enum Display {}

impl Family for Display {
    const ID: FamilyId = FamilyId::DISPLAY;
    const VERSION: u16 = 7;
    type Request = DisplayRequest;
    type Response = DisplayResponse;
    type Event = DisplayEvent;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Target {
    Owner,
    Agent(SessionId),
    Bot(BotId),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Point {
    pub x: u16,
    pub y: u16,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Click {
    pub at: Option<Point>,
    pub modifiers: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ScrollDirection {
    Up,
    Down,
    Left,
    Right,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum Action {
    Screenshot,
    LeftClick(Click),
    RightClick(Click),
    MiddleClick(Click),
    DoubleClick(Click),
    TripleClick(Click),
    LeftClickDrag {
        start: Point,
        end: Point,
        modifiers: Option<String>,
    },
    MouseMove(Point),
    LeftMouseDown,
    LeftMouseUp,
    CursorPosition,
    Scroll {
        direction: ScrollDirection,
        amount: u8,
        at: Option<Point>,
        modifiers: Option<String>,
    },
    Type(String),
    Key {
        combo: String,
        repeat: u8,
    },
    HoldKey {
        combo: String,
        duration_ms: u32,
    },
    Wait {
        duration_ms: u32,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct WatchId(pub u64);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct TabId(pub u64);

impl TabId {
    pub const FIRST_AGENT: Self = Self(1 << 48);

    pub fn next_agent(existing: impl IntoIterator<Item = Self>) -> Self {
        existing
            .into_iter()
            .filter(|tab| tab.0 >= Self::FIRST_AGENT.0)
            .map(|tab| Self(tab.0 + 1))
            .max_by_key(|tab| tab.0)
            .unwrap_or(Self::FIRST_AGENT)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum PointerButton {
    Left,
    Middle,
    Right,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum OwnerInput {
    PointerMove(Point),
    Button {
        button: PointerButton,
        pressed: bool,
    },
    Scroll(ScrollDirection),
    Key {
        keysym: u32,
        pressed: bool,
    },
    Text(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum DisplayRequest {
    Act {
        target: Target,
        action: Action,
    },
    OpenUrl {
        target: Target,
        url: String,
        profile: Option<String>,
    },
    Apps,
    LaunchApp {
        target: Target,
        app: String,
    },
    Close {
        target: Target,
    },
    CloseTab {
        target: Target,
        tab: TabId,
    },
    List,
    Doctor,
    Watch {
        target: Target,
        tab: Option<TabId>,
    },
    Control {
        watch: WatchId,
        take: bool,
    },
    Input {
        watch: WatchId,
        input: OwnerInput,
    },
    Browser {
        target: Target,
        tab: Option<TabId>,
    },
    Navigate {
        target: Target,
        tab: Option<TabId>,
        url: String,
    },
    Resize {
        target: Target,
        width: u16,
        height: u16,
    },
    Inputs {
        watch: WatchId,
        inputs: Vec<OwnerInput>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum DisplayResponse {
    Acted(ActionOutput),
    Opened,
    Apps(Vec<App>),
    Launched,
    Closed,
    Displays(Vec<DisplayInfo>),
    Doctor(DoctorReport),
    Watching(WatchId),
    Controlled,
    Released,
    Delivered,
    Resized { width: u16, height: u16 },
    Error(DisplayError),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum DisplayEvent {
    Frame(VideoFrame),
    Page(PageInfo),
    Ended,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PageInfo {
    pub title: String,
    pub url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VideoFrame {
    pub key: bool,
    #[serde(with = "serde_bytes")]
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum ActionOutput {
    Done,
    Screenshot(Screenshot),
    CursorPosition(Point),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Screenshot {
    pub width: u16,
    pub height: u16,
    #[serde(with = "serde_bytes")]
    pub png: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct App {
    pub id: String,
    pub name: String,
    pub icon: Option<String>,
    pub exec: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DisplayInfo {
    pub target: Target,
    pub surface: Surface,
    pub profiles: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub enum Surface {
    Xvfb { number: u32, slice: String },
    Chrome { pid: u32 },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DoctorReport {
    pub ready: bool,
    pub checks: Vec<DoctorCheck>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DoctorCheck {
    pub name: String,
    pub check: Check,
    pub fix: String,
}

impl DoctorCheck {
    pub fn new(name: &str, check: Check, fix: &str) -> Self {
        Self {
            name: name.to_owned(),
            check,
            fix: fix.to_owned(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum Check {
    Ok,
    Missing(String),
}

impl Check {
    pub fn from_result(result: Result<(), DisplayError>) -> Self {
        match result {
            Ok(()) => Self::Ok,
            Err(error) => Self::Missing(error.to_string()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, thiserror::Error)]
pub enum DisplayError {
    #[error("display stack unavailable: {0}")]
    Unavailable(String),
    #[error("no open display for {0:?}")]
    NotOpen(Target),
    #[error("profile {profile} is held by the display of {holder:?}")]
    ProfileHeld { profile: String, holder: Target },
    #[error("invalid profile name {0:?}: use 1 to 64 letters, digits, '-' or '_'")]
    InvalidProfile(String),
    #[error("invalid action: {0}")]
    InvalidAction(String),
    #[error("unknown key {0:?}")]
    UnknownKey(String),
    #[error("the text holds a character no keyboard mapping can produce")]
    UnmappableText,
    #[error("unknown app {0:?}")]
    UnknownApp(String),
    #[error("chrome failed to start: {0}")]
    ChromeFailed(String),
    #[error("no watch {0:?}")]
    UnknownWatch(WatchId),
    #[error("control is held by watch {0:?}")]
    ControlHeld(WatchId),
    #[error("watch {0:?} does not hold control")]
    NotInControl(WatchId),
    #[error("{0}")]
    Failed(String),
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agent_tabs_count_up_from_their_own_range() {
        assert_eq!(TabId::next_agent([]), TabId::FIRST_AGENT);
        assert_eq!(TabId::next_agent([TabId(0), TabId(3)]), TabId::FIRST_AGENT);
        assert_eq!(
            TabId::next_agent([
                TabId(1),
                TabId(TabId::FIRST_AGENT.0 + 4),
                TabId::FIRST_AGENT
            ]),
            TabId(TabId::FIRST_AGENT.0 + 5)
        );
    }
}
