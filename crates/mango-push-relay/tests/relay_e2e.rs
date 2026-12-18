#[path = "../../mango-push/tests/support/mod.rs"]
mod support;

use std::path::Path;
use std::time::Duration;

use mango_protocol::bots::{Avatar, BotId};
use mango_protocol::push::{Push, PushEnvironment, PushRequest, PushResponse};
use mango_push::{
    ApnsClient, ApnsConfig, BotPushEvent, BotPushNotification, DEFAULT_TOPIC, PushConfig,
    PushService, RelayConfig,
};
use mango_push_relay::{MAX_PAYLOAD_BYTES, Settings, router, serve};
use reqwest::StatusCode;
use serde_json::{Value, json};
use support::{MockApnsServer, MockReply, TempDir, start_daemon, write_test_p8};
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

const RELAY_TOKEN: &str = "relay-secret";

struct Relay {
    url: String,
    stop: Option<oneshot::Sender<()>>,
    task: Option<JoinHandle<std::io::Result<()>>>,
}

impl Relay {
    async fn start(dir: &Path, mock: &MockApnsServer, limits: (u32, u32)) -> Self {
        let (key_path, _) = write_test_p8(dir);
        let apns = ApnsClient::new(&ApnsConfig {
            key_path,
            key_id: "RELAYKEY01".to_owned(),
            team_id: "TEAM456789".to_owned(),
            topic: DEFAULT_TOPIC.to_owned(),
            endpoint: Some(mock.endpoint()),
        })
        .unwrap();
        let settings = Settings {
            listen: "127.0.0.1:0".parse().unwrap(),
            token: Some(RELAY_TOKEN.to_owned()),
            trust_proxy: false,
            device_per_minute: limits.0,
            ip_per_minute: limits.1,
        };
        let listener = TcpListener::bind(settings.listen).await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let (stop, stopped) = oneshot::channel::<()>();
        let task = tokio::spawn(serve(listener, router(apns, &settings), async {
            let _ = stopped.await;
        }));
        Self {
            url,
            stop: Some(stop),
            task: Some(task),
        }
    }

    fn config(&self, token: &str) -> RelayConfig {
        RelayConfig {
            url: self.url.clone(),
            token: Some(token.to_owned()),
        }
    }

    async fn post(&self, token: Option<&str>, body: &Value) -> (StatusCode, Option<String>, Value) {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let mut request = reqwest::Client::new()
            .post(format!("{}/v1/push", self.url))
            .json(body);
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        let response = request.send().await.unwrap();
        let status = response.status();
        let retry_after = response
            .headers()
            .get("retry-after")
            .map(|value| value.to_str().unwrap().to_owned());
        (status, retry_after, response.json().await.unwrap())
    }

    async fn stop(mut self) {
        let _ = self.stop.take().unwrap().send(());
        self.task.take().unwrap().await.unwrap().unwrap();
    }
}

fn bot_notification() -> BotPushNotification {
    BotPushNotification {
        bot: BotId(7),
        bot_name: "Ops Bot".to_owned(),
        avatar: Avatar {
            shape: "heart".to_owned(),
            color: "#7fa2f5".to_owned(),
            eyes: None,
        },
        event: BotPushEvent::Finished {
            snippet: Some("Deployment completed cleanly.".to_owned()),
        },
    }
}

fn push_body(token: &str, payload: Value) -> Value {
    json!({
        "token": token,
        "environment": "production",
        "push_type": "alert",
        "payload": payload,
    })
}

fn alert() -> Value {
    json!({ "aps": { "alert": { "title": "Ops Bot", "body": "Done" } } })
}

async fn register(client: &mut mango_client::Client, token: &str) {
    client
        .request::<Push>(PushRequest::RegisterDevice {
            token: token.to_owned(),
            environment: PushEnvironment::Production,
            device_name: Some("iPhone".to_owned()),
        })
        .await
        .unwrap();
}

async fn requests_after(mock: &MockApnsServer, count: usize) -> Vec<support::RecordedRequest> {
    let mut received = Vec::new();
    for _ in 0..100 {
        received.extend(mock.take_requests());
        if received.len() >= count {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    received
}

#[tokio::test]
async fn a_daemon_without_an_apns_key_delivers_alerts_and_widget_reloads_through_the_relay() {
    let dir = TempDir::new("relay-deliver");
    let mock = MockApnsServer::start().await;
    let relay = Relay::start(dir.path(), &mock, (30, 120)).await;
    let service = PushService::open_with(
        &dir.path().join("push"),
        PushConfig {
            apns: None,
            relay: Some(relay.config(RELAY_TOKEN)),
        },
    )
    .unwrap();
    let (mut client, stop, task) = start_daemon(dir.path(), service.clone()).await;
    let token = "0123456789abcdef".repeat(4);
    register(&mut client, &token.to_uppercase()).await;
    assert_eq!(
        client.request::<Push>(PushRequest::Status).await.unwrap(),
        PushResponse::Status {
            configured: true,
            device_count: 1,
        }
    );

    let report = service.dispatch_bot(bot_notification()).await;
    assert_eq!((report.delivered, report.failed), (1, 0));
    let alerts = mock.take_requests();
    assert_eq!(alerts.len(), 1);
    assert_eq!(alerts[0].path, format!("/3/device/{token}"));
    assert_eq!(alerts[0].headers["apns-topic"], DEFAULT_TOPIC);
    assert_eq!(alerts[0].headers["apns-push-type"], "alert");
    assert_eq!(alerts[0].headers["apns-priority"], "10");
    assert!(alerts[0].headers["authorization"].starts_with("bearer "));
    assert_eq!(alerts[0].body["kind"], "bot");
    assert_eq!(alerts[0].body["aps"]["alert"]["title"], "Ops Bot");
    assert_eq!(
        alerts[0].body["aps"]["alert"]["body"],
        "Deployment completed cleanly."
    );

    service.notify_widget_reload("scoreboard");
    let reloads = requests_after(&mock, 1).await;
    assert_eq!(reloads.len(), 1);
    assert_eq!(reloads[0].headers["apns-push-type"], "background");
    assert_eq!(reloads[0].headers["apns-priority"], "5");
    assert_eq!(reloads[0].body["aps"], json!({ "content-available": 1 }));
    assert_eq!(reloads[0].body["widget_slug"], "scoreboard");

    let _ = stop.send(());
    let _ = task.await;
    relay.stop().await;
}

#[tokio::test]
async fn tokens_apns_refuses_through_the_relay_are_pruned_from_the_daemon() {
    let dir = TempDir::new("relay-prune");
    let mock = MockApnsServer::start().await;
    let relay = Relay::start(dir.path(), &mock, (30, 120)).await;
    let service = PushService::open_with(
        &dir.path().join("push"),
        PushConfig {
            apns: None,
            relay: Some(relay.config(RELAY_TOKEN)),
        },
    )
    .unwrap();
    let (mut client, stop, task) = start_daemon(dir.path(), service.clone()).await;

    register(&mut client, &"11111111".repeat(8)).await;
    mock.set_reply(MockReply::error(410, "Gone", "Unregistered"));
    let gone = service.dispatch_bot(bot_notification()).await;
    assert_eq!((gone.pruned, service.device_count()), (1, 0));

    register(&mut client, &"22222222".repeat(8)).await;
    mock.set_reply(MockReply::error(400, "Bad Request", "BadDeviceToken"));
    let bad = service.dispatch_bot(bot_notification()).await;
    assert_eq!((bad.pruned, service.device_count()), (1, 0));

    register(&mut client, &"33333333".repeat(8)).await;
    mock.set_reply(MockReply::error(400, "Bad Request", "PayloadTooLarge"));
    let refused = service.dispatch_bot(bot_notification()).await;
    assert_eq!((refused.pruned, refused.failed), (0, 1));
    assert_eq!(service.device_count(), 1);

    let _ = stop.send(());
    let _ = task.await;
    relay.stop().await;
}

#[tokio::test]
async fn a_410_that_is_not_a_relay_answer_never_prunes_tokens() {
    let dir = TempDir::new("relay-foreign-410");
    let impostor = MockApnsServer::start().await;
    impostor.set_reply(MockReply::error(410, "Gone", "Unregistered"));
    let service = PushService::open_with(
        &dir.path().join("push"),
        PushConfig {
            apns: None,
            relay: Some(RelayConfig {
                url: impostor.endpoint(),
                token: None,
            }),
        },
    )
    .unwrap();
    let (mut client, stop, task) = start_daemon(dir.path(), service.clone()).await;
    register(&mut client, &"44444444".repeat(8)).await;

    let report = service.dispatch_bot(bot_notification()).await;
    assert_eq!((report.pruned, report.failed), (0, 1));
    assert_eq!(service.device_count(), 1);
    assert_eq!(impostor.take_requests()[0].path, "/v1/push");

    let _ = stop.send(());
    let _ = task.await;
}

#[tokio::test]
async fn the_relay_requires_its_bearer_token() {
    let dir = TempDir::new("relay-auth");
    let mock = MockApnsServer::start().await;
    let relay = Relay::start(dir.path(), &mock, (30, 120)).await;
    let token = "abcdef01".repeat(8);

    let health: Value = reqwest::get(format!("{}/health", relay.url))
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(health, json!({ "ok": true, "apns": true }));

    for given in [None, Some("wrong"), Some("relay-secret-but-longer")] {
        let (status, _, body) = relay.post(given, &push_body(&token, alert())).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(body["status"], "unauthorized");
    }

    let service = PushService::open_with(
        &dir.path().join("push"),
        PushConfig {
            apns: None,
            relay: Some(relay.config("wrong")),
        },
    )
    .unwrap();
    let (mut client, stop, task) = start_daemon(dir.path(), service.clone()).await;
    register(&mut client, &token).await;
    let report = service.dispatch_bot(bot_notification()).await;
    assert_eq!((report.delivered, report.failed, report.pruned), (0, 1, 0));
    assert_eq!(service.device_count(), 1);
    assert!(mock.take_requests().is_empty());

    let _ = stop.send(());
    let _ = task.await;
    relay.stop().await;
}

#[tokio::test]
async fn the_relay_rejects_malformed_pushes_and_locks_the_topic() {
    let dir = TempDir::new("relay-validate");
    let mock = MockApnsServer::start().await;
    let relay = Relay::start(dir.path(), &mock, (30, 120)).await;
    let token = "abcdef01".repeat(8);
    let auth = Some(RELAY_TOKEN);

    let oversized = json!({ "aps": { "alert": { "body": "x".repeat(MAX_PAYLOAD_BYTES) } } });
    let cases = [
        push_body(&token, oversized),
        push_body("not-a-device-token", alert()),
        push_body(&token, json!({ "kind": "bot" })),
        push_body(&token, json!("text")),
        json!({ "token": token, "environment": "production", "payload": alert() }),
    ];
    for case in &cases {
        let (status, _, body) = relay.post(auth, case).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{case}");
        assert_eq!(body["status"], "rejected");
        assert!(body["reason"].is_string());
    }
    assert!(mock.take_requests().is_empty());

    let mut with_topic = push_body(&token, alert());
    with_topic["topic"] = json!("com.example.other");
    with_topic["payload"]["topic"] = json!("com.example.other");
    let (status, _, body) = relay.post(auth, &with_topic).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, json!({ "status": "delivered" }));
    let sent = mock.take_requests();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].headers["apns-topic"], DEFAULT_TOPIC);

    mock.set_reply(MockReply::error(410, "Gone", "Unregistered"));
    let (status, _, body) = relay.post(auth, &push_body(&token, alert())).await;
    assert_eq!(status, StatusCode::GONE);
    assert_eq!(
        body,
        json!({ "status": "invalid_token", "reason": "Unregistered" })
    );

    relay.stop().await;
}

#[tokio::test]
async fn the_relay_rate_limits_per_device_and_per_address() {
    let dir = TempDir::new("relay-limits");
    let mock = MockApnsServer::start().await;
    let per_device = Relay::start(dir.path(), &mock, (2, 120)).await;
    let first = "aaaaaaaa".repeat(8);
    let second = "bbbbbbbb".repeat(8);
    for _ in 0..2 {
        let (status, _, _) = per_device
            .post(Some(RELAY_TOKEN), &push_body(&first, alert()))
            .await;
        assert_eq!(status, StatusCode::OK);
    }
    let (status, retry_after, body) = per_device
        .post(Some(RELAY_TOKEN), &push_body(&first, alert()))
        .await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(body["status"], "rate_limited");
    assert_eq!(retry_after.as_deref(), Some("30"));
    let (status, _, _) = per_device
        .post(Some(RELAY_TOKEN), &push_body(&second, alert()))
        .await;
    assert_eq!(status, StatusCode::OK);
    per_device.stop().await;

    let per_address = Relay::start(dir.path(), &mock, (30, 3)).await;
    for token in [&first, &second, &first] {
        let (status, _, _) = per_address
            .post(Some(RELAY_TOKEN), &push_body(token, alert()))
            .await;
        assert_eq!(status, StatusCode::OK);
    }
    let (status, retry_after, _) = per_address.post(None, &push_body(&second, alert())).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(retry_after.as_deref(), Some("20"));
    per_address.stop().await;
}

#[tokio::test]
async fn direct_apns_takes_precedence_over_the_relay() {
    let dir = TempDir::new("relay-precedence");
    let direct = MockApnsServer::start().await;
    let relayed = MockApnsServer::start().await;
    let relay = Relay::start(dir.path(), &relayed, (30, 120)).await;
    let (key_path, _) = write_test_p8(dir.path());
    let service = PushService::open_with(
        &dir.path().join("push"),
        PushConfig {
            apns: Some(ApnsConfig {
                key_path,
                key_id: "DIRECTKEY1".to_owned(),
                team_id: "TEAM456789".to_owned(),
                topic: DEFAULT_TOPIC.to_owned(),
                endpoint: Some(direct.endpoint()),
            }),
            relay: Some(relay.config(RELAY_TOKEN)),
        },
    )
    .unwrap();
    let (mut client, stop, task) = start_daemon(dir.path(), service.clone()).await;
    register(&mut client, &"cccccccc".repeat(8)).await;

    let report = service.dispatch_bot(bot_notification()).await;
    assert_eq!(report.delivered, 1);
    assert_eq!(direct.take_requests().len(), 1);
    assert!(relayed.take_requests().is_empty());

    let _ = stop.send(());
    let _ = task.await;
    relay.stop().await;
}
