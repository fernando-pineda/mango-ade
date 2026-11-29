use std::fs::{self, DirBuilder, Permissions};
use std::io;
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, PermissionsExt};
use std::path::{Path, PathBuf};

use tokio::net::{UnixListener, UnixStream};

const SOCKET_MODE: u32 = 0o600;
const DIR_MODE: u32 = 0o700;
const GROUP_OR_OTHER_BITS: u32 = 0o077;

#[derive(Debug, thiserror::Error)]
pub enum UnixError {
    #[error("socket path {0} has no parent directory")]
    NoParent(PathBuf),
    #[error("directory {0} is accessible by other users; use a directory with mode 0700")]
    DirTooOpen(PathBuf),
    #[error("{0} exists and is not a socket")]
    NotASocket(PathBuf),
    #[error("a daemon is already listening on {0}")]
    AlreadyRunning(PathBuf),
    #[error("{path}: {source}")]
    Io { path: PathBuf, source: io::Error },
}

pub struct UnixServer {
    listener: UnixListener,
    path: PathBuf,
}

impl UnixServer {
    pub async fn bind(path: &Path) -> Result<Self, UnixError> {
        prepare_dir(path)?;
        remove_stale_socket(path).await?;
        let io_error = |source| UnixError::Io {
            path: path.to_owned(),
            source,
        };
        let listener = UnixListener::bind(path).map_err(io_error)?;
        fs::set_permissions(path, Permissions::from_mode(SOCKET_MODE)).map_err(io_error)?;
        Ok(Self {
            listener,
            path: path.to_owned(),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub async fn accept(&self) -> io::Result<UnixStream> {
        let (stream, _) = self.listener.accept().await?;
        Ok(stream)
    }
}

impl Drop for UnixServer {
    fn drop(&mut self) {
        if let Err(error) = fs::remove_file(&self.path)
            && error.kind() != io::ErrorKind::NotFound
        {
            eprintln!("could not remove socket {}: {error}", self.path.display());
        }
    }
}

fn prepare_dir(path: &Path) -> Result<(), UnixError> {
    let dir = path
        .parent()
        .filter(|dir| !dir.as_os_str().is_empty())
        .ok_or_else(|| UnixError::NoParent(path.to_owned()))?;
    prepare_private_dir(dir)
}

pub fn prepare_private_dir(dir: &Path) -> Result<(), UnixError> {
    let io_error = |source| UnixError::Io {
        path: dir.to_owned(),
        source,
    };
    match fs::metadata(dir) {
        Ok(metadata) if metadata.permissions().mode() & GROUP_OR_OTHER_BITS != 0 => {
            Err(UnixError::DirTooOpen(dir.to_owned()))
        }
        Ok(_) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => DirBuilder::new()
            .recursive(true)
            .mode(DIR_MODE)
            .create(dir)
            .map_err(io_error),
        Err(error) => Err(io_error(error)),
    }
}

async fn remove_stale_socket(path: &Path) -> Result<(), UnixError> {
    let io_error = |source| UnixError::Io {
        path: path.to_owned(),
        source,
    };
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_socket() => {}
        Ok(_) => return Err(UnixError::NotASocket(path.to_owned())),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(io_error(error)),
    }
    match UnixStream::connect(path).await {
        Ok(_) => Err(UnixError::AlreadyRunning(path.to_owned())),
        Err(error) if error.kind() == io::ErrorKind::ConnectionRefused => {
            fs::remove_file(path).map_err(io_error)
        }
        Err(error) => Err(io_error(error)),
    }
}
