pub mod bots;
pub mod bus;
pub mod core;
pub mod push;
pub mod session;
pub mod update;

use std::fmt;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct FamilyId(pub u16);

impl FamilyId {
    pub const CORE: Self = Self(0);
    pub const SESSION: Self = Self(1);
    pub const BUS: Self = Self(2);
    pub const DISPLAY: Self = Self(3);
    pub const FILES: Self = Self(4);
    pub const VAULT: Self = Self(5);
    pub const HOST: Self = Self(6);
    pub const BOTS: Self = Self(7);
    pub const PUSH: Self = Self(8);
    pub const UPDATE: Self = Self(9);
}

impl fmt::Display for FamilyId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.0)
    }
}

pub trait Family: Send + Sync + 'static {
    const ID: FamilyId;
    const VERSION: u16;
    type Request: Serialize + DeserializeOwned + Send + 'static;
    type Response: Serialize + DeserializeOwned + Send + 'static;
    type Event: Serialize + DeserializeOwned + Send + 'static;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum NoEvent {}
