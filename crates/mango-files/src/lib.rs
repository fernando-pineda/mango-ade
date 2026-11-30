mod entry;
mod error;
pub mod family;
mod listing;
mod paste;
mod preview;
mod transfer;
mod upload;

use std::fs::{self, DirBuilder};
use std::io;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use mango_daemon::{EventSink, Service};
use mango_protocol::session::SessionId;

use crate::entry::{entry_name, stat_entry};
use crate::family::{Files, FilesError, FilesRequest, FilesResponse};
use crate::listing::list;
use crate::paste::{paste_path, remove_pastes};
use crate::transfer::{preview, read};
use crate::upload::Uploads;

#[derive(Clone)]
pub struct FilesService {
    state: Arc<State>,
}

struct State {
    pastes: PathBuf,
    uploads: Uploads,
}

impl FilesService {
    pub fn open(state_dir: &Path) -> io::Result<Self> {
        create_private_dir(state_dir)?;
        let root = fs::canonicalize(state_dir)?;
        let uploads = root.join("uploads");
        let pastes = root.join("pastes");
        create_private_dir(&uploads)?;
        create_private_dir(&pastes)?;
        Ok(Self {
            state: Arc::new(State {
                pastes,
                uploads: Uploads::open(uploads),
            }),
        })
    }

    pub async fn remove_pastes(&self, session: SessionId) -> io::Result<()> {
        let state = self.state.clone();
        tokio::task::spawn_blocking(move || remove_pastes(&state.pastes, session))
            .await
            .map_err(io::Error::other)?
    }
}

impl Service for FilesService {
    type Family = Files;

    async fn handle(&self, request: FilesRequest, _events: EventSink<Files>) -> FilesResponse {
        let state = self.state.clone();
        match tokio::task::spawn_blocking(move || state.respond(request)).await {
            Ok(response) => response,
            Err(error) => FilesResponse::Error(FilesError::Io(error.to_string())),
        }
    }
}

impl State {
    fn respond(&self, request: FilesRequest) -> FilesResponse {
        self.dispatch(request).unwrap_or_else(FilesResponse::Error)
    }

    fn dispatch(&self, request: FilesRequest) -> Result<FilesResponse, FilesError> {
        Ok(match request {
            FilesRequest::Home => {
                FilesResponse::Home(std::env::home_dir().ok_or(FilesError::NoHome)?)
            }
            FilesRequest::Stat { path } => {
                FilesResponse::Entry(stat_entry(absolute(&path)?, entry_name(&path))?)
            }
            FilesRequest::List { path, after, limit } => {
                FilesResponse::Listing(list(absolute(&path)?, after.as_deref(), limit)?)
            }
            FilesRequest::Read {
                path,
                offset,
                length,
            } => FilesResponse::Chunk(read(absolute(&path)?, offset, length)?),
            FilesRequest::Preview { path } => FilesResponse::Preview(preview(absolute(&path)?)?),
            FilesRequest::UploadBegin { path, size } => {
                FilesResponse::Upload(self.uploads.begin(absolute(&path)?, size)?)
            }
            FilesRequest::UploadChunk {
                upload,
                offset,
                bytes,
            } => FilesResponse::Upload(self.uploads.chunk(upload, offset, &bytes)?),
            FilesRequest::UploadStatus { upload } => {
                FilesResponse::Upload(self.uploads.status(upload)?)
            }
            FilesRequest::UploadCommit { upload } => {
                FilesResponse::Entry(self.uploads.commit(upload)?)
            }
            FilesRequest::UploadAbort { upload } => {
                self.uploads.abort(upload)?;
                FilesResponse::Aborted
            }
            FilesRequest::PasteBegin {
                session,
                name,
                size,
            } => FilesResponse::Upload(
                self.uploads
                    .begin(&paste_path(&self.pastes, session, &name)?, size)?,
            ),
        })
    }
}

fn absolute(path: &Path) -> Result<&Path, FilesError> {
    if path.is_absolute() {
        Ok(path)
    } else {
        Err(FilesError::NotAbsolute)
    }
}

fn create_private_dir(path: &Path) -> io::Result<()> {
    DirBuilder::new().recursive(true).mode(0o700).create(path)
}

fn random_id() -> Result<u64, FilesError> {
    getrandom::u64().map_err(|error| FilesError::Io(error.to_string()))
}
