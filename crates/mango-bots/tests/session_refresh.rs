use std::fs::DirBuilder;
use std::net::{Ipv4Addr, SocketAddr};
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::time::Duration;

use mango_bots::{
    BotsConfig, BotsService, DEFAULT_COMPACT_AFTER, DEFAULT_COMPACT_MIN_MESSAGES,
    DEFAULT_MAX_WORKERS, Host, NewWorker, RefreshPolicy,
};
use mango_client::Client;
use mango_daemon::{DaemonConfig, Services, serve_until};
use mango_protocol::bots::{
    Avatar, BotEvent, BotId, BotSpec, Bots, BotsRequest, BotsResponse, Computer,
};
use mango_protocol::session::{OwnedSession, SessionId, SessionInfo};
use mango_transport::{IdentityError, IdentitySource, LocalNode, PeerNode, UserId};
use serde_json::{Value, json};
use tokio::sync::oneshot;

const OWNER: UserId = UserId(5300);
const WORKER: &str = "pr-worker-ci";

#[derive(Clone)]
struct LocalIdentity;

impl IdentitySource for LocalIdentity {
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
struct TestHost {
    closed: Arc<AtomicUsize>,
}

impl Host for TestHost {
    async fn agents(&self) -> Result<Vec<OwnedSession>, String> {
        Ok(vec![OwnedSession {
            info: SessionInfo {
                id: SessionId(41),
                parent: None,
                name: WORKER.to_owned(),
                cwd: "/work".to_owned(),
                command: vec!["claude".to_owned()],
                status: None,
                last_activity_ms: 0,
                pid: 1,
                program: Some("claude".to_owned()),
                mobile_viewing: false,
            },
            owner_bot: Some(BotId(1)),
        }])
    }

    async fn create_agent(&self, _bot: BotId, _worker: NewWorker) -> Result<SessionInfo, String> {
        Err("not implemented".to_owned())
    }

    async fn prompt(&self, _agent: SessionId, _text: &str) -> Result<(), String> {
        Ok(())
    }

    async fn read(&self, _agent: SessionId, _lines: u32) -> Result<String, String> {
        Ok(String::new())
    }

    async fn browse(&self, _bot: BotId, _url: &str) -> Result<(), String> {
        Ok(())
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

    async fn password(&self, _entry: &str) -> Result<Option<String>, String> {
        Ok(None)
    }

    async fn login_env(&self) -> Vec<(String, String)> {
        vec![("PATH".to_owned(), std::env::var("PATH").unwrap_or_default())]
    }

    async fn read_login_env_again(&self) -> Vec<(String, String)> {
        self.login_env().await
    }

    async fn close_agent(&self, _id: SessionId, _force: bool) -> Result<Vec<SessionId>, String> {
        self.closed.fetch_add(1, Ordering::Relaxed);
        Ok(Vec::new())
    }
}

struct TestNode {
    dir: PathBuf,
    socket: PathBuf,
    closed: Arc<AtomicUsize>,
    shutdown: Option<oneshot::Sender<()>>,
    task: Option<tokio::task::JoinHandle<()>>,
}

impl TestNode {
    async fn start(label: &str, compaction: bool, refresh: RefreshPolicy) -> Self {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "mango-bots-refresh-{label}-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&dir)
            .unwrap();
        let agent = dir.join("fake-refresh-acp");
        std::fs::write(
            &agent,
            FAKE_AGENT.replace("__DIR__", &dir.display().to_string()),
        )
        .unwrap();
        std::fs::set_permissions(&agent, std::fs::Permissions::from_mode(0o755)).unwrap();
        let providers_file = dir.join("providers.toml");
        std::fs::write(
            &providers_file,
            format!(
                "[[provider]]\nid = \"fake\"\nlabel = \"Fake\"\ncommand = \"{}\"\ntransport = \"acp\"\nrestricted = true\nenabled = true\ncompaction = {compaction}\n",
                agent.display()
            ),
        )
        .unwrap();
        let wrapper = dir.join("fake-mango");
        std::fs::write(
            &wrapper,
            "#!/usr/bin/env python3\nimport os, sys\nos.setsid()\nos.execv(sys.argv[2], sys.argv[2:])\n",
        )
        .unwrap();
        std::fs::set_permissions(&wrapper, std::fs::Permissions::from_mode(0o755)).unwrap();
        let socket = dir.join("mango.sock");
        let closed = Arc::new(AtomicUsize::new(0));
        let bots = BotsService::open(
            BotsConfig {
                state_dir: dir.join("bots"),
                providers_file,
                mango_program: wrapper,
                daemon_socket: socket.clone(),
                composio_base_url: None,
                mcp_home: None,
                task_poll_interval: Some(Duration::from_secs(3600)),
                compact_after: DEFAULT_COMPACT_AFTER,
                compact_min_messages: DEFAULT_COMPACT_MIN_MESSAGES,
                max_workers: DEFAULT_MAX_WORKERS,
                refresh,
            },
            TestHost {
                closed: closed.clone(),
            },
        )
        .unwrap();
        let services = Services::new().with(bots).unwrap();
        let (tx, rx) = oneshot::channel();
        let config = DaemonConfig {
            socket: socket.clone(),
            quic_port: None,
        };
        let task = tokio::spawn(async move {
            let _ = serve_until(config, LocalIdentity, services, async {
                let _ = rx.await;
            })
            .await;
        });
        for _ in 0..300 {
            if socket.exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(socket.exists(), "daemon socket did not appear");
        Self {
            dir,
            socket,
            closed,
            shutdown: Some(tx),
            task: Some(task),
        }
    }

    async fn client(&self) -> Client {
        Client::connect_unix(&self.socket).await.unwrap()
    }

    async fn create_bot(&self) -> BotId {
        let BotsResponse::Bot(bot) = self
            .client()
            .await
            .request::<Bots>(BotsRequest::Create(BotSpec {
                name: "Keeper".to_owned(),
                avatar: Avatar {
                    shape: "circle".to_owned(),
                    color: "#22c55e".to_owned(),
                },
                provider: "fake".to_owned(),
                model: None,
                effort: None,
                soul: String::new(),
                instructions: String::new(),
                turn_reminder: String::new(),
                calls_enabled: false,
                call_rules: String::new(),
                voice_id: None,
                call_cooldown_secs: Some(300),
                workspace: None,
                answer_prompts: Vec::new(),
                trust_worker_dirs: false,
            }))
            .await
            .unwrap()
        else {
            panic!("expected Bot response");
        };
        assert_eq!(bot.id, BotId(1));
        bot.id
    }

    async fn turn(&self, bot: BotId, text: &str) -> Vec<BotEvent> {
        turn_at(&self.socket, bot, text).await
    }

    async fn turn_with(&self, bot: BotId, mode: &str, text: &str) -> Vec<BotEvent> {
        std::fs::write(self.dir.join("mode"), mode).unwrap();
        self.turn(bot, text).await
    }

    async fn refresh(&self, bot: BotId) -> BotsResponse {
        self.client()
            .await
            .request::<Bots>(BotsRequest::Refresh(bot))
            .await
            .unwrap()
    }

    async fn is_replying(&self, bot: BotId) -> bool {
        let BotsResponse::Bots(listed) = self
            .client()
            .await
            .request::<Bots>(BotsRequest::List)
            .await
            .unwrap()
        else {
            panic!("expected Bots response");
        };
        listed
            .into_iter()
            .find(|item| item.bot.id == bot)
            .expect("bot listed")
            .replying
    }

    fn logged(&self, name: &str) -> Vec<Value> {
        std::fs::read_to_string(self.dir.join(name))
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    fn sessions(&self) -> usize {
        self.logged("sessions.jsonl").len()
    }

    fn first_prompt(&self, session: usize) -> String {
        let id = self.logged("sessions.jsonl")[session].clone();
        self.logged("prompts.jsonl")
            .into_iter()
            .find(|prompt| prompt["session"] == id)
            .map(|prompt| prompt["text"].as_str().unwrap().to_owned())
            .unwrap()
    }

    async fn stop(mut self) {
        if let Some(tx) = self.shutdown.take() {
            let _ = tx.send(());
        }
        if let Some(task) = self.task.take() {
            let _ = task.await;
        }
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

async fn turn_at(socket: &Path, bot: BotId, text: &str) -> Vec<BotEvent> {
    let mut client = Client::connect_unix(socket).await.unwrap();
    let (response, mut stream) = client
        .request_stream::<Bots>(BotsRequest::Send {
            bot,
            text: text.to_owned(),
            images: Vec::new(),
        })
        .await
        .unwrap();
    assert!(matches!(response, BotsResponse::Accepted));
    let mut events = Vec::new();
    while let Some(event) = stream.next().await {
        let event = event.unwrap();
        let done = matches!(event, BotEvent::Finished | BotEvent::Failed(_));
        events.push(event);
        if done {
            break;
        }
    }
    assert_eq!(events.last(), Some(&BotEvent::Finished), "{events:?}");
    events
}

fn said(events: &[BotEvent]) -> String {
    events
        .iter()
        .filter_map(|event| match event {
            BotEvent::Text(chunk) => Some(chunk.as_str()),
            _ => None,
        })
        .collect()
}

const OFF: RefreshPolicy = RefreshPolicy {
    after_turns: 0,
    after: Duration::ZERO,
};

#[tokio::test]
async fn only_a_completed_compaction_starts_a_fresh_session() {
    let node = TestNode::start(
        "compaction",
        true,
        RefreshPolicy {
            after_turns: 2,
            ..OFF
        },
    )
    .await;
    let bot = node.create_bot().await;
    node.turn(bot, "one").await;
    node.turn_with(bot, "compact-cancelled", "two").await;
    node.turn_with(bot, "compact-failed", "three").await;
    node.turn(bot, "four").await;
    assert_eq!(node.sessions(), 1);

    node.turn_with(bot, "compact-completed", "five").await;
    assert_eq!(node.sessions(), 1);
    node.turn(bot, "six").await;
    assert_eq!(node.sessions(), 2);
    let fresh = node.first_prompt(1);
    assert!(fresh.contains("bot id: 1"), "{fresh}");
    assert!(fresh.contains("five") && fresh.contains("six"), "{fresh}");
    assert_eq!(
        node.logged("init.jsonl")[0]["clientCapabilities"]["session"]["compaction"],
        json!({})
    );
    assert_eq!(node.closed.load(Ordering::Relaxed), 0);
    node.stop().await;
}

#[tokio::test]
async fn providers_without_a_compaction_hook_refresh_after_the_turn_limit() {
    let node = TestNode::start(
        "turns",
        false,
        RefreshPolicy {
            after_turns: 2,
            ..OFF
        },
    )
    .await;
    let bot = node.create_bot().await;
    let mut seen = Vec::new();
    for turn in 1..=5 {
        node.turn(bot, &format!("turn {turn}")).await;
        seen.push(node.sessions());
    }
    assert_eq!(seen, [1, 1, 2, 2, 3]);
    node.stop().await;
}

#[tokio::test]
async fn the_time_limit_refreshes_after_the_turn_that_crosses_it() {
    let node = TestNode::start(
        "time",
        true,
        RefreshPolicy {
            after: Duration::from_millis(600),
            ..OFF
        },
    )
    .await;
    let bot = node.create_bot().await;
    node.turn(bot, "one").await;
    node.turn(bot, "two").await;
    assert_eq!(node.sessions(), 1);
    tokio::time::sleep(Duration::from_millis(700)).await;
    node.turn(bot, "three").await;
    assert_eq!(node.sessions(), 1);
    node.turn(bot, "four").await;
    assert_eq!(node.sessions(), 2);
    node.stop().await;
}

#[tokio::test]
async fn a_manual_refresh_never_cuts_a_running_turn_and_keeps_the_workers() {
    let node = TestNode::start("manual", true, OFF).await;
    assert!(matches!(
        node.refresh(BotId(9)).await,
        BotsResponse::Error(_)
    ));
    let bot = node.create_bot().await;
    assert!(matches!(node.refresh(bot).await, BotsResponse::Accepted));
    node.turn(bot, "one").await;
    assert_eq!(node.sessions(), 1);
    assert!(node.first_prompt(0).contains(WORKER));

    std::fs::write(node.dir.join("mode"), "slow").unwrap();
    let running = tokio::spawn({
        let socket = node.socket.clone();
        async move { turn_at(&socket, bot, "two").await }
    });
    for _ in 0..200 {
        if node.is_replying(bot).await {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(node.is_replying(bot).await);
    assert!(matches!(node.refresh(bot).await, BotsResponse::Accepted));
    assert_eq!(said(&running.await.unwrap()), "ok");
    assert_eq!(node.sessions(), 1);

    node.turn(bot, "three").await;
    assert_eq!(node.sessions(), 2);
    let fresh = node.first_prompt(1);
    assert!(
        fresh.contains(WORKER) && fresh.contains("bot id: 1"),
        "{fresh}"
    );

    assert!(matches!(node.refresh(bot).await, BotsResponse::Accepted));
    node.turn(bot, "four").await;
    assert_eq!(node.sessions(), 3);
    assert_eq!(node.closed.load(Ordering::Relaxed), 0);
    node.stop().await;
}

const FAKE_AGENT: &str = r#"#!/usr/bin/env python3
import json, os, sys, time

DIR = r"__DIR__"

def log(name, value):
    with open(os.path.join(DIR, name), "a", encoding="utf-8") as fh:
        fh.write(json.dumps(value) + "\n")

def mode():
    path = os.path.join(DIR, "mode")
    try:
        with open(path, encoding="utf-8") as fh:
            value = fh.read().strip()
        os.remove(path)
        return value
    except FileNotFoundError:
        return ""

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    method = msg.get("method")
    req_id = msg.get("id")
    if method == "initialize":
        log("init.jsonl", msg.get("params"))
        send({"jsonrpc": "2.0", "id": req_id, "result": {"protocolVersion": 1, "agentCapabilities": {}}})
    elif method == "session/new":
        session = f"s-{os.getpid()}"
        log("sessions.jsonl", session)
        send({"jsonrpc": "2.0", "id": req_id, "result": {"sessionId": session}})
    elif method == "session/prompt":
        session = msg["params"]["sessionId"]
        text = "".join(block.get("text", "") for block in msg["params"]["prompt"])
        log("prompts.jsonl", {"session": session, "text": text})
        current = mode()
        def update(body):
            send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": session, "update": body}})
        if current == "slow":
            time.sleep(1.5)
        if current.startswith("compact-"):
            update({"sessionUpdate": "compaction_update", "compactionId": "c1", "status": "in_progress"})
            update({"sessionUpdate": "compaction_update", "compactionId": "c1", "status": current[len("compact-"):]})
        update({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "ok"}})
        send({"jsonrpc": "2.0", "id": req_id, "result": {"stopReason": "end_turn"}})
    elif req_id is not None:
        send({"jsonrpc": "2.0", "id": req_id, "result": {}})
"#;
