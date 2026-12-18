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
use mango_protocol::bots::{
    Action, BotEvent, BotId, Bots, BotsRequest, BotsResponse, ChatMessage, Outcome, Part,
};
use support::{Daemon, FakeAgent, FakeHost};

const IDLE: Duration = Duration::from_millis(300);

async fn start(label: &str, turn_idle_timeout: Duration) -> (PathBuf, Daemon) {
    let dir = std::env::temp_dir().join(format!("mango-bots-idle-{label}-{}", std::process::id()));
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
            turn_idle_timeout,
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
async fn a_turn_that_keeps_updating_outlives_the_idle_timeout() {
    let (dir, daemon) = start("active", IDLE).await;
    let bot = daemon.create_bot("Busy").await;

    let ended = turn(&daemon, bot, "chatter").await;

    assert_eq!(ended, BotEvent::Finished);
    let text = last_text(&history(&daemon, bot).await);
    assert!(text.ends_with("ok: chatter"), "{text}");
    assert!(!text.contains("inactivity"), "{text}");
    daemon.stop().await;
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_turn_that_goes_silent_is_stopped_with_an_inactivity_error() {
    let (dir, daemon) = start("hung", IDLE).await;
    let bot = daemon.create_bot("Stuck").await;

    let ended = turn(&daemon, bot, "hang").await;

    assert_eq!(
        ended,
        BotEvent::Failed("stopped after 300 milliseconds of inactivity".to_owned())
    );
    let text = last_text(&history(&daemon, bot).await);
    assert!(
        text.ends_with("[stopped after 300 milliseconds of inactivity]"),
        "{text}"
    );
    daemon.stop().await;
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn a_zero_idle_timeout_never_stops_a_silent_turn() {
    let (dir, daemon) = start("disabled", Duration::ZERO).await;
    let bot = daemon.create_bot("Quiet").await;

    let ended = turn(&daemon, bot, "silent").await;

    assert_eq!(ended, BotEvent::Finished);
    let text = last_text(&history(&daemon, bot).await);
    assert_eq!(text, "ok: silent");
    daemon.stop().await;
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn bot_tool_calls_keep_a_silent_turn_alive() {
    let (dir, daemon) = start("tools", IDLE).await;
    let bot = daemon.create_bot("Caller").await;
    let socket = daemon.socket.clone();
    let running = tokio::spawn(async move {
        let mut client = Client::connect_unix(&socket).await.unwrap();
        let (_, mut events) = client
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
        loop {
            let event = events.next().await.unwrap().unwrap();
            if matches!(event, BotEvent::Finished | BotEvent::Failed(_)) {
                return event;
            }
        }
    });
    daemon.agent.wait_commands(1).await;
    let key = daemon.agent.key(bot).await;

    for _ in 0..12 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        let acted = daemon
            .request(BotsRequest::Act {
                key: key.clone(),
                action: Action::Agents,
            })
            .await;
        assert!(
            matches!(acted, BotsResponse::Acted(Outcome::Text(_))),
            "{acted:?}"
        );
    }
    daemon.agent.release();

    assert_eq!(running.await.unwrap(), BotEvent::Finished);
    daemon.stop().await;
    std::fs::remove_dir_all(dir).unwrap();
}
