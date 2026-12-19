use std::fs::DirBuilder;
use std::net::{Ipv4Addr, SocketAddr};
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use mango_bots::{
    BotsConfig, BotsService, DEFAULT_COMPACT_AFTER, DEFAULT_COMPACT_MIN_MESSAGES,
    DEFAULT_MAX_WORKERS, DEFAULT_TURN_IDLE_TIMEOUT, Host, NewWorker, is_transient_provider_error,
    sanitize_provider_error,
};
use mango_client::Client;
use mango_daemon::{DaemonConfig, Services, serve_until};
use mango_protocol::bots::{
    Avatar, BotEvent, BotId, BotSpec, Bots, BotsRequest, BotsResponse, BrowserStep, Computer,
    ImageFormat, Part, Role,
};
use mango_protocol::session::{OwnedSession, SessionId, SessionInfo};
use mango_transport::{IdentityError, IdentitySource, LocalNode, PeerNode, UserId};
use tokio::sync::oneshot;

const OWNER: UserId = UserId(5200);

const CLOUDFLARE_520_HTML: &str = r#"<!DOCTYPE html>
<html class="no-js" lang="en-US">
<head>
<title>api.provider.example | 520: Web server is returning an unknown error</title>
<meta charset="UTF-8" />
<style type="text/css">
body { margin: 0; padding: 0; font-weight: 500; font-size: 14px; color: #333; }
.cf-wrapper { display: block; width: 100%; }
</style>
</head>
<body>
<div id="cf-wrapper">
  <h1><span>Error</span> <span>520</span></h1>
  <h2>Web server is returning an unknown error</h2>
  <p>There is an unknown connection issue between Cloudflare and the origin web server.</p>
</div>
</body>
</html>"#;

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
    bin_dir: PathBuf,
}

impl Host for TestHost {
    async fn agents(&self) -> Result<Vec<OwnedSession>, String> {
        Ok(Vec::new())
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

    async fn browser_snapshot(&self, _bot: BotId, _diff: bool) -> Result<String, String> {
        Ok(String::new())
    }

    async fn browser_act(&self, _bot: BotId, _steps: Vec<BrowserStep>) -> Result<String, String> {
        Ok(String::new())
    }

    async fn capture(&self, _bot: BotId, _format: ImageFormat) -> Result<Vec<u8>, String> {
        Ok(Vec::new())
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
        let base_path = std::env::var("PATH").unwrap_or_default();
        vec![(
            "PATH".to_owned(),
            format!("{}:{base_path}", self.bin_dir.display()),
        )]
    }

    async fn read_login_env_again(&self) -> Vec<(String, String)> {
        self.login_env().await
    }

    async fn close_agent(&self, _id: SessionId, _force: bool) -> Result<Vec<SessionId>, String> {
        Ok(Vec::new())
    }
}

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let id = SEQ.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "mango-bots-retry-{label}-{}-{id}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&path);
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&path)
            .unwrap();
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct TestNode {
    dir: TempDir,
    socket: PathBuf,
    counter: PathBuf,
    shutdown: Option<oneshot::Sender<()>>,
    task: Option<tokio::task::JoinHandle<()>>,
}

impl TestNode {
    async fn start(label: &str, script_body: &str, retry_delays: Vec<Duration>) -> Self {
        let dir = TempDir::new(label);
        let bin_dir = dir.path().join("bin");
        std::fs::create_dir_all(&bin_dir).unwrap();
        let counter = dir.path().join("attempts.txt");
        let agent_script = bin_dir.join("fake-retry-acp");
        let rendered = script_body.replace("__COUNTER_FILE__", &counter.display().to_string());
        std::fs::write(&agent_script, rendered).unwrap();
        let mut perms = std::fs::metadata(&agent_script).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&agent_script, perms).unwrap();

        let mango_wrapper = bin_dir.join("fake-mango");
        std::fs::write(
            &mango_wrapper,
            "#!/usr/bin/env python3\nimport os, sys\nos.setsid()\nos.execv(sys.argv[2], sys.argv[2:])\n",
        )
        .unwrap();
        let mut wrapper_perms = std::fs::metadata(&mango_wrapper).unwrap().permissions();
        wrapper_perms.set_mode(0o755);
        std::fs::set_permissions(&mango_wrapper, wrapper_perms).unwrap();

        let providers_file = dir.path().join("providers.toml");
        std::fs::write(
            &providers_file,
            r#"[[provider]]
id = "fake-retry"
label = "Fake Retry"
command = "fake-retry-acp"
transport = "acp"
restricted = true
enabled = true
"#,
        )
        .unwrap();

        let socket = dir.path().join("mango.sock");
        let host = TestHost { bin_dir };
        let bots = BotsService::open_with_retry_delays(
            BotsConfig {
                state_dir: dir.path().join("bots"),
                providers_file,
                mango_program: mango_wrapper,
                daemon_socket: socket.clone(),
                task_poll_interval: Some(Duration::from_secs(3600)),
                compact_after: DEFAULT_COMPACT_AFTER,
                compact_min_messages: DEFAULT_COMPACT_MIN_MESSAGES,
                turn_idle_timeout: DEFAULT_TURN_IDLE_TIMEOUT,
                max_workers: DEFAULT_MAX_WORKERS,
            },
            host,
            retry_delays,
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
            counter,
            shutdown: Some(tx),
            task: Some(task),
        }
    }

    async fn client(&self) -> Client {
        Client::connect_unix(&self.socket).await.unwrap()
    }

    async fn create_bot(&self, name: &str) -> BotId {
        let mut client = self.client().await;
        let BotsResponse::Bot(bot) = client
            .request::<Bots>(BotsRequest::Create(BotSpec {
                name: name.to_owned(),
                avatar: Avatar {
                    shape: "circle".to_owned(),
                    color: "#22c55e".to_owned(),
                    eyes: None,
                },
                provider: "fake-retry".to_owned(),
                model: None,
                effort: None,
                soul: String::new(),
                instructions: String::new(),
                workspace: None,
                extra_args: String::new(),
                orchestrate: true,
                notifications: true,
            }))
            .await
            .unwrap()
        else {
            panic!("expected Bot response");
        };
        bot.id
    }

    async fn turn(&self, bot: BotId, text: &str) -> Vec<BotEvent> {
        let mut client = self.client().await;
        let (response, mut stream) = client
            .request_stream::<Bots>(BotsRequest::Send {
                bot,
                text: text.to_owned(),
                images: Vec::new(),
                videos: Vec::new(),
                files: Vec::new(),
                reply_to: None,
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
        events
    }

    async fn is_replying(&self, bot: BotId) -> bool {
        let mut client = self.client().await;
        let BotsResponse::Bots(listed) = client.request::<Bots>(BotsRequest::List).await.unwrap()
        else {
            panic!("expected Bots response");
        };
        listed
            .into_iter()
            .find(|item| item.bot.id == bot)
            .expect("bot listed")
            .replying
    }

    fn attempts(&self) -> usize {
        std::fs::read_to_string(&self.counter)
            .unwrap_or_default()
            .lines()
            .count()
    }

    async fn stop(mut self) {
        if let Some(tx) = self.shutdown.take() {
            let _ = tx.send(());
        }
        if let Some(task) = self.task.take() {
            let _ = task.await;
        }
        let _ = &self.dir;
    }
}

fn fake_acp_script(prompt_handler: &str) -> String {
    format!(
        r#"#!/usr/bin/env python3
import json, os, sys

COUNTER = r"__COUNTER_FILE__"
HTML_520 = {html:?}

def next_attempt():
    with open(COUNTER, "a", encoding="utf-8") as fh:
        fh.write(f"{{os.getpid()}}\n")
    with open(COUNTER, "r", encoding="utf-8") as fh:
        return len(fh.read().splitlines())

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
        send({{"jsonrpc": "2.0", "id": req_id, "result": {{"protocolVersion": 1, "agentCapabilities": {{}}}}}})
    elif method == "session/new":
        send({{"jsonrpc": "2.0", "id": req_id, "result": {{"sessionId": f"s-{{os.getpid()}}"}}}})
    elif method == "session/prompt":
        attempt = next_attempt()
{prompt_handler}
"#,
        html = CLOUDFLARE_520_HTML,
    )
}

#[test]
fn cloudflare_520_html_sanitizes_cleanly() {
    assert!(is_transient_provider_error(CLOUDFLARE_520_HTML));
    let sanitized = sanitize_provider_error(CLOUDFLARE_520_HTML);
    assert_eq!(
        sanitized,
        "Upstream API error (HTTP 520: Web server is returning an unknown error). Please retry."
    );
    assert!(!sanitized.contains("<html"));
    assert!(!sanitized.contains("<!DOCTYPE"));
    assert!(!sanitized.contains("font-weight"));
}

#[tokio::test]
async fn transient_520_error_retries_with_backoff_and_succeeds_on_retry_2() {
    let script = fake_acp_script(
        r#"        if attempt <= 2:
            send({"jsonrpc": "2.0", "id": req_id, "error": {"code": -32603, "message": "API error occurred: Status 520\n" + HTML_520}})
        else:
            send({"jsonrpc": "2.0", "method": "session/update", "params": {"update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "recovered on retry 2"}}}})
            send({"jsonrpc": "2.0", "id": req_id, "result": {"stopReason": "end_turn"}})"#,
    );
    let node = TestNode::start(
        "retry-succeeds",
        &script,
        vec![Duration::from_millis(30), Duration::from_millis(60)],
    )
    .await;
    let bot = node.create_bot("RetryBot").await;

    let started = Instant::now();
    let events = node.turn(bot, "hello").await;
    let elapsed = started.elapsed();

    assert_eq!(node.attempts(), 3, "expected initial + 2 retries");
    assert!(
        elapsed >= Duration::from_millis(80),
        "expected exponential backoff delays, elapsed {elapsed:?}"
    );
    assert_eq!(events.last(), Some(&BotEvent::Finished), "{events:?}");
    let text: String = events
        .iter()
        .filter_map(|event| match event {
            BotEvent::Text(chunk) => Some(chunk.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(text, "recovered on retry 2");
    assert!(!node.is_replying(bot).await);

    let mut client = node.client().await;
    let BotsResponse::History { messages, .. } = client
        .request::<Bots>(BotsRequest::History(bot))
        .await
        .unwrap()
    else {
        panic!("expected History");
    };
    assert_eq!(messages.len(), 2);
    assert_eq!(messages[1].role, Role::Bot);
    assert_eq!(
        messages[1].parts,
        vec![Part::Text("recovered on retry 2".to_owned())]
    );

    node.stop().await;
}

#[tokio::test]
async fn persistent_520_fails_with_sanitized_error_and_leaves_bot_ready_for_next_turn() {
    let script = fake_acp_script(
        r#"        if attempt <= 3:
            send({"jsonrpc": "2.0", "id": req_id, "error": {"code": -32603, "message": "API error occurred: Status 520\n" + HTML_520}})
        else:
            send({"jsonrpc": "2.0", "method": "session/update", "params": {"update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "healthy next turn"}}}})
            send({"jsonrpc": "2.0", "id": req_id, "result": {"stopReason": "end_turn"}})"#,
    );
    let node = TestNode::start(
        "persistent-520",
        &script,
        vec![Duration::from_millis(20), Duration::from_millis(30)],
    )
    .await;
    let bot = node.create_bot("PersistentBot").await;

    let failed = node.turn(bot, "first turn").await;
    assert_eq!(node.attempts(), 3, "expected initial + 2 retries");
    let expected =
        "Upstream API error (HTTP 520: Web server is returning an unknown error). Please retry.";
    assert_eq!(
        failed.last(),
        Some(&BotEvent::Failed(expected.to_owned())),
        "{failed:?}"
    );
    assert!(
        !node.is_replying(bot).await,
        "bot must be idle after failure"
    );

    let mut client = node.client().await;
    let BotsResponse::History { messages, .. } = client
        .request::<Bots>(BotsRequest::History(bot))
        .await
        .unwrap()
    else {
        panic!("expected History");
    };
    assert_eq!(messages.len(), 2);
    let stored = match &messages[1].parts[..] {
        [Part::Text(text)] => text.as_str(),
        other => panic!("unexpected stored parts: {other:?}"),
    };
    assert!(stored.contains(expected), "{stored}");
    assert!(!stored.contains("<html"), "{stored}");
    assert!(!stored.contains("<!DOCTYPE"), "{stored}");
    assert!(!stored.contains("font-weight"), "{stored}");

    let next = node.turn(bot, "second turn").await;
    assert_eq!(node.attempts(), 4);
    assert_eq!(next.last(), Some(&BotEvent::Finished), "{next:?}");
    let text: String = next
        .iter()
        .filter_map(|event| match event {
            BotEvent::Text(chunk) => Some(chunk.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(text, "healthy next turn");
    assert!(!node.is_replying(bot).await);

    node.stop().await;
}

#[tokio::test]
async fn transient_error_after_partial_output_is_not_retried() {
    let script = fake_acp_script(
        r#"        send({"jsonrpc": "2.0", "method": "session/update", "params": {"update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "partial answer"}}}})
        send({"jsonrpc": "2.0", "id": req_id, "error": {"code": -32603, "message": HTML_520}})"#,
    );
    let node = TestNode::start(
        "partial-output",
        &script,
        vec![Duration::from_millis(20), Duration::from_millis(30)],
    )
    .await;
    let bot = node.create_bot("PartialBot").await;

    let events = node.turn(bot, "stream then fail").await;
    assert_eq!(
        node.attempts(),
        1,
        "must not retry after assistant text was already emitted"
    );
    assert!(
        matches!(
            events.last(),
            Some(BotEvent::Failed(reason))
                if reason == "Upstream API error (HTTP 520: Web server is returning an unknown error). Please retry."
        ),
        "{events:?}"
    );
    assert!(!node.is_replying(bot).await);

    node.stop().await;
}

#[tokio::test]
async fn stop_during_retry_backoff_cancels_immediately() {
    let script = fake_acp_script(
        r#"        send({"jsonrpc": "2.0", "id": req_id, "error": {"code": -32603, "message": HTML_520}})"#,
    );
    let node = TestNode::start("stop-backoff", &script, vec![Duration::from_secs(10)]).await;
    let bot = node.create_bot("StopBackoffBot").await;

    let mut sub_client = node.client().await;
    let (response, mut stream) = sub_client
        .request_stream::<Bots>(BotsRequest::Send {
            bot,
            text: "cancel me".to_owned(),
            images: Vec::new(),
            videos: Vec::new(),
            files: Vec::new(),
            reply_to: None,
        })
        .await
        .unwrap();
    assert!(matches!(response, BotsResponse::Accepted));

    for _ in 0..200 {
        if node.attempts() >= 1 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(node.attempts(), 1);
    tokio::time::sleep(Duration::from_millis(50)).await;

    let stop_started = Instant::now();
    let mut stop_client = node.client().await;
    let stop_resp = stop_client
        .request::<Bots>(BotsRequest::Stop(bot))
        .await
        .unwrap();
    assert!(matches!(stop_resp, BotsResponse::Accepted));

    let mut events = Vec::new();
    while let Some(event) = stream.next().await {
        let event = event.unwrap();
        let done = matches!(event, BotEvent::Finished | BotEvent::Failed(_));
        events.push(event);
        if done {
            break;
        }
    }
    let stop_elapsed = stop_started.elapsed();
    assert!(
        stop_elapsed < Duration::from_secs(2),
        "stop waited through backoff: {stop_elapsed:?}"
    );
    assert_eq!(node.attempts(), 1, "must not launch retry after stop");
    assert_eq!(events.last(), Some(&BotEvent::Finished), "{events:?}");
    assert!(!node.is_replying(bot).await);

    node.stop().await;
}

#[tokio::test]
async fn stderr_cloudflare_520_crash_retries_with_fresh_process_and_recovers() {
    let script = fake_acp_script(
        r#"        if attempt == 1:
            sys.stderr.write(HTML_520 + "\n" + ("<!-- padding -->\n" * 200))
            sys.stderr.flush()
            sys.exit(1)
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "recovered after crash"}}}})
        send({"jsonrpc": "2.0", "id": req_id, "result": {"stopReason": "end_turn"}})"#,
    );
    let node = TestNode::start(
        "stderr-crash",
        &script,
        vec![Duration::from_millis(20), Duration::from_millis(30)],
    )
    .await;
    let bot = node.create_bot("CrashRecoverBot").await;

    let events = node.turn(bot, "crash once").await;
    assert_eq!(node.attempts(), 2);
    assert_eq!(events.last(), Some(&BotEvent::Finished), "{events:?}");
    let text: String = events
        .iter()
        .filter_map(|event| match event {
            BotEvent::Text(chunk) => Some(chunk.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(text, "recovered after crash");

    let pids: Vec<String> = std::fs::read_to_string(&node.counter)
        .unwrap()
        .lines()
        .map(str::to_owned)
        .collect();
    assert_eq!(pids.len(), 2);
    assert_ne!(pids[0], pids[1], "retry must spawn a fresh ACP subprocess");

    node.stop().await;
}
