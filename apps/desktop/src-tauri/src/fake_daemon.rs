use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::net::SocketAddr;
use std::num::NonZeroU16;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use mango_daemon::{EventSink, Service};
use mango_protocol::PROTOCOL_VERSION;
use mango_protocol::session::{
    AgentState, ReportedStatus, Session, SessionError, SessionEvent, SessionId, SessionInfo,
    SessionRequest, SessionResponse, Snapshot,
};
use mango_transport::{IdentityError, IdentitySource, LocalNode, UserId};
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixListener;
use tokio::sync::mpsc;

const INITIAL_ROWS: u16 = 24;
const INITIAL_COLS: u16 = 80;
const ALTERNATE_SCREEN: &[u8] = b"\x1b[?1049h";

pub struct NoNetwork;

impl IdentitySource for NoNetwork {
    async fn local(&self) -> Result<LocalNode, IdentityError> {
        Err(IdentityError::NotRunning("fake daemon".to_owned()))
    }

    async fn whois(&self, _peer: SocketAddr) -> Result<Option<UserId>, IdentityError> {
        Err(IdentityError::NotRunning("fake daemon".to_owned()))
    }
}

#[derive(Clone, Default)]
pub struct FakeSessions(Arc<Mutex<State>>);

#[derive(Default)]
struct State {
    next_id: u64,
    sessions: BTreeMap<u64, FakeSession>,
}

struct FakeSession {
    info: SessionInfo,
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
    screen: vt100::Parser,
    watchers: Vec<mpsc::UnboundedSender<SessionEvent>>,
}

impl FakeSession {
    fn snapshot(&self) -> Snapshot {
        let screen = self.screen.screen();
        let (rows, cols) = screen.size();
        let mut bytes = Vec::new();
        if screen.alternate_screen() {
            bytes.extend_from_slice(ALTERNATE_SCREEN);
        }
        bytes.extend_from_slice(screen.state_formatted().as_bytes());
        Snapshot {
            cols: cols.get(),
            rows: rows.get(),
            screen: bytes,
        }
    }

    fn resize(&mut self, cols: u16, rows: u16) {
        let (Some(rows_nz), Some(cols_nz)) = (NonZeroU16::new(rows), NonZeroU16::new(cols)) else {
            return;
        };
        if let Err(error) = self.master.resize(pty_size(cols, rows)) {
            eprintln!("fake session resize failed: {error}");
        }
        self.screen.set_size(rows_nz, cols_nz);
    }

    fn end(mut self) {
        if matches!(self.child.try_wait(), Ok(None))
            && let Err(error) = self.child.kill()
        {
            eprintln!("fake session kill failed: {error}");
        }
        broadcast(
            &mut self.watchers,
            SessionEvent::Ended {
                session: self.info.id,
            },
        );
    }
}

impl FakeSessions {
    pub fn create(
        &self,
        parent: Option<SessionId>,
        name: String,
        cwd: Option<String>,
        command: Vec<String>,
    ) -> SessionInfo {
        let pair = native_pty_system()
            .openpty(pty_size(INITIAL_COLS, INITIAL_ROWS))
            .expect("fake session pty");
        let mut state = self.lock();
        state.next_id += 1;
        let id = SessionId(state.next_id);
        let cwd = cwd.unwrap_or_else(|| std::env::temp_dir().display().to_string());
        let (program, args) = command.split_first().expect("fake session command");
        let mut builder = CommandBuilder::new(program);
        builder.args(args);
        builder.cwd(&cwd);
        builder.env("TERM", "xterm-256color");
        builder.env("MANGO_SESSION", id.0.to_string());
        if let Some(parent) = parent {
            builder.env("MANGO_PARENT", parent.0.to_string());
        }
        let child = pair
            .slave
            .spawn_command(builder)
            .expect("fake session spawn");
        let reader = pair.master.try_clone_reader().expect("fake session reader");
        let writer = pair.master.take_writer().expect("fake session writer");
        let info = SessionInfo {
            id,
            parent,
            name,
            cwd,
            command,
            status: None,
            last_activity_ms: now_ms(),
        };
        state.sessions.insert(
            id.0,
            FakeSession {
                info: info.clone(),
                master: pair.master,
                writer,
                child,
                screen: vt100::Parser::new(
                    NonZeroU16::new(INITIAL_ROWS).expect("rows"),
                    NonZeroU16::new(INITIAL_COLS).expect("cols"),
                    0,
                ),
                watchers: Vec::new(),
            },
        );
        let sessions = self.clone();
        std::thread::spawn(move || sessions.pump(id, reader));
        info
    }

    pub fn set_status(&self, session: SessionId, state: AgentState, text: Option<String>) -> bool {
        let mut guard = self.lock();
        let Some(found) = guard.sessions.get_mut(&session.0) else {
            return false;
        };
        found.info.status = Some(ReportedStatus { state, text });
        true
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn pump(&self, id: SessionId, mut reader: Box<dyn Read + Send>) {
        let mut buffer = [0u8; 16 * 1024];
        loop {
            let read = match reader.read(&mut buffer) {
                Ok(0) | Err(_) => break,
                Ok(read) => read,
            };
            let mut state = self.lock();
            let Some(session) = state.sessions.get_mut(&id.0) else {
                return;
            };
            let bytes = &buffer[..read];
            session.screen.process(bytes);
            session.info.last_activity_ms = now_ms();
            broadcast(
                &mut session.watchers,
                SessionEvent::Output {
                    session: id,
                    bytes: bytes.to_vec(),
                },
            );
        }
        let ended = self.lock().sessions.remove(&id.0);
        if let Some(session) = ended {
            session.end();
        }
    }

    fn attach(
        &self,
        session: SessionId,
        cols: u16,
        rows: u16,
        events: EventSink<Session>,
    ) -> SessionResponse {
        let (watcher, mut watched) = mpsc::unbounded_channel();
        let snapshot = {
            let mut state = self.lock();
            let Some(found) = state.sessions.get_mut(&session.0) else {
                return SessionResponse::Error(SessionError::NotFound(session));
            };
            found.resize(cols, rows);
            found.watchers.push(watcher);
            found.snapshot()
        };
        tokio::spawn(async move {
            while let Some(event) = watched.recv().await {
                let ended = matches!(event, SessionEvent::Ended { .. });
                if events.send(event).await.is_err() || ended {
                    return;
                }
            }
        });
        SessionResponse::Attached(snapshot)
    }

    fn close(&self, session: SessionId, tree: bool) -> SessionResponse {
        let mut state = self.lock();
        if !state.sessions.contains_key(&session.0) {
            return SessionResponse::Error(SessionError::NotFound(session));
        }
        let mut closing = vec![session];
        let mut index = 0;
        while tree && index < closing.len() {
            let parent = closing[index];
            closing.extend(
                state
                    .sessions
                    .values()
                    .filter(|candidate| candidate.info.parent == Some(parent))
                    .map(|candidate| candidate.info.id),
            );
            index += 1;
        }
        for id in &closing {
            if let Some(found) = state.sessions.remove(&id.0) {
                found.end();
            }
        }
        SessionResponse::Closed(closing)
    }

    fn with_session(
        &self,
        session: SessionId,
        apply: impl FnOnce(&mut FakeSession),
    ) -> SessionResponse {
        match self.lock().sessions.get_mut(&session.0) {
            Some(found) => {
                apply(found);
                SessionResponse::Accepted
            }
            None => SessionResponse::Error(SessionError::NotFound(session)),
        }
    }
}

impl Service for FakeSessions {
    type Family = Session;

    async fn handle(&self, request: SessionRequest, events: EventSink<Session>) -> SessionResponse {
        match request {
            SessionRequest::Create {
                parent,
                name,
                cwd,
                command,
            } => SessionResponse::Created(self.create(parent, name, cwd, command)),
            SessionRequest::List => SessionResponse::Sessions(
                self.lock()
                    .sessions
                    .values()
                    .map(|session| session.info.clone())
                    .collect(),
            ),
            SessionRequest::Close { session, tree } => self.close(session, tree),
            SessionRequest::Attach {
                session,
                cols,
                rows,
            } => self.attach(session, cols, rows, events),
            SessionRequest::Input { session, bytes } => self.with_session(session, |found| {
                if let Err(error) = found.writer.write_all(&bytes) {
                    eprintln!("fake session input failed: {error}");
                }
            }),
            SessionRequest::Resize {
                session,
                cols,
                rows,
            } => self.with_session(session, |found| found.resize(cols, rows)),
            SessionRequest::Status {
                session,
                state,
                text,
            } => {
                if self.set_status(session, state, text) {
                    SessionResponse::Accepted
                } else {
                    SessionResponse::Error(SessionError::NotFound(session))
                }
            }
        }
    }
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

fn broadcast(watchers: &mut Vec<mpsc::UnboundedSender<SessionEvent>>, event: SessionEvent) {
    watchers.retain(|watcher| watcher.send(event.clone()).is_ok());
}

fn pty_size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| {
            u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX)
        })
}
