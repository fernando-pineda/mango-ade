use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError};

use mango_protocol::bus::{BusError, Message, MessageId};
use mango_protocol::session::SessionId;
use rusqlite::{Connection, Row, params};

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY,
    sender INTEGER,
    receiver INTEGER NOT NULL,
    text TEXT NOT NULL,
    sent_at_ms INTEGER NOT NULL,
    taken INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS messages_inbox ON messages (receiver, taken, id);
CREATE INDEX IF NOT EXISTS messages_by_sender ON messages (sender, id);
";

const INSERT: &str =
    "INSERT INTO messages (sender, receiver, text, sent_at_ms) VALUES (?1, ?2, ?3, ?4)";

const PENDING: &str = "
SELECT id, length(CAST(text AS BLOB)) FROM messages
WHERE receiver = ?1 AND taken = 0
ORDER BY id
";

const TAKE: &str = "
UPDATE messages SET taken = 1
WHERE receiver = ?1 AND taken = 0 AND id <= ?2
RETURNING id, sender, receiver, text, sent_at_ms
";

const RELEASE: &str = "UPDATE messages SET taken = 0 WHERE id = ?1";

const HISTORY: &str = "
SELECT id, sender, receiver, text, sent_at_ms FROM messages
WHERE sender = ?1 OR receiver = ?1
ORDER BY id DESC
LIMIT ?2
";

const MESSAGE_OVERHEAD: usize = 32;

pub(crate) struct Store(Mutex<Connection>);

impl Store {
    pub(crate) fn open(path: &Path) -> rusqlite::Result<Self> {
        let connection = Connection::open(path)?;
        connection.execute_batch(SCHEMA)?;
        Ok(Self(Mutex::new(connection)))
    }

    pub(crate) fn insert(
        &self,
        from: Option<SessionId>,
        receivers: &[SessionId],
        text: &str,
        sent_at_ms: u64,
    ) -> Result<Vec<MessageId>, BusError> {
        let mut connection = self.connection();
        let transaction = connection.transaction().map_err(storage)?;
        let mut ids = Vec::with_capacity(receivers.len());
        for receiver in receivers {
            transaction
                .execute(
                    INSERT,
                    params![from.map(|session| session.0), receiver.0, text, sent_at_ms],
                )
                .map_err(storage)?;
            let id = u64::try_from(transaction.last_insert_rowid()).map_err(storage)?;
            ids.push(MessageId(id));
        }
        transaction.commit().map_err(storage)?;
        Ok(ids)
    }

    pub(crate) fn take(&self, session: SessionId, budget: usize) -> Result<Vec<Message>, BusError> {
        let mut connection = self.connection();
        let transaction = connection.transaction().map_err(storage)?;
        let Some(last) = pending_within(&transaction, session, budget)? else {
            return Ok(Vec::new());
        };
        let mut statement = transaction.prepare(TAKE).map_err(storage)?;
        let rows = statement
            .query_map(params![session.0, last], message)
            .map_err(storage)?;
        let mut messages: Vec<Message> = rows.collect::<rusqlite::Result<_>>().map_err(storage)?;
        drop(statement);
        transaction.commit().map_err(storage)?;
        messages.sort_by_key(|message| message.id.0);
        Ok(messages)
    }

    pub(crate) fn release(&self, ids: &[MessageId]) -> Result<(), BusError> {
        let mut connection = self.connection();
        let transaction = connection.transaction().map_err(storage)?;
        for id in ids {
            transaction.execute(RELEASE, [id.0]).map_err(storage)?;
        }
        transaction.commit().map_err(storage)
    }

    pub(crate) fn history(
        &self,
        session: SessionId,
        last: u32,
        budget: usize,
    ) -> Result<Vec<Message>, BusError> {
        let connection = self.connection();
        let mut statement = connection.prepare(HISTORY).map_err(storage)?;
        let rows = statement
            .query_map(params![session.0, last], message)
            .map_err(storage)?;
        let mut charged = 0;
        let mut messages = Vec::new();
        for row in rows {
            let message = row.map_err(storage)?;
            let cost = message.text.len() + MESSAGE_OVERHEAD;
            if charged + cost > budget {
                break;
            }
            charged += cost;
            messages.push(message);
        }
        messages.reverse();
        Ok(messages)
    }

    fn connection(&self) -> MutexGuard<'_, Connection> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn pending_within(
    transaction: &rusqlite::Transaction<'_>,
    session: SessionId,
    budget: usize,
) -> Result<Option<u64>, BusError> {
    let mut statement = transaction.prepare(PENDING).map_err(storage)?;
    let rows = statement
        .query_map([session.0], |row| {
            Ok((row.get::<_, u64>(0)?, row.get::<_, usize>(1)?))
        })
        .map_err(storage)?;
    let mut charged = 0;
    let mut last = None;
    for row in rows {
        let (id, length) = row.map_err(storage)?;
        let cost = length + MESSAGE_OVERHEAD;
        if charged + cost > budget {
            break;
        }
        charged += cost;
        last = Some(id);
    }
    Ok(last)
}

fn message(row: &Row<'_>) -> rusqlite::Result<Message> {
    Ok(Message {
        id: MessageId(row.get(0)?),
        from: row.get::<_, Option<u64>>(1)?.map(SessionId),
        to: SessionId(row.get(2)?),
        text: row.get(3)?,
        sent_at_ms: row.get(4)?,
    })
}

fn storage(error: impl std::fmt::Display) -> BusError {
    eprintln!("bus storage failed: {error}");
    BusError::Storage
}
