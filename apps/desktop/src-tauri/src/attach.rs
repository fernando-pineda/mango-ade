use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};

use mango_client::ClientError;
use mango_protocol::session::{Session, SessionEvent, SessionId, SessionRequest, SessionResponse};
use tokio::sync::watch;
use tokio::task::JoinHandle;

use crate::config::PlaceId;
use crate::place::{CommandError, Connector, RETRY};

pub const SNAPSHOT: u8 = 0;
pub const OUTPUT: u8 = 1;
pub const LOST: u8 = 2;
pub const ENDED: u8 = 3;

pub type FrameSink = Box<dyn Fn(Vec<u8>) -> bool + Send + Sync>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Size {
    pub cols: u16,
    pub rows: u16,
}

struct Attachment {
    place: PlaceId,
    session: SessionId,
    size: watch::Sender<Size>,
    task: JoinHandle<()>,
}

#[derive(Default)]
pub struct Attachments {
    next: AtomicU64,
    live: Mutex<HashMap<u64, Attachment>>,
}

impl Attachments {
    pub fn attach(
        &self,
        place: PlaceId,
        connector: Connector,
        session: SessionId,
        size: Size,
        sink: FrameSink,
    ) -> u64 {
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let (size, watched) = watch::channel(size);
        let task = tokio::spawn(stream(connector, session, watched, sink));
        self.lock().insert(
            id,
            Attachment {
                place,
                session,
                size,
                task,
            },
        );
        id
    }

    pub fn detach(&self, id: u64) {
        if let Some(attachment) = self.lock().remove(&id) {
            attachment.task.abort();
        }
    }

    pub fn resize(&self, id: u64, size: Size) -> Result<(PlaceId, SessionId), CommandError> {
        let live = self.lock();
        let attachment = live.get(&id).ok_or(CommandError::UnknownAttachment(id))?;
        attachment.size.send_replace(size);
        Ok((attachment.place, attachment.session))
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
}

async fn stream(
    connector: Connector,
    session: SessionId,
    size: watch::Receiver<Size>,
    sink: FrameSink,
) {
    let mut lost = false;
    loop {
        match follow(&connector, session, &size, &sink, &mut lost).await {
            Ok(Stop::Ended) => {
                sink(frame(ENDED, &[]));
                return;
            }
            Ok(Stop::SinkGone) => return,
            Err(error) => {
                if !lost {
                    eprintln!("attachment to session {} lost: {error}", session.0);
                    if !sink(frame(LOST, &[])) {
                        return;
                    }
                    lost = true;
                }
                tokio::time::sleep(RETRY).await;
            }
        }
    }
}

async fn follow(
    connector: &Connector,
    session: SessionId,
    size: &watch::Receiver<Size>,
    sink: &FrameSink,
    lost: &mut bool,
) -> Result<Stop, ClientError> {
    let mut client = connector.connect().await?;
    let Size { cols, rows } = *size.borrow();
    let request = SessionRequest::Attach {
        session,
        cols,
        rows,
    };
    let (response, mut events) = client.request_stream::<Session>(request).await?;
    let snapshot = match response {
        SessionResponse::Attached(snapshot) => snapshot,
        SessionResponse::Error(_) => return Ok(Stop::Ended),
        _ => return Err(ClientError::UnexpectedFrame),
    };
    if !sink(frame(SNAPSHOT, &snapshot.screen)) {
        return Ok(Stop::SinkGone);
    }
    *lost = false;
    while let Some(event) = events.next().await {
        match event? {
            SessionEvent::Output { bytes, .. } => {
                if !sink(frame(OUTPUT, &bytes)) {
                    return Ok(Stop::SinkGone);
                }
            }
            SessionEvent::Ended { .. } => return Ok(Stop::Ended),
        }
    }
    Err(ClientError::Closed)
}

fn frame(tag: u8, bytes: &[u8]) -> Vec<u8> {
    let mut frame = Vec::with_capacity(bytes.len() + 1);
    frame.push(tag);
    frame.extend_from_slice(bytes);
    frame
}
