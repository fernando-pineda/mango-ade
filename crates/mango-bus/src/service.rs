use std::collections::HashMap;
use std::fs::DirBuilder;
use std::io;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use mango_daemon::{BOT_TOOLS_ONLY, Caller, EventSink, SendError, Service};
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
    waiters: Mutex<HashMap<SessionId, Waiters>>,
}

impl Shared {
    fn waiters(&self) -> MutexGuard<'_, HashMap<SessionId, Waiters>> {
        self.waiters.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn wake(&self, session: SessionId) {
        if let Some(waiters) = self.waiters().get(&session) {
            waiters.notify.notify_one();
        }
    }
}

#[derive(Default)]
struct Waiters {
    notify: Arc<Notify>,
    count: usize,
}

struct Waiter<'a> {
    shared: &'a Shared,
    session: SessionId,
    notify: Arc<Notify>,
}

impl<'a> Waiter<'a> {
    fn register(shared: &'a Shared, session: SessionId) -> Self {
        let mut waiters = shared.waiters();
        let entry = waiters.entry(session).or_default();
        entry.count += 1;
        Self {
            shared,
            session,
            notify: entry.notify.clone(),
        }
    }
}

impl Drop for Waiter<'_> {
    fn drop(&mut self) {
        let mut waiters = self.shared.waiters();
        if let Some(entry) = waiters.get_mut(&self.session) {
            entry.count -= 1;
            if entry.count == 0 {
                waiters.remove(&self.session);
            }
        }
    }
}

impl<D: SessionDirectory> BusService<D> {
    pub fn open(state_dir: &Path, sessions: D) -> Result<Self, OpenError> {
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(state_dir)
            .map_err(|source| OpenError::Io {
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
            self.shared.wake(*receiver);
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
        let waiter = Waiter::register(&self.shared, session);
        loop {
            let notified = waiter.notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            let messages = self.shared.store.take(session, MAX_BATCH_BYTES)?;
            if !messages.is_empty() {
                self.acknowledge(session, &messages, events);
                return Ok(BusResponse::Messages(messages));
            }
            if !wait {
                return Ok(BusResponse::Messages(messages));
            }
            tokio::select! {
                () = &mut notified => {}
                () = events.closed() => return Ok(BusResponse::Messages(Vec::new())),
            }
        }
    }

    async fn history(&self, session: SessionId, last: u32) -> Result<BusResponse, BusError> {
        if !self.sessions.is_listed(session).await {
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
                    shared.wake(session);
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

    fn authorize(&self, caller: Caller, request: &BusRequest) -> Result<(), String> {
        match caller {
            Caller::Owner => Ok(()),
            Caller::Session(session) => session_may(session, request),
            Caller::Bot(_) => Err(BOT_TOOLS_ONLY.to_owned()),
        }
    }
}

fn session_may(caller: SessionId, request: &BusRequest) -> Result<(), String> {
    match request {
        BusRequest::Send { from, .. } if *from != Some(caller) => {
            Err(format!("session {} may send only as itself", caller.0))
        }
        BusRequest::Inbox { session, .. } | BusRequest::History { session, .. }
            if *session != caller =>
        {
            Err(format!("session {} may read only its own inbox", caller.0))
        }
        BusRequest::Send { .. } | BusRequest::Inbox { .. } | BusRequest::History { .. } => Ok(()),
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

#[cfg(test)]
mod tests {
    use super::*;

    fn shared() -> Shared {
        Shared {
            store: Store::open(Path::new(":memory:")).unwrap(),
            waiters: Mutex::new(HashMap::new()),
        }
    }

    #[test]
    fn a_session_is_tracked_only_while_someone_waits_for_it() {
        let shared = shared();
        let session = SessionId(2);

        shared.wake(session);
        assert!(shared.waiters().is_empty());

        let first = Waiter::register(&shared, session);
        let second = Waiter::register(&shared, session);
        drop(first);
        assert_eq!(shared.waiters()[&session].count, 1);
        drop(second);
        assert!(shared.waiters().is_empty());
    }
}
