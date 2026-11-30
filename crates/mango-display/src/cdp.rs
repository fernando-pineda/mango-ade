use std::collections::HashMap;
use std::io::{PipeReader, PipeWriter};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::unix::pipe;
use tokio::sync::{Mutex, broadcast, oneshot};

use crate::family::DisplayError;

const CALL_TIMEOUT: Duration = Duration::from_secs(30);
const EVENT_BACKLOG: usize = 256;
const DELIMITER: u8 = 0;

#[derive(Clone)]
pub struct Cdp {
    shared: Arc<Shared>,
}

struct Shared {
    writer: Mutex<pipe::Sender>,
    pending: StdMutex<Option<HashMap<u64, Reply>>>,
    next_id: AtomicU64,
    events: StdMutex<Option<broadcast::Sender<Event>>>,
}

type Reply = oneshot::Sender<Result<Value, DisplayError>>;

#[derive(Debug, Clone)]
pub struct Event {
    pub session: Option<String>,
    pub method: String,
    pub params: Value,
}

#[derive(Deserialize)]
struct Incoming {
    id: Option<u64>,
    method: Option<String>,
    #[serde(default)]
    params: Value,
    result: Option<Value>,
    error: Option<Value>,
    #[serde(rename = "sessionId")]
    session: Option<String>,
}

impl Cdp {
    pub fn start(to_chrome: PipeWriter, from_chrome: PipeReader) -> Result<Self, DisplayError> {
        let writer = pipe::Sender::from_owned_fd(to_chrome.into())
            .map_err(|error| DisplayError::ChromeFailed(format!("DevTools pipe: {error}")))?;
        let reader = pipe::Receiver::from_owned_fd(from_chrome.into())
            .map_err(|error| DisplayError::ChromeFailed(format!("DevTools pipe: {error}")))?;
        let (events, _) = broadcast::channel(EVENT_BACKLOG);
        let shared = Arc::new(Shared {
            writer: Mutex::new(writer),
            pending: StdMutex::new(Some(HashMap::new())),
            next_id: AtomicU64::new(1),
            events: StdMutex::new(Some(events)),
        });
        tokio::spawn(read(shared.clone(), reader));
        Ok(Self { shared })
    }

    pub fn events(&self) -> broadcast::Receiver<Event> {
        let events = self
            .shared
            .events
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        match &*events {
            Some(events) => events.subscribe(),
            None => broadcast::channel(1).1,
        }
    }

    pub async fn call<R: DeserializeOwned>(
        &self,
        session: Option<&str>,
        method: &str,
        params: Value,
    ) -> Result<R, DisplayError> {
        let id = self.shared.next_id.fetch_add(1, Ordering::Relaxed);
        let (reply, replied) = oneshot::channel();
        self.shared
            .pending()
            .as_mut()
            .ok_or_else(closed)?
            .insert(id, reply);
        let mut message = json!({ "id": id, "method": method, "params": params });
        if let Some(session) = session {
            message["sessionId"] = json!(session);
        }
        let mut bytes = message.to_string().into_bytes();
        bytes.push(DELIMITER);
        let written = self.shared.writer.lock().await.write_all(&bytes).await;
        if let Err(error) = written {
            self.forget(id);
            return Err(DisplayError::Failed(format!("DevTools {method}: {error}")));
        }
        let result = match tokio::time::timeout(CALL_TIMEOUT, replied).await {
            Ok(Ok(result)) => result?,
            Ok(Err(_)) => return Err(closed()),
            Err(_) => {
                self.forget(id);
                return Err(DisplayError::Failed(format!(
                    "DevTools {method}: no answer in {}s",
                    CALL_TIMEOUT.as_secs()
                )));
            }
        };
        serde_json::from_value(result)
            .map_err(|error| DisplayError::Failed(format!("DevTools {method}: {error}")))
    }

    fn forget(&self, id: u64) {
        if let Some(pending) = self.shared.pending().as_mut() {
            pending.remove(&id);
        }
    }
}

impl Shared {
    fn pending(&self) -> MutexGuard<'_, Option<HashMap<u64, Reply>>> {
        self.pending.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

async fn read(shared: Arc<Shared>, reader: pipe::Receiver) {
    let mut reader = BufReader::new(reader);
    let mut buffer = Vec::new();
    loop {
        buffer.clear();
        match reader.read_until(DELIMITER, &mut buffer).await {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        if buffer.last() == Some(&DELIMITER) {
            buffer.pop();
        }
        match serde_json::from_slice::<Incoming>(&buffer) {
            Ok(incoming) => dispatch(&shared, incoming),
            Err(error) => eprintln!("DevTools message not understood: {error}"),
        }
    }
    shared
        .events
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take();
    let pending = shared.pending().take().unwrap_or_default();
    for (_, reply) in pending {
        let _ = reply.send(Err(closed()));
    }
}

fn dispatch(shared: &Shared, incoming: Incoming) {
    if let Some(id) = incoming.id {
        let reply = shared
            .pending()
            .as_mut()
            .and_then(|pending| pending.remove(&id));
        if let Some(reply) = reply {
            let result = match incoming.error {
                Some(error) => Err(DisplayError::Failed(format!("DevTools: {error}"))),
                None => Ok(incoming.result.unwrap_or(Value::Null)),
            };
            let _ = reply.send(result);
        }
    } else if let Some(method) = incoming.method {
        let events = shared.events.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(events) = &*events {
            let _ = events.send(Event {
                session: incoming.session,
                method,
                params: incoming.params,
            });
        }
    }
}

fn closed() -> DisplayError {
    DisplayError::Failed("the browser closed its DevTools pipe".to_owned())
}
