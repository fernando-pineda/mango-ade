mod support;

use std::collections::HashSet;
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
    Action, BotEvent, BotId, Bots, BotsError, BotsRequest, BotsResponse, ChatMessage, Folder,
    FolderId, Group, GroupId, GroupMember, GroupSpec, ListedGroup, Outcome, Part, Role,
};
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
            side_reply_timeout: DEFAULT_SIDE_REPLY_TIMEOUT,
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
    assert_eq!(
        replies(&messages),
        [(ada, format!("ok: User: {} hi", tag("Ada", ada)))]
    );
    let prompt = &daemon.agent.prompts()[0];
    assert!(prompt.contains("<mango-group>"), "{prompt}");
    assert!(
        prompt.contains(&format!("- {} (you)", tag("Ada", ada))),
        "{prompt}"
    );
    assert!(
        prompt.contains(&format!("- {}\n", tag("Bob", bob))),
        "{prompt}"
    );
    assert!(
        prompt.contains(&format!("User: {} hi", tag("Zed", outsider))),
        "{prompt}"
    );
    assert!(sessions_in(&daemon, bob).is_empty());
    assert!(sessions_in(&daemon, outsider).is_empty());

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn an_agent_wakes_a_teammate_only_by_mentioning_it_and_ping_pong_stops_at_the_hop_cap() {
    let dir = scratch("hops");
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
    let handoff = format!("{} your turn", tag("Bob", bob));
    assert_eq!(
        messages
            .iter()
            .skip(1)
            .map(|message| (author(message), text(message)))
            .collect::<Vec<_>>(),
        [
            (Some(ada), handoff.clone()),
            (Some(bob), format!("ok: Ada: {handoff}")),
        ]
    );
    assert_eq!(
        daemon.request(BotsRequest::ClearGroup(group)).await,
        BotsResponse::Accepted
    );

    let both = format!("{} {} ping", tag("Ada", ada), tag("Bob", bob)).replace("[@", "<@");
    send(&daemon, group, &format!("{} say: {both}", tag("Ada", ada))).await;
    let notice = |event: &BotEvent| matches!(event, BotEvent::GroupMessage { message, .. } if message.role == Role::Notice);
    if !quiet(&mut events, group).await.iter().any(notice) {
        until(&mut events, notice).await;
    }
    let (messages, _) = history(&daemon, group).await;
    let members: Vec<Option<BotId>> = messages
        .iter()
        .filter(|message| matches!(message.role, Role::Member { .. }))
        .map(author)
        .collect();
    assert_eq!(members.len(), 9, "{messages:?}");
    assert!(
        members.windows(2).all(|pair| pair[0] != pair[1]),
        "{members:?}"
    );
    assert_eq!(
        messages
            .iter()
            .filter(|message| message.role == Role::Notice)
            .count(),
        1
    );
    assert_eq!(messages.last().unwrap().role, Role::Notice);

    send(&daemon, group, &format!("{} again", tag("Bob", bob))).await;
    quiet(&mut events, group).await;
    let (messages, _) = history(&daemon, group).await;
    assert_eq!(author(messages.last().unwrap()), Some(bob));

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
        [(ada, format!("ok: User: {} hi", tag("Ada", ada)))]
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
            (Some(ada), format!("ok: User: {} back", tag("Ada", ada))),
        ]
    );

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}
