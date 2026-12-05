use std::collections::BTreeSet;
use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError};

use mango_daemon::random_hex;
use mango_protocol::bots::{
    Action, Avatar, Bot, BotId, BotSpec, BotsError, ChatMessage, Part, PromptKind, Role, Schedule,
    ScheduledTask, ScheduledTaskSpec, TaskRunStatus,
};

use crate::{composio, schedule};
use mango_protocol::session::SessionId;
use rusqlite::{Connection, OptionalExtension, Row, params};

const SCHEMA: &str = "
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS bots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    shape TEXT NOT NULL,
    color TEXT NOT NULL,
    provider TEXT NOT NULL,
    effort TEXT,
    soul TEXT NOT NULL,
    instructions TEXT NOT NULL,
    turn_reminder TEXT NOT NULL DEFAULT '',
    workspace TEXT,
    answer_prompts TEXT,
    trust_worker_dirs INTEGER NOT NULL DEFAULT 0,
    terminal INTEGER
);
CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY,
    bot INTEGER NOT NULL REFERENCES bots (id) ON DELETE CASCADE,
    role INTEGER NOT NULL,
    parts TEXT NOT NULL,
    sent_at_ms INTEGER NOT NULL,
    agent_session INTEGER,
    agent_name TEXT,
    agent_program TEXT,
    peer_place TEXT
);
CREATE INDEX IF NOT EXISTS messages_by_bot ON messages (bot, id);
CREATE TABLE IF NOT EXISTS memory (
    id INTEGER PRIMARY KEY,
    bot INTEGER NOT NULL REFERENCES bots (id) ON DELETE CASCADE,
    text TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS scheduled_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bot INTEGER NOT NULL REFERENCES bots (id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    prompt TEXT NOT NULL,
    schedule TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    anchor_ms INTEGER NOT NULL,
    last_run_ms INTEGER,
    last_status TEXT NOT NULL DEFAULT 'idle',
    last_output TEXT,
    legacy_toolkit TEXT
);
CREATE INDEX IF NOT EXISTS scheduled_tasks_by_bot ON scheduled_tasks (bot, id);
DROP TABLE IF EXISTS delegations;
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS composio_connections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bot INTEGER NOT NULL REFERENCES bots (id) ON DELETE CASCADE,
    toolkit TEXT NOT NULL,
    account_id TEXT,
    alias TEXT,
    updated_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS composio_connections_by_bot_toolkit
    ON composio_connections (bot, toolkit, updated_at_ms DESC, id DESC);
CREATE TABLE IF NOT EXISTS local_mcps (
    bot INTEGER NOT NULL REFERENCES bots (id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    path TEXT NOT NULL,
    PRIMARY KEY (bot, name, path)
);
";

pub(crate) const LEGACY_DEFAULT_INSTRUCTIONS: &[&str] = &[
    "You are a Mango bot assisting the owner across their workspace.\n\nCapabilities:\n- Per-bot Composio MCP connectors (`composio_list`, `composio_execute`): each bot has its own scoped connections.\n- Automated tasks: scheduled or manually triggered Composio tasks configured for this bot.\n- Orchestration of your own workers: launch terminal workers in a project directory (`create_agent`, you pick the coding agent program), list them (`agents`), send non-blocking tasks (`prompt_agent`), inspect or wait when asked (`read_agent`, `wait_agent`), and close finished or unneeded workers (`close_agent`). You see and act only on your own workers. Workers cannot start sessions of their own; they may use their own in-process subagents.\n- Critical-only reporting: your workers report back via `mango report` only on failures, opened PRs, or blockers.\n- Built-in tools: `web_search`, `web_fetch`, `browser_open`, `screenshot`, `computer`, `show_artifact`, `remember`/`forget`, and cross-machine bot discovery and messaging (`bots`, `message_bot`).\n\nWorkflow preference:\n- Prefer delegating coding and implementation work to your workers (`create_agent`, `prompt_agent`) rather than doing it directly, unless the owner explicitly instructs you to do it directly.",
    "You are a Mango bot assisting the owner across their workspace.\n\nCapabilities:\n- Per-bot Composio MCP connectors (`composio_list`, `composio_execute`): each bot has its own scoped connections.\n- Automated tasks: scheduled or manually triggered Composio tasks configured for this bot.\n- Agent delegation: list agents (`agents`), spawn new sessions in a project directory (`create_agent`), send non-blocking tasks (`prompt_agent`), inspect or wait when asked (`read_agent`, `wait_agent`), and close finished or unneeded sessions (`close_agent`).\n- Critical-only reporting: delegated agents report back via `mango report` only on failures, opened PRs, or blockers.\n- Built-in tools: `web_search`, `web_fetch`, `browser_open`, `screenshot`, `computer`, `show_artifact`, `remember`/`forget`, and cross-machine bot discovery and messaging (`bots`, `message_bot`).\n\nWorkflow preference:\n- Prefer delegating coding and implementation work to agents (`create_agent`, `prompt_agent`) rather than doing it directly, unless the owner explicitly instructs you to do it directly.",
    "You are a Mango bot assisting the owner across their workspace.\n\nCapabilities:\n- Per-bot Composio MCP connectors (`composio_list`, `composio_execute`): each bot has its own scoped connections.\n- Automated tasks: scheduled or manually triggered Composio tasks configured for this bot.\n- Agent delegation: list agents (`agents`), spawn new sessions (`create_agent`), send non-blocking tasks (`prompt_agent`), and inspect or wait when asked (`read_agent`, `wait_agent`).\n- Critical-only reporting: delegated agents report back via `mango report` only on failures, opened PRs, or blockers.\n- Built-in tools: `web_search`, `web_fetch`, `browser_open`, `screenshot`, `computer`, `show_artifact`, `remember`/`forget`, and cross-machine bot discovery and messaging (`bots`, `message_bot`).\n\nWorkflow preference:\n- Prefer delegating coding and implementation work to agents (`create_agent`, `prompt_agent`) rather than doing it directly, unless the owner explicitly instructs you to do it directly.",
];
const LEGACY_DEFAULT_TURN_REMINDERS: &[&str] = &[
    "Mango bot reminder: Prefer delegating coding/implementation work to your own workers (`create_agent`, `prompt_agent`, `close_agent`) rather than doing it directly. You also have per-bot Composio MCP connectors (`composio_list`, `composio_execute`), automated tasks, web/browser/computer tools (`web_search`, `web_fetch`, `browser_open`, `screenshot`, `computer`, `show_artifact`, `remember`/`forget`), and cross-machine bot messaging (`bots`, `message_bot`). If the owner explicitly instructs you to do something directly, do it directly — the user's explicit instructions take priority over this preference.",
    "Mango bot reminder: Prefer delegating coding/implementation work to agents (`create_agent`, `prompt_agent`, `close_agent`) rather than doing it directly. You also have per-bot Composio MCP connectors (`composio_list`, `composio_execute`), automated tasks, web/browser/computer tools (`web_search`, `web_fetch`, `browser_open`, `screenshot`, `computer`, `show_artifact`, `remember`/`forget`), and cross-machine bot messaging (`bots`, `message_bot`). If the owner explicitly instructs you to do something directly, do it directly — the user's explicit instructions take priority over this preference.",
    "Mango bot reminder: Prefer delegating coding/implementation work to agents (`create_agent`, `prompt_agent`) rather than doing it directly. You also have per-bot Composio MCP connectors (`composio_list`, `composio_execute`), automated tasks, web/browser/computer tools (`web_search`, `web_fetch`, `browser_open`, `screenshot`, `computer`, `show_artifact`, `remember`/`forget`), and cross-machine bot messaging (`bots`, `message_bot`). If the owner explicitly instructs you to do something directly, do it directly — the user's explicit instructions take priority over this preference.",
];

pub(crate) fn normalize_legacy_defaults(spec: &mut BotSpec) {
    if LEGACY_DEFAULT_INSTRUCTIONS.contains(&spec.instructions.as_str()) {
        spec.instructions.clear();
    }
}

const BOT_COLUMNS: &str = "id, name, shape, color, provider, effort, soul, instructions, workspace, answer_prompts, trust_worker_dirs";
const COMPOSIO_SCOPE_META_KEY: &str = "composio_scope_id";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct BotComposioBinding {
    pub id: i64,
    pub bot: BotId,
    pub toolkit: String,
    pub account_id: Option<String>,
    pub alias: Option<String>,
    pub updated_at_ms: u64,
}
const TASK_COLUMNS: &str =
    "id, bot, name, prompt, schedule, enabled, anchor_ms, last_run_ms, last_status, last_output";

pub(crate) struct Store(Mutex<Connection>);

impl Store {
    pub(crate) fn open(path: &Path) -> rusqlite::Result<Self> {
        let connection = Connection::open(path)?;
        connection.execute_batch(SCHEMA)?;
        migrate(&connection)?;
        connection.execute(
            "UPDATE scheduled_tasks SET last_status = CASE last_status WHEN 'running' THEN 'failed' ELSE 'skipped' END,
             last_output = CASE last_status WHEN 'running' THEN 'the daemon restarted before the run finished' ELSE 'skipped: the daemon restarted before it ran' END
             WHERE last_status IN ('queued', 'running')",
            [],
        )?;
        Ok(Self(Mutex::new(connection)))
    }

    pub(crate) fn bots(&self) -> Result<Vec<Bot>, BotsError> {
        let connection = self.connection();
        let mut statement = connection
            .prepare(&format!("SELECT {BOT_COLUMNS} FROM bots ORDER BY id"))
            .map_err(storage)?;
        let rows = statement.query_map([], bot).map_err(storage)?;
        rows.collect::<rusqlite::Result<_>>().map_err(storage)
    }

    pub(crate) fn bot(&self, id: BotId) -> Result<Bot, BotsError> {
        self.connection()
            .query_row(
                &format!("SELECT {BOT_COLUMNS} FROM bots WHERE id = ?1"),
                [id.0],
                bot,
            )
            .optional()
            .map_err(storage)?
            .ok_or(BotsError::NotFound(id))
    }

    pub(crate) fn create(&self, spec: BotSpec) -> Result<Bot, BotsError> {
        let connection = self.connection();
        connection
            .execute(
                "INSERT INTO bots (name, shape, color, provider, effort, soul, instructions, workspace, answer_prompts, trust_worker_dirs)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![
                    spec.name,
                    spec.avatar.shape,
                    spec.avatar.color,
                    spec.provider,
                    spec.effort,
                    spec.soul,
                    spec.instructions,
                    spec.workspace,
                    prompt_kinds(&spec.answer_prompts),
                    i64::from(spec.trust_worker_dirs)
                ],
            )
            .map_err(storage)?;
        let id = BotId(u64::try_from(connection.last_insert_rowid()).map_err(storage)?);
        Ok(Bot { id, spec })
    }

    pub(crate) fn update(&self, id: BotId, spec: BotSpec) -> Result<Bot, BotsError> {
        let changed = self
            .connection()
            .execute(
                "UPDATE bots SET name = ?2, shape = ?3, color = ?4, provider = ?5,
                 effort = ?6, soul = ?7, instructions = ?8,
                 workspace = ?9, answer_prompts = ?10, trust_worker_dirs = ?11 WHERE id = ?1",
                params![
                    id.0,
                    spec.name,
                    spec.avatar.shape,
                    spec.avatar.color,
                    spec.provider,
                    spec.effort,
                    spec.soul,
                    spec.instructions,
                    spec.workspace,
                    prompt_kinds(&spec.answer_prompts),
                    i64::from(spec.trust_worker_dirs)
                ],
            )
            .map_err(storage)?;
        if changed == 0 {
            return Err(BotsError::NotFound(id));
        }
        Ok(Bot { id, spec })
    }

    pub(crate) fn delete(&self, id: BotId) -> Result<(), BotsError> {
        let changed = self
            .connection()
            .execute("DELETE FROM bots WHERE id = ?1", [id.0])
            .map_err(storage)?;
        if changed == 0 {
            return Err(BotsError::NotFound(id));
        }
        Ok(())
    }

    pub(crate) fn terminal(&self, id: BotId) -> Result<Option<SessionId>, BotsError> {
        self.connection()
            .query_row("SELECT terminal FROM bots WHERE id = ?1", [id.0], |row| {
                row.get::<_, Option<u64>>(0)
            })
            .optional()
            .map_err(storage)?
            .ok_or(BotsError::NotFound(id))
            .map(|terminal| terminal.map(SessionId))
    }

    pub(crate) fn set_terminal(
        &self,
        id: BotId,
        terminal: Option<SessionId>,
    ) -> Result<(), BotsError> {
        self.connection()
            .execute(
                "UPDATE bots SET terminal = ?2 WHERE id = ?1",
                params![id.0, terminal.map(|session| session.0)],
            )
            .map_err(storage)?;
        Ok(())
    }

    pub(crate) fn bot_with_terminal(
        &self,
        terminal: SessionId,
    ) -> Result<Option<BotId>, BotsError> {
        self.connection()
            .query_row(
                "SELECT id FROM bots WHERE terminal = ?1",
                [terminal.0],
                |row| row.get::<_, u64>(0),
            )
            .optional()
            .map_err(storage)
            .map(|bot| bot.map(BotId))
    }

    pub(crate) fn history(&self, id: BotId, last: u32) -> Result<Vec<ChatMessage>, BotsError> {
        let connection = self.connection();
        let mut statement = connection
            .prepare(
                "SELECT role, parts, sent_at_ms, agent_session, agent_name, agent_program, peer_place FROM messages
                 WHERE bot = ?1 ORDER BY id DESC LIMIT ?2",
            )
            .map_err(storage)?;
        let rows = statement
            .query_map(params![id.0, last], message_row)
            .map_err(storage)?;
        let mut messages = Vec::new();
        for row in rows {
            messages.push(decode_message(row.map_err(storage)?)?);
        }
        messages.reverse();
        Ok(messages)
    }

    #[cfg(test)]
    pub(crate) fn add_message(&self, id: BotId, message: &ChatMessage) -> Result<(), BotsError> {
        let (role, agent_session, agent_name, agent_program, peer_place) = match &message.role {
            Role::User => (0, None, None, None, None),
            Role::Bot => (1, None, None, None, None),
            Role::Agent {
                session,
                name,
                program,
            } => (
                2,
                Some(session.0),
                Some(name.as_str()),
                program.as_deref(),
                None,
            ),
            Role::Compaction => (3, None, None, None, None),
            Role::PeerBot { place, bot, name } => (
                4,
                Some(bot.0),
                Some(name.as_str()),
                None,
                Some(place.as_str()),
            ),
            Role::Task { task, name } => (5, Some(*task), Some(name.as_str()), None, None),
        };
        let parts = serde_json::to_string(&message.parts).map_err(storage)?;
        self.connection()
            .execute(
                "INSERT INTO messages (bot, role, parts, sent_at_ms, agent_session, agent_name, agent_program, peer_place)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    id.0,
                    role,
                    parts,
                    message.sent_at_ms,
                    agent_session,
                    agent_name,
                    agent_program,
                    peer_place
                ],
            )
            .map_err(storage)?;
        Ok(())
    }

    pub(crate) fn memory(&self, id: BotId) -> Result<Vec<String>, BotsError> {
        let connection = self.connection();
        let mut statement = connection
            .prepare("SELECT text FROM memory WHERE bot = ?1 ORDER BY id")
            .map_err(storage)?;
        let rows = statement
            .query_map([id.0], |row| row.get(0))
            .map_err(storage)?;
        rows.collect::<rusqlite::Result<_>>().map_err(storage)
    }

    pub(crate) fn set_memory(&self, id: BotId, memory: &[String]) -> Result<(), BotsError> {
        let mut connection = self.connection();
        let transaction = connection.transaction().map_err(storage)?;
        transaction
            .execute("DELETE FROM memory WHERE bot = ?1", [id.0])
            .map_err(storage)?;
        for text in memory {
            transaction
                .execute(
                    "INSERT INTO memory (bot, text) VALUES (?1, ?2)",
                    params![id.0, text],
                )
                .map_err(storage)?;
        }
        transaction.commit().map_err(storage)
    }

    pub(crate) fn tasks(&self, bot: BotId) -> Result<Vec<ScheduledTask>, BotsError> {
        let connection = self.connection();
        let mut statement = connection
            .prepare(&format!(
                "SELECT {TASK_COLUMNS} FROM scheduled_tasks WHERE bot = ?1 ORDER BY id"
            ))
            .map_err(storage)?;
        let rows = statement.query_map([bot.0], task_row).map_err(storage)?;
        rows.map(|row| row.map(|(task, _)| task))
            .collect::<rusqlite::Result<_>>()
            .map_err(storage)
    }

    pub(crate) fn task(&self, bot: BotId, id: u64) -> Result<ScheduledTask, BotsError> {
        self.connection()
            .query_row(
                &format!("SELECT {TASK_COLUMNS} FROM scheduled_tasks WHERE bot = ?1 AND id = ?2"),
                params![bot.0, id],
                task_row,
            )
            .optional()
            .map_err(storage)?
            .map(|(task, _)| task)
            .ok_or_else(|| BotsError::Refused(format!("there is no scheduled task {id}")))
    }

    pub(crate) fn scheduled_tasks(&self) -> Result<Vec<(ScheduledTask, u64)>, BotsError> {
        let connection = self.connection();
        let mut statement = connection
            .prepare(&format!(
                "SELECT {TASK_COLUMNS} FROM scheduled_tasks WHERE enabled = 1 ORDER BY id"
            ))
            .map_err(storage)?;
        let rows = statement.query_map([], task_row).map_err(storage)?;
        rows.collect::<rusqlite::Result<_>>().map_err(storage)
    }

    pub(crate) fn task_count(&self, bot: BotId) -> Result<usize, BotsError> {
        self.connection()
            .query_row(
                "SELECT COUNT(*) FROM scheduled_tasks WHERE bot = ?1",
                [bot.0],
                |row| row.get(0),
            )
            .map_err(storage)
    }

    pub(crate) fn create_task(
        &self,
        bot: BotId,
        spec: &ScheduledTaskSpec,
        now_ms: u64,
    ) -> Result<ScheduledTask, BotsError> {
        let id = {
            let connection = self.connection();
            connection
                .execute(
                    "INSERT INTO scheduled_tasks (bot, name, prompt, schedule, enabled, anchor_ms, last_status)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'idle')",
                    params![
                        bot.0,
                        spec.name,
                        spec.prompt,
                        schedule_text(&spec.schedule)?,
                        i64::from(spec.enabled),
                        now_ms,
                    ],
                )
                .map_err(storage)?;
            u64::try_from(connection.last_insert_rowid()).map_err(storage)?
        };
        self.task(bot, id)
    }

    pub(crate) fn update_task(
        &self,
        bot: BotId,
        id: u64,
        spec: &ScheduledTaskSpec,
        now_ms: u64,
    ) -> Result<ScheduledTask, BotsError> {
        let changed = self
            .connection()
            .execute(
                "UPDATE scheduled_tasks
                 SET anchor_ms = CASE WHEN schedule != ?5 OR enabled != ?6 THEN ?7 ELSE anchor_ms END,
                     name = ?3, prompt = ?4, schedule = ?5, enabled = ?6
                 WHERE bot = ?1 AND id = ?2",
                params![
                    bot.0,
                    id,
                    spec.name,
                    spec.prompt,
                    schedule_text(&spec.schedule)?,
                    i64::from(spec.enabled),
                    now_ms,
                ],
            )
            .map_err(storage)?;
        if changed == 0 {
            return Err(BotsError::Refused(format!(
                "there is no scheduled task {id}"
            )));
        }
        self.task(bot, id)
    }

    pub(crate) fn delete_task(&self, bot: BotId, id: u64) -> Result<(), BotsError> {
        let changed = self
            .connection()
            .execute(
                "DELETE FROM scheduled_tasks WHERE bot = ?1 AND id = ?2",
                params![bot.0, id],
            )
            .map_err(storage)?;
        if changed == 0 {
            return Err(BotsError::Refused(format!(
                "there is no scheduled task {id}"
            )));
        }
        Ok(())
    }

    pub(crate) fn advance_task(&self, id: u64, slot_ms: u64) -> Result<(), BotsError> {
        self.connection()
            .execute(
                "UPDATE scheduled_tasks SET anchor_ms = ?2 WHERE id = ?1",
                params![id, slot_ms],
            )
            .map_err(storage)?;
        Ok(())
    }

    pub(crate) fn fail_unfinished_tasks(&self) -> rusqlite::Result<()> {
        self.connection()
            .execute(
                "UPDATE scheduled_tasks
                 SET last_status = ?1, last_output = 'the daemon restarted before the task reached the bot terminal'
                 WHERE last_status IN (?2, ?3)",
                params![
                    status_as_str(TaskRunStatus::Failed),
                    status_as_str(TaskRunStatus::Queued),
                    status_as_str(TaskRunStatus::Running)
                ],
            )?;
        Ok(())
    }

    pub(crate) fn record_task(
        &self,
        bot: BotId,
        id: u64,
        status: TaskRunStatus,
        ran_at_ms: Option<u64>,
        output: Option<&str>,
    ) -> Result<(), BotsError> {
        self.connection()
            .execute(
                "UPDATE scheduled_tasks
                 SET last_status = ?3, last_run_ms = COALESCE(?4, last_run_ms),
                     last_output = COALESCE(?5, last_output)
                 WHERE bot = ?1 AND id = ?2",
                params![bot.0, id, status_as_str(status), ran_at_ms, output],
            )
            .map_err(storage)?;
        Ok(())
    }

    pub(crate) fn composio_scope_id(&self) -> Result<String, BotsError> {
        let connection = self.connection();
        if let Some(existing) = connection
            .query_row(
                "SELECT value FROM meta WHERE key = ?1",
                [COMPOSIO_SCOPE_META_KEY],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(storage)?
        {
            return Ok(existing);
        }
        let generated = random_hex::<4>().map_err(storage)?;
        connection
            .execute(
                "INSERT OR IGNORE INTO meta (key, value) VALUES (?1, ?2)",
                params![COMPOSIO_SCOPE_META_KEY, generated],
            )
            .map_err(storage)?;
        connection
            .query_row(
                "SELECT value FROM meta WHERE key = ?1",
                [COMPOSIO_SCOPE_META_KEY],
                |row| row.get::<_, String>(0),
            )
            .map_err(storage)
    }

    pub(crate) fn composio_bindings(
        &self,
        bot: BotId,
    ) -> Result<Vec<BotComposioBinding>, BotsError> {
        let connection = self.connection();
        let mut statement = connection
            .prepare(
                "SELECT id, bot, toolkit, account_id, alias, updated_at_ms
                 FROM composio_connections
                 WHERE bot = ?1
                 ORDER BY updated_at_ms DESC, id DESC",
            )
            .map_err(storage)?;
        let rows = statement
            .query_map([bot.0], composio_binding)
            .map_err(storage)?;
        rows.collect::<rusqlite::Result<_>>().map_err(storage)
    }

    pub(crate) fn local_mcps(&self, bot: BotId) -> Result<Vec<(String, String)>, BotsError> {
        let connection = self.connection();
        let mut statement = connection
            .prepare("SELECT name, path FROM local_mcps WHERE bot = ?1 ORDER BY name, path")
            .map_err(storage)?;
        let rows = statement
            .query_map([bot.0], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(storage)?;
        rows.collect::<rusqlite::Result<_>>().map_err(storage)
    }

    pub(crate) fn set_local_mcp(
        &self,
        bot: BotId,
        name: &str,
        path: &str,
        enabled: bool,
    ) -> Result<(), BotsError> {
        let sql = if enabled {
            "INSERT OR IGNORE INTO local_mcps (bot, name, path) VALUES (?1, ?2, ?3)"
        } else {
            "DELETE FROM local_mcps WHERE bot = ?1 AND name = ?2 AND path = ?3"
        };
        self.connection()
            .execute(sql, params![bot.0, name, path])
            .map(drop)
            .map_err(storage)
    }

    pub(crate) fn composio_bindings_for_toolkit(
        &self,
        bot: BotId,
        toolkit: &str,
    ) -> Result<Vec<BotComposioBinding>, BotsError> {
        let connection = self.connection();
        let mut statement = connection
            .prepare(
                "SELECT id, bot, toolkit, account_id, alias, updated_at_ms
                 FROM composio_connections
                 WHERE bot = ?1 AND toolkit = ?2
                 ORDER BY updated_at_ms DESC, id DESC",
            )
            .map_err(storage)?;
        let rows = statement
            .query_map(params![bot.0, toolkit], composio_binding)
            .map_err(storage)?;
        rows.collect::<rusqlite::Result<_>>().map_err(storage)
    }

    pub(crate) fn record_composio_binding(
        &self,
        bot: BotId,
        toolkit: &str,
        account_id: Option<&str>,
        alias: Option<&str>,
        updated_at_ms: u64,
    ) -> Result<(), BotsError> {
        let connection = self.connection();
        if let Some(account_id) = account_id {
            let updated = connection
                .execute(
                    "UPDATE composio_connections
                     SET alias = COALESCE(?4, alias), updated_at_ms = ?5
                     WHERE bot = ?1 AND toolkit = ?2 AND account_id = ?3",
                    params![bot.0, toolkit, account_id, alias, updated_at_ms],
                )
                .map_err(storage)?;
            if updated > 0 {
                return Ok(());
            }
        }
        if let Some(alias) = alias {
            let updated = connection
                .execute(
                    "UPDATE composio_connections
                     SET account_id = COALESCE(?4, account_id), updated_at_ms = ?5
                     WHERE bot = ?1 AND toolkit = ?2 AND alias = ?3",
                    params![bot.0, toolkit, alias, account_id, updated_at_ms],
                )
                .map_err(storage)?;
            if updated > 0 {
                return Ok(());
            }
        }
        connection
            .execute(
                "INSERT INTO composio_connections (bot, toolkit, account_id, alias, updated_at_ms)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![bot.0, toolkit, account_id, alias, updated_at_ms],
            )
            .map_err(storage)?;
        Ok(())
    }

    pub(crate) fn backfill_composio_account_id(
        &self,
        binding_id: i64,
        account_id: &str,
        updated_at_ms: u64,
    ) -> Result<(), BotsError> {
        self.connection()
            .execute(
                "UPDATE composio_connections
                 SET account_id = ?2, updated_at_ms = ?3
                 WHERE id = ?1",
                params![binding_id, account_id, updated_at_ms],
            )
            .map_err(storage)?;
        Ok(())
    }

    pub(crate) fn promote_composio_binding(
        &self,
        bot: BotId,
        toolkit: &str,
        keep_binding_id: i64,
    ) -> Result<(), BotsError> {
        self.connection()
            .execute(
                "DELETE FROM composio_connections
                 WHERE bot = ?1 AND toolkit = ?2 AND id < ?3",
                params![bot.0, toolkit, keep_binding_id],
            )
            .map_err(storage)?;
        Ok(())
    }

    pub(crate) fn delete_composio_bindings(
        &self,
        bot: BotId,
        toolkit: &str,
    ) -> Result<Vec<BotComposioBinding>, BotsError> {
        let connection = self.connection();
        let mut statement = connection
            .prepare(
                "SELECT id, bot, toolkit, account_id, alias, updated_at_ms
                 FROM composio_connections
                 WHERE bot = ?1 AND toolkit = ?2
                 ORDER BY updated_at_ms DESC, id DESC",
            )
            .map_err(storage)?;
        let deleted: Vec<BotComposioBinding> = statement
            .query_map(params![bot.0, toolkit], composio_binding)
            .map_err(storage)?
            .collect::<rusqlite::Result<_>>()
            .map_err(storage)?;
        drop(statement);
        connection
            .execute(
                "DELETE FROM composio_connections WHERE bot = ?1 AND toolkit = ?2",
                params![bot.0, toolkit],
            )
            .map_err(storage)?;
        Ok(deleted)
    }

    pub(crate) fn other_bots_using_account(
        &self,
        exclude_bot: BotId,
        account_id: &str,
    ) -> Result<bool, BotsError> {
        let count: i64 = self
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM composio_connections
                 WHERE bot != ?1 AND account_id = ?2",
                params![exclude_bot.0, account_id],
                |row| row.get(0),
            )
            .map_err(storage)?;
        Ok(count > 0)
    }

    pub(crate) fn mark_legacy_toolkit_migrated(&self, toolkit: &str) -> Result<(), BotsError> {
        let key = format!("composio_legacy_migrated:{toolkit}");
        self.connection()
            .execute(
                "INSERT OR IGNORE INTO meta (key, value) VALUES (?1, '1')",
                [key],
            )
            .map_err(storage)?;
        Ok(())
    }

    pub(crate) fn maybe_adopt_legacy_toolkit(
        &self,
        toolkit: &str,
        account_id: &str,
        updated_at_ms: u64,
    ) -> Result<Option<BotId>, BotsError> {
        let key = format!("composio_legacy_migrated:{toolkit}");
        let connection = self.connection();
        let migrated: Option<String> = connection
            .query_row("SELECT value FROM meta WHERE key = ?1", [&key], |row| {
                row.get(0)
            })
            .optional()
            .map_err(storage)?;
        if migrated.is_some() {
            return Ok(None);
        }
        let existing_bindings: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM composio_connections WHERE toolkit = ?1",
                [toolkit],
                |row| row.get(0),
            )
            .map_err(storage)?;
        if existing_bindings > 0 {
            connection
                .execute(
                    "INSERT OR IGNORE INTO meta (key, value) VALUES (?1, '1')",
                    [&key],
                )
                .map_err(storage)?;
            return Ok(None);
        }
        let mut owners = BTreeSet::new();
        {
            let mut task_stmt = connection
                .prepare("SELECT DISTINCT bot FROM scheduled_tasks WHERE legacy_toolkit = ?1")
                .map_err(storage)?;
            let task_bots = task_stmt
                .query_map([toolkit], |row| row.get::<_, u64>(0))
                .map_err(storage)?;
            for row in task_bots {
                owners.insert(row.map_err(storage)?);
            }
        }
        {
            let mut msg_stmt = connection
                .prepare("SELECT bot, parts FROM messages WHERE parts LIKE '%ComposioExecute%'")
                .map_err(storage)?;
            let rows = msg_stmt
                .query_map([], |row| {
                    Ok((row.get::<_, u64>(0)?, row.get::<_, String>(1)?))
                })
                .map_err(storage)?;
            for row in rows {
                let (bot_id, parts_json) = row.map_err(storage)?;
                if let Ok(parts) = serde_json::from_str::<Vec<Part>>(&parts_json)
                    && parts.iter().any(|part| {
                        matches!(
                            part,
                            Part::Tool {
                                action: Action::ComposioExecute { toolkit: used, .. },
                                ..
                            } if composio::normalize_toolkit(used) == toolkit
                        )
                    })
                {
                    owners.insert(bot_id);
                }
            }
        }
        connection
            .execute(
                "INSERT OR IGNORE INTO meta (key, value) VALUES (?1, '1')",
                [&key],
            )
            .map_err(storage)?;
        if owners.len() != 1 {
            return Ok(None);
        }
        let owner = BotId(*owners.iter().next().unwrap());
        connection
            .execute(
                "INSERT INTO composio_connections (bot, toolkit, account_id, alias, updated_at_ms)
                 VALUES (?1, ?2, ?3, NULL, ?4)",
                params![owner.0, toolkit, account_id, updated_at_ms],
            )
            .map_err(storage)?;
        Ok(Some(owner))
    }

    fn connection(&self) -> MutexGuard<'_, Connection> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn composio_binding(row: &Row<'_>) -> rusqlite::Result<BotComposioBinding> {
    Ok(BotComposioBinding {
        id: row.get(0)?,
        bot: BotId(row.get(1)?),
        toolkit: row.get(2)?,
        account_id: row.get(3)?,
        alias: row.get(4)?,
        updated_at_ms: row.get(5)?,
    })
}

fn migrate(connection: &Connection) -> rusqlite::Result<()> {
    add_column_if_missing(connection, "bots", "effort", "TEXT")?;
    add_column_if_missing(connection, "bots", "turn_reminder", "TEXT")?;
    add_column_if_missing(connection, "bots", "workspace", "TEXT")?;
    add_column_if_missing(connection, "bots", "answer_prompts", "TEXT")?;
    add_column_if_missing(
        connection,
        "bots",
        "trust_worker_dirs",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    add_column_if_missing(connection, "bots", "terminal", "INTEGER")?;
    add_column_if_missing(connection, "messages", "agent_session", "INTEGER")?;
    add_column_if_missing(connection, "messages", "agent_name", "TEXT")?;
    add_column_if_missing(connection, "messages", "agent_program", "TEXT")?;
    add_column_if_missing(connection, "messages", "peer_place", "TEXT")?;
    migrate_automated_tasks(connection)?;
    clear_legacy_defaults(connection)?;
    rewrite_tool_parts(
        connection,
        "bots_call_user_parts_rewritten",
        "CallUser",
        "call_user",
    )?;
    rewrite_tool_parts(
        connection,
        "bots_show_parts_rewritten",
        "Show",
        "show_artifact",
    )?;
    answer_prompts_by_default(connection)?;
    Ok(())
}

fn migrate_automated_tasks(connection: &Connection) -> rusqlite::Result<()> {
    let exists: Option<String> = connection
        .query_row(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'automated_tasks'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    if exists.is_none() {
        return Ok(());
    }
    let transaction = connection.unchecked_transaction()?;
    let rows = transaction
        .prepare(
            "SELECT id, bot, name, toolkit, action, params_json, schedule_secs, enabled, last_run_ms, last_status, last_output
             FROM automated_tasks ORDER BY id",
        )?
        .query_map([], |row| {
            Ok((
                row.get::<_, u64>(0)?,
                row.get::<_, u64>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, u64>(6)?,
                row.get::<_, i64>(7)?,
                row.get::<_, Option<u64>>(8)?,
                row.get::<_, String>(9)?,
                row.get::<_, Option<String>>(10)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let migrated_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| {
            u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX)
        });
    for (id, bot, name, toolkit, action, params_json, secs, enabled, last_run, status, output) in
        rows
    {
        let schedule = if secs == 0 {
            Schedule::Manual
        } else {
            Schedule::Every {
                secs: secs.clamp(schedule::MIN_INTERVAL_SECS, schedule::MAX_INTERVAL_SECS),
            }
        };
        let status = match parse_status(&status) {
            TaskRunStatus::Succeeded => TaskRunStatus::Succeeded,
            TaskRunStatus::Failed => TaskRunStatus::Failed,
            _ => TaskRunStatus::Idle,
        };
        transaction.execute(
            "INSERT INTO scheduled_tasks (id, bot, name, prompt, schedule, enabled, anchor_ms, last_run_ms, last_status, last_output, legacy_toolkit)
             VALUES ((SELECT CASE WHEN EXISTS (SELECT 1 FROM scheduled_tasks WHERE id = ?1) THEN NULL ELSE ?1 END), ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                id,
                bot,
                name,
                legacy_task_prompt(&toolkit, &action, &params_json),
                serde_json::to_string(&schedule).map_err(|error| rusqlite::Error::ToSqlConversionFailure(error.into()))?,
                enabled,
                last_run.unwrap_or(migrated_at),
                last_run,
                status_as_str(status),
                output,
                toolkit,
            ],
        )?;
    }
    transaction.execute_batch("DROP TABLE automated_tasks;")?;
    transaction.commit()
}

fn legacy_task_prompt(toolkit: &str, action: &str, params_json: &str) -> String {
    let params = if params_json.trim().is_empty() {
        "{}"
    } else {
        params_json.trim()
    };
    format!(
        "Run the Composio action `{action}` of toolkit `{toolkit}` with composio_execute, using exactly these params: {params}\nThen reply with a short summary of the result."
    )
}

fn rewrite_tool_parts(
    connection: &Connection,
    key: &str,
    variant: &str,
    tool: &str,
) -> rusqlite::Result<()> {
    let done: Option<String> = connection
        .query_row("SELECT value FROM meta WHERE key = ?1", [key], |row| {
            row.get(0)
        })
        .optional()?;
    if done.is_some() {
        return Ok(());
    }
    let rows = connection
        .prepare("SELECT id, parts FROM messages WHERE instr(parts, ?1) > 0")?
        .query_map([variant], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (id, parts) in rows {
        let Ok(mut parts) = serde_json::from_str::<serde_json::Value>(&parts) else {
            continue;
        };
        let mut changed = false;
        for part in parts.as_array_mut().into_iter().flatten() {
            let Some(action) = part.pointer_mut("/Tool/action") else {
                continue;
            };
            let Some(call) = action.get(variant) else {
                continue;
            };
            *action = serde_json::json!({
                "ToolCall": { "name": tool, "input": call.to_string() }
            });
            changed = true;
        }
        if changed {
            connection.execute(
                "UPDATE messages SET parts = ?2 WHERE id = ?1",
                params![id, parts.to_string()],
            )?;
        }
    }
    connection.execute("INSERT INTO meta (key, value) VALUES (?1, '1')", [key])?;
    Ok(())
}

fn answer_prompts_by_default(connection: &Connection) -> rusqlite::Result<()> {
    const KEY: &str = "bots_answer_prompts_on";
    let done: Option<String> = connection
        .query_row("SELECT value FROM meta WHERE key = ?1", [KEY], |row| {
            row.get(0)
        })
        .optional()?;
    if done.is_some() {
        return Ok(());
    }
    connection.execute(
        "UPDATE bots SET answer_prompts = ?1 WHERE answer_prompts IS NULL OR answer_prompts = '[]'",
        [prompt_kinds(&PromptKind::ALL)],
    )?;
    connection.execute(
        "INSERT OR IGNORE INTO meta (key, value) VALUES (?1, '1')",
        [KEY],
    )?;
    Ok(())
}

fn clear_legacy_defaults(connection: &Connection) -> rusqlite::Result<()> {
    const KEY: &str = "bots_legacy_defaults_cleared";
    let done: Option<String> = connection
        .query_row("SELECT value FROM meta WHERE key = ?1", [KEY], |row| {
            row.get(0)
        })
        .optional()?;
    if done.is_some() {
        return Ok(());
    }
    for legacy in LEGACY_DEFAULT_INSTRUCTIONS {
        connection.execute(
            "UPDATE bots SET instructions = '' WHERE instructions = ?1",
            [legacy],
        )?;
    }
    let mut rows = connection
        .prepare("SELECT id, instructions, turn_reminder FROM bots WHERE turn_reminder <> ''")?;
    let mapped = rows.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
        ))
    })?;
    let mut folded: Vec<(i64, String)> = Vec::new();
    for row in mapped {
        let (id, instructions, reminder) = row?;
        if LEGACY_DEFAULT_TURN_REMINDERS.contains(&reminder.as_str()) {
            continue;
        }
        let trimmed = reminder.trim();
        let merged = if instructions.trim().is_empty() {
            format!("Per-turn reminder from the old bot settings:\n{trimmed}")
        } else {
            format!(
                "{}\n\nPer-turn reminder from the old bot settings:\n{trimmed}",
                instructions.trim_end()
            )
        };
        folded.push((id, merged));
    }
    drop(rows);
    for (id, merged) in &folded {
        connection.execute(
            "UPDATE bots SET instructions = ?2, turn_reminder = '' WHERE id = ?1",
            params![id, merged],
        )?;
    }
    connection.execute(
        "UPDATE bots SET turn_reminder = '' WHERE turn_reminder <> ''",
        [],
    )?;
    connection.execute("INSERT INTO meta (key, value) VALUES (?1, '1')", [KEY])?;
    Ok(())
}

type MessageRow = (
    i64,
    String,
    u64,
    Option<u64>,
    Option<String>,
    Option<String>,
    Option<String>,
);

fn message_row(row: &Row<'_>) -> rusqlite::Result<MessageRow> {
    Ok((
        row.get(0)?,
        row.get(1)?,
        row.get(2)?,
        row.get(3)?,
        row.get(4)?,
        row.get(5)?,
        row.get(6)?,
    ))
}

fn decode_message(row: MessageRow) -> Result<ChatMessage, BotsError> {
    let (role, parts, sent_at_ms, agent_session, agent_name, agent_program, peer_place) = row;
    let role = match role {
        0 => Role::User,
        2 => Role::Agent {
            session: SessionId(agent_session.unwrap_or_default()),
            name: agent_name.unwrap_or_default(),
            program: agent_program,
        },
        3 => Role::Compaction,
        4 => Role::PeerBot {
            place: peer_place.unwrap_or_default(),
            bot: BotId(agent_session.unwrap_or_default()),
            name: agent_name.unwrap_or_default(),
        },
        5 => Role::Task {
            task: agent_session.unwrap_or_default(),
            name: agent_name.unwrap_or_default(),
        },
        _ => Role::Bot,
    };
    Ok(ChatMessage {
        role,
        parts: serde_json::from_str(&parts).map_err(storage)?,
        sent_at_ms,
    })
}

fn add_column_if_missing(
    connection: &Connection,
    table: &str,
    column: &str,
    definition: &str,
) -> rusqlite::Result<()> {
    let mut statement = connection.prepare(&format!("PRAGMA table_info({table})"))?;
    let columns: Vec<String> = statement
        .query_map([], |row| row.get(1))?
        .collect::<rusqlite::Result<_>>()?;
    if !columns.iter().any(|existing| existing == column) {
        connection.execute(
            &format!("ALTER TABLE {table} ADD COLUMN {column} {definition}"),
            [],
        )?;
    }
    Ok(())
}

fn bot(row: &Row<'_>) -> rusqlite::Result<Bot> {
    Ok(Bot {
        id: BotId(row.get(0)?),
        spec: BotSpec {
            name: row.get(1)?,
            avatar: Avatar {
                shape: row.get(2)?,
                color: row.get(3)?,
            },
            provider: row.get(4)?,
            effort: row.get(5)?,
            soul: row.get(6)?,
            instructions: row.get(7)?,
            workspace: row.get(8)?,
            answer_prompts: row
                .get::<_, Option<String>>(9)?
                .map_or_else(PromptKind::all, |kinds| {
                    serde_json::from_str(&kinds).unwrap_or_default()
                }),
            trust_worker_dirs: row.get::<_, Option<i64>>(10)?.unwrap_or(0) != 0,
        },
    })
}

fn status_as_str(status: TaskRunStatus) -> &'static str {
    match status {
        TaskRunStatus::Idle => "idle",
        TaskRunStatus::Running => "running",
        TaskRunStatus::Succeeded => "succeeded",
        TaskRunStatus::Failed => "failed",
        TaskRunStatus::Queued => "queued",
        TaskRunStatus::Skipped => "skipped",
    }
}

fn parse_status(value: &str) -> TaskRunStatus {
    match value {
        "running" => TaskRunStatus::Running,
        "succeeded" => TaskRunStatus::Succeeded,
        "failed" => TaskRunStatus::Failed,
        "queued" => TaskRunStatus::Queued,
        "skipped" => TaskRunStatus::Skipped,
        _ => TaskRunStatus::Idle,
    }
}

fn schedule_text(schedule: &Schedule) -> Result<String, BotsError> {
    serde_json::to_string(schedule).map_err(storage)
}

fn task_row(row: &Row<'_>) -> rusqlite::Result<(ScheduledTask, u64)> {
    let schedule: String = row.get(4)?;
    let schedule: Schedule = serde_json::from_str(&schedule).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(4, rusqlite::types::Type::Text, error.into())
    })?;
    let enabled = row.get::<_, i64>(5)? != 0;
    let anchor_ms: u64 = row.get(6)?;
    let status: String = row.get(8)?;
    Ok((
        ScheduledTask {
            id: row.get(0)?,
            bot: BotId(row.get(1)?),
            next_run_ms: schedule::upcoming(&schedule, enabled, anchor_ms),
            spec: ScheduledTaskSpec {
                name: row.get(2)?,
                prompt: row.get(3)?,
                schedule,
                enabled,
            },
            last_run_ms: row.get(7)?,
            last_status: parse_status(&status),
            last_output: row.get(9)?,
        },
        anchor_ms,
    ))
}

fn prompt_kinds(kinds: &[PromptKind]) -> String {
    serde_json::json!(kinds).to_string()
}

fn storage(error: impl std::fmt::Display) -> BotsError {
    eprintln!("bots storage failed: {error}");
    BotsError::Storage(error.to_string())
}

#[cfg(test)]
mod tests {
    use mango_protocol::bots::{Outcome, Part};

    use super::*;

    #[test]
    fn a_create_agent_part_stored_before_gh_user_still_loads() {
        let part = Part::Tool {
            call: 1,
            action: Action::CreateAgent {
                name: "worker".to_owned(),
                program: "cat".to_owned(),
                args: Vec::new(),
                cwd: None,
                parent: None,
                prompt: None,
                gh_user: None,
                trust: None,
            },
            outcome: None,
        };
        let mut stored = serde_json::to_value(vec![part.clone()]).unwrap();
        let fields = stored[0]["Tool"]["action"]["CreateAgent"]
            .as_object_mut()
            .unwrap();
        assert!(fields.remove("gh_user").is_some());
        assert!(fields.remove("trust").is_some());
        assert_eq!(
            serde_json::from_value::<Vec<Part>>(stored).unwrap(),
            vec![part]
        );
    }

    fn spec(name: &str) -> BotSpec {
        BotSpec {
            name: name.to_owned(),
            avatar: Avatar {
                shape: "mug".to_owned(),
                color: "#ff6a1a".to_owned(),
            },
            provider: "p".to_owned(),
            effort: None,
            soul: String::new(),
            instructions: String::new(),
            workspace: None,
            answer_prompts: Vec::new(),
            trust_worker_dirs: false,
        }
    }

    #[test]
    fn tasks_left_queued_or_running_fail_and_others_keep_their_status() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let bot = store.create(spec("pip")).unwrap().id;
        let statuses = [
            TaskRunStatus::Queued,
            TaskRunStatus::Running,
            TaskRunStatus::Succeeded,
        ];
        let ids: Vec<u64> = statuses
            .iter()
            .map(|status| {
                let task = store
                    .create_task(
                        bot,
                        &ScheduledTaskSpec {
                            name: "t".to_owned(),
                            prompt: "p".to_owned(),
                            schedule: Schedule::Manual,
                            enabled: true,
                        },
                        0,
                    )
                    .unwrap();
                store
                    .record_task(bot, task.id, *status, None, None)
                    .unwrap();
                task.id
            })
            .collect();
        store.fail_unfinished_tasks().unwrap();
        let after: Vec<TaskRunStatus> = ids
            .iter()
            .map(|id| store.task(bot, *id).unwrap().last_status)
            .collect();
        assert_eq!(
            after,
            [
                TaskRunStatus::Failed,
                TaskRunStatus::Failed,
                TaskRunStatus::Succeeded
            ]
        );
    }

    #[test]
    fn the_project_folder_persists_through_create_update_and_clear() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let mut with_folder = spec("pip");
        with_folder.workspace = Some("/repo".to_owned());
        let created = store.create(with_folder.clone()).unwrap();
        assert_eq!(
            store.bot(created.id).unwrap().spec.workspace.as_deref(),
            Some("/repo")
        );

        with_folder.workspace = Some("/other".to_owned());
        store.update(created.id, with_folder.clone()).unwrap();
        assert_eq!(
            store.bot(created.id).unwrap().spec.workspace.as_deref(),
            Some("/other")
        );

        with_folder.workspace = None;
        store.update(created.id, with_folder).unwrap();
        assert_eq!(store.bot(created.id).unwrap().spec.workspace, None);
    }

    #[test]
    fn a_bot_answers_every_prompt_kind_unless_the_owner_narrows_it() {
        let mut fields = serde_json::to_value(spec("Mango")).unwrap();
        fields.as_object_mut().unwrap().remove("answer_prompts");
        let defaulted: BotSpec = serde_json::from_value(fields).unwrap();
        assert_eq!(defaulted.answer_prompts, PromptKind::ALL);

        let store = Store::open(Path::new(":memory:")).unwrap();
        let created = store.create(defaulted).unwrap();
        assert_eq!(
            store.bot(created.id).unwrap().spec.answer_prompts,
            PromptKind::ALL
        );
        assert!(!store.bot(created.id).unwrap().spec.trust_worker_dirs);

        let silent = store.create(spec("Silent")).unwrap();
        assert_eq!(store.bot(silent.id).unwrap().spec.answer_prompts, []);

        let mut allowed = spec("Mango");
        allowed.answer_prompts = vec![PromptKind::Trust, PromptKind::Auth];
        allowed.trust_worker_dirs = true;
        store.update(created.id, allowed).unwrap();
        assert!(store.bot(created.id).unwrap().spec.trust_worker_dirs);
        assert_eq!(
            store.bot(created.id).unwrap().spec.answer_prompts,
            [PromptKind::Trust, PromptKind::Auth]
        );
    }

    #[test]
    fn deleting_a_bot_removes_its_messages_and_memory() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let kept = store.create(spec("kept")).unwrap();
        let gone = store.create(spec("gone")).unwrap();
        let message = ChatMessage {
            role: Role::User,
            parts: vec![Part::Text("hi".to_owned())],
            sent_at_ms: 1,
        };
        for bot in [kept.id, gone.id] {
            store.add_message(bot, &message).unwrap();
            store.set_memory(bot, &["likes tea".to_owned()]).unwrap();
        }

        store.delete(gone.id).unwrap();

        assert_eq!(store.bots().unwrap(), vec![kept.clone()]);
        assert_eq!(store.history(kept.id, 10).unwrap(), vec![message]);
        let connection = store.connection();
        let orphans: i64 = connection
            .query_row(
                "SELECT (SELECT count(*) FROM messages WHERE bot = ?1)
                      + (SELECT count(*) FROM memory WHERE bot = ?1)",
                [gone.id.0],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(orphans, 0);
    }

    #[test]
    fn agent_reports_persist() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let bot = store.create(spec("coordinator")).unwrap();
        let child = SessionId(43);

        let report = ChatMessage {
            role: Role::Agent {
                session: child,
                name: "sub-worker".to_owned(),
                program: Some("shell".to_owned()),
            },
            parts: vec![Part::Text("PR #7 opened".to_owned())],
            sent_at_ms: 2000,
        };
        store.add_message(bot.id, &report).unwrap();
        assert_eq!(store.history(bot.id, 10).unwrap(), vec![report]);
    }

    #[test]
    fn history_returns_the_last_messages_oldest_first() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let bot = store.create(spec("b")).unwrap();
        for sent_at_ms in 1..=3 {
            store
                .add_message(
                    bot.id,
                    &ChatMessage {
                        role: Role::Bot,
                        parts: Vec::new(),
                        sent_at_ms,
                    },
                )
                .unwrap();
        }
        let times: Vec<u64> = store
            .history(bot.id, 2)
            .unwrap()
            .iter()
            .map(|message| message.sent_at_ms)
            .collect();
        assert_eq!(times, vec![2, 3]);
    }

    #[test]
    fn opening_a_store_once_turns_prompt_answers_on_for_existing_bots() {
        let dir =
            std::env::temp_dir().join(format!("mango-bots-store-prompts-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("bots.sqlite3");
        let (never_set, emptied, narrowed) = {
            let store = Store::open(&path).unwrap();
            let never_set = store.create(spec("never-set")).unwrap().id;
            let emptied = store.create(spec("emptied")).unwrap().id;
            let mut trust_only = spec("narrowed");
            trust_only.answer_prompts = vec![PromptKind::Trust];
            let narrowed = store.create(trust_only).unwrap().id;
            let connection = store.connection();
            connection
                .execute(
                    "UPDATE bots SET answer_prompts = NULL WHERE id = ?1",
                    [never_set.0],
                )
                .unwrap();
            connection
                .execute("DELETE FROM meta WHERE key = 'bots_answer_prompts_on'", [])
                .unwrap();
            (never_set, emptied, narrowed)
        };
        let store = Store::open(&path).unwrap();
        for bot in [never_set, emptied] {
            assert_eq!(store.bot(bot).unwrap().spec.answer_prompts, PromptKind::ALL);
        }
        assert_eq!(
            store.bot(narrowed).unwrap().spec.answer_prompts,
            [PromptKind::Trust]
        );

        let mut silenced = store.bot(emptied).unwrap().spec;
        silenced.answer_prompts = Vec::new();
        store.update(emptied, silenced).unwrap();
        drop(store);
        let reopened = Store::open(&path).unwrap();
        assert_eq!(reopened.bot(emptied).unwrap().spec.answer_prompts, []);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn opening_a_legacy_database_adds_the_effort_column() {
        let dir =
            std::env::temp_dir().join(format!("mango-bots-store-migrate-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("bots.sqlite3");
        {
            let connection = Connection::open(&path).unwrap();
            connection
                .execute_batch(
                    "CREATE TABLE bots (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        name TEXT NOT NULL,
                        shape TEXT NOT NULL,
                        color TEXT NOT NULL,
                        provider TEXT NOT NULL,
                        model TEXT,
                        soul TEXT NOT NULL,
                        instructions TEXT NOT NULL
                    );
                    INSERT INTO bots (name, shape, color, provider, model, soul, instructions)
                    VALUES ('legacy', 'mug', '#ff6a1a', 'p', 'm', '', '');",
                )
                .unwrap();
        }
        let store = Store::open(&path).unwrap();
        let bots = store.bots().unwrap();
        assert_eq!(bots.len(), 1);
        assert_eq!(bots[0].spec.name, "legacy");
        assert_eq!(bots[0].spec.effort, None);
        assert_eq!(store.terminal(bots[0].id).unwrap(), None);
        let mut updated = bots[0].spec.clone();
        updated.effort = Some("high".to_owned());
        updated.instructions = "Custom initial instructions".to_owned();
        store.update(bots[0].id, updated).unwrap();
        drop(store);

        let reopened = Store::open(&path).unwrap();
        let persisted = reopened.bot(bots[0].id).unwrap();
        assert_eq!(persisted.spec.effort.as_deref(), Some("high"));
        assert_eq!(persisted.spec.instructions, "Custom initial instructions");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_migration_clears_only_exact_legacy_defaults_and_folds_custom_reminders_once() {
        let dir =
            std::env::temp_dir().join(format!("mango-bots-store-legacy-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("bots.sqlite3");
        {
            let connection = Connection::open(&path).unwrap();
            connection
                .execute_batch(
                    "CREATE TABLE bots (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        name TEXT NOT NULL,
                        shape TEXT NOT NULL,
                        color TEXT NOT NULL,
                        provider TEXT NOT NULL,
                        model TEXT,
                        soul TEXT NOT NULL,
                        instructions TEXT NOT NULL,
                        turn_reminder TEXT NOT NULL DEFAULT ''
                    );
                    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
                )
                .unwrap();
            let legacy_instructions = LEGACY_DEFAULT_INSTRUCTIONS[0];
            let legacy_reminder = LEGACY_DEFAULT_TURN_REMINDERS[0];
            connection
                .execute(
                    "INSERT INTO bots (name, shape, color, provider, soul, instructions, turn_reminder) VALUES
                        ('exact', 'mug', '#ff6a1a', 'p', '', ?1, ?2),
                        ('edited', 'mug', '#ff6a1a', 'p', '', ?3, 'custom reminder'),
                        ('folded', 'mug', '#ff6a1a', 'p', '', 'Do X.', 'Keep updates under 3 bullets.'),
                        ('nearly', 'mug', '#ff6a1a', 'p', '', ?4, ?2)",
                    params![
                        legacy_instructions,
                        legacy_reminder,
                        format!("{legacy_instructions} "),
                        "You are a Mango bot assisting the owner."
                    ],
                )
                .unwrap();
        }
        let column = |name: &str, column: &str| -> String {
            let connection = Connection::open(&path).unwrap();
            connection
                .query_row(
                    &format!("SELECT {column} FROM bots WHERE name = ?1"),
                    [name],
                    |row| row.get(0),
                )
                .unwrap()
        };
        let store = Store::open(&path).unwrap();
        let bots = store.bots().unwrap();
        let by_name = |name: &str| bots.iter().find(|bot| bot.spec.name == name).unwrap();
        assert_eq!(by_name("exact").spec.instructions, "");
        assert_eq!(column("exact", "turn_reminder"), "");
        assert_eq!(
            by_name("edited").spec.instructions,
            format!(
                "{}\n\nPer-turn reminder from the old bot settings:\ncustom reminder",
                LEGACY_DEFAULT_INSTRUCTIONS[0]
            )
        );
        assert_eq!(column("edited", "turn_reminder"), "");
        assert_eq!(
            by_name("folded").spec.instructions,
            "Do X.\n\nPer-turn reminder from the old bot settings:\nKeep updates under 3 bullets."
        );
        assert_eq!(column("folded", "turn_reminder"), "");
        assert_eq!(
            by_name("nearly").spec.instructions,
            "You are a Mango bot assisting the owner."
        );

        // the migration runs once: a legacy default written after the first open survives
        {
            let connection = Connection::open(&path).unwrap();
            connection
                .execute(
                    "UPDATE bots SET instructions = ?1 WHERE name = 'nearly'",
                    [LEGACY_DEFAULT_INSTRUCTIONS[0]],
                )
                .unwrap();
        }
        drop(store);
        let store = Store::open(&path).unwrap();
        let bots = store.bots().unwrap();
        let nearly = bots.iter().find(|bot| bot.spec.name == "nearly").unwrap();
        assert_eq!(nearly.spec.instructions, LEGACY_DEFAULT_INSTRUCTIONS[0]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn normalize_legacy_defaults_clears_only_exact_matches() {
        let mut legacy = spec("legacy");
        legacy.instructions = LEGACY_DEFAULT_INSTRUCTIONS[1].to_owned();
        normalize_legacy_defaults(&mut legacy);
        assert_eq!(legacy.instructions, "");

        let mut edited = spec("edited");
        edited.instructions = format!("{} Please.", LEGACY_DEFAULT_INSTRUCTIONS[0]);
        let expected = edited.instructions.clone();
        normalize_legacy_defaults(&mut edited);
        assert_eq!(edited.instructions, expected);
    }

    #[test]
    fn the_terminal_session_of_a_bot_is_stored_and_cleared() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let bot = store.create(spec("pip")).unwrap();
        assert_eq!(store.terminal(bot.id).unwrap(), None);
        store.set_terminal(bot.id, Some(SessionId(41))).unwrap();
        assert_eq!(store.terminal(bot.id).unwrap(), Some(SessionId(41)));
        assert_eq!(
            store.bot_with_terminal(SessionId(41)).unwrap(),
            Some(bot.id)
        );
        assert_eq!(store.bot_with_terminal(SessionId(42)).unwrap(), None);
        store.set_terminal(bot.id, None).unwrap();
        assert_eq!(store.terminal(bot.id).unwrap(), None);
        assert!(matches!(
            store.terminal(BotId(99)),
            Err(BotsError::NotFound(BotId(99)))
        ));
    }

    #[test]
    fn stored_call_user_and_show_parts_load_as_generic_tool_calls() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let bot = store.create(spec("caller")).unwrap();
        let placeholder = |sent_at_ms| ChatMessage {
            role: Role::Bot,
            parts: Vec::new(),
            sent_at_ms,
        };
        store.add_message(bot.id, &placeholder(1)).unwrap();
        store.add_message(bot.id, &placeholder(2)).unwrap();
        let legacy = r##"[{"Text":"Calling"},{"Tool":{"call":3,"action":{"CallUser":{"reason":"prod down","opening_line":"Hi"}},"outcome":{"Text":"CallUser ringing"}}},{"Tool":{"call":4,"action":{"Show":{"title":"Plan","content":"# Plan"}},"outcome":null}}]"##;
        let text_only = r#"[{"Text":"what is CallUser?"}]"#;
        {
            let connection = store.connection();
            connection
                .execute(
                    "UPDATE messages SET parts = ?1 WHERE sent_at_ms = 1",
                    [legacy],
                )
                .unwrap();
            connection
                .execute(
                    "UPDATE messages SET parts = ?1 WHERE sent_at_ms = 2",
                    [text_only],
                )
                .unwrap();
            connection
                .execute(
                    "DELETE FROM meta WHERE key IN ('bots_call_user_parts_rewritten', 'bots_show_parts_rewritten')",
                    [],
                )
                .unwrap();
            migrate(&connection).unwrap();
        }
        let history = store.history(bot.id, 10).unwrap();
        assert_eq!(
            history[0].parts,
            vec![
                Part::Text("Calling".to_owned()),
                Part::Tool {
                    call: 3,
                    action: Action::ToolCall {
                        name: "call_user".to_owned(),
                        input: r#"{"opening_line":"Hi","reason":"prod down"}"#.to_owned(),
                    },
                    outcome: Some(Outcome::Text("CallUser ringing".to_owned())),
                },
                Part::Tool {
                    call: 4,
                    action: Action::ToolCall {
                        name: "show_artifact".to_owned(),
                        input: r##"{"content":"# Plan","title":"Plan"}"##.to_owned(),
                    },
                    outcome: None,
                },
            ]
        );
        assert_eq!(
            history[1].parts,
            vec![Part::Text("what is CallUser?".to_owned())]
        );
    }

    #[test]
    fn image_parts_round_trip_in_history() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let bot = store.create(spec("vision")).unwrap();
        let png = vec![137, 80, 78, 71, 13, 10, 26, 10];
        let message = ChatMessage {
            role: Role::User,
            parts: vec![
                Part::Image {
                    mime_type: "image/png".to_owned(),
                    name: Some("shot.png".to_owned()),
                    data: png.clone(),
                },
                Part::Text("Inspect this".to_owned()),
            ],
            sent_at_ms: 42,
        };
        store.add_message(bot.id, &message).unwrap();
        assert_eq!(store.history(bot.id, 10).unwrap(), vec![message]);
    }

    #[test]
    fn video_parts_round_trip_in_history() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let bot = store.create(spec("media")).unwrap();
        let message = ChatMessage {
            role: Role::User,
            parts: vec![
                Part::Video {
                    mime_type: "video/mp4".to_owned(),
                    name: Some("demo.mp4".to_owned()),
                    size: 2048,
                    attachment_id: "1700-1-demo.mp4".to_owned(),
                },
                Part::Text("Analyze this clip".to_owned()),
            ],
            sent_at_ms: 99,
        };
        store.add_message(bot.id, &message).unwrap();
        assert_eq!(store.history(bot.id, 10).unwrap(), vec![message]);
    }

    #[test]
    fn file_parts_round_trip_in_history() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let bot = store.create(spec("files")).unwrap();
        let message = ChatMessage {
            role: Role::User,
            parts: vec![
                Part::File {
                    mime_type: "application/pdf".to_owned(),
                    name: Some("report.pdf".to_owned()),
                    size: 617,
                    attachment_id: "1700-2-report.pdf".to_owned(),
                },
                Part::Text("What does page 1 say?".to_owned()),
            ],
            sent_at_ms: 100,
        };
        store.add_message(bot.id, &message).unwrap();
        assert_eq!(store.history(bot.id, 10).unwrap(), vec![message]);
    }
}
