use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use mango_daemon::{EventSink, SendError, Service};
use mango_protocol::bus::{Bus, BusError, BusEvent, BusRequest, BusResponse, Message, MessageId};
use mango_protocol::session::SessionId;
use tokio::sync::Notify;

use crate::MAX_TEXT_BYTES;
use crate::directory::SessionDirectory;
use crate::store::Store;

const DATABASE: &str = "bus.sqlite3";
const MAX_BATCH_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, thiserror::Error)]
pub enum OpenError {
    #[error("cannot create the state directory {path}: {source}")]
    Io { path: PathBuf, source: io::Error },
    #[error("cannot open the message database: {0}")]
    Storage(#[from] rusqlite::Error),
}

pub struct BusService<D> {
    shared: Arc<Shared>,
    sessions: D,
}

struct Shared {
    store: Store,
    waiters: Mutex<HashMap<SessionId, Arc<Notify>>>,
}

impl Shared {
    fn waiter(&self, session: SessionId) -> Arc<Notify> {
        let mut waiters = self.waiters.lock().unwrap_or_else(PoisonError::into_inner);
        waiters.entry(session).or_default().clone()
    }
}

impl<D: SessionDirectory> BusService<D> {
    pub fn open(state_dir: &Path, sessions: D) -> Result<Self, OpenError> {
        std::fs::create_dir_all(state_dir).map_err(|source| OpenError::Io {
            path: state_dir.to_owned(),
            source,
        })?;
        let store = Store::open(&state_dir.join(DATABASE))?;
        Ok(Self {
            shared: Arc::new(Shared {
                store,
                waiters: Mutex::new(HashMap::new()),
            }),
            sessions,
        })
    }

    async fn send(
        &self,
        from: Option<SessionId>,
        to: SessionId,
        tree: bool,
        text: &str,
    ) -> Result<BusResponse, BusError> {
        if text.len() > MAX_TEXT_BYTES {
            return Err(BusError::TooLarge);
        }
        if let Some(from) = from
            && !self.sessions.contains(from).await
        {
            return Err(BusError::UnknownSession(from));
        }
        let receivers = if tree {
            let subtree = self.sessions.subtree(to).await;
            if subtree.is_empty() {
                return Err(BusError::UnknownSession(to));
            }
            subtree
        } else {
            if !self.sessions.contains(to).await {
                return Err(BusError::UnknownSession(to));
            }
            vec![to]
        };
        let ids = self
            .shared
            .store
            .insert(from, &receivers, text, now_ms()?)?;
        for receiver in &receivers {
            self.shared.waiter(*receiver).notify_one();
        }
        Ok(BusResponse::Sent(ids))
    }

    async fn inbox(
        &self,
        session: SessionId,
        wait: bool,
        events: EventSink<Bus>,
    ) -> Result<BusResponse, BusError> {
        if !self.sessions.contains(session).await {
            return Err(BusError::UnknownSession(session));
        }
        loop {
            let messages = self.shared.store.take(session, MAX_BATCH_BYTES)?;
            if messages.is_empty() {
                if !wait {
                    return Ok(BusResponse::Messages(messages));
                }
                self.shared.waiter(session).notified().await;
                continue;
            }
            self.acknowledge(session, &messages, events);
            return Ok(BusResponse::Messages(messages));
        }
    }

    async fn history(&self, session: SessionId, last: u32) -> Result<BusResponse, BusError> {
        if !self.sessions.contains(session).await {
            return Err(BusError::UnknownSession(session));
        }
        Ok(BusResponse::Messages(self.shared.store.history(
            session,
            last,
            MAX_BATCH_BYTES,
        )?))
    }

    fn acknowledge(&self, session: SessionId, messages: &[Message], events: EventSink<Bus>) {
        let shared = self.shared.clone();
        let ids: Vec<MessageId> = messages.iter().map(|message| message.id).collect();
        tokio::spawn(async move {
            match events.send(BusEvent::Taken(ids.clone())).await {
                Ok(()) => {}
                Err(SendError::ChannelClosed) => {
                    if let Err(error) = shared.store.release(&ids) {
                        eprintln!("bus could not release taken messages: {error:?}");
                    }
                    shared.waiter(session).notify_one();
                }
                Err(SendError::Encode(error)) => eprintln!("bus event encoding failed: {error}"),
            }
        });
    }
}

impl<D: SessionDirectory> Service for BusService<D> {
    type Family = Bus;

    async fn handle(&self, request: BusRequest, events: EventSink<Bus>) -> BusResponse {
        let outcome = match request {
            BusRequest::Send {
                from,
                to,
                tree,
                text,
            } => self.send(from, to, tree, &text).await,
            BusRequest::Inbox { session, wait } => self.inbox(session, wait, events).await,
            BusRequest::History { session, last } => self.history(session, last).await,
        };
        outcome.unwrap_or_else(BusResponse::Error)
    }
}

fn now_ms() -> Result<u64, BusError> {
    let elapsed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| {
            eprintln!("bus cannot read the system clock: {error}");
            BusError::Storage
        })?;
    u64::try_from(elapsed.as_millis()).map_err(|error| {
        eprintln!("bus cannot express the system clock: {error}");
        BusError::Storage
    })
}
