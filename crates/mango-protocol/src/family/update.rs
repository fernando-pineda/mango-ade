use serde::{Deserialize, Serialize};

use super::{Family, FamilyId, NoEvent};

pub enum Update {}

impl Family for Update {
    const ID: FamilyId = FamilyId::UPDATE;
    const VERSION: u16 = 1;
    type Request = UpdateRequest;
    type Response = UpdateResponse;
    type Event = NoEvent;
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum UpdateRequest {
    Install { tag: String },
    RestartSelf,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum UpdateResponse {
    Restarting {
        from_version: String,
        to_version: String,
    },
    AlreadyCurrent {
        version: String,
    },
    Failed {
        message: String,
    },
}
