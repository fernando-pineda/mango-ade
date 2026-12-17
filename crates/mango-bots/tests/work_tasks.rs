mod support;

use std::fs::DirBuilder;
use std::os::unix::fs::DirBuilderExt;
use std::path::PathBuf;
use std::time::Duration;

use mango_bots::{
    BotsConfig, BotsService, DEFAULT_COMPACT_AFTER, DEFAULT_COMPACT_MIN_MESSAGES,
    DEFAULT_MAX_WORKERS, DEFAULT_TURN_IDLE_TIMEOUT,
};
use mango_protocol::bots::{
    Action, BotId, BotsError, BotsRequest, BotsResponse, Outcome, WorkTask, WorkTaskPatch,
    WorkTaskPriority, WorkTaskSpec, WorkTaskStatus,
};
use mango_protocol::session::SessionId;
use serde_json::{Value, json};
use support::{Daemon, FakeAgent, FakeHost};

async fn start() -> (PathBuf, Daemon) {
    let dir = std::env::temp_dir().join(format!("mango-bots-work-tasks-{}", std::process::id()));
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
            task_poll_interval: Some(Duration::from_secs(60)),
            compact_after: DEFAULT_COMPACT_AFTER,
            compact_min_messages: DEFAULT_COMPACT_MIN_MESSAGES,
            turn_idle_timeout: DEFAULT_TURN_IDLE_TIMEOUT,
            side_reply_timeout: Duration::ZERO,
            max_workers: DEFAULT_MAX_WORKERS,
        },
        FakeHost::new("local"),
    )
    .unwrap();
    let daemon = Daemon::start(socket, None, bots, agent).await;
    (dir, daemon)
}

async fn task_of(daemon: &Daemon, request: BotsRequest) -> WorkTask {
    match daemon.request(request).await {
        BotsResponse::WorkTask(task) => task,
        other => panic!("expected WorkTask, got {other:?}"),
    }
}

async fn board(daemon: &Daemon) -> Vec<WorkTask> {
    match daemon.request(BotsRequest::ListWorkTasks).await {
        BotsResponse::WorkTasks(tasks) => tasks,
        other => panic!("expected WorkTasks, got {other:?}"),
    }
}

async fn worker(daemon: &Daemon, bot: BotId, name: &str) -> SessionId {
    match daemon
        .request(BotsRequest::CreateWorker {
            bot,
            name: name.to_owned(),
            cwd: None,
            command: vec!["cat".to_owned()],
        })
        .await
    {
        BotsResponse::Worker(info) => info.id,
        other => panic!("expected Worker, got {other:?}"),
    }
}

async fn tool(daemon: &Daemon, bot: BotId, name: &str, input: Value) -> Outcome {
    daemon
        .act(
            bot,
            Action::ToolCall {
                name: name.to_owned(),
                input: input.to_string(),
            },
        )
        .await
}

fn json_of(outcome: &Outcome) -> Value {
    match outcome {
        Outcome::Text(text) => serde_json::from_str(text).unwrap(),
        other => panic!("expected text, got {other:?}"),
    }
}

fn failed(outcome: &Outcome, reason: &str) -> bool {
    matches!(outcome, Outcome::Failed(text) if text.contains(reason))
}

#[tokio::test]
async fn the_owner_and_agents_share_one_board_and_agents_touch_only_their_tasks() {
    let (dir, daemon) = start().await;
    let lead = daemon.create_bot("Lead").await;
    let other = daemon.create_bot("Other").await;
    let builder = worker(&daemon, lead, "builder").await;
    let stranger = worker(&daemon, other, "stranger").await;

    let owner_task = task_of(
        &daemon,
        BotsRequest::CreateWorkTask(WorkTaskSpec {
            title: "  Plan the release  ".to_owned(),
            description: String::new(),
            status: WorkTaskStatus::Backlog,
            priority: WorkTaskPriority::High,
            bot: None,
            worker: Some(stranger),
            worker_name: None,
        }),
    )
    .await;
    assert_eq!(owner_task.spec.title, "Plan the release");
    assert_eq!(owner_task.spec.worker_name.as_deref(), Some("stranger"));

    let created = json_of(
        &tool(
            &daemon,
            lead,
            "task_create",
            json!({ "title": "Build the board", "priority": "high", "worker_session_id": builder.0 }),
        )
        .await,
    );
    let id = created["id"].as_u64().unwrap();
    assert_eq!(created["status"], json!("backlog"));
    assert_eq!(created["bot_id"], json!(lead.0));
    assert_eq!(created["worker_name"], json!("builder"));

    let moved = json_of(
        &tool(
            &daemon,
            lead,
            "task_update",
            json!({ "id": id, "status": "backlog", "position": 0 }),
        )
        .await,
    );
    assert_eq!(moved["status"], json!("backlog"));
    let titles: Vec<String> = board(&daemon)
        .await
        .into_iter()
        .map(|task| task.spec.title)
        .collect();
    assert_eq!(titles, ["Build the board", "Plan the release"]);

    let reviewed = json_of(
        &tool(
            &daemon,
            lead,
            "task_update",
            json!({ "id": id, "status": "review", "worker_session_id": null }),
        )
        .await,
    );
    assert_eq!(reviewed["status"], json!("review"));
    assert_eq!(reviewed["worker_session_id"], Value::Null);
    assert_eq!(reviewed["worker_name"], Value::Null);
    assert_eq!(reviewed["title"], json!("Build the board"));

    let foreign_worker = tool(
        &daemon,
        lead,
        "task_update",
        json!({ "id": id, "worker_session_id": stranger.0 }),
    )
    .await;
    assert!(
        failed(&foreign_worker, "not one of your workers"),
        "{foreign_worker:?}"
    );
    for name in ["task_update", "task_delete"] {
        let denied = tool(&daemon, lead, name, json!({ "id": owner_task.id })).await;
        assert!(failed(&denied, "not yours"), "{name}: {denied:?}");
    }
    let bad_status = tool(
        &daemon,
        lead,
        "task_create",
        json!({ "title": "x", "status": "doing" }),
    )
    .await;
    assert!(
        failed(&bad_status, "status must be one of"),
        "{bad_status:?}"
    );

    let listed = json_of(&tool(&daemon, lead, "task_list", json!({})).await);
    assert_eq!(listed.as_array().unwrap().len(), 1);
    assert_eq!(listed[0]["id"], json!(id));
    let none = json_of(&tool(&daemon, lead, "task_list", json!({ "status": "done" })).await);
    assert_eq!(none, json!([]));

    let renamed = task_of(
        &daemon,
        BotsRequest::UpdateWorkTask {
            task: id,
            patch: WorkTaskPatch {
                title: Some("Ship the board".to_owned()),
                ..WorkTaskPatch::default()
            },
        },
    )
    .await;
    assert_eq!(renamed.spec.status, WorkTaskStatus::Review);
    assert_eq!(renamed.spec.bot, Some(lead));

    let done = task_of(
        &daemon,
        BotsRequest::MoveWorkTask {
            task: id,
            status: WorkTaskStatus::Done,
            index: 0,
        },
    )
    .await;
    assert_eq!(done.spec.status, WorkTaskStatus::Done);

    let gone_worker = daemon
        .request(BotsRequest::UpdateWorkTask {
            task: owner_task.id,
            patch: WorkTaskPatch {
                worker: Some(Some(SessionId(9999))),
                ..WorkTaskPatch::default()
            },
        })
        .await;
    assert!(
        matches!(&gone_worker, BotsResponse::Error(BotsError::Refused(reason)) if reason.contains("not running")),
        "{gone_worker:?}"
    );

    let deleted = tool(&daemon, lead, "task_delete", json!({ "id": id })).await;
    assert!(matches!(deleted, Outcome::Text(_)), "{deleted:?}");
    assert_eq!(
        daemon
            .request(BotsRequest::DeleteWorkTask(owner_task.id))
            .await,
        BotsResponse::Accepted
    );
    assert!(board(&daemon).await.is_empty());

    daemon.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}
