use mango_protocol::{Family, FamilyId, NoEvent};
use serde::{Deserialize, Serialize};

pub enum Host {}

impl Family for Host {
    const ID: FamilyId = FamilyId::HOST;
    const VERSION: u16 = 3;
    type Request = HostRequest;
    type Response = HostResponse;
    type Event = NoEvent;
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum HostRequest {
    Stats,
    Details,
    SkillStatus { folders: Vec<String> },
    InstallSkill { folder: String },
    Run { program: String, args: Vec<String> },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum HostResponse {
    Stats(HostStats),
    Details(HostDetails),
    Skill(Vec<SkillCopy>),
    Ran(RunOutput),
    Error(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostStats {
    pub cpu_percent: u32,
    pub cores: u32,
    pub ram_percent: u8,
    pub disk_percent: u8,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HostDetails {
    pub hostname: String,
    pub os: String,
    pub uptime_secs: u64,
    pub cores: u32,
    pub load: [f64; 3],
    pub ram_used: u64,
    pub ram_total: u64,
    pub disk_used: u64,
    pub disk_total: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunOutput {
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillCopy {
    pub folder: String,
    pub path: String,
    pub state: SkillState,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum SkillState {
    Missing,
    Current,
    Different,
}
