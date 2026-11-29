use std::fs::DirBuilder;
use std::net::{IpAddr, SocketAddr, UdpSocket};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::time::Duration;

use mango_daemon::{DaemonConfig, DaemonError, Services, serve_until};
use mango_transport::{HostCredentialPaths, IdentityError, IdentitySource, LocalNode, UserId};
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

pub const OWNER: UserId = UserId(1001);
pub const STRANGER: UserId = UserId(2002);
const WAIT_STEP: Duration = Duration::from_millis(10);
const WAIT_STEPS: usize = 500;

#[derive(Clone, Copy)]
pub enum Whois {
    User(UserId),
    Unknown,
    Fails,
}

#[derive(Clone)]
pub struct FakeIdentity {
    ipv4: std::net::Ipv4Addr,
    whois: Whois,
    failing_locals: usize,
    stalled_whois_calls: usize,
    calls: Arc<Calls>,
}

#[derive(Default)]
struct Calls {
    local: AtomicUsize,
    whois: AtomicUsize,
}

impl FakeIdentity {
    pub fn owner_at(ipv4: std::net::Ipv4Addr) -> Self {
        Self {
            ipv4,
            whois: Whois::Unknown,
            failing_locals: 0,
            stalled_whois_calls: 0,
            calls: Arc::default(),
        }
    }

    pub fn whois(mut self, whois: Whois) -> Self {
        self.whois = whois;
        self
    }

    pub fn failing_locals(mut self, count: usize) -> Self {
        self.failing_locals = count;
        self
    }

    pub fn stall_whois_calls(mut self, count: usize) -> Self {
        self.stalled_whois_calls = count;
        self
    }

    pub fn whois_calls(&self) -> usize {
        self.calls.whois.load(Ordering::SeqCst)
    }
}

impl IdentitySource for FakeIdentity {
    async fn local(&self) -> Result<LocalNode, IdentityError> {
        let call = self.calls.local.fetch_add(1, Ordering::SeqCst);
        if call < self.failing_locals {
            return Err(IdentityError::NotRunning("Starting".to_owned()));
        }
        Ok(LocalNode {
            user: OWNER,
            ipv4: self.ipv4,
        })
    }

    async fn whois(&self, _peer: SocketAddr) -> Result<Option<UserId>, IdentityError> {
        let call = self.calls.whois.fetch_add(1, Ordering::SeqCst);
        if call < self.stalled_whois_calls {
            std::future::pending::<()>().await;
        }
        match self.whois {
            Whois::User(user) => Ok(Some(user)),
            Whois::Unknown => Ok(None),
            Whois::Fails => Err(IdentityError::Command {
                command: "whois",
                stderr: "tailscaled unreachable".to_owned(),
            }),
        }
    }
}

pub struct TempDir(PathBuf);

impl TempDir {
    pub fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let name = format!(
            "mango-test-{}-{}",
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

pub struct Daemon {
    pub socket: PathBuf,
    pub quic: SocketAddr,
    pub credential: HostCredentialPaths,
    shutdown: Option<oneshot::Sender<()>>,
    task: Option<JoinHandle<Result<(), DaemonError>>>,
    _dir: TempDir,
}

impl Daemon {
    pub async fn start(identity: FakeIdentity, services: Services) -> Self {
        let dir = TempDir::new();
        let socket = dir.path().join("mango.sock");
        let quic = SocketAddr::new(IpAddr::V4(identity.ipv4), free_udp_port(identity.ipv4));
        let daemon = spawn(socket.clone(), quic.port(), identity, services);
        wait_until(|| socket.exists()).await;
        Self {
            credential: HostCredentialPaths::beside(&socket),
            socket,
            quic,
            shutdown: Some(daemon.0),
            task: Some(daemon.1),
            _dir: dir,
        }
    }

    pub async fn wait_for_network(&self) {
        let quic = self.quic;
        wait_until(|| UdpSocket::bind(quic).is_err()).await;
    }

    pub async fn stop(mut self) -> Result<(), DaemonError> {
        self.shutdown.take().unwrap().send(()).unwrap();
        self.task.take().unwrap().await.unwrap()
    }
}

pub fn spawn(
    socket: PathBuf,
    quic_port: u16,
    identity: FakeIdentity,
    services: Services,
) -> (oneshot::Sender<()>, JoinHandle<Result<(), DaemonError>>) {
    let (shutdown, stopped) = oneshot::channel();
    let config = DaemonConfig {
        socket,
        quic_port: Some(quic_port),
    };
    let task = tokio::spawn(serve_until(config, identity, services, async {
        stopped.await.unwrap();
    }));
    (shutdown, task)
}

pub fn free_udp_port(ipv4: std::net::Ipv4Addr) -> u16 {
    UdpSocket::bind((ipv4, 0))
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

pub async fn wait_until(mut ready: impl FnMut() -> bool) {
    for _ in 0..WAIT_STEPS {
        if ready() {
            return;
        }
        tokio::time::sleep(WAIT_STEP).await;
    }
    panic!("condition not reached");
}
