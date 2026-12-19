mod support;

use std::fs::DirBuilder;
use std::os::unix::fs::DirBuilderExt;
use std::path::PathBuf;
use std::time::Duration;

use mango_bots::{
    BotsConfig, BotsService, DEFAULT_COMPACT_AFTER, DEFAULT_COMPACT_MIN_MESSAGES,
    DEFAULT_MAX_WORKERS, DEFAULT_TURN_IDLE_TIMEOUT,
};
use mango_client::Client;
use mango_protocol::bots::{
    BotEvent, BotId, BotSpec, Bots, BotsError, BotsRequest, BotsResponse, SessionOptions,
};
use serde_json::{Value, json};
use support::{Daemon, FakeAgent, FakeHost, bot_spec};

async fn start(label: &str) -> (PathBuf, Daemon) {
    let dir = std::env::temp_dir().join(format!("mango-bots-args-{label}-{}", std::process::id()));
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
            turn_idle_timeout: DEFAULT_TURN_IDLE_TIMEOUT,
            max_workers: DEFAULT_MAX_WORKERS,
        },
        FakeHost::new("local"),
    )
    .unwrap();
    (dir, Daemon::start(socket, None, bots, agent).await)
}

fn spec(provider: &str, extra_args: &str) -> BotSpec {
    BotSpec {
        provider: provider.to_owned(),
        extra_args: extra_args.to_owned(),
        orchestrate: true,
        notifications: true,
        ..bot_spec("Args")
    }
}

async fn create(daemon: &Daemon, spec: BotSpec) -> BotId {
    match daemon.request(BotsRequest::Create(spec)).await {
        BotsResponse::Bot(bot) => bot.id,
        other => panic!("expected Bot, got {other:?}"),
    }
}

async fn turn(daemon: &Daemon, bot: BotId) {
    let mut client = Client::connect_unix(&daemon.socket).await.unwrap();
    let (response, mut events) = client
        .request_stream::<Bots>(BotsRequest::Send {
            bot,
            text: "ping".to_owned(),
            images: Vec::new(),
            videos: Vec::new(),
            files: Vec::new(),
            reply_to: None,
        })
        .await
        .unwrap();
    assert_eq!(response, BotsResponse::Accepted);
    while let Some(event) = events.next().await {
        match event.unwrap() {
            BotEvent::Finished => return,
            BotEvent::Failed(error) => panic!("the turn failed: {error}"),
            _ => {}
        }
    }
    panic!("the turn never finished");
}

async fn options(daemon: &Daemon, bot: BotId) -> SessionOptions {
    match daemon.request(BotsRequest::SessionOptions(bot)).await {
        BotsResponse::SessionOptions(options) => options,
        other => panic!("expected SessionOptions, got {other:?}"),
    }
}

fn probes(daemon: &Daemon) -> Vec<Value> {
    daemon
        .agent
        .sessions()
        .into_iter()
        .filter(|session| session["cwd"].as_str().unwrap().ends_with("/probe"))
        .collect()
}

#[tokio::test]
async fn flags_reach_a_provider_with_a_flag_mapping_as_session_options_and_not_as_argv() {
    let (dir, daemon) = start("mapped").await;
    let bot = create(
        &daemon,
        spec(
            "flagged",
            "--settings /a/zai.json --model glm-5.3-flash --effort max --add-dir /x /y --verbose",
        ),
    )
    .await;
    turn(&daemon, bot).await;
    let session = daemon.agent.sessions().pop().unwrap();
    assert_eq!(session["argv"], json!([]));
    assert_eq!(
        session["meta"],
        json!({ "agent": { "options": {
            "settings": "/a/zai.json",
            "model": "glm-5.3-flash",
            "effort": "max",
            "additionalDirectories": ["/x", "/y"],
            "extraArgs": { "verbose": null },
        } } })
    );
    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn a_provider_without_a_flag_mapping_still_gets_the_flags_in_argv() {
    let (dir, daemon) = start("argv").await;
    let bot = create(&daemon, spec("fake", "--model glm-5 --verbose")).await;
    turn(&daemon, bot).await;
    let session = daemon.agent.sessions().pop().unwrap();
    assert_eq!(session["argv"], json!(["--model", "glm-5", "--verbose"]));
    assert_eq!(session["meta"], Value::Null);
    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn probes_carry_the_flags_but_the_lockdown_wins_and_each_flag_set_has_its_own_probe() {
    let (dir, daemon) = start("probe").await;
    let tools = "--tools default --allowed-tools Bash --verbose";
    let plain = create(&daemon, spec("flagged", "")).await;
    let flagged = create(&daemon, spec("flagged", &format!("--model m2 {tools}"))).await;
    let same = create(&daemon, spec("flagged", &format!("--model m2 {tools}"))).await;

    options(&daemon, plain).await;
    assert_eq!(probes(&daemon).len(), 1);
    options(&daemon, flagged).await;
    assert_eq!(probes(&daemon).len(), 2);
    options(&daemon, same).await;
    options(&daemon, flagged).await;
    assert_eq!(probes(&daemon).len(), 2);

    assert_eq!(
        probes(&daemon)[0]["meta"],
        json!({ "agent": { "options": { "tools": [], "allowedTools": ["mcp__mango"] } } })
    );
    assert_eq!(
        probes(&daemon)[1]["meta"],
        json!({ "agent": { "options": {
            "tools": [],
            "allowedTools": ["mcp__mango"],
            "model": "m2",
        } } })
    );
    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn changing_the_flags_drops_the_saved_model_and_a_bad_flag_is_refused() {
    let (dir, daemon) = start("update").await;
    let bot = create(&daemon, spec("flagged", "--model m1")).await;
    assert_eq!(
        daemon
            .request(BotsRequest::SetModel {
                bot,
                model: "m2".to_owned(),
            })
            .await,
        BotsResponse::SessionOptions(SessionOptions {
            model: Some("m2".to_owned()),
            ..options(&daemon, bot).await
        })
    );
    assert_eq!(options(&daemon, bot).await.model.as_deref(), Some("m2"));

    assert!(matches!(
        daemon
            .request(BotsRequest::Update {
                bot,
                spec: spec("flagged", "--model m1 --effort"),
            })
            .await,
        BotsResponse::Error(BotsError::Refused(reason)) if reason.contains("--effort needs a value")
    ));
    assert_eq!(options(&daemon, bot).await.model.as_deref(), Some("m2"));

    for extra_args in ["--model m1", "--model m1 --verbose"] {
        let expected = if extra_args == "--model m1" {
            "m2"
        } else {
            "m1"
        };
        assert!(matches!(
            daemon
                .request(BotsRequest::Update {
                    bot,
                    spec: spec("flagged", extra_args),
                })
                .await,
            BotsResponse::Bot(_)
        ));
        assert_eq!(
            options(&daemon, bot).await.model.as_deref(),
            Some(expected),
            "{extra_args}"
        );
    }
    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}
