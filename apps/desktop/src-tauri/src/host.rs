use mango_host::family::{Host, HostRequest, HostResponse};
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

pub async fn stats(connector: &Connector) -> Result<HostStatsDto, CommandError> {
    let mut client = connector.connect().await?;
    match client.request::<Host>(HostRequest::Stats).await? {
        HostResponse::Stats(stats) => Ok(HostStatsDto {
            cpu_percent: stats.cpu_percent,
            cores: stats.cores,
            ram_percent: stats.ram_percent,
            disk_percent: stats.disk_percent,
        }),
        HostResponse::Error(reason) => Err(CommandError::Refused(reason)),
    }
}
