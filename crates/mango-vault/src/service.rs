use std::path::PathBuf;

use mango_daemon::{EventSink, Service};
use mango_protocol::session::SessionId;
use tokio::sync::Mutex;

use crate::family::{Entry, EntrySummary, Vault, VaultError, VaultRequest, VaultResponse};
use crate::store::Store;
use crate::typing::{TypingFailed, Typist};

pub struct VaultService<T> {
    store: Mutex<Store>,
    typist: T,
}

impl<T: Typist> VaultService<T> {
    pub fn new(state_dir: PathBuf, typist: T) -> Self {
        Self {
            store: Mutex::new(Store::new(state_dir)),
            typist,
        }
    }

    async fn respond(&self, request: VaultRequest) -> Result<VaultResponse, VaultError> {
        match request {
            VaultRequest::List => self.list().await,
            VaultRequest::Reveal { name } => Ok(VaultResponse::Entry(self.entry(&name).await?)),
            VaultRequest::Put(entry) => self.put(entry).await,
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

    async fn put(&self, entry: Entry) -> Result<VaultResponse, VaultError> {
        if entry.name.is_empty() {
            return Err(VaultError::EmptyName);
        }
        let store = self.store.lock().await;
        let mut entries = store.load().await?;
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
}
