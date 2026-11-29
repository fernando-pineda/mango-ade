use std::ffi::OsString;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};

use mango_daemon::Services;
use mango_protocol::PROTOCOL_VERSION;
use mango_session::{HolderCommand, SessionConfig, SessionService};
use mango_transport::{IdentityError, IdentitySource, LocalNode, UserId};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixListener;

pub struct NoNetwork;

impl IdentitySource for NoNetwork {
    async fn local(&self) -> Result<LocalNode, IdentityError> {
        Err(IdentityError::NotRunning("test daemon".to_owned()))
    }

    async fn whois(&self, _peer: SocketAddr) -> Result<Option<UserId>, IdentityError> {
        Ok(None)
    }
}

pub async fn session_services(
    state: &Path,
    socket: &Path,
    holder: PathBuf,
) -> Result<Services, String> {
    let service = SessionService::start(SessionConfig {
        state_dir: state.to_owned(),
        daemon_socket: socket.to_owned(),
        holder: HolderCommand {
            program: holder,
            args: vec![OsString::from("holder")],
        },
        env: Vec::new(),
        ended: tokio::sync::mpsc::unbounded_channel().0,
    })
    .await
    .map_err(|error| error.to_string())?;
    Services::new()
        .with(service)
        .map_err(|error| error.to_string())
}

pub async fn serve_mismatch(socket: &Path) -> std::io::Result<()> {
    let listener = UnixListener::bind(socket)?;
    loop {
        let (mut stream, _) = listener.accept().await?;
        let length = stream.read_u32().await?;
        let mut hello = vec![0u8; usize::try_from(length).unwrap_or(0)];
        stream.read_exact(&mut hello).await?;
        stream.write_u32(2).await?;
        stream.write_u16(PROTOCOL_VERSION + 1).await?;
        stream.flush().await?;
    }
}
