use std::fs::OpenOptions;
use std::io;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use mango_protocol::bots::BotId;
use mango_protocol::session::{
    AgentState, ReportedStatus, SessionId, TimelineEntry, TimelineEvent,
};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

const SCHEMA: &str = "
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        parent INTEGER,
        name TEXT NOT NULL,
        cwd TEXT NOT NULL,
        command TEXT NOT NULL,
        cols INTEGER NOT NULL,
        rows INTEGER NOT NULL,
        status_state TEXT,
        status_text TEXT,
        status_at_ms INTEGER NOT NULL DEFAULT 0,
        owner_bot INTEGER
    );
    CREATE TABLE IF NOT EXISTS timeline (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session INTEGER NOT NULL,
        at_ms INTEGER NOT NULL,
        kind TEXT NOT NULL,
        state TEXT,
        text TEXT
    );
    CREATE INDEX IF NOT EXISTS timeline_by_session ON timeline (session, id);
";
const COLUMNS: &str = "id, parent, name, cwd, command, cols, rows, status_state, status_text, status_at_ms, owner_bot, gh_user, env";

#[derive(Debug, thiserror::Error)]
pub(crate) enum StoreError {
    #[error("session database failed: {0}")]
    Sql(#[from] rusqlite::Error),
    #[error("cannot create the session database file: {0}")]
    File(io::Error),
    #[error("stored command is malformed: {0}")]
    Command(#[from] serde_json::Error),
    #[error("stored status state {0:?} is unknown")]
    State(String),
    #[error("stored timeline entry of kind {0:?} is malformed")]
    Timeline(String),
}

#[derive(Debug, Clone)]
pub(crate) struct StoredSession {
    pub id: SessionId,
    pub parent: Option<SessionId>,
    pub name: String,
    pub cwd: PathBuf,
    pub command: Vec<String>,
    pub cols: u16,
    pub rows: u16,
    pub status: Option<ReportedStatus>,
    pub status_at_ms: u64,
    pub owner_bot: Option<BotId>,
    pub gh_user: Option<String>,
    pub env: LaunchEnv,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct LaunchEnv {
    pub vars: Vec<(String, String)>,
    pub vault: Vec<(String, String)>,
}

pub(crate) struct NewSession<'a> {
    pub parent: Option<SessionId>,
    pub owner_bot: Option<BotId>,
    pub gh_user: Option<&'a str>,
    pub env: &'a LaunchEnv,
    pub name: &'a str,
    pub cwd: &'a Path,
    pub command: &'a [String],
    pub cols: u16,
    pub rows: u16,
}

pub(crate) struct Store(Mutex<Connection>);

impl Store {
    pub(crate) fn open(path: &Path) -> Result<Self, StoreError> {
        OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .open(path)
            .map_err(StoreError::File)?;
        let connection = Connection::open(path)?;
        connection.execute_batch(SCHEMA)?;
        add_column(&connection, "owner_bot", "INTEGER")?;
        add_column(&connection, "gh_user", "TEXT")?;
        add_column(&connection, "env", "TEXT")?;
        Ok(Self(Mutex::new(connection)))
    }

    fn connection(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn insert(&self, session: &NewSession<'_>) -> Result<SessionId, StoreError> {
        let connection = self.connection();
        connection.execute(
            "INSERT INTO sessions (parent, name, cwd, command, cols, rows, owner_bot, gh_user, env) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                session.parent.map(|parent| parent.0),
                session.name,
                session.cwd.to_string_lossy(),
                serde_json::to_string(session.command)?,
                session.cols,
                session.rows,
                session.owner_bot.map(|bot| bot.0),
                session.gh_user,
                (*session.env != LaunchEnv::default())
                    .then(|| serde_json::to_string(session.env))
                    .transpose()?,
            ],
        )?;
        Ok(SessionId(connection.last_insert_rowid() as u64))
    }

    pub(crate) fn all(&self) -> Result<Vec<StoredSession>, StoreError> {
        let connection = self.connection();
        let mut statement =
            connection.prepare(&format!("SELECT {COLUMNS} FROM sessions ORDER BY id"))?;
        let rows = statement.query_map([], read_columns)?;
        rows.map(|row| stored_session(row?)).collect()
    }

    pub(crate) fn get(&self, id: SessionId) -> Result<Option<StoredSession>, StoreError> {
        let columns = self
            .connection()
            .query_row(
                &format!("SELECT {COLUMNS} FROM sessions WHERE id = ?1"),
                [id.0],
                read_columns,
            )
            .optional()?;
        columns.map(stored_session).transpose()
    }

    pub(crate) fn remove(&self, id: SessionId) -> Result<(), StoreError> {
        let mut connection = self.connection();
        let transaction = connection.transaction()?;
        transaction.execute(
            "UPDATE sessions SET parent = (SELECT parent FROM sessions WHERE id = ?1) WHERE parent = ?1",
            [id.0],
        )?;
        transaction.execute("DELETE FROM sessions WHERE id = ?1", [id.0])?;
        transaction.execute("DELETE FROM timeline WHERE session = ?1", [id.0])?;
        transaction.commit()?;
        Ok(())
    }

    pub(crate) fn set_size(&self, id: SessionId, cols: u16, rows: u16) -> Result<(), StoreError> {
        self.connection().execute(
            "UPDATE sessions SET cols = ?2, rows = ?3 WHERE id = ?1",
            params![id.0, cols, rows],
        )?;
        Ok(())
    }

    pub(crate) fn set_name(&self, id: SessionId, name: &str) -> Result<bool, StoreError> {
        let changed = self.connection().execute(
            "UPDATE sessions SET name = ?2 WHERE id = ?1",
            params![id.0, name],
        )?;
        Ok(changed > 0)
    }

    pub(crate) fn set_status(
        &self,
        id: SessionId,
        status: &ReportedStatus,
        at_ms: u64,
        record: bool,
    ) -> Result<(), StoreError> {
        let mut connection = self.connection();
        let transaction = connection.transaction()?;
        transaction.execute(
            "UPDATE sessions SET status_state = ?2, status_text = ?3, status_at_ms = ?4 WHERE id = ?1",
            params![id.0, state_name(status.state), status.text, at_ms],
        )?;
        if record {
            insert_timeline(
                &transaction,
                id,
                at_ms,
                &TimelineEvent::Status(status.clone()),
            )?;
        }
        transaction.commit()?;
        Ok(())
    }

    pub(crate) fn append_timeline(
        &self,
        id: SessionId,
        at_ms: u64,
        event: &TimelineEvent,
    ) -> Result<(), StoreError> {
        insert_timeline(&self.connection(), id, at_ms, event)
    }

    pub(crate) fn timeline(
        &self,
        id: SessionId,
        last: u32,
    ) -> Result<Vec<TimelineEntry>, StoreError> {
        let connection = self.connection();
        let mut statement = connection.prepare(
            "SELECT at_ms, kind, state, text FROM (
                SELECT id, at_ms, kind, state, text FROM timeline
                WHERE session = ?1 ORDER BY id DESC LIMIT ?2
            ) ORDER BY id",
        )?;
        let rows = statement.query_map(params![id.0, last], |row| {
            Ok((
                row.get::<_, u64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        })?;
        rows.map(|row| {
            let (at_ms, kind, state, text) = row?;
            Ok(TimelineEntry {
                at_ms,
                event: timeline_event(kind, state, text)?,
            })
        })
        .collect()
    }
}

fn add_column(connection: &Connection, name: &str, kind: &str) -> Result<(), StoreError> {
    let has_column = connection
        .prepare("SELECT 1 FROM pragma_table_info('sessions') WHERE name = ?1")?
        .exists([name])?;
    if !has_column {
        connection.execute_batch(&format!("ALTER TABLE sessions ADD COLUMN {name} {kind}"))?;
    }
    Ok(())
}

fn insert_timeline(
    connection: &Connection,
    id: SessionId,
    at_ms: u64,
    event: &TimelineEvent,
) -> Result<(), StoreError> {
    let (kind, state, text) = match event {
        TimelineEvent::Status(status) => (
            "status",
            Some(state_name(status.state)),
            status.text.as_deref(),
        ),
        TimelineEvent::Computer(action) => ("computer", None, Some(action.as_str())),
        TimelineEvent::Secret(name) => ("secret", None, Some(name.as_str())),
    };
    connection.execute(
        "INSERT INTO timeline (session, at_ms, kind, state, text) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![id.0, at_ms, kind, state, text],
    )?;
    Ok(())
}

fn timeline_event(
    kind: String,
    state: Option<String>,
    text: Option<String>,
) -> Result<TimelineEvent, StoreError> {
    match (kind.as_str(), state, text) {
        ("status", Some(state), text) => Ok(TimelineEvent::Status(ReportedStatus {
            state: parse_state(&state)?,
            text,
        })),
        ("computer", None, Some(action)) => Ok(TimelineEvent::Computer(action)),
        ("secret", None, Some(name)) => Ok(TimelineEvent::Secret(name)),
        _ => Err(StoreError::Timeline(kind)),
    }
}

type Columns = (
    u64,
    Option<u64>,
    String,
    String,
    String,
    u16,
    u16,
    Option<String>,
    Option<String>,
    u64,
    Option<u64>,
    Option<String>,
    Option<String>,
);

fn read_columns(row: &Row<'_>) -> rusqlite::Result<Columns> {
    Ok((
        row.get(0)?,
        row.get(1)?,
        row.get(2)?,
        row.get(3)?,
        row.get(4)?,
        row.get(5)?,
        row.get(6)?,
        row.get(7)?,
        row.get(8)?,
        row.get(9)?,
        row.get(10)?,
        row.get(11)?,
        row.get(12)?,
    ))
}

fn stored_session(columns: Columns) -> Result<StoredSession, StoreError> {
    let (
        id,
        parent,
        name,
        cwd,
        command,
        cols,
        rows,
        state,
        text,
        status_at_ms,
        owner_bot,
        gh_user,
        env,
    ) = columns;
    let status = state
        .map(|state| {
            Ok::<_, StoreError>(ReportedStatus {
                state: parse_state(&state)?,
                text,
            })
        })
        .transpose()?;
    Ok(StoredSession {
        id: SessionId(id),
        parent: parent.map(SessionId),
        name,
        cwd: PathBuf::from(cwd),
        command: serde_json::from_str(&command)?,
        cols,
        rows,
        status,
        status_at_ms,
        owner_bot: owner_bot.map(BotId),
        gh_user,
        env: env
            .map(|env| serde_json::from_str(&env))
            .transpose()?
            .unwrap_or_default(),
    })
}

fn state_name(state: AgentState) -> &'static str {
    match state {
        AgentState::Working => "working",
        AgentState::Waiting => "waiting",
        AgentState::Done => "done",
    }
}

fn parse_state(name: &str) -> Result<AgentState, StoreError> {
    match name {
        "working" => Ok(AgentState::Working),
        "waiting" => Ok(AgentState::Waiting),
        "done" => Ok(AgentState::Done),
        other => Err(StoreError::State(other.to_owned())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opening_a_store_without_owner_bot_keeps_its_sessions_unowned() {
        let dir = std::env::temp_dir().join(format!("mango-session-store-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("sessions.db");
        Connection::open(&path)
            .unwrap()
            .execute_batch(
                "CREATE TABLE sessions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    parent INTEGER,
                    name TEXT NOT NULL,
                    cwd TEXT NOT NULL,
                    command TEXT NOT NULL,
                    cols INTEGER NOT NULL,
                    rows INTEGER NOT NULL,
                    status_state TEXT,
                    status_text TEXT,
                    status_at_ms INTEGER NOT NULL DEFAULT 0
                );
                INSERT INTO sessions (name, cwd, command, cols, rows)
                    VALUES ('old', '/tmp', '[\"sh\"]', 80, 24);",
            )
            .unwrap();
        let store = Store::open(&path).unwrap();
        let worker = store
            .insert(&NewSession {
                parent: None,
                owner_bot: Some(BotId(3)),
                gh_user: Some("octo"),
                env: &LaunchEnv::default(),
                name: "worker",
                cwd: Path::new("/tmp"),
                command: &["sh".to_owned()],
                cols: 80,
                rows: 24,
            })
            .unwrap();
        let owners: Vec<_> = store
            .all()
            .unwrap()
            .into_iter()
            .map(|session| (session.id, session.owner_bot))
            .collect();
        assert_eq!(owners, [(SessionId(1), None), (worker, Some(BotId(3)))]);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
