mod support;

use std::time::Duration;

use mango_client::ClientError;
use mango_protocol::RequestError;
use mango_protocol::bots::{Avatar, BotId};
use mango_protocol::push::{Push, PushEnvironment, PushRequest, PushResponse};
use mango_protocol::session::{AgentState, ReportedStatus, SessionId};
use mango_push::{
    AgentNotification, ApnsConfig, BotPushEvent, BotPushNotification, DEFAULT_PLACE, DEFAULT_TOPIC,
    PushService,
};
use support::{MockApnsServer, MockReply, TempDir, start_daemon, verify_bearer_jwt, write_test_p8};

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
