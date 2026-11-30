use std::path::PathBuf;

use mango_files::family::{EntryKind, Files, FilesError, FilesRequest, FilesResponse, MAX_PAGE};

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
    let mut client = connector.connect().await?;
    let mut names = Vec::new();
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
        names.extend(
            listing
                .entries
                .into_iter()
                .filter(|entry| entry.kind == EntryKind::Directory)
                .filter_map(|entry| entry.name.into_string().ok()),
        );
        match listing.next_after {
            Some(next) => after = Some(next),
            None => break,
        }
    }
    names.sort_by_cached_key(|name| name.to_lowercase());
    Ok(names)
}

fn refused(error: &FilesError) -> CommandError {
    let reason = match error {
        FilesError::NotAbsolute => "the path is not absolute".to_owned(),
        FilesError::NoHome => "the place has no home folder".to_owned(),
        FilesError::NotFound => "the folder does not exist".to_owned(),
        FilesError::PermissionDenied => "permission denied".to_owned(),
        FilesError::NotADirectory => "not a folder".to_owned(),
        FilesError::Io(reason) => reason.clone(),
        other => format!("{other:?}"),
    };
    CommandError::Refused(reason)
}
