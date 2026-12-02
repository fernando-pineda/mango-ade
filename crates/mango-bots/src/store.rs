use std::collections::BTreeSet;
use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError};

use mango_daemon::random_hex;
use mango_protocol::bots::{
    Action, AutomatedTask, AutomatedTaskSpec, Avatar, Bot, BotId, BotSpec, BotsError, ChatMessage,
    Part, Role, TaskRunStatus,
};

use crate::composio;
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
    model TEXT,
    effort TEXT,
    soul TEXT NOT NULL,
    instructions TEXT NOT NULL,
    turn_reminder TEXT NOT NULL DEFAULT '',
    calls_enabled INTEGER NOT NULL DEFAULT 0,
    call_rules TEXT NOT NULL DEFAULT '',
    voice_id TEXT,
    call_cooldown_secs INTEGER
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
CREATE TABLE IF NOT EXISTS automated_tasks (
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
);
CREATE INDEX IF NOT EXISTS automated_tasks_by_bot ON automated_tasks (bot, id);
CREATE TABLE IF NOT EXISTS delegations (
    bot INTEGER NOT NULL REFERENCES bots (id) ON DELETE CASCADE,
    session INTEGER NOT NULL,
    delegated_at_ms INTEGER NOT NULL,
    PRIMARY KEY (bot, session)
);
CREATE INDEX IF NOT EXISTS delegations_by_session ON delegations (session, bot);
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
";

const BOT_COLUMNS: &str = "id, name, shape, color, provider, model, effort, soul, instructions, turn_reminder, calls_enabled, call_rules, voice_id, call_cooldown_secs";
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
const TASK_COLUMNS: &str = "id, bot, name, toolkit, action, params_json, schedule_secs, enabled, last_run_ms, last_status, last_output";

pub(crate) struct Store(Mutex<Connection>);

impl Store {
    pub(crate) fn open(path: &Path) -> rusqlite::Result<Self> {
        let connection = Connection::open(path)?;
        connection.execute_batch(SCHEMA)?;
        migrate(&connection)?;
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
                "INSERT INTO bots (name, shape, color, provider, model, effort, soul, instructions, turn_reminder, calls_enabled, call_rules, voice_id, call_cooldown_secs)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                params![
                    spec.name,
                    spec.avatar.shape,
                    spec.avatar.color,
                    spec.provider,
                    spec.model,
                    spec.effort,
                    spec.soul,
                    spec.instructions,
                    spec.turn_reminder,
                    i64::from(spec.calls_enabled),
                    spec.call_rules,
                    spec.voice_id,
                    spec.call_cooldown_secs.map(i64::from)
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
                "UPDATE bots SET name = ?2, shape = ?3, color = ?4, provider = ?5, model = ?6,
                 effort = ?7, soul = ?8, instructions = ?9, turn_reminder = ?10,
                 calls_enabled = ?11, call_rules = ?12, voice_id = ?13, call_cooldown_secs = ?14 WHERE id = ?1",
                params![
                    id.0,
                    spec.name,
                    spec.avatar.shape,
                    spec.avatar.color,
                    spec.provider,
                    spec.model,
                    spec.effort,
                    spec.soul,
                    spec.instructions,
                    spec.turn_reminder,
                    i64::from(spec.calls_enabled),
                    spec.call_rules,
                    spec.voice_id,
                    spec.call_cooldown_secs.map(i64::from)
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

    pub(crate) fn get_meta(&self, key: &str) -> Result<Option<String>, BotsError> {
        self.connection()
            .query_row("SELECT value FROM meta WHERE key = ?1", [key], |row| {
                row.get(0)
            })
            .optional()
            .map_err(storage)
    }

    pub(crate) fn local_minutes_of_day(&self) -> Option<u32> {
        self.connection()
            .query_row(
                "SELECT CAST(strftime('%H', 'now', 'localtime') AS INTEGER) * 60 + CAST(strftime('%M', 'now', 'localtime') AS INTEGER)",
                [],
                |row| row.get::<_, i64>(0),
            )
            .ok()
            .and_then(|value| u32::try_from(value).ok())
    }

    pub(crate) fn set_meta(&self, key: &str, value: &str) -> Result<(), BotsError> {
        self.connection()
            .execute(
                "INSERT INTO meta (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )
            .map_err(storage)?;
        Ok(())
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

    pub(crate) fn uncompacted(
        &self,
        id: BotId,
    ) -> Result<(Option<ChatMessage>, Vec<ChatMessage>), BotsError> {
        let connection = self.connection();
        let latest_compaction = connection
            .query_row(
                "SELECT id, role, parts, sent_at_ms, agent_session, agent_name, agent_program, peer_place
                 FROM messages WHERE bot = ?1 AND role = 3 ORDER BY id DESC LIMIT 1",
                [id.0],
                |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        (
                            row.get::<_, i64>(1)?,
                            row.get::<_, String>(2)?,
                            row.get::<_, u64>(3)?,
                            row.get::<_, Option<u64>>(4)?,
                            row.get::<_, Option<String>>(5)?,
                            row.get::<_, Option<String>>(6)?,
                            row.get::<_, Option<String>>(7)?,
                        ),
                    ))
                },
            )
            .optional()
            .map_err(storage)?;
        let (after_id, previous) = match latest_compaction {
            Some((row_id, row)) => (row_id, Some(decode_message(row)?)),
            None => (0, None),
        };
        let mut statement = connection
            .prepare(
                "SELECT role, parts, sent_at_ms, agent_session, agent_name, agent_program, peer_place FROM messages
                 WHERE bot = ?1 AND id > ?2 ORDER BY id ASC",
            )
            .map_err(storage)?;
        let rows = statement
            .query_map(params![id.0, after_id], message_row)
            .map_err(storage)?;
        let mut messages = Vec::new();
        for row in rows {
            messages.push(decode_message(row.map_err(storage)?)?);
        }
        Ok((previous, messages))
    }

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

    pub(crate) fn record_delegation(
        &self,
        bot: BotId,
        session: SessionId,
        delegated_at_ms: u64,
    ) -> Result<(), BotsError> {
        self.connection()
            .execute(
                "INSERT INTO delegations (bot, session, delegated_at_ms) VALUES (?1, ?2, ?3)
                 ON CONFLICT(bot, session) DO UPDATE SET delegated_at_ms = excluded.delegated_at_ms",
                params![bot.0, session.0, delegated_at_ms],
            )
            .map_err(storage)?;
        Ok(())
    }

    pub(crate) fn has_delegation(
        &self,
        bot: BotId,
        sessions: &[SessionId],
    ) -> Result<bool, BotsError> {
        let connection = self.connection();
        let mut statement = connection
            .prepare("SELECT 1 FROM delegations WHERE bot = ?1 AND session = ?2 LIMIT 1")
            .map_err(storage)?;
        for session in sessions {
            if statement
                .query_row(params![bot.0, session.0], |_| Ok(()))
                .optional()
                .map_err(storage)?
                .is_some()
            {
                return Ok(true);
            }
        }
        Ok(false)
    }

    pub(crate) fn delegated_bots(&self, sessions: &[SessionId]) -> Result<Vec<BotId>, BotsError> {
        let connection = self.connection();
        let mut statement = connection
            .prepare("SELECT bot FROM delegations WHERE session = ?1 ORDER BY delegated_at_ms DESC")
            .map_err(storage)?;
        let mut seen = BTreeSet::new();
        let mut bots = Vec::new();
        for session in sessions {
            let rows = statement
                .query_map([session.0], |row| row.get::<_, u64>(0))
                .map_err(storage)?;
            for row in rows {
                let id = row.map_err(storage)?;
                if seen.insert(id) {
                    bots.push(BotId(id));
                }
            }
        }
        Ok(bots)
    }

    pub(crate) fn clear(&self, id: BotId) -> Result<(), BotsError> {
        self.connection()
            .execute("DELETE FROM messages WHERE bot = ?1", [id.0])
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

    pub(crate) fn tasks(&self, bot: BotId) -> Result<Vec<AutomatedTask>, BotsError> {
        let connection = self.connection();
        let mut statement = connection
            .prepare(&format!(
                "SELECT {TASK_COLUMNS} FROM automated_tasks WHERE bot = ?1 ORDER BY id"
            ))
            .map_err(storage)?;
        let rows = statement.query_map([bot.0], task_row).map_err(storage)?;
        rows.collect::<rusqlite::Result<_>>().map_err(storage)
    }

    pub(crate) fn task(&self, bot: BotId, id: u64) -> Result<AutomatedTask, BotsError> {
        self.connection()
            .query_row(
                &format!("SELECT {TASK_COLUMNS} FROM automated_tasks WHERE bot = ?1 AND id = ?2"),
                params![bot.0, id],
                task_row,
            )
            .optional()
            .map_err(storage)?
            .ok_or_else(|| BotsError::Refused(format!("there is no automated task {id}")))
    }

    pub(crate) fn due_tasks(&self, now_ms: u64) -> Result<Vec<AutomatedTask>, BotsError> {
        let connection = self.connection();
        let mut statement = connection
            .prepare(&format!(
                "SELECT {TASK_COLUMNS} FROM automated_tasks
                 WHERE enabled = 1 AND schedule_secs > 0
                   AND (last_run_ms IS NULL OR last_run_ms + schedule_secs * 1000 <= ?1)
                 ORDER BY id"
            ))
            .map_err(storage)?;
        let rows = statement.query_map([now_ms], task_row).map_err(storage)?;
        rows.collect::<rusqlite::Result<_>>().map_err(storage)
    }

    pub(crate) fn create_task(
        &self,
        bot: BotId,
        spec: AutomatedTaskSpec,
    ) -> Result<AutomatedTask, BotsError> {
        let connection = self.connection();
        connection
            .execute(
                "INSERT INTO automated_tasks (bot, name, toolkit, action, params_json, schedule_secs, enabled, last_status)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'idle')",
                params![
                    bot.0,
                    spec.name,
                    spec.toolkit,
                    spec.action,
                    spec.params_json,
                    spec.schedule_secs,
                    i64::from(spec.enabled),
                ],
            )
            .map_err(storage)?;
        let id = u64::try_from(connection.last_insert_rowid()).map_err(storage)?;
        Ok(AutomatedTask {
            id,
            bot,
            spec,
            last_run_ms: None,
            last_status: TaskRunStatus::Idle,
            last_output: None,
        })
    }

    pub(crate) fn update_task(
        &self,
        bot: BotId,
        id: u64,
        spec: AutomatedTaskSpec,
    ) -> Result<AutomatedTask, BotsError> {
        let changed = self
            .connection()
            .execute(
                "UPDATE automated_tasks
                 SET name = ?3, toolkit = ?4, action = ?5, params_json = ?6, schedule_secs = ?7, enabled = ?8
                 WHERE bot = ?1 AND id = ?2",
                params![
                    bot.0,
                    id,
                    spec.name,
                    spec.toolkit,
                    spec.action,
                    spec.params_json,
                    spec.schedule_secs,
                    i64::from(spec.enabled),
                ],
            )
            .map_err(storage)?;
        if changed == 0 {
            return Err(BotsError::Refused(format!(
                "there is no automated task {id}"
            )));
        }
        self.task(bot, id)
    }

    pub(crate) fn delete_task(&self, bot: BotId, id: u64) -> Result<(), BotsError> {
        let changed = self
            .connection()
            .execute(
                "DELETE FROM automated_tasks WHERE bot = ?1 AND id = ?2",
                params![bot.0, id],
            )
            .map_err(storage)?;
        if changed == 0 {
            return Err(BotsError::Refused(format!(
                "there is no automated task {id}"
            )));
        }
        Ok(())
    }

    pub(crate) fn record_task_run(
        &self,
        bot: BotId,
        id: u64,
        ran_at_ms: Option<u64>,
        status: TaskRunStatus,
        output: Option<&str>,
    ) -> Result<AutomatedTask, BotsError> {
        self.connection()
            .execute(
                "UPDATE automated_tasks
                 SET last_run_ms = COALESCE(?3, last_run_ms), last_status = ?4, last_output = ?5
                 WHERE bot = ?1 AND id = ?2",
                params![bot.0, id, ran_at_ms, status_as_str(status), output],
            )
            .map_err(storage)?;
        self.task(bot, id)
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
                .prepare("SELECT DISTINCT bot FROM automated_tasks WHERE toolkit = ?1")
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
    add_column_if_missing(
        connection,
        "bots",
        "calls_enabled",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    add_column_if_missing(connection, "bots", "call_rules", "TEXT NOT NULL DEFAULT ''")?;
    add_column_if_missing(connection, "bots", "voice_id", "TEXT")?;
    add_column_if_missing(connection, "bots", "call_cooldown_secs", "INTEGER")?;
    add_column_if_missing(connection, "messages", "agent_session", "INTEGER")?;
    add_column_if_missing(connection, "messages", "agent_name", "TEXT")?;
    add_column_if_missing(connection, "messages", "agent_program", "TEXT")?;
    add_column_if_missing(connection, "messages", "peer_place", "TEXT")?;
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
            model: row.get(5)?,
            effort: row.get(6)?,
            soul: row.get(7)?,
            instructions: row.get(8)?,
            turn_reminder: row.get::<_, Option<String>>(9)?.unwrap_or_default(),
            calls_enabled: row.get::<_, Option<i64>>(10)?.unwrap_or(0) != 0,
            call_rules: row.get::<_, Option<String>>(11)?.unwrap_or_default(),
            voice_id: row.get(12)?,
            call_cooldown_secs: row
                .get::<_, Option<i64>>(13)?
                .and_then(|value| u32::try_from(value).ok()),
        },
    })
}

fn status_as_str(status: TaskRunStatus) -> &'static str {
    match status {
        TaskRunStatus::Idle => "idle",
        TaskRunStatus::Running => "running",
        TaskRunStatus::Succeeded => "succeeded",
        TaskRunStatus::Failed => "failed",
    }
}

fn parse_status(value: &str) -> TaskRunStatus {
    match value {
        "running" => TaskRunStatus::Running,
        "succeeded" => TaskRunStatus::Succeeded,
        "failed" => TaskRunStatus::Failed,
        _ => TaskRunStatus::Idle,
    }
}

fn task_row(row: &Row<'_>) -> rusqlite::Result<AutomatedTask> {
    let status: String = row.get(9)?;
    Ok(AutomatedTask {
        id: row.get(0)?,
        bot: BotId(row.get(1)?),
        spec: AutomatedTaskSpec {
            name: row.get(2)?,
            toolkit: row.get(3)?,
            action: row.get(4)?,
            params_json: row.get(5)?,
            schedule_secs: row.get(6)?,
            enabled: row.get::<_, i64>(7)? != 0,
        },
        last_run_ms: row.get(8)?,
        last_status: parse_status(&status),
        last_output: row.get(10)?,
    })
}

fn storage(error: impl std::fmt::Display) -> BotsError {
    eprintln!("bots storage failed: {error}");
    BotsError::Storage(error.to_string())
}

#[cfg(test)]
mod tests {
    use mango_protocol::bots::Part;

    use super::*;

    fn spec(name: &str) -> BotSpec {
        BotSpec {
            name: name.to_owned(),
            avatar: Avatar {
                shape: "mug".to_owned(),
                color: "#ff6a1a".to_owned(),
            },
            provider: "p".to_owned(),
            model: None,
            effort: None,
            soul: String::new(),
            instructions: String::new(),
            turn_reminder: String::new(),
            calls_enabled: false,
            call_rules: String::new(),
            voice_id: None,
            call_cooldown_secs: None,
        }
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
    fn delegations_and_agent_reports_persist_and_cascade_on_delete() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let bot = store.create(spec("coordinator")).unwrap();
        let other = store.create(spec("other")).unwrap();
        let agent = SessionId(42);
        let child = SessionId(43);

        store.record_delegation(bot.id, agent, 1000).unwrap();
        assert!(store.has_delegation(bot.id, &[agent]).unwrap());
        assert!(store.has_delegation(bot.id, &[child, agent]).unwrap());
        assert!(!store.has_delegation(bot.id, &[child]).unwrap());
        assert!(!store.has_delegation(other.id, &[agent]).unwrap());
        assert_eq!(store.delegated_bots(&[child, agent]).unwrap(), vec![bot.id]);
        assert!(store.delegated_bots(&[child]).unwrap().is_empty());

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

        store.delete(bot.id).unwrap();
        assert!(!store.has_delegation(bot.id, &[agent]).unwrap());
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
        assert_eq!(bots[0].spec.turn_reminder, "");
        let mut updated = bots[0].spec.clone();
        updated.effort = Some("high".to_owned());
        updated.instructions = "Custom initial instructions".to_owned();
        updated.turn_reminder = "Custom per-turn reminder".to_owned();
        store.update(bots[0].id, updated).unwrap();
        drop(store);

        let reopened = Store::open(&path).unwrap();
        let persisted = reopened.bot(bots[0].id).unwrap();
        assert_eq!(persisted.spec.effort.as_deref(), Some("high"));
        assert_eq!(persisted.spec.instructions, "Custom initial instructions");
        assert_eq!(persisted.spec.turn_reminder, "Custom per-turn reminder");
        let _ = std::fs::remove_dir_all(&dir);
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
}
