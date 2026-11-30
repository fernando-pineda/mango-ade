use std::collections::HashMap;
use std::fs::DirBuilder;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use mango_bus::{BusService, SessionDirectory};
use mango_client::Client;
use mango_daemon::{Callers, DaemonConfig, DaemonError, Evidence, Services, serve_until};
use mango_protocol::bus::{Bus, BusError, BusEvent, BusRequest, BusResponse, Message, MessageId};
use mango_protocol::session::{SessionId, SessionKey};
use mango_transport::{IdentityError, IdentitySource, LocalNode, UserId};
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

pub const WAIT: Duration = Duration::from_secs(5);
const OWNER: UserId = UserId(1001);
const WAIT_STEP: Duration = Duration::from_millis(10);
const WAIT_STEPS: usize = 500;

pub fn fixture() -> MemoryTree {
    MemoryTree::new(&[
        (1, None),
        (2, Some(1)),
        (3, Some(1)),
        (4, Some(2)),
        (5, None),
    ])
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[derive(Clone)]
pub struct MemoryTree(
    Arc<HashMap<SessionId, Option<SessionId>>>,
    Arc<Vec<SessionId>>,
);

impl MemoryTree {
    pub fn new(sessions: &[(u64, Option<u64>)]) -> Self {
        Self(
            Arc::new(
                sessions
                    .iter()
                    .map(|(id, parent)| (SessionId(*id), parent.map(SessionId)))
                    .collect(),
            ),
            Arc::default(),
        )
    }

    pub fn with_exited(self, exited: &[u64]) -> Self {
        Self(
            self.0,
            Arc::new(exited.iter().copied().map(SessionId).collect()),
        )
    }
}

impl SessionDirectory for MemoryTree {
    async fn contains(&self, session: SessionId) -> bool {
        self.0.contains_key(&session)
    }

    async fn is_listed(&self, session: SessionId) -> bool {
        self.0.contains_key(&session) || self.1.contains(&session)
    }

    async fn subtree(&self, session: SessionId) -> Vec<SessionId> {
        if !self.0.contains_key(&session) {
            return Vec::new();
        }
        let mut found = vec![session];
        let mut next = 0;
        while next < found.len() {
            let parent = found[next];
            for (id, own_parent) in self.0.iter() {
                if *own_parent == Some(parent) && !found.contains(id) {
                    found.push(*id);
                }
            }
            next += 1;
        }
        found
    }
}

struct KeyNamesSession;

impl Callers for KeyNamesSession {
    fn examine(&self, _pid: u32) -> Evidence {
        Evidence::None
    }

    fn session_with_key(&self, key: &SessionKey) -> Option<SessionId> {
        key.0.parse().ok().map(SessionId)
    }
}

pub struct FakeIdentity;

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

pub struct TempDir(PathBuf);

impl TempDir {
    pub fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let name = format!(
            "mango-bus-test-{}-{}",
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
    shutdown: Option<oneshot::Sender<()>>,
    task: Option<JoinHandle<Result<(), DaemonError>>>,
    _dir: TempDir,
}

impl Daemon {
    pub async fn start(services: Services) -> Self {
        let dir = TempDir::new();
        let socket = dir.path().join("mango.sock");
        let port = free_udp_port();
        let (shutdown, stopped) = oneshot::channel();
        let config = DaemonConfig {
            socket: socket.clone(),
            quic_port: Some(port),
        };
        let task = tokio::spawn(serve_until(config, FakeIdentity, services, async {
            stopped.await.unwrap();
        }));
        wait_until(|| socket.exists()).await;
        Self {
            socket,
            shutdown: Some(shutdown),
            task: Some(task),
            _dir: dir,
        }
    }

    pub async fn stop(mut self) -> Result<(), DaemonError> {
        self.shutdown.take().unwrap().send(()).unwrap();
        self.task.take().unwrap().await.unwrap()
    }
}

pub async fn start_bus(state: &Path, tree: MemoryTree) -> Daemon {
    let services = Services::new()
        .with(BusService::open(state, tree).unwrap())
        .unwrap()
        .identify_with(KeyNamesSession);
    Daemon::start(services).await
}

pub async fn connect(daemon: &Daemon) -> Client {
    Client::connect_unix(&daemon.socket).await.unwrap()
}

pub async fn connect_as(daemon: &Daemon, session: u64) -> Client {
    Client::connect_unix_as(&daemon.socket, Some(SessionKey(session.to_string())))
        .await
        .unwrap()
}

pub async fn send(
    client: &mut Client,
    from: Option<u64>,
    to: u64,
    tree: bool,
    text: &str,
) -> BusResponse {
    client
        .request::<Bus>(BusRequest::Send {
            from: from.map(SessionId),
            to: SessionId(to),
            tree,
            text: text.to_owned(),
        })
        .await
        .unwrap()
}

pub async fn sent(
    client: &mut Client,
    from: Option<u64>,
    to: u64,
    tree: bool,
    text: &str,
) -> Vec<MessageId> {
    match send(client, from, to, tree, text).await {
        BusResponse::Sent(ids) => ids,
        other => panic!("expected the message ids, got {other:?}"),
    }
}

pub async fn inbox(client: &mut Client, session: u64, wait: bool) -> Vec<Message> {
    let (response, mut events) = client
        .request_stream::<Bus>(BusRequest::Inbox {
            session: SessionId(session),
            wait,
        })
        .await
        .unwrap();
    match response {
        BusResponse::Messages(messages) => {
            if !messages.is_empty() {
                let ids: Vec<MessageId> = messages.iter().map(|message| message.id).collect();
                assert_eq!(
                    events.next().await.unwrap().unwrap(),
                    BusEvent::Taken(ids),
                    "the taken messages are acknowledged once"
                );
            }
            messages
        }
        other => panic!("expected the inbox messages, got {other:?}"),
    }
}

pub async fn history(
    client: &mut Client,
    session: u64,
    last: u32,
) -> Result<Vec<Message>, BusError> {
    match client
        .request::<Bus>(BusRequest::History {
            session: SessionId(session),
            last,
        })
        .await
        .unwrap()
    {
        BusResponse::Messages(messages) => Ok(messages),
        BusResponse::Error(error) => Err(error),
        other => panic!("expected the history messages, got {other:?}"),
    }
}

pub fn free_udp_port() -> u16 {
    UdpSocket::bind((IpAddr::V4(Ipv4Addr::LOCALHOST), 0))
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

pub fn texts(messages: &[Message]) -> Vec<&str> {
    messages
        .iter()
        .map(|message| message.text.as_str())
        .collect()
}
