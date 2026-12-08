use std::collections::HashMap;
use std::io;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};
use mango_daemon::EventSink;
use mango_protocol::session::{
    AgentState, Session, SessionError, SessionEvent, SessionId, Snapshot,
};
use mango_protocol::{Channel, channel};
use rustix::io::Errno;
use rustix::process::{Pid, Signal, kill_process_group};
use tokio::net::UnixStream;
use tokio::sync::mpsc::error::TrySendError;
use tokio::sync::{broadcast, mpsc, oneshot, watch};
use tokio::task::JoinHandle;
use tokio::time::Instant;
use tokio_util::bytes::Bytes;

use crate::activity::is_client_echo;
use crate::clock::now_ms;
use crate::detection::Detected;
use crate::dir::SessionDir;
use crate::scrollback;
use crate::wire::{FromHolder, ToHolder, decode, encode};

const HOLDER_QUEUE: usize = 64;
const SUBSCRIBER_QUEUE: usize = 1024;
const CLOSE_ACK: Duration = Duration::from_secs(1);

type Frames = SplitStream<Channel<UnixStream>>;
type PendingReplies = Arc<Mutex<Option<HashMap<u64, Pending>>>>;

pub(crate) struct MobileViewer {
    live: Arc<Live>,
    generation: u64,
}

impl Drop for MobileViewer {
    fn drop(&mut self) {
        self.live.release_mobile(self.generation);
    }
}

struct MobileState {
    generation: u64,
    viewers: usize,
}

pub(crate) enum Pending {
    Snapshot {
        reply: oneshot::Sender<Snapshot>,
        events: EventSink<Session>,
        mobile: Option<(MobileViewer, watch::Receiver<u64>)>,
    },
    Text(oneshot::Sender<String>),
    Closing(oneshot::Sender<()>),
    Pasted(oneshot::Sender<bool>),
}

#[derive(Debug, thiserror::Error)]
#[error("the holder connection was lost")]
pub(crate) struct LinkLost;

#[derive(Debug, thiserror::Error)]
pub(crate) enum ConnectError {
    #[error("cannot prepare a short socket path: {0}")]
    SocketPath(io::Error),
    #[error(transparent)]
    Holder(#[from] io::Error),
}

#[derive(Clone)]
struct HolderLink {
    outbox: mpsc::Sender<ToHolder>,
    pending: PendingReplies,
}

pub(crate) struct Connection {
    frames: Frames,
    writer: JoinHandle<()>,
    link: HolderLink,
    pid: u32,
    last_output_ms: u64,
    wire: u32,
}

pub(crate) async fn connect(dir: &SessionDir) -> Result<Connection, ConnectError> {
    let socket_path = dir.socket_path().map_err(ConnectError::SocketPath)?;
    let stream = UnixStream::connect(socket_path.path()).await?;
    drop(socket_path);
    if stream.peer_cred()?.uid() != rustix::process::getuid().as_raw() {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "the holder socket belongs to another user",
        )
        .into());
    }
    let (sink, mut frames) = channel(stream).split();
    let frame = frames
        .next()
        .await
        .ok_or_else(|| io::Error::from(io::ErrorKind::UnexpectedEof))??;
    let (pid, last_output_ms, wire) = match decode(&frame).map_err(io::Error::other)? {
        FromHolder::Ready {
            pid,
            last_output_ms,
            wire,
        } => (pid, last_output_ms, wire),
        FromHolder::Welcome {
            pid,
            last_output_ms,
        } => (pid, last_output_ms, 0),
        _ => return Err(io::Error::other("the holder did not start with a welcome").into()),
    };
    let (outbox, queue) = mpsc::channel(HOLDER_QUEUE);
    let writer = tokio::spawn(write_requests(sink, queue));
    Ok(Connection {
        frames,
        writer,
        link: HolderLink {
            outbox,
            pending: Arc::new(Mutex::new(Some(HashMap::new()))),
        },
        pid,
        last_output_ms,
        wire,
    })
}

async fn write_requests(
    mut sink: SplitSink<Channel<UnixStream>, Bytes>,
    mut queue: mpsc::Receiver<ToHolder>,
) {
    while let Some(request) = queue.recv().await {
        let frame = match encode(&request) {
            Ok(frame) => frame,
            Err(error) => {
                eprintln!("holder request encoding failed: {error}");
                continue;
            }
        };
        if let Err(error) = sink.send(frame).await {
            eprintln!("holder connection closed: {error}");
            return;
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct OutputActivity {
    chunks: u64,
    last_at: Option<Instant>,
}

pub(crate) struct Live {
    pub id: SessionId,
    pub dir: SessionDir,
    link: Mutex<HolderLink>,
    pid: AtomicU32,
    last_output_ms: AtomicU64,
    last_client_ms: AtomicU64,
    wire: AtomicU32,
    next_request: AtomicU64,
    closing: AtomicBool,
    ended: watch::Sender<bool>,
    output: watch::Sender<OutputActivity>,
    prompt_ready: AtomicBool,
    mobile: Mutex<MobileState>,
    last_state: Mutex<Option<AgentState>>,
    waiting_text: Mutex<Option<String>>,
    takeover: watch::Sender<u64>,
    watch: broadcast::Sender<SessionEvent>,
}

impl Live {
    pub(crate) fn new(
        id: SessionId,
        dir: SessionDir,
        connection: &Connection,
        watch: broadcast::Sender<SessionEvent>,
        initial_state: Option<AgentState>,
        prompt_ready: bool,
    ) -> Self {
        Self {
            id,
            dir,
            link: Mutex::new(connection.link.clone()),
            pid: AtomicU32::new(connection.pid),
            last_output_ms: AtomicU64::new(connection.last_output_ms),
            last_client_ms: AtomicU64::new(0),
            wire: AtomicU32::new(connection.wire),
            next_request: AtomicU64::new(0),
            closing: AtomicBool::new(false),
            ended: watch::Sender::new(false),
            output: watch::Sender::new(OutputActivity {
                chunks: 0,
                last_at: None,
            }),
            prompt_ready: AtomicBool::new(prompt_ready),
            mobile: Mutex::new(MobileState {
                generation: 0,
                viewers: 0,
            }),
            last_state: Mutex::new(initial_state),
            waiting_text: Mutex::new(None),
            takeover: watch::Sender::new(0),
            watch,
        }
    }

    pub(crate) fn swap_state(&self, next: Option<AgentState>) -> Option<AgentState> {
        let mut slot = self
            .last_state
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        std::mem::replace(&mut *slot, next)
    }

    pub(crate) fn is_waiting(&self) -> bool {
        *self
            .last_state
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            == Some(AgentState::Waiting)
    }

    pub(crate) fn waiting_text(&self) -> Option<String> {
        self.waiting_text
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    pub(crate) fn set_waiting_text(&self, text: Option<String>) {
        *self
            .waiting_text
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = text;
    }

    pub(crate) fn reset_prompt_ready(&self) {
        self.prompt_ready.store(false, Ordering::SeqCst);
    }

    fn record_output(&self) {
        self.output.send_modify(|activity| {
            activity.chunks = activity.chunks.saturating_add(1);
            activity.last_at = Some(Instant::now());
        });
    }

    pub(crate) async fn wait_until_prompt_ready(
        &self,
        has_reported_status: bool,
        timeout: Duration,
        quiet: Duration,
    ) -> Result<(), SessionError> {
        if self.prompt_ready.load(Ordering::SeqCst) {
            return Ok(());
        }
        let mut output = self.output.subscribe();
        let mut ended = self.ended.subscribe();
        let deadline = Instant::now() + timeout;
        let scrollback_dir = self.dir.scrollback();
        loop {
            if *ended.borrow() || self.is_closing() {
                return Err(SessionError::NotFound(self.id));
            }
            let activity = *output.borrow_and_update();
            let has_output = activity.chunks > 0 || scrollback::has_output(&scrollback_dir);
            if has_output {
                let quiet_until = match activity.last_at {
                    Some(last) => last + quiet,
                    None => {
                        let elapsed =
                            Duration::from_millis(now_ms().saturating_sub(self.last_output_ms()));
                        Instant::now() + quiet.saturating_sub(elapsed)
                    }
                };
                let now = Instant::now();
                if now >= quiet_until || now >= deadline {
                    self.prompt_ready.store(true, Ordering::SeqCst);
                    return Ok(());
                }
                let wait_until = quiet_until.min(deadline);
                tokio::select! {
                    changed = output.changed() => {
                        if changed.is_err() {
                            return Err(SessionError::Interrupted(self.id));
                        }
                    }
                    _ = ended.wait_for(|done| *done) => {
                        return Err(SessionError::NotFound(self.id));
                    }
                    () = tokio::time::sleep_until(wait_until) => {
                        if Instant::now() >= quiet_until || Instant::now() >= deadline {
                            self.prompt_ready.store(true, Ordering::SeqCst);
                            return Ok(());
                        }
                    }
                }
            } else if has_reported_status || Instant::now() >= deadline {
                self.prompt_ready.store(true, Ordering::SeqCst);
                return Ok(());
            } else {
                tokio::select! {
                    changed = output.changed() => {
                        if changed.is_err() {
                            return Err(SessionError::Interrupted(self.id));
                        }
                    }
                    _ = ended.wait_for(|done| *done) => {
                        return Err(SessionError::NotFound(self.id));
                    }
                    () = tokio::time::sleep_until(deadline) => {
                        self.prompt_ready.store(true, Ordering::SeqCst);
                        return Ok(());
                    }
                }
            }
        }
    }

    fn mobile(&self) -> MutexGuard<'_, MobileState> {
        self.mobile.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn is_mobile_viewing(&self) -> bool {
        self.mobile().viewers > 0
    }

    pub(crate) fn attach_mobile(self: &Arc<Self>) -> (MobileViewer, watch::Receiver<u64>) {
        let (generation, became_viewing, taken_over) = {
            let mut state = self.mobile();
            state.viewers += 1;
            let mut taken_over = self.takeover.subscribe();
            taken_over.borrow_and_update();
            (state.generation, state.viewers == 1, taken_over)
        };
        if became_viewing {
            let _ = self.watch.send(SessionEvent::MobileViewing {
                session: self.id,
                viewing: true,
            });
        }
        (
            MobileViewer {
                live: self.clone(),
                generation,
            },
            taken_over,
        )
    }

    fn release_mobile(&self, generation: u64) {
        let became_idle = {
            let mut state = self.mobile();
            if state.generation != generation || state.viewers == 0 {
                false
            } else {
                state.viewers -= 1;
                state.viewers == 0
            }
        };
        if became_idle {
            let _ = self.watch.send(SessionEvent::MobileViewing {
                session: self.id,
                viewing: false,
            });
        }
    }

    pub(crate) fn takeover_mobile(&self) {
        let had_viewers = {
            let mut state = self.mobile();
            state.generation = state.generation.wrapping_add(1);
            let had = state.viewers > 0;
            state.viewers = 0;
            self.takeover.send_replace(state.generation);
            had
        };
        if had_viewers {
            let _ = self.watch.send(SessionEvent::MobileViewing {
                session: self.id,
                viewing: false,
            });
        }
    }

    fn link(&self) -> MutexGuard<'_, HolderLink> {
        self.link.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn install(&self, connection: &Connection) {
        *self.link() = connection.link.clone();
        self.pid.store(connection.pid, Ordering::SeqCst);
        self.last_output_ms
            .store(connection.last_output_ms, Ordering::SeqCst);
        self.wire.store(connection.wire, Ordering::SeqCst);
    }

    pub(crate) fn wire(&self) -> u32 {
        self.wire.load(Ordering::SeqCst)
    }

    pub(crate) fn pid(&self) -> u32 {
        self.pid.load(Ordering::SeqCst)
    }

    pub(crate) fn last_output_ms(&self) -> u64 {
        self.last_output_ms.load(Ordering::SeqCst)
    }

    pub(crate) fn is_closing(&self) -> bool {
        self.closing.load(Ordering::SeqCst)
    }

    pub(crate) fn start_closing(&self) {
        self.closing.store(true, Ordering::SeqCst);
    }

    pub(crate) fn signal_group(&self, signal: Signal) {
        let Some(group) = Pid::from_raw(self.pid() as i32) else {
            return;
        };
        match kill_process_group(group, signal) {
            Ok(()) | Err(Errno::SRCH) => {}
            Err(error) => eprintln!("cannot signal session {}: {error}", self.id.0),
        }
    }

    pub(crate) async fn close(&self) {
        let (reply, acknowledged) = oneshot::channel();
        let requested = self
            .request(|id| ToHolder::Close { id }, Pending::Closing(reply))
            .await;
        let closing = requested.is_ok()
            && matches!(
                tokio::time::timeout(CLOSE_ACK, acknowledged).await,
                Ok(Ok(()))
            );
        if !closing {
            self.signal_group(Signal::HUP);
        }
    }

    pub(crate) async fn wait_ended(&self) {
        let mut ended = self.ended.subscribe();
        if ended.wait_for(|ended| *ended).await.is_err() {
            eprintln!("session {} end signal dropped", self.id.0);
        }
    }

    pub(crate) fn mark_ended(&self) {
        self.ended.send_replace(true);
    }

    fn note_client(&self, request: &ToHolder) {
        if request.drives_client_output() {
            self.last_client_ms.store(now_ms(), Ordering::SeqCst);
        }
    }

    pub(crate) async fn send(&self, request: ToHolder) -> Result<(), LinkLost> {
        self.note_client(&request);
        let outbox = self.link().outbox.clone();
        outbox.send(request).await.map_err(|_| LinkLost)
    }

    pub(crate) async fn request(
        &self,
        request: impl FnOnce(u64) -> ToHolder,
        pending: Pending,
    ) -> Result<(), LinkLost> {
        let id = self.next_request.fetch_add(1, Ordering::SeqCst);
        let request = request(id);
        self.note_client(&request);
        let (outbox, pending_replies) = {
            let link = self.link();
            lock(&link.pending)
                .as_mut()
                .ok_or(LinkLost)?
                .insert(id, pending);
            (link.outbox.clone(), link.pending.clone())
        };
        if outbox.send(request).await.is_err() {
            if let Some(map) = lock(&pending_replies).as_mut() {
                map.remove(&id);
            }
            return Err(LinkLost);
        }
        Ok(())
    }
}

fn lock(pending: &PendingReplies) -> MutexGuard<'_, Option<HashMap<u64, Pending>>> {
    pending.lock().unwrap_or_else(PoisonError::into_inner)
}

struct Subscriber {
    events: mpsc::Sender<SessionEvent>,
}

impl Subscriber {
    fn spawn(
        session: SessionId,
        sink: EventSink<Session>,
        mobile: Option<(MobileViewer, watch::Receiver<u64>)>,
    ) -> Self {
        let (events, mut queue) = mpsc::channel(SUBSCRIBER_QUEUE);
        tokio::spawn(async move {
            if let Some((_mobile, mut taken_over)) = mobile {
                loop {
                    tokio::select! {
                        () = sink.closed() => return,
                        changed = taken_over.changed() => {
                            if changed.is_ok() {
                                let _ = sink.send(SessionEvent::TakenOver { session }).await;
                            }
                            return;
                        }
                        event = queue.recv() => {
                            let Some(event) = event else { return };
                            if sink.send(event).await.is_err() {
                                return;
                            }
                        }
                    }
                }
            } else {
                loop {
                    tokio::select! {
                        () = sink.closed() => return,
                        event = queue.recv() => {
                            let Some(event) = event else { return };
                            if sink.send(event).await.is_err() {
                                return;
                            }
                        }
                    }
                }
            }
        });
        Self { events }
    }

    fn output(&self, session: SessionId, bytes: &[u8]) -> bool {
        if self.events.capacity() <= 1 {
            self.finish(SessionEvent::Detached { session });
            return false;
        }
        let event = SessionEvent::Output {
            session,
            bytes: bytes.to_vec(),
        };
        self.events.try_send(event).is_ok()
    }

    fn finish(&self, event: SessionEvent) {
        match self.events.try_send(event) {
            Ok(()) | Err(TrySendError::Closed(_)) => {}
            Err(TrySendError::Full(_)) => eprintln!("subscriber queue full at its final event"),
        }
    }
}

pub(crate) struct Supervisor {
    live: Arc<Live>,
    frames: Frames,
    writer: JoinHandle<()>,
    pending: PendingReplies,
    subscribers: Vec<Subscriber>,
}

impl Supervisor {
    pub(crate) fn new(live: Arc<Live>, connection: Connection) -> Self {
        Self {
            live,
            pending: connection.link.pending,
            frames: connection.frames,
            writer: connection.writer,
            subscribers: Vec::new(),
        }
    }

    pub(crate) fn live(&self) -> &Arc<Live> {
        &self.live
    }

    pub(crate) async fn relay(&mut self, mut on_detected: impl FnMut(Detected)) {
        loop {
            let frame = tokio::select! {
                frame = self.frames.next() => match frame {
                    Some(frame) => frame,
                    None => break,
                },
                _ = &mut self.writer => break,
            };
            let message = match frame
                .and_then(|frame| decode::<FromHolder>(&frame).map_err(io::Error::other))
            {
                Ok(message) => message,
                Err(error) => {
                    eprintln!("holder of session {} failed: {error}", self.live.id.0);
                    break;
                }
            };
            self.handle(message, &mut on_detected);
        }
        self.writer.abort();
        lock(&self.pending).take();
    }

    fn take_pending(&self, id: u64) -> Option<Pending> {
        lock(&self.pending).as_mut()?.remove(&id)
    }

    fn handle(&mut self, message: FromHolder, on_detected: &mut impl FnMut(Detected)) {
        let session = self.live.id;
        match message {
            FromHolder::Output(bytes) => {
                let at_ms = now_ms();
                if !is_client_echo(self.live.last_client_ms.load(Ordering::SeqCst), at_ms) {
                    self.live.last_output_ms.store(at_ms, Ordering::SeqCst);
                }
                if !bytes.is_empty() {
                    self.live.record_output();
                }
                self.subscribers
                    .retain(|subscriber| subscriber.output(session, &bytes));
            }
            FromHolder::Snapshot { id, snapshot } => match self.take_pending(id) {
                Some(Pending::Snapshot {
                    reply,
                    events,
                    mobile,
                }) => {
                    if reply.send(snapshot).is_ok() {
                        self.subscribers
                            .push(Subscriber::spawn(session, events, mobile));
                    }
                }
                _ => eprintln!("unexpected snapshot {id} from session {}", session.0),
            },
            FromHolder::Text { id, text } => match self.take_pending(id) {
                Some(Pending::Text(reply)) => {
                    if reply.send(text).is_err() {
                        eprintln!("read requester of session {} left", session.0);
                    }
                }
                _ => eprintln!("unexpected text {id} from session {}", session.0),
            },
            FromHolder::Closing { id } => match self.take_pending(id) {
                Some(Pending::Closing(reply)) => {
                    if reply.send(()).is_err() {
                        eprintln!("close requester of session {} left", session.0);
                    }
                }
                _ => eprintln!("unexpected close reply {id} from session {}", session.0),
            },
            FromHolder::Pasted { id, queued } => match self.take_pending(id) {
                Some(Pending::Pasted(reply)) => {
                    if reply.send(queued).is_err() {
                        eprintln!("paste requester of session {} left", session.0);
                    }
                }
                _ => eprintln!("unexpected paste reply {id} from session {}", session.0),
            },
            FromHolder::Detected(detected) => {
                on_detected(detected);
            }
            FromHolder::Welcome { .. } | FromHolder::Ready { .. } => {
                eprintln!("unexpected welcome from session {}", session.0);
            }
        }
    }

    pub(crate) fn resume(&mut self, connection: Connection) {
        self.detach_all();
        self.writer.abort();
        self.live.install(&connection);
        self.pending = connection.link.pending;
        self.frames = connection.frames;
        self.writer = connection.writer;
    }

    fn detach_all(&mut self) {
        let session = self.live.id;
        for subscriber in self.subscribers.drain(..) {
            subscriber.finish(SessionEvent::Detached { session });
        }
    }

    pub(crate) fn end(mut self) -> Arc<Live> {
        self.writer.abort();
        let session = self.live.id;
        for subscriber in self.subscribers.drain(..) {
            subscriber.finish(SessionEvent::Ended { session });
        }
        self.live
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::time::Duration;

    use futures_util::SinkExt;
    use mango_protocol::channel;
    use tokio::net::UnixStream;
    use tokio::sync::{broadcast, oneshot};

    use super::*;
    use crate::wire::HOLDER_WIRE;

    #[tokio::test]
    async fn relay_exits_promptly_when_writer_fails_and_request_cleans_pending() {
        let (daemon_side, holder_side) = UnixStream::pair().unwrap();
        let (mut holder_sink, holder_frames) = channel(holder_side).split();
        let ready = encode(&FromHolder::Ready {
            pid: 4242,
            last_output_ms: 1,
            wire: HOLDER_WIRE,
        })
        .unwrap();
        holder_sink.send(ready).await.unwrap();

        let (sink, mut frames) = channel(daemon_side).split();
        let first = frames.next().await.unwrap().unwrap();
        let FromHolder::Ready {
            pid,
            last_output_ms,
            wire,
        } = decode(&first).unwrap()
        else {
            panic!("expected ready frame");
        };
        let (outbox, queue) = mpsc::channel(HOLDER_QUEUE);
        let writer = tokio::spawn(write_requests(sink, queue));
        let connection = Connection {
            frames,
            writer,
            link: HolderLink {
                outbox,
                pending: Arc::new(Mutex::new(Some(HashMap::new()))),
            },
            pid,
            last_output_ms,
            wire,
        };
        let (watch, _) = broadcast::channel(8);
        let live = Arc::new(Live::new(
            SessionId(60),
            SessionDir::new(PathBuf::from("/tmp/mango-live-unit")),
            &connection,
            watch,
            None,
            true,
        ));
        let mut supervisor = Supervisor::new(live.clone(), connection);
        let pending_ref = live.link().pending.clone();

        drop(holder_frames);
        drop(holder_sink);

        let _ = live.send(ToHolder::Close { id: 1 }).await;
        tokio::time::timeout(Duration::from_secs(2), supervisor.relay(|_| {}))
            .await
            .expect("relay should exit when holder writer closes");

        let (tx, _rx) = oneshot::channel();
        let err = live
            .request(|id| ToHolder::Close { id }, Pending::Closing(tx))
            .await;
        assert!(err.is_err());
        assert!(lock(&pending_ref).is_none());
    }
}
