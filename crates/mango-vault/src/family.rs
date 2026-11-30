use std::fmt;

use mango_protocol::session::SessionId;
use mango_protocol::{Family, FamilyId, NoEvent};
use serde::{Deserialize, Serialize};

pub enum Vault {}

impl Family for Vault {
    const ID: FamilyId = FamilyId::VAULT;
    const VERSION: u16 = 3;
    type Request = VaultRequest;
    type Response = VaultResponse;
    type Event = NoEvent;
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Password(String);

impl Password {
    pub fn new(value: String) -> Self {
        Self(value)
    }

    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Password {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Password(<redacted>)")
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    pub name: String,
    pub user: String,
    pub password: Password,
    pub note: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EntrySummary {
    pub name: String,
    pub user: String,
    pub note: String,
}

impl From<&Entry> for EntrySummary {
    fn from(entry: &Entry) -> Self {
        Self {
            name: entry.name.clone(),
            user: entry.user.clone(),
            note: entry.note.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EntryChange {
    pub name: String,
    pub user: String,
    pub password: Option<Password>,
    pub note: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum VaultRequest {
    List,
    Reveal {
        name: String,
        session: Option<SessionId>,
    },
    Add(Entry),
    Update {
        name: String,
        change: EntryChange,
    },
    Delete {
        name: String,
    },
    Fill {
        name: String,
        session: SessionId,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum VaultResponse {
    Entries(Vec<EntrySummary>),
    Entry(Entry),
    Stored,
    Deleted,
    Filled,
    Error(VaultError),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, thiserror::Error)]
pub enum VaultError {
    #[error("no vault entry named {0:?}")]
    UnknownEntry(String),
    #[error("vault entry name is empty")]
    EmptyName,
    #[error("vault storage failed: {0}")]
    Storage(String),
    #[error("typing into the display of session {} failed", .0.0)]
    Typing(SessionId),
    #[error("a vault entry named {0:?} already exists")]
    EntryExists(String),
}
