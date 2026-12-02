use std::ffi::OsString;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};

use mango_bus::{BusService, SessionDirectory};
use mango_daemon::{EventSink, Service, Services};
use mango_files::FilesService;
use mango_host::HostService;
use mango_protocol::PROTOCOL_VERSION;
use mango_protocol::session::{Session, SessionId, SessionRequest, SessionResponse, TimelineEvent};
use mango_session::{HolderCommand, SessionConfig, SessionService};
use mango_transport::{IdentityError, IdentitySource, LocalNode, UserId};
use mango_vault::{TypingFailed, Typist, VaultService};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixListener;
use tokio::sync::mpsc;

pub type TimelineSender = mpsc::UnboundedSender<(SessionId, TimelineEvent)>;

pub struct NoNetwork;

impl IdentitySource for NoNetwork {
    async fn local(&self) -> Result<LocalNode, IdentityError> {
        Err(IdentityError::NotRunning("test daemon".to_owned()))
    }

    async fn whois(&self, _peer: SocketAddr) -> Result<Option<UserId>, IdentityError> {
        Ok(None)
    }
}

struct NoDisplay;

impl Typist for NoDisplay {
    async fn type_text(&self, _session: SessionId, _text: &str) -> Result<(), TypingFailed> {
        Err(TypingFailed)
    }
}

struct SessionTree(SessionService);

impl SessionDirectory for SessionTree {
    async fn contains(&self, session: SessionId) -> bool {
        self.0.contains(session)
    }

    async fn is_listed(&self, session: SessionId) -> bool {
        self.0.is_listed(session)
    }

    async fn subtree(&self, session: SessionId) -> Vec<SessionId> {
        self.0.subtree(session).unwrap_or_default()
    }
}

struct AttachLog(SessionService);

impl Service for AttachLog {
    type Family = Session;

    async fn handle(&self, request: SessionRequest, events: EventSink<Session>) -> SessionResponse {
        if let SessionRequest::Attach { session, .. } = &request {
            println!("attach {}", session.0);
        }
        self.0.handle(request, events).await
    }
}

pub async fn session_services(
    state: &Path,
    socket: &Path,
    holder: PathBuf,
    timeline: TimelineSender,
    mut timeline_events: mpsc::UnboundedReceiver<(SessionId, TimelineEvent)>,
    mut browser_opened: mpsc::UnboundedReceiver<SessionId>,
) -> Result<Services, String> {
    let service = SessionService::start(SessionConfig {
        state_dir: state.to_owned(),
        daemon_socket: socket.to_owned(),
        holder: HolderCommand {
            program: holder,
            args: vec![OsString::from("holder")],
        },
        bin_dir: None,
        login_shell: None,
        config_file: state.join("config.toml"),
        lifecycle: tokio::sync::mpsc::unbounded_channel().0,
    })
    .await
    .map_err(|error| error.to_string())?;
    let files = FilesService::open(&state.join("files")).map_err(|error| error.to_string())?;
    let recorder = service.clone();
    tokio::spawn(async move {
        while let Some((session, event)) = timeline_events.recv().await {
            recorder.record(session, event);
        }
    });
    let browser_notifier = service.clone();
    tokio::spawn(async move {
        while let Some(session) = browser_opened.recv().await {
            browser_notifier.notify_browser_opened(session);
        }
    });
    let vault = VaultService::new(state.join("vault"), NoDisplay, timeline);
    let bus = BusService::open(&state.join("bus"), SessionTree(service.clone()))
        .map_err(|error| error.to_string())?;
    Services::new()
        .with(AttachLog(service))
        .and_then(|services| services.with(bus))
        .and_then(|services| services.with(files))
        .and_then(|services| services.with(vault))
        .and_then(|services| services.with(HostService::default()))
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
