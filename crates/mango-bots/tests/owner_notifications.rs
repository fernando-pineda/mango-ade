mod support;

use std::fs::DirBuilder;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

use mango_bots::{
    BotsConfig, BotsService, DEFAULT_COMPACT_MIN_MESSAGES, DEFAULT_MAX_WORKERS,
    DEFAULT_TURN_IDLE_TIMEOUT,
};
use mango_client::{Client, Events};
use mango_protocol::bots::{
    Action, BotEvent, BotId, BotNotificationKind, BotSpec, Bots, BotsRequest, BotsResponse,
    Outcome, Part, Role,
};
use mango_protocol::session::SessionId;
use serde_json::json;
use support::{Daemon, FakeAgent, FakeHost, bot_spec};

fn scratch(label: &str) -> PathBuf {
    let dir =
        std::env::temp_dir().join(format!("mango-bots-notify-{label}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&dir)
        .unwrap();
    dir
}

async fn open(dir: &Path) -> (Daemon, FakeHost) {
    let socket = dir.join("mango.sock");
    let agent = FakeAgent::install(dir);
    let host = FakeHost::new("local");
    let bots = BotsService::open(
        BotsConfig {
            state_dir: dir.join("bots"),
            providers_file: agent.providers_file(),
            mango_program: agent.mango_program(),
            daemon_socket: socket.clone(),
            task_poll_interval: Some(Duration::from_secs(3600)),
            compact_after: Duration::from_secs(3600),
            compact_min_messages: DEFAULT_COMPACT_MIN_MESSAGES,
            turn_idle_timeout: DEFAULT_TURN_IDLE_TIMEOUT,
            max_workers: DEFAULT_MAX_WORKERS,
        },
        host.clone(),
    )
    .unwrap();
    (Daemon::start(socket, None, bots, agent).await, host)
}

async fn watch(client: &mut Client) -> Events<'_, Bots> {
    let (accepted, events) = client
        .request_stream::<Bots>(BotsRequest::Watch)
        .await
        .unwrap();
    assert_eq!(accepted, BotsResponse::Accepted);
    events
}

async fn until_replied(events: &mut Events<'_, Bots>, bot: BotId) -> Vec<BotEvent> {
    tokio::time::timeout(Duration::from_secs(20), async {
        let mut seen = Vec::new();
        let mut started = false;
        loop {
            let event = events.next().await.unwrap().unwrap();
            match &event {
                BotEvent::Turn {
                    bot: turn_bot,
                    replying: true,
                } if *turn_bot == bot => started = true,
                BotEvent::Turn {
                    bot: turn_bot,
                    replying: false,
                } if *turn_bot == bot && started => {
                    seen.push(event);
                    return seen;
                }
                _ => {}
            }
            seen.push(event);
        }
    })
    .await
    .expect("the agent never finished replying")
}

fn notifications(events: &[BotEvent]) -> Vec<(BotId, BotNotificationKind)> {
    events
        .iter()
        .filter_map(|event| match event {
            BotEvent::Notified { bot, kind } => Some((*bot, kind.clone())),
            _ => None,
        })
        .collect()
}

async fn replied(daemon: &Daemon, bot: BotId) -> bool {
    let BotsResponse::History { messages, .. } = daemon.request(BotsRequest::History(bot)).await
    else {
        panic!("expected History");
    };
    messages.iter().any(|message| {
        message.role == Role::Bot
            && message
                .parts
                .iter()
                .any(|part| matches!(part, Part::Text(text) if text.starts_with("ok: ")))
    })
}

async fn worker_of(daemon: &Daemon, bot: BotId) -> SessionId {
    match daemon
        .request(BotsRequest::CreateWorker {
            bot,
            name: "builder".to_owned(),
            cwd: None,
            command: vec!["sh".to_owned()],
        })
        .await
    {
        BotsResponse::Worker(info) => info.id,
        other => panic!("expected Worker, got {other:?}"),
    }
}

#[tokio::test]
async fn peer_agent_messages_never_notify_the_owner() {
    let dir = scratch("peer");
    let (daemon, host) = open(&dir).await;
    let receiver = daemon.create_bot("Receiver").await;
    let sender = daemon.create_bot("Sender").await;
    let mut client = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut client).await;

    let accepted = daemon
        .request(BotsRequest::ReceivePeerMessage {
            bot: receiver,
            from_place: "mac".to_owned(),
            from_bot: sender,
            from_name: "Sender".to_owned(),
            from_avatar: None,
            message: "deploy check".to_owned(),
        })
        .await;
    assert_eq!(accepted, BotsResponse::Accepted);

    let seen = until_replied(&mut events, receiver).await;
    assert!(replied(&daemon, receiver).await);
    assert_eq!(notifications(&seen), Vec::new());
    assert_eq!(host.notified(), Vec::new());

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn worker_reports_notify_the_owner_with_the_agent_reply() {
    let dir = scratch("worker");
    let (daemon, host) = open(&dir).await;
    let bot = daemon.create_bot("Lead").await;
    let session = worker_of(&daemon, bot).await;
    let mut client = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut client).await;

    let accepted = daemon
        .request(BotsRequest::Report {
            bot,
            session,
            message: "PR 12 is ready".to_owned(),
        })
        .await;
    assert_eq!(accepted, BotsResponse::Accepted);

    let seen = until_replied(&mut events, bot).await;
    let sent = notifications(&seen);
    assert_eq!(sent.len(), 1, "{seen:?}");
    assert_eq!(sent[0].0, bot);
    assert!(
        matches!(&sent[0].1, BotNotificationKind::Finished { snippet: Some(text) } if text.starts_with("ok: ")),
        "{sent:?}"
    );
    assert_eq!(host.notified().len(), 1);

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn owner_messages_still_notify_the_owner() {
    let dir = scratch("owner");
    let (daemon, host) = open(&dir).await;
    let bot = daemon.create_bot("Lead").await;
    let mut client = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut client).await;

    let mut sender = Client::connect_unix(&daemon.socket).await.unwrap();
    let (accepted, _stream) = sender
        .request_stream::<Bots>(BotsRequest::Send {
            bot,
            text: "ship it".to_owned(),
            images: Vec::new(),
            videos: Vec::new(),
            files: Vec::new(),
            reply_to: None,
        })
        .await
        .unwrap();
    assert_eq!(accepted, BotsResponse::Accepted);

    let seen = until_replied(&mut events, bot).await;
    assert_eq!(
        notifications(&seen),
        vec![(
            bot,
            BotNotificationKind::Finished {
                snippet: Some("ok: ship it".to_owned()),
            }
        )]
    );
    assert_eq!(host.notified().len(), 1);

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(&dir);
}

fn silenced(name: &str) -> BotSpec {
    BotSpec {
        notifications: false,
        ..bot_spec(name)
    }
}

async fn send(daemon: &Daemon, bot: BotId, text: &str) -> Client {
    let mut sender = Client::connect_unix(&daemon.socket).await.unwrap();
    let (accepted, _stream) = sender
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
    assert_eq!(accepted, BotsResponse::Accepted);
    sender
}

#[tokio::test]
async fn an_agent_with_notifications_off_never_notifies_or_pushes() {
    let dir = scratch("silenced");
    let (daemon, host) = open(&dir).await;
    let BotsResponse::Bot(created) = daemon.request(BotsRequest::Create(silenced("Quiet"))).await
    else {
        panic!("expected Bot");
    };
    let bot = created.id;
    let mut client = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut client).await;

    let _sender = send(&daemon, bot, "ship it").await;
    let seen = until_replied(&mut events, bot).await;

    assert!(replied(&daemon, bot).await);
    assert_eq!(notifications(&seen), Vec::new());
    assert_eq!(host.notified(), Vec::new());

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn turning_notifications_off_while_a_turn_runs_silences_that_turn() {
    let dir = scratch("midturn");
    let (daemon, host) = open(&dir).await;
    let BotsResponse::Bot(created) = daemon
        .request(BotsRequest::Create(BotSpec {
            provider: "flagged".to_owned(),
            ..bot_spec("Lead")
        }))
        .await
    else {
        panic!("expected Bot");
    };
    let bot = created.id;
    let mut client = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut client).await;

    let outcome = daemon
        .act(
            bot,
            Action::ToolCall {
                name: "manage_bot".to_owned(),
                input: json!({ "action": "update", "notifications": false }).to_string(),
            },
        )
        .await;
    assert!(matches!(outcome, Outcome::Text(_)), "{outcome:?}");
    let seen = until_replied(&mut events, bot).await;

    assert!(replied(&daemon, bot).await);
    assert_eq!(notifications(&seen), Vec::new());
    assert_eq!(host.notified(), Vec::new());

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(&dir);
}
