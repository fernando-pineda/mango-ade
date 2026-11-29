use std::fs::DirBuilder;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use mango_daemon::{DaemonConfig, DaemonError, Services, serve_until};
use mango_protocol::session::SessionId;
use tokio::sync::{mpsc, oneshot};

use crate::attach::{self, Attachments, Size};
use crate::config::{PlaceConfig, PlaceId, Target};
use crate::fake_daemon::{FakeSessions, NoNetwork, serve_mismatch};
use crate::place::{NewSession, PlaceSnapshot, PlaceStatus, Places, Update};

const DEADLINE: Duration = Duration::from_secs(15);
const SIZE: Size = Size { cols: 80, rows: 24 };

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let name = format!(
            "mango-desktop-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        );
        let path = std::env::temp_dir().join(name);
        DirBuilder::new().mode(0o700).create(&path).unwrap();
        Self(path)
    }

    fn socket(&self) -> PathBuf {
        self.0.join("mango.sock")
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.0).unwrap();
    }
}

struct Daemon {
    shutdown: oneshot::Sender<()>,
    thread: std::thread::JoinHandle<Result<(), DaemonError>>,
}

impl Daemon {
    async fn start(socket: &Path, services: Services) -> Self {
        let (shutdown, stopped) = oneshot::channel::<()>();
        let config = DaemonConfig {
            socket: socket.to_owned(),
            quic_port: 0,
        };
        let thread = std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
                .unwrap();
            let served = runtime.block_on(serve_until(config, NoNetwork, services, async {
                let _ = stopped.await;
            }));
            runtime.shutdown_timeout(Duration::from_secs(1));
            served
        });
        let socket = socket.to_owned();
        within(async move {
            while !socket.exists() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await;
        Self { shutdown, thread }
    }

    async fn sessions(socket: &Path, fake: &FakeSessions) -> Self {
        Self::start(socket, Services::new().with(fake.clone()).unwrap()).await
    }

    async fn stop(self) {
        self.shutdown.send(()).unwrap();
        let thread = self.thread;
        tokio::task::spawn_blocking(move || thread.join())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
    }
}

struct Watch {
    places: Places,
    updates: mpsc::UnboundedReceiver<PlaceSnapshot>,
}

impl Watch {
    fn local(socket: &Path) -> Self {
        let (sender, updates) = mpsc::unbounded_channel();
        let config = PlaceConfig {
            id: PlaceId::Local,
            label: "local".to_owned(),
            target: Ok(Target::Unix(socket.to_owned())),
        };
        let places = Places::start(
            vec![config],
            Arc::new(move |snapshot: &PlaceSnapshot| {
                let _ = sender.send(snapshot.clone());
            }),
        );
        Self { places, updates }
    }

    async fn until(&mut self, accept: impl Fn(&PlaceSnapshot) -> bool) -> PlaceSnapshot {
        within(async {
            loop {
                let snapshot = self.updates.recv().await.unwrap();
                if accept(&snapshot) {
                    return snapshot;
                }
            }
        })
        .await
    }

    fn attach(&self, attachments: &Attachments, session: SessionId) -> Frames {
        let (sender, frames) = mpsc::unbounded_channel();
        let connector = self.places.connector(PlaceId::Local).unwrap();
        let sink = Box::new(move |frame: Vec<u8>| sender.send(frame).is_ok());
        attachments.attach(PlaceId::Local, connector, session, SIZE, sink);
        Frames(frames)
    }
}

struct Frames(mpsc::UnboundedReceiver<Vec<u8>>);

impl Frames {
    async fn next(&mut self) -> (u8, Vec<u8>) {
        within(async {
            let frame = self.0.recv().await.unwrap();
            (frame[0], frame[1..].to_vec())
        })
        .await
    }

    async fn until_tag(&mut self, tag: u8) -> Vec<u8> {
        loop {
            let (seen, bytes) = self.next().await;
            if seen == tag {
                return bytes;
            }
        }
    }

    async fn until_text(&mut self, needle: &str) {
        let mut seen = String::new();
        while !seen.contains(needle) {
            let (_, bytes) = self.next().await;
            seen.push_str(&String::from_utf8_lossy(&bytes));
        }
    }
}

async fn within<T>(work: impl Future<Output = T>) -> T {
    tokio::time::timeout(DEADLINE, work)
        .await
        .expect("condition not reached in time")
}

fn is_connected(snapshot: &PlaceSnapshot) -> bool {
    matches!(snapshot.status, PlaceStatus::Connected { .. })
}

fn command(line: &str) -> Vec<String> {
    vec!["sh".to_owned(), "-c".to_owned(), line.to_owned()]
}

fn spawn(fake: &FakeSessions, line: &str) -> SessionId {
    fake.create(None, "test".to_owned(), None, command(line)).id
}

#[tokio::test(flavor = "multi_thread")]
async fn missing_daemon_is_unreachable_until_it_starts() {
    let dir = TempDir::new();
    let fake = FakeSessions::default();
    spawn(&fake, "exec cat");
    let mut watch = Watch::local(&dir.socket());
    watch
        .until(|snapshot| matches!(snapshot.status, PlaceStatus::Unreachable { .. }))
        .await;
    let daemon = Daemon::sessions(&dir.socket(), &fake).await;
    watch
        .until(|snapshot| is_connected(snapshot) && snapshot.sessions.len() == 1)
        .await;
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn stopped_daemon_is_lost_then_reconnects() {
    let dir = TempDir::new();
    let fake = FakeSessions::default();
    let daemon = Daemon::sessions(&dir.socket(), &fake).await;
    let mut watch = Watch::local(&dir.socket());
    watch.until(is_connected).await;
    daemon.stop().await;
    watch
        .until(|snapshot| matches!(snapshot.status, PlaceStatus::Lost { .. }))
        .await;
    let daemon = Daemon::sessions(&dir.socket(), &fake).await;
    watch.until(is_connected).await;
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn newer_daemon_protocol_asks_to_update_the_app() {
    let dir = TempDir::new();
    let socket = dir.socket();
    let server = tokio::spawn(async move { serve_mismatch(&socket).await });
    let mut watch = Watch::local(&dir.socket());
    let snapshot = watch
        .until(|snapshot| matches!(snapshot.status, PlaceStatus::Mismatch { .. }))
        .await;
    assert_eq!(
        snapshot.status,
        PlaceStatus::Mismatch {
            client: 1,
            daemon: 2,
            update: Update::App
        }
    );
    server.abort();
}

#[tokio::test(flavor = "multi_thread")]
async fn daemon_without_session_service_is_unsupported() {
    let dir = TempDir::new();
    let daemon = Daemon::start(&dir.socket(), Services::new()).await;
    let mut watch = Watch::local(&dir.socket());
    watch
        .until(|snapshot| snapshot.status == PlaceStatus::Unsupported)
        .await;
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn created_session_is_listed_before_the_next_poll() {
    let dir = TempDir::new();
    let fake = FakeSessions::default();
    let daemon = Daemon::sessions(&dir.socket(), &fake).await;
    let mut watch = Watch::local(&dir.socket());
    watch.until(is_connected).await;
    let created = watch
        .places
        .create(
            PlaceId::Local,
            NewSession {
                parent: None,
                name: "fresh".to_owned(),
                cwd: None,
                command: command("exec cat"),
            },
        )
        .await
        .unwrap();
    let listed = &watch.places.snapshots()[0].sessions;
    assert!(
        listed
            .iter()
            .any(|session| session.id == created.id && session.name == "fresh")
    );
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn attach_sends_snapshot_then_live_output() {
    let dir = TempDir::new();
    let fake = FakeSessions::default();
    let session = spawn(&fake, "echo before-attach; exec cat");
    let daemon = Daemon::sessions(&dir.socket(), &fake).await;
    let watch = Watch::local(&dir.socket());
    let attachments = Attachments::default();
    let mut first = watch.attach(&attachments, session);
    let (tag, snapshot) = first.next().await;
    assert_eq!(tag, attach::SNAPSHOT);
    if !String::from_utf8_lossy(&snapshot).contains("before-attach") {
        first.until_text("before-attach").await;
    }
    let mut second = watch.attach(&attachments, session);
    let (tag, snapshot) = second.next().await;
    assert_eq!(tag, attach::SNAPSHOT);
    assert!(String::from_utf8_lossy(&snapshot).contains("before-attach"));
    watch
        .places
        .input(PlaceId::Local, session, b"after-attach\n".to_vec())
        .await
        .unwrap();
    second.until_text("after-attach").await;
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn ended_session_sends_ended() {
    let dir = TempDir::new();
    let fake = FakeSessions::default();
    let session = spawn(&fake, "read line; exit 0");
    let daemon = Daemon::sessions(&dir.socket(), &fake).await;
    let watch = Watch::local(&dir.socket());
    let attachments = Attachments::default();
    let mut frames = watch.attach(&attachments, session);
    frames.until_tag(attach::SNAPSHOT).await;
    watch
        .places
        .input(PlaceId::Local, session, b"\n".to_vec())
        .await
        .unwrap();
    frames.until_tag(attach::ENDED).await;
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn attachments_survive_a_daemon_restart() {
    let dir = TempDir::new();
    let fake = FakeSessions::default();
    let sessions: Vec<SessionId> = (0..6).map(|_| spawn(&fake, "exec cat")).collect();
    let daemon = Daemon::sessions(&dir.socket(), &fake).await;
    let watch = Watch::local(&dir.socket());
    let attachments = Attachments::default();
    let mut streams: Vec<Frames> = sessions
        .iter()
        .map(|session| watch.attach(&attachments, *session))
        .collect();
    for frames in &mut streams {
        frames.until_tag(attach::SNAPSHOT).await;
    }
    daemon.stop().await;
    for frames in &mut streams {
        frames.until_tag(attach::LOST).await;
    }
    let daemon = Daemon::sessions(&dir.socket(), &fake).await;
    for frames in &mut streams {
        frames.until_tag(attach::SNAPSHOT).await;
    }
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn unknown_session_sends_ended() {
    let dir = TempDir::new();
    let fake = FakeSessions::default();
    let daemon = Daemon::sessions(&dir.socket(), &fake).await;
    let watch = Watch::local(&dir.socket());
    let attachments = Attachments::default();
    let mut frames = watch.attach(&attachments, SessionId(999));
    assert_eq!(frames.next().await.0, attach::ENDED);
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn rapid_input_arrives_in_order_exactly_once() {
    let dir = TempDir::new();
    let fake = FakeSessions::default();
    let target = dir.0.join("typed");
    let session = spawn(
        &fake,
        &format!("stty -echo; head -n 1 > '{}'", target.display()),
    );
    let daemon = Daemon::sessions(&dir.socket(), &fake).await;
    let mut watch = Watch::local(&dir.socket());
    watch.until(is_connected).await;
    let expected: String = (0..300)
        .map(|index| char::from(b'a' + (index % 26) as u8))
        .collect();
    for byte in expected.bytes() {
        watch
            .places
            .input(PlaceId::Local, session, vec![byte])
            .await
            .unwrap();
    }
    watch
        .places
        .input(PlaceId::Local, session, b"\n".to_vec())
        .await
        .unwrap();
    let typed = within(async {
        loop {
            if let Ok(typed) = std::fs::read_to_string(&target)
                && typed.ends_with('\n')
            {
                return typed;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await;
    assert_eq!(typed, format!("{expected}\n"));
    daemon.stop().await;
}
