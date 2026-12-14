use std::collections::HashMap;
use std::fs::{self, DirBuilder};
use std::net::SocketAddr;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use mango_client::{Client, ClientError};
use mango_daemon::{DaemonConfig, Services, serve_until};
use mango_protocol::RequestError;
use mango_protocol::bots::{Avatar, BotId};
use mango_protocol::push::{Push, PushEnvironment, PushRequest, PushResponse};
use mango_protocol::session::{AgentState, ReportedStatus, SessionId};
use mango_push::{
    AgentNotification, ApnsConfig, BotPushEvent, BotPushNotification, DEFAULT_PLACE, DEFAULT_TOPIC,
    PushService,
};
use mango_transport::{IdentityError, IdentitySource, LocalNode, UserId};
use ring::rand::SystemRandom;
use ring::signature::{
    ECDSA_P256_SHA256_FIXED, ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair,
    UnparsedPublicKey,
};
use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

static NEXT_DIR: AtomicU64 = AtomicU64::new(0);

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        let id = NEXT_DIR.fetch_add(1, Ordering::Relaxed);
        let path =
            std::env::temp_dir().join(format!("mango-push-it-{label}-{}-{id}", std::process::id()));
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
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct NoTailscale;

impl IdentitySource for NoTailscale {
    async fn local(&self) -> Result<LocalNode, IdentityError> {
        Err(IdentityError::NotRunning("Stopped".to_owned()))
    }

    async fn whois(&self, _peer: SocketAddr) -> Result<Option<UserId>, IdentityError> {
        Ok(None)
    }
}

#[derive(Debug, Clone)]
struct RecordedRequest {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: Value,
}

#[derive(Clone)]
struct MockReply {
    status: u16,
    reason_phrase: &'static str,
    body: String,
}

impl MockReply {
    fn ok() -> Self {
        Self {
            status: 200,
            reason_phrase: "OK",
            body: String::new(),
        }
    }

    fn error(status: u16, reason_phrase: &'static str, apns_reason: &str) -> Self {
        Self {
            status,
            reason_phrase,
            body: format!(r#"{{"reason":"{apns_reason}"}}"#),
        }
    }
}

struct MockApnsServer {
    addr: SocketAddr,
    requests: Arc<Mutex<Vec<RecordedRequest>>>,
    next_reply: Arc<Mutex<MockReply>>,
    handle: JoinHandle<()>,
}

impl MockApnsServer {
    async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let next_reply = Arc::new(Mutex::new(MockReply::ok()));
        let reqs_clone = requests.clone();
        let reply_clone = next_reply.clone();

        let handle = tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let reqs = reqs_clone.clone();
                let reply_slot = reply_clone.clone();
                tokio::spawn(async move {
                    if let Some(req) = read_http_request(&mut stream).await {
                        reqs.lock().unwrap().push(req);
                        let reply = reply_slot.lock().unwrap().clone();
                        let response = format!(
                            "HTTP/1.1 {} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            reply.status,
                            reply.reason_phrase,
                            reply.body.len(),
                            reply.body
                        );
                        let _ = stream.write_all(response.as_bytes()).await;
                        let _ = stream.shutdown().await;
                    }
                });
            }
        });

        Self {
            addr,
            requests,
            next_reply,
            handle,
        }
    }

    fn endpoint(&self) -> String {
        format!("http://{}", self.addr)
    }

    fn set_reply(&self, reply: MockReply) {
        *self.next_reply.lock().unwrap() = reply;
    }

    fn take_requests(&self) -> Vec<RecordedRequest> {
        std::mem::take(&mut *self.requests.lock().unwrap())
    }
}

impl Drop for MockApnsServer {
    fn drop(&mut self) {
        self.handle.abort();
    }
}

async fn read_http_request(stream: &mut tokio::net::TcpStream) -> Option<RecordedRequest> {
    let mut buf = Vec::new();
    let mut chunk = [0_u8; 4096];
    let header_end = loop {
        let n = stream.read(&mut chunk).await.ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos;
        }
    };

    let head = std::str::from_utf8(&buf[..header_end]).ok()?;
    let mut lines = head.split("\r\n");
    let request_line = lines.next()?;
    let mut req_parts = request_line.split_whitespace();
    let method = req_parts.next()?.to_owned();
    let path = req_parts.next()?.to_owned();

    let mut headers = HashMap::new();
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_owned());
        }
    }

    let content_length: usize = headers
        .get("content-length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    let body_start = header_end + 4;
    while buf.len() - body_start < content_length {
        let n = stream.read(&mut chunk).await.ok()?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
    }
    let body_bytes = &buf[body_start..body_start + content_length];
    let body = serde_json::from_slice(body_bytes).unwrap_or(Value::Null);

    Some(RecordedRequest {
        method,
        path,
        headers,
        body,
    })
}

fn write_test_p8(dir: &Path) -> (PathBuf, Vec<u8>) {
    let rng = SystemRandom::new();
    let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng).unwrap();
    let key_pair =
        EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8.as_ref(), &rng).unwrap();
    let pem = format!(
        "-----BEGIN PRIVATE KEY-----\n{}\n-----END PRIVATE KEY-----\n",
        STANDARD.encode(pkcs8.as_ref())
    );
    let path = dir.join("AuthKey_TESTKEY123.p8");
    fs::write(&path, pem).unwrap();
    (path, key_pair.public_key().as_ref().to_vec())
}

fn verify_bearer_jwt(
    header_value: &str,
    public_key: &[u8],
    expected_kid: &str,
    expected_iss: &str,
) {
    let jwt = header_value
        .strip_prefix("bearer ")
        .expect("authorization header must start with 'bearer '");
    let parts: Vec<&str> = jwt.split('.').collect();
    assert_eq!(parts.len(), 3);
    let header: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts[0]).unwrap()).unwrap();
    let claims: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts[1]).unwrap()).unwrap();
    assert_eq!(header["alg"], "ES256");
    assert_eq!(header["kid"], expected_kid);
    assert_eq!(claims["iss"], expected_iss);
    assert!(claims["iat"].as_u64().unwrap() > 0);
    let sig = URL_SAFE_NO_PAD.decode(parts[2]).unwrap();
    let input = format!("{}.{}", parts[0], parts[1]);
    UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, public_key)
        .verify(input.as_bytes(), &sig)
        .expect("APNs bearer JWT must verify");
}

async fn start_daemon(
    dir: &Path,
    service: PushService,
) -> (Client, oneshot::Sender<()>, JoinHandle<()>) {
    let socket = dir.join("daemon.sock");
    let services = Services::new().with(service).unwrap();
    let (stop_tx, stop_rx) = oneshot::channel::<()>();
    let config = DaemonConfig {
        socket: socket.clone(),
        quic_port: None,
    };
    let task = tokio::spawn(async move {
        let _ = serve_until(config, NoTailscale, services, async {
            let _ = stop_rx.await;
        })
        .await;
    });
    for _ in 0..100 {
        if socket.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let client = Client::connect_unix(&socket).await.unwrap();
    (client, stop_tx, task)
}

#[tokio::test]
async fn unconfigured_service_accepts_registration_and_reports_unconfigured() {
    let dir = TempDir::new("unconfigured");
    let service = PushService::open_with_apns(&dir.path().join("push"), None).unwrap();
    let (mut client, stop, task) = start_daemon(dir.path(), service).await;

    let status = client.request::<Push>(PushRequest::Status).await.unwrap();
    assert_eq!(
        status,
        PushResponse::Status {
            configured: false,
            device_count: 0,
        }
    );

    let token = "AABBCCDD".repeat(8);
    let reg = client
        .request::<Push>(PushRequest::RegisterDevice {
            token: token.clone(),
            environment: PushEnvironment::Sandbox,
            device_name: Some("Fernando's iPhone".to_owned()),
        })
        .await
        .unwrap();
    assert_eq!(reg, PushResponse::Registered);

    let status = client.request::<Push>(PushRequest::Status).await.unwrap();
    assert_eq!(
        status,
        PushResponse::Status {
            configured: false,
            device_count: 1,
        }
    );

    // Invalid token is rejected cleanly.
    let err = client
        .request::<Push>(PushRequest::RegisterDevice {
            token: "not-a-valid-hex-token!".to_owned(),
            environment: PushEnvironment::Sandbox,
            device_name: None,
        })
        .await
        .unwrap_err();
    assert!(matches!(
        err,
        ClientError::Failure(RequestError::Refused(_))
    ));

    let unreg = client
        .request::<Push>(PushRequest::UnregisterDevice { token })
        .await
        .unwrap();
    assert_eq!(unreg, PushResponse::Unregistered);

    let status = client.request::<Push>(PushRequest::Status).await.unwrap();
    assert_eq!(
        status,
        PushResponse::Status {
            configured: false,
            device_count: 0,
        }
    );

    let _ = stop.send(());
    let _ = task.await;
}

#[tokio::test]
async fn apns_mock_verifies_headers_payloads_and_filtering() {
    let dir = TempDir::new("mock-apns");
    let mock = MockApnsServer::start().await;
    let (key_path, public_key) = write_test_p8(dir.path());

    let service = PushService::open_with_apns(
        &dir.path().join("push"),
        Some(ApnsConfig {
            key_path,
            key_id: "TESTKEY123".to_owned(),
            team_id: "TEAM456789".to_owned(),
            topic: DEFAULT_TOPIC.to_owned(),
            endpoint: Some(mock.endpoint()),
        }),
    )
    .unwrap();
    let (mut client, stop, task) = start_daemon(dir.path(), service.clone()).await;

    let token = "0123456789abcdef".repeat(4);
    client
        .request::<Push>(PushRequest::RegisterDevice {
            token: token.to_uppercase(),
            environment: PushEnvironment::Production,
            device_name: Some("iPhone 16".to_owned()),
        })
        .await
        .unwrap();

    let status = client.request::<Push>(PushRequest::Status).await.unwrap();
    assert_eq!(
        status,
        PushResponse::Status {
            configured: true,
            device_count: 1,
        }
    );

    // 1. Main agent session transitioning to Waiting -> MUST send push.
    let report = service
        .dispatch_agent(AgentNotification {
            session: SessionId(42),
            parent: None,
            name: "builder".to_owned(),
            cwd: "/home/fernando/mango-ade".to_owned(),
            status: ReportedStatus {
                state: AgentState::Waiting,
                text: Some("Need review on PR #115".to_owned()),
            },
            mobile_viewing: false,
        })
        .await;
    assert_eq!(report.delivered, 1);

    let reqs = mock.take_requests();
    assert_eq!(reqs.len(), 1);
    let req = &reqs[0];
    assert_eq!(req.method, "POST");
    assert_eq!(req.path, format!("/3/device/{token}"));
    assert_eq!(
        req.headers.get("apns-topic").map(String::as_str),
        Some(DEFAULT_TOPIC)
    );
    assert_eq!(
        req.headers.get("apns-push-type").map(String::as_str),
        Some("alert")
    );
    assert_eq!(
        req.headers.get("apns-priority").map(String::as_str),
        Some("10")
    );
    verify_bearer_jwt(
        req.headers.get("authorization").unwrap(),
        &public_key,
        "TESTKEY123",
        "TEAM456789",
    );
    assert_eq!(req.body["aps"]["alert"]["title"], "builder");
    assert_eq!(
        req.body["aps"]["alert"]["body"],
        "Waiting for you\nNeed review on PR #115"
    );
    assert_eq!(req.body["aps"]["sound"], "default");
    assert_eq!(req.body["aps"]["mutable-content"], 1);
    assert_eq!(req.body["kind"], "agent");
    assert_eq!(req.body["place"], DEFAULT_PLACE);
    assert_eq!(req.body["session"], 42);
    assert!(req.body.get("bot").is_none());
    assert!(req.body.get("avatar").is_none());

    // 2. Child worker session -> MUST NOT trigger push.
    let child_report = service
        .dispatch_agent(AgentNotification {
            session: SessionId(43),
            parent: Some(SessionId(42)),
            name: "worker-1".to_owned(),
            cwd: "/home/fernando/mango-ade".to_owned(),
            status: ReportedStatus {
                state: AgentState::Done,
                text: Some("Finished sub-task".to_owned()),
            },
            mobile_viewing: false,
        })
        .await;
    assert_eq!(child_report.delivered, 0);
    assert!(mock.take_requests().is_empty());

    // 3. Main session actively viewed on mobile -> MUST NOT trigger push.
    let viewing_report = service
        .dispatch_agent(AgentNotification {
            session: SessionId(42),
            parent: None,
            name: "builder".to_owned(),
            cwd: "/home/fernando/mango-ade".to_owned(),
            status: ReportedStatus {
                state: AgentState::Done,
                text: None,
            },
            mobile_viewing: true,
        })
        .await;
    assert_eq!(viewing_report.delivered, 0);
    assert!(mock.take_requests().is_empty());

    // 4. Main session Working -> MUST NOT trigger push.
    let working_report = service
        .dispatch_agent(AgentNotification {
            session: SessionId(42),
            parent: None,
            name: "builder".to_owned(),
            cwd: "/home/fernando/mango-ade".to_owned(),
            status: ReportedStatus {
                state: AgentState::Working,
                text: None,
            },
            mobile_viewing: false,
        })
        .await;
    assert_eq!(working_report.delivered, 0);
    assert!(mock.take_requests().is_empty());

    // 5. Bot completion notification -> MUST send push with kind="bot" and bot id.
    let bot_report = service
        .dispatch_bot(BotPushNotification {
            bot: BotId(7),
            bot_name: "Ops Bot".to_owned(),
            avatar: test_avatar(),
            event: BotPushEvent::Finished {
                snippet: Some("Deployment completed cleanly.".to_owned()),
            },
        })
        .await;
    assert_eq!(bot_report.delivered, 1);
    let bot_reqs = mock.take_requests();
    assert_eq!(bot_reqs.len(), 1);
    assert_eq!(bot_reqs[0].body["kind"], "bot");
    assert_eq!(bot_reqs[0].body["place"], DEFAULT_PLACE);
    assert_eq!(bot_reqs[0].body["bot"], 7);
    assert!(bot_reqs[0].body.get("session").is_none());
    assert_eq!(bot_reqs[0].body["aps"]["alert"]["title"], "Ops Bot");
    assert_eq!(
        bot_reqs[0].body["aps"]["alert"]["body"],
        "Deployment completed cleanly."
    );
    assert_eq!(bot_reqs[0].body["aps"]["mutable-content"], 1);
    assert_eq!(bot_reqs[0].body["bot_name"], "Ops Bot");
    assert_eq!(bot_reqs[0].body["avatar"]["shape"], "heart");
    assert_eq!(bot_reqs[0].body["avatar"]["color"], "#7fa2f5");

    // 6. Bot failure notification.
    service
        .dispatch_bot(BotPushNotification {
            bot: BotId(7),
            bot_name: "Ops Bot".to_owned(),
            avatar: test_avatar(),
            event: BotPushEvent::Failed {
                error: "provider timeout".to_owned(),
            },
        })
        .await;
    let extra_reqs = mock.take_requests();
    assert_eq!(extra_reqs.len(), 1);
    assert_eq!(
        extra_reqs[0].body["aps"]["alert"]["body"],
        "Failed: provider timeout"
    );

    let _ = stop.send(());
    let _ = task.await;
}

#[tokio::test]
async fn auto_prunes_tokens_on_410_gone_and_400_bad_device_token_only() {
    let dir = TempDir::new("prune");
    let mock = MockApnsServer::start().await;
    let (key_path, _) = write_test_p8(dir.path());

    let service = PushService::open_with_apns(
        &dir.path().join("push"),
        Some(ApnsConfig {
            key_path,
            key_id: "PRUNEKEY01".to_owned(),
            team_id: "TEAM456789".to_owned(),
            topic: DEFAULT_TOPIC.to_owned(),
            endpoint: Some(mock.endpoint()),
        }),
    )
    .unwrap();
    let (mut client, stop, task) = start_daemon(dir.path(), service.clone()).await;

    let token_a = "11111111".repeat(8);
    let token_b = "22222222".repeat(8);
    let token_c = "33333333".repeat(8);

    // Case 1: 410 Gone -> prunes token.
    client
        .request::<Push>(PushRequest::RegisterDevice {
            token: token_a.clone(),
            environment: PushEnvironment::Production,
            device_name: None,
        })
        .await
        .unwrap();
    assert_eq!(service.device_count(), 1);
    mock.set_reply(MockReply::error(410, "Gone", "Unregistered"));
    let r1 = service
        .dispatch_bot(BotPushNotification {
            bot: BotId(1),
            bot_name: "Bot".to_owned(),
            avatar: test_avatar(),
            event: BotPushEvent::Finished { snippet: None },
        })
        .await;
    assert_eq!(r1.pruned, 1);
    assert_eq!(service.device_count(), 0);

    // Case 2: 400 BadDeviceToken -> prunes token.
    client
        .request::<Push>(PushRequest::RegisterDevice {
            token: token_b.clone(),
            environment: PushEnvironment::Sandbox,
            device_name: None,
        })
        .await
        .unwrap();
    mock.set_reply(MockReply::error(400, "Bad Request", "BadDeviceToken"));
    let r2 = service
        .dispatch_bot(BotPushNotification {
            bot: BotId(1),
            bot_name: "Bot".to_owned(),
            avatar: test_avatar(),
            event: BotPushEvent::Finished { snippet: None },
        })
        .await;
    assert_eq!(r2.pruned, 1);
    assert_eq!(service.device_count(), 0);

    // Case 3: 400 PayloadTooLarge -> keeps token (failed, not pruned).
    client
        .request::<Push>(PushRequest::RegisterDevice {
            token: token_c.clone(),
            environment: PushEnvironment::Production,
            device_name: None,
        })
        .await
        .unwrap();
    mock.set_reply(MockReply::error(400, "Bad Request", "PayloadTooLarge"));
    let r3 = service
        .dispatch_bot(BotPushNotification {
            bot: BotId(1),
            bot_name: "Bot".to_owned(),
            avatar: test_avatar(),
            event: BotPushEvent::Finished { snippet: None },
        })
        .await;
    assert_eq!(r3.pruned, 0);
    assert_eq!(r3.failed, 1);
    assert_eq!(service.device_count(), 1);

    let _ = stop.send(());
    let _ = task.await;
}

#[tokio::test]
async fn notify_agent_dispatches_non_blocking_in_background() {
    let dir = TempDir::new("nonblocking");
    let mock = MockApnsServer::start().await;
    let (key_path, _) = write_test_p8(dir.path());

    let service = PushService::open_with_apns(
        &dir.path().join("push"),
        Some(ApnsConfig {
            key_path,
            key_id: "ASYNCKEY01".to_owned(),
            team_id: "TEAM456789".to_owned(),
            topic: DEFAULT_TOPIC.to_owned(),
            endpoint: Some(mock.endpoint()),
        }),
    )
    .unwrap();
    let (mut client, stop, task) = start_daemon(dir.path(), service.clone()).await;

    let token = "abcdef01".repeat(8);
    client
        .request::<Push>(PushRequest::RegisterDevice {
            token,
            environment: PushEnvironment::Sandbox,
            device_name: Some("iPhone".to_owned()),
        })
        .await
        .unwrap();

    service.notify_agent(AgentNotification {
        session: SessionId(99),
        parent: None,
        name: "release".to_owned(),
        cwd: "/home/fernando/mango-ade".to_owned(),
        status: ReportedStatus {
            state: AgentState::Done,
            text: None,
        },
        mobile_viewing: false,
    });

    let mut received = Vec::new();
    for _ in 0..100 {
        received = mock.take_requests();
        if !received.is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(received.len(), 1);
    assert_eq!(received[0].body["kind"], "agent");
    assert_eq!(received[0].body["session"], 99);
    assert_eq!(received[0].body["aps"]["alert"]["title"], "release");
    assert_eq!(received[0].body["aps"]["alert"]["body"], "Done\nmango-ade");

    let _ = stop.send(());
    let _ = task.await;
}

#[tokio::test]
async fn widget_reloads_are_silent_background_pushes() {
    let dir = TempDir::new("widget-reload");
    let mock = MockApnsServer::start().await;
    let (key_path, _) = write_test_p8(dir.path());
    let service = PushService::open_with_apns(
        &dir.path().join("push"),
        Some(ApnsConfig {
            key_path,
            key_id: "WIDGETKEY1".to_owned(),
            team_id: "TEAM456789".to_owned(),
            topic: DEFAULT_TOPIC.to_owned(),
            endpoint: Some(mock.endpoint()),
        }),
    )
    .unwrap();
    let (mut client, stop, task) = start_daemon(dir.path(), service.clone()).await;
    client
        .request::<Push>(PushRequest::RegisterDevice {
            token: "fedcba98".repeat(8),
            environment: PushEnvironment::Production,
            device_name: None,
        })
        .await
        .unwrap();

    service.notify_widget_reload("scoreboard");
    service.notify_widget_reload("signups");

    let mut received = Vec::new();
    for _ in 0..100 {
        received = mock.take_requests();
        if !received.is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(received.len(), 1);
    let request = &received[0];
    assert_eq!(
        request.headers.get("apns-push-type").map(String::as_str),
        Some("background")
    );
    assert_eq!(
        request.headers.get("apns-priority").map(String::as_str),
        Some("5")
    );
    assert_eq!(
        request.body["aps"],
        serde_json::json!({ "content-available": 1 })
    );
    assert_eq!(request.body["mango_widget_reload"], true);
    assert_eq!(request.body["widget_slug"], "scoreboard");
    assert!(request.body["aps"].get("alert").is_none());

    let _ = stop.send(());
    let _ = task.await;
}

fn test_avatar() -> Avatar {
    Avatar {
        shape: "heart".to_owned(),
        color: "#7fa2f5".to_owned(),
        eyes: None,
    }
}
