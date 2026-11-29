use serde::{Deserialize, Serialize};

use super::{Family, FamilyId, NoEvent};

pub enum Core {}

impl Family for Core {
    const ID: FamilyId = FamilyId::CORE;
    const VERSION: u16 = 1;
    type Request = CoreRequest;
    type Response = CoreResponse;
    type Event = NoEvent;
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum CoreRequest {
    Ping,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum CoreResponse {
    Pong,
}
