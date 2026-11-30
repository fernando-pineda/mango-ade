use std::fmt::Display;
use std::future::Future;
use std::io;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use mango_transport::{
    HostCredentialPaths, IdentitySource, QuicConnection, QuicListener, UnixError, UnixServer,
};
use tokio::net::UnixStream;
use tokio::signal::unix::{SignalKind, signal};

use crate::caller::Evidence;
use crate::channel::{ChannelError, Peer, serve_channel};
use crate::service::Services;

pub(crate) const DAEMON_VERSION: &str = env!("CARGO_PKG_VERSION");
const NETWORK_RETRY: Duration = Duration::from_secs(10);
const ACCEPT_RETRY: Duration = Duration::from_secs(1);

#[derive(Debug, Clone)]
pub struct DaemonConfig {
    pub socket: PathBuf,
    pub quic_port: Option<u16>,
}

#[derive(Debug, thiserror::Error)]
pub enum DaemonError {
    #[error(transparent)]
    Unix(#[from] UnixError),
    #[error("cannot listen for signals: {0}")]
    Signal(io::Error),
}

pub async fn run<I: IdentitySource>(
    config: DaemonConfig,
    identity: I,
    services: Services,
) -> Result<(), DaemonError> {
    let mut interrupt = signal(SignalKind::interrupt()).map_err(DaemonError::Signal)?;
    let mut terminate = signal(SignalKind::terminate()).map_err(DaemonError::Signal)?;
    let shutdown = async move {
        tokio::select! {
            _ = interrupt.recv() => {}
            _ = terminate.recv() => {}
        }
    };
    serve_until(config, identity, services, shutdown).await
}

pub async fn serve_until<I, F>(
    config: DaemonConfig,
    identity: I,
    services: Services,
    shutdown: F,
) -> Result<(), DaemonError>
where
    I: IdentitySource,
    F: Future<Output = ()>,
{
    let unix = UnixServer::bind(&config.socket).await?;
    println!("listening on unix {}", unix.path().display());
    let services = Arc::new(services);
    let credential = HostCredentialPaths::beside(&config.socket);
    let network_services = services.clone();
    let network = async move {
        match config.quic_port {
            Some(port) => {
                serve_network(Arc::new(identity), port, credential, network_services).await
            }
            None => std::future::pending().await,
        }
    };
    tokio::select! {
        () = shutdown => {}
        () = serve_unix(&unix, services) => {}
        () = network => {}
    }
    Ok(())
}

async fn serve_unix(unix: &UnixServer, services: Arc<Services>) {
    loop {
        match unix.accept().await {
            Ok(stream) => match peer_process(&stream) {
                Ok(pid) => {
                    tokio::spawn(serve_local(stream, pid, services.clone()));
                }
                Err(error) => eprintln!("unix socket peer refused: {error}"),
            },
            Err(error) => {
                eprintln!("unix socket accept failed: {error}");
                tokio::time::sleep(ACCEPT_RETRY).await;
            }
        }
    }
}

async fn serve_local(stream: UnixStream, pid: u32, services: Arc<Services>) {
    let examined = services.clone();
    let evidence = tokio::task::spawn_blocking(move || examined.examine(pid))
        .await
        .unwrap_or_else(|error| {
            Evidence::Unproven(format!("examining the caller failed: {error}"))
        });
    log_channel(
        serve_channel(stream, Peer::LocalProcess(evidence), services),
        "unix socket",
    )
    .await;
}

fn peer_process(stream: &UnixStream) -> io::Result<u32> {
    let pid = stream
        .peer_cred()?
        .pid()
        .ok_or_else(|| io::Error::other("the platform does not report the peer process"))?;
    u32::try_from(pid).map_err(io::Error::other)
}

async fn serve_network<I: IdentitySource>(
    identity: Arc<I>,
    port: u16,
    credential: HostCredentialPaths,
    services: Arc<Services>,
) {
    let mut last_reason = String::new();
    loop {
        match QuicListener::bind(identity.clone(), port, credential.clone()).await {
            Ok(mut listener) => {
                last_reason.clear();
                match listener.local_addr() {
                    Ok(address) => println!("listening on quic {address}"),
                    Err(error) => eprintln!("listening on quic, address unknown: {error}"),
                }
                while let Some(connection) = listener.accept().await {
                    tokio::spawn(serve_connection(connection, services.clone()));
                }
            }
            Err(error) => {
                let reason = error.to_string();
                if reason != last_reason {
                    eprintln!("network listener waiting: {reason}");
                    last_reason = reason;
                }
                tokio::time::sleep(NETWORK_RETRY).await;
            }
        }
    }
}

async fn serve_connection(connection: QuicConnection, services: Arc<Services>) {
    let peer = connection.remote_address();
    loop {
        match connection.accept_channel().await {
            Ok(stream) => {
                tokio::spawn(log_channel(
                    serve_channel(stream, Peer::OwnerDevice, services.clone()),
                    peer,
                ));
            }
            Err(error) => {
                eprintln!("connection from {peer} ended: {error}");
                return;
            }
        }
    }
}

async fn log_channel(serve: impl Future<Output = Result<(), ChannelError>>, origin: impl Display) {
    if let Err(error) = serve.await {
        eprintln!("channel from {origin} closed: {error}");
    }
}
