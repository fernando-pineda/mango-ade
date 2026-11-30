use mango_host::family::{
    Host, HostDetails, HostRequest, HostResponse, HostStats, RunOutput, SkillCopy, SkillState,
};
use serde::Serialize;

use crate::place::{CommandError, Connector};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostStatsDto {
    cpu_percent: u32,
    cores: u32,
    ram_percent: u8,
    disk_percent: u8,
}

impl From<HostStats> for HostStatsDto {
    fn from(stats: HostStats) -> Self {
        Self {
            cpu_percent: stats.cpu_percent,
            cores: stats.cores,
            ram_percent: stats.ram_percent,
            disk_percent: stats.disk_percent,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostDetailsDto {
    hostname: String,
    os: String,
    uptime_secs: u64,
    cores: u32,
    load: [f64; 3],
    ram_used: u64,
    ram_total: u64,
    disk_used: u64,
    disk_total: u64,
}

impl From<HostDetails> for HostDetailsDto {
    fn from(details: HostDetails) -> Self {
        Self {
            hostname: details.hostname,
            os: details.os,
            uptime_secs: details.uptime_secs,
            cores: details.cores,
            load: details.load,
            ram_used: details.ram_used,
            ram_total: details.ram_total,
            disk_used: details.disk_used,
            disk_total: details.disk_total,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillCopyDto {
    folder: String,
    path: String,
    state: SkillStateDto,
}

#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
enum SkillStateDto {
    Missing,
    Current,
    Different,
}

impl From<SkillCopy> for SkillCopyDto {
    fn from(copy: SkillCopy) -> Self {
        Self {
            folder: copy.folder,
            path: copy.path,
            state: match copy.state {
                SkillState::Missing => SkillStateDto::Missing,
                SkillState::Current => SkillStateDto::Current,
                SkillState::Different => SkillStateDto::Different,
            },
        }
    }
}

async fn ask(connector: &Connector, request: HostRequest) -> Result<HostResponse, CommandError> {
    let mut client = connector.connect().await?;
    match client.request::<Host>(request).await? {
        HostResponse::Error(reason) => Err(CommandError::Refused(reason)),
        response => Ok(response),
    }
}

pub async fn stats(connector: &Connector) -> Result<HostStatsDto, CommandError> {
    match ask(connector, HostRequest::Stats).await? {
        HostResponse::Stats(stats) => Ok(stats.into()),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn details(connector: &Connector) -> Result<HostDetailsDto, CommandError> {
    match ask(connector, HostRequest::Details).await? {
        HostResponse::Details(details) => Ok(details.into()),
        _ => Err(CommandError::Unexpected),
    }
}

#[derive(Serialize)]
pub struct RunOutputDto {
    code: Option<i32>,
    stdout: String,
    stderr: String,
}

pub async fn run(
    connector: &Connector,
    program: String,
    args: Vec<String>,
) -> Result<RunOutputDto, CommandError> {
    match ask(connector, HostRequest::Run { program, args }).await? {
        HostResponse::Ran(RunOutput {
            code,
            stdout,
            stderr,
        }) => Ok(RunOutputDto {
            code,
            stdout,
            stderr,
        }),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn skill_status(
    connector: &Connector,
    folders: Vec<String>,
) -> Result<Vec<SkillCopyDto>, CommandError> {
    skill(connector, HostRequest::SkillStatus { folders }).await
}

pub async fn install_skill(
    connector: &Connector,
    folder: String,
) -> Result<Vec<SkillCopyDto>, CommandError> {
    skill(connector, HostRequest::InstallSkill { folder }).await
}

async fn skill(
    connector: &Connector,
    request: HostRequest,
) -> Result<Vec<SkillCopyDto>, CommandError> {
    match ask(connector, request).await? {
        HostResponse::Skill(copies) => Ok(copies.into_iter().map(SkillCopyDto::from).collect()),
        _ => Err(CommandError::Unexpected),
    }
}
