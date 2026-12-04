mod support;

use std::fs::DirBuilder;
use std::net::{Ipv4Addr, SocketAddr};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use mango_bots::{
    BotNotification, BotsConfig, BotsService, DEFAULT_COMPACT_AFTER, DEFAULT_COMPACT_MIN_MESSAGES,
    DEFAULT_MAX_WORKERS, DEFAULT_REFRESH, Host, NewWorker,
};
use mango_client::Client;
use mango_daemon::{DaemonConfig, Services, serve_until};
use mango_protocol::bots::{
    Action, Avatar, BotEvent, BotId, BotSpec, Bots, BotsError, BotsRequest, BotsResponse, Computer,
    Outcome, Part, Role, Schedule, ScheduledTask, ScheduledTaskSpec, TaskRunStatus,
};
use mango_protocol::session::{OwnedSession, SessionId, SessionInfo};
use mango_transport::{IdentityError, IdentitySource, LocalNode, PeerNode, UserId};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use support::FakeAgent;
use tokio::sync::oneshot;

const OWNER: UserId = UserId(5301);

#[derive(Clone)]
struct LocalIdentity;

impl IdentitySource for LocalIdentity {
    async fn local(&self) -> Result<LocalNode, IdentityError> {
        Ok(LocalNode {
            user: OWNER,
            ipv4: Ipv4Addr::LOCALHOST,
        })
    }

    async fn whois(&self, _peer: SocketAddr) -> Result<Option<UserId>, IdentityError> {
        Ok(Some(OWNER))
    }

    async fn peers(&self) -> Result<Vec<PeerNode>, IdentityError> {
        Ok(Vec::new())
    }
}

#[derive(Clone, Default)]
struct TestHost {
    notifications: Arc<Mutex<Vec<BotNotification>>>,
}

impl Host for TestHost {
    async fn agents(&self) -> Result<Vec<OwnedSession>, String> {
        Ok(Vec::new())
    }

    async fn create_agent(&self, _bot: BotId, _worker: NewWorker) -> Result<SessionInfo, String> {
        Err("not implemented".to_owned())
    }

    async fn prompt(&self, _agent: SessionId, _text: &str) -> Result<(), String> {
        Ok(())
    }

    async fn read(&self, _agent: SessionId, _lines: u32) -> Result<String, String> {
        Ok(String::new())
    }

    async fn browse(&self, _bot: BotId, _url: &str) -> Result<(), String> {
        Ok(())
    }

    async fn screenshot(&self, _bot: BotId) -> Result<Vec<u8>, String> {
        Ok(Vec::new())
    }

    async fn open_screen(&self, _bot: BotId) -> Result<Option<Vec<u8>>, String> {
        Ok(None)
    }

    async fn computer(&self, _bot: BotId, _action: Computer) -> Result<(), String> {
        Ok(())
    }

    async fn close_display(&self, _bot: BotId) {}

    async fn password(&self, _entry: &str) -> Result<Option<String>, String> {
        Ok(None)
    }

    async fn login_env(&self) -> Vec<(String, String)> {
        vec![("PATH".to_owned(), std::env::var("PATH").unwrap_or_default())]
    }

    async fn read_login_env_again(&self) -> Vec<(String, String)> {
        self.login_env().await
    }

    async fn close_agent(&self, _id: SessionId, _force: bool) -> Result<Vec<SessionId>, String> {
        Ok(Vec::new())
    }

    fn notify_bot(&self, notification: BotNotification) {
        self.notifications.lock().unwrap().push(notification);
    }
}

struct TestNode {
    dir: PathBuf,
    socket: PathBuf,
    agent: FakeAgent,
    host: TestHost,
    shutdown: oneshot::Sender<()>,
    task: tokio::task::JoinHandle<()>,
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
        Self::open(dir).await
    }

    async fn open(dir: PathBuf) -> Self {
        let agent = FakeAgent::install(&dir);
        let socket = dir.join("mango.sock");
        let host = TestHost::default();
        let bots = BotsService::open(
            BotsConfig {
                state_dir: dir.join("bots"),
                providers_file: agent.providers_file(),
                mango_program: PathBuf::from("mango"),
                daemon_socket: socket.clone(),
                composio_base_url: None,
                mcp_home: None,
                task_poll_interval: Some(Duration::from_millis(50)),
                compact_after: DEFAULT_COMPACT_AFTER,
                compact_min_messages: DEFAULT_COMPACT_MIN_MESSAGES,
                max_workers: DEFAULT_MAX_WORKERS,
                refresh: DEFAULT_REFRESH,
            },
            host.clone(),
        )
        .unwrap();
        let services = Services::new().with(bots).unwrap();
        let (shutdown, rx) = oneshot::channel();
        let config = DaemonConfig {
            socket: socket.clone(),
            quic_port: None,
        };
        let task = tokio::spawn(async move {
            let _ = serve_until(config, LocalIdentity, services, async {
                let _ = rx.await;
            })
            .await;
        });
        let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        while !socket.exists() {
            assert!(
                tokio::time::Instant::now() < deadline,
                "daemon socket did not appear"
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        Self {
            dir,
            socket,
            agent,
            host,
            shutdown,
            task,
        }
    }

    async fn close(self) -> PathBuf {
        let _ = self.shutdown.send(());
        let _ = self.task.await;
        let _ = std::fs::remove_file(&self.socket);
        self.dir
    }

    async fn reopen(self, change: impl FnOnce(&Connection)) -> Self {
        let dir = self.close().await;
        change(&Connection::open(dir.join("bots/bots.sqlite3")).unwrap());
        Self::open(dir).await
    }

    async fn stop(self) {
        let dir = self.close().await;
        let _ = std::fs::remove_dir_all(dir);
    }

    async fn request(&self, request: BotsRequest) -> BotsResponse {
        Client::connect_unix(&self.socket)
            .await
            .unwrap()
            .request::<Bots>(request)
            .await
            .unwrap()
    }

    async fn create_bot(&self, name: &str) -> BotId {
        let BotsResponse::Bot(bot) = self
            .request(BotsRequest::Create(BotSpec {
                name: name.to_owned(),
                avatar: Avatar {
                    shape: "circle".to_owned(),
                    color: "#22c55e".to_owned(),
                },
                provider: "fake".to_owned(),
                model: None,
                effort: None,
                soul: String::new(),
                instructions: String::new(),
                turn_reminder: String::new(),
                workspace: None,
                answer_prompts: Vec::new(),
                trust_worker_dirs: false,
            }))
            .await
        else {
            panic!("expected Bot response");
        };
        bot.id
    }

    async fn create_task(&self, bot: BotId, spec: ScheduledTaskSpec) -> ScheduledTask {
        match self.request(BotsRequest::CreateTask { bot, spec }).await {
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

    async fn act(&self, key: &str, name: &str, input: Value) -> Outcome {
        match self
            .request(BotsRequest::Act {
                key: key.to_owned(),
                action: Action::ToolCall {
                    name: name.to_owned(),
                    input: input.to_string(),
                },
            })
            .await
        {
            BotsResponse::Acted(outcome) => outcome,
            other => panic!("expected Acted, got {other:?}"),
        }
    }

    fn notifications(&self) -> usize {
        self.host.notifications.lock().unwrap().len()
    }
}

async fn turn_at(socket: &Path, bot: BotId, text: &str) -> Vec<BotEvent> {
    let mut client = Client::connect_unix(socket).await.unwrap();
    let (response, mut stream) = client
        .request_stream::<Bots>(BotsRequest::Send {
            bot,
            text: text.to_owned(),
            images: Vec::new(),
        })
        .await
        .unwrap();
    assert!(matches!(response, BotsResponse::Accepted));
    let mut events = Vec::new();
    while let Some(event) = stream.next().await {
        let event = event.unwrap();
        let done = matches!(event, BotEvent::Finished | BotEvent::Failed(_));
        events.push(event);
        if done {
            break;
        }
    }
    events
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
async fn panel_crud_and_run_now_start_agent_turns_that_never_push_the_owner() {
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

    let started = match node
        .request(BotsRequest::RunTask {
            bot,
            task: created.id,
        })
        .await
    {
        BotsResponse::Task(task) => task,
        other => panic!("expected Task, got {other:?}"),
    };
    assert!(matches!(
        started.last_status,
        TaskRunStatus::Running | TaskRunStatus::Succeeded
    ));
    let done = node
        .wait_status(bot, created.id, TaskRunStatus::Succeeded)
        .await;
    assert_eq!(done.last_output.as_deref(), Some("ok: echo digest"));
    assert!(done.last_run_ms.is_some());
    assert!(
        node.agent.prompts()[0].contains("<mango-scheduled-task name=\"Daily digest\">"),
        "{:?}",
        node.agent.prompts()
    );

    let BotsResponse::History { messages, .. } = node.request(BotsRequest::History(bot)).await
    else {
        panic!("expected History");
    };
    let task_at = messages
        .iter()
        .position(|message| {
            message.role
                == Role::Task {
                    task: created.id,
                    name: "Daily digest".to_owned(),
                }
                && message.parts == vec![Part::Text("echo digest".to_owned())]
        })
        .expect("task message stored");
    assert_eq!(messages[task_at + 1].role, Role::Bot);

    let failing = node
        .create_task(bot, spec("Broken", "fail", Schedule::Manual, true))
        .await;
    node.request(BotsRequest::RunTask {
        bot,
        task: failing.id,
    })
    .await;
    let failed = node
        .wait_status(bot, failing.id, TaskRunStatus::Failed)
        .await;
    assert!(
        failed
            .last_output
            .as_deref()
            .is_some_and(|output| output.contains("task exploded")),
        "{failed:?}"
    );
    assert_eq!(node.notifications(), 0);

    turn_at(&node.socket, bot, "echo owner").await;
    assert_eq!(node.notifications(), 1);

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
async fn a_busy_bot_queues_the_task_until_its_turn_ends() {
    let node = TestNode::start("busy").await;
    let bot = node.create_bot("Busy").await;
    let task = node
        .create_task(bot, spec("Queued", "echo queued", Schedule::Manual, true))
        .await;

    let owner = tokio::spawn({
        let socket = node.socket.clone();
        async move { turn_at(&socket, bot, "hold").await }
    });
    assert_eq!(node.agent.wait_commands(1).await, vec!["hold"]);

    let queued = match node
        .request(BotsRequest::RunTask { bot, task: task.id })
        .await
    {
        BotsResponse::Task(task) => task,
        other => panic!("expected Task, got {other:?}"),
    };
    assert_eq!(queued.last_status, TaskRunStatus::Queued);
    let again = node
        .request(BotsRequest::RunTask { bot, task: task.id })
        .await;
    assert!(refused(&again), "{again:?}");
    assert_eq!(node.agent.commands(), vec!["hold"]);

    node.agent.release();
    assert_eq!(owner.await.unwrap().last(), Some(&BotEvent::Finished));
    node.wait_status(bot, task.id, TaskRunStatus::Succeeded)
        .await;
    assert_eq!(node.agent.commands(), vec!["hold", "echo queued"]);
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

    let owner = tokio::spawn({
        let socket = node.socket.clone();
        async move { turn_at(&socket, bot, "hold").await }
    });
    node.agent.wait_commands(1).await;
    let key = node.agent.key(bot).await;

    let created = text_of(
        &node
            .act(
                &key,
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
            &key,
            "schedule_create",
            json!({ "name": "Both", "prompt": "echo", "cron": "* * * * *", "every_seconds": 60 }),
        )
        .await;
    assert!(matches!(both, Outcome::Failed(_)), "{both:?}");

    let updated = text_of(
        &node
            .act(
                &key,
                "schedule_update",
                json!({ "id": id, "every_seconds": 3600, "enabled": false }),
            )
            .await,
    );
    assert_eq!(updated["schedule"], json!({ "every_seconds": 3600 }));
    assert_eq!(updated["enabled"], json!(false));
    assert_eq!(updated["prompt"], json!("echo standup"));

    let listed = text_of(&node.act(&key, "schedule_list", json!({})).await);
    assert_eq!(listed.as_array().unwrap().len(), 1);
    assert_eq!(listed[0]["name"], json!("Standup"));

    let temporary = text_of(
        &node
            .act(
                &key,
                "schedule_create",
                json!({ "name": "Temp", "prompt": "echo temp" }),
            )
            .await,
    );
    assert_eq!(temporary["schedule"], json!({ "manual": true }));
    let deleted = node
        .act(&key, "schedule_delete", json!({ "id": temporary["id"] }))
        .await;
    assert!(matches!(deleted, Outcome::Text(_)), "{deleted:?}");
    for tool in ["schedule_delete", "schedule_run", "schedule_update"] {
        let denied = node.act(&key, tool, json!({ "id": foreign.id })).await;
        assert!(
            matches!(&denied, Outcome::Failed(reason) if reason.contains("no scheduled task")),
            "{tool}: {denied:?}"
        );
    }

    let queued = text_of(&node.act(&key, "schedule_run", json!({ "id": id })).await);
    assert_eq!(queued["last_status"], json!("queued"));
    assert_eq!(node.agent.commands(), vec!["hold"]);

    node.agent.release();
    owner.await.unwrap();
    node.wait_status(bot, id, TaskRunStatus::Succeeded).await;
    assert_eq!(node.agent.commands(), vec!["hold", "echo standup"]);
    assert_eq!(
        node.task(other, foreign.id).await.last_status,
        TaskRunStatus::Idle
    );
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
    assert_eq!(ran.last_output.as_deref(), Some("ok: echo due"));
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
    assert_eq!(node.agent.commands(), vec!["echo due"]);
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
