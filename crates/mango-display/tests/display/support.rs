use std::collections::HashMap;
use std::fs::DirBuilder;
use std::net::{Ipv4Addr, SocketAddr, UdpSocket};
use std::os::linux::net::SocketAddrExt;
use std::os::unix::fs::DirBuilderExt;
use std::os::unix::net::{SocketAddr as UnixSocketAddr, UnixStream};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use mango_client::Client;
use mango_daemon::{Callers, DaemonConfig, DaemonError, Evidence, Services, serve_until};
use mango_display::family::{
    Action, ActionOutput, Check, Display, DisplayEvent, DisplayInfo, DisplayRequest,
    DisplayResponse, DoctorReport, Point, Surface, Target, VideoFrame, WatchId,
};
use mango_display::{DisplayService, LoginPath};
use mango_protocol::bots::BotId;
use mango_protocol::session::{SessionId, SessionKey, TimelineEvent};
use mango_transport::{IdentityError, IdentitySource, LocalNode, UserId};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;
use x11rb::connection::Connection;
use x11rb::protocol::randr::ConnectionExt as _;
use x11rb::protocol::xproto::{AtomEnum, ConnectionExt as _, MapState};
use x11rb::rust_connection::{DefaultStream, RustConnection};

pub const IDLE_NEVER: Duration = Duration::from_secs(3600);
const OWNER: UserId = UserId(1001);
const FAKE_NODE: Ipv4Addr = Ipv4Addr::new(127, 0, 0, 1);
const WAIT_STEP: Duration = Duration::from_millis(50);
const EVENT_TIMEOUT: Duration = Duration::from_secs(20);
const XAUTH_COOKIE_LENGTH: usize = 16;

pub fn agent(id: u64) -> Target {
    Target::Agent(SessionId(id))
}

pub fn bot(id: u64) -> Target {
    Target::Bot(BotId(id))
}

#[derive(Clone)]
struct FakeIdentity;

impl IdentitySource for FakeIdentity {
    async fn local(&self) -> Result<LocalNode, IdentityError> {
        Ok(LocalNode {
            user: OWNER,
            ipv4: FAKE_NODE,
        })
    }

    async fn whois(&self, _peer: SocketAddr) -> Result<Option<UserId>, IdentityError> {
        Ok(None)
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

pub struct TempDir(PathBuf);

impl TempDir {
    pub fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let name = format!(
            "mango-display-test-{}-{}",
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

pub struct Cleanup {
    state_dir: PathBuf,
}

impl Drop for Cleanup {
    fn drop(&mut self) {
        if !self.state_dir.join("state.json").exists() {
            return;
        }
        let instance = instance(&self.state_dir);
        let listed = match Command::new("systemctl")
            .args([
                "--user",
                "list-units",
                "--plain",
                "--no-legend",
                "--type=slice",
            ])
            .arg(format!("mango-{instance}_*"))
            .output()
        {
            Ok(listed) => listed,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
            Err(error) => panic!("cannot list mango slices: {error}"),
        };
        let units: Vec<String> = String::from_utf8_lossy(&listed.stdout)
            .lines()
            .filter_map(|line| line.split_whitespace().next())
            .map(str::to_owned)
            .collect();
        if !units.is_empty() {
            let stopped = Command::new("systemctl")
                .args(["--user", "stop"])
                .args(&units)
                .status()
                .unwrap();
            assert!(stopped.success());
        }
    }
}

pub struct Harness {
    pub client: Client,
    pub state: PathBuf,
    timeline: mpsc::UnboundedReceiver<(SessionId, TimelineEvent)>,
    browser_opened: mpsc::UnboundedReceiver<SessionId>,
    pub service: DisplayService,
    daemon: Option<Daemon>,
    _cleanup: Cleanup,
    _dir: TempDir,
}

struct Daemon {
    shutdown: oneshot::Sender<()>,
    task: JoinHandle<Result<(), DaemonError>>,
}

impl Harness {
    pub async fn start(idle_timeout: Duration) -> Self {
        let dir = TempDir::new();
        let state = dir.path().join("state");
        let cleanup = Cleanup {
            state_dir: state.clone(),
        };
        let (client, service, daemon, timeline, browser_opened) =
            start_daemon(dir.path(), &state, idle_timeout).await;
        Self {
            client,
            state,
            timeline,
            browser_opened,
            service,
            daemon: Some(daemon),
            _cleanup: cleanup,
            _dir: dir,
        }
    }

    pub async fn restart(&mut self, idle_timeout: Duration) {
        self.stop_daemon().await;
        let socket_dir = self.state.parent().unwrap().to_owned();
        let (client, service, daemon, timeline, browser_opened) =
            start_daemon(&socket_dir, &self.state, idle_timeout).await;
        self.client = client;
        self.timeline = timeline;
        self.browser_opened = browser_opened;
        self.service = service;
        self.daemon = Some(daemon);
    }

    pub fn recorded(&mut self) -> Vec<(SessionId, TimelineEvent)> {
        std::iter::from_fn(|| self.timeline.try_recv().ok()).collect()
    }

    pub fn browser_opened(&mut self) -> Vec<SessionId> {
        std::iter::from_fn(|| self.browser_opened.try_recv().ok()).collect()
    }

    pub async fn another_client(&self) -> Client {
        Client::connect_unix(&self.state.parent().unwrap().join("mango.sock"))
            .await
            .unwrap()
    }

    pub async fn session_client(&self) -> Client {
        Client::connect_unix_as(
            &self.state.parent().unwrap().join("mango.sock"),
            Some(SessionKey("session".to_owned())),
        )
        .await
        .unwrap()
    }

    async fn stop_daemon(&mut self) {
        let daemon = self.daemon.take().unwrap();
        daemon.shutdown.send(()).unwrap();
        daemon.task.await.unwrap().unwrap();
    }

    pub async fn request(&mut self, request: DisplayRequest) -> DisplayResponse {
        self.client.request::<Display>(request).await.unwrap()
    }

    pub async fn act(&mut self, target: Target, action: Action) -> ActionOutput {
        match self.request(DisplayRequest::Act { target, action }).await {
            DisplayResponse::Acted(output) => output,
            other => panic!("action failed: {other:?}"),
        }
    }

    pub async fn screenshot(&mut self, target: Target) -> Image {
        match self.act(target, Action::Screenshot).await {
            ActionOutput::Screenshot(shot) => Image::decode(&shot.png, shot.width, shot.height),
            other => panic!("not a screenshot: {other:?}"),
        }
    }

    pub async fn cursor(&mut self, target: Target) -> Point {
        match self.act(target, Action::CursorPosition).await {
            ActionOutput::CursorPosition(point) => point,
            other => panic!("not a cursor position: {other:?}"),
        }
    }

    pub async fn displays(&mut self) -> Vec<Shown> {
        match self.request(DisplayRequest::List).await {
            DisplayResponse::Displays(displays) => displays.into_iter().map(Shown::from).collect(),
            other => panic!("list failed: {other:?}"),
        }
    }

    pub async fn display(&mut self, target: Target) -> Shown {
        self.displays()
            .await
            .into_iter()
            .find(|display| display.target == target)
            .unwrap_or_else(|| panic!("no display for {target:?}"))
    }

    pub async fn open(
        &mut self,
        target: Target,
        url: &str,
        profile: Option<&str>,
    ) -> DisplayResponse {
        self.request(DisplayRequest::OpenUrl {
            target,
            url: url.to_owned(),
            profile: profile.map(str::to_owned),
        })
        .await
    }

    pub async fn close(&mut self, target: Target) {
        assert_eq!(
            self.request(DisplayRequest::Close { target }).await,
            DisplayResponse::Closed
        );
    }

    pub async fn doctor(&mut self) -> DoctorReport {
        match self.request(DisplayRequest::Doctor).await {
            DisplayResponse::Doctor(report) => report,
            other => panic!("doctor failed: {other:?}"),
        }
    }

    pub async fn has_stack(&mut self, needs_chrome: bool) -> bool {
        let report = self.doctor().await;
        let mut needed = vec![
            check(&report, "xvfb"),
            check(&report, "systemd-scope"),
            check(&report, "xtest"),
        ];
        if needs_chrome {
            needed.push(check(&report, "chrome"));
        }
        if needed.iter().all(|check| **check == Check::Ok) {
            return true;
        }
        assert!(
            std::env::var_os("CI").is_some(),
            "display stack missing: {report:?}"
        );
        eprintln!("skipping, display stack missing on CI: {report:?}");
        false
    }

    pub async fn has_video_stack(&mut self) -> bool {
        if !self.has_stack(false).await {
            return false;
        }
        let report = self.doctor().await;
        if *check(&report, "ffmpeg") == Check::Ok {
            return true;
        }
        assert!(
            std::env::var_os("CI").is_some(),
            "ffmpeg missing: {report:?}"
        );
        eprintln!("skipping, ffmpeg missing on CI: {report:?}");
        false
    }

    pub async fn watch(&self, target: Target) -> Watcher {
        self.watch_tab(target, None).await
    }

    pub async fn watch_tab(
        &self,
        target: Target,
        tab: Option<mango_display::family::TabId>,
    ) -> Watcher {
        let mut client = self.another_client().await;
        let (started, watching) = oneshot::channel();
        let (sender, events) = mpsc::unbounded_channel();
        let task = tokio::spawn(async move {
            let (response, mut stream) = client
                .request_stream::<Display>(DisplayRequest::Watch { target, tab })
                .await
                .unwrap();
            let DisplayResponse::Watching(id) = response else {
                panic!("watch failed: {response:?}");
            };
            started.send(id).unwrap();
            while let Some(event) = stream.next().await {
                if sender.send(event.unwrap()).is_err() {
                    return;
                }
            }
        });
        Watcher {
            id: watching.await.unwrap(),
            events,
            task,
        }
    }
}

pub struct Watcher {
    pub id: WatchId,
    events: mpsc::UnboundedReceiver<DisplayEvent>,
    task: JoinHandle<()>,
}

impl Watcher {
    pub async fn next(&mut self) -> DisplayEvent {
        tokio::time::timeout(EVENT_TIMEOUT, self.events.recv())
            .await
            .expect("no display event in time")
            .expect("watch stream ended")
    }

    pub async fn frame(&mut self) -> VideoFrame {
        loop {
            match self.next().await {
                DisplayEvent::Frame(frame) => return frame,
                DisplayEvent::Page(_) => {}
                other => panic!("not a frame: {other:?}"),
            }
        }
    }

    pub fn drain_frames(&mut self) -> Vec<VideoFrame> {
        let mut frames = Vec::new();
        while let Ok(event) = self.events.try_recv() {
            match event {
                DisplayEvent::Frame(frame) => frames.push(frame),
                DisplayEvent::Page(_) => {}
                other => panic!("not a frame: {other:?}"),
            }
        }
        frames
    }
}

impl Drop for Watcher {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn start_daemon(
    dir: &Path,
    state: &Path,
    idle_timeout: Duration,
) -> (
    Client,
    DisplayService,
    Daemon,
    mpsc::UnboundedReceiver<(SessionId, TimelineEvent)>,
    mpsc::UnboundedReceiver<SessionId>,
) {
    let socket = dir.join("mango.sock");
    let (recorder, timeline) = mpsc::unbounded_channel();
    let (browser_opened_tx, browser_opened) = mpsc::unbounded_channel();
    let no_login_path: LoginPath = Arc::new(|| Box::pin(async { None }));
    let service = DisplayService::new(
        state.to_owned(),
        state.join("bots"),
        idle_timeout,
        no_login_path,
        recorder,
        browser_opened_tx,
    )
    .await
    .unwrap();
    let services = Services::new()
        .with(service.clone())
        .unwrap()
        .identify_with(KeyedCallers);
    let quic_port = UdpSocket::bind((FAKE_NODE, 0))
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let (shutdown, stopped) = oneshot::channel();
    let config = DaemonConfig {
        socket: socket.clone(),
        quic_port: Some(quic_port),
    };
    let task = tokio::spawn(serve_until(config, FakeIdentity, services, async {
        stopped.await.unwrap();
    }));
    wait_until(|| socket.exists()).await;
    let client = Client::connect_unix(&socket).await.unwrap();
    (
        client,
        service,
        Daemon { shutdown, task },
        timeline,
        browser_opened,
    )
}

pub fn run_child(test: &str, env: &[(&str, std::ffi::OsString)]) {
    let output = Command::new(std::env::current_exe().unwrap())
        .args(["--ignored", "--exact", test, "--nocapture"])
        .envs(env.iter().map(|(key, value)| (key, value)))
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{test} failed:\n{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(String::from_utf8_lossy(&output.stdout).contains("1 passed"));
}

pub async fn wait_until(mut ready: impl FnMut() -> bool) {
    let deadline = tokio::time::Instant::now() + EVENT_TIMEOUT;
    while tokio::time::Instant::now() < deadline {
        if ready() {
            return;
        }
        tokio::time::sleep(WAIT_STEP).await;
    }
    panic!("condition not reached");
}

pub struct Image {
    pub width: u32,
    pub height: u32,
    rgb: Vec<u8>,
}

impl Image {
    fn decode(png_bytes: &[u8], width: u16, height: u16) -> Self {
        let decoder = png::Decoder::new(std::io::Cursor::new(png_bytes));
        let mut reader = decoder.read_info().unwrap();
        let mut rgb = vec![0; reader.output_buffer_size().unwrap()];
        let frame = reader.next_frame(&mut rgb).unwrap();
        assert_eq!(frame.color_type, png::ColorType::Rgb);
        assert_eq!(
            (frame.width, frame.height),
            (u32::from(width), u32::from(height))
        );
        rgb.truncate(frame.buffer_size());
        Self {
            width: frame.width,
            height: frame.height,
            rgb,
        }
    }

    pub fn lit_pixels(&self) -> usize {
        self.rgb
            .as_chunks::<3>()
            .0
            .iter()
            .filter(|pixel| pixel.iter().any(|value| *value > 0))
            .count()
    }
}

pub fn pids_in(cgroup: &Path) -> Vec<u32> {
    let Ok(entries) = std::fs::read_dir(cgroup) else {
        return Vec::new();
    };
    let mut pids: Vec<u32> = std::fs::read_to_string(cgroup.join("cgroup.procs"))
        .unwrap_or_default()
        .lines()
        .map(|line| line.parse().unwrap())
        .collect();
    for entry in entries {
        let path = entry.unwrap().path();
        if path.is_dir() {
            pids.extend(pids_in(&path));
        }
    }
    pids
}

pub fn cgroup_of(slice: &str) -> PathBuf {
    let output = Command::new("systemctl")
        .args(["--user", "show", "-p", "ControlGroup", "--value", slice])
        .output()
        .unwrap();
    let path = String::from_utf8(output.stdout).unwrap();
    Path::new("/sys/fs/cgroup").join(path.trim().trim_start_matches('/'))
}

pub fn processes_naming(state: &Path) -> Vec<String> {
    let needle = state.display().to_string();
    std::fs::read_dir("/proc")
        .unwrap()
        .filter_map(|entry| {
            let cmdline = std::fs::read(entry.ok()?.path().join("cmdline")).ok()?;
            let cmdline = String::from_utf8_lossy(&cmdline).replace('\0', " ");
            cmdline.contains(&needle).then_some(cmdline)
        })
        .collect()
}

pub fn encoders_in(cgroup: &Path) -> Vec<u32> {
    pids_in(cgroup)
        .into_iter()
        .filter(|pid| {
            is_running(*pid)
                && std::fs::read_to_string(format!("/proc/{pid}/comm"))
                    .is_ok_and(|command| command.trim() == "ffmpeg")
        })
        .collect()
}

pub fn pointer_mask(state: &Path, target: Target, number: u32) -> u16 {
    let (conn, root) = connect_display(state, target, number);
    u16::from(conn.query_pointer(root).unwrap().reply().unwrap().mask)
}

pub fn chrome_windows(state: &Path, target: Target, number: u32) -> usize {
    chrome_window_sizes(state, target, number).len()
}

pub fn chrome_has_focus(state: &Path, target: Target, number: u32) -> bool {
    let (conn, _) = connect_display(state, target, number);
    let focus = conn.get_input_focus().unwrap().reply().unwrap().focus;
    conn.get_property(false, focus, AtomEnum::WM_CLASS, AtomEnum::STRING, 0, 64)
        .unwrap()
        .reply()
        .is_ok_and(|reply| {
            String::from_utf8_lossy(&reply.value)
                .to_lowercase()
                .contains("google-chrome")
        })
}

pub fn chrome_window_sizes(state: &Path, target: Target, number: u32) -> Vec<(u16, u16)> {
    let (conn, root) = connect_display(state, target, number);
    let windows = conn.query_tree(root).unwrap().reply().unwrap().children;
    windows
        .into_iter()
        .filter(|window| {
            let viewable = conn
                .get_window_attributes(*window)
                .unwrap()
                .reply()
                .is_ok_and(|attributes| attributes.map_state == MapState::VIEWABLE);
            let class = conn
                .get_property(false, *window, AtomEnum::WM_CLASS, AtomEnum::STRING, 0, 64)
                .unwrap()
                .reply()
                .map(|reply| String::from_utf8_lossy(&reply.value).to_lowercase())
                .unwrap_or_default();
            viewable && class.contains("google-chrome")
        })
        .filter_map(|window| {
            let geometry = conn.get_geometry(window).unwrap().reply().ok()?;
            Some((geometry.width, geometry.height))
        })
        .collect()
}

pub fn randr_mode_count(state: &Path, target: Target, number: u32) -> usize {
    let (conn, root) = connect_display(state, target, number);
    conn.randr_get_screen_resources(root)
        .unwrap()
        .reply()
        .unwrap()
        .modes
        .len()
}

fn connect_display(state: &Path, target: Target, number: u32) -> (RustConnection, u32) {
    let key = match target {
        Target::Owner => "owner".to_owned(),
        Target::Agent(session) => format!("s{}", session.0),
        Target::Bot(bot) => format!("b{}", bot.0),
    };
    let entry = std::fs::read(state.join("displays").join(key).join("xauthority")).unwrap();
    let cookie = entry[entry.len() - XAUTH_COOKIE_LENGTH..].to_vec();
    let address = UnixSocketAddr::from_abstract_name(format!("/tmp/.X11-unix/X{number}")).unwrap();
    let (stream, _) =
        DefaultStream::from_unix_stream(UnixStream::connect_addr(&address).unwrap()).unwrap();
    let conn = RustConnection::connect_to_stream_with_auth_info(
        stream,
        0,
        b"MIT-MAGIC-COOKIE-1".to_vec(),
        cookie,
    )
    .unwrap();
    let root = conn.setup().roots[0].root;
    (conn, root)
}

pub fn instance(state: &Path) -> String {
    let state: serde_json::Value =
        serde_json::from_slice(&std::fs::read(state.join("state.json")).unwrap()).unwrap();
    state["instance"].as_str().unwrap().to_owned()
}

pub fn is_running(pid: u32) -> bool {
    std::fs::read_to_string(format!("/proc/{pid}/stat"))
        .ok()
        .and_then(|stat| {
            let (_, after_command) = stat.rsplit_once(')')?;
            after_command
                .split_whitespace()
                .next()
                .map(|state| state != "Z")
        })
        .unwrap_or(false)
}

pub struct TestPage {
    pub url: String,
    events: mpsc::UnboundedReceiver<(String, String)>,
}

const PAGE: &str = r#"<!doctype html>
<html><head><title>mango test page</title></head>
<body style="margin:0;height:6000px;width:3000px;background:#fff">
<input id="field" style="position:fixed;top:0;left:0;width:100%;height:200px;font-size:40px">
<script>
const report = (kind, value) => fetch(`/event?kind=${kind}&value=${encodeURIComponent(value)}`);
report('cookie', document.cookie);
report('webdriver', String(navigator.webdriver));
report('webgl', document.createElement('canvas').getContext('webgl') ? 'on' : 'off');
if (location.search.includes('set=1')) {
  document.cookie = 'mango=kept; max-age=86400; path=/';
  report('cookie-set', document.cookie);
}
addEventListener('click', e => report('click', `${e.screenX},${e.screenY}`));
addEventListener('dblclick', e => report('dblclick', `${e.screenX},${e.screenY}`));
addEventListener('mousedown', e => report('mousedown', `${e.screenX},${e.screenY}`));
addEventListener('mouseup', e => report('mouseup', `${e.screenX},${e.screenY}`));
addEventListener('keydown', e => report('keydown', (e.shiftKey ? 'shift+' : '') + e.key));
addEventListener('scroll', () => report('scroll', `${scrollX},${scrollY}`));
addEventListener('scrollend', () => report('scrollend', `${scrollX},${scrollY}`));
field.addEventListener('input', () => report('input', field.value));
</script></body></html>"#;

impl TestPage {
    pub async fn serve() -> Self {
        Self::serve_html(PAGE).await
    }

    pub async fn serve_html(page: &'static str) -> Self {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        let (sender, events) = mpsc::unbounded_channel();
        let served = url.clone();
        tokio::spawn(async move {
            loop {
                let (mut stream, _) = listener.accept().await.unwrap();
                let sender = sender.clone();
                let home = served.clone();
                tokio::spawn(async move {
                    let request = read_request(&mut stream).await;
                    let path = request.split_whitespace().nth(1).unwrap_or("/").to_owned();
                    if path.starts_with("/hang") {
                        std::future::pending::<()>().await;
                    }
                    let (status, kind, body) = match path.strip_prefix("/event?") {
                        Some(query) => {
                            let fields = parse_query(query);
                            sender
                                .send((fields["kind"].clone(), fields["value"].clone()))
                                .unwrap();
                            ("204 No Content", "text/html", String::new())
                        }
                        None if path.starts_with("/away") => {
                            ("307 Temporary Redirect", "text/html", String::new())
                        }
                        None if path.starts_with("/api/") => {
                            let _ = sender.send(("served".to_owned(), path.clone()));
                            ("200 OK", "application/json", echo(&request, &path))
                        }
                        None if path.starts_with("/?") || path == "/" => {
                            ("200 OK", "text/html", page.to_owned())
                        }
                        None => ("404 Not Found", "text/html", String::new()),
                    };
                    let elsewhere = path
                        .strip_prefix("/away")
                        .map(|rest| {
                            format!(
                                "location: {}{rest}\r\n",
                                home.replace("127.0.0.1", "localhost").trim_end_matches('/')
                            )
                        })
                        .unwrap_or_default();
                    let response = format!(
                        "HTTP/1.1 {status}\r\ncontent-type: {kind}\r\ncache-control: no-store\r\nx-served-by: mango-test\r\n{elsewhere}content-length: {}\r\nconnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    stream.write_all(response.as_bytes()).await.unwrap();
                });
            }
        });
        Self { url, events }
    }

    pub async fn arrives(&mut self, kind: &str, value: &str, timeout: Duration) -> bool {
        self.next_matching(timeout, |got_kind, got_value| {
            got_kind == kind && got_value == value
        })
        .await
        .is_ok()
    }

    pub async fn expect(&mut self, kind: &str, value: &str) {
        let seen = self
            .next_matching(EVENT_TIMEOUT, |got_kind, got_value| {
                got_kind == kind && got_value == value
            })
            .await;
        if let Err(seen) = seen {
            panic!("no {kind}={value} event, saw {seen:?}");
        }
    }

    pub async fn seen_until(&mut self, kind: &str, value: &str) -> Vec<(String, String)> {
        let mut seen = Vec::new();
        let wait = async {
            loop {
                let (got_kind, got_value) = self.events.recv().await.unwrap();
                if got_kind == kind && got_value == value {
                    return;
                }
                seen.push((got_kind, got_value));
            }
        };
        if tokio::time::timeout(EVENT_TIMEOUT, wait).await.is_err() {
            panic!("no {kind}={value} event, saw {seen:?}");
        }
        seen
    }

    pub async fn next_value(&mut self, kind: &str) -> String {
        match self
            .next_matching(EVENT_TIMEOUT, |got_kind, _| got_kind == kind)
            .await
        {
            Ok(value) => value,
            Err(seen) => panic!("no {kind} event, saw {seen:?}"),
        }
    }

    async fn next_matching(
        &mut self,
        timeout: Duration,
        matches: impl Fn(&str, &str) -> bool,
    ) -> Result<String, Vec<(String, String)>> {
        let mut seen = Vec::new();
        let wait = async {
            loop {
                let (kind, value) = self.events.recv().await.unwrap();
                if matches(&kind, &value) {
                    return value;
                }
                seen.push((kind, value));
            }
        };
        match tokio::time::timeout(timeout, wait).await {
            Ok(value) => Ok(value),
            Err(_) => Err(seen),
        }
    }
}

async fn read_request(stream: &mut TcpStream) -> String {
    let mut buffer = Vec::new();
    let mut chunk = vec![0; 8192];
    loop {
        let read = stream.read(&mut chunk).await.unwrap_or(0);
        if read == 0 {
            break;
        }
        buffer.extend_from_slice(&chunk[..read]);
        let text = String::from_utf8_lossy(&buffer);
        let Some((head, body)) = text.split_once("\r\n\r\n") else {
            continue;
        };
        let length = head
            .lines()
            .find_map(|line| {
                let (key, value) = line.split_once(':')?;
                key.eq_ignore_ascii_case("content-length")
                    .then(|| value.trim().parse::<usize>().ok())
                    .flatten()
            })
            .unwrap_or(0);
        if body.len() >= length {
            break;
        }
    }
    String::from_utf8_lossy(&buffer).into_owned()
}

fn echo(request: &str, path: &str) -> String {
    let (head, body) = request.split_once("\r\n\r\n").unwrap_or((request, ""));
    let header = |name: &str| {
        head.lines()
            .find_map(|line| {
                let (key, value) = line.split_once(':')?;
                key.eq_ignore_ascii_case(name)
                    .then(|| value.trim().to_owned())
            })
            .unwrap_or_default()
    };
    let method = head.split_whitespace().next().unwrap_or_default();
    format!(
        "{{\"method\":{method:?},\"path\":{path:?},\"cookie\":{:?},\"site\":{:?},\"token\":\"t-123\",\"body\":{body:?},\"padding\":{:?}}}",
        header("cookie"),
        header("sec-fetch-site"),
        if path.contains("big") {
            "x".repeat(40_000)
        } else {
            String::new()
        }
    )
}

fn parse_query(query: &str) -> HashMap<String, String> {
    query
        .split('&')
        .filter_map(|pair| pair.split_once('='))
        .map(|(key, value)| (key.to_owned(), percent_decode(value)))
        .collect()
}

fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            out.push(u8::from_str_radix(&value[index + 1..index + 3], 16).unwrap());
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(out).unwrap()
}

#[derive(Debug, PartialEq, Eq)]
pub struct Shown {
    pub target: Target,
    pub number: u32,
    pub slice: String,
    pub profiles: Vec<String>,
}

impl From<DisplayInfo> for Shown {
    fn from(info: DisplayInfo) -> Self {
        let Surface::Xvfb { number, slice } = info.surface else {
            panic!("not an Xvfb display: {info:?}");
        };
        Self {
            target: info.target,
            number,
            slice,
            profiles: info.profiles,
        }
    }
}

pub async fn page_targets(port: &str) -> usize {
    let mut stream = TcpStream::connect(("127.0.0.1", port.parse::<u16>().unwrap()))
        .await
        .unwrap();
    stream
        .write_all(b"GET /json/list HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
        .await
        .unwrap();
    let mut answer = Vec::new();
    loop {
        let text = String::from_utf8_lossy(&answer);
        if let Some((head, body)) = text.split_once("\r\n\r\n")
            && let Some(length) = head
                .lines()
                .find_map(|line| line.strip_prefix("Content-Length:"))
            && body.len() >= length.trim().parse::<usize>().unwrap()
        {
            return body.matches(r#""type": "page""#).count();
        }
        let mut chunk = [0; 4096];
        let read = stream.read(&mut chunk).await.unwrap();
        assert_ne!(read, 0, "DevTools closed the connection");
        answer.extend_from_slice(&chunk[..read]);
    }
}

pub fn check<'a>(report: &'a DoctorReport, name: &str) -> &'a Check {
    report
        .checks
        .iter()
        .find(|check| check.name == name)
        .map(|check| &check.check)
        .unwrap_or_else(|| panic!("no {name} check in {report:?}"))
}
