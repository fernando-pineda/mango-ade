use std::collections::HashMap;
use std::fs;
use std::io;
use std::os::unix::fs::{DirBuilderExt, FileExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use mango_daemon::random_hex;
use mango_protocol::apps::{
    AppUpload, AppsError, MAX_APP_BYTES, MAX_FILES, MAX_TRANSFER_CHUNK_BYTES,
};
use rustix::fs::OFlags;

const MAX_PENDING_BYTES: u64 = 2 * MAX_APP_BYTES;
const DIR_MODE: u32 = 0o700;
const FILE_MODE: u32 = 0o600;

pub struct Uploads {
    dir: PathBuf,
    pending: Mutex<HashMap<String, Upload>>,
}

struct Upload {
    size: u64,
    written: u64,
    writing: bool,
}

pub struct Staged {
    pub path: String,
    pub file: PathBuf,
    pub bytes: u64,
}

pub struct Claimed(pub Vec<Staged>);

impl Drop for Claimed {
    fn drop(&mut self) {
        for staged in &self.0 {
            remove_staged(&staged.file);
        }
    }
}

impl Uploads {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            pending: Mutex::new(HashMap::new()),
        }
    }

    pub fn begin(&self, size: u64) -> Result<String, AppsError> {
        if size > MAX_APP_BYTES {
            return Err(AppsError::TooLarge(format!(
                "an app may hold at most {MAX_APP_BYTES} bytes"
            )));
        }
        let id = random_hex::<8>().map_err(|error| AppsError::Storage(error.to_string()))?;
        {
            let mut pending = self.pending();
            let bytes: u64 = pending.values().map(|upload| upload.size).sum();
            if pending.len() >= MAX_FILES || bytes + size > MAX_PENDING_BYTES {
                return Err(AppsError::TooLarge(
                    "too many app files are uploading; finish or discard them first".to_owned(),
                ));
            }
            pending.insert(
                id.clone(),
                Upload {
                    size,
                    written: 0,
                    writing: false,
                },
            );
        }
        let created = fs::DirBuilder::new()
            .recursive(true)
            .mode(DIR_MODE)
            .create(&self.dir)
            .and_then(|()| {
                fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .mode(FILE_MODE)
                    .custom_flags(OFlags::NOFOLLOW.bits() as i32)
                    .open(self.dir.join(&id))
            });
        if let Err(error) = created {
            self.pending().remove(&id);
            return Err(AppsError::Storage(error.to_string()));
        }
        Ok(id)
    }

    pub fn chunk(&self, id: &str, offset: u64, data: &[u8]) -> Result<(), AppsError> {
        if data.is_empty() || data.len() > MAX_TRANSFER_CHUNK_BYTES {
            return Err(AppsError::Invalid(format!(
                "send between 1 and {MAX_TRANSFER_CHUNK_BYTES} bytes per upload chunk"
            )));
        }
        {
            let mut pending = self.pending();
            let upload = pending.get_mut(id).ok_or_else(|| gone(id))?;
            if upload.writing
                || offset != upload.written
                || offset.saturating_add(data.len() as u64) > upload.size
            {
                return Err(AppsError::Invalid(
                    "the upload chunk does not continue the file".to_owned(),
                ));
            }
            upload.writing = true;
        }
        let path = self.dir.join(id);
        let written = fs::OpenOptions::new()
            .write(true)
            .custom_flags(OFlags::NOFOLLOW.bits() as i32)
            .open(&path)
            .and_then(|file| file.write_all_at(data, offset));
        let mut pending = self.pending();
        if let Err(error) = written {
            pending.remove(id);
            drop(pending);
            remove_staged(&path);
            return Err(AppsError::Storage(error.to_string()));
        }
        let Some(upload) = pending.get_mut(id) else {
            drop(pending);
            remove_staged(&path);
            return Err(gone(id));
        };
        upload.written += data.len() as u64;
        upload.writing = false;
        Ok(())
    }

    pub fn discard(&self, ids: &[String]) {
        let dropped: Vec<String> = {
            let mut pending = self.pending();
            ids.iter()
                .filter(|id| pending.remove(*id).is_some())
                .cloned()
                .collect()
        };
        self.remove(&dropped);
    }

    pub fn claim(&self, uploads: Vec<AppUpload>) -> Result<Claimed, AppsError> {
        let mut claimed = Claimed(Vec::with_capacity(uploads.len()));
        for AppUpload { path, upload } in uploads {
            let taken = {
                let mut pending = self.pending();
                if pending.get(&upload).is_some_and(|pending| pending.writing) {
                    return Err(AppsError::Invalid(format!("{path:?} is still uploading")));
                }
                pending.remove(&upload)
            };
            let file = self.dir.join(&upload);
            let Some(taken) = taken else {
                return Err(gone(&upload));
            };
            let bytes = taken.size;
            claimed.0.push(Staged { path, file, bytes });
            if taken.written != taken.size {
                return Err(AppsError::Invalid(format!(
                    "the upload {upload} did not finish"
                )));
            }
        }
        Ok(claimed)
    }

    fn remove(&self, ids: &[String]) {
        for id in ids {
            remove_staged(&self.dir.join(id));
        }
    }

    fn pending(&self) -> MutexGuard<'_, HashMap<String, Upload>> {
        self.pending.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn gone(id: &str) -> AppsError {
    AppsError::Invalid(format!(
        "the upload {id} is unknown or expired; upload the file again"
    ))
}

fn remove_staged(path: &Path) {
    if let Err(error) = fs::remove_file(path)
        && error.kind() != io::ErrorKind::NotFound
    {
        eprintln!("cannot remove the upload {}: {error}", path.display());
    }
}
