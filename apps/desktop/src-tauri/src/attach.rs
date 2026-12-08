use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};

use mango_client::ClientError;
use mango_protocol::session::{
    Session, SessionError, SessionEvent, SessionId, SessionRequest, SessionResponse, Snapshot,
};
use tokio::sync::watch;
use tokio::task::JoinHandle;

use crate::config::PlaceId;
use crate::place::{Backoff, CommandError, Connector, wait_retry};

pub const SNAPSHOT: u8 = 0;
pub const OUTPUT: u8 = 1;
pub const LOST: u8 = 2;
pub const ENDED: u8 = 3;
pub const TAKEN_OVER: u8 = 4;

const HISTORY_BYTES: u32 = 256 * 1024;
const FULL_RESET: &[u8] = b"\x1bc";
const AFTER_HISTORY: &[u8] = b"\x18\x1b[?1049l\x1b[!p\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1005l\x1b[?1006l\x1b[?1004l\x1b>\x1b[0 q\x1b[2J\x1b[H";

pub type FrameSink = Arc<dyn Fn(Vec<u8>) -> bool + Send + Sync>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Size {
    pub cols: u16,
    pub rows: u16,
}

struct Attachment {
    place: PlaceId,
    session: SessionId,
    size: watch::Sender<Size>,
    sink: FrameSink,
    task: JoinHandle<()>,
}

#[derive(Default)]
pub struct Attachments {
    next: AtomicU64,
    live: Arc<Mutex<HashMap<u64, Attachment>>>,
}

impl Attachments {
    pub fn attach(
        &self,
        place: PlaceId,
        connector: Connector,
        session: SessionId,
        size: Size,
        mobile: bool,
        sink: FrameSink,
    ) -> u64 {
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let (size, watched) = watch::channel(size);
        let mut live = self.lock();
        let task = tokio::spawn(stream(
            id,
            Arc::downgrade(&self.live),
            connector,
            session,
            watched,
            mobile,
            sink.clone(),
        ));
        live.insert(
            id,
            Attachment {
                place,
                session,
                size,
                sink,
                task,
            },
        );
        id
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.lock().len()
    }

    pub fn detach(&self, id: u64) {
        if let Some(attachment) = self.lock().remove(&id) {
            attachment.task.abort();
        }
    }

    pub async fn end_place(&self, place: PlaceId) {
        let ended: Vec<Attachment> = {
            let mut live = self.lock();
            let ids: Vec<u64> = live
                .iter()
                .filter(|(_, attachment)| attachment.place == place)
                .map(|(id, _)| *id)
                .collect();
            ids.iter().filter_map(|id| live.remove(id)).collect()
        };
        for attachment in ended {
            attachment.task.abort();
            let _ = attachment.task.await;
            (attachment.sink)(frame(ENDED, &[]));
        }
    }

    pub fn resize(&self, id: u64, size: Size) -> Result<(PlaceId, SessionId), CommandError> {
        let live = self.lock();
        let attachment = live.get(&id).ok_or(CommandError::UnknownAttachment(id))?;
        attachment.size.send_replace(size);
        Ok((attachment.place.clone(), attachment.session))
    }

    pub fn update_session_size(&self, place: PlaceId, session: SessionId, size: Size) {
        for attachment in self.lock().values() {
            if attachment.place == place && attachment.session == session {
                attachment.size.send_replace(size);
            }
        }
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<u64, Attachment>> {
        self.live.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Drop for Attachments {
    fn drop(&mut self) {
        for attachment in self.lock().values() {
            attachment.task.abort();
        }
    }
}

enum Stop {
    Ended,
    SinkGone,
    Detached,
    TakenOver,
}

#[derive(Debug, thiserror::Error)]
enum Broken {
    #[error(transparent)]
    Client(#[from] ClientError),
    #[error("the session holder is restarting")]
    Interrupted,
}

async fn stream(
    id: u64,
    live: Weak<Mutex<HashMap<u64, Attachment>>>,
    connector: Connector,
    session: SessionId,
    size: watch::Receiver<Size>,
    mobile: bool,
    sink: FrameSink,
) {
    let mut lost = false;
    let mut backoff = Backoff::default();
    let mut foreground = connector.foreground();
    let mut reconnect = connector.reconnects();
    loop {
        match follow(
            &connector,
            session,
            &size,
            mobile,
            &sink,
            &mut lost,
            &mut backoff,
        )
        .await
        {
            Ok(Stop::Ended) => {
                sink(frame(ENDED, &[]));
                break;
            }
            Ok(Stop::TakenOver) => {
                sink(frame(TAKEN_OVER, &[]));
                break;
            }
            Ok(Stop::SinkGone) => break,
            Ok(Stop::Detached) => {}
            Err(error) => {
                if connector.is_updating() {
                    if !*foreground.borrow() && foreground.wait_for(|active| *active).await.is_err()
                    {
                        break;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
                    continue;
                }
                if !lost {
                    eprintln!("attachment to session {} lost: {error}", session.0);
                    if !sink(frame(LOST, &[])) {
                        break;
                    }
                    lost = true;
                }
                if !wait_retry(&mut backoff, &mut foreground, &mut reconnect).await {
                    break;
                }
            }
        }
    }
    if let Some(live) = live.upgrade() {
        live.lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&id);
    }
}

async fn follow(
    connector: &Connector,
    session: SessionId,
    size: &watch::Receiver<Size>,
    mobile: bool,
    sink: &FrameSink,
    lost: &mut bool,
    backoff: &mut Backoff,
) -> Result<Stop, Broken> {
    let mut client = connector.connect().await?;
    let Size { cols, rows } = *size.borrow();
    let request = SessionRequest::Attach {
        session,
        cols,
        rows,
        mobile,
    };
    let (response, mut events) = client.request_stream::<Session>(request).await?;
    let snapshot = match response {
        SessionResponse::Attached(snapshot) => snapshot,
        SessionResponse::Error(SessionError::Interrupted(_)) => return Err(Broken::Interrupted),
        SessionResponse::Error(_) => return Ok(Stop::Ended),
        _ => return Err(ClientError::UnexpectedFrame.into()),
    };
    let history = history(connector, session, snapshot.offset).await?;
    if !sink(frame(SNAPSHOT, &with_history(&history, &snapshot))) {
        return Ok(Stop::SinkGone);
    }
    *lost = false;
    backoff.reset();
    while let Some(event) = events.next().await {
        match event? {
            SessionEvent::Output { bytes, .. } => {
                if !sink(frame(OUTPUT, &bytes)) {
                    return Ok(Stop::SinkGone);
                }
            }
            SessionEvent::Ended { .. } => return Ok(Stop::Ended),
            SessionEvent::Detached { .. } => return Ok(Stop::Detached),
            SessionEvent::TakenOver { .. } => return Ok(Stop::TakenOver),
            SessionEvent::MobileViewing { .. }
            | SessionEvent::Split { .. }
            | SessionEvent::BrowserOpened { .. } => {
                return Err(ClientError::UnexpectedFrame.into());
            }
        }
    }
    Err(ClientError::Closed.into())
}

async fn history(
    connector: &Connector,
    session: SessionId,
    offset: u64,
) -> Result<Vec<u8>, Broken> {
    let start = offset.saturating_sub(u64::from(HISTORY_BYTES));
    let len = u32::try_from(offset - start).unwrap_or(HISTORY_BYTES);
    if len == 0 {
        return Ok(Vec::new());
    }
    let mut client = connector.connect().await?;
    match client
        .request::<Session>(SessionRequest::Scrollback {
            session,
            start,
            len,
        })
        .await?
    {
        SessionResponse::Scrollback {
            start, mut bytes, ..
        } => {
            if start > 0 {
                let first_line = bytes
                    .iter()
                    .position(|&byte| byte == b'\n')
                    .map_or(bytes.len(), |end| end + 1);
                bytes.drain(..first_line);
            }
            Ok(bytes)
        }
        SessionResponse::Error(SessionError::Interrupted(_)) => Err(Broken::Interrupted),
        SessionResponse::Error(_) => Ok(Vec::new()),
        _ => Err(ClientError::UnexpectedFrame.into()),
    }
}

fn with_history(history: &[u8], snapshot: &Snapshot) -> Vec<u8> {
    if history.is_empty() {
        return snapshot.screen.clone();
    }
    let screen = snapshot
        .screen
        .strip_prefix(FULL_RESET)
        .unwrap_or(&snapshot.screen);
    [history, AFTER_HISTORY, screen].concat()
}

pub fn frame(tag: u8, bytes: &[u8]) -> Vec<u8> {
    let mut frame = Vec::with_capacity(bytes.len() + 1);
    frame.push(tag);
    frame.extend_from_slice(bytes);
    frame
}
