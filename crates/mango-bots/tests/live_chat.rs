mod support;

use std::fs::DirBuilder;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

use mango_bots::{
    BotsConfig, BotsService, DEFAULT_COMPACT_MIN_MESSAGES, DEFAULT_MAX_WORKERS, DEFAULT_REFRESH,
};
use mango_client::{Client, Events};
use mango_protocol::bots::{
    BotEvent, BotFile, BotId, Bots, BotsRequest, BotsResponse, ChatMessage, Part, QueuedMessage,
    Role,
};
use support::{Daemon, FakeAgent, FakeHost, bot_spec};

fn scratch(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("mango-bots-live-{label}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&dir)
        .unwrap();
    dir
}

async fn open(dir: &Path) -> Daemon {
    let socket = dir.join("mango.sock");
    let agent = FakeAgent::install(dir);
    let bots = BotsService::open(
        BotsConfig {
            state_dir: dir.join("bots"),
            providers_file: agent.providers_file(),
            mango_program: agent.mango_program(),
            daemon_socket: socket.clone(),
            task_poll_interval: Some(Duration::from_secs(3600)),
            compact_after: Duration::from_secs(3600),
            compact_min_messages: DEFAULT_COMPACT_MIN_MESSAGES,
            max_workers: DEFAULT_MAX_WORKERS,
            refresh: DEFAULT_REFRESH,
        },
        FakeHost::new("local"),
    )
    .unwrap();
    Daemon::start(socket, None, bots, agent).await
}

async fn watch(client: &mut Client) -> Events<'_, Bots> {
    let (accepted, events) = client
        .request_stream::<Bots>(BotsRequest::Watch)
        .await
        .unwrap();
    assert_eq!(accepted, BotsResponse::Accepted);
    events
}

async fn until_idle(events: &mut Events<'_, Bots>, bot: BotId) -> Vec<BotEvent> {
    tokio::time::timeout(Duration::from_secs(20), async {
        let mut seen = Vec::new();
        loop {
            let event = events.next().await.unwrap().unwrap();
            let idle = event
                == BotEvent::Turn {
                    bot,
                    replying: false,
                };
            seen.push(event);
            if idle {
                return seen;
            }
        }
    })
    .await
    .expect("the bot never went idle")
}

fn send(daemon: &Daemon, bot: BotId, text: &str) -> tokio::task::JoinHandle<()> {
    let socket = daemon.socket.clone();
    let text = text.to_owned();
    tokio::spawn(async move {
        let mut client = Client::connect_unix(&socket).await.unwrap();
        let (response, mut events) = client
            .request_stream::<Bots>(BotsRequest::Send {
                bot,
                text,
                images: Vec::new(),
                videos: Vec::new(),
                files: Vec::new(),
            })
            .await
            .unwrap();
        assert_eq!(response, BotsResponse::Accepted);
        while let Some(event) = events.next().await {
            if matches!(event.unwrap(), BotEvent::Finished | BotEvent::Failed(_)) {
                break;
            }
        }
    })
}

fn queue(bot: BotId, text: &str) -> BotsRequest {
    BotsRequest::Queue {
        bot,
        text: text.to_owned(),
        images: Vec::new(),
        videos: Vec::new(),
        files: Vec::new(),
    }
}

async fn history(daemon: &Daemon, bot: BotId) -> (Vec<ChatMessage>, Vec<QueuedMessage>) {
    match daemon.request(BotsRequest::History(bot)).await {
        BotsResponse::History {
            messages, queue, ..
        } => (messages, queue),
        other => panic!("expected History, got {other:?}"),
    }
}

fn texts(messages: &[ChatMessage]) -> Vec<(Role, String)> {
    messages
        .iter()
        .map(|message| {
            let text = message
                .parts
                .iter()
                .filter_map(|part| match part {
                    Part::Text(text) => Some(text.as_str()),
                    _ => None,
                })
                .collect::<String>();
            (message.role.clone(), text)
        })
        .collect()
}

fn owner(text: &str) -> (Role, String) {
    (Role::User, text.to_owned())
}

fn reply(text: &str) -> (Role, String) {
    (Role::Bot, format!("ok: {text}"))
}

#[tokio::test]
async fn every_watcher_sees_the_owner_message_the_settled_reply_and_the_turn_state() {
    let dir = scratch("sync");
    let daemon = open(&dir).await;
    let bot = daemon.create_bot("Synced").await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    send(&daemon, bot, "from the desktop").await.unwrap();
    let seen = until_idle(&mut events, bot).await;
    let (stored, _) = history(&daemon, bot).await;
    assert_eq!(
        seen,
        vec![
            BotEvent::Turn {
                bot,
                replying: true,
            },
            BotEvent::Message {
                bot,
                message: stored[0].clone(),
            },
            BotEvent::Message {
                bot,
                message: stored[1].clone(),
            },
            BotEvent::Turn {
                bot,
                replying: false,
            },
        ]
    );
    assert_eq!(
        texts(&stored),
        [owner("from the desktop"), reply("from the desktop")]
    );

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn queued_messages_wait_in_order_can_be_removed_and_run_after_the_turn() {
    let dir = scratch("queue");
    let daemon = open(&dir).await;
    let bot = daemon.create_bot("Queued").await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    let held = send(&daemon, bot, "hold");
    daemon.agent.wait_commands(1).await;
    for text in ["first", "second", "third"] {
        assert_eq!(
            daemon.request(queue(bot, text)).await,
            BotsResponse::Accepted
        );
    }
    let (_, queued) = history(&daemon, bot).await;
    let waiting: Vec<&str> = queued.iter().map(|queued| queued.text.as_str()).collect();
    assert_eq!(waiting, ["first", "second", "third"]);
    assert_eq!(
        daemon
            .request(BotsRequest::Unqueue {
                bot,
                id: queued[1].id,
            })
            .await,
        BotsResponse::Accepted
    );
    assert!(matches!(
        daemon
            .request(BotsRequest::Unqueue {
                bot,
                id: queued[1].id,
            })
            .await,
        BotsResponse::Error(_)
    ));
    daemon.agent.release();
    held.await.unwrap();
    let seen = until_idle(&mut events, bot).await;

    assert_eq!(daemon.agent.commands(), ["hold", "first", "third"]);
    let (stored, left) = history(&daemon, bot).await;
    assert!(left.is_empty());
    assert_eq!(
        texts(&stored),
        [
            owner("hold"),
            reply("hold"),
            owner("first"),
            reply("first"),
            owner("third"),
            reply("third"),
        ]
    );
    let queues: Vec<Vec<String>> = seen
        .iter()
        .filter_map(|event| match event {
            BotEvent::Queue { queue, .. } => {
                Some(queue.iter().map(|queued| queued.text.clone()).collect())
            }
            _ => None,
        })
        .collect();
    assert_eq!(
        queues,
        [
            vec!["first"],
            vec!["first", "second"],
            vec!["first", "second", "third"],
            vec!["first", "third"],
            vec!["third"],
            vec![],
        ]
    );
    let turns = seen
        .iter()
        .filter(|event| matches!(event, BotEvent::Turn { .. }))
        .count();
    assert_eq!(turns, 2, "chained turns keep the bot replying: {seen:?}");

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn steering_interrupts_the_turn_and_runs_before_the_queue() {
    let dir = scratch("steer");
    let daemon = open(&dir).await;
    let bot = daemon.create_bot("Steered").await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    let held = send(&daemon, bot, "hold");
    daemon.agent.wait_commands(1).await;
    assert_eq!(
        daemon.request(queue(bot, "later")).await,
        BotsResponse::Accepted
    );
    assert_eq!(
        daemon
            .request(BotsRequest::Steer {
                bot,
                text: "instead".to_owned(),
                images: Vec::new(),
                videos: Vec::new(),
                files: Vec::new(),
            })
            .await,
        BotsResponse::Accepted
    );
    daemon.agent.release();
    held.await.unwrap();
    until_idle(&mut events, bot).await;

    assert_eq!(daemon.agent.commands(), ["hold", "instead", "later"]);
    let prompts = daemon.agent.prompts();
    assert!(prompts[1].contains("<mango-steer>"), "{}", prompts[1]);
    assert!(!prompts[2].contains("<mango-steer>"), "{}", prompts[2]);
    let (stored, _) = history(&daemon, bot).await;
    assert_eq!(
        texts(&stored),
        [
            owner("hold"),
            reply("hold"),
            owner("instead"),
            reply("instead"),
            owner("later"),
            reply("later"),
        ]
    );

    let held = send(&daemon, bot, "hold");
    daemon.agent.wait_commands(4).await;
    assert_eq!(
        daemon.request(queue(bot, "promoted")).await,
        BotsResponse::Accepted
    );
    let (_, queued) = history(&daemon, bot).await;
    assert_eq!(
        daemon
            .request(BotsRequest::SteerQueued {
                bot,
                id: queued[0].id,
            })
            .await,
        BotsResponse::Accepted
    );
    daemon.agent.release();
    held.await.unwrap();
    until_idle(&mut events, bot).await;
    assert_eq!(daemon.agent.commands()[3..], ["hold", "promoted"]);
    assert!(daemon.agent.prompts()[4].contains("<mango-steer>"));
    assert!(history(&daemon, bot).await.1.is_empty());

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn stopping_a_turn_pauses_the_queue_and_new_messages_wait_behind_it() {
    let dir = scratch("pause");
    let daemon = open(&dir).await;
    let bot = daemon.create_bot("Paused").await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    let held = send(&daemon, bot, "hold");
    daemon.agent.wait_commands(1).await;
    assert_eq!(
        daemon.request(queue(bot, "waiting")).await,
        BotsResponse::Accepted
    );
    let stop = daemon.request(BotsRequest::Stop(bot));
    daemon.agent.release();
    assert_eq!(stop.await, BotsResponse::Accepted);
    held.await.unwrap();
    until_idle(&mut events, bot).await;
    assert_eq!(daemon.agent.commands(), ["hold"]);
    let queued: Vec<String> = history(&daemon, bot)
        .await
        .1
        .into_iter()
        .map(|queued| queued.text)
        .collect();
    assert_eq!(queued, ["waiting"]);

    assert_eq!(
        daemon.request(queue(bot, "next")).await,
        BotsResponse::Accepted
    );
    until_idle(&mut events, bot).await;
    assert_eq!(daemon.agent.commands(), ["hold", "waiting", "next"]);

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn a_mango_update_starts_every_chat_on_a_fresh_session_once() {
    let dir = scratch("update");
    let daemon = open(&dir).await;
    let bot = daemon.create_bot("Updated").await;
    let empty = daemon.create_bot("Empty").await;
    send(&daemon, bot, "before the update").await.unwrap();
    daemon.stop().await;

    let database = rusqlite::Connection::open(dir.join("bots").join("bots.sqlite3")).unwrap();
    database
        .execute(
            "UPDATE meta SET value = '0.0.1' WHERE key = 'mango_version'",
            [],
        )
        .unwrap();
    drop(database);

    let daemon = open(&dir).await;
    let (stored, _) = history(&daemon, bot).await;
    assert_eq!(stored.len(), 1);
    let boundary = &stored[0];
    assert_eq!(boundary.role, Role::Compaction);
    let Part::Text(summary) = &boundary.parts[0] else {
        panic!("expected a text boundary, got {boundary:?}");
    };
    assert!(
        summary.starts_with(&format!(
            "Fresh session after the Mango {} update: Owner: before the update",
            env!("CARGO_PKG_VERSION")
        )),
        "{summary}"
    );
    assert!(history(&daemon, empty).await.0.is_empty());
    send(&daemon, bot, "after").await.unwrap();
    let woke = daemon.agent.prompts().last().unwrap().clone();
    assert!(woke.contains("<mango-wake-up>"), "{woke}");
    assert!(
        woke.contains("Previous conversation summary: Fresh session"),
        "{woke}"
    );
    assert!(!woke.contains("Owner: before the update\nBot:"), "{woke}");
    daemon.stop().await;

    let daemon = open(&dir).await;
    let boundaries = history(&daemon, bot)
        .await
        .0
        .iter()
        .filter(|message| message.role == Role::Compaction)
        .count();
    assert_eq!(boundaries, 1);
    send(&daemon, bot, "on the new instructions").await.unwrap();
    daemon.stop().await;

    let database = rusqlite::Connection::open(dir.join("bots").join("bots.sqlite3")).unwrap();
    database
        .execute(
            "UPDATE meta SET value = 'stale' WHERE key = 'mango_instructions_digest'",
            [],
        )
        .unwrap();
    drop(database);
    let daemon = open(&dir).await;
    let roles: Vec<Role> = history(&daemon, bot)
        .await
        .0
        .into_iter()
        .map(|message| message.role)
        .collect();
    assert_eq!(roles, [Role::Compaction]);
    daemon.stop().await;
    let database = rusqlite::Connection::open(dir.join("bots").join("bots.sqlite3")).unwrap();
    let stored: Vec<i64> = database
        .prepare("SELECT role FROM messages WHERE bot = ?1 ORDER BY id")
        .unwrap()
        .query_map([bot.0], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(stored.iter().filter(|role| **role == 3).count(), 2);
    assert!(stored.len() > 2, "{stored:?}");
    drop(database);
    let _ = std::fs::remove_dir_all(dir);
}

fn waiting(queue: &[QueuedMessage]) -> Vec<&str> {
    queue.iter().map(|queued| queued.text.as_str()).collect()
}

fn steer(bot: BotId, text: &str) -> BotsRequest {
    BotsRequest::Steer {
        bot,
        text: text.to_owned(),
        images: Vec::new(),
        videos: Vec::new(),
        files: Vec::new(),
    }
}

#[tokio::test]
async fn a_failed_turn_pauses_the_queue_until_the_owner_queues_again() {
    let dir = scratch("failed");
    let daemon = open(&dir).await;
    let bot = daemon.create_bot("Failing").await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    let held = send(&daemon, bot, "hold");
    daemon.agent.wait_commands(1).await;
    for text in ["fail", "after"] {
        assert_eq!(
            daemon.request(queue(bot, text)).await,
            BotsResponse::Accepted
        );
    }
    daemon.agent.release();
    held.await.unwrap();
    until_idle(&mut events, bot).await;
    assert_eq!(daemon.agent.commands(), ["hold", "fail"]);
    assert_eq!(waiting(&history(&daemon, bot).await.1), ["after"]);

    assert_eq!(
        daemon.request(queue(bot, "again")).await,
        BotsResponse::Accepted
    );
    until_idle(&mut events, bot).await;
    assert_eq!(daemon.agent.commands(), ["hold", "fail", "after", "again"]);

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn a_steer_waiting_on_a_stopped_or_discarded_turn_goes_back_to_the_queue() {
    let dir = scratch("requeue");
    let daemon = open(&dir).await;
    let bot = daemon.create_bot("Requeued").await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    let held = send(&daemon, bot, "hold");
    daemon.agent.wait_commands(1).await;
    assert_eq!(
        daemon.request(steer(bot, "redirect")).await,
        BotsResponse::Accepted
    );
    let stop = daemon.request(BotsRequest::Stop(bot));
    daemon.agent.release();
    assert_eq!(stop.await, BotsResponse::Accepted);
    held.await.unwrap();
    until_idle(&mut events, bot).await;
    assert_eq!(daemon.agent.commands(), ["hold"]);
    assert_eq!(waiting(&history(&daemon, bot).await.1), ["redirect"]);

    let held = send(&daemon, bot, "hold");
    daemon.agent.wait_commands(2).await;
    assert_eq!(
        daemon.request(steer(bot, "second")).await,
        BotsResponse::Accepted
    );
    assert!(matches!(
        daemon
            .request(BotsRequest::Update {
                bot,
                spec: bot_spec("Requeued"),
            })
            .await,
        BotsResponse::Bot(_)
    ));
    daemon.agent.release();
    held.await.unwrap();
    until_idle(&mut events, bot).await;
    assert_eq!(daemon.agent.commands(), ["hold", "hold"]);
    assert_eq!(
        waiting(&history(&daemon, bot).await.1),
        ["second", "redirect"]
    );

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn removing_a_queued_message_deletes_its_stored_attachments() {
    let dir = scratch("attachments");
    let daemon = open(&dir).await;
    let bot = daemon.create_bot("Attached").await;
    let held = send(&daemon, bot, "hold");
    daemon.agent.wait_commands(1).await;
    assert_eq!(
        daemon
            .request(BotsRequest::Queue {
                bot,
                text: String::new(),
                images: Vec::new(),
                videos: Vec::new(),
                files: vec![BotFile {
                    mime_type: "text/plain".to_owned(),
                    name: Some("notes.txt".to_owned()),
                    data: b"queued notes".to_vec(),
                }],
            })
            .await,
        BotsResponse::Accepted
    );
    let attachments = dir
        .join("bots")
        .join("workspace")
        .join(bot.0.to_string())
        .join("attachments");
    let stored = || std::fs::read_dir(&attachments).map_or(0, |entries| entries.count());
    assert_eq!(stored(), 1);
    let queued = history(&daemon, bot).await.1;
    assert_eq!(queued[0].attachments, ["notes.txt"]);
    assert_eq!(
        daemon
            .request(BotsRequest::Unqueue {
                bot,
                id: queued[0].id,
            })
            .await,
        BotsResponse::Accepted
    );
    assert_eq!(stored(), 0);
    daemon.agent.release();
    held.await.unwrap();

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn a_new_watcher_starts_from_the_running_turn_and_the_queue() {
    let dir = scratch("snapshot");
    let daemon = open(&dir).await;
    let bot = daemon.create_bot("Snapshot").await;
    let held = send(&daemon, bot, "hold");
    daemon.agent.wait_commands(1).await;
    assert_eq!(
        daemon.request(queue(bot, "next")).await,
        BotsResponse::Accepted
    );

    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;
    assert_eq!(
        events.next().await.unwrap().unwrap(),
        BotEvent::Turn {
            bot,
            replying: true,
        }
    );
    let BotEvent::Queue {
        bot: queued_bot,
        queue,
    } = events.next().await.unwrap().unwrap()
    else {
        panic!("expected the queue snapshot");
    };
    assert_eq!((queued_bot, waiting(&queue)), (bot, vec!["next"]));
    daemon.agent.release();
    held.await.unwrap();
    until_idle(&mut events, bot).await;

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}
