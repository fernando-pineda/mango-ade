use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::PathBuf;

use mango_protocol::session::Snapshot;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tokio_util::bytes::Bytes;

use crate::dir::SessionDir;

pub(crate) const HOLDER_WIRE: u32 = 1;
pub(crate) const PASTE_WIRE: u32 = 1;

#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct HolderSpec {
    pub command: Vec<String>,
    pub cwd: PathBuf,
    pub env: Vec<(String, String)>,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Serialize, Deserialize)]
pub(crate) enum ToHolder {
    Snapshot { id: u64, cols: u16, rows: u16 },
    Input(#[serde(with = "serde_bytes")] Vec<u8>),
    Resize { cols: u16, rows: u16 },
    Read { id: u64, last: u32 },
    Close { id: u64 },
    Paste { id: u64, text: String },
}

impl ToHolder {
    pub(crate) fn drives_client_output(&self) -> bool {
        matches!(
            self,
            Self::Snapshot { .. } | Self::Input(_) | Self::Resize { .. } | Self::Paste { .. }
        )
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub(crate) enum FromHolder {
    Welcome {
        pid: u32,
        last_output_ms: u64,
    },
    Output(#[serde(with = "serde_bytes")] Vec<u8>),
    Snapshot {
        id: u64,
        snapshot: Snapshot,
    },
    Text {
        id: u64,
        text: String,
    },
    Closing {
        id: u64,
    },
    Ready {
        pid: u32,
        last_output_ms: u64,
        wire: u32,
    },
    Pasted {
        id: u64,
        queued: bool,
    },
    Detected(crate::detection::Detected),
}

#[derive(Debug, thiserror::Error)]
pub enum SpecError {
    #[error("cannot access the holder spec {path}: {source}")]
    Io { path: PathBuf, source: io::Error },
    #[error("holder spec {path} is malformed: {source}")]
    Malformed {
        path: PathBuf,
        source: postcard::Error,
    },
}

pub(crate) fn encode<T: Serialize>(message: &T) -> Result<Bytes, postcard::Error> {
    postcard::to_allocvec(message).map(Bytes::from)
}

pub(crate) fn decode<T: DeserializeOwned>(frame: &[u8]) -> Result<T, postcard::Error> {
    postcard::from_bytes(frame)
}

pub(crate) fn write_spec(dir: &SessionDir, spec: &HolderSpec) -> Result<(), SpecError> {
    let path = dir.spec();
    let staged = dir.path().join("spec.new");
    let bytes = postcard::to_allocvec(spec).map_err(|source| SpecError::Malformed {
        path: path.clone(),
        source,
    })?;
    let io_error = |source| SpecError::Io {
        path: path.clone(),
        source,
    };
    let mut file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&staged)
        .map_err(io_error)?;
    file.write_all(&bytes).map_err(io_error)?;
    file.sync_all().map_err(io_error)?;
    fs::rename(&staged, &path).map_err(io_error)
}

pub(crate) fn read_spec(dir: &SessionDir) -> Result<HolderSpec, SpecError> {
    let path = dir.spec();
    let bytes = fs::read(&path).map_err(|source| SpecError::Io {
        path: path.clone(),
        source,
    })?;
    postcard::from_bytes(&bytes).map_err(|source| SpecError::Malformed { path, source })
}
