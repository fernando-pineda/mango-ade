use std::fs::DirBuilder;
use std::os::unix::fs::DirBuilderExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use mango_client::Client;
use mango_daemon::{Caller, DaemonConfig, DaemonError, EventSink, Service, Services, serve_until};
use mango_files::family::MAX_PAGE;
use mango_protocol::session::{
    Session, SessionId, SessionInfo, SessionRequest, SessionResponse, SplitDirection, TimelineEvent,
};
use mango_test_support::{Guard, Owner, is_alive, parent_pid};
use tokio::net::{UnixListener, UnixStream};
use tokio::sync::{mpsc, oneshot, watch};
use tokio::task::JoinHandle;

use crate::attach::{self, Attachments, Size};
use crate::config::{PlaceConfig, PlaceId, Target};
use crate::files;
use crate::place::{
    CommandError, DaemonUpdateResult, NewSession, PlaceSnapshot, PlaceStatus, Places, SessionState,
    Update,
};
use crate::test_daemon::{NoNetwork, TimelineSender, serve_mismatch, session_services};
use crate::watch::{BrowserOpened, Edge, Split};
use crate::zoom::{Zoom, ZoomChange};

#[cfg(target_os = "linux")]
mod display;

const DEADLINE: Duration = Duration::from_secs(15);
const SIZE: Size = Size { cols: 80, rows: 24 };

struct Host {
    dir: PathBuf,
    owner: Owner,
    guard: Option<Guard>,
}

impl Host {
    fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let name = format!(
            "mango-desktop-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        );
        let dir = std::env::temp_dir().join(name);
        DirBuilder::new().mode(0o700).create(&dir).unwrap();
        let owner = Owner::new(&dir, &dir.join("mango.sock"), &holder_program());
        Self {
            guard: Some(Guard::start("tests::teardown_guard", &owner)),
            owner,
            dir,
        }
    }

    fn socket(&self) -> PathBuf {
        self.dir.join("mango.sock")
    }

    fn state(&self) -> PathBuf {
        self.dir.join("state")
    }

    async fn create(&self, line: &str) -> SessionId {
        self.create_info(line).await.id
    }

    async fn create_info(&self, line: &str) -> SessionInfo {
        let mut client = Client::connect_unix(&self.socket()).await.unwrap();
        let request = SessionRequest::Create {
            parent: None,
            name: "test".to_owned(),
            cwd: None,
            command: command(line),
        };
        let SessionResponse::Created(info) = client.request::<Session>(request).await.unwrap()
        else {
            panic!("create failed");
        };
        info
    }
}

impl Drop for Host {
    fn drop(&mut self) {
        drop(self.guard.take());
        std::fs::remove_dir_all(&self.dir).unwrap();
    }
}

#[test]
#[ignore = "teardown guard, started by every Host"]
fn teardown_guard() {
    mango_test_support::guard();
}

fn holder_program() -> PathBuf {
    let test_binary = std::env::current_exe().unwrap();
    let profile = test_binary.parent().and_then(Path::parent).unwrap();
    profile.join("examples").join("test_daemon")
}

const KNOWN_SESSION: SessionId = SessionId(7);

const REFUSAL: &str = "session 7 is a worker of bot 1; bot workers cannot start sessions";

struct RefusesChildren;

impl Service for RefusesChildren {
    type Family = Session;

    async fn handle(
        &self,
        request: SessionRequest,
        _events: EventSink<Session>,
    ) -> SessionResponse {
        match request {
            SessionRequest::ListOwned => SessionResponse::OwnedSessions(Vec::new()),
            _ => SessionResponse::Sessions(Vec::new()),
        }
    }

    fn authorize(&self, _caller: Caller, request: &SessionRequest) -> Result<(), String> {
        match request {
            SessionRequest::Create {
                parent: Some(_), ..
            } => Err(REFUSAL.to_owned()),
            _ => Ok(()),
        }
    }
}

struct Daemon {
    shutdown: Option<oneshot::Sender<()>>,
    timeline: TimelineSender,
    browser_opened: mpsc::UnboundedSender<SessionId>,
    thread: Option<std::thread::JoinHandle<Result<(), DaemonError>>>,
}

#[derive(Clone, Copy)]
enum Served {
    Nothing,
    Sessions,
    RefusingChildren,
    #[cfg(target_os = "linux")]
    Display,
    #[cfg(target_os = "linux")]
    SessionsAndDisplay,
    #[cfg(target_os = "linux")]
    DisplayWithoutBatches,
}

impl Daemon {
    async fn start(host: &Host, served: Served) -> Self {
        let (shutdown, stopped) = oneshot::channel::<()>();
        let socket = host.socket();
        let state = host.state();
        let config = DaemonConfig {
            socket: socket.clone(),
            quic_port: None,
        };
        let (timeline, timeline_events) = mpsc::unbounded_channel();
        let recorder = timeline.clone();
        let (browser_opened, browser_opened_events) = mpsc::unbounded_channel();
        let browser_opened_for_display = browser_opened.clone();
        let thread = std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
                .unwrap();
            let served = runtime.block_on(async {
                let services = match served {
                    Served::Nothing => Services::new(),
                    Served::Sessions => session_services(
                        &state,
                        &config.socket,
                        holder_program(),
                        recorder,
                        timeline_events,
                        browser_opened_events,
                    )
                    .await
                    .unwrap(),
                    Served::RefusingChildren => Services::new().with(RefusesChildren).unwrap(),
                    #[cfg(target_os = "linux")]
                    Served::Display => Services::new()
                        .with(display::service(&state, browser_opened_for_display).await)
                        .unwrap(),
                    #[cfg(target_os = "linux")]
                    Served::SessionsAndDisplay => session_services(
                        &state,
                        &config.socket,
                        holder_program(),
                        recorder,
                        timeline_events,
                        browser_opened_events,
                    )
                    .await
                    .unwrap()
                    .with(display::service(&state, browser_opened_for_display).await)
                    .unwrap(),
                    #[cfg(target_os = "linux")]
                    Served::DisplayWithoutBatches => Services::new()
                        .with(display::DisplayWithoutBatches)
                        .unwrap(),
                };
                serve_until(config, NoNetwork, services, async {
                    let _ = stopped.await;
                })
                .await
            });
            runtime.shutdown_timeout(Duration::from_secs(1));
            served
        });
        within(async move {
            while std::os::unix::net::UnixStream::connect(&socket).is_err() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await;
        Self {
            shutdown: Some(shutdown),
            timeline,
            browser_opened,
            thread: Some(thread),
        }
    }

    fn record(&self, session: SessionId, event: TimelineEvent) {
        self.timeline.send((session, event)).unwrap();
    }

    fn notify_browser_opened(&self, session: SessionId) {
        self.browser_opened.send(session).unwrap();
    }

    async fn sessions(host: &Host) -> Self {
        Self::start(host, Served::Sessions).await
    }

    async fn stop(mut self) {
        self.shutdown.take().unwrap().send(()).unwrap();
        let thread = self.thread.take().unwrap();
        tokio::task::spawn_blocking(move || thread.join())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
    }
}

impl Drop for Daemon {
    fn drop(&mut self) {
        if let Some(shutdown) = self.shutdown.take() {
            let _ = shutdown.send(());
        }
        if let Some(thread) = self.thread.take()
            && thread.join().is_err()
        {
            eprintln!("the test daemon panicked");
        }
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
            id: PlaceId::local(),
            label: "local".to_owned(),
            target: Ok(Target::Unix(socket.to_owned())),
        };
        let places = Places::start(
            vec![config],
            Arc::new(move |snapshot: &PlaceSnapshot| {
                let _ = sender.send(snapshot.clone());
            }),
            Arc::new(|_: &Split| {}),
            Arc::new(|_: &BrowserOpened| {}),
            Arc::new(|_: &_| {}),
            Arc::new(|_: &PlaceId| {}),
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
        let connector = self.places.connector(PlaceId::local()).unwrap();
        let sink = Arc::new(move |frame: Vec<u8>| sender.send(frame).is_ok());
        attachments.attach(PlaceId::local(), connector, session, SIZE, false, sink);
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

#[test]
fn teardown_spares_a_process_whose_parent_is_not_a_holder() {
    let host = Host::new();
    let mut stray = Command::new("sleep")
        .arg("600")
        .process_group(0)
        .spawn()
        .unwrap();

    let owned = host.owner.owns(stray.id());
    host.owner.end_all();

    std::thread::sleep(Duration::from_millis(100));
    let alive = matches!(stray.try_wait(), Ok(None));
    stray.kill().unwrap();
    stray.wait().unwrap();
    assert!(!owned);
    assert!(alive);
}

#[tokio::test(flavor = "multi_thread")]
async fn teardown_proves_the_holder_and_group_of_its_own_session() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let pid = host.create_info("exec cat").await.pid;
    let holder = parent_pid(pid).unwrap();
    daemon.stop().await;

    assert!(host.owner.owns(holder));
    assert!(host.owner.owns(pid));
    host.owner.end_all();
    assert!(!is_alive(holder));
    assert!(!is_alive(pid));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_connected_place_tells_whether_it_runs_displays() {
    let without = Host::new();
    let daemon = Daemon::sessions(&without).await;
    let mut watch = Watch::local(&without.socket());
    let snapshot = watch.until(is_connected).await;
    assert!(matches!(
        snapshot.status,
        PlaceStatus::Connected { display: false, .. }
    ));
    daemon.stop().await;

    #[cfg(target_os = "linux")]
    {
        let with = Host::new();
        let daemon = Daemon::start(&with, Served::SessionsAndDisplay).await;
        let mut client = Client::connect_unix(&with.socket()).await.unwrap();
        let doctor = client
            .request::<mango_display::family::Display>(
                mango_display::family::DisplayRequest::Doctor,
            )
            .await
            .unwrap();
        let mango_display::family::DisplayResponse::Doctor(report) = doctor else {
            panic!("doctor failed: {doctor:?}");
        };
        let mut watch = Watch::local(&with.socket());
        let snapshot = watch.until(is_connected).await;
        assert!(matches!(
            snapshot.status,
            PlaceStatus::Connected { display, .. } if display == report.ready
        ));
        daemon.stop().await;
    }
}

#[cfg(target_os = "linux")]
#[test]
fn a_place_whose_display_stack_is_missing_shows_no_display() {
    let empty = std::env::temp_dir().join(format!("mango-desktop-no-tools-{}", std::process::id()));
    DirBuilder::new().mode(0o700).create(&empty).unwrap();
    let output = Command::new(std::env::current_exe().unwrap())
        .args(["--ignored", "--exact", "tests::child_without_display_tools"])
        .env("PATH", &empty)
        .output()
        .unwrap();
    std::fs::remove_dir(&empty).unwrap();
    assert!(
        String::from_utf8_lossy(&output.stdout).contains("1 passed"),
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread")]
#[ignore = "run by a_place_whose_display_stack_is_missing_shows_no_display with a PATH without tools"]
async fn child_without_display_tools() {
    let host = Host::new();
    let daemon = Daemon::start(&host, Served::SessionsAndDisplay).await;
    let mut watch = Watch::local(&host.socket());
    let snapshot = watch.until(is_connected).await;
    assert!(matches!(
        snapshot.status,
        PlaceStatus::Connected { display: false, .. }
    ));
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn missing_daemon_is_unreachable_until_it_starts() {
    let host = Host::new();
    let mut watch = Watch::local(&host.socket());
    watch
        .until(|snapshot| matches!(snapshot.status, PlaceStatus::Unreachable { .. }))
        .await;
    let daemon = Daemon::sessions(&host).await;
    host.create("exec cat").await;
    watch
        .until(|snapshot| is_connected(snapshot) && snapshot.sessions.len() == 1)
        .await;
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn stopped_daemon_is_lost_then_reconnects_with_its_sessions() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let session = host.create("exec cat").await;
    let mut watch = Watch::local(&host.socket());
    let first = watch.until(is_connected).await;
    assert_eq!(
        first
            .sessions
            .iter()
            .map(|listed| listed.id)
            .collect::<Vec<_>>(),
        [session.0]
    );
    daemon.stop().await;
    watch
        .until(|snapshot| matches!(snapshot.status, PlaceStatus::Lost { .. }))
        .await;
    let daemon = Daemon::sessions(&host).await;
    let again = watch.until(is_connected).await;
    assert_eq!(
        again
            .sessions
            .iter()
            .map(|listed| listed.id)
            .collect::<Vec<_>>(),
        [session.0]
    );
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn reconnect_skips_the_backoff_and_connects_at_once() {
    let host = Host::new();
    let mut watch = Watch::local(&host.socket());
    let unreachable =
        |snapshot: &PlaceSnapshot| matches!(snapshot.status, PlaceStatus::Unreachable { .. });
    watch.until(unreachable).await;
    watch.places.reconnect(PlaceId::local()).unwrap();
    watch
        .until(|snapshot| snapshot.status == PlaceStatus::Connecting)
        .await;
    watch.until(unreachable).await;
    let daemon = Daemon::sessions(&host).await;
    watch.places.reconnect(PlaceId::local()).unwrap();
    watch.until(is_connected).await;
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn reconnect_replaces_a_live_connection_and_keeps_its_sessions() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let session = host.create("exec cat").await;
    let mut watch = Watch::local(&host.socket());
    watch.until(is_connected).await;
    watch.places.reconnect(PlaceId::local()).unwrap();
    watch
        .until(|snapshot| snapshot.status == PlaceStatus::Connecting)
        .await;
    let again = watch.until(is_connected).await;
    assert_eq!(
        again
            .sessions
            .iter()
            .map(|listed| listed.id)
            .collect::<Vec<_>>(),
        [session.0]
    );
    assert!(matches!(
        watch.places.reconnect(PlaceId::parse("gone").unwrap()),
        Err(CommandError::UnknownPlace(_))
    ));
    daemon.stop().await;
}

const STARTUP_CONNECTIONS: usize = 3;

struct Freezer {
    socket: PathBuf,
    epoch: Arc<watch::Sender<u64>>,
    accepted: Arc<watch::Sender<usize>>,
    accepting: JoinHandle<()>,
}

impl Freezer {
    fn start(dir: &Path, target: PathBuf) -> Self {
        let socket = dir.join("freezer.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        let epoch = Arc::new(watch::Sender::new(0_u64));
        let accepted = Arc::new(watch::Sender::new(0_usize));
        let (epochs, counted) = (epoch.clone(), accepted.clone());
        let accepting = tokio::spawn(async move {
            while let Ok((inbound, _)) = listener.accept().await {
                counted.send_modify(|count| *count += 1);
                let Ok(outbound) = UnixStream::connect(&target).await else {
                    continue;
                };
                tokio::spawn(forward_until_frozen(inbound, outbound, epochs.subscribe()));
            }
        });
        Self {
            socket,
            epoch,
            accepted,
            accepting,
        }
    }

    async fn until_accepted(&self, count: usize) {
        within(
            self.accepted
                .subscribe()
                .wait_for(|accepted| *accepted >= count),
        )
        .await
        .unwrap();
    }

    fn freeze_open_connections(&self) {
        self.epoch.send_modify(|epoch| *epoch += 1);
    }
}

impl Drop for Freezer {
    fn drop(&mut self) {
        self.accepting.abort();
    }
}

async fn forward_until_frozen(
    mut inbound: UnixStream,
    mut outbound: UnixStream,
    mut epoch: watch::Receiver<u64>,
) {
    let born = *epoch.borrow_and_update();
    tokio::select! {
        biased;
        _ = epoch.wait_for(|now| *now != born) => {}
        _ = tokio::io::copy_bidirectional(&mut inbound, &mut outbound) => return,
    }
    std::future::pending::<()>().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn foreground_resume_replaces_a_frozen_connection_without_showing_it_lost() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let session = host.create("exec cat").await;
    let freezer = Freezer::start(&host.dir, host.socket());
    let mut watch = Watch::local(&freezer.socket);
    watch.until(is_connected).await;
    freezer.until_accepted(STARTUP_CONNECTIONS).await;

    watch.places.set_foreground(false);
    let connector = watch.places.connector(PlaceId::local()).unwrap();
    drop(within(connector.connect()).await.unwrap());
    freezer.freeze_open_connections();
    watch.places.set_foreground(true);

    let mut between = Vec::new();
    let again = within(async {
        loop {
            let snapshot = watch.updates.recv().await.unwrap();
            if is_connected(&snapshot) && !between.is_empty() {
                return snapshot;
            }
            if !is_connected(&snapshot) {
                between.push(snapshot.status);
            }
        }
    })
    .await;
    assert_eq!(between, [PlaceStatus::Connecting]);
    assert_eq!(
        again
            .sessions
            .iter()
            .map(|listed| listed.id)
            .collect::<Vec<_>>(),
        [session.0]
    );
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn newer_daemon_protocol_asks_to_update_the_app() {
    let host = Host::new();
    let socket = host.socket();
    let server = tokio::spawn(async move { serve_mismatch(&socket).await });
    let mut watch = Watch::local(&host.socket());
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
    let host = Host::new();
    let daemon = Daemon::start(&host, Served::Nothing).await;
    let mut watch = Watch::local(&host.socket());
    watch
        .until(|snapshot| snapshot.status == PlaceStatus::Unsupported)
        .await;
    let settle = tokio::time::sleep(Duration::from_millis(2500));
    tokio::pin!(settle);
    loop {
        tokio::select! {
            () = &mut settle => break,
            snapshot = watch.updates.recv() => {
                assert_eq!(snapshot.unwrap().status, PlaceStatus::Unsupported);
            }
        }
    }
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn created_session_is_listed_before_the_next_poll() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let mut watch = Watch::local(&host.socket());
    watch.until(is_connected).await;
    let created = watch
        .places
        .create(
            PlaceId::local(),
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
async fn closed_session_is_gone_before_the_next_poll() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let session = host.create("exec cat").await;
    let mut watch = Watch::local(&host.socket());
    watch
        .until(|snapshot| {
            snapshot
                .sessions
                .iter()
                .any(|listed| listed.id == session.0)
        })
        .await;
    watch.places.close(PlaceId::local(), session).await.unwrap();
    assert!(watch.places.snapshots()[0].sessions.is_empty());
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn renamed_session_is_listed_before_the_next_poll() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let session = host.create("exec cat").await;
    let mut watch = Watch::local(&host.socket());
    watch
        .until(|snapshot| {
            snapshot
                .sessions
                .iter()
                .any(|listed| listed.id == session.0)
        })
        .await;
    watch
        .places
        .rename(PlaceId::local(), session, " renamed ".to_owned())
        .await
        .unwrap();
    assert_eq!(watch.places.snapshots()[0].sessions[0].name, "renamed");
    let refused = watch
        .places
        .rename(PlaceId::local(), session, String::new())
        .await;
    assert!(
        matches!(refused, Err(CommandError::Refused(_))),
        "{refused:?}"
    );
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn refused_create_keeps_the_place_connected() {
    let host = Host::new();
    let daemon = Daemon::start(&host, Served::RefusingChildren).await;
    let mut watch = Watch::local(&host.socket());
    watch.until(is_connected).await;
    let child = || NewSession {
        parent: Some(KNOWN_SESSION),
        name: "shell".to_owned(),
        cwd: None,
        command: command("exec cat"),
    };
    for _ in 0..2 {
        let refused = watch.places.create(PlaceId::local(), child()).await;
        assert!(
            matches!(&refused, Err(CommandError::Refused(reason)) if reason == REFUSAL),
            "{refused:?}"
        );
    }
    while let Ok(snapshot) = watch.updates.try_recv() {
        assert!(is_connected(&snapshot), "{:?}", snapshot.status);
    }
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn folders_lists_only_directories_sorted_across_pages() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let root = host.dir.join("tree");
    let count = usize::try_from(MAX_PAGE).unwrap() + 5;
    for index in 0..count {
        std::fs::create_dir_all(root.join(format!("Dir{index:04}"))).unwrap();
    }
    std::fs::create_dir_all(root.join("alpha")).unwrap();
    std::fs::write(root.join("file.txt"), b"x").unwrap();
    let watch = Watch::local(&host.socket());
    let connector = watch.places.connector(PlaceId::local()).unwrap();

    let folders = within(files::folders(&connector, root.clone()))
        .await
        .unwrap();
    assert_eq!(folders.len(), count + 1);
    assert_eq!(folders[0], "alpha");
    assert_eq!(folders[1], "Dir0000");
    assert!(!folders.iter().any(|name| name == "file.txt"));

    let missing = within(files::folders(&connector, root.join("nope"))).await;
    assert!(matches!(missing, Err(CommandError::Refused(_))));
    let home = within(files::home(&connector)).await.unwrap();
    assert!(home.starts_with('/'));
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn attach_sends_snapshot_then_live_output() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let session = host.create("echo before-attach; exec cat").await;
    let watch = Watch::local(&host.socket());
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
        .input(PlaceId::local(), session, b"after-attach\n".to_vec())
        .await
        .unwrap();
    second.until_text("after-attach").await;
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn ended_session_sends_ended() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let session = host.create("read line; exit 0").await;
    let watch = Watch::local(&host.socket());
    let attachments = Attachments::default();
    let mut frames = watch.attach(&attachments, session);
    frames.until_tag(attach::SNAPSHOT).await;
    watch
        .places
        .input(PlaceId::local(), session, b"\n".to_vec())
        .await
        .unwrap();
    frames.until_tag(attach::ENDED).await;
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn attachments_survive_a_daemon_restart() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let mut sessions = Vec::new();
    for _ in 0..6 {
        sessions.push(host.create("exec cat").await);
    }
    let watch = Watch::local(&host.socket());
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
    let daemon = Daemon::sessions(&host).await;
    for frames in &mut streams {
        frames.until_tag(attach::SNAPSHOT).await;
    }
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn unknown_session_sends_ended() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let watch = Watch::local(&host.socket());
    let attachments = Attachments::default();
    let mut frames = watch.attach(&attachments, SessionId(999));
    assert_eq!(frames.next().await.0, attach::ENDED);
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn rapid_input_arrives_in_order_exactly_once() {
    let host = Host::new();
    let target = host.dir.join("typed");
    let daemon = Daemon::sessions(&host).await;
    let session = host
        .create(&format!("stty -echo; head -n 1 > '{}'", target.display()))
        .await;
    let mut watch = Watch::local(&host.socket());
    watch.until(is_connected).await;
    let expected: String = (0..300)
        .map(|index| char::from(b'a' + (index % 26) as u8))
        .collect();
    for byte in expected.bytes() {
        watch
            .places
            .input(PlaceId::local(), session, vec![byte])
            .await
            .unwrap();
    }
    watch
        .places
        .input(PlaceId::local(), session, b"\n".to_vec())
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

#[tokio::test(flavor = "multi_thread")]
async fn snapshot_carries_history_that_scrolled_off_the_screen() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let session = host
        .create("for n in $(seq 1 200); do echo history-line-$n; done; exec cat")
        .await;
    let watch = Watch::local(&host.socket());
    let attachments = Attachments::default();
    let mut first = watch.attach(&attachments, session);
    let snapshot = first.until_tag(attach::SNAPSHOT).await;
    if !String::from_utf8_lossy(&snapshot).contains("history-line-200") {
        first.until_text("history-line-200").await;
    }
    let mut second = watch.attach(&attachments, session);
    let snapshot = String::from_utf8_lossy(&second.until_tag(attach::SNAPSHOT).await).into_owned();
    assert!(snapshot.contains("history-line-1\r\n"));
    assert!(snapshot.contains("history-line-200"));
    assert!(!snapshot.starts_with("\x1bc"));
    daemon.stop().await;
}

async fn scrollback_total(socket: &Path, session: SessionId) -> u64 {
    let mut client = Client::connect_unix(socket).await.unwrap();
    let request = SessionRequest::Scrollback {
        session,
        start: 0,
        len: 0,
    };
    match client.request::<Session>(request).await.unwrap() {
        SessionResponse::Scrollback { total, .. } => total,
        other => panic!("unexpected scrollback response {other:?}"),
    }
}

async fn wait_scrollback_total(socket: &Path, session: SessionId, at_least: u64) -> u64 {
    let mut total = scrollback_total(socket, session).await;
    while total < at_least {
        total = within(async {
            loop {
                tokio::time::sleep(Duration::from_millis(50)).await;
                let now = scrollback_total(socket, session).await;
                if now > total {
                    return now;
                }
            }
        })
        .await;
    }
    total
}

#[tokio::test(flavor = "multi_thread")]
async fn attachment_that_falls_behind_reattaches_without_reporting_lost() {
    type Stall = (oneshot::Sender<()>, std::sync::mpsc::Receiver<()>);
    const FIRST_BEHIND: u64 = 16 * 1024 * 1024;
    const LAST_BEHIND: u64 = 256 * 1024 * 1024;
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let session = host.create("exec yes flood").await;
    let watch = Watch::local(&host.socket());
    let attachments = Attachments::default();
    let (sender, frames) = mpsc::unbounded_channel();
    let stall = Arc::new(Mutex::new(None::<Stall>));
    let sink = {
        let stall = Arc::clone(&stall);
        Arc::new(move |frame: Vec<u8>| {
            if frame[0] == attach::OUTPUT
                && let Some((stalled, released)) =
                    stall.lock().unwrap_or_else(PoisonError::into_inner).take()
            {
                let _ = stalled.send(());
                let _ = tokio::task::block_in_place(|| released.recv());
            }
            sender.send(frame).is_ok()
        })
    };
    let mut received = scrollback_total(&host.socket(), session).await;
    let connector = watch.places.connector(PlaceId::local()).unwrap();
    attachments.attach(PlaceId::local(), connector, session, SIZE, false, sink);
    let mut frames = Frames(frames);
    assert_eq!(frames.next().await.0, attach::SNAPSHOT);
    let mut behind = FIRST_BEHIND;
    loop {
        assert!(
            behind <= LAST_BEHIND,
            "not detached at {LAST_BEHIND} bytes behind"
        );
        let (stalled, stall_started) = oneshot::channel();
        let (release, released) = std::sync::mpsc::channel();
        *stall.lock().unwrap_or_else(PoisonError::into_inner) = Some((stalled, released));
        within(stall_started).await.unwrap();
        let target = wait_scrollback_total(&host.socket(), session, received + behind).await;
        release.send(()).unwrap();
        if reattached_before(&mut frames, &mut received, target).await {
            break;
        }
        behind *= 2;
    }
    daemon.stop().await;
}

async fn reattached_before(frames: &mut Frames, received: &mut u64, target: u64) -> bool {
    while *received < target {
        match frames.next().await {
            (attach::SNAPSHOT, _) => return true,
            (attach::OUTPUT, bytes) => *received += bytes.len() as u64,
            (tag, _) => panic!("unexpected frame {tag}"),
        }
    }
    false
}

#[tokio::test(flavor = "multi_thread")]
async fn input_after_a_daemon_restart_is_delivered() {
    let host = Host::new();
    let target = host.dir.join("typed");
    let daemon = Daemon::sessions(&host).await;
    let session = host
        .create(&format!("stty -echo; head -n 1 > '{}'", target.display()))
        .await;
    let mut watch = Watch::local(&host.socket());
    watch.until(is_connected).await;
    daemon.stop().await;
    watch
        .until(|snapshot| matches!(snapshot.status, PlaceStatus::Lost { .. }))
        .await;
    let daemon = Daemon::sessions(&host).await;
    watch.until(is_connected).await;
    watch
        .places
        .input(PlaceId::local(), session, b"after\n".to_vec())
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
    assert_eq!(typed, "after\n");
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn input_typed_while_the_daemon_is_down_is_dropped() {
    let host = Host::new();
    let target = host.dir.join("typed");
    let daemon = Daemon::sessions(&host).await;
    let session = host
        .create(&format!("stty -echo; head -n 1 > '{}'", target.display()))
        .await;
    let mut watch = Watch::local(&host.socket());
    watch.until(is_connected).await;
    daemon.stop().await;
    watch
        .until(|snapshot| matches!(snapshot.status, PlaceStatus::Lost { .. }))
        .await;
    watch
        .places
        .input(PlaceId::local(), session, b"stale\n".to_vec())
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(500)).await;
    let daemon = Daemon::sessions(&host).await;
    watch.until(is_connected).await;
    watch
        .places
        .input(PlaceId::local(), session, b"fresh\n".to_vec())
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
    assert_eq!(typed, "fresh\n");
    daemon.stop().await;
}

async fn split_until_delivered(
    socket: &Path,
    origin: SessionId,
    session: SessionId,
    splits: &mut mpsc::UnboundedReceiver<Split>,
) -> Split {
    within(async {
        loop {
            let mut client = Client::connect_unix(socket).await.unwrap();
            let request = SessionRequest::Layout {
                origin,
                session,
                direction: SplitDirection::Down,
            };
            let response = client.request::<Session>(request).await.unwrap();
            assert_eq!(response, SessionResponse::Accepted);
            if let Ok(Some(split)) =
                tokio::time::timeout(Duration::from_millis(200), splits.recv()).await
            {
                return split;
            }
        }
    })
    .await
}

#[tokio::test(flavor = "multi_thread")]
async fn layout_splits_reach_the_app_across_a_daemon_restart() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let origin = host.create("exec cat").await;
    let session = host.create("exec cat").await;
    let mut watch = Watch::local(&host.socket());
    watch.until(is_connected).await;
    let (sender, mut splits) = mpsc::unbounded_channel();
    crate::watch::start(
        PlaceId::local(),
        watch.places.connector(PlaceId::local()).unwrap(),
        Arc::new(move |split: &Split| {
            let _ = sender.send(split.clone());
        }),
        Arc::new(|_: &BrowserOpened| {}),
        Arc::new(|_, _| {}),
    );
    let expected = Split {
        place: PlaceId::local(),
        origin: origin.0,
        session: session.0,
        edge: Edge::Down,
    };

    let first = split_until_delivered(&host.socket(), origin, session, &mut splits).await;
    daemon.stop().await;
    let daemon = Daemon::sessions(&host).await;
    let after_restart = split_until_delivered(&host.socket(), origin, session, &mut splits).await;

    assert_eq!(first, expected);
    assert_eq!(after_restart, expected);
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn browser_opened_events_reach_the_app() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let session = host.create("exec cat").await;
    let mut watch = Watch::local(&host.socket());
    watch.until(is_connected).await;
    let (sender, mut opened) = mpsc::unbounded_channel();
    crate::watch::start(
        PlaceId::local(),
        watch.places.connector(PlaceId::local()).unwrap(),
        Arc::new(|_: &Split| {}),
        Arc::new(move |event: &BrowserOpened| {
            let _ = sender.send(event.clone());
        }),
        Arc::new(|_, _| {}),
    );

    let received = within(async {
        loop {
            daemon.notify_browser_opened(session);
            if let Ok(Some(event)) =
                tokio::time::timeout(Duration::from_millis(200), opened.recv()).await
            {
                return event;
            }
        }
    })
    .await;

    assert_eq!(
        received,
        BrowserOpened {
            place: PlaceId::local(),
            session: session.0,
        }
    );
    daemon.stop().await;
}

fn listed(snapshot: &PlaceSnapshot) -> Vec<u64> {
    snapshot.sessions.iter().map(|listed| listed.id).collect()
}

#[tokio::test]
async fn replacing_a_place_ends_its_attachments_and_follows_only_the_new_daemon() {
    let first = Host::new();
    let second = Host::new();
    let daemon_a = Daemon::sessions(&first).await;
    let daemon_b = Daemon::sessions(&second).await;
    let on_a = first.create("exec cat").await;
    let same_id_on_b = second.create("exec cat").await;
    let other_on_b = second.create("exec cat").await;
    assert_eq!(on_a, same_id_on_b);
    let mut watch = Watch::local(&first.socket());
    watch.until(is_connected).await;
    let attachments = Attachments::default();
    let mut old_pane = watch.attach(&attachments, on_a);
    old_pane.until_tag(attach::SNAPSHOT).await;

    let config = PlaceConfig {
        id: PlaceId::local(),
        label: "local".to_owned(),
        target: Ok(Target::Unix(second.socket())),
    };
    watch.places.replace(config, &attachments).await;

    old_pane.until_tag(attach::ENDED).await;
    assert!(old_pane.0.recv().await.is_none());
    watch
        .until(|snapshot| {
            is_connected(snapshot) && listed(snapshot) == [same_id_on_b.0, other_on_b.0]
        })
        .await;
    daemon_a.stop().await;
    tokio::time::sleep(crate::place::RETRY * 2).await;
    let snapshot = watch.places.snapshots().remove(0);
    assert!(is_connected(&snapshot), "{snapshot:?}");

    let mut new_pane = watch.attach(&attachments, same_id_on_b);
    new_pane.until_tag(attach::SNAPSHOT).await;
    watch
        .places
        .input(PlaceId::local(), same_id_on_b, b"reached b\n".to_vec())
        .await
        .unwrap();
    new_pane.until_text("reached b").await;
    daemon_b.stop().await;
}

mod opened_files;
mod paste;
mod timeline;
mod vault;

#[test]
fn zoom_stops_at_both_limits_and_survives_a_restart() {
    let host = Host::new();
    let file = host.dir.join("config").join("zoom");
    let zoom = Zoom::load(file.clone());
    assert_eq!(zoom.percent(), 100);
    let steps: Vec<u16> = (0..7)
        .map(|_| zoom.change(ZoomChange::In).unwrap())
        .collect();
    assert_eq!(steps, [110, 120, 130, 140, 150, 150, 150]);
    assert_eq!(Zoom::load(file.clone()).percent(), 150);
    for _ in 0..10 {
        zoom.change(ZoomChange::Out).unwrap();
    }
    assert_eq!(zoom.percent(), 70);
    assert_eq!(Zoom::load(file.clone()).percent(), 70);
    assert_eq!(zoom.change(ZoomChange::Reset).unwrap(), 100);
    assert_eq!(Zoom::load(file).percent(), 100);
}

#[test]
fn saved_zoom_outside_the_limits_or_unreadable_loads_within_them() {
    let host = Host::new();
    let file = host.dir.join("zoom");
    for (saved, loaded) in [("300", 150), ("10", 70), ("large", 100), ("", 100)] {
        std::fs::write(&file, saved).unwrap();
        assert_eq!(
            Zoom::load(file.clone()).percent(),
            loaded,
            "saved {saved:?}"
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn mobile_attach_presence_and_desktop_takeover_flow_through_places() {
    let host = Host::new();
    let _daemon = Daemon::sessions(&host).await;
    let session = host.create("exec cat").await;
    let mut watch = Watch::local(&host.socket());
    watch
        .until(|snapshot| {
            snapshot
                .sessions
                .iter()
                .any(|entry| entry.id == session.0 && !entry.mobile_viewing)
        })
        .await;

    let attachments = Attachments::default();
    let (sender, frames) = mpsc::unbounded_channel();
    let connector = watch.places.connector(PlaceId::local()).unwrap();
    let sink = Arc::new(move |frame: Vec<u8>| sender.send(frame).is_ok());
    let mobile_attachment = attachments.attach(
        PlaceId::local(),
        connector,
        session,
        Size { cols: 44, rows: 30 },
        true,
        sink,
    );
    let mut mobile_frames = Frames(frames);
    assert_eq!(mobile_frames.next().await.0, attach::SNAPSHOT);

    watch
        .until(|snapshot| {
            snapshot
                .sessions
                .iter()
                .any(|entry| entry.id == session.0 && entry.mobile_viewing)
        })
        .await;

    watch
        .places
        .takeover(PlaceId::local(), session, 120, 40)
        .await
        .unwrap();

    watch
        .until(|snapshot| {
            snapshot
                .sessions
                .iter()
                .any(|entry| entry.id == session.0 && !entry.mobile_viewing)
        })
        .await;

    loop {
        let (tag, _) = mobile_frames.next().await;
        if tag == attach::TAKEN_OVER {
            break;
        }
        assert_eq!(tag, attach::OUTPUT);
    }

    attachments.detach(mobile_attachment);
}

#[tokio::test(flavor = "multi_thread")]
async fn attachment_to_worker_that_exits_while_disconnected_sends_ended_and_cleans_up() {
    let host = Host::new();
    let trigger = host.dir.join("stop-worker");
    let daemon = Daemon::sessions(&host).await;
    let parent = host.create_info("exec cat").await;
    let mut client = Client::connect_unix(&host.socket()).await.unwrap();
    let SessionResponse::Created(worker) = client
        .request::<Session>(SessionRequest::Create {
            parent: Some(parent.id),
            name: "multi-provider-cli".to_owned(),
            cwd: None,
            command: command(&format!(
                "while [ ! -f '{}' ]; do sleep 0.05; done; exit 0",
                trigger.display()
            )),
        })
        .await
        .unwrap()
    else {
        panic!("worker create failed");
    };
    assert_eq!(
        client
            .request::<Session>(SessionRequest::Status {
                session: worker.id,
                state: mango_protocol::session::AgentState::Working,
                text: Some("building".to_owned()),
            })
            .await
            .unwrap(),
        SessionResponse::Accepted
    );

    let mut watch = Watch::local(&host.socket());
    watch
        .until(|snapshot| {
            is_connected(snapshot)
                && snapshot
                    .sessions
                    .iter()
                    .any(|entry| entry.id == worker.id.0 && entry.running)
        })
        .await;
    let attachments = Attachments::default();
    let mut frames = watch.attach(&attachments, worker.id);
    frames.until_tag(attach::SNAPSHOT).await;
    assert_eq!(attachments.len(), 1);

    let worker_holder = parent_pid(worker.pid).unwrap();
    daemon.stop().await;
    watch
        .until(|snapshot| matches!(snapshot.status, PlaceStatus::Lost { .. }))
        .await;
    frames.until_tag(attach::LOST).await;

    std::fs::write(&trigger, b"stop").unwrap();
    within(async {
        while is_alive(worker.pid) || is_alive(worker_holder) {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await;

    let daemon = Daemon::sessions(&host).await;
    let reconnected = watch
        .until(|snapshot| {
            is_connected(snapshot)
                && snapshot.sessions.iter().any(|entry| {
                    entry.id == worker.id.0
                        && !entry.running
                        && entry.state == Some(SessionState::Done)
                })
        })
        .await;
    assert_eq!(reconnected.sessions.len(), 2);

    frames.until_tag(attach::ENDED).await;
    within(async {
        while attachments.len() != 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await;

    watch
        .places
        .close(PlaceId::local(), worker.id)
        .await
        .unwrap();
    let after_close = watch
        .until(|snapshot| is_connected(snapshot) && listed(snapshot) == [parent.id.0])
        .await;
    assert_eq!(listed(&after_close), [parent.id.0]);
    daemon.stop().await;
}

#[tokio::test]
async fn update_daemon_reports_unsupported_on_pre_feature_daemon_without_lost_flash() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let mut watch = Watch::local(&host.socket());
    watch.until(is_connected).await;

    let result = watch
        .places
        .update_daemon(PlaceId::local(), "v1.5.0".to_owned())
        .await
        .unwrap();
    assert_eq!(result, DaemonUpdateResult::Unsupported);

    let reconnected = watch.until(is_connected).await;
    assert!(matches!(reconnected.status, PlaceStatus::Connected { .. }));
    daemon.stop().await;
}

#[tokio::test]
async fn update_daemon_restarts_calmly_without_dropping_session_attachment() {
    use mango_daemon::{EventSink, Service};
    use mango_protocol::update::{Update as UpdateFamily, UpdateRequest, UpdateResponse};

    struct FakeUpdater;

    impl Service for FakeUpdater {
        type Family = UpdateFamily;

        async fn handle(
            &self,
            request: UpdateRequest,
            _events: EventSink<UpdateFamily>,
        ) -> UpdateResponse {
            match request {
                UpdateRequest::Install { tag } => UpdateResponse::AlreadyCurrent {
                    version: tag.trim_start_matches('v').to_owned(),
                },
                UpdateRequest::RestartSelf => UpdateResponse::AlreadyCurrent {
                    version: env!("CARGO_PKG_VERSION").to_owned(),
                },
            }
        }
    }

    let host = Host::new();
    let (shutdown, stopped) = oneshot::channel::<()>();
    let socket = host.socket();
    let state = host.state();
    let config = DaemonConfig {
        socket: socket.clone(),
        quic_port: None,
    };
    let (timeline, timeline_events) = mpsc::unbounded_channel();
    let (_browser_opened, browser_opened_events) = mpsc::unbounded_channel();
    let thread = std::thread::spawn(move || {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .unwrap();
        let served = runtime.block_on(async {
            let services = session_services(
                &state,
                &config.socket,
                holder_program(),
                timeline,
                timeline_events,
                browser_opened_events,
            )
            .await
            .unwrap()
            .with(FakeUpdater)
            .unwrap();
            serve_until(config, NoNetwork, services, async {
                let _ = stopped.await;
            })
            .await
        });
        runtime.shutdown_timeout(Duration::from_secs(1));
        served
    });
    let wait_sock = socket.clone();
    within(async move {
        while std::os::unix::net::UnixStream::connect(&wait_sock).is_err() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await;

    let mut watch = Watch::local(&socket);
    watch.until(is_connected).await;

    let result = watch
        .places
        .update_daemon(PlaceId::local(), "v1.4.0".to_owned())
        .await
        .unwrap();
    assert_eq!(
        result,
        DaemonUpdateResult::AlreadyCurrent {
            version: "1.4.0".to_owned()
        }
    );

    let after = watch.until(is_connected).await;
    assert!(matches!(after.status, PlaceStatus::Connected { .. }));

    let _ = shutdown.send(());
    thread.join().unwrap().unwrap();
}

#[tokio::test]
async fn places_keep_host_first_remotes_in_order_and_local_last_across_install_and_remove() {
    let host = Host::new();
    let removed = Arc::new(Mutex::new(Vec::new()));
    let removed_by_place = removed.clone();
    let places = Places::start(
        vec![
            PlaceConfig {
                id: PlaceId::host(),
                label: "vps".to_owned(),
                target: Ok(Target::Unix(host.socket())),
            },
            PlaceConfig {
                id: PlaceId::parse("render").unwrap(),
                label: "render".to_owned(),
                target: Ok(Target::Unix(host.socket())),
            },
            PlaceConfig {
                id: PlaceId::local(),
                label: "local".to_owned(),
                target: Ok(Target::Unix(host.socket())),
            },
        ],
        Arc::new(|_| {}),
        Arc::new(|_: &Split| {}),
        Arc::new(|_: &BrowserOpened| {}),
        Arc::new(|_: &_| {}),
        Arc::new(move |place: &PlaceId| {
            removed_by_place.lock().unwrap().push(place.clone());
        }),
    );
    let order = |places: &Places| -> Vec<String> {
        places
            .snapshots()
            .into_iter()
            .map(|snapshot| snapshot.place.as_str().to_owned())
            .collect()
    };
    assert_eq!(order(&places), ["host", "render", "local"]);

    places.install_place(PlaceConfig {
        id: PlaceId::parse("build-box").unwrap(),
        label: "Build Box".to_owned(),
        target: Ok(Target::Unix(host.socket())),
    });
    assert_eq!(order(&places), ["host", "render", "build-box", "local"]);

    let attachments = Attachments::default();
    places
        .remove_place(&PlaceId::parse("build-box").unwrap(), &attachments)
        .await;
    assert_eq!(order(&places), ["host", "render", "local"]);
    assert_eq!(
        removed.lock().unwrap().as_slice(),
        &[PlaceId::parse("build-box").unwrap()]
    );

    places.remove_place(&PlaceId::host(), &attachments).await;
    assert_eq!(order(&places), ["render", "local"]);
    assert_eq!(
        removed.lock().unwrap().as_slice(),
        &[PlaceId::parse("build-box").unwrap(), PlaceId::host()]
    );
}
