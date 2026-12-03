use serde::{Deserialize, Serialize};

use super::bots::BotId;
use super::{Family, FamilyId};

pub enum Session {}

impl Family for Session {
    const ID: FamilyId = FamilyId::SESSION;
    const VERSION: u16 = 7;
    type Request = SessionRequest;
    type Response = SessionResponse;
    type Event = SessionEvent;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProviderAuthStatus {
    SignedIn,
    SignedOut,
    Unknown,
    NotInstalled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProviderTransport {
    Acp,
    Direct,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentProviderInfo {
    pub id: String,
    pub label: String,
    pub program: String,
    pub binary_path: Option<String>,
    pub installed: bool,
    pub auth_status: ProviderAuthStatus,
    pub default_command: Vec<String>,
    pub login_hint: Option<String>,
    pub install_hint: Option<String>,
    pub transports: Vec<ProviderTransport>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct SessionId(pub u64);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionKey(pub String);

impl SessionKey {
    pub const VARIABLE: &str = "MANGO_SESSION_KEY";
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum AgentState {
    Working,
    Waiting,
    Done,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReportedStatus {
    pub state: AgentState,
    pub text: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum TimelineEvent {
    Status(ReportedStatus),
    Computer(String),
    Secret(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TimelineEntry {
    pub at_ms: u64,
    pub event: TimelineEvent,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionInfo {
    pub id: SessionId,
    pub parent: Option<SessionId>,
    pub name: String,
    pub cwd: String,
    pub command: Vec<String>,
    pub status: Option<ReportedStatus>,
    pub last_activity_ms: u64,
    pub pid: u32,
    pub program: Option<String>,
    pub mobile_viewing: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OwnedSession {
    pub info: SessionInfo,
    pub owner_bot: Option<BotId>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Snapshot {
    pub cols: u16,
    pub rows: u16,
    pub offset: u64,
    #[serde(with = "serde_bytes")]
    pub screen: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum SessionRequest {
    Create {
        parent: Option<SessionId>,
        name: String,
        cwd: Option<String>,
        command: Vec<String>,
    },
    List,
    Close {
        session: SessionId,
        tree: bool,
    },
    Rename {
        session: SessionId,
        name: String,
    },
    Attach {
        session: SessionId,
        cols: u16,
        rows: u16,
        mobile: bool,
    },
    Takeover {
        session: SessionId,
        cols: u16,
        rows: u16,
    },
    Input {
        session: SessionId,
        #[serde(with = "serde_bytes")]
        bytes: Vec<u8>,
    },
    Resize {
        session: SessionId,
        cols: u16,
        rows: u16,
    },
    Status {
        session: SessionId,
        state: AgentState,
        text: Option<String>,
    },
    Read {
        session: SessionId,
        last: u32,
    },
    Scrollback {
        session: SessionId,
        start: u64,
        len: u32,
    },
    Watch,
    Layout {
        origin: SessionId,
        session: SessionId,
        direction: SplitDirection,
    },
    Timeline {
        session: SessionId,
        last: u32,
    },
    Providers,
    ListOwned,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum SplitDirection {
    Right,
    Down,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum SessionResponse {
    Created(SessionInfo),
    Sessions(Vec<SessionInfo>),
    Closed(Vec<SessionId>),
    Attached(Snapshot),
    Accepted,
    Text(String),
    Scrollback {
        start: u64,
        #[serde(with = "serde_bytes")]
        bytes: Vec<u8>,
        total: u64,
    },
    Timeline(Vec<TimelineEntry>),
    Providers(Vec<AgentProviderInfo>),
    Error(SessionError),
    OwnedSessions(Vec<OwnedSession>),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum SessionEvent {
    Output {
        session: SessionId,
        #[serde(with = "serde_bytes")]
        bytes: Vec<u8>,
    },
    Ended {
        session: SessionId,
    },
    Detached {
        session: SessionId,
    },
    TakenOver {
        session: SessionId,
    },
    MobileViewing {
        session: SessionId,
        viewing: bool,
    },
    Split {
        origin: SessionId,
        session: SessionId,
        direction: SplitDirection,
    },
    BrowserOpened {
        session: SessionId,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum SessionError {
    NotFound(SessionId),
    EmptyCommand,
    InvalidName,
    InvalidSize { cols: u16, rows: u16 },
    Launch(String),
    Storage(String),
    Interrupted(SessionId),
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_event_postcard_discriminants_remain_stable() {
        let cases = [
            (
                SessionEvent::Output {
                    session: SessionId(1),
                    bytes: b"hi".to_vec(),
                },
                0u8,
            ),
            (
                SessionEvent::Ended {
                    session: SessionId(2),
                },
                1u8,
            ),
            (
                SessionEvent::Detached {
                    session: SessionId(3),
                },
                2u8,
            ),
            (
                SessionEvent::TakenOver {
                    session: SessionId(4),
                },
                3u8,
            ),
            (
                SessionEvent::MobileViewing {
                    session: SessionId(5),
                    viewing: true,
                },
                4u8,
            ),
            (
                SessionEvent::Split {
                    origin: SessionId(6),
                    session: SessionId(7),
                    direction: SplitDirection::Right,
                },
                5u8,
            ),
            (
                SessionEvent::BrowserOpened {
                    session: SessionId(8),
                },
                6u8,
            ),
        ];

        for (event, discriminant) in cases {
            let encoded = postcard::to_allocvec(&event).unwrap();
            assert_eq!(encoded[0], discriminant);
            let decoded: SessionEvent = postcard::from_bytes(&encoded).unwrap();
            assert_eq!(decoded, event);
        }
    }

    #[test]
    fn owned_listing_is_appended_without_moving_older_variants() {
        assert_eq!(postcard::to_allocvec(&SessionRequest::List).unwrap(), [1]);
        assert_eq!(
            postcard::to_allocvec(&SessionRequest::Providers).unwrap(),
            [14]
        );
        assert_eq!(
            postcard::to_allocvec(&SessionRequest::ListOwned).unwrap(),
            [15]
        );
        let owned = SessionResponse::OwnedSessions(vec![OwnedSession {
            info: SessionInfo {
                id: SessionId(3),
                parent: None,
                name: "worker".to_owned(),
                cwd: "/tmp".to_owned(),
                command: vec!["cat".to_owned()],
                status: None,
                last_activity_ms: 0,
                pid: 7,
                program: None,
                mobile_viewing: false,
            },
            owner_bot: Some(BotId(2)),
        }]);
        let encoded = postcard::to_allocvec(&owned).unwrap();
        assert_eq!(encoded[0], 10);
        assert_eq!(
            postcard::from_bytes::<SessionResponse>(&encoded).unwrap(),
            owned
        );
    }
}
