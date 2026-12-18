#![allow(dead_code)]

use std::collections::{HashMap, VecDeque};
use std::net::{Ipv4Addr, SocketAddr};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use mango_bots::{BotsService, Host, NewWorker, PeerSender};
use mango_client::Client;
use mango_daemon::{DaemonConfig, Services, serve_until};
use mango_protocol::bots::{
    Action, Avatar, BotEvent, BotId, BotSpec, Bots, BotsRequest, BotsResponse, BrowserStep,
    Computer, FlowCommand, ImageFormat, Outcome, PageRequest, PeerBot,
};
use mango_protocol::session::{OwnedSession, SessionId, SessionInfo};
use mango_transport::{
    HostCredentialPaths, IdentityError, IdentitySource, LocalNode, PeerNode, UserId,
};
use serde_json::Value;
use tokio::sync::oneshot;

pub const OWNER: UserId = UserId(4242);
pub const NOT_READY: &str = "the agent is not reading its input; nothing was typed";

#[derive(Clone)]
pub struct LoopbackIdentity;

impl IdentitySource for LoopbackIdentity {
    async fn local(&self) -> Result<LocalNode, IdentityError> {
        Ok(LocalNode {
            user: OWNER,
            ipv4: Ipv4Addr::LOCALHOST,
        })
    }

    async fn whois(&self, _peer: SocketAddr) -> Result<Option<UserId>, IdentityError> {
        Ok(Some(OWNER))
    }

    async fn peers(&self) -> Result<Vec<PeerNode>, IdentityError> {
        Ok(Vec::new())
    }
}

#[derive(Clone)]
pub struct QuicPeer {
    pub place: String,
    pub address: SocketAddr,
    pub credential: HostCredentialPaths,
}

#[derive(Default)]
struct Terminals {
    next: u64,
    sessions: Vec<OwnedSession>,
    created: Vec<(BotId, NewWorker)>,
    pasted: Vec<(SessionId, String)>,
    prompt_errors: VecDeque<String>,
    secrets: HashMap<String, String>,
    peers: Vec<QuicPeer>,
}

#[derive(Clone)]
pub struct FakeHost {
    place: String,
    terminals: Arc<Mutex<Terminals>>,
}

impl FakeHost {
    pub fn new(place: &str) -> Self {
        Self {
            place: place.to_owned(),
            terminals: Arc::default(),
        }
    }

    pub fn set_secret(&self, entry: &str, value: &str) {
        self.terminals
            .lock()
            .unwrap()
            .secrets
            .insert(entry.to_owned(), value.to_owned());
    }

    pub fn add_peer(&self, peer: QuicPeer) {
        self.terminals.lock().unwrap().peers.push(peer);
    }

    pub fn fail_next_prompt(&self, error: &str) {
        self.terminals
            .lock()
            .unwrap()
            .prompt_errors
            .push_back(error.to_owned());
    }

    pub fn agents_now(&self) -> Vec<OwnedSession> {
        self.terminals.lock().unwrap().sessions.clone()
    }

    pub fn created(&self) -> Vec<(BotId, NewWorker)> {
        self.terminals.lock().unwrap().created.clone()
    }

    pub fn pasted(&self) -> Vec<(SessionId, String)> {
        self.terminals.lock().unwrap().pasted.clone()
    }

    pub async fn wait_pasted(&self, count: usize) -> Vec<(SessionId, String)> {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        loop {
            let pasted = self.pasted();
            if pasted.len() >= count {
                return pasted;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "only {pasted:?} reached a terminal"
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }
}

impl Host for FakeHost {
    async fn agents(&self) -> Result<Vec<OwnedSession>, String> {
        Ok(self.terminals.lock().unwrap().sessions.clone())
    }

    async fn create_agent(&self, bot: BotId, worker: NewWorker) -> Result<SessionInfo, String> {
        let mut terminals = self.terminals.lock().unwrap();
        terminals.next += 1;
        let info = SessionInfo {
            id: SessionId(terminals.next),
            parent: None,
            name: worker.name.clone(),
            cwd: worker.cwd.clone().unwrap_or_default(),
            command: worker.command.clone(),
            status: None,
            last_activity_ms: 0,
            pid: 4000 + u32::try_from(terminals.next).unwrap(),
            program: None,
            mobile_viewing: false,
        };
        terminals.sessions.push(OwnedSession {
            info: info.clone(),
            owner_bot: Some(bot),
        });
        terminals.created.push((bot, worker));
        Ok(info)
    }

    async fn prompt(&self, agent: SessionId, text: &str) -> Result<(), String> {
        let mut terminals = self.terminals.lock().unwrap();
        if let Some(error) = terminals.prompt_errors.pop_front() {
            return Err(error);
        }
        terminals.pasted.push((agent, text.to_owned()));
        Ok(())
    }

    async fn read(&self, _agent: SessionId, _lines: u32) -> Result<String, String> {
        Ok(String::new())
    }

    async fn close_agent(&self, agent: SessionId, _tree: bool) -> Result<Vec<SessionId>, String> {
        self.terminals
            .lock()
            .unwrap()
            .sessions
            .retain(|owned| owned.info.id != agent);
        Ok(vec![agent])
    }

    async fn browse(&self, _bot: BotId, _url: &str) -> Result<(), String> {
        Ok(())
    }

    async fn browser_snapshot(&self, _bot: BotId, diff: bool) -> Result<String, String> {
        Ok(format!("page: Example | https://example.com/ diff={diff}"))
    }

    async fn browser_act(&self, _bot: BotId, steps: Vec<BrowserStep>) -> Result<String, String> {
        Ok(format!("done: {steps:?}"))
    }

    async fn browser_flow(&self, _bot: BotId, command: FlowCommand) -> Result<String, String> {
        Ok(format!("flow: {command:?}"))
    }

    async fn browser_fetch(&self, _bot: BotId, request: PageRequest) -> Result<String, String> {
        Ok(format!("fetched {} {}", request.method, request.url))
    }

    async fn capture(&self, _bot: BotId, format: ImageFormat) -> Result<Vec<u8>, String> {
        Ok(format.mime_type().as_bytes().to_vec())
    }

    async fn screenshot(&self, _bot: BotId) -> Result<Vec<u8>, String> {
        Ok(Vec::new())
    }

    async fn open_screen(&self, _bot: BotId) -> Result<Option<Vec<u8>>, String> {
        Ok(None)
    }

    async fn computer(&self, _bot: BotId, _action: Computer) -> Result<(), String> {
        Ok(())
    }

    async fn close_display(&self, _bot: BotId) {}

    async fn password(&self, entry: &str) -> Result<Option<String>, String> {
        Ok(self.terminals.lock().unwrap().secrets.get(entry).cloned())
    }

    async fn login_env(&self) -> Vec<(String, String)> {
        Vec::new()
    }

    async fn read_login_env_again(&self) -> Vec<(String, String)> {
        Vec::new()
    }

    async fn place_name(&self) -> String {
        self.place.clone()
    }

    async fn peer_bots(&self) -> Vec<PeerBot> {
        let peers = self.terminals.lock().unwrap().peers.clone();
        let mut all = Vec::new();
        for peer in peers {
            let Ok(mut client) =
                Client::connect_quic(&LoopbackIdentity, peer.address, &peer.credential).await
            else {
                continue;
            };
            if let Ok(BotsResponse::Bots(listed)) = client.request::<Bots>(BotsRequest::List).await
            {
                all.extend(listed.into_iter().map(|item| PeerBot {
                    place: peer.place.clone(),
                    bot: item.bot.id,
                    name: item.bot.spec.name,
                    provider: item.bot.spec.provider,
                    replying: item.replying,
                    local: false,
                    avatar: Some(item.bot.spec.avatar),
                }));
            }
        }
        all
    }

    async fn send_peer_bot_message(
        &self,
        place: &str,
        bot: BotId,
        from: &PeerSender,
        message: &str,
    ) -> Result<(), String> {
        let peer = self
            .terminals
            .lock()
            .unwrap()
            .peers
            .iter()
            .find(|candidate| candidate.place.eq_ignore_ascii_case(place))
            .cloned()
            .ok_or_else(|| format!("unknown peer {place}"))?;
        let mut client = Client::connect_quic(&LoopbackIdentity, peer.address, &peer.credential)
            .await
            .map_err(|error| error.to_string())?;
        match client
            .request::<Bots>(BotsRequest::ReceivePeerMessage {
                bot,
                from_place: from.place.clone(),
                from_bot: from.bot,
                from_name: from.name.clone(),
                from_avatar: from.avatar.clone(),
                message: message.to_owned(),
            })
            .await
            .map_err(|error| error.to_string())?
        {
            BotsResponse::Accepted => Ok(()),
            BotsResponse::Error(error) => Err(format!("{error:?}")),
            other => Err(format!("unexpected response {other:?}")),
        }
    }
}

pub fn bot_spec(name: &str) -> BotSpec {
    BotSpec {
        name: name.to_owned(),
        avatar: Avatar {
            shape: "circle".to_owned(),
            color: "#22c55e".to_owned(),
            eyes: None,
        },
        provider: "fake".to_owned(),
        model: None,
        effort: None,
        soul: String::new(),
        instructions: String::new(),
        workspace: None,
        extra_args: String::new(),
    }
}

pub struct Daemon {
    pub socket: PathBuf,
    pub agent: FakeAgent,
    shutdown: oneshot::Sender<()>,
    task: tokio::task::JoinHandle<()>,
}

impl Daemon {
    pub async fn start(
        socket: PathBuf,
        quic_port: Option<u16>,
        bots: BotsService<FakeHost>,
        agent: FakeAgent,
    ) -> Self {
        let services = Services::new().with(bots).unwrap();
        let (shutdown, stopped) = oneshot::channel();
        let config = DaemonConfig {
            socket: socket.clone(),
            quic_port,
        };
        let task = tokio::spawn(async move {
            serve_until(config, LoopbackIdentity, services, async {
                let _ = stopped.await;
            })
            .await
            .unwrap();
        });
        let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        while !socket.exists() {
            assert!(
                tokio::time::Instant::now() < deadline,
                "daemon socket did not appear"
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        Self {
            socket,
            agent,
            shutdown,
            task,
        }
    }

    pub async fn stop(self) {
        let _ = self.shutdown.send(());
        let _ = self.task.await;
        let _ = std::fs::remove_file(&self.socket);
    }

    pub async fn request(&self, request: BotsRequest) -> BotsResponse {
        Client::connect_unix(&self.socket)
            .await
            .unwrap()
            .request::<Bots>(request)
            .await
            .unwrap()
    }

    pub async fn create_bot(&self, name: &str) -> BotId {
        match self.request(BotsRequest::Create(bot_spec(name))).await {
            BotsResponse::Bot(bot) => bot.id,
            other => panic!("expected Bot, got {other:?}"),
        }
    }

    pub async fn act(&self, bot: BotId, action: Action) -> Outcome {
        let held = self.agent.commands().len() + 1;
        let socket = self.socket.clone();
        let turn = tokio::spawn(async move {
            let mut client = Client::connect_unix(&socket).await.unwrap();
            let (response, mut events) = client
                .request_stream::<Bots>(BotsRequest::Send {
                    bot,
                    text: "hold".to_owned(),
                    images: Vec::new(),
                    videos: Vec::new(),
                    files: Vec::new(),
                    reply_to: None,
                })
                .await
                .unwrap();
            assert_eq!(response, BotsResponse::Accepted);
            while let Some(event) = events.next().await {
                if matches!(event.unwrap(), BotEvent::Finished | BotEvent::Failed(_)) {
                    break;
                }
            }
        });
        self.agent.wait_commands(held).await;
        let key = self.agent.key(bot).await;
        let outcome = match self.request(BotsRequest::Act { key, action }).await {
            BotsResponse::Acted(outcome) => outcome,
            other => panic!("expected Acted, got {other:?}"),
        };
        self.agent.release();
        turn.await.unwrap();
        outcome
    }
}
pub struct FakeAgent {
    dir: PathBuf,
}

impl FakeAgent {
    pub fn install(dir: &Path) -> Self {
        let agent = dir.join("fake-task-acp");
        std::fs::write(
            &agent,
            FAKE_AGENT.replace("__DIR__", &dir.display().to_string()),
        )
        .unwrap();
        std::fs::set_permissions(&agent, std::fs::Permissions::from_mode(0o755)).unwrap();
        let wrapper = dir.join("fake-mango");
        std::fs::write(&wrapper, FAKE_MANGO).unwrap();
        std::fs::set_permissions(&wrapper, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(
            dir.join("providers.toml"),
            format!(
                "[[provider]]\nid = \"fake\"\nlabel = \"Fake\"\ncommand = \"{agent}\"\ntransport = \"acp\"\nrestricted = true\nenabled = true\n{flagged}",
                agent = agent.display(),
                flagged = flagged_provider(&agent)
            ),
        )
        .unwrap();
        Self {
            dir: dir.to_owned(),
        }
    }

    pub fn mango_program(&self) -> PathBuf {
        self.dir.join("fake-mango")
    }

    pub fn providers_file(&self) -> PathBuf {
        self.dir.join("providers.toml")
    }

    pub fn release(&self) {
        std::fs::write(self.dir.join("release"), "").unwrap();
    }

    pub fn hold_starts(&self) {
        std::fs::write(self.dir.join("hold-start"), "").unwrap();
    }

    pub fn release_starts(&self) {
        std::fs::remove_file(self.dir.join("hold-start")).unwrap();
    }

    pub fn release_side(&self) {
        std::fs::write(self.dir.join("side-release"), "").unwrap();
    }

    pub fn side_prompts(&self) -> Vec<Value> {
        self.logged("side.jsonl")
    }

    pub fn choices(&self) -> Vec<Value> {
        self.logged("choices.jsonl")
    }

    pub fn drop_modes(&self) {
        std::fs::write(self.dir.join("no-modes"), "").unwrap();
    }

    pub async fn wait_side(&self, count: usize) -> Vec<Value> {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        loop {
            let prompts = self.side_prompts();
            if prompts.len() >= count {
                return prompts;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "only {} side prompts reached the agent",
                prompts.len()
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    pub fn prompts(&self) -> Vec<String> {
        self.logged("prompts.jsonl")
            .into_iter()
            .map(|prompt| prompt["text"].as_str().unwrap().to_owned())
            .collect()
    }

    pub fn sessions(&self) -> Vec<Value> {
        self.logged("sessions.jsonl")
    }

    pub fn commands(&self) -> Vec<String> {
        self.logged("prompts.jsonl")
            .into_iter()
            .map(|prompt| prompt["command"].as_str().unwrap().to_owned())
            .collect()
    }

    pub async fn wait_commands(&self, count: usize) -> Vec<String> {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        loop {
            let commands = self.commands();
            if commands.len() >= count {
                return commands;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "only {commands:?} reached the agent"
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    pub async fn key(&self, bot: BotId) -> String {
        let suffix = format!("/workspace/{}", bot.0);
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        loop {
            if let Some(key) = self
                .logged("sessions.jsonl")
                .into_iter()
                .rev()
                .find(|session| {
                    session["cwd"]
                        .as_str()
                        .is_some_and(|cwd| cwd.ends_with(&suffix))
                })
                .and_then(|session| session["key"].as_str().map(str::to_owned))
            {
                return key;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "bot {} never started an agent",
                bot.0
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    fn logged(&self, name: &str) -> Vec<Value> {
        std::fs::read_to_string(self.dir.join(name))
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }
}

const FAKE_MANGO: &str =
    "#!/usr/bin/env python3\nimport os, sys\nos.setsid()\nos.execv(sys.argv[2], sys.argv[2:])\n";

fn flagged_provider(agent: &Path) -> String {
    format!(
        r#"
[[provider]]
id = "flagged"
label = "Flagged"
command = "{agent}"
transport = "acp"
restricted = false
enabled = true

[provider.env]
FAKE_MODELS = "1"

[provider.restricted_meta.agent.options]
tools = []
allowedTools = ["mcp__mango"]

[provider.extra_args_meta]
path = ["agent", "options"]
rest = "extraArgs"

[provider.extra_args_meta.flags]
settings = "settings"
model = "model"
effort = "effort"

[provider.extra_args_meta.lists]
add-dir = "additionalDirectories"
"#,
        agent = agent.display()
    )
}

const FAKE_AGENT: &str = r#"#!/usr/bin/env python3
import base64, json, os, re, sys, time

DIR = r"__DIR__"
PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAACCAIAAAAW4yFwAAAADUlEQVR4nGP4zwAC/wEIAAH/2ZC7NQAAAABJRU5ErkJggg=="
GIF = "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="

def relay(text, command):
    names = [name.strip() for name in command.split("chain: ", 1)[1].split(">") if name.strip()]
    if not names:
        return "chain done"
    found = re.search(r"- " + re.escape(names[0]) + r": (\[@.*?\]\(agent:[^)]*\))", text)
    token = found.group(1) if found else names[0]
    return token + " chain: " + ">".join(names[1:])

def log(name, value):
    with open(os.path.join(DIR, name), "a", encoding="utf-8") as fh:
        fh.write(json.dumps(value) + "\n")

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()

def update(session, body):
    send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": session, "update": body}})

def draw(session, command):
    if command == "draw":
        update(session, {"sessionUpdate": "tool_call", "toolCallId": "ig_1", "title": "Image generation", "kind": "other", "status": "in_progress", "rawInput": {"call_id": "ig_1"}})
        update(session, {"sessionUpdate": "tool_call_update", "toolCallId": "ig_1", "status": "completed", "content": [
            {"type": "content", "content": {"type": "text", "text": "Revised prompt: a red apple"}},
            {"type": "content", "content": {"type": "image", "data": PNG, "mimeType": "image/png"}},
        ]})
    if command == "draw-pair":
        for call in ("ig_a", "ig_b"):
            update(session, {"sessionUpdate": "tool_call", "toolCallId": call, "title": "Image generation", "kind": "other", "status": "in_progress", "rawInput": {"call_id": call}})
        update(session, {"sessionUpdate": "tool_call_update", "toolCallId": "ig_a", "status": "completed", "content": [
            {"type": "content", "content": {"type": "image", "data": PNG, "mimeType": "image/png"}},
            {"type": "content", "content": {"type": "image", "data": GIF, "mimeType": "image/gif"}},
        ]})
    if command == "draw-broken":
        update(session, {"sessionUpdate": "tool_call", "toolCallId": "ig_x", "title": "Image generation", "kind": "other", "status": "completed", "rawInput": {"call_id": "ig_x"}, "content": [
            {"type": "content", "content": {"type": "image", "data": "aGVsbG8gd29ybGQ=", "mimeType": "image/png"}},
        ]})
    if command in ("subagent", "subagent-lost"):
        call = {"sessionUpdate": "tool_call", "toolCallId": "sa_1", "name": "invoke_subagent", "title": "Run invoke_subagent", "kind": "other", "status": "in_progress", "rawInput": {"TypeName": "image-generator", "Prompt": "an apple"}}
        update(session, call)
        update(session, dict(call, sessionUpdate="tool_call_update", status="completed"))
        if command == "subagent":
            path = os.path.join(DIR, "apple.png")
            with open(path, "wb") as fh:
                fh.write(base64.b64decode(PNG))
            update(session, {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": f"Saved [apple](file://{path})\n"}})

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    method = msg.get("method")
    req_id = msg.get("id")
    if method == "initialize":
        send({"jsonrpc": "2.0", "id": req_id, "result": {"protocolVersion": 1, "agentCapabilities": {}}})
    elif method == "session/new":
        params = msg.get("params") or {}
        key = ""
        for server in params.get("mcpServers", []):
            for item in server.get("env", []):
                if item.get("name") == "MANGO_BOT_KEY":
                    key = item.get("value", "")
        session = f"s-{os.getpid()}"
        starting = os.path.join(DIR, "hold-start")
        deadline = time.time() + 20
        while os.path.exists(starting) and time.time() < deadline:
            time.sleep(0.02)
        log("sessions.jsonl", {"session": session, "cwd": params.get("cwd", ""), "key": key, "argv": sys.argv[1:], "meta": params.get("_meta"), "servers": len(params.get("mcpServers", [])), "pid": os.getpid()})
        result = {"sessionId": session}
        if not os.path.exists(os.path.join(DIR, "no-modes")):
            result["modes"] = {"currentModeId": "default", "availableModes": [{"id": "default", "name": "Default"}, {"id": "plan", "name": "Plan"}]}
        if os.environ.get("FAKE_MODELS"):
            result["configOptions"] = [{"id": "model", "category": "model", "type": "select", "currentValue": "m1", "options": [{"value": "m1", "name": "M1"}, {"value": "m2", "name": "M2"}]}]
        send({"jsonrpc": "2.0", "id": req_id, "result": result})
    elif method == "session/prompt":
        session = msg["params"]["sessionId"]
        text = "".join(block.get("text", "") for block in msg["params"]["prompt"])
        if "<mango-side>" in text:
            asked = text.split("<owner-message>\n", 1)[1].rsplit("\n</owner-message>", 1)[0]
            command = asked.splitlines()[0] if asked else ""
            log("side.jsonl", {"session": session, "text": text, "command": command, "pid": os.getpid()})
            if command == "side-hold":
                release = os.path.join(DIR, "side-release")
                deadline = time.time() + 20
                while not os.path.exists(release) and time.time() < deadline:
                    time.sleep(0.02)
                if os.path.exists(release):
                    os.remove(release)
            if command == "side-fail":
                send({"jsonrpc": "2.0", "id": req_id, "error": {"code": -32602, "message": "side exploded"}})
                continue
            if command == "side-tool":
                update(session, {"sessionUpdate": "tool_call", "toolCallId": "side_1", "title": "Read", "kind": "read", "status": "in_progress"})
            if command.startswith("side-answer "):
                said = "answer\n\n" + command[len("side-answer "):]
            else:
                said = "queue\n\nOn it after this: " + command
            update(session, {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": said}})
            send({"jsonrpc": "2.0", "id": req_id, "result": {"stopReason": "end_turn"}})
            continue
        lines = [item.strip() for item in text.splitlines() if item.strip()]
        command = lines[-1] if lines else ""
        word = command.rsplit(" ", 1)[-1]
        log("prompts.jsonl", {"session": session, "text": text, "command": command, "pid": os.getpid()})
        if word == "hold":
            release = os.path.join(DIR, "release")
            deadline = time.time() + 20
            while not os.path.exists(release) and time.time() < deadline:
                time.sleep(0.02)
            if os.path.exists(release):
                os.remove(release)
        if command == "chatter":
            for _ in range(12):
                time.sleep(0.1)
                update(session, {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "."}})
        if command == "silent":
            time.sleep(1.0)
        if word == "hang":
            for held in sys.stdin:
                if json.loads(held).get("method") == "session/cancel":
                    break
            send({"jsonrpc": "2.0", "id": req_id, "result": {"stopReason": "cancelled"}})
            continue
        if command == "fail":
            send({"jsonrpc": "2.0", "id": req_id, "error": {"code": -32602, "message": "task exploded"}})
            continue
        if command in ("refuse", "max-requests", "self-cancel"):
            update(session, {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "I will check that."}})
            reason = {"refuse": "refusal", "max-requests": "max_turn_requests", "self-cancel": "cancelled"}[command]
            send({"jsonrpc": "2.0", "id": req_id, "result": {"stopReason": reason}})
            continue
        draw(session, command)
        if "Worker report from" in text and "report-say: " in text:
            said = text.split("report-say: ", 1)[1].splitlines()[0]
        elif "chain: " in command:
            said = relay(text, command)
        else:
            said = command.split("say: ", 1)[1].replace("<@", "[@") if "say: " in command else f"ok: {command}"
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": session, "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": said}}}})
        send({"jsonrpc": "2.0", "id": req_id, "result": {"stopReason": "end_turn"}})
    elif method == "session/set_mode":
        log("choices.jsonl", dict(msg.get("params") or {}, pid=os.getpid()))
        send({"jsonrpc": "2.0", "id": req_id, "result": {}})
    elif req_id is not None:
        send({"jsonrpc": "2.0", "id": req_id, "result": {}})
"#;
