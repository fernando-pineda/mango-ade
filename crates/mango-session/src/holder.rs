use std::collections::VecDeque;
use std::fs::OpenOptions;
use std::io::{self, Write};
use std::os::fd::{AsFd, OwnedFd};
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;
use std::process::ExitStatus;
use std::sync::Arc;
use std::time::Duration;

use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};
use mango_protocol::{Channel, channel};
use mango_transport::{UnixError, UnixServer};
use pty_process::{OwnedReadPty, OwnedWritePty, Size as PtySize};
use rustix::io::Errno;
use rustix::process::{WaitId, WaitIdOptions, waitid};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;
use tokio::process::Child;
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;
use tokio::time::Instant;
use tokio_util::bytes::Bytes;

use crate::activity::is_client_echo;
use crate::clock::now_ms;
use crate::detection::{Detector, write_detected};
use crate::dir::SessionDir;
use crate::foreground;
use crate::gh_account::{self, GH_TOKEN_VARIABLE, GH_USER_VARIABLE};
use crate::program_status::{self, QUERY_REPLY, Signal};
use crate::screen::{Screen, Size};
use crate::scrollback::ScrollbackWriter;
use crate::sweep::{self, SessionProcesses};
use crate::wire::{
    FromHolder, HOLDER_WIRE, HolderSpec, SpecError, ToHolder, decode, encode, read_spec,
};

const READ_BUFFER: usize = 64 * 1024;
const LINK_QUEUE: usize = 1024;
const MAX_PENDING_INPUT: usize = 4 * 1024 * 1024;
const DRAIN_AFTER_EXIT: Duration = Duration::from_millis(200);
const STOPPED_POLL: Duration = Duration::from_millis(100);

pub(crate) const SESSION_ENV_REMOVED: [&str; 2] = ["INVOCATION_ID", "JOURNAL_STREAM"];
pub(crate) const BOT_VARIABLE: &str = "MANGO_BOT";

#[derive(Debug, thiserror::Error)]
pub enum HolderError {
    #[error("cannot start a new session for the holder: {0}")]
    Detach(io::Error),
    #[error(transparent)]
    Spec(#[from] SpecError),
    #[error(transparent)]
    Socket(#[from] UnixError),
    #[error("cannot open the scrollback log: {0}")]
    Scrollback(io::Error),
    #[error("pty failed: {0}")]
    Pty(pty_process::Error),
    #[error("cannot keep the pty master: {0}")]
    Master(io::Error),
    #[error("cannot read the process table: {0}")]
    Processes(sysinfo::Error),
    #[error("the session command is empty")]
    EmptyCommand,
    #[error("cannot prepare a short socket path: {0}")]
    SocketPath(io::Error),
    #[error("the session process ended before its pid was read")]
    NoPid,
    #[error("cannot report readiness: {0}")]
    Ready(io::Error),
    #[error("pty read failed: {0}")]
    Read(io::Error),
    #[error("waiting for the session process failed: {0}")]
    Wait(io::Error),
    #[error("cannot write the exit marker: {0}")]
    ExitMarker(io::Error),
}

pub async fn run_holder(dir: &Path) -> Result<(), HolderError> {
    rustix::process::setsid().map_err(|errno| HolderError::Detach(errno.into()))?;
    let scope = sweep::own_scope().unwrap_or_else(|error| {
        eprintln!("close will not use the holder cgroup: {error}");
        None
    });
    let dir = SessionDir::new(dir.to_owned());
    let spec = read_spec(&dir)?;
    let socket_path = dir.socket_path().map_err(HolderError::SocketPath)?;
    let server = UnixServer::bind(socket_path.path()).await?;
    drop(socket_path);
    let scrollback = ScrollbackWriter::open(&dir.scrollback()).map_err(HolderError::Scrollback)?;
    let (pty, mut child) = spawn(&spec)?;
    let pid = child.id().ok_or(HolderError::NoPid)?;
    let exited = watch_exit(pid)?;
    let clone_master = || {
        pty.as_fd()
            .try_clone_to_owned()
            .map_err(HolderError::Master)
    };
    foreground::watch(clone_master()?, dir.clone()).map_err(HolderError::Processes)?;
    let master = clone_master()?;
    let detector = Detector::start(Instant::now(), now_ms());
    if let Err(error) = write_detected(&dir, detector.detected()) {
        eprintln!("cannot record the session state: {error}");
    }
    announce_ready()?;
    let (reader, writer) = pty.into_split();
    let mut holder = Holder {
        screen: Screen::new(Size {
            cols: spec.cols,
            rows: spec.rows,
        }),
        scrollback,
        writer,
        pending_input: VecDeque::new(),
        pending_bytes: 0,
        bytes_written: 0,
        pending_pastes: VecDeque::new(),
        link: None,
        pid,
        last_output_ms: now_ms(),
        last_client_ms: 0,
        processes: Arc::new(SessionProcesses::new(pid, scope)),
        closing: None,
        master,
        detector,
        dir: dir.clone(),
    };
    holder.run(&server, reader, exited).await?;
    if let Some(closing) = holder.closing.take() {
        match closing.await {
            Ok(Ok(())) => {}
            Ok(Err(error)) => {
                eprintln!("cannot read the process table to close the session: {error}")
            }
            Err(error) => eprintln!("closing the session processes failed: {error}"),
        }
    }
    let status = child.wait().await.map_err(HolderError::Wait)?;
    write_exit_marker(&dir, status)?;
    if let Some(link) = holder.link.take() {
        link.finish().await;
    }
    Ok(())
}

fn spawn(spec: &HolderSpec) -> Result<(pty_process::Pty, Child), HolderError> {
    let (program, args) = spec
        .command
        .split_first()
        .ok_or(HolderError::EmptyCommand)?;
    let (pty, pts) = pty_process::open().map_err(HolderError::Pty)?;
    pty.resize(PtySize::new(spec.rows, spec.cols))
        .map_err(HolderError::Pty)?;
    let mut command = pty_process::Command::new(program)
        .args(args)
        .current_dir(&spec.cwd)
        .envs(spec.env.iter().map(|(key, value)| (key, value)));
    for key in SESSION_ENV_REMOVED {
        command = command.env_remove(key);
    }
    if let Some((_, user)) = spec.env.iter().find(|(key, _)| key == GH_USER_VARIABLE) {
        command = command.env_remove(GH_USER_VARIABLE);
        match gh_account::token(user, &spec.env) {
            Ok(token) => command = command.env(GH_TOKEN_VARIABLE, token),
            Err(reason) => eprintln!("cannot use the GitHub account {user}: {reason}"),
        }
    }
    if spec.env.iter().any(|(key, _)| key == BOT_VARIABLE) {
        mango_daemon::deny_shared_writes();
    }
    let child = command.spawn(pts).map_err(HolderError::Pty)?;
    Ok((pty, child))
}

fn watch_exit(pid: u32) -> Result<oneshot::Receiver<io::Result<()>>, HolderError> {
    let (exited, receiver) = oneshot::channel();
    let pid = i32::try_from(pid)
        .ok()
        .and_then(rustix::process::Pid::from_raw)
        .ok_or(HolderError::NoPid)?;
    std::thread::Builder::new()
        .name("session-exit".to_owned())
        .spawn(move || {
            let _ = exited.send(wait_without_reaping(pid));
        })
        .map_err(HolderError::Wait)?;
    Ok(receiver)
}

fn wait_without_reaping(pid: rustix::process::Pid) -> io::Result<()> {
    loop {
        match waitid(
            WaitId::Pid(pid),
            WaitIdOptions::EXITED | WaitIdOptions::NOWAIT,
        ) {
            Ok(Some(status)) if status.exited() || status.killed() || status.dumped() => {
                return Ok(());
            }
            Ok(_) => std::thread::sleep(STOPPED_POLL),
            Err(Errno::INTR) => {}
            Err(error) => return Err(error.into()),
        }
    }
}

fn announce_ready() -> Result<(), HolderError> {
    let mut stdout = io::stdout().lock();
    stdout
        .write_all(b"ready\n")
        .and_then(|()| stdout.flush())
        .map_err(HolderError::Ready)
}

fn write_exit_marker(dir: &SessionDir, status: ExitStatus) -> Result<(), HolderError> {
    let mut marker = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(dir.exit_marker())
        .map_err(HolderError::ExitMarker)?;
    marker
        .write_all(format!("{status}\n").as_bytes())
        .and_then(|()| marker.sync_all())
        .map_err(HolderError::ExitMarker)
}

struct Link {
    frames: SplitStream<Channel<UnixStream>>,
    outbox: mpsc::Sender<Bytes>,
    writer: JoinHandle<()>,
}

impl Link {
    fn open(stream: UnixStream) -> Self {
        let (sink, frames) = channel(stream).split();
        let (outbox, queue) = mpsc::channel(LINK_QUEUE);
        Self {
            frames,
            outbox,
            writer: tokio::spawn(write_frames(sink, queue)),
        }
    }

    async fn finish(self) {
        let Self { writer, outbox, .. } = self;
        drop(outbox);
        if let Err(error) = writer.await {
            eprintln!("daemon link writer failed: {error}");
        }
    }

    fn abort(self) {
        self.writer.abort();
    }
}

async fn write_frames(
    mut sink: SplitSink<Channel<UnixStream>, Bytes>,
    mut queue: mpsc::Receiver<Bytes>,
) {
    while let Some(frame) = queue.recv().await {
        if let Err(error) = sink.send(frame).await {
            eprintln!("daemon link closed: {error}");
            return;
        }
    }
}

struct Holder {
    screen: Screen,
    scrollback: ScrollbackWriter,
    writer: OwnedWritePty,
    pending_input: VecDeque<Vec<u8>>,
    pending_bytes: usize,
    bytes_written: u64,
    pending_pastes: VecDeque<(u64, u64)>,
    link: Option<Link>,
    pid: u32,
    last_output_ms: u64,
    last_client_ms: u64,
    processes: Arc<SessionProcesses>,
    closing: Option<JoinHandle<Result<(), sysinfo::Error>>>,
    master: OwnedFd,
    detector: Detector,
    dir: SessionDir,
}

enum Exit {
    Running,
    Exited { quiet_until: Instant },
}

impl Holder {
    async fn run(
        &mut self,
        server: &UnixServer,
        mut reader: OwnedReadPty,
        mut exited: oneshot::Receiver<io::Result<()>>,
    ) -> Result<(), HolderError> {
        let mut buffer = vec![0; READ_BUFFER];
        let mut pty_open = true;
        let mut exit = Exit::Running;
        loop {
            if let (Exit::Exited { .. }, false) = (&exit, pty_open) {
                return Ok(());
            }
            let quiet_until = match exit {
                Exit::Exited { quiet_until } => Some(quiet_until),
                Exit::Running => None,
            };
            let outbox = self.link.as_ref().map(|link| link.outbox.clone());
            tokio::select! {
                read = read_with_room(&mut reader, &mut buffer, outbox.clone()), if pty_open => match read {
                    Ok(0) => pty_open = false,
                    Ok(count) => {
                        self.output(&buffer[..count]);
                        if let Exit::Exited { quiet_until } = &mut exit {
                            *quiet_until = Instant::now() + DRAIN_AFTER_EXIT;
                        }
                    }
                    Err(error) if error.raw_os_error() == Some(rustix::io::Errno::IO.raw_os_error()) => pty_open = false,
                    Err(error) => return Err(HolderError::Read(error)),
                },
                written = write_front(&mut self.writer, &self.pending_input), if !self.pending_input.is_empty() => {
                    self.consume_input(written);
                }
                watched = &mut exited, if matches!(exit, Exit::Running) => {
                    watched
                        .map_err(|_| io::Error::other("the exit watcher stopped"))
                        .flatten()
                        .map_err(HolderError::Wait)?;
                    exit = Exit::Exited {
                        quiet_until: Instant::now() + DRAIN_AFTER_EXIT,
                    };
                }
                () = sleep_until_some(quiet_until) => pty_open = false,
                () = sleep_until_some(self.detector.deadline()) => {
                    let master = &self.master;
                    let screen = &self.screen;
                    self.detector.tick(
                        Instant::now(),
                        || foreground_group(master),
                        || screen.last_lines(25),
                    );
                    self.publish_state();
                }
                accepted = server.accept() => match accepted {
                    Ok(stream) => self.connect(stream),
                    Err(error) => eprintln!("holder accept failed: {error}"),
                },
                frame = next_frame(self.link.as_mut(), outbox) => match frame {
                    Some(Ok(frame)) => self.handle_frame(&frame),
                    Some(Err(error)) => {
                        eprintln!("daemon link failed: {error}");
                        self.drop_link();
                    }
                    None => self.drop_link(),
                },
            }
        }
    }

    fn output(&mut self, bytes: &[u8]) {
        if let Err(error) = self.scrollback.append(bytes) {
            eprintln!("scrollback write failed: {error}");
        }
        let mut signals = Vec::new();
        let replies = self
            .screen
            .feed(bytes, |osc| signals.extend(program_status::signal(osc)));
        if !replies.is_empty() {
            self.queue_input(replies);
        }
        let now = Instant::now();
        self.detector.output(now);
        for signal in signals {
            match signal {
                Signal::Query => self.queue_input(QUERY_REPLY.to_vec()),
                Signal::Report(record) => {
                    self.detector
                        .report(record, now, foreground_group(&self.master));
                }
                Signal::Prompt => self.detector.prompt(),
            }
        }
        self.publish_state();
        let at_ms = now_ms();
        if !is_client_echo(self.last_client_ms, at_ms) {
            self.last_output_ms = at_ms;
        }
        self.forward(&FromHolder::Output(bytes.to_vec()));
    }

    fn publish_state(&mut self) {
        if let Some(detected) = self.detector.refresh(now_ms()) {
            if let Err(error) = write_detected(&self.dir, detected) {
                eprintln!("cannot record the session state: {error}");
            }
            self.forward(&FromHolder::Detected(detected));
        }
    }

    fn queue_input(&mut self, bytes: Vec<u8>) {
        self.pending_bytes += bytes.len();
        self.pending_input.push_back(bytes);
    }

    fn consume_input(&mut self, written: io::Result<usize>) {
        match written {
            Ok(count) => {
                self.pending_bytes -= count;
                self.bytes_written += count as u64;
                let Some(front) = self.pending_input.front_mut() else {
                    return;
                };
                if count == front.len() {
                    self.pending_input.pop_front();
                } else {
                    front.drain(..count);
                }
                self.acknowledge_pastes();
            }
            Err(error) => {
                eprintln!("pty write failed, dropping pending input: {error}");
                self.pending_input.clear();
                self.pending_bytes = 0;
                while let Some((_, id)) = self.pending_pastes.pop_front() {
                    self.forward(&FromHolder::Pasted { id, queued: false });
                }
            }
        }
    }

    fn acknowledge_pastes(&mut self) {
        while let Some(&(target, id)) = self.pending_pastes.front() {
            if self.bytes_written >= target {
                self.pending_pastes.pop_front();
                self.forward(&FromHolder::Pasted { id, queued: true });
            } else {
                break;
            }
        }
    }

    fn drop_link(&mut self) {
        self.pending_pastes.clear();
        if let Some(link) = self.link.take() {
            link.abort();
        }
    }

    fn connect(&mut self, stream: UnixStream) {
        self.drop_link();
        self.link = Some(Link::open(stream));
        self.forward(&FromHolder::Ready {
            pid: self.pid,
            last_output_ms: self.last_output_ms,
            wire: HOLDER_WIRE,
        });
    }

    fn forward(&mut self, message: &FromHolder) {
        let Some(link) = &self.link else {
            return;
        };
        let frame = match encode(message) {
            Ok(frame) => frame,
            Err(error) => {
                eprintln!("frame encoding failed: {error}");
                return;
            }
        };
        if let Err(error) = link.outbox.try_send(frame) {
            eprintln!("dropping the daemon link: {error}");
            self.drop_link();
        }
    }

    fn handle_frame(&mut self, frame: &[u8]) {
        let request = match decode::<ToHolder>(frame) {
            Ok(request) => request,
            Err(error) => {
                eprintln!("malformed frame from the daemon: {error}");
                self.drop_link();
                return;
            }
        };
        if request.drives_client_output() {
            self.last_client_ms = now_ms();
        }
        match request {
            ToHolder::Snapshot { id, cols, rows } => {
                self.resize(cols, rows);
                let snapshot = self.screen.snapshot(self.scrollback.total());
                self.forward(&FromHolder::Snapshot { id, snapshot });
            }
            ToHolder::Input(bytes) if self.pending_bytes + bytes.len() > MAX_PENDING_INPUT => {
                eprintln!(
                    "dropping {} input bytes: the program has not read the last {} bytes",
                    bytes.len(),
                    self.pending_bytes
                );
            }
            ToHolder::Input(bytes) => {
                self.detector.client(Instant::now());
                self.publish_state();
                self.queue_input(bytes);
            }
            ToHolder::Paste { id, text } => {
                self.detector.client(Instant::now());
                self.publish_state();
                let bytes = self.screen.paste_bytes(&text);
                let queued = self.pending_bytes + bytes.len() <= MAX_PENDING_INPUT;
                if !queued {
                    self.forward(&FromHolder::Pasted { id, queued: false });
                } else if bytes.is_empty() && self.pending_bytes == 0 {
                    self.forward(&FromHolder::Pasted { id, queued: true });
                } else {
                    self.queue_input(bytes);
                    let target = self.bytes_written + self.pending_bytes as u64;
                    self.pending_pastes.push_back((target, id));
                }
            }
            ToHolder::Resize { cols, rows } => self.resize(cols, rows),
            ToHolder::Read { id, last } => {
                let text = self.screen.last_lines(last);
                self.forward(&FromHolder::Text { id, text });
            }
            ToHolder::Close { id } => {
                self.close_session();
                self.forward(&FromHolder::Closing { id });
            }
        }
    }

    fn close_session(&mut self) {
        if self.closing.is_none() {
            let processes = self.processes.clone();
            self.closing = Some(tokio::task::spawn_blocking(move || {
                sweep::close(&processes)
            }));
        }
    }

    fn resize(&mut self, cols: u16, rows: u16) {
        let size = Size { cols, rows };
        if size == self.screen.size() {
            return;
        }
        if let Err(error) = self.writer.resize(PtySize::new(rows, cols)) {
            eprintln!("pty resize failed: {error}");
            return;
        }
        self.detector.client(Instant::now());
        self.screen.resize(size);
    }
}

async fn write_front(writer: &mut OwnedWritePty, pending: &VecDeque<Vec<u8>>) -> io::Result<usize> {
    match pending.front() {
        Some(front) => writer.write(front).await,
        None => std::future::pending().await,
    }
}

fn foreground_group(master: &OwnedFd) -> Option<rustix::process::Pid> {
    rustix::termios::tcgetpgrp(master).ok()
}

async fn sleep_until_some(deadline: Option<Instant>) {
    match deadline {
        Some(deadline) => tokio::time::sleep_until(deadline).await,
        None => std::future::pending().await,
    }
}

async fn room(outbox: Option<mpsc::Sender<Bytes>>) {
    if let Some(outbox) = outbox
        && let Err(error) = outbox.reserve().await
    {
        eprintln!("daemon link writer stopped: {error}");
    }
}

async fn read_with_room(
    reader: &mut OwnedReadPty,
    buffer: &mut [u8],
    outbox: Option<mpsc::Sender<Bytes>>,
) -> io::Result<usize> {
    room(outbox).await;
    reader.read(buffer).await
}

async fn next_frame(
    link: Option<&mut Link>,
    outbox: Option<mpsc::Sender<Bytes>>,
) -> Option<io::Result<tokio_util::bytes::BytesMut>> {
    match link {
        Some(link) => {
            room(outbox).await;
            link.frames.next().await
        }
        None => std::future::pending().await,
    }
}
