use std::collections::HashMap;
#[cfg(any(target_os = "macos", test))]
use std::io::{PipeReader, PipeWriter};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
#[cfg(any(target_os = "macos", test))]
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
#[cfg(any(target_os = "macos", test))]
use tokio::net::unix::pipe;
use tokio::sync::{broadcast, mpsc, oneshot};

use crate::family::DisplayError;
#[cfg(target_os = "linux")]
use crate::ws;

const CALL_TIMEOUT: Duration = Duration::from_secs(30);
#[cfg(target_os = "linux")]
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const EVENT_BACKLOG: usize = 256;
const WATCHED_ONLY: &str = "Network.";
#[cfg(any(target_os = "macos", test))]
const DELIMITER: u8 = 0;
const REVEALING: [&str; 4] = [
    "Runtime.enable",
    "Console.enable",
    "Debugger.enable",
    "Accessibility.enable",
];

#[derive(Clone)]
pub struct Cdp {
    shared: Arc<Shared>,
}

struct Shared {
    outgoing: mpsc::UnboundedSender<Vec<u8>>,
    pending: StdMutex<Option<HashMap<u64, Reply>>>,
    next_id: AtomicU64,
    events: StdMutex<Option<broadcast::Sender<Event>>>,
    watchers: StdMutex<Vec<Watcher>>,
}

struct Watcher {
    session: String,
    methods: &'static [&'static str],
    sender: mpsc::UnboundedSender<Event>,
}

enum Writer {
    #[cfg(any(target_os = "macos", test))]
    Pipe(pipe::Sender),
    #[cfg(target_os = "linux")]
    Socket(ws::Writer<tokio::net::tcp::OwnedWriteHalf>),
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
    #[cfg(any(target_os = "macos", test))]
    pub fn start(to_chrome: PipeWriter, from_chrome: PipeReader) -> Result<Self, DisplayError> {
        let writer = pipe::Sender::from_owned_fd(to_chrome.into())
            .map_err(|error| DisplayError::ChromeFailed(format!("DevTools pipe: {error}")))?;
        let reader = pipe::Receiver::from_owned_fd(from_chrome.into())
            .map_err(|error| DisplayError::ChromeFailed(format!("DevTools pipe: {error}")))?;
        let shared = Shared::start(Writer::Pipe(writer));
        tokio::spawn(read_pipe(shared.clone(), reader));
        Ok(Self { shared })
    }

    #[cfg(target_os = "linux")]
    pub async fn connect(endpoint: &str) -> Result<Self, DisplayError> {
        let unavailable = |reason: String| {
            DisplayError::Unavailable(format!("cannot attach to Chrome at {endpoint}: {reason}"))
        };
        let (reader, writer) = tokio::time::timeout(CONNECT_TIMEOUT, ws::connect(endpoint))
            .await
            .map_err(|_| unavailable(format!("no answer in {}s", CONNECT_TIMEOUT.as_secs())))?
            .map_err(|error| unavailable(error.to_string()))?;
        let shared = Shared::start(Writer::Socket(writer));
        tokio::spawn(read_socket(shared.clone(), reader));
        Ok(Self { shared })
    }

    pub fn is_closed(&self) -> bool {
        self.shared.pending().is_none()
    }

    pub fn watch(
        &self,
        session: &str,
        methods: &'static [&'static str],
    ) -> mpsc::UnboundedReceiver<Event> {
        let (sender, events) = mpsc::unbounded_channel();
        if self.shared.pending().is_some() {
            self.shared.watchers().push(Watcher {
                session: session.to_owned(),
                methods,
                sender,
            });
        }
        events
    }

    #[cfg(any(target_os = "macos", test))]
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
        stealthy(method)?;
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
        if self
            .shared
            .outgoing
            .send(message.to_string().into_bytes())
            .is_err()
        {
            self.forget(id);
            return Err(closed());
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
    fn start(writer: Writer) -> Arc<Self> {
        let (events, _) = broadcast::channel(EVENT_BACKLOG);
        let (outgoing, messages) = mpsc::unbounded_channel();
        let shared = Arc::new(Self {
            outgoing,
            pending: StdMutex::new(Some(HashMap::new())),
            next_id: AtomicU64::new(1),
            events: StdMutex::new(Some(events)),
            watchers: StdMutex::new(Vec::new()),
        });
        tokio::spawn(write(Arc::downgrade(&shared), writer, messages));
        shared
    }

    fn pending(&self) -> MutexGuard<'_, Option<HashMap<u64, Reply>>> {
        self.pending.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn watchers(&self) -> MutexGuard<'_, Vec<Watcher>> {
        self.watchers.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

async fn write(
    shared: std::sync::Weak<Shared>,
    mut writer: Writer,
    mut messages: mpsc::UnboundedReceiver<Vec<u8>>,
) {
    while let Some(message) = messages.recv().await {
        if let Err(error) = writer.send(message).await {
            eprintln!("DevTools message not sent: {error}");
            if let Some(shared) = shared.upgrade() {
                close(&shared);
            }
            return;
        }
    }
}

impl Writer {
    async fn send(&mut self, message: Vec<u8>) -> std::io::Result<()> {
        match self {
            #[cfg(any(target_os = "macos", test))]
            Self::Pipe(pipe) => {
                let mut message = message;
                message.push(DELIMITER);
                pipe.write_all(&message).await
            }
            #[cfg(target_os = "linux")]
            Self::Socket(socket) => socket.send(&message).await,
        }
    }
}

fn stealthy(method: &str) -> Result<(), DisplayError> {
    if REVEALING.contains(&method) {
        return Err(DisplayError::Failed(format!(
            "DevTools {method} is refused: pages can detect it"
        )));
    }
    Ok(())
}

#[cfg(any(target_os = "macos", test))]
async fn read_pipe(shared: Arc<Shared>, reader: pipe::Receiver) {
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
        receive(&shared, &buffer);
    }
    close(&shared);
}

#[cfg(target_os = "linux")]
async fn read_socket(
    shared: Arc<Shared>,
    mut reader: ws::Reader<tokio::io::BufReader<tokio::net::tcp::OwnedReadHalf>>,
) {
    while let Ok(Some(message)) = reader.message().await {
        receive(&shared, &message);
    }
    close(&shared);
}

fn receive(shared: &Shared, message: &[u8]) {
    match serde_json::from_slice::<Incoming>(message) {
        Ok(incoming) => dispatch(shared, incoming),
        Err(error) => eprintln!("DevTools message not understood: {error}"),
    }
}

fn close(shared: &Shared) {
    shared
        .events
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take();
    shared.watchers().clear();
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
        let event = Event {
            session: incoming.session,
            method,
            params: incoming.params,
        };
        shared.watchers().retain(|watcher| {
            let wants = event.session.as_deref() == Some(watcher.session.as_str())
                && watcher.methods.contains(&event.method.as_str());
            if wants {
                watcher.sender.send(event.clone()).is_ok()
            } else {
                !watcher.sender.is_closed()
            }
        });
        if event.method.starts_with(WATCHED_ONLY) {
            return;
        }
        let events = shared.events.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(events) = &*events {
            let _ = events.send(event);
        }
    }
}

fn closed() -> DisplayError {
    DisplayError::Failed("the browser closed its DevTools connection".to_owned())
}

#[cfg(test)]
mod tests {
    use std::io::Read;

    use super::*;

    fn read_message(from: &mut std::io::PipeReader) -> Value {
        let mut message = Vec::new();
        let mut byte = [0u8; 1];
        loop {
            from.read_exact(&mut byte).unwrap();
            if byte[0] == DELIMITER {
                return serde_json::from_slice(&message).unwrap();
            }
            message.push(byte[0]);
        }
    }

    #[tokio::test]
    async fn methods_pages_can_detect_are_never_written() {
        let (mut chrome_reads, to_chrome) = std::io::pipe().unwrap();
        let (from_chrome, mut chrome_writes) = std::io::pipe().unwrap();
        let cdp = Cdp::start(to_chrome, from_chrome).unwrap();
        let chrome = tokio::task::spawn_blocking(move || {
            let mut received = Vec::new();
            loop {
                let message = read_message(&mut chrome_reads);
                let reply = format!("{{\"id\":{},\"result\":{{}}}}\0", message["id"]);
                std::io::Write::write_all(&mut chrome_writes, reply.as_bytes()).unwrap();
                received.push(message["method"].as_str().unwrap().to_owned());
                if message["method"] == "Page.enable" {
                    return received;
                }
            }
        });
        for method in REVEALING {
            let refused = cdp.call::<Value>(Some("s"), method, json!({})).await;
            assert!(
                matches!(&refused, Err(DisplayError::Failed(reason)) if reason.contains("refused")),
                "{method}: {refused:?}"
            );
        }
        assert_eq!(
            cdp.call::<Value>(Some("s"), "Page.enable", json!({}))
                .await
                .unwrap(),
            json!({})
        );
        assert_eq!(chrome.await.unwrap(), ["Page.enable"]);
    }

    #[tokio::test]
    async fn network_events_reach_their_watch_but_never_the_shared_broadcast() {
        let (_chrome_reads, to_chrome) = std::io::pipe().unwrap();
        let (from_chrome, mut chrome_writes) = std::io::pipe().unwrap();
        let cdp = Cdp::start(to_chrome, from_chrome).unwrap();
        let mut network = cdp.watch("s", &["Network.requestWillBeSent"]);
        let mut shared = cdp.events();
        tokio::task::spawn_blocking(move || {
            let mut noise = String::new();
            for index in 0..EVENT_BACKLOG * 2 {
                noise.push_str(&format!(
                    "{{\"method\":\"Network.requestWillBeSent\",\"sessionId\":\"s\",\"params\":{{\"n\":{index}}}}}\0"
                ));
            }
            noise.push_str("{\"method\":\"Target.attachedToTarget\",\"params\":{}}\0");
            std::io::Write::write_all(&mut chrome_writes, noise.as_bytes()).unwrap();
        })
        .await
        .unwrap();
        assert_eq!(
            shared.recv().await.unwrap().method,
            "Target.attachedToTarget"
        );
        assert_eq!(network.recv().await.unwrap().params, json!({ "n": 0 }));
    }

    #[tokio::test]
    async fn a_watch_gets_only_its_session_and_methods_however_many_other_events_arrive() {
        let (_chrome_reads, to_chrome) = std::io::pipe().unwrap();
        let (from_chrome, mut chrome_writes) = std::io::pipe().unwrap();
        let cdp = Cdp::start(to_chrome, from_chrome).unwrap();
        let mut lifecycle = cdp.watch("s", &["Page.frameNavigated"]);
        tokio::task::spawn_blocking(move || {
            let mut noise = String::new();
            for index in 0..2_000 {
                noise.push_str(&format!(
                    "{{\"method\":\"Page.screencastFrame\",\"sessionId\":\"s\",\"params\":{{\"n\":{index}}}}}\0"
                ));
                noise.push_str("{\"method\":\"Page.frameNavigated\",\"sessionId\":\"other\",\"params\":{}}\0");
            }
            noise.push_str("{\"method\":\"Page.frameNavigated\",\"sessionId\":\"s\",\"params\":{\"frame\":{\"id\":\"t\"}}}\0");
            std::io::Write::write_all(&mut chrome_writes, noise.as_bytes()).unwrap();
        })
        .await
        .unwrap();
        let event = lifecycle.recv().await.unwrap();
        assert_eq!(
            (event.method.as_str(), &event.params),
            ("Page.frameNavigated", &json!({ "frame": { "id": "t" } }))
        );
        assert!(lifecycle.try_recv().is_err());
    }
}
