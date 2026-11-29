use serde::{Deserialize, Serialize};

use super::session::SessionId;
use super::{Family, FamilyId, NoEvent};

pub enum Bus {}

impl Family for Bus {
    const ID: FamilyId = FamilyId::BUS;
    const VERSION: u16 = 1;
    type Request = BusRequest;
    type Response = BusResponse;
    type Event = NoEvent;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct MessageId(pub u64);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Message {
    pub id: MessageId,
    pub from: Option<SessionId>,
    pub to: SessionId,
    pub text: String,
    pub sent_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum BusRequest {
    Send {
        from: Option<SessionId>,
        to: SessionId,
        tree: bool,
        text: String,
    },
    Inbox {
        session: SessionId,
        wait: bool,
    },
    Read {
        session: SessionId,
        last: u32,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum BusResponse {
    Sent(Vec<MessageId>),
    Messages(Vec<Message>),
    Error(BusError),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum BusError {
    UnknownSession(SessionId),
}
