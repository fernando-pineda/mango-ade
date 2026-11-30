use mango_vault::{
    Entry, EntryChange, EntrySummary, Password, Vault, VaultError, VaultRequest, VaultResponse,
};
use serde::Serialize;

use crate::config::PlaceId;
use crate::place::{CommandError, Connector};

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CopyOutcome {
    Copied,
    Exists,
}

pub fn other(place: PlaceId) -> PlaceId {
    match place {
        PlaceId::Host => PlaceId::Local,
        PlaceId::Local => PlaceId::Host,
    }
}

pub async fn entries(connector: &Connector) -> Result<Vec<EntrySummary>, CommandError> {
    match request(connector, VaultRequest::List).await? {
        VaultResponse::Entries(mut entries) => {
            entries.sort_by_cached_key(|entry| entry.name.to_lowercase());
            Ok(entries)
        }
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn password(connector: &Connector, name: String) -> Result<Password, CommandError> {
    Ok(entry(connector, name).await?.password)
}

pub async fn add(connector: &Connector, entry: Entry) -> Result<(), CommandError> {
    stored(request(connector, VaultRequest::Add(entry)).await?)
}

pub async fn update(
    connector: &Connector,
    name: String,
    change: EntryChange,
) -> Result<(), CommandError> {
    stored(request(connector, VaultRequest::Update { name, change }).await?)
}

pub async fn delete(connector: &Connector, name: String) -> Result<(), CommandError> {
    match request(connector, VaultRequest::Delete { name }).await? {
        VaultResponse::Deleted => Ok(()),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn copy(
    from: &Connector,
    to: &Connector,
    name: String,
    replace: bool,
) -> Result<CopyOutcome, CommandError> {
    let entry = entry(from, name).await?;
    let copy = if replace {
        VaultRequest::Update {
            name: entry.name.clone(),
            change: EntryChange {
                name: entry.name,
                user: entry.user,
                password: Some(entry.password),
                note: entry.note,
            },
        }
    } else {
        VaultRequest::Add(entry)
    };
    match send(to, copy).await? {
        VaultResponse::Error(VaultError::EntryExists(_)) => Ok(CopyOutcome::Exists),
        response => stored(accepted(response)?).map(|()| CopyOutcome::Copied),
    }
}

async fn entry(connector: &Connector, name: String) -> Result<Entry, CommandError> {
    match request(
        connector,
        VaultRequest::Reveal {
            name,
            session: None,
        },
    )
    .await?
    {
        VaultResponse::Entry(entry) => Ok(entry),
        _ => Err(CommandError::Unexpected),
    }
}

fn stored(response: VaultResponse) -> Result<(), CommandError> {
    match response {
        VaultResponse::Stored => Ok(()),
        _ => Err(CommandError::Unexpected),
    }
}

async fn request(
    connector: &Connector,
    request: VaultRequest,
) -> Result<VaultResponse, CommandError> {
    accepted(send(connector, request).await?)
}

fn accepted(response: VaultResponse) -> Result<VaultResponse, CommandError> {
    match response {
        VaultResponse::Error(error) => Err(CommandError::Refused(error.to_string())),
        response => Ok(response),
    }
}

async fn send(connector: &Connector, request: VaultRequest) -> Result<VaultResponse, CommandError> {
    let mut client = connector.connect().await?;
    Ok(client.request::<Vault>(request).await?)
}
