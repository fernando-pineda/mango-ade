mod support;

use std::fs::DirBuilder;
use std::os::unix::fs::DirBuilderExt;
use std::path::PathBuf;
use std::time::Duration;

use mango_bots::{
    BotsConfig, BotsService, DEFAULT_COMPACT_AFTER, DEFAULT_COMPACT_MIN_MESSAGES,
    DEFAULT_MAX_WORKERS,
};
use mango_client::Client;
use mango_protocol::bots::{BotEvent, BotId, Bots, BotsRequest, BotsResponse, ChatMessage, Part};
use support::{Daemon, FakeAgent, FakeHost};

async fn start(label: &str) -> (PathBuf, Daemon) {
    let dir = std::env::temp_dir().join(format!("mango-bots-stop-{label}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&dir)
        .unwrap();
    let socket = dir.join("mango.sock");
    let agent = FakeAgent::install(&dir);
    let bots = BotsService::open(
        BotsConfig {
            state_dir: dir.join("bots"),
            providers_file: agent.providers_file(),
            mango_program: agent.mango_program(),
            daemon_socket: socket.clone(),
            task_poll_interval: Some(Duration::from_secs(3600)),
            compact_after: DEFAULT_COMPACT_AFTER,
            compact_min_messages: DEFAULT_COMPACT_MIN_MESSAGES,
            turn_idle_timeout: Duration::ZERO,
            side_reply_timeout: Duration::ZERO,
            max_workers: DEFAULT_MAX_WORKERS,
        },
        FakeHost::new("local"),
    )
    .unwrap();
    (dir.clone(), Daemon::start(socket, None, bots, agent).await)
}

async fn turn(daemon: &Daemon, bot: BotId, text: &str) -> BotEvent {
    let mut client = Client::connect_unix(&daemon.socket).await.unwrap();
    let (response, mut events) = client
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
    assert_eq!(response, BotsResponse::Accepted);
    tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let event = events.next().await.unwrap().unwrap();
            if matches!(event, BotEvent::Finished | BotEvent::Failed(_)) {
                return event;
            }
        }
    })
    .await
    .expect("the turn never ended")
}

async fn history(daemon: &Daemon, bot: BotId) -> Vec<ChatMessage> {
    match daemon.request(BotsRequest::History(bot)).await {
        BotsResponse::History { messages, .. } => messages,
        other => panic!("expected History, got {other:?}"),
    }
}

fn last_text(messages: &[ChatMessage]) -> String {
    messages
        .last()
        .unwrap()
        .parts
        .iter()
        .filter_map(|part| match part {
            Part::Text(text) => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

#[tokio::test]
async fn a_premature_stop_reason_fails_the_turn_instead_of_finishing_it() {
    for (command, reason) in [
        ("refuse", "the model refused to continue"),
        (
            "max-requests",
            "it reached its limit of model requests for one turn",
        ),
        ("self-cancel", "it cancelled the turn on its own"),
    ] {
        let (dir, daemon) = start(command).await;
        let bot = daemon.create_bot("Promiser").await;

        let ended = turn(&daemon, bot, command).await;

        let message = format!("the agent ended the turn early: {reason}");
        assert_eq!(ended, BotEvent::Failed(message.clone()), "{command}");
        let text = last_text(&history(&daemon, bot).await);
        assert!(text.starts_with("I will check that."), "{text}");
        assert!(text.ends_with(&format!("[{message}]")), "{text}");

        assert_eq!(turn(&daemon, bot, "again").await, BotEvent::Finished);
        daemon.stop().await;
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[tokio::test]
async fn a_normal_end_of_turn_still_finishes() {
    let (dir, daemon) = start("normal").await;
    let bot = daemon.create_bot("Doer").await;

    assert_eq!(turn(&daemon, bot, "hello").await, BotEvent::Finished);
    assert_eq!(last_text(&history(&daemon, bot).await), "ok: hello");
    daemon.stop().await;
    std::fs::remove_dir_all(dir).unwrap();
}
