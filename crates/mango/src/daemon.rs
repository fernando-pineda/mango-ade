use mango_daemon::{DaemonConfig, DaemonError, Services};
use mango_transport::{QUIC_PORT, SocketPathError, TailscaleCli, default_socket_path};

#[derive(Debug, thiserror::Error)]
pub enum DaemonCommandError {
    #[error(transparent)]
    SocketPath(#[from] SocketPathError),
    #[error(transparent)]
    Daemon(#[from] DaemonError),
}

pub async fn run() -> Result<(), DaemonCommandError> {
    let config = DaemonConfig {
        socket: default_socket_path()?,
        quic_port: QUIC_PORT,
    };
    mango_daemon::run(config, TailscaleCli, Services::new()).await?;
    Ok(())
}
