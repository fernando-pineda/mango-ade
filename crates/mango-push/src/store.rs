use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError};

use mango_protocol::push::PushEnvironment;
use rusqlite::{Connection, Row, params};

const MIN_TOKEN_HEX_LEN: usize = 32;
const MAX_TOKEN_HEX_LEN: usize = 512;

const SCHEMA: &str = "
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
CREATE TABLE IF NOT EXISTS devices (
    token TEXT PRIMARY KEY,
    environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
    device_name TEXT,
    updated_at_ms INTEGER NOT NULL
);
";

const UPSERT: &str = "
INSERT INTO devices (token, environment, device_name, updated_at_ms)
VALUES (?1, ?2, ?3, ?4)
ON CONFLICT(token) DO UPDATE SET
    environment = excluded.environment,
    device_name = excluded.device_name,
    updated_at_ms = excluded.updated_at_ms
";

const DELETE: &str = "DELETE FROM devices WHERE token = ?1";

const LIST: &str = "
SELECT token, environment, device_name, updated_at_ms
FROM devices
ORDER BY updated_at_ms DESC, token ASC
";

const COUNT: &str = "SELECT COUNT(*) FROM devices";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegisteredDevice {
    pub token: String,
    pub environment: PushEnvironment,
    pub device_name: Option<String>,
    pub updated_at_ms: u64,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum TokenError {
    #[error("push device token must not be empty")]
    Empty,
    #[error(
        "push device token length must be an even number between {MIN_TOKEN_HEX_LEN} and {MAX_TOKEN_HEX_LEN} hex characters"
    )]
    InvalidLength,
    #[error("push device token must contain only hexadecimal characters")]
    NotHex,
}

pub fn normalize_token(raw: &str) -> Result<String, TokenError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(TokenError::Empty);
    }
    if !(MIN_TOKEN_HEX_LEN..=MAX_TOKEN_HEX_LEN).contains(&trimmed.len())
        || !trimmed.len().is_multiple_of(2)
    {
        return Err(TokenError::InvalidLength);
    }
    if !trimmed.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(TokenError::NotHex);
    }
    Ok(trimmed.to_ascii_lowercase())
}

pub(crate) struct Store(Mutex<Connection>);

impl Store {
    pub(crate) fn open(path: &Path) -> rusqlite::Result<Self> {
        let connection = Connection::open(path)?;
        connection.execute_batch(SCHEMA)?;
        Ok(Self(Mutex::new(connection)))
    }

    pub(crate) fn upsert(
        &self,
        token: &str,
        environment: PushEnvironment,
        device_name: Option<&str>,
        updated_at_ms: u64,
    ) -> rusqlite::Result<()> {
        self.connection().execute(
            UPSERT,
            params![token, env_name(environment), device_name, updated_at_ms],
        )?;
        Ok(())
    }

    pub(crate) fn delete(&self, token: &str) -> rusqlite::Result<bool> {
        let removed = self.connection().execute(DELETE, [token])?;
        Ok(removed > 0)
    }

    pub(crate) fn list(&self) -> rusqlite::Result<Vec<RegisteredDevice>> {
        let connection = self.connection();
        let mut statement = connection.prepare(LIST)?;
        let rows = statement.query_map([], parse_device)?;
        rows.collect()
    }

    pub(crate) fn count(&self) -> rusqlite::Result<u64> {
        let count: i64 = self.connection().query_row(COUNT, [], |row| row.get(0))?;
        Ok(u64::try_from(count).unwrap_or(0))
    }

    fn connection(&self) -> MutexGuard<'_, Connection> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn env_name(environment: PushEnvironment) -> &'static str {
    match environment {
        PushEnvironment::Sandbox => "sandbox",
        PushEnvironment::Production => "production",
    }
}

fn parse_env(value: &str) -> rusqlite::Result<PushEnvironment> {
    match value {
        "sandbox" => Ok(PushEnvironment::Sandbox),
        "production" => Ok(PushEnvironment::Production),
        other => Err(rusqlite::Error::FromSqlConversionFailure(
            1,
            rusqlite::types::Type::Text,
            format!("unknown push environment {other:?}").into(),
        )),
    }
}

fn parse_device(row: &Row<'_>) -> rusqlite::Result<RegisteredDevice> {
    let env_text: String = row.get(1)?;
    Ok(RegisteredDevice {
        token: row.get(0)?,
        environment: parse_env(&env_text)?,
        device_name: row.get(2)?,
        updated_at_ms: row.get(3)?,
    })
}
#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    use super::*;

    static NEXT_DB: AtomicU64 = AtomicU64::new(0);

    fn temp_db_path() -> PathBuf {
        let id = NEXT_DB.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir().join(format!(
            "mango-push-store-test-{}-{id}.sqlite3",
            std::process::id()
        ))
    }

    #[test]
    fn token_validation_normalizes_valid_hex_and_rejects_bad_inputs() {
        let valid = "AABBCCDD".repeat(8);
        assert_eq!(
            normalize_token(&format!("  {valid}  ")).unwrap(),
            valid.to_ascii_lowercase()
        );
        assert_eq!(normalize_token(""), Err(TokenError::Empty));
        assert_eq!(normalize_token("   "), Err(TokenError::Empty));
        assert_eq!(normalize_token("abcd"), Err(TokenError::InvalidLength));
        assert_eq!(
            normalize_token(&"a".repeat(63)),
            Err(TokenError::InvalidLength)
        );
        assert_eq!(
            normalize_token(&format!("{}zz", "a".repeat(62))),
            Err(TokenError::NotHex)
        );
        assert_eq!(
            normalize_token(&format!("../{}", "a".repeat(61))),
            Err(TokenError::NotHex)
        );
    }

    #[test]
    fn sqlite_upsert_update_list_and_delete() {
        let path = temp_db_path();
        let store = Store::open(&path).unwrap();
        let token = "0123456789abcdef".repeat(4);

        assert_eq!(store.count().unwrap(), 0);
        store
            .upsert(&token, PushEnvironment::Sandbox, Some("iPhone 15"), 100)
            .unwrap();
        assert_eq!(store.count().unwrap(), 1);

        let devices = store.list().unwrap();
        assert_eq!(devices.len(), 1);
        assert_eq!(devices[0].environment, PushEnvironment::Sandbox);
        assert_eq!(devices[0].device_name.as_deref(), Some("iPhone 15"));
        assert_eq!(devices[0].updated_at_ms, 100);

        // Duplicate upsert updates in-place.
        store
            .upsert(
                &token,
                PushEnvironment::Production,
                Some("iPhone 16 Pro"),
                200,
            )
            .unwrap();
        assert_eq!(store.count().unwrap(), 1);
        let updated = store.list().unwrap();
        assert_eq!(updated[0].environment, PushEnvironment::Production);
        assert_eq!(updated[0].device_name.as_deref(), Some("iPhone 16 Pro"));
        assert_eq!(updated[0].updated_at_ms, 200);

        assert!(store.delete(&token).unwrap());
        assert!(!store.delete(&token).unwrap());
        assert_eq!(store.count().unwrap(), 0);

        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }
}
