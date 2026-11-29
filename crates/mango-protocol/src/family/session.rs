use serde::{Deserialize, Serialize};

use super::{Family, FamilyId};

pub enum Session {}

impl Family for Session {
    const ID: FamilyId = FamilyId::SESSION;
    const VERSION: u16 = 1;
    type Request = SessionRequest;
    type Response = SessionResponse;
    type Event = SessionEvent;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct SessionId(pub u64);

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
pub struct SessionInfo {
    pub id: SessionId,
    pub parent: Option<SessionId>,
    pub name: String,
    pub cwd: String,
    pub command: Vec<String>,
    pub status: Option<ReportedStatus>,
    pub last_activity_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Snapshot {
    pub cols: u16,
    pub rows: u16,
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
    Attach {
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
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum SessionResponse {
    Created(SessionInfo),
    Sessions(Vec<SessionInfo>),
    Closed(Vec<SessionId>),
    Attached(Snapshot),
    Accepted,
    Error(SessionError),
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
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum SessionError {
    NotFound(SessionId),
}
