use mango_protocol::{Family, FamilyId, NoEvent};
use serde::{Deserialize, Serialize};

pub enum Host {}

impl Family for Host {
    const ID: FamilyId = FamilyId::HOST;
    const VERSION: u16 = 1;
    type Request = HostRequest;
    type Response = HostResponse;
    type Event = NoEvent;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum HostRequest {
    Stats,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum HostResponse {
    Stats(HostStats),
    Error(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostStats {
    pub cpu_percent: u32,
    pub cores: u32,
    pub ram_percent: u8,
    pub disk_percent: u8,
}
