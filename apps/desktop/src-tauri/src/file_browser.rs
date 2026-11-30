use std::path::PathBuf;

use mango_files::family::{
    Entry, EntryKind, Files, FilesRequest, FilesResponse, MAX_CHUNK, PreviewKind,
};
use mango_protocol::bus::{Bus, BusError, BusRequest, BusResponse};
use mango_protocol::session::SessionId;
use serde::Serialize;

use crate::files::{self, refused};
use crate::place::{CommandError, Connector};

pub mod transfers;

pub use transfers::{PublishTransfer, TransferDto, Transfers};

const IMAGE_LIMIT: usize = 32 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum EntryKindDto {
    File,
    Directory,
    Symlink,
    Special,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryDto {
    pub name: String,
    pub kind: EntryKindDto,
    pub size: u64,
    pub modified_ms: i64,
    pub readable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PreviewDto {
    Text {
        text: String,
        size: u64,
        truncated: bool,
    },
    Image {
        size: u64,
    },
    Video {
        size: u64,
    },
    Other {
        size: u64,
    },
}

pub async fn list(connector: &Connector, path: PathBuf) -> Result<Vec<EntryDto>, CommandError> {
    let mut entries: Vec<EntryDto> = files::entries(connector, path)
        .await?
        .into_iter()
        .filter_map(entry_dto)
        .collect();
    entries.sort_by_cached_key(|entry| {
        (
            entry.kind != EntryKindDto::Directory,
            entry.name.to_lowercase(),
        )
    });
    Ok(entries)
}

pub async fn kinds(
    connector: &Connector,
    paths: Vec<PathBuf>,
) -> Result<Vec<Option<EntryKindDto>>, CommandError> {
    let mut client = connector.connect().await?;
    let mut kinds = Vec::with_capacity(paths.len());
    for path in paths {
        kinds.push(
            match client.request::<Files>(FilesRequest::Stat { path }).await? {
                FilesResponse::Entry(entry) => Some(kind_dto(&entry.kind)),
                FilesResponse::Error(_) => None,
                _ => return Err(CommandError::Unexpected),
            },
        );
    }
    Ok(kinds)
}

fn kind_dto(kind: &EntryKind) -> EntryKindDto {
    match kind {
        EntryKind::File => EntryKindDto::File,
        EntryKind::Directory => EntryKindDto::Directory,
        EntryKind::Symlink { .. } => EntryKindDto::Symlink,
        EntryKind::Special => EntryKindDto::Special,
    }
}

fn entry_dto(entry: Entry) -> Option<EntryDto> {
    Some(EntryDto {
        kind: kind_dto(&entry.kind),
        name: entry.name.into_string().ok()?,
        size: entry.size,
        modified_ms: entry.modified_ms,
        readable: entry.readable,
    })
}

pub async fn preview(connector: &Connector, path: PathBuf) -> Result<PreviewDto, CommandError> {
    let mut client = connector.connect().await?;
    let preview = match client
        .request::<Files>(FilesRequest::Preview { path })
        .await?
    {
        FilesResponse::Preview(preview) => preview,
        FilesResponse::Error(error) => return Err(refused(&error)),
        _ => return Err(CommandError::Unexpected),
    };
    let size = preview.size;
    Ok(match preview.kind {
        PreviewKind::Text => {
            let truncated = size > preview.bytes.len() as u64;
            PreviewDto::Text {
                text: complete_utf8(preview.bytes),
                size,
                truncated,
            }
        }
        PreviewKind::Image => PreviewDto::Image { size },
        PreviewKind::Video => PreviewDto::Video { size },
        PreviewKind::Other => PreviewDto::Other { size },
    })
}

fn complete_utf8(mut bytes: Vec<u8>) -> String {
    let valid = match std::str::from_utf8(&bytes) {
        Ok(text) => text.len(),
        Err(error) => error.valid_up_to(),
    };
    bytes.truncate(valid);
    String::from_utf8_lossy(&bytes).into_owned()
}

pub async fn image(connector: &Connector, path: PathBuf) -> Result<Vec<u8>, CommandError> {
    let mut client = connector.connect().await?;
    let mut bytes = Vec::new();
    loop {
        let request = FilesRequest::Read {
            path: path.clone(),
            offset: bytes.len() as u64,
            length: MAX_CHUNK,
        };
        let chunk = match client.request::<Files>(request).await? {
            FilesResponse::Chunk(chunk) => chunk,
            FilesResponse::Error(error) => return Err(refused(&error)),
            _ => return Err(CommandError::Unexpected),
        };
        if chunk.is_empty() {
            return Ok(bytes);
        }
        if bytes.len() + chunk.len() > IMAGE_LIMIT {
            return Err(CommandError::Refused(
                "the image is larger than 32 MiB".to_owned(),
            ));
        }
        bytes.extend_from_slice(&chunk);
    }
}

pub async fn send_path(
    connector: &Connector,
    session: SessionId,
    path: String,
) -> Result<(), CommandError> {
    let mut client = connector.connect().await?;
    let request = BusRequest::Send {
        from: None,
        to: session,
        tree: false,
        text: path,
    };
    match client.request::<Bus>(request).await? {
        BusResponse::Sent(_) => Ok(()),
        BusResponse::Error(BusError::UnknownSession(session)) => {
            Err(CommandError::NotFound(session))
        }
        BusResponse::Error(error) => Err(CommandError::Refused(format!("{error:?}"))),
        BusResponse::Messages(_) => Err(CommandError::Unexpected),
    }
}
