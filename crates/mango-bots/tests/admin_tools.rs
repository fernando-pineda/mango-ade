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
    Action, Bot, BotEvent, BotId, BotSpec, Bots, BotsRequest, BotsResponse, FolderId, ListedBot,
    Outcome,
};
use serde_json::{Value, json};
use support::{Daemon, FakeAgent, FakeHost, bot_spec};

const PLACE: &str = "local";

fn scratch(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("mango-bots-admin-{label}-{}", std::process::id()));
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

async fn organization_changed(events: &mut Events<'_, Bots>) {
    tokio::time::timeout(Duration::from_secs(20), async {
        while events.next().await.unwrap().unwrap() != BotEvent::OrganizationChanged {}
    })
    .await
    .expect("no live organization event");
}

async fn call(daemon: &Daemon, bot: BotId, tool: &str, input: Value) -> Result<Value, String> {
    match daemon
        .act(
            bot,
            Action::ToolCall {
                name: tool.to_owned(),
                input: input.to_string(),
            },
        )
        .await
    {
        Outcome::Text(text) => Ok(serde_json::from_str(&text).unwrap()),
        Outcome::Failed(reason) => Err(reason),
        other => panic!("unexpected outcome {other:?}"),
    }
}

async fn listed(daemon: &Daemon) -> Vec<ListedBot> {
    match daemon.request(BotsRequest::List).await {
        BotsResponse::Bots(bots) => bots,
        other => panic!("expected Bots, got {other:?}"),
    }
}

async fn bot(daemon: &Daemon, id: BotId) -> (Bot, Option<FolderId>) {
    let found = listed(daemon)
        .await
        .into_iter()
        .find(|listed| listed.bot.id == id)
        .expect("the agent is listed");
    (found.bot, found.folder)
}

async fn memory(daemon: &Daemon, id: BotId) -> Vec<String> {
    match daemon.request(BotsRequest::Memory(id)).await {
        BotsResponse::Memory(memory) => memory,
        other => panic!("expected Memory, got {other:?}"),
    }
}

fn refused(result: Result<Value, String>, reason: &str) {
    match result {
        Err(error) => assert!(error.contains(reason), "{error}"),
        Ok(value) => panic!("expected a refusal containing {reason:?}, got {value}"),
    }
}

async fn unrestricted(daemon: &Daemon, name: &str) -> BotId {
    let spec = BotSpec {
        provider: "flagged".to_owned(),
        ..bot_spec(name)
    };
    match daemon.request(BotsRequest::Create(spec)).await {
        BotsResponse::Bot(bot) => bot.id,
        other => panic!("expected Bot, got {other:?}"),
    }
}

fn id(value: &Value) -> u64 {
    value["id"].as_u64().unwrap()
}

#[tokio::test]
async fn manage_bot_applies_agent_and_memory_changes_at_once_without_asking() {
    let dir = scratch("bots");
    let daemon = open(&dir).await;
    let ada = unrestricted(&daemon, "Ada").await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    let created = call(
        &daemon,
        ada,
        "manage_bot",
        json!({ "action": "create", "name": "Bob", "provider": "fake", "soul": "calm", "orchestrate": false, "notifications": false }),
    )
    .await
    .unwrap();
    organization_changed(&mut events).await;
    let bob = BotId(id(&created["created"]));
    assert_eq!(created["created"]["orchestrate"], false);
    assert_eq!(created["created"]["notifications"], false);
    assert_eq!(created["created"]["folder_id"], Value::Null);
    let (stored, folder) = bot(&daemon, bob).await;
    assert_eq!(
        (
            stored.spec.soul.as_str(),
            stored.spec.orchestrate,
            stored.spec.notifications,
            folder
        ),
        ("calm", false, false, None)
    );

    let updated = call(
        &daemon,
        ada,
        "manage_bot",
        json!({ "action": "update", "soul": "curious", "model": "m2", "orchestrate": false, "notifications": false }),
    )
    .await
    .unwrap();
    assert_eq!(id(&updated["updated"]), ada.0);
    let (me, _) = bot(&daemon, ada).await;
    assert_eq!(
        (
            me.spec.soul.as_str(),
            me.spec.model.as_deref(),
            me.spec.orchestrate,
            me.spec.notifications
        ),
        ("curious", Some("m2"), false, false)
    );

    let folder = call(
        &daemon,
        ada,
        "manage_folder",
        json!({ "action": "create", "name": "Ops" }),
    )
    .await
    .unwrap();
    let ops = id(&folder["created"]);
    let moved = call(
        &daemon,
        ada,
        "manage_bot",
        json!({ "action": "update", "bot": format!("{PLACE}:{}", bob.0), "folder": ops, "name": "Bobby" }),
    )
    .await
    .unwrap();
    assert_eq!(moved["updated"]["folder_name"], "Ops");
    assert_eq!(bot(&daemon, bob).await.0.spec.name, "Bobby");
    assert_eq!(bot(&daemon, bob).await.1, Some(FolderId(ops)));
    call(
        &daemon,
        ada,
        "manage_bot",
        json!({ "action": "update", "bot": bob.0, "folder": "root" }),
    )
    .await
    .unwrap();
    assert_eq!(bot(&daemon, bob).await.1, None);

    for text in ["likes tea", "ships on fridays"] {
        call(
            &daemon,
            ada,
            "manage_bot",
            json!({ "action": "add_memory", "bot": bob.0, "text": text }),
        )
        .await
        .unwrap();
    }
    call(
        &daemon,
        ada,
        "manage_bot",
        json!({ "action": "update_memory", "bot": bob.0, "index": 1, "text": "likes coffee" }),
    )
    .await
    .unwrap();
    let left = call(
        &daemon,
        ada,
        "manage_bot",
        json!({ "action": "delete_memory", "bot": bob.0, "index": 2 }),
    )
    .await
    .unwrap();
    assert_eq!(left["memory"], json!(["likes coffee"]));
    assert_eq!(memory(&daemon, bob).await, ["likes coffee"]);
    call(
        &daemon,
        ada,
        "manage_bot",
        json!({ "action": "add_memory", "text": "mine" }),
    )
    .await
    .unwrap();
    assert_eq!(memory(&daemon, ada).await, ["mine"]);

    refused(
        call(
            &daemon,
            ada,
            "manage_bot",
            json!({ "action": "update", "bot": bob.0, "provider": "nope" }),
        )
        .await,
        "unknown provider nope",
    );
    refused(
        call(
            &daemon,
            ada,
            "manage_bot",
            json!({ "action": "update", "bot": "vps:2", "soul": "x" }),
        )
        .await,
        "another machine",
    );
    refused(
        call(
            &daemon,
            ada,
            "manage_bot",
            json!({ "action": "update", "bot": bob.0, "workspace": "relative/dir" }),
        )
        .await,
        "absolute",
    );
    refused(
        call(
            &daemon,
            ada,
            "manage_bot",
            json!({ "action": "create", "name": "  ", "provider": "fake" }),
        )
        .await,
        "name cannot be empty",
    );
    refused(
        call(
            &daemon,
            ada,
            "manage_bot",
            json!({ "action": "delete_memory", "bot": bob.0, "index": 5 }),
        )
        .await,
        "does not exist",
    );
    refused(
        call(
            &daemon,
            ada,
            "manage_bot",
            json!({ "action": "delete", "bot": ada.0 }),
        )
        .await,
        "cannot delete itself",
    );
    assert_eq!(bot(&daemon, bob).await.0.spec.soul, "calm");

    call(
        &daemon,
        ada,
        "manage_bot",
        json!({ "action": "delete", "bot": bob.0 }),
    )
    .await
    .unwrap();
    assert!(
        listed(&daemon)
            .await
            .iter()
            .all(|listed| listed.bot.id != bob)
    );

    let locked = daemon.create_bot("Locked").await;
    refused(
        call(
            &daemon,
            locked,
            "manage_bot",
            json!({ "action": "create", "name": "Escape", "provider": "flagged" }),
        )
        .await,
        "restricted provider fake",
    );
    assert!(
        !listed(&daemon)
            .await
            .iter()
            .any(|listed| listed.bot.spec.name == "Escape")
    );

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn manage_folder_and_manage_group_organize_this_machine_and_folders_never_delete_members() {
    let dir = scratch("organize");
    let daemon = open(&dir).await;
    let ada = unrestricted(&daemon, "Ada").await;
    let bob = unrestricted(&daemon, "Bob").await;
    let mut phone = Client::connect_unix(&daemon.socket).await.unwrap();
    let mut events = watch(&mut phone).await;

    let ops = id(&call(
        &daemon,
        ada,
        "manage_folder",
        json!({ "action": "create", "name": "Ops" }),
    )
    .await
    .unwrap()["created"]);
    organization_changed(&mut events).await;
    let created = call(
        &daemon,
        ada,
        "manage_group",
        json!({
            "action": "create",
            "name": "Launch",
            "members": [{ "bot": ada.0, "supervise_agents": true }, { "bot": format!("{PLACE}:{}", bob.0), "reply_without_mention": true }],
            "folder": ops,
        }),
    )
    .await
    .unwrap();
    let group = id(&created["created"]);
    assert_eq!(created["created"]["folder_name"], "Ops");
    assert_eq!(
        created["created"]["members"][1]["reply_without_mention"],
        true
    );
    assert_eq!(
        (
            created["created"]["members"][0]["supervise_agents"].as_bool(),
            created["created"]["members"][1]["supervise_agents"].as_bool()
        ),
        (Some(true), Some(false))
    );
    let mine: Value = match daemon
        .act(
            ada,
            Action::ToolCall {
                name: "groups".to_owned(),
                input: "{}".to_owned(),
            },
        )
        .await
    {
        Outcome::Text(text) => serde_json::from_str(&text).unwrap(),
        other => panic!("unexpected outcome {other:?}"),
    };
    assert_eq!(
        (
            mine[0]["folder_id"].as_u64(),
            mine[0]["folder_name"].as_str()
        ),
        (Some(ops), Some("Ops"))
    );

    call(
        &daemon,
        ada,
        "manage_folder",
        json!({ "action": "move_bot", "bot": ada.0, "folder": ops }),
    )
    .await
    .unwrap();
    let listing = match daemon.act(bob, Action::Bots).await {
        Outcome::Text(text) => text,
        other => panic!("unexpected outcome {other:?}"),
    };
    assert!(
        listing.contains(&format!("folder_id={ops} folder_name=Ops")),
        "{listing}"
    );
    assert!(
        listing.contains(&format!("folders on this machine: Ops (folder_id={ops})")),
        "{listing}"
    );

    let updated = call(
        &daemon,
        ada,
        "manage_group",
        json!({ "action": "update", "group": group, "name": "Ship", "remove_members": [bob.0], "folder": "root" }),
    )
    .await
    .unwrap();
    assert_eq!(updated["updated"]["name"], "Ship");
    assert_eq!(updated["updated"]["folder_id"], Value::Null);
    assert_eq!(updated["updated"]["members"].as_array().unwrap().len(), 1);
    assert_eq!(updated["updated"]["members"][0]["supervise_agents"], true);
    call(
        &daemon,
        ada,
        "manage_folder",
        json!({ "action": "move_group", "group": group, "folder": ops }),
    )
    .await
    .unwrap();
    call(
        &daemon,
        ada,
        "manage_folder",
        json!({ "action": "rename", "folder": ops, "name": "Operations" }),
    )
    .await
    .unwrap();

    call(
        &daemon,
        ada,
        "manage_folder",
        json!({ "action": "delete", "folder": ops }),
    )
    .await
    .unwrap();
    assert_eq!(bot(&daemon, ada).await.1, None);
    assert_eq!(listed(&daemon).await.len(), 2);
    let (folders, groups) = match daemon.request(BotsRequest::Organization).await {
        BotsResponse::Organization { folders, groups } => (folders, groups),
        other => panic!("expected Organization, got {other:?}"),
    };
    assert!(folders.is_empty());
    assert_eq!((groups.len(), groups[0].group.folder), (1, None));

    refused(
        call(
            &daemon,
            ada,
            "manage_group",
            json!({ "action": "create", "name": "Ghosts", "members": [{ "bot": 99 }] }),
        )
        .await,
        "99",
    );
    refused(
        call(
            &daemon,
            ada,
            "manage_folder",
            json!({ "action": "move_bot", "bot": ada.0, "folder": 77 }),
        )
        .await,
        "folder 77 does not exist",
    );
    refused(
        call(
            &daemon,
            ada,
            "manage_group",
            json!({ "action": "delete", "group": "vps:1" }),
        )
        .await,
        "another machine",
    );
    call(
        &daemon,
        ada,
        "manage_group",
        json!({ "action": "delete", "group": group }),
    )
    .await
    .unwrap();
    assert_eq!(listed(&daemon).await.len(), 2);

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn the_organization_note_reaches_the_session_and_is_resent_only_when_it_changes() {
    let dir = scratch("note");
    let daemon = open(&dir).await;
    let ada = unrestricted(&daemon, "Ada").await;
    let ops = match daemon
        .request(BotsRequest::CreateFolder {
            name: "Ops".to_owned(),
        })
        .await
    {
        BotsResponse::Folder(folder) => folder.id,
        other => panic!("expected Folder, got {other:?}"),
    };
    daemon
        .request(BotsRequest::MoveBot {
            bot: ada,
            folder: Some(ops),
        })
        .await;
    daemon.act(ada, Action::Bots).await;
    daemon.act(ada, Action::Bots).await;
    daemon
        .request(BotsRequest::MoveBot {
            bot: ada,
            folder: None,
        })
        .await;
    daemon.act(ada, Action::Bots).await;

    let prompts = daemon.agent.prompts();
    assert!(
        prompts[0].contains(&format!("you are in folder Ops (id {})", ops.0)),
        "{}",
        prompts[0]
    );
    assert!(
        !prompts[1].contains("<mango-organization>"),
        "{}",
        prompts[1]
    );
    assert!(
        prompts[2].contains("you are in no folder (root)"),
        "{}",
        prompts[2]
    );

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}
