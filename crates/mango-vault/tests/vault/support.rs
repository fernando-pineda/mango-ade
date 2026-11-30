use std::fs::DirBuilder;
use std::net::{Ipv4Addr, SocketAddr, UdpSocket};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use mango_client::Client;
use mango_daemon::{Callers, DaemonConfig, DaemonError, Evidence, Services, serve_until};
use mango_protocol::session::{SessionId, SessionKey, TimelineEvent};
use mango_transport::{IdentityError, IdentitySource, LocalNode, UserId};
use mango_vault::{
    Entry, EntryChange, Password, TypingFailed, Typist, Vault, VaultError, VaultRequest,
    VaultResponse, VaultService,
};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;

const OWNER: UserId = UserId(1001);
const WAIT_STEP: Duration = Duration::from_millis(10);
const WAIT_STEPS: usize = 500;

#[derive(Clone)]
struct FakeIdentity;

impl IdentitySource for FakeIdentity {
    async fn local(&self) -> Result<LocalNode, IdentityError> {
        Ok(LocalNode {
            user: OWNER,
            ipv4: Ipv4Addr::LOCALHOST,
        })
    }

    async fn whois(&self, _peer: SocketAddr) -> Result<Option<UserId>, IdentityError> {
        Ok(None)
    }
}

#[derive(Clone, Default)]
pub struct RecordingTypist {
    typed: Arc<Mutex<Vec<(SessionId, String)>>>,
    failing: bool,
}

impl RecordingTypist {
    pub fn failing() -> Self {
        Self {
            failing: true,
            ..Self::default()
        }
    }

    pub fn typed(&self) -> Vec<(SessionId, String)> {
        self.typed.lock().unwrap().clone()
    }
}

impl Typist for RecordingTypist {
    async fn type_text(&self, session: SessionId, text: &str) -> Result<(), TypingFailed> {
        if self.failing {
            return Err(TypingFailed);
        }
        self.typed.lock().unwrap().push((session, text.to_owned()));
        Ok(())
    }
}

pub struct TempDir(PathBuf);

impl TempDir {
    pub fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let name = format!(
            "mango-vault-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        );
        let path = std::env::temp_dir().join(name);
        DirBuilder::new().mode(0o700).create(&path).unwrap();
        Self(path)
    }

    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.0).unwrap();
    }
}

struct KeyedCallers;

pub const SESSION: SessionId = SessionId(7);

impl Callers for KeyedCallers {
    fn examine(&self, _pid: u32) -> Evidence {
        Evidence::None
    }

    fn session_with_key(&self, _key: &SessionKey) -> Option<SessionId> {
        Some(SESSION)
    }
}

pub struct Daemon {
    pub client: Client,
    timeline: mpsc::UnboundedReceiver<(SessionId, TimelineEvent)>,
    socket: PathBuf,
    shutdown: oneshot::Sender<()>,
    task: JoinHandle<Result<(), DaemonError>>,
    _dir: TempDir,
}

impl Daemon {
    pub async fn start(state_dir: &Path, typist: RecordingTypist) -> Self {
        let dir = TempDir::new();
        let socket = dir.path().join("mango.sock");
        let (recorder, timeline) = mpsc::unbounded_channel();
        let services = Services::new()
            .with(VaultService::new(state_dir.to_owned(), typist, recorder))
            .unwrap()
            .identify_with(KeyedCallers);
        let (shutdown, stopped) = oneshot::channel();
        let config = DaemonConfig {
            socket: socket.clone(),
            quic_port: Some(free_udp_port()),
        };
        let task = tokio::spawn(serve_until(config, FakeIdentity, services, async {
            stopped.await.unwrap();
        }));
        wait_until(|| socket.exists()).await;
        let client = Client::connect_unix(&socket).await.unwrap();
        Self {
            client,
            timeline,
            socket,
            shutdown,
            task,
            _dir: dir,
        }
    }

    pub async fn request(&mut self, request: VaultRequest) -> VaultResponse {
        self.client.request::<Vault>(request).await.unwrap()
    }

    pub fn recorded(&mut self) -> Vec<(SessionId, TimelineEvent)> {
        std::iter::from_fn(|| self.timeline.try_recv().ok()).collect()
    }

    pub async fn session_client(&self) -> Client {
        Client::connect_unix_as(&self.socket, Some(SessionKey("session".to_owned())))
            .await
            .unwrap()
    }

    pub async fn stop(self) {
        drop(self.client);
        self.shutdown.send(()).unwrap();
        self.task.await.unwrap().unwrap();
    }
}

pub fn entry(name: &str, password: &str) -> Entry {
    Entry {
        name: name.to_owned(),
        user: format!("{name}-user"),
        password: Password::new(password.to_owned()),
        note: format!("{name}-note"),
    }
}

pub fn change(name: &str, password: Option<&str>) -> EntryChange {
    EntryChange {
        name: name.to_owned(),
        user: format!("{name}-user"),
        password: password.map(|value| Password::new(value.to_owned())),
        note: format!("{name}-note"),
    }
}

fn free_udp_port() -> u16 {
    UdpSocket::bind((Ipv4Addr::LOCALHOST, 0))
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

async fn wait_until(mut ready: impl FnMut() -> bool) {
    for _ in 0..WAIT_STEPS {
        if ready() {
            return;
        }
        tokio::time::sleep(WAIT_STEP).await;
    }
    panic!("condition not reached");
}

pub fn storage_error(response: VaultResponse) -> String {
    match response {
        VaultResponse::Error(VaultError::Storage(message)) => message,
        other => panic!("expected a storage error, got {other:?}"),
    }
}
