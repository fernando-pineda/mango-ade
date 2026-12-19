mod support;

use std::collections::HashSet;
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
    Action, BotEvent, BotId, Bots, BotsError, BotsRequest, BotsResponse, ChatMessage, Folder,
    FolderId, Group, GroupId, GroupMember, GroupSpec, ListedGroup, Outcome, Part, Role,
};
use mango_protocol::session::SessionId;
use support::{Daemon, FakeAgent, FakeHost};

const PLACE: &str = "local";

fn scratch(label: &str) -> PathBuf {
    let dir =
        std::env::temp_dir().join(format!("mango-bots-groups-{label}-{}", std::process::id()));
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
            turn_idle_timeout: DEFAULT_TURN_IDLE_TIMEOUT,
            max_workers: DEFAULT_MAX_WORKERS,
        },
        FakeHost::new(PLACE),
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

fn tag(name: &str, bot: BotId) -> String {
    format!("[@{name}](agent:{PLACE}:{})", bot.0)
}

fn member(bot: BotId, reply_without_mention: bool) -> GroupMember {
    GroupMember {
        bot,
        reply_without_mention,
        supervise_agents: false,
    }
}

fn supervisor(bot: BotId) -> GroupMember {
    GroupMember {
        supervise_agents: true,
        ..member(bot, false)
    }
}

async fn create_group(daemon: &Daemon, name: &str, members: Vec<GroupMember>) -> GroupId {
    match daemon
        .request(BotsRequest::CreateGroup(GroupSpec {
            name: name.to_owned(),
            members,
        }))
        .await
    {
        BotsResponse::Group(group) => group.id,
        other => panic!("expected Group, got {other:?}"),
    }
}

async fn organization(daemon: &Daemon) -> (Vec<Folder>, Vec<ListedGroup>) {
    match daemon.request(BotsRequest::Organization).await {
        BotsResponse::Organization { folders, groups } => (folders, groups),
        other => panic!("expected Organization, got {other:?}"),
    }
}

async fn folders_of_bots(daemon: &Daemon) -> Vec<(BotId, Option<FolderId>)> {
    match daemon.request(BotsRequest::List).await {
        BotsResponse::Bots(bots) => bots
            .into_iter()
            .map(|listed| (listed.bot.id, listed.folder))
            .collect(),
        other => panic!("expected Bots, got {other:?}"),
    }
}

async fn send(daemon: &Daemon, group: GroupId, text: &str) {
    assert_eq!(
        daemon
            .request(BotsRequest::SendGroup {
                group,
                text: text.to_owned(),
                reply_to: None,
            })
            .await,
        BotsResponse::Accepted
    );
}

async fn history(daemon: &Daemon, group: GroupId) -> (Vec<ChatMessage>, Vec<BotId>) {
    match daemon.request(BotsRequest::GroupHistory(group)).await {
        BotsResponse::GroupHistory { messages, replying } => (messages, replying),
        other => panic!("expected GroupHistory, got {other:?}"),
    }
}

fn text(message: &ChatMessage) -> String {
    message
        .parts
        .iter()
        .filter_map(|part| match part {
            Part::Text(text) => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

fn author(message: &ChatMessage) -> Option<BotId> {
    match &message.role {
        Role::Member { bot, .. } => Some(*bot),
        _ => None,
    }
}

fn replies(messages: &[ChatMessage]) -> Vec<(BotId, String)> {
    let mut replies: Vec<(BotId, String)> = messages
        .iter()
        .filter_map(|message| author(message).map(|bot| (bot, text(message))))
        .collect();
    replies.sort_by(|left, right| (left.0.0, &left.1).cmp(&(right.0.0, &right.1)));
    replies
}

fn ended(group: GroupId, bot: BotId) -> impl Fn(&BotEvent) -> bool {
    move |event| {
        *event
            == BotEvent::GroupTurn {
                group,
                bot,
                replying: false,
            }
    }
}

async fn quiet(events: &mut Events<'_, Bots>, group: GroupId) -> Vec<BotEvent> {
    let mut replying = HashSet::new();
    until(events, move |event| match event {
        BotEvent::GroupTurn {
            group: id,
            bot,
            replying: on,
        } if *id == group => {
            if *on {
                replying.insert(bot.0);
            } else {
                replying.remove(&bot.0);
            }
            replying.is_empty()
        }
        _ => false,
    })
    .await
}

fn sessions_in(daemon: &Daemon, bot: BotId) -> Vec<String> {
    let suffix = format!("/workspace/{}", bot.0);
    daemon
        .agent
        .sessions()
        .into_iter()
        .filter(|session| {
            session["cwd"]
                .as_str()
                .is_some_and(|cwd| cwd.ends_with(&suffix))
        })
        .map(|session| session["session"].as_str().unwrap().to_owned())
        .collect()
}

fn prompts_of(daemon: &Daemon, session: &str) -> Vec<String> {
    let mut prompts = Vec::new();
    for line in std::fs::read_to_string(daemon_dir(daemon).join("prompts.jsonl"))
        .unwrap_or_default()
        .lines()
    {
        let logged: serde_json::Value = serde_json::from_str(line).unwrap();
        if logged["session"] == session {
            prompts.push(logged["text"].as_str().unwrap().to_owned());
        }
    }
    prompts
}

fn daemon_dir(daemon: &Daemon) -> PathBuf {
    daemon.socket.parent().unwrap().to_owned()
}

#[tokio::test]
async fn folders_organize_agents_and_groups_and_deleting_one_moves_them_back_to_root() {
    let dir = scratch("folders");
    let daemon = open(&dir).await;
    let ada = daemon.create_bot("Ada").await;
    let bob = daemon.create_bot("Bob").await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    let folder = match daemon
        .request(BotsRequest::CreateFolder {
            name: "  Ops ".to_owned(),
        })
        .await
    {
        BotsResponse::Folder(folder) => folder,
        other => panic!("expected Folder, got {other:?}"),
    };
    assert_eq!(folder.name, "Ops");
    until(&mut events, |event| *event == BotEvent::OrganizationChanged).await;
    assert_eq!(
        daemon
            .request(BotsRequest::RenameFolder {
                folder: folder.id,
                name: "Team".to_owned(),
            })
            .await,
        BotsResponse::Folder(Folder {
            id: folder.id,
            name: "Team".to_owned(),
        })
    );
    assert!(matches!(
        daemon
            .request(BotsRequest::CreateFolder {
                name: "   ".to_owned(),
            })
            .await,
        BotsResponse::Error(BotsError::Refused(_))
    ));
    let group = create_group(&daemon, "Launch", vec![member(ada, false)]).await;
    for request in [
        BotsRequest::MoveBot {
            bot: ada,
            folder: Some(folder.id),
        },
        BotsRequest::MoveGroup {
            group,
            folder: Some(folder.id),
        },
    ] {
        assert_eq!(daemon.request(request).await, BotsResponse::Accepted);
    }
    assert!(matches!(
        daemon
            .request(BotsRequest::MoveBot {
                bot: bob,
                folder: Some(FolderId(999)),
            })
            .await,
        BotsResponse::Error(BotsError::Refused(_))
    ));
    assert_eq!(
        folders_of_bots(&daemon).await,
        [(ada, Some(folder.id)), (bob, None)]
    );
    let (folders, groups) = organization(&daemon).await;
    assert_eq!(
        folders,
        [Folder {
            id: folder.id,
            name: "Team".to_owned()
        }]
    );
    assert_eq!(groups[0].group.folder, Some(folder.id));

    assert_eq!(
        daemon
            .request(BotsRequest::MoveBot {
                bot: ada,
                folder: None
            })
            .await,
        BotsResponse::Accepted
    );
    assert_eq!(folders_of_bots(&daemon).await, [(ada, None), (bob, None)]);
    assert_eq!(
        daemon
            .request(BotsRequest::MoveBot {
                bot: bob,
                folder: Some(folder.id),
            })
            .await,
        BotsResponse::Accepted
    );
    assert_eq!(
        daemon.request(BotsRequest::DeleteFolder(folder.id)).await,
        BotsResponse::Accepted
    );
    assert_eq!(folders_of_bots(&daemon).await, [(ada, None), (bob, None)]);
    let (folders, groups) = organization(&daemon).await;
    assert!(folders.is_empty());
    assert_eq!(groups.len(), 1);
    assert_eq!(groups[0].group.folder, None);
    assert!(matches!(
        daemon.request(BotsRequest::DeleteFolder(folder.id)).await,
        BotsResponse::Error(BotsError::Refused(_))
    ));

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn groups_keep_their_members_and_reply_switches_and_lose_deleted_agents() {
    let dir = scratch("crud");
    let daemon = open(&dir).await;
    let ada = daemon.create_bot("Ada").await;
    let bob = daemon.create_bot("Bob").await;

    let group = create_group(
        &daemon,
        "Launch",
        vec![member(ada, false), member(bob, true)],
    )
    .await;
    assert_eq!(
        daemon
            .request(BotsRequest::UpdateGroup {
                group,
                spec: GroupSpec {
                    name: "Ship".to_owned(),
                    members: vec![member(bob, false), member(ada, true)],
                },
            })
            .await,
        BotsResponse::Group(Group {
            id: group,
            spec: GroupSpec {
                name: "Ship".to_owned(),
                members: vec![member(bob, false), member(ada, true)],
            },
            folder: None,
        })
    );
    for (members, expected) in [
        (vec![member(ada, false), member(ada, true)], "twice"),
        (Vec::new(), "at least one"),
    ] {
        match daemon
            .request(BotsRequest::CreateGroup(GroupSpec {
                name: "Bad".to_owned(),
                members,
            }))
            .await
        {
            BotsResponse::Error(BotsError::Refused(reason)) => {
                assert!(reason.contains(expected), "{reason}");
            }
            other => panic!("expected a refusal, got {other:?}"),
        }
    }
    assert_eq!(
        daemon
            .request(BotsRequest::CreateGroup(GroupSpec {
                name: "Ghost".to_owned(),
                members: vec![member(BotId(77), false)],
            }))
            .await,
        BotsResponse::Error(BotsError::NotFound(BotId(77)))
    );

    assert_eq!(
        daemon.request(BotsRequest::Delete(ada)).await,
        BotsResponse::Accepted
    );
    let (_, groups) = organization(&daemon).await;
    assert_eq!(groups.len(), 1);
    assert_eq!(groups[0].group.spec.members, [member(bob, false)]);

    assert_eq!(
        daemon.request(BotsRequest::DeleteGroup(group)).await,
        BotsResponse::Accepted
    );
    assert!(organization(&daemon).await.1.is_empty());
    assert!(matches!(
        daemon.request(BotsRequest::GroupHistory(group)).await,
        BotsResponse::Error(BotsError::Refused(_))
    ));

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn without_a_mention_only_auto_repliers_answer_the_user_and_their_replies_wake_nobody() {
    let dir = scratch("auto");
    let daemon = open(&dir).await;
    let ada = daemon.create_bot("Ada").await;
    let bob = daemon.create_bot("Bob").await;
    let cy = daemon.create_bot("Cy").await;
    let group = create_group(
        &daemon,
        "Launch",
        vec![member(ada, false), member(bob, true), member(cy, true)],
    )
    .await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    send(&daemon, group, "hello team").await;
    quiet(&mut events, group).await;
    let (messages, _) = history(&daemon, group).await;
    assert_eq!(text(&messages[0]), "hello team");
    assert_eq!(messages[0].role, Role::User);
    let answered = replies(&messages);
    assert_eq!(
        answered.iter().map(|(bot, _)| *bot).collect::<Vec<_>>(),
        [bob, cy]
    );
    assert!(
        answered
            .iter()
            .all(|(_, said)| said.starts_with("ok: ") && said.ends_with("User: hello team")),
        "{answered:?}"
    );
    assert_eq!(daemon.agent.commands().len(), 2);
    assert!(sessions_in(&daemon, ada).is_empty());

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn a_user_mention_wakes_only_that_member_and_ignores_non_members() {
    let dir = scratch("mention");
    let daemon = open(&dir).await;
    let ada = daemon.create_bot("Ada").await;
    let bob = daemon.create_bot("Bob").await;
    let outsider = daemon.create_bot("Zed").await;
    let group = create_group(
        &daemon,
        "Launch",
        vec![member(ada, false), member(bob, false)],
    )
    .await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    send(&daemon, group, &format!("{} hi", tag("Zed", outsider))).await;
    send(&daemon, group, &format!("{} hi", tag("Ada", ada))).await;
    quiet(&mut events, group).await;
    let (messages, _) = history(&daemon, group).await;
    assert_eq!(messages.len(), 3);
    assert_eq!(replies(&messages), [(ada, "ok: User: @Ada hi".to_owned())]);
    let prompt = &daemon.agent.prompts()[0];
    assert!(prompt.contains("<mango-group>"), "{prompt}");
    assert!(prompt.contains("Members: Ada (you), Bob\n"), "{prompt}");
    assert!(
        prompt.contains(&format!("- Bob: {}\n", tag("Bob", bob))),
        "{prompt}"
    );
    assert!(prompt.contains("User: @Zed hi"), "{prompt}");
    assert!(sessions_in(&daemon, bob).is_empty());
    assert!(sessions_in(&daemon, outsider).is_empty());

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn an_agent_wakes_a_teammate_only_by_mentioning_it() {
    let dir = scratch("handoff");
    let daemon = open(&dir).await;
    let ada = daemon.create_bot("Ada").await;
    let bob = daemon.create_bot("Bob").await;
    let group = create_group(
        &daemon,
        "Launch",
        vec![member(ada, false), member(bob, false)],
    )
    .await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    send(
        &daemon,
        group,
        &format!(
            "{} say: {} your turn",
            tag("Ada", ada),
            tag("Bob", bob).replacen("[@", "<@", 1)
        ),
    )
    .await;
    quiet(&mut events, group).await;
    let (messages, _) = history(&daemon, group).await;
    assert_eq!(
        messages
            .iter()
            .skip(1)
            .map(|message| (author(message), text(message)))
            .collect::<Vec<_>>(),
        [
            (Some(ada), format!("{} your turn", tag("Bob", bob))),
            (Some(bob), "ok: Ada: @Bob your turn".to_owned()),
        ]
    );
    let prompts = prompts_of(&daemon, &sessions_in(&daemon, bob)[0]);
    assert!(
        prompts[0].contains("Triggered by: Ada (agent handoff 1 of 4)"),
        "{prompts:?}"
    );
    assert!(!prompts[0].contains("Ada: [@Bob"), "{prompts:?}");

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

async fn paused_chain(
    label: &str,
    names: &[&str],
    chain: &str,
) -> (Vec<ChatMessage>, Vec<(String, BotId)>, Daemon, PathBuf) {
    let dir = scratch(label);
    let daemon = open(&dir).await;
    let mut bots = Vec::new();
    for name in names {
        bots.push((name.to_string(), daemon.create_bot(name).await));
    }
    let group = create_group(
        &daemon,
        "Launch",
        bots.iter().map(|(_, bot)| member(*bot, false)).collect(),
    )
    .await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;
    send(
        &daemon,
        group,
        &format!("{} chain: {chain}", tag(names[0], bots[0].1)),
    )
    .await;
    let notice = |event: &BotEvent| matches!(event, BotEvent::GroupMessage { message, .. } if message.role == Role::Notice);
    if !quiet(&mut events, group).await.iter().any(notice) {
        until(&mut events, notice).await;
    }
    let (messages, _) = history(&daemon, group).await;
    (messages, bots, daemon, dir)
}

fn speakers(messages: &[ChatMessage]) -> Vec<BotId> {
    messages.iter().filter_map(author).collect()
}

fn notices(messages: &[ChatMessage]) -> usize {
    messages
        .iter()
        .filter(|message| message.role == Role::Notice)
        .count()
}

#[tokio::test]
async fn two_agents_cannot_ping_pong_past_two_handoffs_between_the_same_pair() {
    let (messages, bots, daemon, dir) =
        paused_chain("pair", &["Ada", "Bob"], "Bob>Ada>Bob>Ada>Bob").await;
    let (ada, bob) = (bots[0].1, bots[1].1);
    assert_eq!(speakers(&messages), [ada, bob, ada], "{messages:?}");
    assert_eq!(notices(&messages), 1);
    assert_eq!(messages.last().unwrap().role, Role::Notice);
    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn an_agent_that_already_replied_twice_in_a_round_is_not_woken_by_another_agent() {
    let (messages, bots, daemon, dir) =
        paused_chain("turns", &["Ada", "Bob", "Cy"], "Bob>Ada>Cy>Ada").await;
    let (ada, bob, cy) = (bots[0].1, bots[1].1, bots[2].1);
    assert_eq!(speakers(&messages), [ada, bob, ada, cy], "{messages:?}");
    assert_eq!(notices(&messages), 1);
    let last_ada_prompt = prompts_of(&daemon, &sessions_in(&daemon, ada)[0]);
    assert!(
        last_ada_prompt
            .last()
            .unwrap()
            .contains("Final handoff in this round"),
        "{last_ada_prompt:?}"
    );
    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn a_long_chain_stops_at_four_handoffs_with_one_notice_and_the_owner_can_restart_it() {
    let (messages, bots, daemon, dir) = paused_chain(
        "chain",
        &["Ada", "Bob", "Cy", "Dee"],
        "Bob>Cy>Dee>Ada>Bob>Cy",
    )
    .await;
    let ids: Vec<BotId> = bots.iter().map(|(_, bot)| *bot).collect();
    assert_eq!(
        speakers(&messages),
        [ids[0], ids[1], ids[2], ids[3], ids[0]],
        "{messages:?}"
    );
    assert_eq!(notices(&messages), 1);
    let group = match daemon.request(BotsRequest::Organization).await {
        BotsResponse::Organization { groups, .. } => groups[0].group.id,
        other => panic!("expected Organization, got {other:?}"),
    };
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;
    send(
        &daemon,
        group,
        &format!("{} chain: Bob", tag("Ada", ids[0])),
    )
    .await;
    quiet(&mut events, group).await;
    let (messages, _) = history(&daemon, group).await;
    assert_eq!(speakers(&messages)[5..], [ids[0], ids[1]], "{messages:?}");
    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

async fn one_to_one(daemon: &Daemon, bot: BotId) -> Vec<ChatMessage> {
    match daemon.request(BotsRequest::History(bot)).await {
        BotsResponse::History { messages, .. } => messages,
        other => panic!("expected History, got {other:?}"),
    }
}

async fn launch_worker(
    daemon: &Daemon,
    dir: &Path,
    events: &mut Events<'_, Bots>,
    group: GroupId,
    bot: BotId,
) -> SessionId {
    send(daemon, group, &format!("{} hold", tag("Ada", bot))).await;
    daemon.agent.wait_commands(1).await;
    let key = daemon.agent.key(bot).await;
    let created = match daemon
        .request(BotsRequest::Act {
            key,
            action: Action::CreateAgent {
                name: "scout".to_owned(),
                program: "sh".to_owned(),
                args: Vec::new(),
                cwd: Some(dir.display().to_string()),
                parent: None,
                prompt: None,
                gh_user: None,
                trust: Some(false),
            },
        })
        .await
    {
        BotsResponse::Acted(Outcome::Text(created)) => created,
        other => panic!("expected a created worker, got {other:?}"),
    };
    let session = SessionId(
        created
            .strip_prefix("created worker ")
            .and_then(|rest| rest.split(' ').next())
            .and_then(|id| id.parse().ok())
            .unwrap_or_else(|| panic!("{created}")),
    );
    daemon.agent.release();
    quiet(events, group).await;
    session
}

#[tokio::test]
async fn a_worker_report_the_agent_leaves_unanswered_in_the_group_reaches_its_one_to_one_chat() {
    let dir = scratch("worker-silent");
    let daemon = open(&dir).await;
    let ada = daemon.create_bot("Ada").await;
    let bob = daemon.create_bot("Bob").await;
    let group = create_group(
        &daemon,
        "Launch",
        vec![member(ada, false), member(bob, false)],
    )
    .await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;
    let session = launch_worker(&daemon, &dir, &mut events, group, ada).await;
    let before = history(&daemon, group).await.0.len();

    assert_eq!(
        daemon
            .request(BotsRequest::Report {
                bot: ada,
                session,
                message: "report-say: [NO_REPLY]".to_owned(),
            })
            .await,
        BotsResponse::Accepted
    );
    quiet(&mut events, group).await;
    assert_eq!(history(&daemon, group).await.0.len(), before);
    let delivered = one_to_one(&daemon, ada).await;
    assert!(
        delivered
            .iter()
            .any(|message| matches!(message.role, Role::Agent { .. })
                && text(message) == "report-say: [NO_REPLY]"),
        "{delivered:?}"
    );

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn a_worker_launched_from_a_group_reports_privately_to_that_agent_until_the_group_is_gone() {
    let dir = scratch("worker");
    let daemon = open(&dir).await;
    let ada = daemon.create_bot("Ada").await;
    let bob = daemon.create_bot("Bob").await;
    let group = create_group(
        &daemon,
        "Launch",
        vec![member(ada, false), member(bob, false)],
    )
    .await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    let session = launch_worker(&daemon, &dir, &mut events, group, ada).await;
    let before = history(&daemon, group).await.0.len();
    let one_to_one_before = one_to_one(&daemon, ada).await.len();
    let commands = daemon.agent.commands().len();

    assert_eq!(
        daemon
            .request(BotsRequest::Report {
                bot: ada,
                session,
                message: "tests are green".to_owned(),
            })
            .await,
        BotsResponse::Accepted
    );
    quiet(&mut events, group).await;
    let (messages, _) = history(&daemon, group).await;
    assert_eq!(messages.len(), before + 1, "{messages:?}");
    let reply = messages.last().unwrap();
    assert_eq!(author(reply), Some(ada));
    assert!(
        text(reply).contains("Condense this report"),
        "{}",
        text(reply)
    );
    assert_eq!(one_to_one(&daemon, ada).await.len(), one_to_one_before);
    assert_eq!(daemon.agent.commands().len(), commands + 1);
    assert!(sessions_in(&daemon, bob).is_empty());
    let prompts = prompts_of(&daemon, sessions_in(&daemon, ada).last().unwrap());
    let last = prompts.last().unwrap();
    assert!(
        last.contains("Worker report from scout (#")
            && last.contains("tests are green")
            && last.contains("Condense this report")
            && last.contains("Triggered by: a worker report"),
        "{last}"
    );

    assert_eq!(
        daemon.request(BotsRequest::DeleteGroup(group)).await,
        BotsResponse::Accepted
    );
    assert_eq!(
        daemon
            .request(BotsRequest::Report {
                bot: ada,
                session,
                message: "second report".to_owned(),
            })
            .await,
        BotsResponse::Accepted
    );
    let delivered = one_to_one(&daemon, ada).await;
    assert!(
        delivered
            .iter()
            .any(|message| matches!(message.role, Role::Agent { .. })
                && text(message) == "second report"),
        "{delivered:?}"
    );

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

fn tool(name: &str, input: serde_json::Value) -> Action {
    Action::ToolCall {
        name: name.to_owned(),
        input: input.to_string(),
    }
}

fn said(outcome: Outcome) -> String {
    match outcome {
        Outcome::Text(text) => text,
        other => panic!("expected text, got {other:?}"),
    }
}

#[tokio::test]
async fn an_agent_lists_its_groups_and_posts_to_one_from_its_one_to_one_chat_under_the_same_routing_rules()
 {
    let dir = scratch("message-group");
    let daemon = open(&dir).await;
    let ada = daemon.create_bot("Ada").await;
    let bob = daemon.create_bot("Bob").await;
    let dee = daemon.create_bot("Dee").await;
    let group = create_group(
        &daemon,
        "Launch",
        vec![member(ada, false), member(bob, false)],
    )
    .await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    let listed: serde_json::Value = serde_json::from_str(&said(
        daemon.act(ada, tool("groups", serde_json::json!({}))).await,
    ))
    .unwrap();
    assert_eq!(
        listed,
        serde_json::json!([{
            "id": group.0,
            "target": format!("{PLACE}:{}", group.0),
            "name": "Launch",
            "folder_id": null,
            "folder_name": null,
            "members": [{ "id": ada.0, "name": "Ada" }, { "id": bob.0, "name": "Bob" }],
        }])
    );
    assert_eq!(
        said(daemon.act(dee, tool("groups", serde_json::json!({}))).await),
        "[]"
    );
    for (bot, target, reason) in [
        (dee, format!("{PLACE}:{}", group.0), "not a member"),
        (ada, format!("{PLACE}:99"), "that group no longer exists"),
        (ada, "laptop:1".to_owned(), "not on this machine"),
    ] {
        let refused = daemon
            .act(
                bot,
                tool(
                    "message_group",
                    serde_json::json!({ "target": target, "text": "hi" }),
                ),
            )
            .await;
        assert!(
            matches!(&refused, Outcome::Failed(text) if text.contains(reason)),
            "{reason}: {refused:?}"
        );
    }

    let before = daemon.agent.commands().len();
    let posted = said(
        daemon
            .act(
                ada,
                tool("message_group", serde_json::json!({ "target": group.0.to_string(), "text": "status: all green" })),
            )
            .await,
    );
    assert_eq!(posted, "posted to group Launch");
    let (messages, _) = history(&daemon, group).await;
    assert_eq!(messages.len(), 1, "{messages:?}");
    assert_eq!(author(&messages[0]), Some(ada));
    assert_eq!(text(&messages[0]), "status: all green");
    assert_eq!(daemon.agent.commands().len(), before + 1);
    assert!(sessions_in(&daemon, bob).is_empty());

    daemon
        .act(
            ada,
            tool(
                "message_group",
                serde_json::json!({
                    "target": format!("{PLACE}:{}", group.0),
                    "text": format!("{} chain: Ada>Bob>Ada", tag("Bob", bob)),
                }),
            ),
        )
        .await;
    let notice = |event: &BotEvent| matches!(event, BotEvent::GroupMessage { message, .. } if message.role == Role::Notice);
    if !quiet(&mut events, group).await.iter().any(notice) {
        until(&mut events, notice).await;
    }
    let (messages, _) = history(&daemon, group).await;
    assert_eq!(speakers(&messages), [ada, ada, bob, ada], "{messages:?}");
    assert_eq!(notices(&messages), 1);
    let prompts = prompts_of(&daemon, &sessions_in(&daemon, bob)[0]);
    assert!(
        prompts[0].contains("Triggered by: Ada (agent handoff 1 of 4)"),
        "{prompts:?}"
    );

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

async fn say(daemon: &Daemon, bot: BotId, text: &str, reply_to: Option<u64>) {
    let mut client = Client::connect_unix(&daemon.socket).await.unwrap();
    let (response, mut turn) = client
        .request_stream::<Bots>(BotsRequest::Send {
            bot,
            text: text.to_owned(),
            images: Vec::new(),
            videos: Vec::new(),
            files: Vec::new(),
            reply_to,
        })
        .await
        .unwrap();
    assert_eq!(response, BotsResponse::Accepted);
    while let Some(event) = turn.next().await {
        if matches!(event.unwrap(), BotEvent::Finished | BotEvent::Failed(_)) {
            break;
        }
    }
}

#[tokio::test]
async fn a_one_to_one_reply_keeps_its_quote_in_the_stored_message_and_the_prompt() {
    let dir = scratch("quoted-chat");
    let daemon = open(&dir).await;
    let ada = daemon.create_bot("Ada").await;
    say(&daemon, ada, "plan the launch", None).await;
    let answered = one_to_one(&daemon, ada)
        .await
        .into_iter()
        .find(|message| message.role == Role::Bot)
        .unwrap();

    say(&daemon, ada, "why that order?", Some(answered.id)).await;
    say(&daemon, ada, "and a ghost", Some(9999)).await;
    let messages = one_to_one(&daemon, ada).await;
    let users: Vec<&ChatMessage> = messages
        .iter()
        .filter(|message| message.role == Role::User)
        .collect();
    assert!(matches!(
        &users[1].parts[..],
        [
            Part::Reply { message_id, author, bot: Some(target), excerpt },
            Part::Text(said),
        ] if *message_id == answered.id && author == "Ada" && *target == ada
            && excerpt == "ok: plan the launch" && said == "why that order?"
    ));
    assert_eq!(users[2].parts, [Part::Text("and a ghost".to_owned())]);
    let prompts = prompts_of(&daemon, &sessions_in(&daemon, ada)[0]);
    assert!(
        prompts[1].contains("[Replying to Ada: \"ok: plan the launch\"]\nwhy that order?"),
        "{}",
        prompts[1]
    );

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn a_no_reply_answer_is_never_posted_and_wakes_nobody() {
    let dir = scratch("silent");
    let daemon = open(&dir).await;
    let ada = daemon.create_bot("Ada").await;
    let bob = daemon.create_bot("Bob").await;
    let group = create_group(
        &daemon,
        "Launch",
        vec![member(ada, true), member(bob, true)],
    )
    .await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    send(&daemon, group, "say: [NO_REPLY]").await;
    let seen = quiet(&mut events, group).await;
    assert!(
        !seen
            .iter()
            .any(|event| matches!(event, BotEvent::GroupMessage { message, .. } if message.role != Role::User)),
        "{seen:?}"
    );
    let (messages, _) = history(&daemon, group).await;
    assert_eq!(messages.len(), 1, "{messages:?}");

    send(
        &daemon,
        group,
        &format!("{} say: `[no_reply]`", tag("Bob", bob)),
    )
    .await;
    quiet(&mut events, group).await;
    let (messages, _) = history(&daemon, group).await;
    assert_eq!(messages.len(), 2, "{messages:?}");
    assert_eq!(daemon.agent.commands().len(), 4);

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn replying_to_a_member_wakes_it_without_a_mention_and_the_quote_never_wakes_anyone_else() {
    let dir = scratch("quote");
    let daemon = open(&dir).await;
    let ada = daemon.create_bot("Ada").await;
    let bob = daemon.create_bot("Bob").await;
    let cy = daemon.create_bot("Cy").await;
    let group = create_group(
        &daemon,
        "Launch",
        vec![member(ada, false), member(bob, false), member(cy, false)],
    )
    .await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    send(
        &daemon,
        group,
        &format!(
            "{} say: look at {} please",
            tag("Bob", bob),
            tag("Cy", cy).replacen("[@", "<@", 1)
        ),
    )
    .await;
    quiet(&mut events, group).await;
    let (messages, _) = history(&daemon, group).await;
    let quoted = messages
        .iter()
        .find(|message| author(message) == Some(bob))
        .unwrap()
        .clone();
    assert!(text(&quoted).contains(&tag("Cy", cy)));
    let before = messages.len();

    assert_eq!(
        daemon
            .request(BotsRequest::SendGroup {
                group,
                text: "thanks".to_owned(),
                reply_to: Some(quoted.id),
            })
            .await,
        BotsResponse::Accepted
    );
    quiet(&mut events, group).await;
    let (messages, _) = history(&daemon, group).await;
    let fresh = &messages[before..];
    assert_eq!(fresh.len(), 2, "{messages:?}");
    assert_eq!(fresh[0].role, Role::User);
    assert!(matches!(
        &fresh[0].parts[0],
        Part::Reply { message_id, author, bot: Some(target), excerpt }
            if *message_id == quoted.id && author == "Bob" && *target == bob && excerpt.contains("please")
    ));
    assert_eq!(text(&fresh[0]), "thanks");
    assert_eq!(author(&fresh[1]), Some(bob));
    assert_eq!(text(&fresh[1]), "ok: thanks");
    assert!(sessions_in(&daemon, ada).is_empty());
    let prompts = prompts_of(&daemon, sessions_in(&daemon, bob).last().unwrap());
    let last = prompts.last().unwrap();
    assert!(
        last.contains("[Replying to Bob: \"look at @Cy please\"]\nthanks"),
        "{last}"
    );
    assert!(!last.contains("look at [@Cy"), "{last}");
    assert_eq!(daemon.agent.commands().len(), 3);

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn stop_cancels_the_running_group_turns_without_chaining() {
    let dir = scratch("stop");
    let daemon = open(&dir).await;
    let ada = daemon.create_bot("Ada").await;
    let group = create_group(&daemon, "Launch", vec![member(ada, false)]).await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    send(&daemon, group, &format!("{} hang", tag("Ada", ada))).await;
    daemon.agent.wait_commands(1).await;
    assert_eq!(history(&daemon, group).await.1, [ada]);
    assert_eq!(
        daemon.request(BotsRequest::StopGroup(group)).await,
        BotsResponse::Accepted
    );
    until(&mut events, ended(group, ada)).await;
    let (messages, replying) = history(&daemon, group).await;
    assert!(replying.is_empty());
    assert_eq!(messages.len(), 1);

    send(&daemon, group, &format!("{} back", tag("Ada", ada))).await;
    until(&mut events, ended(group, ada)).await;
    let (messages, _) = history(&daemon, group).await;
    assert_eq!(author(messages.last().unwrap()), Some(ada));

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn group_sessions_never_block_or_mix_with_the_one_to_one_chat_and_clear_resets_only_them() {
    let dir = scratch("isolation");
    let daemon = open(&dir).await;
    let ada = daemon.create_bot("Ada").await;
    let group = create_group(&daemon, "Launch", vec![member(ada, false)]).await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    let socket = daemon.socket.clone();
    let held = tokio::spawn(async move {
        let mut client = Client::connect_unix(&socket).await.unwrap();
        let (response, mut events) = client
            .request_stream::<Bots>(BotsRequest::Send {
                bot: ada,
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
    });
    daemon.agent.wait_commands(1).await;
    let one_to_one = sessions_in(&daemon, ada)[0].clone();

    send(&daemon, group, &format!("{} hi", tag("Ada", ada))).await;
    until(&mut events, ended(group, ada)).await;
    let sessions = sessions_in(&daemon, ada);
    assert_eq!(sessions.len(), 2);
    let first_group = sessions[1].clone();
    assert_ne!(first_group, one_to_one);
    assert_eq!(
        replies(&history(&daemon, group).await.0),
        [(ada, "ok: User: @Ada hi".to_owned())]
    );

    send(&daemon, group, &format!("{} second round", tag("Ada", ada))).await;
    until(&mut events, ended(group, ada)).await;
    assert_eq!(sessions_in(&daemon, ada).len(), 2);
    let later = prompts_of(&daemon, &first_group);
    assert_eq!(later.len(), 2);
    assert!(
        later[1].contains("New group messages since your last reply"),
        "{}",
        later[1]
    );
    assert!(!later[1].contains(" hi\n"), "{}", later[1]);

    daemon.agent.release();
    held.await.unwrap();
    match daemon.request(BotsRequest::History(ada)).await {
        BotsResponse::History { messages, .. } => {
            let said: Vec<String> = messages.iter().map(text).collect();
            assert_eq!(said, ["hold", "ok: hold"]);
        }
        other => panic!("expected History, got {other:?}"),
    }
    let solo = prompts_of(&daemon, &one_to_one);
    assert!(solo.iter().all(|prompt| !prompt.contains("<mango-group>")));

    assert_eq!(
        daemon.request(BotsRequest::ClearGroup(group)).await,
        BotsResponse::Accepted
    );
    until(&mut events, |event| *event == BotEvent::GroupCleared(group)).await;
    assert!(history(&daemon, group).await.0.is_empty());
    send(&daemon, group, &format!("{} fresh start", tag("Ada", ada))).await;
    until(&mut events, ended(group, ada)).await;
    let sessions = sessions_in(&daemon, ada);
    assert_eq!(sessions.len(), 3);
    let fresh = prompts_of(&daemon, &sessions[2]);
    assert!(
        fresh[0].contains("The group conversation so far"),
        "{}",
        fresh[0]
    );
    assert!(!fresh[0].contains("second round"), "{}", fresh[0]);

    let mut client = Client::connect_unix(&daemon.socket).await.unwrap();
    let (response, mut reply) = client
        .request_stream::<Bots>(BotsRequest::Send {
            bot: ada,
            text: "after".to_owned(),
            images: Vec::new(),
            videos: Vec::new(),
            files: Vec::new(),
            reply_to: None,
        })
        .await
        .unwrap();
    assert_eq!(response, BotsResponse::Accepted);
    while let Some(event) = reply.next().await {
        if matches!(event.unwrap(), BotEvent::Finished | BotEvent::Failed(_)) {
            break;
        }
    }
    assert_eq!(prompts_of(&daemon, &one_to_one).len(), 2);
    assert_eq!(sessions_in(&daemon, ada).len(), 3);

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn a_group_turn_uses_the_agent_tools_and_saved_memory() {
    let dir = scratch("tools");
    let daemon = open(&dir).await;
    let ada = daemon.create_bot("Ada").await;
    let group = create_group(&daemon, "Launch", vec![member(ada, false)]).await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    send(&daemon, group, &format!("{} hold", tag("Ada", ada))).await;
    daemon.agent.wait_commands(1).await;
    let key = daemon.agent.key(ada).await;
    assert!(matches!(
        daemon
            .request(BotsRequest::Act {
                key,
                action: Action::Remember("likes tea".to_owned()),
            })
            .await,
        BotsResponse::Acted(Outcome::Text(_))
    ));
    daemon.agent.release();
    quiet(&mut events, group).await;
    assert_eq!(
        daemon.request(BotsRequest::Memory(ada)).await,
        BotsResponse::Memory(vec!["likes tea".to_owned()])
    );
    let (messages, _) = history(&daemon, group).await;
    let reply = messages
        .iter()
        .find(|message| author(message) == Some(ada))
        .unwrap();
    assert!(
        reply
            .parts
            .iter()
            .any(|part| matches!(part, Part::Tool { .. })),
        "{reply:?}"
    );

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn a_mention_read_by_the_running_turn_gets_a_single_reply() {
    let dir = scratch("wake");
    let daemon = open(&dir).await;
    let ada = daemon.create_bot("Ada").await;
    let group = create_group(&daemon, "Launch", vec![member(ada, false)]).await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    daemon.agent.hold_starts();
    send(&daemon, group, &format!("{} one", tag("Ada", ada))).await;
    send(&daemon, group, &format!("{} two", tag("Ada", ada))).await;
    daemon.agent.release_starts();
    until(&mut events, ended(group, ada)).await;

    let (messages, _) = history(&daemon, group).await;
    assert_eq!(messages.len(), 3, "{messages:?}");
    assert_eq!(author(&messages[2]), Some(ada));
    assert_eq!(daemon.agent.commands().len(), 1);

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn removing_a_member_mid_turn_drops_its_reply_and_a_re_added_member_answers_again() {
    let dir = scratch("removed");
    let daemon = open(&dir).await;
    let ada = daemon.create_bot("Ada").await;
    let bob = daemon.create_bot("Bob").await;
    let group = create_group(
        &daemon,
        "Launch",
        vec![member(ada, false), member(bob, false)],
    )
    .await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    send(&daemon, group, &format!("{} hang", tag("Ada", ada))).await;
    daemon.agent.wait_commands(1).await;
    let spec = |members| GroupSpec {
        name: "Launch".to_owned(),
        members,
    };
    assert!(matches!(
        daemon
            .request(BotsRequest::UpdateGroup {
                group,
                spec: spec(vec![member(bob, false)]),
            })
            .await,
        BotsResponse::Group(_)
    ));
    until(&mut events, ended(group, ada)).await;
    assert!(matches!(
        daemon
            .request(BotsRequest::UpdateGroup {
                group,
                spec: spec(vec![member(ada, false), member(bob, false)]),
            })
            .await,
        BotsResponse::Group(_)
    ));
    send(&daemon, group, &format!("{} back", tag("Ada", ada))).await;
    until(&mut events, ended(group, ada)).await;

    let (messages, replying) = history(&daemon, group).await;
    assert!(replying.is_empty());
    assert_eq!(
        messages
            .iter()
            .map(|message| (author(message), text(message)))
            .collect::<Vec<_>>(),
        [
            (None, format!("{} hang", tag("Ada", ada))),
            (None, format!("{} back", tag("Ada", ada))),
            (Some(ada), "ok: User: @Ada back".to_owned()),
        ]
    );

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

fn started(group: GroupId, bot: BotId) -> impl Fn(&BotEvent) -> bool {
    move |event| {
        *event
            == BotEvent::GroupTurn {
                group,
                bot,
                replying: true,
            }
    }
}

async fn one_ends(
    events: &mut Events<'_, Bots>,
    group: GroupId,
    bots: &[BotId],
    seen: &mut Vec<BotEvent>,
) -> BotId {
    let mut done = None;
    seen.extend(
        until(events, |event| match event {
            BotEvent::GroupTurn {
                group: id,
                bot,
                replying: false,
            } if *id == group && bots.contains(bot) => {
                done = Some(*bot);
                true
            }
            _ => false,
        })
        .await,
    );
    done.unwrap()
}

#[tokio::test]
async fn a_supervisor_wakes_once_after_a_parallel_fan_out_then_runs_an_executor_and_wraps_up() {
    let dir = scratch("fanout");
    let daemon = open(&dir).await;
    let ada = daemon.create_bot("Ada").await;
    let mut analysts = Vec::new();
    for name in ["Bob", "Cy", "Dee", "Fay"] {
        analysts.push(daemon.create_bot(name).await);
    }
    let eve = daemon.create_bot("Eve").await;
    let group = create_group(
        &daemon,
        "Trading",
        [supervisor(ada)]
            .into_iter()
            .chain(analysts.iter().map(|bot| member(*bot, false)))
            .chain([member(eve, false)])
            .collect(),
    )
    .await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    send(&daemon, group, &format!("{} plan hold", tag("Ada", ada))).await;
    daemon.agent.wait_commands(1).await;
    let fan_out = format!(
        "{} {} {} {} analyze hold",
        tag("Bob", analysts[0]),
        tag("Cy", analysts[1]),
        tag("Dee", analysts[2]),
        tag("Fay", analysts[3])
    );
    daemon.agent.release_saying(&fan_out);
    daemon.agent.wait_commands(5).await;
    let mut seen = Vec::new();
    let mut left = analysts.clone();
    for answer in [
        "BTC up".to_owned(),
        "[NO_REPLY]".to_owned(),
        "fail".to_owned(),
        format!(
            "SOL flat say: {} execute",
            tag("Eve", eve).replacen("[@", "<@", 1)
        ),
    ] {
        daemon.agent.release_saying(&answer);
        let done = one_ends(&mut events, group, &left, &mut seen).await;
        left.retain(|bot| *bot != done);
    }
    let mut ada_ends = seen.iter().filter(|event| ended(group, ada)(event)).count();
    seen.extend(
        until(&mut events, |event| {
            ada_ends += usize::from(ended(group, ada)(event));
            ada_ends == 3
        })
        .await,
    );
    let (messages, replying) = history(&daemon, group).await;
    assert!(replying.is_empty(), "{replying:?}");
    assert_eq!(notices(&messages), 0, "{messages:?}");
    let posted: Vec<(Option<BotId>, String)> = messages
        .iter()
        .skip(1)
        .map(|message| (author(message), text(message)))
        .collect();
    assert_eq!(posted[0], (Some(ada), fan_out.clone()));
    assert_eq!(posted.len(), 7, "{posted:?}");
    assert_eq!(posted[1].1, "BTC up");
    assert!(posted[2].1.contains("task exploded"), "{posted:?}");
    assert!(posted[3].1.starts_with("SOL flat"));
    assert_eq!(
        posted[4],
        (Some(ada), format!("{} execute", tag("Eve", eve)))
    );
    assert_eq!(posted[5], (Some(eve), "ok: Ada: @Eve execute".to_owned()));
    assert_eq!(
        posted[6],
        (Some(ada), "ok: Eve: ok: Ada: @Eve execute".to_owned())
    );

    let ada_starts: Vec<usize> = seen
        .iter()
        .enumerate()
        .filter(|(_, event)| started(group, ada)(event))
        .map(|(index, _)| index)
        .collect();
    let last_analyst_end = seen
        .iter()
        .rposition(|event| analysts.iter().any(|bot| ended(group, *bot)(event)))
        .unwrap();
    assert_eq!(ada_starts.len(), 3, "{seen:?}");
    assert!(ada_starts[1] > last_analyst_end, "{seen:?}");

    let prompts = prompts_of(&daemon, &sessions_in(&daemon, ada)[0]);
    assert_eq!(prompts.len(), 3, "{prompts:?}");
    let fan_in = &prompts[1];
    assert!(fan_in.contains("BTC up"), "{fan_in}");
    assert!(fan_in.contains("task exploded"), "{fan_in}");
    assert!(fan_in.contains("SOL flat"), "{fan_in}");
    assert!(
        fan_in.contains(
            "Triggered by: other agents' messages, without a mention (agent handoff 2 of 4)"
        ),
        "{fan_in}"
    );
    assert!(
        prompts[2].contains("(agent handoff 4 of 4)"),
        "{}",
        prompts[2]
    );
    assert!(prompts[2].contains("Final handoff in this round"));
    let executor = prompts_of(&daemon, &sessions_in(&daemon, eve)[0]);
    assert!(
        executor[0].contains("Triggered by: Ada (agent handoff 3 of 4)"),
        "{executor:?}"
    );
    assert!(
        executor[0].contains("Group supervisor: Ada."),
        "{executor:?}"
    );

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn a_supervisor_tagged_back_wakes_once_and_ping_pong_still_stops_at_the_pair_cap() {
    let dir = scratch("supervised-pair");
    let daemon = open(&dir).await;
    let ada = daemon.create_bot("Ada").await;
    let bob = daemon.create_bot("Bob").await;
    let group = create_group(&daemon, "Launch", vec![supervisor(ada), member(bob, false)]).await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;
    send(
        &daemon,
        group,
        &format!("{} chain: Bob>Ada>Bob>Ada>Bob", tag("Ada", ada)),
    )
    .await;
    let notice = |event: &BotEvent| matches!(event, BotEvent::GroupMessage { message, .. } if message.role == Role::Notice);
    if !quiet(&mut events, group).await.iter().any(notice) {
        until(&mut events, notice).await;
    }
    let (messages, _) = history(&daemon, group).await;
    assert_eq!(speakers(&messages), [ada, bob, ada], "{messages:?}");
    assert_eq!(notices(&messages), 1);
    assert_eq!(prompts_of(&daemon, &sessions_in(&daemon, ada)[0]).len(), 2);
    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn a_runaway_chain_through_a_supervisor_still_stops_at_the_depth_cap() {
    let dir = scratch("supervised-chain");
    let daemon = open(&dir).await;
    let mut bots = Vec::new();
    for name in ["Ada", "Bob", "Cy", "Dee"] {
        bots.push(daemon.create_bot(name).await);
    }
    let group = create_group(
        &daemon,
        "Launch",
        [supervisor(bots[0])]
            .into_iter()
            .chain(bots[1..].iter().map(|bot| member(*bot, false)))
            .collect(),
    )
    .await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;
    send(
        &daemon,
        group,
        &format!("{} chain: Bob>Cy>Dee>Ada>Bob>Cy", tag("Ada", bots[0])),
    )
    .await;
    let notice = |event: &BotEvent| matches!(event, BotEvent::GroupMessage { message, .. } if message.role == Role::Notice);
    if !quiet(&mut events, group).await.iter().any(notice) {
        until(&mut events, notice).await;
    }
    let (messages, replying) = history(&daemon, group).await;
    assert!(replying.is_empty());
    assert_eq!(
        speakers(&messages),
        [bots[0], bots[1], bots[2], bots[3], bots[0]],
        "{messages:?}"
    );
    assert_eq!(notices(&messages), 1);
    assert_eq!(
        prompts_of(&daemon, &sessions_in(&daemon, bots[0])[0]).len(),
        2
    );
    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn a_supervisor_that_answers_no_reply_posts_nothing_and_wakes_nobody() {
    let dir = scratch("supervised-silent");
    let daemon = open(&dir).await;
    let ada = daemon.create_bot("Ada").await;
    let bob = daemon.create_bot("Bob").await;
    let group = create_group(&daemon, "Launch", vec![supervisor(ada), member(bob, false)]).await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    send(
        &daemon,
        group,
        &format!("{} say: thanks say: [NO_REPLY]", tag("Bob", bob)),
    )
    .await;
    until(&mut events, ended(group, ada)).await;
    let (messages, replying) = history(&daemon, group).await;
    assert!(replying.is_empty(), "{replying:?}");
    assert_eq!(
        messages
            .iter()
            .map(|message| (author(message), text(message)))
            .collect::<Vec<_>>(),
        [
            (
                None,
                format!("{} say: thanks say: [NO_REPLY]", tag("Bob", bob))
            ),
            (Some(bob), "thanks say: [NO_REPLY]".to_owned()),
        ]
    );
    let prompts = prompts_of(&daemon, &sessions_in(&daemon, ada)[0]);
    assert_eq!(prompts.len(), 1);
    assert!(
        prompts[0].contains(
            "Triggered by: other agents' messages, without a mention (agent handoff 1 of 4)"
        ),
        "{prompts:?}"
    );
    assert_eq!(daemon.agent.commands().len(), 2);

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn clearing_the_chat_during_a_fan_out_drops_the_pending_supervisor_wake() {
    let dir = scratch("supervised-clear");
    let daemon = open(&dir).await;
    let ada = daemon.create_bot("Ada").await;
    let bob = daemon.create_bot("Bob").await;
    let cy = daemon.create_bot("Cy").await;
    let group = create_group(
        &daemon,
        "Launch",
        vec![supervisor(ada), member(bob, false), member(cy, false)],
    )
    .await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    send(&daemon, group, &format!("{} plan hold", tag("Ada", ada))).await;
    daemon.agent.wait_commands(1).await;
    daemon
        .agent
        .release_saying(&format!("{} {} look hold", tag("Bob", bob), tag("Cy", cy)));
    daemon.agent.wait_commands(3).await;
    daemon.agent.release_saying("BTC up");
    let mut seen = Vec::new();
    one_ends(&mut events, group, &[bob, cy], &mut seen).await;
    let (_, replying) = history(&daemon, group).await;
    assert_eq!(replying.len(), 1, "{replying:?}");
    assert!(!replying.contains(&ada));

    daemon.agent.release_saying("hang");
    assert_eq!(
        daemon.request(BotsRequest::ClearGroup(group)).await,
        BotsResponse::Accepted
    );
    let (messages, replying) = history(&daemon, group).await;
    assert!(messages.is_empty(), "{messages:?}");
    assert!(replying.is_empty(), "{replying:?}");
    assert_eq!(prompts_of(&daemon, &sessions_in(&daemon, ada)[0]).len(), 1);
    assert_eq!(daemon.agent.commands().len(), 3);

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}
