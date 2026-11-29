use std::fs::{self, DirBuilder, File};
use std::io::{self, Write};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Component, Path, PathBuf};

use mango_protocol::session::SessionId;

use crate::family::FilesError;
use crate::random_id;

pub(crate) fn paste(
    pastes: &Path,
    session: SessionId,
    name: &str,
    bytes: &[u8],
) -> Result<PathBuf, FilesError> {
    if !is_plain_name(name) {
        return Err(FilesError::InvalidName);
    }
    let session_dir = session_pastes(pastes, session);
    DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&session_dir)?;
    let dir = session_dir.join(format!("{:016x}", random_id()?));
    DirBuilder::new().mode(0o700).create(&dir)?;
    let path = dir.join(name);
    if let Err(error) = write_new(&path, bytes) {
        if let Err(cleanup) = fs::remove_dir_all(&dir) {
            eprintln!("cannot remove {}: {cleanup}", dir.display());
        }
        return Err(error.into());
    }
    Ok(path)
}

pub(crate) fn remove_pastes(pastes: &Path, session: SessionId) -> io::Result<()> {
    match fs::remove_dir_all(session_pastes(pastes, session)) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        removed => removed,
    }
}

fn session_pastes(pastes: &Path, session: SessionId) -> PathBuf {
    pastes.join(session.0.to_string())
}

fn is_plain_name(name: &str) -> bool {
    let mut components = Path::new(name).components();
    matches!(
        (components.next(), components.next()),
        (Some(Component::Normal(component)), None) if component == name
    )
}

fn write_new(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = File::create_new(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}
