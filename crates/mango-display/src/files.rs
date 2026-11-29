use std::fs::{self, DirBuilder, File, OpenOptions};
use std::io::{self, Read, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::Path;

use crate::family::DisplayError;

const LOG_TAIL_BYTES: usize = 2000;

pub fn write_private(path: &Path, bytes: &[u8]) -> Result<(), DisplayError> {
    let temp = path.with_extension("tmp");
    let write = || -> io::Result<()> {
        let mut file = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&temp, path)?;
        match path.parent() {
            Some(parent) => File::open(parent)?.sync_all(),
            None => Ok(()),
        }
    };
    write().map_err(|error| failed(path, error))
}

pub fn create_private_dir(path: &Path) -> Result<(), DisplayError> {
    DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(path)
        .map_err(|error| failed(path, error))
}

pub fn remove_dir(path: &Path) -> Result<(), DisplayError> {
    match fs::remove_dir_all(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(failed(path, error)),
    }
}

pub fn random_bytes(count: usize) -> Result<Vec<u8>, DisplayError> {
    let source = Path::new("/dev/urandom");
    let mut bytes = vec![0; count];
    File::open(source)
        .and_then(|mut file| file.read_exact(&mut bytes))
        .map_err(|error| failed(source, error))?;
    Ok(bytes)
}

pub fn log_tail(path: &Path) -> String {
    match fs::read(path) {
        Ok(bytes) => {
            let start = bytes.len().saturating_sub(LOG_TAIL_BYTES);
            String::from_utf8_lossy(&bytes[start..]).trim().to_owned()
        }
        Err(error) => format!("no log at {}: {error}", path.display()),
    }
}

pub fn failed(path: &Path, error: io::Error) -> DisplayError {
    DisplayError::Failed(format!("{}: {error}", path.display()))
}
