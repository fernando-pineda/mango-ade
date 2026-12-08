use std::path::PathBuf;

use mango_files::family::{
    Entry, EntryKind, Files, FilesError, FilesRequest, FilesResponse, MAX_PAGE,
};
use serde::Serialize;

use crate::place::{CommandError, Connector};

pub async fn home(connector: &Connector) -> Result<String, CommandError> {
    let mut client = connector.connect().await?;
    match client.request::<Files>(FilesRequest::Home).await? {
        FilesResponse::Home(path) => path
            .into_os_string()
            .into_string()
            .map_err(|_| CommandError::Refused("the home folder name is not UTF-8".to_owned())),
        FilesResponse::Error(error) => Err(refused(&error)),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn folders(connector: &Connector, path: PathBuf) -> Result<Vec<String>, CommandError> {
    let mut names: Vec<String> = entries(connector, path)
        .await?
        .into_iter()
        .filter(|entry| entry.kind == EntryKind::Directory)
        .filter_map(|entry| entry.name.into_string().ok())
        .collect();
    names.sort_by_cached_key(|name| name.to_lowercase());
    Ok(names)
}

pub async fn entries(connector: &Connector, path: PathBuf) -> Result<Vec<Entry>, CommandError> {
    let mut client = connector.connect().await?;
    let mut entries = Vec::new();
    let mut after = None;
    loop {
        let request = FilesRequest::List {
            path: path.clone(),
            after,
            limit: MAX_PAGE,
        };
        let listing = match client.request::<Files>(request).await? {
            FilesResponse::Listing(listing) => listing,
            FilesResponse::Error(error) => return Err(refused(&error)),
            _ => return Err(CommandError::Unexpected),
        };
        entries.extend(listing.entries);
        match listing.next_after {
            Some(next) => after = Some(next),
            None => return Ok(entries),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum EntryKindDto {
    File,
    Directory,
    Symlink,
    Special,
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

pub fn refused(error: &FilesError) -> CommandError {
    let reason = match error {
        FilesError::NotAbsolute => "the path is not absolute".to_owned(),
        FilesError::NoHome => "the place has no home folder".to_owned(),
        FilesError::NotFound => "the path does not exist".to_owned(),
        FilesError::PermissionDenied => "permission denied".to_owned(),
        FilesError::NotADirectory => "not a folder".to_owned(),
        FilesError::IsADirectory => "is a folder".to_owned(),
        FilesError::SpecialFile => "not a regular file".to_owned(),
        FilesError::StorageFull => "the disk is full".to_owned(),
        FilesError::ReadOnly => "the file system is read-only".to_owned(),
        FilesError::Io(reason) => reason.clone(),
        other => format!("{other:?}"),
    };
    CommandError::Refused(reason)
}
