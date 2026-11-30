use std::ffi::{OsStr, OsString};
use std::fs::DirBuilder;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use alacritty_terminal::event::VoidListener;
use alacritty_terminal::grid::Dimensions;
use alacritty_terminal::index::{Column, Line};
use alacritty_terminal::term::{Config, Term};
use alacritty_terminal::vte::ansi::Processor;
use mango_client::{Client, Events};
use mango_protocol::session::{
    AgentState, Session, SessionEvent, SessionId, SessionInfo, SessionRequest, SessionResponse,
    Snapshot,
};
use rustix::process::{Pid, Signal, kill_process, kill_process_group};

pub const TEST_BIN: &str = env!("CARGO_BIN_EXE_mango-session-test");
const WAIT_STEP: Duration = Duration::from_millis(20);
const WAIT_STEPS: usize = 750;
const EVENT_TIMEOUT: Duration = Duration::from_secs(15);

pub struct TempDir(PathBuf);

impl TempDir {
    pub fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let name = format!(
            "mango-session-test-{}-{}",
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

pub struct Host {
    pub socket: PathBuf,
    state: PathBuf,
    pub display_for_every_caller: Option<SessionId>,
    pub ready_gate: Option<PathBuf>,
    daemon: Option<Child>,
    session_pids: Vec<u32>,
    dir: TempDir,
}

impl Host {
    pub async fn start() -> Self {
        let dir = TempDir::new();
        let mut host = Self {
            socket: dir.path().join("run").join("mango.sock"),
            state: dir.path().join("state"),
            display_for_every_caller: None,
            ready_gate: None,
            daemon: None,
            session_pids: Vec::new(),
            dir,
        };
        host.start_daemon().await;
        host
    }

    pub async fn start_daemon(&mut self) {
        assert!(self.daemon.is_none());
        let daemon = Command::new(TEST_BIN)
            .arg("daemon")
            .arg(&self.state)
            .arg(&self.socket)
            .args(
                self.display_for_every_caller
                    .map(|session| session.0.to_string()),
            )
            .env_remove("INVOCATION_ID")
            .envs(
                self.ready_gate
                    .as_ref()
                    .map(|gate| ("MANGO_TEST_READY_GATE", gate)),
            )
            .stdout(std::fs::File::create(self.dir.path().join("daemon.out")).unwrap())
            .stderr(std::fs::File::create(self.dir.path().join("daemon.err")).unwrap())
            .spawn()
            .unwrap();
        self.daemon = Some(daemon);
        let socket = self.socket.clone();
        wait_until(|| std::os::unix::net::UnixStream::connect(&socket).is_ok()).await;
    }

    pub fn kill_daemon(&mut self) {
        let mut daemon = self.daemon.take().unwrap();
        daemon.kill().unwrap();
        daemon.wait().unwrap();
    }

    pub fn dir(&self) -> &Path {
        self.dir.path()
    }

    pub fn lifecycle(&self) -> Vec<String> {
        std::fs::read_to_string(self.state.join("lifecycle.log"))
            .unwrap_or_default()
            .lines()
            .map(str::to_owned)
            .collect()
    }

    pub fn spec_of(&self, session: SessionId) -> PathBuf {
        self.state
            .join("sessions")
            .join(session.0.to_string())
            .join("spec")
    }

    pub async fn client(&self) -> Client {
        Client::connect_unix(&self.socket).await.unwrap()
    }

    pub fn track(&mut self, info: &SessionInfo) {
        self.session_pids.push(info.pid);
    }

    pub async fn create(
        &mut self,
        parent: Option<SessionId>,
        name: &str,
        script: &str,
    ) -> SessionInfo {
        let mut client = self.client().await;
        let request = SessionRequest::Create {
            parent,
            name: name.to_owned(),
            cwd: None,
            command: sh(script),
        };
        let SessionResponse::Created(info) = client.request::<Session>(request).await.unwrap()
        else {
            panic!("create failed");
        };
        self.track(&info);
        info
    }

    pub async fn list(&self) -> Vec<SessionInfo> {
        let mut client = self.client().await;
        match client
            .request::<Session>(SessionRequest::List)
            .await
            .unwrap()
        {
            SessionResponse::Sessions(sessions) => sessions,
            other => panic!("unexpected list response {other:?}"),
        }
    }

    pub async fn input(&self, session: SessionId, bytes: &[u8]) {
        let mut client = self.client().await;
        let response = client
            .request::<Session>(SessionRequest::Input {
                session,
                bytes: bytes.to_vec(),
            })
            .await
            .unwrap();
        assert_eq!(response, SessionResponse::Accepted);
    }

    pub async fn rename(&self, session: SessionId, name: &str) -> SessionResponse {
        let mut client = self.client().await;
        client
            .request::<Session>(SessionRequest::Rename {
                session,
                name: name.to_owned(),
            })
            .await
            .unwrap()
    }

    pub async fn report(&self, session: SessionId, state: AgentState, text: Option<&str>) {
        let mut client = self.client().await;
        let response = client
            .request::<Session>(SessionRequest::Status {
                session,
                state,
                text: text.map(str::to_owned),
            })
            .await
            .unwrap();
        assert_eq!(response, SessionResponse::Accepted);
    }

    pub async fn timeline(&self, session: SessionId, last: u32) -> SessionResponse {
        let mut client = self.client().await;
        client
            .request::<Session>(SessionRequest::Timeline { session, last })
            .await
            .unwrap()
    }

    pub async fn close(&self, session: SessionId, tree: bool) -> Vec<SessionId> {
        let mut client = self.client().await;
        match client
            .request::<Session>(SessionRequest::Close { session, tree })
            .await
            .unwrap()
        {
            SessionResponse::Closed(ids) => ids,
            other => panic!("unexpected close response {other:?}"),
        }
    }

    pub async fn scrollback_total(&self, session: SessionId) -> u64 {
        let mut client = self.client().await;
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

    pub async fn wait_scrollback_total(&self, session: SessionId, at_least: u64) -> u64 {
        let mut total = self.scrollback_total(session).await;
        let mut idle_steps = 0;
        while total < at_least {
            assert!(
                idle_steps < WAIT_STEPS,
                "scrollback stopped growing at {total} bytes"
            );
            tokio::time::sleep(WAIT_STEP).await;
            let now = self.scrollback_total(session).await;
            idle_steps = if now > total { 0 } else { idle_steps + 1 };
            total = now;
        }
        total
    }

    pub async fn wait_scrollback(
        &self,
        session: SessionId,
        done: impl Fn(&[u8]) -> bool,
    ) -> Vec<u8> {
        for _ in 0..WAIT_STEPS {
            let log = self.scrollback(session).await;
            if done(&log) {
                return log;
            }
            tokio::time::sleep(WAIT_STEP).await;
        }
        panic!("scrollback never reached the expected state");
    }

    pub async fn scrollback(&self, session: SessionId) -> Vec<u8> {
        let mut client = self.client().await;
        let mut all = Vec::new();
        let mut start = 0;
        loop {
            let response = client
                .request::<Session>(SessionRequest::Scrollback {
                    session,
                    start,
                    len: 4096,
                })
                .await
                .unwrap();
            let SessionResponse::Scrollback {
                start: from,
                bytes,
                total,
            } = response
            else {
                panic!("unexpected scrollback response {response:?}");
            };
            assert_eq!(from, start);
            all.extend_from_slice(&bytes);
            start += bytes.len() as u64;
            if start == total {
                return all;
            }
            assert!(!bytes.is_empty());
        }
    }

    pub fn kill_session_processes(&self, pid: u32) {
        if let Some(holder) = self.holder_of(pid) {
            signal(holder, Signal::KILL);
        }
        if self.is_session_group(pid)
            && let Some(group) = Pid::from_raw(pid as i32)
        {
            let _ = kill_process_group(group, Signal::KILL);
        }
    }

    pub fn holder_of(&self, pid: u32) -> Option<u32> {
        let parent = parent_pid(pid)?;
        let is_holder = matches!(
            proc_strings(parent, "cmdline").as_slice(),
            [_, verb, dir] if verb == "holder" && Path::new(dir).starts_with(&self.state)
        );
        is_holder.then_some(parent)
    }

    pub fn is_session_group(&self, pid: u32) -> bool {
        stat_field(pid, 2).is_some_and(|group| group == pid.to_string())
            && carries_socket(pid, &self.socket)
    }
}

impl Drop for Host {
    fn drop(&mut self) {
        if let Some(mut daemon) = self.daemon.take() {
            daemon.kill().unwrap();
            daemon.wait().unwrap();
        }
        for &pid in &self.session_pids {
            self.kill_session_processes(pid);
        }
    }
}

fn signal(pid: u32, signal: Signal) {
    if let Some(pid) = Pid::from_raw(pid as i32) {
        let _ = kill_process(pid, signal);
    }
}

pub fn proc_strings(pid: u32, file: &str) -> Vec<OsString> {
    std::fs::read(format!("/proc/{pid}/{file}"))
        .unwrap_or_default()
        .split(|&byte| byte == 0)
        .filter(|entry| !entry.is_empty())
        .map(|entry| OsStr::from_bytes(entry).to_owned())
        .collect()
}

pub fn sh(script: &str) -> Vec<String> {
    vec!["sh".to_owned(), "-c".to_owned(), script.to_owned()]
}

fn proc_stat(pid: u32) -> Option<String> {
    std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()
}

fn stat_fields(stat: &str) -> Vec<&str> {
    let after_name = &stat[stat.rfind(')').unwrap() + 2..];
    after_name.split(' ').collect()
}

pub fn stat_field(pid: u32, index: usize) -> Option<String> {
    proc_stat(pid).map(|stat| stat_fields(&stat)[index].to_owned())
}

pub fn carries_socket(pid: u32, socket: &Path) -> bool {
    let socket_entry = format!("MANGO_SOCK={}", socket.display());
    proc_strings(pid, "environ")
        .iter()
        .any(|entry| *entry == *socket_entry)
}

pub fn is_alive(pid: u32) -> bool {
    proc_stat(pid).is_some_and(|stat| stat_fields(&stat)[0] != "Z")
}

pub fn parent_pid(pid: u32) -> Option<u32> {
    proc_stat(pid).map(|stat| stat_fields(&stat)[1].parse().unwrap())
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

pub async fn wait_gone(pid: u32) {
    wait_until(|| !is_alive(pid)).await;
}

pub async fn attach(
    client: &mut Client,
    session: SessionId,
    cols: u16,
    rows: u16,
) -> (Snapshot, Events<'_, Session>) {
    let (response, events) = client
        .request_stream::<Session>(SessionRequest::Attach {
            session,
            cols,
            rows,
        })
        .await
        .unwrap();
    let SessionResponse::Attached(snapshot) = response else {
        panic!("unexpected attach response {response:?}");
    };
    (snapshot, events)
}

pub async fn next_event(events: &mut Events<'_, Session>) -> SessionEvent {
    tokio::time::timeout(EVENT_TIMEOUT, events.next())
        .await
        .expect("no event in time")
        .expect("event stream closed")
        .unwrap()
}

pub async fn output_until(events: &mut Events<'_, Session>, needle: &[u8]) -> Vec<u8> {
    let mut seen = Vec::new();
    while !contains(&seen, needle) {
        match next_event(events).await {
            SessionEvent::Output { bytes, .. } => seen.extend_from_slice(&bytes),
            other => panic!("unexpected event {other:?}"),
        }
    }
    seen
}

pub async fn snapshot_containing(
    host: &Host,
    session: SessionId,
    cols: u16,
    rows: u16,
    needle: &[u8],
) -> Snapshot {
    for _ in 0..WAIT_STEPS {
        let mut client = host.client().await;
        let snapshot = attach(&mut client, session, cols, rows).await.0;
        if contains(&snapshot.screen, needle) {
            return snapshot;
        }
        tokio::time::sleep(WAIT_STEP).await;
    }
    panic!("screen never showed {}", String::from_utf8_lossy(needle));
}

pub fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack
        .windows(needle.len())
        .any(|window| window == needle)
}

pub struct Rendered {
    term: Term<VoidListener>,
    parser: Processor,
}

struct Size {
    cols: usize,
    rows: usize,
}

impl Dimensions for Size {
    fn total_lines(&self) -> usize {
        self.rows
    }

    fn screen_lines(&self) -> usize {
        self.rows
    }

    fn columns(&self) -> usize {
        self.cols
    }
}

impl Rendered {
    pub fn new(snapshot: &Snapshot) -> Self {
        let size = Size {
            cols: snapshot.cols.into(),
            rows: snapshot.rows.into(),
        };
        let mut rendered = Self {
            term: Term::new(Config::default(), &size, VoidListener),
            parser: Processor::new(),
        };
        rendered.feed(&snapshot.screen);
        rendered
    }

    pub fn feed(&mut self, bytes: &[u8]) {
        self.parser.advance(&mut self.term, bytes);
    }

    pub fn row(&self, row: usize) -> String {
        let grid = self.term.grid();
        let line = &grid[Line(row as i32)];
        let text: String = (0..grid.columns()).map(|col| line[Column(col)].c).collect();
        text.trim_end().to_owned()
    }

    pub fn term(&self) -> &Term<VoidListener> {
        &self.term
    }
}
