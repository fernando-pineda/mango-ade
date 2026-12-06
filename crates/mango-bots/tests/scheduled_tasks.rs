mod support;

use std::fs::DirBuilder;
use std::os::unix::fs::DirBuilderExt;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use mango_bots::{BotsConfig, BotsService, DEFAULT_MAX_WORKERS};
use mango_client::Client;
use mango_protocol::bots::{
    Action, BotId, Bots, BotsError, BotsRequest, BotsResponse, Outcome, Schedule, ScheduledTask,
    ScheduledTaskSpec, TaskRunStatus,
};
use mango_protocol::session::SessionKey;
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use support::{Daemon, FakeHost, NOT_READY, install_provider};

const DELIVERED: &str = "delivered to the bot terminal";

struct TestNode {
    dir: PathBuf,
    host: FakeHost,
    daemon: Daemon,
}

impl TestNode {
    async fn start(label: &str) -> Self {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "mango-bots-tasks-{label}-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&dir)
            .unwrap();
        Self::open(dir, FakeHost::new("local")).await
    }

    async fn open(dir: PathBuf, host: FakeHost) -> Self {
        let socket = dir.join("mango.sock");
        let bots = BotsService::open(
            BotsConfig {
                state_dir: dir.join("bots"),
                providers_file: install_provider(&dir),
                mango_program: PathBuf::from("/bin/true"),
                daemon_socket: socket.clone(),
                composio_base_url: None,
                mcp_home: None,
                task_poll_interval: Some(Duration::from_millis(50)),
                max_workers: DEFAULT_MAX_WORKERS,
                tool_names: Vec::new(),
            },
            host.clone(),
        )
        .unwrap();
        let daemon = Daemon::start(socket, None, bots).await;
        Self { dir, host, daemon }
    }

    async fn reopen(self, change: impl FnOnce(&Connection)) -> Self {
        self.daemon.stop().await;
        change(&Connection::open(self.dir.join("bots/bots.sqlite3")).unwrap());
        Self::open(self.dir, self.host).await
    }

    async fn stop(self) {
        self.daemon.stop().await;
        let _ = std::fs::remove_dir_all(self.dir);
    }

    async fn request(&self, request: BotsRequest) -> BotsResponse {
        self.daemon.request(request).await
    }

    async fn create_bot(&self, name: &str) -> BotId {
        self.daemon.create_bot(name).await
    }

    async fn create_task(&self, bot: BotId, spec: ScheduledTaskSpec) -> ScheduledTask {
        match self.request(BotsRequest::CreateTask { bot, spec }).await {
            BotsResponse::Task(task) => task,
            other => panic!("expected Task, got {other:?}"),
        }
    }

    async fn run_task(&self, bot: BotId, task: u64) -> ScheduledTask {
        match self.request(BotsRequest::RunTask { bot, task }).await {
            BotsResponse::Task(task) => task,
            other => panic!("expected Task, got {other:?}"),
        }
    }

    async fn tasks(&self, bot: BotId) -> Vec<ScheduledTask> {
        match self.request(BotsRequest::ListTasks(bot)).await {
            BotsResponse::Tasks(tasks) => tasks,
            other => panic!("expected Tasks, got {other:?}"),
        }
    }

    async fn task(&self, bot: BotId, id: u64) -> ScheduledTask {
        self.tasks(bot)
            .await
            .into_iter()
            .find(|task| task.id == id)
            .unwrap()
    }

    async fn wait_status(&self, bot: BotId, id: u64, status: TaskRunStatus) -> ScheduledTask {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        loop {
            let task = self.task(bot, id).await;
            if task.last_status == status {
                return task;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "task never reached {status:?}: {task:?}"
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    async fn act(&self, bot: BotId, name: &str, input: Value) -> Outcome {
        self.daemon
            .act(
                bot,
                Action::ToolCall {
                    name: name.to_owned(),
                    input: input.to_string(),
                },
            )
            .await
    }

    fn pasted_tasks(&self) -> Vec<String> {
        self.host
            .pasted()
            .into_iter()
            .filter_map(|(_, text)| {
                text.starts_with("<mango-scheduled-task ")
                    .then(|| text.lines().last().unwrap_or_default().to_owned())
            })
            .collect()
    }
}

fn spec(name: &str, prompt: &str, schedule: Schedule, enabled: bool) -> ScheduledTaskSpec {
    ScheduledTaskSpec {
        name: name.to_owned(),
        prompt: prompt.to_owned(),
        schedule,
        enabled,
    }
}

fn refused(response: &BotsResponse) -> bool {
    matches!(response, BotsResponse::Error(BotsError::Refused(_)))
}

fn now_ms() -> u64 {
    u64::try_from(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis(),
    )
    .unwrap()
}

fn text_of(outcome: &Outcome) -> Value {
    match outcome {
        Outcome::Text(text) => serde_json::from_str(text).unwrap(),
        other => panic!("expected text outcome, got {other:?}"),
    }
}

#[tokio::test]
async fn panel_crud_and_run_now_paste_the_task_into_the_bot_terminal() {
    let node = TestNode::start("crud").await;
    let bot = node.create_bot("Planner").await;

    let created = node
        .create_task(
            bot,
            spec(
                "Daily digest",
                "echo digest",
                Schedule::Cron("0  9 * *   1-5".to_owned()),
                true,
            ),
        )
        .await;
    assert_eq!(
        created.spec.schedule,
        Schedule::Cron("0 9 * * 1-5".to_owned())
    );
    assert_eq!(created.last_status, TaskRunStatus::Idle);
    assert!(created.next_run_ms.is_some_and(|next| next > now_ms()));

    for invalid in [
        spec("Too fast", "echo", Schedule::Every { secs: 30 }, true),
        spec(
            "Bad cron",
            "echo",
            Schedule::Cron("61 * * * *".to_owned()),
            true,
        ),
        spec("No prompt", "  ", Schedule::Manual, true),
    ] {
        let response = node
            .request(BotsRequest::CreateTask { bot, spec: invalid })
            .await;
        assert!(refused(&response), "{response:?}");
    }

    let updated = match node
        .request(BotsRequest::UpdateTask {
            bot,
            task: created.id,
            spec: spec("Daily digest", "echo digest", Schedule::Manual, false),
        })
        .await
    {
        BotsResponse::Task(task) => task,
        other => panic!("expected Task, got {other:?}"),
    };
    assert_eq!(updated.spec.schedule, Schedule::Manual);
    assert!(!updated.spec.enabled);
    assert_eq!(updated.next_run_ms, None);

    let started = node.run_task(bot, created.id).await;
    assert!(matches!(
        started.last_status,
        TaskRunStatus::Queued | TaskRunStatus::Succeeded
    ));
    let done = node
        .wait_status(bot, created.id, TaskRunStatus::Succeeded)
        .await;
    assert_eq!(done.last_output.as_deref(), Some(DELIVERED));
    assert!(done.last_run_ms.is_some());
    let terminal = node.daemon.terminal(bot).await;
    let pasted = node.host.pasted();
    assert_eq!(pasted.len(), 1, "{pasted:?}");
    assert_eq!(pasted[0].0, terminal);
    assert!(
        pasted[0]
            .1
            .starts_with("<mango-scheduled-task name=\"Daily digest\">"),
        "{pasted:?}"
    );
    assert!(pasted[0].1.ends_with("echo digest"), "{pasted:?}");
    let created_terminals = node.host.created();
    assert_eq!(created_terminals.len(), 1);
    assert_eq!(created_terminals[0].0, bot);
    assert_eq!(created_terminals[0].1.name, "Planner");

    let failing = node
        .create_task(bot, spec("Broken", "echo broken", Schedule::Manual, true))
        .await;
    node.host.fail_next_prompt("the terminal exploded");
    node.run_task(bot, failing.id).await;
    let failed = node
        .wait_status(bot, failing.id, TaskRunStatus::Failed)
        .await;
    assert_eq!(failed.last_output.as_deref(), Some("the terminal exploded"));
    assert_eq!(node.host.pasted().len(), 1);

    assert_eq!(
        node.request(BotsRequest::DeleteTask {
            bot,
            task: failing.id,
        })
        .await,
        BotsResponse::Accepted
    );
    assert_eq!(
        node.tasks(bot)
            .await
            .iter()
            .map(|task| task.id)
            .collect::<Vec<_>>(),
        vec![created.id]
    );
    node.stop().await;
}

#[tokio::test]
async fn deliveries_wait_for_a_ready_terminal_and_keep_their_order() {
    let node = TestNode::start("not-ready").await;
    let bot = node.create_bot("Busy").await;
    let first = node
        .create_task(bot, spec("First", "echo first", Schedule::Manual, true))
        .await;
    let second = node
        .create_task(bot, spec("Second", "echo second", Schedule::Manual, true))
        .await;

    node.host.fail_next_prompt(NOT_READY);
    assert_eq!(
        node.run_task(bot, first.id).await.last_status,
        TaskRunStatus::Queued
    );
    assert_eq!(
        node.run_task(bot, second.id).await.last_status,
        TaskRunStatus::Queued
    );
    let again = node
        .request(BotsRequest::RunTask {
            bot,
            task: second.id,
        })
        .await;
    assert!(refused(&again), "{again:?}");
    assert!(node.host.pasted().is_empty());
    assert_eq!(
        node.task(bot, first.id).await.last_status,
        TaskRunStatus::Running
    );
    assert_eq!(
        node.task(bot, second.id).await.last_status,
        TaskRunStatus::Queued
    );

    node.host.wait_pasted(2).await;
    node.wait_status(bot, second.id, TaskRunStatus::Succeeded)
        .await;
    assert_eq!(
        node.task(bot, first.id).await.last_status,
        TaskRunStatus::Succeeded
    );
    assert_eq!(node.pasted_tasks(), vec!["echo first", "echo second"]);
    node.stop().await;
}

#[tokio::test]
async fn bot_tools_manage_only_their_own_scheduled_tasks() {
    let node = TestNode::start("tools").await;
    let bot = node.create_bot("Scheduler").await;
    let other = node.create_bot("Other").await;
    let foreign = node
        .create_task(
            other,
            spec("Foreign", "echo foreign", Schedule::Manual, true),
        )
        .await;

    let created = text_of(
        &node
            .act(
                bot,
                "schedule_create",
                json!({ "name": "Standup", "prompt": "echo standup", "cron": "30 9 * * mon-fri" }),
            )
            .await,
    );
    let id = created["id"].as_u64().unwrap();
    assert_eq!(created["schedule"], json!({ "cron": "30 9 * * mon-fri" }));
    assert_eq!(created["enabled"], json!(true));

    let both = node
        .act(
            bot,
            "schedule_create",
            json!({ "name": "Both", "prompt": "echo", "cron": "* * * * *", "every_seconds": 60 }),
        )
        .await;
    assert!(matches!(both, Outcome::Failed(_)), "{both:?}");

    let updated = text_of(
        &node
            .act(
                bot,
                "schedule_update",
                json!({ "id": id, "every_seconds": 3600, "enabled": false }),
            )
            .await,
    );
    assert_eq!(updated["schedule"], json!({ "every_seconds": 3600 }));
    assert_eq!(updated["enabled"], json!(false));
    assert_eq!(updated["prompt"], json!("echo standup"));

    let listed = text_of(&node.act(bot, "schedule_list", json!({})).await);
    assert_eq!(listed.as_array().unwrap().len(), 1);
    assert_eq!(listed[0]["name"], json!("Standup"));

    let temporary = text_of(
        &node
            .act(
                bot,
                "schedule_create",
                json!({ "name": "Temp", "prompt": "echo temp" }),
            )
            .await,
    );
    assert_eq!(temporary["schedule"], json!({ "manual": true }));
    let deleted = node
        .act(bot, "schedule_delete", json!({ "id": temporary["id"] }))
        .await;
    assert!(matches!(deleted, Outcome::Text(_)), "{deleted:?}");
    for tool in ["schedule_delete", "schedule_run", "schedule_update"] {
        let denied = node.act(bot, tool, json!({ "id": foreign.id })).await;
        assert!(
            matches!(&denied, Outcome::Failed(reason) if reason.contains("no scheduled task")),
            "{tool}: {denied:?}"
        );
    }

    let queued = text_of(&node.act(bot, "schedule_run", json!({ "id": id })).await);
    assert_eq!(queued["last_status"], json!("queued"));
    node.wait_status(bot, id, TaskRunStatus::Succeeded).await;
    assert_eq!(node.pasted_tasks(), vec!["echo standup"]);
    assert_eq!(
        node.task(other, foreign.id).await.last_status,
        TaskRunStatus::Idle
    );
    assert_eq!(node.host.created().len(), 1);

    let stranger = Client::connect_unix_as(&node.daemon.socket, Some(SessionKey("999".to_owned())))
        .await
        .unwrap()
        .request::<Bots>(BotsRequest::Act(Action::ToolCall {
            name: "schedule_list".to_owned(),
            input: "{}".to_owned(),
        }))
        .await;
    assert!(stranger.is_err(), "{stranger:?}");
    let owner = node
        .request(BotsRequest::Act(Action::ToolCall {
            name: "schedule_list".to_owned(),
            input: "{}".to_owned(),
        }))
        .await;
    assert!(refused(&owner), "{owner:?}");
    node.stop().await;
}

#[tokio::test]
async fn due_slots_run_once_and_missed_slots_are_skipped() {
    let node = TestNode::start("slots").await;
    let bot = node.create_bot("Clock").await;
    let due = node
        .create_task(
            bot,
            spec("Due", "echo due", Schedule::Every { secs: 3600 }, true),
        )
        .await;
    let missed = node
        .create_task(
            bot,
            spec(
                "Missed",
                "echo missed",
                Schedule::Every { secs: 3600 },
                true,
            ),
        )
        .await;
    let interrupted = node
        .create_task(
            bot,
            spec("Interrupted", "echo interrupted", Schedule::Manual, true),
        )
        .await;

    let now = now_ms();
    let node = node
        .reopen(|db| {
            db.execute(
                "UPDATE scheduled_tasks SET anchor_ms = ?2 WHERE id = ?1",
                params![due.id, now - 3_601_000],
            )
            .unwrap();
            db.execute(
                "UPDATE scheduled_tasks SET anchor_ms = ?2 WHERE id = ?1",
                params![missed.id, now - 9_000_000],
            )
            .unwrap();
            db.execute(
                "UPDATE scheduled_tasks SET last_status = 'running' WHERE id = ?1",
                [interrupted.id],
            )
            .unwrap();
        })
        .await;

    let ran = node
        .wait_status(bot, due.id, TaskRunStatus::Succeeded)
        .await;
    assert_eq!(ran.last_output.as_deref(), Some(DELIVERED));
    assert!(
        ran.next_run_ms
            .is_some_and(|next| next > now_ms() + 3_000_000)
    );

    let skipped = node
        .wait_status(bot, missed.id, TaskRunStatus::Skipped)
        .await;
    assert!(
        skipped
            .last_output
            .as_deref()
            .is_some_and(|output| output.starts_with("skipped: ")),
        "{skipped:?}"
    );
    assert_eq!(skipped.last_run_ms, None);

    let reset = node.task(bot, interrupted.id).await;
    assert_eq!(reset.last_status, TaskRunStatus::Failed);
    assert_eq!(
        reset.last_output.as_deref(),
        Some("the daemon restarted before the run finished")
    );

    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(node.pasted_tasks(), vec!["echo due"]);
    node.stop().await;
}

#[tokio::test]
async fn legacy_automated_tasks_become_prompts_and_the_old_table_is_dropped() {
    let node = TestNode::start("legacy").await;
    let bot = node.create_bot("Legacy").await;
    let node = node
        .reopen(|db| {
            db.execute_batch(
                "CREATE TABLE automated_tasks (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    bot INTEGER NOT NULL REFERENCES bots (id) ON DELETE CASCADE,
                    name TEXT NOT NULL,
                    toolkit TEXT NOT NULL,
                    action TEXT NOT NULL,
                    params_json TEXT NOT NULL,
                    schedule_secs INTEGER NOT NULL,
                    enabled INTEGER NOT NULL,
                    last_run_ms INTEGER,
                    last_status TEXT NOT NULL DEFAULT 'idle',
                    last_output TEXT
                );",
            )
            .unwrap();
            db.execute(
                "INSERT INTO automated_tasks VALUES (7, ?1, 'Sync issues', 'github', 'GITHUB_LIST_ITEMS', '{\"repo\":\"mango-ade\"}', 0, 1, NULL, 'idle', NULL)",
                [bot.0],
            )
            .unwrap();
            db.execute(
                "INSERT INTO automated_tasks VALUES (9, ?1, 'Post update', 'slack', 'SLACK_SEND_MESSAGE', '{}', 30, 0, 1700000000000, 'succeeded', 'sent')",
                [bot.0],
            )
            .unwrap();
        })
        .await;

    let tasks = node.tasks(bot).await;
    assert_eq!(tasks.len(), 2);
    assert_eq!(tasks[0].id, 7);
    assert_eq!(tasks[0].spec.name, "Sync issues");
    assert_eq!(tasks[0].spec.schedule, Schedule::Manual);
    assert!(tasks[0].spec.enabled);
    for expected in [
        "`GITHUB_LIST_ITEMS`",
        "`github`",
        "composio_execute",
        "{\"repo\":\"mango-ade\"}",
    ] {
        assert!(
            tasks[0].spec.prompt.contains(expected),
            "{}",
            tasks[0].spec.prompt
        );
    }
    assert_eq!(tasks[1].id, 9);
    assert_eq!(tasks[1].spec.schedule, Schedule::Every { secs: 60 });
    assert!(!tasks[1].spec.enabled);
    assert_eq!(tasks[1].last_status, TaskRunStatus::Succeeded);
    assert_eq!(tasks[1].last_run_ms, Some(1_700_000_000_000));
    assert_eq!(tasks[1].last_output.as_deref(), Some("sent"));
    assert!(tasks[1].spec.prompt.contains("`SLACK_SEND_MESSAGE`"));

    let node = node
        .reopen(|db| {
            let legacy: i64 = db
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE name = 'automated_tasks'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(legacy, 0);
        })
        .await;
    assert_eq!(node.tasks(bot).await.len(), 2);
    node.stop().await;
}
