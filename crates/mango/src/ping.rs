use std::net::{IpAddr, SocketAddr};

use clap::Args;
use mango_client::{Client, ClientError};
use mango_protocol::PROTOCOL_VERSION;
use mango_protocol::core::{Core, CoreRequest, CoreResponse};
use mango_transport::{
    HostCredentialPaths, QUIC_PORT, SocketPathError, TailscaleCli, default_socket_path,
};
use serde::Serialize;

#[derive(Args)]
pub struct PingArgs {
    #[arg(long, value_name = "IP[:PORT]", value_parser = parse_remote)]
    remote: Option<SocketAddr>,
    #[arg(long)]
    json: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum PingError {
    #[error(transparent)]
    SocketPath(#[from] SocketPathError),
    #[error(transparent)]
    Client(#[from] ClientError),
    #[error("could not print JSON: {0}")]
    Json(#[from] serde_json::Error),
}

#[derive(Serialize)]
struct PingReport<'a> {
    daemon_version: &'a str,
    protocol_version: u16,
}

pub async fn run(args: PingArgs) -> Result<(), PingError> {
    let socket = default_socket_path()?;
    let mut client = match args.remote {
        Some(address) => {
            let credential = HostCredentialPaths::beside(&socket);
            Client::connect_quic(&TailscaleCli, address, &credential).await?
        }
        None => Client::connect_unix(&socket).await?,
    };
    let report = PingReport {
        daemon_version: &daemon_version(&mut client).await?,
        protocol_version: PROTOCOL_VERSION,
    };
    if args.json {
        println!("{}", serde_json::to_string(&report)?);
    } else {
        println!(
            "daemon {}, protocol {}",
            report.daemon_version, report.protocol_version
        );
    }
    Ok(())
}

pub async fn daemon_version(client: &mut Client) -> Result<String, ClientError> {
    let CoreResponse::Pong = client.request::<Core>(CoreRequest::Ping).await?;
    Ok(client.welcome().daemon_version.clone())
}

fn parse_remote(value: &str) -> Result<SocketAddr, String> {
    value
        .parse::<SocketAddr>()
        .or_else(|_| {
            value
                .parse::<IpAddr>()
                .map(|ip| SocketAddr::new(ip, QUIC_PORT))
        })
        .map_err(|_| format!("expected an IP address with an optional port, got {value}"))
}
