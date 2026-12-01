use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError};

use mango_protocol::bots::{
    AutomatedTask, AutomatedTaskSpec, Avatar, Bot, BotId, BotSpec, BotsError, ChatMessage, Role,
    TaskRunStatus,
};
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
    instructions TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY,
    bot INTEGER NOT NULL REFERENCES bots (id) ON DELETE CASCADE,
    role INTEGER NOT NULL,
    parts TEXT NOT NULL,
    sent_at_ms INTEGER NOT NULL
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
";

const BOT_COLUMNS: &str = "id, name, shape, color, provider, model, effort, soul, instructions";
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
                "INSERT INTO bots (name, shape, color, provider, model, effort, soul, instructions)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    spec.name,
                    spec.avatar.shape,
                    spec.avatar.color,
                    spec.provider,
                    spec.model,
                    spec.effort,
                    spec.soul,
                    spec.instructions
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
                 effort = ?7, soul = ?8, instructions = ?9 WHERE id = ?1",
                params![
                    id.0,
                    spec.name,
                    spec.avatar.shape,
                    spec.avatar.color,
                    spec.provider,
                    spec.model,
                    spec.effort,
                    spec.soul,
                    spec.instructions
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

    pub(crate) fn history(&self, id: BotId, last: u32) -> Result<Vec<ChatMessage>, BotsError> {
        let connection = self.connection();
        let mut statement = connection
            .prepare(
                "SELECT role, parts, sent_at_ms FROM messages WHERE bot = ?1
                 ORDER BY id DESC LIMIT ?2",
            )
            .map_err(storage)?;
        let rows = statement
            .query_map(params![id.0, last], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, u64>(2)?,
                ))
            })
            .map_err(storage)?;
        let mut messages = Vec::new();
        for row in rows {
            let (role, parts, sent_at_ms) = row.map_err(storage)?;
            messages.push(ChatMessage {
                role: if role == 0 { Role::User } else { Role::Bot },
                parts: serde_json::from_str(&parts).map_err(storage)?,
                sent_at_ms,
            });
        }
        messages.reverse();
        Ok(messages)
    }

    pub(crate) fn add_message(&self, id: BotId, message: &ChatMessage) -> Result<(), BotsError> {
        let role = match message.role {
            Role::User => 0,
            Role::Bot => 1,
        };
        let parts = serde_json::to_string(&message.parts).map_err(storage)?;
        self.connection()
            .execute(
                "INSERT INTO messages (bot, role, parts, sent_at_ms) VALUES (?1, ?2, ?3, ?4)",
                params![id.0, role, parts, message.sent_at_ms],
            )
            .map_err(storage)?;
        Ok(())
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

    fn connection(&self) -> MutexGuard<'_, Connection> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn migrate(connection: &Connection) -> rusqlite::Result<()> {
    let mut statement = connection.prepare("PRAGMA table_info(bots)")?;
    let columns: Vec<String> = statement
        .query_map([], |row| row.get(1))?
        .collect::<rusqlite::Result<_>>()?;
    if !columns.iter().any(|column| column == "effort") {
        connection.execute("ALTER TABLE bots ADD COLUMN effort TEXT", [])?;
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
        let mut updated = bots[0].spec.clone();
        updated.effort = Some("high".to_owned());
        store.update(bots[0].id, updated).unwrap();
        assert_eq!(
            store.bot(bots[0].id).unwrap().spec.effort.as_deref(),
            Some("high")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
