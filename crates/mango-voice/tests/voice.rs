use std::net::{Ipv4Addr, SocketAddr};
use std::os::unix::fs::DirBuilderExt;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use futures_util::{SinkExt, StreamExt};
use mango_client::{Client, Events};
use mango_daemon::{
    Caller, Callers, DaemonConfig, EventSink, Evidence, Service, Services, serve_until,
};
use mango_protocol::bots::{
    BotEvent, BotId, Bots, BotsRequest, BotsResponse, ChatMessage, Part, Role,
};
use mango_protocol::session::{SessionId, SessionKey};
use mango_protocol::voice::{
    CallId, GEMINI_KEY_ENTRY, MAX_AUDIO_CHUNK_BYTES, Speaker, Voice, VoiceError, VoiceEvent,
    VoiceRequest, VoiceResponse, VoiceSettings,
};
use mango_transport::{IdentityError, IdentitySource, LocalNode, UserId};
use mango_vault::{
    Entry, Password, TypingFailed, Typist, Vault, VaultRequest, VaultResponse, VaultService,
};
use mango_voice::{
    Agents, Answer, Coalescing, DEFAULT_ENDPOINT, DaemonAgents, IDLE_TIMEOUT, Line, Pauses,
    Profile, Status, VoiceConfig, VoiceService,
};
use serde_json::{Value, json};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::handshake::server::{
    Callback, ErrorResponse, Request, Response,
};
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;

const KEY: &str = "AIza-test-key-0123456789";
const BOT: BotId = BotId(7);
const WAIT: Duration = Duration::from_secs(5);
const PAUSES: Pauses = Pauses {
    settle: Duration::from_secs(30),
    fallback: Duration::from_secs(60),
};
const QUICK: Pauses = Pauses {
    settle: Duration::from_millis(20),
    fallback: Duration::from_millis(60),
};

#[derive(Clone)]
struct FakeIdentity;

impl IdentitySource for FakeIdentity {
    async fn local(&self) -> Result<LocalNode, IdentityError> {
        Ok(LocalNode {
            user: UserId(1001),
            ipv4: Ipv4Addr::LOCALHOST,
        })
    }

    async fn whois(&self, _peer: SocketAddr) -> Result<Option<UserId>, IdentityError> {
        Ok(None)
    }
}

struct OwnerCallers;

impl Callers for OwnerCallers {
    fn examine(&self, _pid: u32) -> Evidence {
        Evidence::None
    }

    fn session_with_key(&self, _key: &SessionKey) -> Option<SessionId> {
        None
    }
}

struct NoTypist;

impl Typist for NoTypist {
    async fn type_text(&self, _session: SessionId, _text: &str) -> Result<(), TypingFailed> {
        Err(TypingFailed)
    }
}

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "mango-voice-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        std::fs::DirBuilder::new()
            .mode(0o700)
            .create(&path)
            .unwrap();
        Self(path)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.0).ok();
    }
}

#[derive(Default)]
struct Calls {
    sent: Vec<String>,
    stops: usize,
    recent_limits: Vec<usize>,
    replies: Option<mpsc::Sender<String>>,
    unreachable: bool,
}

#[derive(Clone, Default)]
struct FakeAgents(Arc<Mutex<Calls>>);

impl FakeAgents {
    fn calls(&self) -> std::sync::MutexGuard<'_, Calls> {
        self.0.lock().unwrap()
    }
}

impl Agents for FakeAgents {
    fn profile(&self, bot: BotId) -> Answer<'_, Profile> {
        Box::pin(async move {
            if bot != BOT {
                return Err(format!("no agent {}", bot.0));
            }
            Ok(Profile {
                name: "Mango".to_owned(),
                soul: "Calm and precise.".to_owned(),
                recent: vec![Line {
                    from: "owner".to_owned(),
                    text: "ship the release".to_owned(),
                }],
            })
        })
    }

    fn send(&self, _bot: BotId, text: String) -> Answer<'_, ()> {
        Box::pin(async move {
            let mut calls = self.calls();
            if calls.unreachable {
                return Err("the agent's machine is offline".to_owned());
            }
            calls.sent.push(text);
            Ok(())
        })
    }

    fn status(&self, _bot: BotId) -> Answer<'_, Status> {
        Box::pin(async move {
            Ok(Status {
                replying: true,
                running_tools: vec!["Bash".to_owned()],
                latest: Some("Running the tests".to_owned()),
            })
        })
    }

    fn stop(&self, _bot: BotId) -> Answer<'_, ()> {
        Box::pin(async move {
            self.calls().stops += 1;
            Ok(())
        })
    }

    fn recent(&self, _bot: BotId, limit: usize) -> Answer<'_, Vec<Line>> {
        Box::pin(async move {
            self.calls().recent_limits.push(limit);
            Ok(vec![Line {
                from: "agent".to_owned(),
                text: "Tests are green.".to_owned(),
            }])
        })
    }

    fn replies(&self, _bot: BotId) -> Answer<'_, mpsc::Receiver<String>> {
        Box::pin(async move {
            let (sender, receiver) = mpsc::channel(4);
            self.calls().replies = Some(sender);
            Ok(receiver)
        })
    }
}

async fn serve(dir: &TempDir, services: Services) -> (PathBuf, oneshot::Sender<()>) {
    let socket = dir.0.join("mango.sock");
    let (shutdown, stopped) = oneshot::channel::<()>();
    tokio::spawn(serve_until(
        DaemonConfig {
            socket: socket.clone(),
            quic_port: None,
        },
        FakeIdentity,
        services,
        async {
            stopped.await.ok();
        },
    ));
    for _ in 0..500 {
        if socket.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    (socket, shutdown)
}

#[derive(Clone, Default)]
struct FakeBots {
    requests: Arc<Mutex<Vec<BotsRequest>>>,
    watchers: Arc<Mutex<Vec<EventSink<Bots>>>>,
}

impl Service for FakeBots {
    type Family = Bots;

    async fn handle(&self, request: BotsRequest, events: EventSink<Bots>) -> BotsResponse {
        if request == BotsRequest::Watch {
            self.watchers.lock().unwrap().push(events);
        } else {
            self.requests.lock().unwrap().push(request);
        }
        BotsResponse::Accepted
    }
}

fn chat(role: Role, text: &str) -> BotEvent {
    BotEvent::Message {
        bot: BOT,
        message: ChatMessage {
            id: 1,
            role,
            parts: vec![Part::Text(text.to_owned())],
            sent_at_ms: 0,
        },
    }
}

type Seen = Arc<Mutex<(String, Option<String>)>>;

struct Record(Seen);

impl Callback for Record {
    fn on_request(self, request: &Request, response: Response) -> Result<Response, ErrorResponse> {
        *self.0.lock().unwrap() = (
            request.uri().to_string(),
            request
                .headers()
                .get("x-goog-api-key")
                .map(|value| value.to_str().unwrap().to_owned()),
        );
        Ok(response)
    }
}

struct Upgrade {
    path: String,
    api_key: Option<String>,
    socket: WebSocketStream<TcpStream>,
}

struct Harness {
    _dir: TempDir,
    socket: PathBuf,
    state_dir: PathBuf,
    agents: FakeAgents,
    upgrades: mpsc::Receiver<Upgrade>,
    _shutdown: oneshot::Sender<()>,
}

impl Harness {
    async fn start() -> Self {
        Self::start_with(None, IDLE_TIMEOUT).await
    }

    async fn start_with(endpoint: Option<String>, idle_timeout: Duration) -> Self {
        Self::start_paused(endpoint, idle_timeout, PAUSES).await
    }

    async fn start_paused(
        endpoint: Option<String>,
        idle_timeout: Duration,
        pauses: Pauses,
    ) -> Self {
        Self::start_timed(endpoint, idle_timeout, pauses, Coalescing::default()).await
    }

    async fn start_timed(
        endpoint: Option<String>,
        idle_timeout: Duration,
        pauses: Pauses,
        coalescing: Coalescing,
    ) -> Self {
        let dir = TempDir::new();
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (upgraded, upgrades) = mpsc::channel(4);
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let seen = Arc::new(Mutex::new((String::new(), None)));
                let socket = tokio_tungstenite::accept_hdr_async(stream, Record(seen.clone()))
                    .await
                    .unwrap();
                let (path, api_key) = seen.lock().unwrap().clone();
                if upgraded
                    .send(Upgrade {
                        path,
                        api_key,
                        socket,
                    })
                    .await
                    .is_err()
                {
                    return;
                }
            }
        });
        let state_dir = dir.0.join("voice");
        let agents = FakeAgents::default();
        let (timeline, _) = mpsc::unbounded_channel();
        let services = Services::new()
            .with(VaultService::new(dir.0.join("vault"), NoTypist, timeline))
            .unwrap()
            .with(VoiceService::with_timing(
                VoiceConfig {
                    state_dir: state_dir.clone(),
                    vault_dir: dir.0.join("vault"),
                    endpoint: endpoint.unwrap_or_else(|| format!("ws://127.0.0.1:{port}/ws/live")),
                    idle_timeout,
                },
                Arc::new(agents.clone()),
                pauses,
                coalescing,
            ))
            .unwrap()
            .identify_with(OwnerCallers);
        let (socket, shutdown) = serve(&dir, services).await;
        Self {
            _dir: dir,
            socket,
            state_dir,
            agents,
            upgrades,
            _shutdown: shutdown,
        }
    }

    async fn client(&self) -> Client {
        Client::connect_unix(&self.socket).await.unwrap()
    }

    async fn ask(&self, request: VoiceRequest) -> VoiceResponse {
        self.client().await.request::<Voice>(request).await.unwrap()
    }

    async fn store_key(&self, key: &str) {
        let response = self
            .client()
            .await
            .request::<Vault>(VaultRequest::Add(Entry {
                name: GEMINI_KEY_ENTRY.to_owned(),
                user: String::new(),
                password: Password::new(key.to_owned()),
                note: String::new(),
            }))
            .await
            .unwrap();
        assert_eq!(response, VaultResponse::Stored);
    }

    async fn upgrade(&mut self) -> Upgrade {
        tokio::time::timeout(WAIT, self.upgrades.recv())
            .await
            .expect("the daemon never dialed Gemini Live")
            .unwrap()
    }
}

async fn event(events: &mut Events<'_, Voice>) -> VoiceEvent {
    tokio::time::timeout(WAIT, events.next())
        .await
        .expect("no voice event arrived")
        .unwrap()
        .unwrap()
}

async fn frame(socket: &mut WebSocketStream<TcpStream>) -> Value {
    loop {
        let message = tokio::time::timeout(WAIT, socket.next())
            .await
            .expect("no frame from the daemon")
            .unwrap()
            .unwrap();
        if let Message::Text(text) = message {
            return serde_json::from_str(&text).unwrap();
        }
    }
}

async fn reply(socket: &mut WebSocketStream<TcpStream>, value: Value) {
    socket.send(Message::text(value.to_string())).await.unwrap();
}

async fn accept_setup(harness: &mut Harness) -> (Upgrade, Value) {
    let mut upgrade = harness.upgrade().await;
    let setup = frame(&mut upgrade.socket).await;
    reply(&mut upgrade.socket, json!({"setupComplete": {}})).await;
    (upgrade, setup)
}

async fn tool_call(
    socket: &mut WebSocketStream<TcpStream>,
    id: &str,
    name: &str,
    args: Value,
) -> Value {
    reply(
        socket,
        json!({"toolCall": {"functionCalls": [{"id": id, "name": name, "args": args}]}}),
    )
    .await;
    let answer = frame(socket).await;
    let response = answer["toolResponse"]["functionResponses"][0].clone();
    assert_eq!(response["id"], id);
    assert_eq!(response["name"], name);
    response
}

fn dispatching(running: bool) -> VoiceEvent {
    VoiceEvent::Tool {
        name: "send_to_agent".to_owned(),
        running,
    }
}

fn owner(text: &str) -> VoiceEvent {
    VoiceEvent::Transcript {
        speaker: Speaker::Owner,
        text: text.to_owned(),
    }
}

fn agent(text: &str) -> VoiceEvent {
    VoiceEvent::Transcript {
        speaker: Speaker::Agent,
        text: text.to_owned(),
    }
}

async fn transcripts(
    socket: &mut WebSocketStream<TcpStream>,
    owner_text: &str,
    agent_text: &str,
    done: bool,
) {
    let mut content = json!({});
    if !owner_text.is_empty() {
        content["inputTranscription"] = json!({"text": owner_text});
    }
    if !agent_text.is_empty() {
        content["outputTranscription"] = json!({"text": agent_text});
    }
    if done {
        content["turnComplete"] = json!(true);
    }
    reply(socket, json!({"serverContent": content})).await;
}

async fn expect(events: &mut Events<'_, Voice>, expected: &[VoiceEvent]) {
    for want in expected {
        assert_eq!(&event(events).await, want);
    }
}

fn started(response: VoiceResponse) -> CallId {
    match response {
        VoiceResponse::Started(call) => call,
        other => panic!("expected a started call, got {other:?}"),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn status_reports_the_key_without_revealing_it_and_start_needs_it() {
    let harness = Harness::start().await;
    let VoiceResponse::Status(status) = harness.ask(VoiceRequest::Status).await else {
        panic!("expected a status");
    };
    assert!(!status.configured);
    assert_eq!(status.key_entry, GEMINI_KEY_ENTRY);
    assert_eq!(status.settings, VoiceSettings::default());
    assert!(status.voices.contains(&"Kore".to_owned()));
    assert_eq!(
        harness.ask(VoiceRequest::Start { bot: BOT }).await,
        VoiceResponse::Error(VoiceError::NotConfigured)
    );

    harness.store_key(KEY).await;
    let answer = harness.ask(VoiceRequest::Status).await;
    let VoiceResponse::Status(status) = &answer else {
        panic!("expected a status");
    };
    assert!(status.configured);
    assert!(!format!("{answer:?}").contains(KEY));
}

#[tokio::test(flavor = "multi_thread")]
async fn settings_persist_and_unknown_voices_are_refused() {
    let harness = Harness::start().await;
    let settings = VoiceSettings {
        voice: "Kore".to_owned(),
        model: "gemini-4-live".to_owned(),
    };
    let VoiceResponse::Status(status) = harness
        .ask(VoiceRequest::SetSettings(settings.clone()))
        .await
    else {
        panic!("expected a status");
    };
    assert_eq!(status.settings, settings);
    let stored: VoiceSettings =
        serde_json::from_slice(&std::fs::read(harness.state_dir.join("settings.json")).unwrap())
            .unwrap();
    assert_eq!(stored, settings);
    assert!(matches!(
        harness
            .ask(VoiceRequest::SetSettings(VoiceSettings {
                voice: "Nobody".to_owned(),
                model: "gemini-live-1".to_owned(),
            }))
            .await,
        VoiceResponse::Error(VoiceError::Invalid(_))
    ));
    let VoiceResponse::Status(status) = harness.ask(VoiceRequest::Status).await else {
        panic!("expected a status");
    };
    assert_eq!(status.settings, settings);
}

#[tokio::test(flavor = "multi_thread")]
async fn only_the_owner_may_use_voice_mode() {
    let service = VoiceService::new(
        VoiceConfig {
            state_dir: PathBuf::from("/nonexistent"),
            vault_dir: PathBuf::from("/nonexistent"),
            endpoint: String::new(),
            idle_timeout: IDLE_TIMEOUT,
        },
        Arc::new(FakeAgents::default()),
    );
    let start = VoiceRequest::Start { bot: BOT };
    assert_eq!(service.authorize(Caller::Owner, &start), Ok(()));
    assert!(
        service
            .authorize(Caller::Session(SessionId(2)), &start)
            .is_err()
    );
    assert!(
        service
            .authorize(Caller::Bot(BOT), &VoiceRequest::Status)
            .is_err()
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_call_streams_audio_runs_the_agent_tools_and_speaks_agent_replies() {
    let mut harness = Harness::start().await;
    harness.store_key(KEY).await;
    assert_eq!(
        harness
            .ask(VoiceRequest::Audio {
                call: CallId(99),
                pcm: vec![0; 4],
            })
            .await,
        VoiceResponse::Error(VoiceError::UnknownCall(CallId(99)))
    );
    let mut caller = harness.client().await;
    let (response, mut events) = caller
        .request_stream::<Voice>(VoiceRequest::Start { bot: BOT })
        .await
        .unwrap();
    let call = started(response);
    assert_eq!(event(&mut events).await, VoiceEvent::Connecting);

    let (mut gemini, setup) = accept_setup(&mut harness).await;
    assert_eq!(gemini.api_key.as_deref(), Some(KEY));
    assert!(!gemini.path.contains(KEY));
    assert_eq!(setup["setup"]["model"], "models/gemini-live-1");
    assert_eq!(
        setup["setup"]["generationConfig"]["speechConfig"]["voiceConfig"]["prebuiltVoiceConfig"]["voiceName"],
        "Fola"
    );
    let instruction = setup["setup"]["systemInstruction"]["parts"][0]["text"]
        .as_str()
        .unwrap();
    assert!(instruction.contains("You are Mango, a persistent agent in Mango"));
    assert!(!instruction.contains("voice of"));
    assert!(instruction.contains("owner: ship the release"));
    assert_eq!(event(&mut events).await, VoiceEvent::Live);

    let mut control = harness.client().await;
    assert_eq!(
        control
            .request::<Voice>(VoiceRequest::Audio {
                call,
                pcm: vec![1, 2, 3, 4],
            })
            .await
            .unwrap(),
        VoiceResponse::Accepted
    );
    let audio = frame(&mut gemini.socket).await;
    assert_eq!(
        audio["realtimeInput"]["audio"]["mimeType"],
        "audio/pcm;rate=16000"
    );
    assert_eq!(
        audio["realtimeInput"]["audio"]["data"],
        STANDARD.encode([1, 2, 3, 4])
    );
    assert!(matches!(
        control
            .request::<Voice>(VoiceRequest::Audio {
                call,
                pcm: vec![0; MAX_AUDIO_CHUNK_BYTES + 1],
            })
            .await
            .unwrap(),
        VoiceResponse::Error(VoiceError::Invalid(_))
    ));

    reply(
        &mut gemini.socket,
        json!({"serverContent": {
            "modelTurn": {"parts": [{"inlineData": {"mimeType": "audio/pcm;rate=24000", "data": STANDARD.encode([5, 6])}}]},
            "inputTranscription": {"text": "what is it doing"},
            "outputTranscription": {"text": "Let me check"},
            "turnComplete": true
        }}),
    )
    .await;
    assert_eq!(
        event(&mut events).await,
        VoiceEvent::Transcript {
            speaker: Speaker::Owner,
            text: "what is it doing".to_owned()
        }
    );
    assert_eq!(event(&mut events).await, VoiceEvent::Audio(vec![5, 6]));
    assert_eq!(
        event(&mut events).await,
        VoiceEvent::Transcript {
            speaker: Speaker::Agent,
            text: "Let me check".to_owned()
        }
    );
    assert_eq!(event(&mut events).await, dispatching(true));
    assert_eq!(event(&mut events).await, dispatching(false));
    assert_eq!(event(&mut events).await, VoiceEvent::TurnComplete);
    assert_eq!(harness.agents.calls().sent, ["what is it doing"]);

    let manual = tool_call(
        &mut gemini.socket,
        "c1",
        "send_to_agent",
        json!({"message": "run the tests"}),
    )
    .await;
    assert_eq!(manual["response"]["status"], "error");
    assert_eq!(manual["response"]["retryable"], false);
    assert_eq!(harness.agents.calls().sent.len(), 1);

    let status = tool_call(&mut gemini.socket, "c3", "check_agent_status", json!({})).await;
    assert_eq!(status["response"]["agent"]["replying"], true);
    assert_eq!(
        status["response"]["agent"]["running_tools"],
        json!(["Bash"])
    );
    assert!(status["response"]["agent"].get("queued").is_none());
    assert!(status.get("scheduling").is_none());

    let stopped = tool_call(&mut gemini.socket, "c4", "stop_agent", json!({})).await;
    assert_eq!(stopped["response"]["status"], "stopped");
    assert_eq!(harness.agents.calls().stops, 1);

    let recent = tool_call(
        &mut gemini.socket,
        "c5",
        "read_recent_messages",
        json!({"limit": 50}),
    )
    .await;
    assert_eq!(
        recent["response"]["messages"][0]["text"],
        "Tests are green."
    );
    let defaulted = tool_call(&mut gemini.socket, "c6", "read_recent_messages", json!({})).await;
    assert_eq!(defaulted["response"]["status"], "ok");
    assert_eq!(harness.agents.calls().recent_limits, [20, 6]);

    let unknown = tool_call(&mut gemini.socket, "c7", "delete_everything", json!({})).await;
    assert_eq!(unknown["response"]["status"], "error");

    transcripts(&mut gemini.socket, "", "", true).await;
    let replies = harness.agents.calls().replies.clone().unwrap();
    replies.send("All 12 tests pass.".to_owned()).await.unwrap();
    let update = frame(&mut gemini.socket).await;
    let text = update["clientContent"]["turns"][0]["parts"][0]["text"]
        .as_str()
        .unwrap();
    assert!(text.starts_with(
        "[Chat reply] This is the answer you just wrote in your chat:\nAll 12 tests pass."
    ));
    assert!(text.contains("in the first person"));
    assert!(!text.contains("Mango replied"));
    assert!(!text.contains("[Agent update]"));
    assert_eq!(update["clientContent"]["turnComplete"], true);

    reply(
        &mut gemini.socket,
        json!({"serverContent": {"interrupted": true}}),
    )
    .await;
    loop {
        if event(&mut events).await == VoiceEvent::Interrupted {
            break;
        }
    }

    assert_eq!(
        control
            .request::<Voice>(VoiceRequest::Hangup { call })
            .await
            .unwrap(),
        VoiceResponse::Accepted
    );
    assert_eq!(event(&mut events).await, VoiceEvent::Ended { reason: None });
    let closed = tokio::time::timeout(WAIT, gemini.socket.next())
        .await
        .unwrap();
    assert!(matches!(closed, Some(Ok(Message::Close(_))) | None));
    assert_eq!(
        control
            .request::<Voice>(VoiceRequest::Hangup { call })
            .await
            .unwrap(),
        VoiceResponse::Error(VoiceError::UnknownCall(call))
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn go_away_resumes_the_session_with_the_last_handle() {
    let mut harness = Harness::start().await;
    harness.store_key(KEY).await;
    let mut caller = harness.client().await;
    let (_, mut events) = caller
        .request_stream::<Voice>(VoiceRequest::Start { bot: BOT })
        .await
        .unwrap();
    assert_eq!(event(&mut events).await, VoiceEvent::Connecting);
    let (mut first, setup) = accept_setup(&mut harness).await;
    assert!(setup["setup"]["sessionResumption"].get("handle").is_none());
    assert_eq!(event(&mut events).await, VoiceEvent::Live);
    reply(
        &mut first.socket,
        json!({"sessionResumptionUpdate": {"newHandle": "handle-1", "resumable": true}}),
    )
    .await;
    reply(&mut first.socket, json!({"goAway": {"timeLeft": "5s"}})).await;
    assert_eq!(event(&mut events).await, VoiceEvent::Connecting);
    let (_second, setup) = accept_setup(&mut harness).await;
    assert_eq!(setup["setup"]["sessionResumption"]["handle"], "handle-1");
    assert_eq!(event(&mut events).await, VoiceEvent::Live);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refused_session_ends_with_a_reason_that_never_holds_the_key() {
    let mut harness = Harness::start().await;
    harness.store_key(KEY).await;
    let mut caller = harness.client().await;
    let (_, mut events) = caller
        .request_stream::<Voice>(VoiceRequest::Start { bot: BOT })
        .await
        .unwrap();
    assert_eq!(event(&mut events).await, VoiceEvent::Connecting);
    let mut upgrade = harness.upgrade().await;
    frame(&mut upgrade.socket).await;
    upgrade
        .socket
        .close(Some(CloseFrame {
            code: CloseCode::Policy,
            reason: format!("API key {KEY} not valid").into(),
        }))
        .await
        .unwrap();
    let VoiceEvent::Ended {
        reason: Some(reason),
    } = event(&mut events).await
    else {
        panic!("expected the call to end with a reason");
    };
    assert!(reason.contains("not valid"), "{reason}");
    assert!(reason.contains("[redacted]"), "{reason}");
    assert!(!reason.contains(KEY), "{reason}");
}

#[tokio::test(flavor = "multi_thread")]
async fn hanging_up_while_connecting_ends_the_call_without_waiting_for_setup() {
    let mut harness = Harness::start().await;
    harness.store_key(KEY).await;
    let mut caller = harness.client().await;
    let (response, mut events) = caller
        .request_stream::<Voice>(VoiceRequest::Start { bot: BOT })
        .await
        .unwrap();
    let call = started(response);
    assert_eq!(event(&mut events).await, VoiceEvent::Connecting);
    let mut upgrade = harness.upgrade().await;
    frame(&mut upgrade.socket).await;
    assert_eq!(
        harness
            .ask(VoiceRequest::Audio {
                call,
                pcm: vec![1, 2]
            })
            .await,
        VoiceResponse::Accepted
    );
    assert_eq!(
        harness.ask(VoiceRequest::Hangup { call }).await,
        VoiceResponse::Accepted
    );
    assert_eq!(event(&mut events).await, VoiceEvent::Ended { reason: None });
    loop {
        match tokio::time::timeout(WAIT, upgrade.socket.next())
            .await
            .unwrap()
        {
            Some(Ok(Message::Text(text))) => panic!("the daemon sent {text} after hanging up"),
            Some(Ok(_)) => {}
            Some(Err(_)) | None => break,
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_that_keeps_closing_right_away_gives_up() {
    let mut harness = Harness::start().await;
    harness.store_key(KEY).await;
    let mut caller = harness.client().await;
    let (_, mut events) = caller
        .request_stream::<Voice>(VoiceRequest::Start { bot: BOT })
        .await
        .unwrap();
    for _ in 0..3 {
        assert_eq!(event(&mut events).await, VoiceEvent::Connecting);
        let (mut upgrade, _) = accept_setup(&mut harness).await;
        assert_eq!(event(&mut events).await, VoiceEvent::Live);
        reply(
            &mut upgrade.socket,
            json!({"sessionResumptionUpdate": {"newHandle": "h", "resumable": true}}),
        )
        .await;
        upgrade.socket.close(None).await.unwrap();
    }
    let VoiceEvent::Ended {
        reason: Some(reason),
    } = event(&mut events).await
    else {
        panic!("expected the call to give up");
    };
    assert!(reason.contains("keeps closing"), "{reason}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_call_without_audio_from_the_device_ends_on_its_own() {
    let mut harness = Harness::start_with(None, Duration::from_millis(300)).await;
    harness.store_key(KEY).await;
    let mut caller = harness.client().await;
    let (_, mut events) = caller
        .request_stream::<Voice>(VoiceRequest::Start { bot: BOT })
        .await
        .unwrap();
    assert_eq!(event(&mut events).await, VoiceEvent::Connecting);
    let (_gemini, _) = accept_setup(&mut harness).await;
    assert_eq!(event(&mut events).await, VoiceEvent::Live);
    let VoiceEvent::Ended {
        reason: Some(reason),
    } = event(&mut events).await
    else {
        panic!("expected the idle call to end");
    };
    assert!(reason.contains("no audio"), "{reason}");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unreadable_frame_is_skipped_and_the_call_goes_on() {
    let mut harness = Harness::start().await;
    harness.store_key(KEY).await;
    let mut caller = harness.client().await;
    let (_, mut events) = caller
        .request_stream::<Voice>(VoiceRequest::Start { bot: BOT })
        .await
        .unwrap();
    assert_eq!(event(&mut events).await, VoiceEvent::Connecting);
    let (mut gemini, _) = accept_setup(&mut harness).await;
    assert_eq!(event(&mut events).await, VoiceEvent::Live);
    gemini.socket.send(Message::text("not json")).await.unwrap();
    reply(
        &mut gemini.socket,
        json!({"serverContent": {"interrupted": true}}),
    )
    .await;
    assert_eq!(event(&mut events).await, VoiceEvent::Interrupted);
}

#[tokio::test(flavor = "multi_thread")]
async fn starting_a_call_for_an_unknown_agent_fails_before_dialing() {
    let harness = Harness::start().await;
    harness.store_key(KEY).await;
    assert!(matches!(
        harness.ask(VoiceRequest::Start { bot: BotId(404) }).await,
        VoiceResponse::Error(VoiceError::Agent(_))
    ));
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "talks to the real Gemini Live API; needs GEMINI_API_KEY"]
async fn live_gemini_accepts_the_setup_and_speaks_an_agent_update() {
    let key = std::env::var("GEMINI_API_KEY").expect("set GEMINI_API_KEY");
    let harness = Harness::start_with(Some(DEFAULT_ENDPOINT.to_owned()), IDLE_TIMEOUT).await;
    harness.store_key(&key).await;
    for model in ["gemini-live-1", "gemini-4-live"] {
        harness
            .ask(VoiceRequest::SetSettings(VoiceSettings {
                voice: "Kore".to_owned(),
                model: model.to_owned(),
            }))
            .await;
        let mut caller = harness.client().await;
        let (response, mut events) = caller
            .request_stream::<Voice>(VoiceRequest::Start { bot: BOT })
            .await
            .unwrap();
        let call = started(response);
        let mut seen = Vec::new();
        let mut live = false;
        let mut audio = 0usize;
        let mut spoken = String::new();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(40);
        while let Ok(Some(next)) = tokio::time::timeout_at(deadline, events.next()).await {
            let next = next.unwrap();
            match &next {
                VoiceEvent::Live => {
                    live = true;
                    let replies = harness.agents.calls().replies.clone().unwrap();
                    replies
                        .send("All 12 tests pass on the release branch.".to_owned())
                        .await
                        .unwrap();
                }
                VoiceEvent::Audio(pcm) => audio += pcm.len(),
                VoiceEvent::Transcript {
                    speaker: Speaker::Agent,
                    text,
                } => spoken.push_str(text),
                VoiceEvent::TurnComplete if audio > 0 => break,
                VoiceEvent::Ended { reason } => panic!("{model}: the call ended: {reason:?}"),
                _ => {}
            }
            if !matches!(next, VoiceEvent::Audio(_)) {
                seen.push(next);
            }
        }
        assert!(live, "{model}: {seen:?}");
        assert!(
            audio > 24_000,
            "{model}: only {audio} audio bytes, {seen:?}"
        );
        eprintln!("{model}: {audio} bytes of 24 kHz audio, said {spoken:?}");
        harness.ask(VoiceRequest::Hangup { call }).await;
    }
}

async fn open_call<'a>(
    harness: &mut Harness,
    caller: &'a mut Client,
) -> (CallId, Events<'a, Voice>, Upgrade) {
    harness.store_key(KEY).await;
    let (response, mut events) = caller
        .request_stream::<Voice>(VoiceRequest::Start { bot: BOT })
        .await
        .unwrap();
    assert_eq!(event(&mut events).await, VoiceEvent::Connecting);
    let (gemini, setup) = accept_setup(harness).await;
    assert!(
        !setup["setup"]["tools"][0]["functionDeclarations"]
            .to_string()
            .contains("send_to_agent")
    );
    assert_eq!(event(&mut events).await, VoiceEvent::Live);
    (started(response), events, gemini)
}

fn stop_tool(running: bool) -> VoiceEvent {
    VoiceEvent::Tool {
        name: "stop_agent".to_owned(),
        running,
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_finished_utterance_reaches_the_agent_once_as_one_request() {
    let mut harness = Harness::start().await;
    let mut caller = harness.client().await;
    let (_, mut events, mut gemini) = open_call(&mut harness, &mut caller).await;
    let socket = &mut gemini.socket;

    transcripts(socket, "run the", "", false).await;
    reply(
        socket,
        json!({"serverContent": {"modelTurn": {"parts": [{"inlineData": {"mimeType": "audio/pcm;rate=24000", "data": STANDARD.encode([1, 2])}}]}}}),
    )
    .await;
    transcripts(socket, " tests", "", true).await;
    expect(
        &mut events,
        &[
            owner("run the"),
            VoiceEvent::Audio(vec![1, 2]),
            owner(" tests"),
            dispatching(true),
            dispatching(false),
            VoiceEvent::TurnComplete,
        ],
    )
    .await;

    transcripts(socket, "   ", "Hm?", true).await;
    expect(
        &mut events,
        &[owner("   "), agent("Hm?"), VoiceEvent::TurnComplete],
    )
    .await;
    transcripts(socket, "", "Anything else?", true).await;
    expect(
        &mut events,
        &[agent("Anything else?"), VoiceEvent::TurnComplete],
    )
    .await;
    assert_eq!(harness.agents.calls().sent, ["run the tests"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn speech_over_the_model_waits_for_the_answer_to_it() {
    let mut harness = Harness::start().await;
    let mut caller = harness.client().await;
    let (_, mut events, mut gemini) = open_call(&mut harness, &mut caller).await;
    let socket = &mut gemini.socket;

    transcripts(socket, "", "Here is a long", false).await;
    transcripts(socket, "wait, also", " answer", true).await;
    expect(
        &mut events,
        &[
            agent("Here is a long"),
            owner("wait, also"),
            agent(" answer"),
            VoiceEvent::TurnComplete,
        ],
    )
    .await;
    assert!(harness.agents.calls().sent.is_empty());
    reply(socket, json!({"serverContent": {"interrupted": true}})).await;
    transcripts(socket, " the logs", "", false).await;
    transcripts(socket, "", "Sure", true).await;
    expect(
        &mut events,
        &[
            VoiceEvent::Interrupted,
            owner(" the logs"),
            agent("Sure"),
            dispatching(true),
            dispatching(false),
            VoiceEvent::TurnComplete,
        ],
    )
    .await;
    assert_eq!(harness.agents.calls().sent, ["wait, also the logs"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_spoken_stop_stops_the_agent_and_is_never_sent_as_a_request() {
    let mut harness = Harness::start().await;
    let mut caller = harness.client().await;
    let (_, mut events, mut gemini) = open_call(&mut harness, &mut caller).await;
    let socket = &mut gemini.socket;

    transcripts(socket, "stop", "", false).await;
    let stopped = tool_call(socket, "s1", "stop_agent", json!({})).await;
    assert_eq!(stopped["response"]["status"], "stopped");
    transcripts(socket, " that", "Stopped.", true).await;
    expect(
        &mut events,
        &[
            owner("stop"),
            stop_tool(true),
            stop_tool(false),
            owner(" that"),
            agent("Stopped."),
            VoiceEvent::TurnComplete,
        ],
    )
    .await;
    assert!(harness.agents.calls().sent.is_empty());
    assert_eq!(harness.agents.calls().stops, 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn stopping_right_after_a_request_stops_the_agent_without_asking_for_a_queue() {
    let mut harness = Harness::start_paused(None, IDLE_TIMEOUT, QUICK).await;
    let mut caller = harness.client().await;
    let (_, mut events, mut gemini) = open_call(&mut harness, &mut caller).await;
    let socket = &mut gemini.socket;

    transcripts(socket, "cancel it", "Okay, stopping", false).await;
    expect(
        &mut events,
        &[
            owner("cancel it"),
            agent("Okay, stopping"),
            dispatching(true),
            dispatching(false),
        ],
    )
    .await;
    let stopped = tool_call(socket, "s1", "stop_agent", json!({})).await;
    assert_eq!(stopped["response"]["status"], "stopped");
    assert_eq!(harness.agents.calls().sent, ["cancel it"]);
    assert_eq!(harness.agents.calls().stops, 1);
}

const FAST: Coalescing = Coalescing {
    window: Duration::from_millis(40),
    max_wait: Duration::from_secs(30),
};

async fn start_gated(pauses: Pauses, coalescing: Coalescing) -> Harness {
    Harness::start_timed(None, IDLE_TIMEOUT, pauses, coalescing).await
}

async fn silent(socket: &mut WebSocketStream<TcpStream>) {
    assert!(
        tokio::time::timeout(Duration::from_millis(150), socket.next())
            .await
            .is_err(),
        "a frame arrived while updates had to wait"
    );
}

fn update_text(update: &Value) -> &str {
    update["clientContent"]["turns"][0]["parts"][0]["text"]
        .as_str()
        .unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn the_agent_bridge_steers_requests_and_forwards_only_the_agents_own_replies() {
    let dir = TempDir::new();
    let bots = FakeBots::default();
    let services = Services::new()
        .with(bots.clone())
        .unwrap()
        .identify_with(OwnerCallers);
    let (socket, _shutdown) = serve(&dir, services).await;
    let agents = DaemonAgents::new(socket);

    let mut replies = agents.replies(BOT).await.unwrap();
    agents.send(BOT, "run the tests".to_owned()).await.unwrap();
    assert_eq!(
        *bots.requests.lock().unwrap(),
        [BotsRequest::Steer {
            bot: BOT,
            text: "run the tests".to_owned(),
            images: Vec::new(),
            videos: Vec::new(),
            files: Vec::new(),
            reply_to: None,
        }]
    );

    let watcher = bots.watchers.lock().unwrap()[0].clone();
    for event in [
        chat(Role::SideReply, "side answer"),
        chat(Role::User, "owner words"),
        chat(Role::Bot, "real answer"),
    ] {
        watcher.send(event).await.unwrap();
    }
    assert_eq!(
        tokio::time::timeout(WAIT, replies.recv()).await.unwrap(),
        Some("real answer".to_owned())
    );
    assert!(replies.try_recv().is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_burst_of_replies_becomes_one_update_that_keeps_every_reply() {
    let mut harness = start_gated(
        PAUSES,
        Coalescing {
            window: Duration::from_millis(200),
            max_wait: Duration::from_secs(30),
        },
    )
    .await;
    let mut caller = harness.client().await;
    let (_, _events, mut gemini) = open_call(&mut harness, &mut caller).await;
    let socket = &mut gemini.socket;

    let replies = harness.agents.calls().replies.clone().unwrap();
    for text in ["build is green", "docs are deployed", "release is tagged"] {
        replies.send(text.to_owned()).await.unwrap();
    }
    let update = frame(socket).await;
    let text = update_text(&update);
    assert!(text.starts_with("[Chat reply] These are the 3 answers you just wrote in your chat, oldest first:\n1. build is green\n2. docs are deployed\n3. release is tagged\n"));
    assert_eq!(update["clientContent"]["turnComplete"], true);
    silent(socket).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_reply_waits_for_the_model_to_finish_its_turn() {
    let mut harness = start_gated(PAUSES, FAST).await;
    let mut caller = harness.client().await;
    let (_, mut events, mut gemini) = open_call(&mut harness, &mut caller).await;
    let socket = &mut gemini.socket;
    let replies = harness.agents.calls().replies.clone().unwrap();

    transcripts(socket, "", "Here is a long", false).await;
    expect(&mut events, &[agent("Here is a long")]).await;
    replies.send("first answer".to_owned()).await.unwrap();
    silent(socket).await;
    transcripts(socket, "", " answer", true).await;
    let update = frame(socket).await;
    assert!(update_text(&update).contains("first answer"));
    expect(&mut events, &[agent(" answer"), VoiceEvent::TurnComplete]).await;

    replies.send("second answer".to_owned()).await.unwrap();
    silent(socket).await;
    transcripts(socket, "", "Saying the first", true).await;
    assert!(update_text(&frame(socket).await).contains("second answer"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_reply_waits_for_the_owner_after_an_interruption_and_for_their_request_to_be_sent() {
    let mut harness = start_gated(PAUSES, FAST).await;
    let mut caller = harness.client().await;
    let (_, mut events, mut gemini) = open_call(&mut harness, &mut caller).await;
    let socket = &mut gemini.socket;
    let replies = harness.agents.calls().replies.clone().unwrap();

    transcripts(socket, "", "Here is a long", false).await;
    expect(&mut events, &[agent("Here is a long")]).await;
    replies.send("older answer".to_owned()).await.unwrap();
    reply(socket, json!({"serverContent": {"interrupted": true}})).await;
    expect(&mut events, &[VoiceEvent::Interrupted]).await;
    silent(socket).await;
    transcripts(socket, "hold on", "", false).await;
    transcripts(socket, "", "", true).await;
    expect(&mut events, &[owner("hold on"), VoiceEvent::TurnComplete]).await;
    silent(socket).await;
    assert!(harness.agents.calls().sent.is_empty());
    transcripts(socket, "", "Sure", false).await;
    transcripts(socket, "", "", true).await;
    let update = frame(socket).await;
    assert_eq!(harness.agents.calls().sent, ["hold on"]);
    assert!(update_text(&update).contains("older answer"));
    expect(
        &mut events,
        &[
            agent("Sure"),
            dispatching(true),
            dispatching(false),
            VoiceEvent::TurnComplete,
        ],
    )
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_reply_waits_for_the_owner_request_to_reach_the_agent() {
    let mut harness = start_gated(PAUSES, FAST).await;
    let mut caller = harness.client().await;
    let (_, mut events, mut gemini) = open_call(&mut harness, &mut caller).await;
    let socket = &mut gemini.socket;
    let replies = harness.agents.calls().replies.clone().unwrap();

    transcripts(socket, "check the logs", "", false).await;
    expect(&mut events, &[owner("check the logs")]).await;
    replies.send("older answer".to_owned()).await.unwrap();
    silent(socket).await;
    assert!(harness.agents.calls().sent.is_empty());

    transcripts(socket, "", "", true).await;
    let update = frame(socket).await;
    assert_eq!(harness.agents.calls().sent, ["check the logs"]);
    assert!(update_text(&update).contains("older answer"));
    expect(
        &mut events,
        &[
            dispatching(true),
            dispatching(false),
            VoiceEvent::TurnComplete,
        ],
    )
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_reply_is_never_held_past_the_max_wait() {
    let mut harness = start_gated(
        PAUSES,
        Coalescing {
            window: Duration::from_millis(20),
            max_wait: Duration::from_millis(250),
        },
    )
    .await;
    let mut caller = harness.client().await;
    let (_, mut events, mut gemini) = open_call(&mut harness, &mut caller).await;
    let socket = &mut gemini.socket;
    let replies = harness.agents.calls().replies.clone().unwrap();

    transcripts(socket, "", "A turn that never ends", false).await;
    expect(&mut events, &[agent("A turn that never ends")]).await;
    replies.send("late answer".to_owned()).await.unwrap();
    silent(socket).await;
    assert!(update_text(&frame(socket).await).contains("late answer"));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_settle_and_the_fallback_send_without_waiting_for_the_turn_to_end() {
    let mut harness = Harness::start_paused(None, IDLE_TIMEOUT, QUICK).await;
    let mut caller = harness.client().await;
    let (_, mut events, mut gemini) = open_call(&mut harness, &mut caller).await;
    let socket = &mut gemini.socket;

    transcripts(socket, "check the build", "Checking", false).await;
    expect(
        &mut events,
        &[
            owner("check the build"),
            agent("Checking"),
            dispatching(true),
            dispatching(false),
        ],
    )
    .await;
    transcripts(socket, "", "", true).await;
    expect(&mut events, &[VoiceEvent::TurnComplete]).await;

    transcripts(socket, "and the docs", "", false).await;
    expect(
        &mut events,
        &[owner("and the docs"), dispatching(true), dispatching(false)],
    )
    .await;
    assert_eq!(
        harness.agents.calls().sent,
        ["check the build", "and the docs"]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unreachable_agent_is_reported_out_loud_and_the_call_goes_on() {
    let mut harness = Harness::start().await;
    let mut caller = harness.client().await;
    let (_, mut events, mut gemini) = open_call(&mut harness, &mut caller).await;
    let socket = &mut gemini.socket;

    harness.agents.calls().unreachable = true;
    transcripts(socket, "deploy it", "On it.", true).await;
    expect(
        &mut events,
        &[owner("deploy it"), agent("On it."), dispatching(true)],
    )
    .await;
    let note = frame(socket).await;
    let text = note["clientContent"]["turns"][0]["parts"][0]["text"]
        .as_str()
        .unwrap();
    assert!(text.starts_with("[Delivery failed] The owner's last request did not reach your chat"));
    assert!(text.contains("offline"));
    assert!(!text.contains("Mango"));
    expect(&mut events, &[dispatching(false), VoiceEvent::TurnComplete]).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn hanging_up_sends_an_utterance_the_model_was_already_answering() {
    let mut harness = Harness::start().await;
    let mut caller = harness.client().await;
    let (call, mut events, mut gemini) = open_call(&mut harness, &mut caller).await;

    transcripts(&mut gemini.socket, "one last thing", "Sure", false).await;
    expect(&mut events, &[owner("one last thing"), agent("Sure")]).await;
    let mut control = harness.client().await;
    assert_eq!(
        control
            .request::<Voice>(VoiceRequest::Hangup { call })
            .await
            .unwrap(),
        VoiceResponse::Accepted
    );
    loop {
        if event(&mut events).await == (VoiceEvent::Ended { reason: None }) {
            break;
        }
    }
    assert_eq!(harness.agents.calls().sent, ["one last thing"]);
}
