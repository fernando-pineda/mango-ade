mod support;

use std::fs::DirBuilder;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

use mango_bots::{
    BotsConfig, BotsService, DEFAULT_COMPACT_MIN_MESSAGES, DEFAULT_MAX_WORKERS,
    DEFAULT_SIDE_REPLY_TIMEOUT, DEFAULT_TURN_IDLE_TIMEOUT,
};
use mango_client::{Client, Events};
use mango_protocol::bots::{
    BotEvent, BotFile, BotId, Bots, BotsRequest, BotsResponse, ChatMessage, Part, QueuedMessage,
    Role,
};
use support::{Daemon, FakeAgent, FakeHost};

fn scratch(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("mango-bots-side-{label}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&dir)
        .unwrap();
    dir
}

async fn open(dir: &Path, side_reply_timeout: Duration) -> Daemon {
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
            turn_idle_timeout: DEFAULT_TURN_IDLE_TIMEOUT,
            side_reply_timeout,
            max_workers: DEFAULT_MAX_WORKERS,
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

async fn until(
    events: &mut Events<'_, Bots>,
    mut done: impl FnMut(&BotEvent) -> bool,
) -> Vec<BotEvent> {
    tokio::time::timeout(Duration::from_secs(20), async {
        let mut seen = Vec::new();
        loop {
            let event = events.next().await.unwrap().unwrap();
            let finished = done(&event);
            seen.push(event);
            if finished {
                return seen;
            }
        }
    })
    .await
    .expect("the awaited event never came")
}

fn idle(bot: BotId) -> impl Fn(&BotEvent) -> bool {
    move |event| {
        *event
            == BotEvent::Turn {
                bot,
                replying: false,
            }
    }
}

fn replied(bot: BotId, text: &str) -> impl Fn(&BotEvent) -> bool {
    let expected = ok(text);
    move |event| matches!(event, BotEvent::Message { bot: from, message } if *from == bot && texts(std::slice::from_ref(message)) == [expected.clone()])
}

fn side_reply(event: &BotEvent) -> bool {
    matches!(event, BotEvent::Message { message, .. } if message.role == Role::SideReply)
}

fn queued(event: &BotEvent) -> bool {
    matches!(event, BotEvent::Queue { queue, .. } if !queue.is_empty())
}

fn hold(daemon: &Daemon, bot: BotId) -> tokio::task::JoinHandle<()> {
    let socket = daemon.socket.clone();
    tokio::spawn(async move {
        let mut client = Client::connect_unix(&socket).await.unwrap();
        let (response, mut events) = client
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
        reply_to: None,
    }
}

struct History {
    messages: Vec<ChatMessage>,
    replying: bool,
    queue: Vec<String>,
    side: Vec<QueuedMessage>,
}

async fn history(daemon: &Daemon, bot: BotId) -> History {
    match daemon.request(BotsRequest::History(bot)).await {
        BotsResponse::History {
            messages,
            replying,
            queue,
            side,
        } => History {
            messages,
            replying: replying.is_some(),
            queue: queue.into_iter().map(|queued| queued.text).collect(),
            side,
        },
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

fn said(role: Role, text: &str) -> (Role, String) {
    (role, text.to_owned())
}

fn ok(text: &str) -> (Role, String) {
    (Role::Bot, format!("ok: {text}"))
}

fn alive(pid: u64) -> bool {
    Path::new(&format!("/proc/{pid}")).exists()
}

async fn gone(pid: u64) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while alive(pid) {
        assert!(
            tokio::time::Instant::now() < deadline,
            "side session {pid} is still running"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

fn side_pid(daemon: &Daemon, index: usize) -> u64 {
    daemon.agent.side_prompts()[index]["pid"].as_u64().unwrap()
}

#[tokio::test]
async fn a_status_question_is_answered_on_the_side_without_queueing_or_touching_the_turn() {
    let dir = scratch("answer");
    let daemon = open(&dir, DEFAULT_SIDE_REPLY_TIMEOUT).await;
    let bot = daemon.create_bot("Answering").await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    let held = hold(&daemon, bot);
    daemon.agent.wait_commands(1).await;
    assert_eq!(
        daemon
            .request(queue(bot, "side-answer Two files left."))
            .await,
        BotsResponse::Accepted
    );
    let seen = until(&mut events, side_reply).await;
    assert!(
        seen.iter().any(|event| matches!(event, BotEvent::Side { pending, .. } if pending.len() == 1 && pending[0].text == "side-answer Two files left.")),
        "{seen:?}"
    );
    let busy = history(&daemon, bot).await;
    assert!(busy.replying);
    assert!(busy.queue.is_empty());
    assert!(busy.side.is_empty());
    assert_eq!(
        texts(&busy.messages),
        [
            said(Role::User, "hold"),
            said(Role::SideAsk, "side-answer Two files left."),
            said(Role::SideReply, "Two files left."),
        ]
    );
    let side = &daemon.agent.side_prompts()[0];
    let prompt = side["text"].as_str().unwrap();
    assert!(prompt.contains("Request: hold"), "{prompt}");
    assert!(prompt.contains("Owner: hold"), "{prompt}");
    let session = daemon
        .agent
        .sessions()
        .into_iter()
        .find(|session| session["session"] == side["session"])
        .unwrap();
    assert_eq!(session["servers"], 0);
    assert!(
        session["cwd"]
            .as_str()
            .unwrap()
            .ends_with(&format!("/side/{}", bot.0))
    );
    assert!(
        daemon
            .agent
            .choices()
            .iter()
            .any(|choice| choice["pid"] == side["pid"] && choice["modeId"] == "plan")
    );

    daemon.agent.release();
    held.await.unwrap();
    until(&mut events, idle(bot)).await;
    assert_eq!(daemon.agent.commands(), ["hold"]);
    assert_eq!(
        texts(&history(&daemon, bot).await.messages),
        [
            said(Role::User, "hold"),
            said(Role::SideAsk, "side-answer Two files left."),
            said(Role::SideReply, "Two files left."),
            ok("hold"),
        ]
    );
    gone(side_pid(&daemon, 0)).await;

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn a_new_request_is_acknowledged_kept_queued_and_run_with_the_acknowledgement() {
    let dir = scratch("queue");
    let daemon = open(&dir, DEFAULT_SIDE_REPLY_TIMEOUT).await;
    let bot = daemon.create_bot("Queueing").await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    let held = hold(&daemon, bot);
    daemon.agent.wait_commands(1).await;
    daemon.request(queue(bot, "make the hero green")).await;
    let seen = until(&mut events, queued).await;
    let order: Vec<&str> = seen
        .iter()
        .filter_map(|event| match event {
            BotEvent::Message { message, .. } if message.role == Role::SideAsk => Some("ask"),
            BotEvent::Message { message, .. } if message.role == Role::SideReply => Some("reply"),
            BotEvent::Side { pending, .. } if pending.is_empty() => Some("settled"),
            BotEvent::Queue { .. } => Some("queued"),
            _ => None,
        })
        .collect();
    assert_eq!(order, ["ask", "reply", "settled", "queued"]);
    let busy = history(&daemon, bot).await;
    assert_eq!(busy.queue, ["make the hero green"]);
    assert!(busy.replying);

    daemon.agent.release();
    held.await.unwrap();
    until(&mut events, idle(bot)).await;
    assert_eq!(daemon.agent.commands(), ["hold", "make the hero green"]);
    let prompt = daemon.agent.prompts().pop().unwrap();
    assert!(
        prompt.contains("<mango-side-ack>")
            && prompt.contains("On it after this: make the hero green"),
        "{prompt}"
    );
    assert_eq!(
        texts(&history(&daemon, bot).await.messages),
        [
            said(Role::User, "hold"),
            said(Role::SideAsk, "make the hero green"),
            said(Role::SideReply, "On it after this: make the hero green"),
            ok("hold"),
            ok("make the hero green"),
        ]
    );

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn a_message_with_attachments_is_always_queued_even_when_it_reads_as_a_question() {
    let dir = scratch("attachments");
    let daemon = open(&dir, DEFAULT_SIDE_REPLY_TIMEOUT).await;
    let bot = daemon.create_bot("Attached").await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    let held = hold(&daemon, bot);
    daemon.agent.wait_commands(1).await;
    daemon
        .request(BotsRequest::Queue {
            bot,
            text: "side-answer Looks fine.".to_owned(),
            images: Vec::new(),
            videos: Vec::new(),
            files: vec![BotFile {
                mime_type: "text/plain".to_owned(),
                name: Some("notes.txt".to_owned()),
                data: b"notes".to_vec(),
                upload: None,
            }],
            reply_to: None,
        })
        .await;
    until(&mut events, queued).await;
    let prompt = daemon.agent.side_prompts()[0]["text"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(prompt.contains("Attachments: notes.txt"), "{prompt}");
    assert!(prompt.contains("so pick queue"), "{prompt}");
    let busy = history(&daemon, bot).await;
    assert_eq!(busy.queue, ["side-answer Looks fine."]);
    let asked = &busy.messages[1];
    assert_eq!(asked.role, Role::SideAsk);
    assert!(
        asked
            .parts
            .iter()
            .any(|part| matches!(part, Part::File { name: Some(name), .. } if name == "notes.txt"))
    );

    daemon.agent.release();
    held.await.unwrap();
    until(&mut events, idle(bot)).await;
    assert_eq!(daemon.agent.commands().len(), 2);
    assert!(daemon.agent.prompts()[1].contains("side-answer Looks fine."));
    let stored = history(&daemon, bot).await.messages;
    assert_eq!(
        stored
            .iter()
            .filter(|message| message.role == Role::User)
            .count(),
        1
    );

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn a_failing_slow_or_tool_using_side_reply_falls_back_to_the_plain_queue() {
    let dir = scratch("fallback");
    let daemon = open(&dir, Duration::from_millis(700)).await;
    let bot = daemon.create_bot("Fallback").await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    let held = hold(&daemon, bot);
    daemon.agent.wait_commands(1).await;
    for (index, text) in ["side-fail", "side-tool", "side-hold"]
        .into_iter()
        .enumerate()
    {
        daemon.request(queue(bot, text)).await;
        until(
            &mut events,
            |event| matches!(event, BotEvent::Queue { queue, .. } if queue.len() == index + 1),
        )
        .await;
        gone(side_pid(&daemon, index)).await;
    }
    let busy = history(&daemon, bot).await;
    assert_eq!(busy.queue, ["side-fail", "side-tool", "side-hold"]);
    assert!(busy.side.is_empty());
    assert_eq!(texts(&busy.messages), [said(Role::User, "hold")]);

    daemon.agent.release();
    held.await.unwrap();
    until(&mut events, idle(bot)).await;
    assert_eq!(
        daemon.agent.commands(),
        ["hold", "side-fail", "side-tool", "side-hold"]
    );
    let stored = texts(&history(&daemon, bot).await.messages);
    assert_eq!(
        stored,
        [
            said(Role::User, "hold"),
            ok("hold"),
            said(Role::User, "side-fail"),
            ok("side-fail"),
            said(Role::User, "side-tool"),
            ok("side-tool"),
            said(Role::User, "side-hold"),
            ok("side-hold"),
        ]
    );

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn consecutive_side_messages_answer_in_order_on_one_warm_session() {
    let dir = scratch("order");
    let daemon = open(&dir, DEFAULT_SIDE_REPLY_TIMEOUT).await;
    let bot = daemon.create_bot("Ordered").await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    let held = hold(&daemon, bot);
    daemon.agent.wait_commands(1).await;
    for text in [
        "side-answer Halfway.",
        "make the nav blue",
        "side-answer Yes.",
    ] {
        daemon.request(queue(bot, text)).await;
    }
    let mut replies = 0;
    until(&mut events, |event| {
        if side_reply(event) {
            replies += 1;
        }
        replies == 3
    })
    .await;
    let sides = daemon.agent.side_prompts();
    assert_eq!(sides.len(), 3);
    assert!(sides.iter().all(|side| side["pid"] == sides[0]["pid"]));
    let first = sides[0]["text"].as_str().unwrap();
    let third = sides[2]["text"].as_str().unwrap();
    assert!(first.contains("<conversation>"), "{first}");
    assert!(!third.contains("<conversation>"), "{third}");
    assert!(
        third.contains("Queued for after this task: make the nav blue"),
        "{third}"
    );
    let busy = history(&daemon, bot).await;
    assert_eq!(
        texts(&busy.messages),
        [
            said(Role::User, "hold"),
            said(Role::SideAsk, "side-answer Halfway."),
            said(Role::SideReply, "Halfway."),
            said(Role::SideAsk, "make the nav blue"),
            said(Role::SideReply, "On it after this: make the nav blue"),
            said(Role::SideAsk, "side-answer Yes."),
            said(Role::SideReply, "Yes."),
        ]
    );
    assert_eq!(busy.queue, ["make the nav blue"]);

    daemon.agent.release();
    held.await.unwrap();
    until(&mut events, idle(bot)).await;
    assert_eq!(daemon.agent.commands(), ["hold", "make the nav blue"]);
    gone(side_pid(&daemon, 0)).await;

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn stop_steer_clear_and_delete_drop_the_side_session_without_losing_or_answering_the_message()
{
    let dir = scratch("cancel");
    let daemon = open(&dir, DEFAULT_SIDE_REPLY_TIMEOUT).await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    for (index, action) in ["stop", "steer", "clear", "delete"].into_iter().enumerate() {
        let bot = daemon.create_bot(action).await;
        let before = daemon.agent.commands().len();
        let held = hold(&daemon, bot);
        daemon.agent.wait_commands(before + 1).await;
        daemon.request(queue(bot, "side-hold")).await;
        daemon.agent.wait_side(index + 1).await;
        let pid = side_pid(&daemon, index);
        let socket = daemon.socket.clone();
        let request = match action {
            "stop" => BotsRequest::Stop(bot),
            "steer" => BotsRequest::Steer {
                bot,
                text: "instead".to_owned(),
                images: Vec::new(),
                videos: Vec::new(),
                files: Vec::new(),
                reply_to: None,
            },
            "clear" => BotsRequest::Clear(bot),
            _ => BotsRequest::Delete(bot),
        };
        let acted = tokio::spawn(async move {
            Client::connect_unix(&socket)
                .await
                .unwrap()
                .request::<Bots>(request)
                .await
                .unwrap()
        });
        if action != "delete" {
            until(&mut events, |event| {
                matches!(event, BotEvent::Queue { bot: queued, queue } if *queued == bot && queue.iter().any(|item| item.text == "side-hold"))
            })
            .await;
            gone(pid).await;
        }
        daemon.agent.release_side();
        daemon.agent.release();
        assert_eq!(acted.await.unwrap(), BotsResponse::Accepted);
        held.await.unwrap();
        gone(pid).await;
        if action == "delete" {
            assert!(
                !dir.join("bots")
                    .join("side")
                    .join(bot.0.to_string())
                    .exists()
            );
            continue;
        }
        let after = history(&daemon, bot).await;
        assert!(after.side.is_empty());
        assert!(
            after
                .messages
                .iter()
                .all(|message| !matches!(message.role, Role::SideAsk | Role::SideReply)),
            "{action}: {:?}",
            texts(&after.messages)
        );
        match action {
            "stop" => assert_eq!(history(&daemon, bot).await.queue, ["side-hold"]),
            "steer" => {
                until(&mut events, idle(bot)).await;
                assert_eq!(
                    daemon.agent.commands()[daemon.agent.commands().len() - 2..],
                    ["instead", "side-hold"]
                );
            }
            _ => {
                until(&mut events, idle(bot)).await;
                assert_eq!(daemon.agent.commands().last().unwrap(), "side-hold");
            }
        }
        let _ = std::fs::remove_file(dir.join("side-release"));
    }

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn a_turn_that_ends_mid_side_reply_hands_the_message_to_the_main_agent_in_order() {
    let dir = scratch("turn-end");
    let daemon = open(&dir, DEFAULT_SIDE_REPLY_TIMEOUT).await;
    let bot = daemon.create_bot("Ending").await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    let held = hold(&daemon, bot);
    daemon.agent.wait_commands(1).await;
    daemon.request(queue(bot, "side-hold")).await;
    daemon.agent.wait_side(1).await;
    daemon.request(queue(bot, "after it")).await;
    daemon.agent.release();
    held.await.unwrap();
    let seen = until(&mut events, idle(bot)).await;
    assert_eq!(
        seen.iter()
            .filter(|event| matches!(
                event,
                BotEvent::Turn {
                    replying: false,
                    ..
                }
            ))
            .count(),
        1
    );
    assert_eq!(daemon.agent.commands(), ["hold", "side-hold", "after it"]);
    gone(side_pid(&daemon, 0)).await;
    daemon.agent.release_side();
    let after = history(&daemon, bot).await;
    assert!(after.side.is_empty() && after.queue.is_empty());
    assert_eq!(
        texts(&after.messages),
        [
            said(Role::User, "hold"),
            ok("hold"),
            said(Role::User, "side-hold"),
            ok("side-hold"),
            said(Role::User, "after it"),
            ok("after it"),
        ]
    );

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn an_acknowledged_message_after_a_clear_is_stored_again_and_a_fresh_session_sees_it_once() {
    let dir = scratch("fresh");
    let daemon = open(&dir, DEFAULT_SIDE_REPLY_TIMEOUT).await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    let cleared = daemon.create_bot("Cleared").await;
    let held = hold(&daemon, cleared);
    daemon.agent.wait_commands(1).await;
    daemon.request(queue(cleared, "make it red")).await;
    until(&mut events, queued).await;
    daemon.request(BotsRequest::Clear(cleared)).await;
    daemon.agent.release();
    held.await.unwrap();
    until(&mut events, idle(cleared)).await;
    let visible = texts(&history(&daemon, cleared).await.messages);
    assert_eq!(
        visible[visible.len() - 2..],
        [said(Role::User, "make it red"), ok("make it red")]
    );

    let updated = daemon.create_bot("Updated").await;
    let before = daemon.agent.commands().len();
    let held = hold(&daemon, updated);
    daemon.agent.wait_commands(before + 1).await;
    daemon.request(queue(updated, "make it blue")).await;
    until(&mut events, queued).await;
    daemon
        .request(BotsRequest::Update {
            bot: updated,
            spec: support::bot_spec("Updated"),
        })
        .await;
    daemon.agent.release();
    held.await.unwrap();
    until(&mut events, idle(updated)).await;
    daemon.request(queue(updated, "next")).await;
    until(&mut events, idle(updated)).await;
    let prompts = daemon.agent.prompts();
    let fresh = prompts
        .iter()
        .find(|prompt| prompt.ends_with("make it blue") || prompt.contains("\nmake it blue"))
        .unwrap();
    assert!(fresh.contains("<mango-side-ack>"), "{fresh}");
    assert!(!fresh.contains("(while you were busy)"), "{fresh}");
    assert!(!fresh.contains("quick reply while busy"), "{fresh}");
    let stored = texts(&history(&daemon, updated).await.messages);
    assert_eq!(
        stored
            .iter()
            .filter(|(_, text)| text == "make it blue")
            .count(),
        1,
        "{stored:?}"
    );

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn a_provider_without_a_read_only_lockdown_never_answers_on_the_side() {
    let dir = scratch("closed");
    let daemon = open(&dir, DEFAULT_SIDE_REPLY_TIMEOUT).await;
    let bot = daemon.create_bot("Closed").await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;
    daemon.agent.drop_modes();

    let held = hold(&daemon, bot);
    daemon.agent.wait_commands(1).await;
    daemon.request(queue(bot, "side-answer Fine.")).await;
    until(&mut events, queued).await;
    let side = daemon
        .agent
        .sessions()
        .into_iter()
        .find(|session| session["cwd"].as_str().unwrap().ends_with("/side/1"))
        .unwrap();
    gone(side["pid"].as_u64().unwrap()).await;
    assert!(daemon.agent.side_prompts().is_empty());
    let busy = history(&daemon, bot).await;
    assert_eq!(busy.queue, ["side-answer Fine."]);
    assert_eq!(texts(&busy.messages), [said(Role::User, "hold")]);

    daemon.agent.release();
    held.await.unwrap();
    until(&mut events, idle(bot)).await;
    assert_eq!(daemon.agent.commands(), ["hold", "side-answer Fine."]);

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn acknowledged_messages_behind_a_clear_are_stored_again_after_it() {
    let dir = scratch("cleared");
    let daemon = open(&dir, DEFAULT_SIDE_REPLY_TIMEOUT).await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    let busy = daemon.create_bot("Busy").await;
    let held = hold(&daemon, busy);
    daemon.agent.wait_commands(1).await;
    for (count, text) in [(1, "make it red"), (2, "make it round")] {
        daemon.request(queue(busy, text)).await;
        until(
            &mut events,
            |event| matches!(event, BotEvent::Queue { queue, .. } if queue.len() == count),
        )
        .await;
    }
    daemon.request(BotsRequest::Clear(busy)).await;
    daemon.agent.release();
    held.await.unwrap();
    until(&mut events, replied(busy, "make it round")).await;
    until(&mut events, idle(busy)).await;
    let visible = texts(&history(&daemon, busy).await.messages);
    assert_eq!(
        visible[visible.len() - 4..],
        [
            said(Role::User, "make it red"),
            ok("make it red"),
            said(Role::User, "make it round"),
            ok("make it round"),
        ]
    );

    let paused = daemon.create_bot("Paused").await;
    let before = daemon.agent.commands().len();
    let held = hold(&daemon, paused);
    daemon.agent.wait_commands(before + 1).await;
    daemon.request(queue(paused, "make it blue")).await;
    until(&mut events, queued).await;
    let socket = daemon.socket.clone();
    let stop = tokio::spawn(async move {
        Client::connect_unix(&socket)
            .await
            .unwrap()
            .request::<Bots>(BotsRequest::Stop(paused))
            .await
            .unwrap()
    });
    daemon.agent.release();
    assert_eq!(stop.await.unwrap(), BotsResponse::Accepted);
    held.await.unwrap();
    until(&mut events, idle(paused)).await;
    daemon.request(BotsRequest::Clear(paused)).await;
    daemon.request(queue(paused, "then this")).await;
    until(&mut events, replied(paused, "then this")).await;
    until(&mut events, idle(paused)).await;
    let visible = texts(&history(&daemon, paused).await.messages);
    assert_eq!(
        visible[visible.len() - 4..],
        [
            said(Role::User, "make it blue"),
            ok("make it blue"),
            said(Role::User, "then this"),
            ok("then this"),
        ]
    );

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn steering_an_acknowledged_message_carries_both_notes_and_stores_the_owner_once() {
    let dir = scratch("steer-acked");
    let daemon = open(&dir, DEFAULT_SIDE_REPLY_TIMEOUT).await;
    let bot = daemon.create_bot("Steered").await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    let held = hold(&daemon, bot);
    daemon.agent.wait_commands(1).await;
    daemon.request(queue(bot, "switch to staging")).await;
    until(&mut events, queued).await;
    let BotsResponse::History { queue: waiting, .. } =
        daemon.request(BotsRequest::History(bot)).await
    else {
        panic!("expected History");
    };
    daemon
        .request(BotsRequest::SteerQueued {
            bot,
            id: waiting[0].id,
        })
        .await;
    daemon.agent.release();
    held.await.unwrap();
    until(&mut events, idle(bot)).await;
    let prompt = daemon.agent.prompts().pop().unwrap();
    assert!(
        prompt.contains("<mango-steer>") && prompt.contains("<mango-side-ack>"),
        "{prompt}"
    );
    assert_eq!(
        texts(&history(&daemon, bot).await.messages),
        [
            said(Role::User, "hold"),
            said(Role::SideAsk, "switch to staging"),
            said(Role::SideReply, "On it after this: switch to staging"),
            ok("hold"),
            ok("switch to staging"),
        ]
    );

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}
