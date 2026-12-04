use std::path::{Path, PathBuf};

use mango_daemon::{Caller, EventSink, Service};
use mango_protocol::session::{SessionId, TimelineEvent};
use tokio::sync::{Mutex, mpsc};

use crate::family::{
    Entry, EntryChange, EntrySummary, Password, Vault, VaultError, VaultRequest, VaultResponse,
};
use crate::store::Store;
use crate::typing::{TypingFailed, Typist};

pub async fn read_password(state_dir: &Path, name: &str) -> Result<Option<Password>, VaultError> {
    let mut entries = Store::new(state_dir.to_owned()).load().await?;
    Ok(entries.remove(name).map(|entry| entry.password))
}

pub struct VaultService<T> {
    store: Mutex<Store>,
    typist: T,
    timeline: mpsc::UnboundedSender<(SessionId, TimelineEvent)>,
}

impl<T: Typist> VaultService<T> {
    pub fn new(
        state_dir: PathBuf,
        typist: T,
        timeline: mpsc::UnboundedSender<(SessionId, TimelineEvent)>,
    ) -> Self {
        Self {
            store: Mutex::new(Store::new(state_dir)),
            typist,
            timeline,
        }
    }

    fn record_use(&self, session: SessionId, name: &str) {
        let _ = self
            .timeline
            .send((session, TimelineEvent::Secret(name.to_owned())));
    }

    async fn respond(&self, request: VaultRequest) -> Result<VaultResponse, VaultError> {
        match request {
            VaultRequest::List => self.list().await,
            VaultRequest::Reveal { name, session } => self.reveal(&name, session).await,
            VaultRequest::Add(entry) => self.add(entry).await,
            VaultRequest::Update { name, change } => self.update(&name, change).await,
            VaultRequest::Delete { name } => self.delete(&name).await,
            VaultRequest::Fill { name, session } => self.fill(&name, session).await,
        }
    }

    async fn list(&self) -> Result<VaultResponse, VaultError> {
        let entries = self.store.lock().await.load().await?;
        Ok(VaultResponse::Entries(
            entries.values().map(EntrySummary::from).collect(),
        ))
    }

    async fn entry(&self, name: &str) -> Result<Entry, VaultError> {
        self.store
            .lock()
            .await
            .load()
            .await?
            .remove(name)
            .ok_or_else(|| VaultError::UnknownEntry(name.to_owned()))
    }

    async fn reveal(
        &self,
        name: &str,
        session: Option<SessionId>,
    ) -> Result<VaultResponse, VaultError> {
        let entry = self.entry(name).await?;
        if let Some(session) = session {
            self.record_use(session, name);
        }
        Ok(VaultResponse::Entry(entry))
    }

    async fn add(&self, entry: Entry) -> Result<VaultResponse, VaultError> {
        if entry.name.is_empty() {
            return Err(VaultError::EmptyName);
        }
        let store = self.store.lock().await;
        let mut entries = store.load().await?;
        if entries.contains_key(&entry.name) {
            return Err(VaultError::EntryExists(entry.name));
        }
        entries.insert(entry.name.clone(), entry);
        store.save(&entries).await?;
        Ok(VaultResponse::Stored)
    }

    async fn update(&self, name: &str, change: EntryChange) -> Result<VaultResponse, VaultError> {
        if change.name.is_empty() {
            return Err(VaultError::EmptyName);
        }
        let store = self.store.lock().await;
        let mut entries = store.load().await?;
        if change.name != name && entries.contains_key(&change.name) {
            return Err(VaultError::EntryExists(change.name));
        }
        let previous = entries
            .remove(name)
            .ok_or_else(|| VaultError::UnknownEntry(name.to_owned()))?;
        let entry = Entry {
            password: change.password.unwrap_or(previous.password),
            name: change.name,
            user: change.user,
            note: change.note,
        };
        entries.insert(entry.name.clone(), entry);
        store.save(&entries).await?;
        Ok(VaultResponse::Stored)
    }

    async fn delete(&self, name: &str) -> Result<VaultResponse, VaultError> {
        let store = self.store.lock().await;
        let mut entries = store.load().await?;
        if entries.remove(name).is_none() {
            return Err(VaultError::UnknownEntry(name.to_owned()));
        }
        store.save(&entries).await?;
        Ok(VaultResponse::Deleted)
    }

    async fn fill(&self, name: &str, session: SessionId) -> Result<VaultResponse, VaultError> {
        let entry = self.entry(name).await?;
        let text = format!("{}\t{}", entry.user, entry.password.expose());
        self.typist
            .type_text(session, &text)
            .await
            .map_err(|TypingFailed| VaultError::Typing(session))?;
        self.record_use(session, name);
        Ok(VaultResponse::Filled)
    }
}

impl<T: Typist> Service for VaultService<T> {
    type Family = Vault;

    async fn handle(&self, request: VaultRequest, _events: EventSink<Vault>) -> VaultResponse {
        self.respond(request)
            .await
            .unwrap_or_else(VaultResponse::Error)
    }

    fn authorize(&self, caller: Caller, request: &VaultRequest) -> Result<(), String> {
        match caller {
            Caller::Owner | Caller::Bot(_) => Ok(()),
            Caller::Session(session) => session_may(session, request),
        }
    }
}

fn session_may(caller: SessionId, request: &VaultRequest) -> Result<(), String> {
    match request {
        VaultRequest::Fill { session, .. } if *session != caller => Err(format!(
            "session {} may fill secrets only into its own display",
            caller.0
        )),
        VaultRequest::Reveal { session, .. } if *session != Some(caller) => Err(format!(
            "session {} may reveal secrets only as itself",
            caller.0
        )),
        VaultRequest::Add(_) | VaultRequest::Update { .. } | VaultRequest::Delete { .. } => {
            Err("only the owner may edit the vault".to_owned())
        }
        VaultRequest::List | VaultRequest::Reveal { .. } | VaultRequest::Fill { .. } => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Entry, EntryChange, Password};
    use mango_protocol::bots::BotId;

    struct NoTypist;

    impl Typist for NoTypist {
        async fn type_text(&self, _session: SessionId, _text: &str) -> Result<(), TypingFailed> {
            Ok(())
        }
    }

    fn name() -> String {
        "github".to_owned()
    }

    #[test]
    fn a_bot_has_the_same_vault_access_as_the_owner() {
        let (timeline, _) = mpsc::unbounded_channel();
        let service = VaultService::new(PathBuf::new(), NoTypist, timeline);
        let requests = [
            VaultRequest::List,
            VaultRequest::Reveal {
                name: name(),
                session: None,
            },
            VaultRequest::Reveal {
                name: name(),
                session: Some(SessionId(3)),
            },
            VaultRequest::Fill {
                name: name(),
                session: SessionId(3),
            },
            VaultRequest::Add(Entry {
                name: name(),
                user: String::new(),
                password: Password::new(String::new()),
                note: String::new(),
            }),
            VaultRequest::Update {
                name: name(),
                change: EntryChange {
                    name: name(),
                    user: String::new(),
                    password: None,
                    note: String::new(),
                },
            },
            VaultRequest::Delete { name: name() },
        ];
        for request in &requests {
            assert_eq!(service.authorize(Caller::Bot(BotId(1)), request), Ok(()));
        }
    }
}
