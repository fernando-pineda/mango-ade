use std::fs::{self, File, Metadata, Permissions};
use std::io::{self, Write};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{FileExt, MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime};

use rustix::fs::{Mode, OFlags};
use serde::{Deserialize, Serialize};

use crate::entry::{entry_name, stat_entry};
use crate::family::{Entry, FilesError, UploadId, UploadStatus, os_bytes};
use crate::random_id;

const ABANDONED_AFTER: Duration = Duration::from_secs(24 * 60 * 60);
const TEMP_PREFIX: &str = ".mango-upload-";
const PERMISSION_BITS: u32 = 0o777;

#[derive(Serialize, Deserialize)]
struct Record {
    #[serde(with = "os_bytes")]
    path: PathBuf,
    size: u64,
    temp: TempIdentity,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
struct TempIdentity {
    device: u64,
    inode: u64,
}

impl TempIdentity {
    fn of(metadata: &Metadata) -> Self {
        Self {
            device: metadata.dev(),
            inode: metadata.ino(),
        }
    }

    fn matches(self, metadata: &Metadata) -> bool {
        metadata.file_type().is_file() && Self::of(metadata) == self && metadata.nlink() == 1
    }
}

pub(crate) struct Uploads {
    records: PathBuf,
    lock: Mutex<()>,
}

impl Uploads {
    pub(crate) fn open(records: PathBuf) -> Self {
        let uploads = Self {
            records,
            lock: Mutex::new(()),
        };
        uploads.sweep();
        uploads
    }

    pub(crate) fn begin(&self, path: &Path, size: u64) -> Result<UploadStatus, FilesError> {
        if !names_a_file(path) {
            return Err(FilesError::InvalidName);
        }
        let create_mode = match destination_mode(path)? {
            Some(_) => Mode::from_raw_mode(0o600),
            None => Mode::from_raw_mode(0o666),
        };
        let _guard = self.guard();
        self.sweep();
        let upload = self.unused_id()?;
        let temp = temp_path(path, upload);
        let flags = OFlags::WRONLY
            | OFlags::CREATE
            | OFlags::EXCL
            | OFlags::NOFOLLOW
            | OFlags::NONBLOCK
            | OFlags::NOCTTY
            | OFlags::CLOEXEC;
        let file = File::from(rustix::fs::open(&temp, flags, create_mode)?);
        let record = Record {
            path: path.to_owned(),
            size,
            temp: TempIdentity::of(&file.metadata()?),
        };
        if let Err(error) = self.write_record(upload, &record) {
            remove_logged(&temp);
            return Err(error.into());
        }
        Ok(upload_status(upload, record, 0))
    }

    pub(crate) fn chunk(
        &self,
        upload: UploadId,
        offset: u64,
        bytes: &[u8],
    ) -> Result<UploadStatus, FilesError> {
        let _guard = self.guard();
        let record = self.record(upload)?;
        let (file, received) = open_temp(&temp_path(&record.path, upload), record.temp)?;
        if offset != received {
            return Err(FilesError::OffsetMismatch { received });
        }
        let end = offset + bytes.len() as u64;
        if end > record.size {
            return Err(FilesError::ExceedsSize { size: record.size });
        }
        file.write_all_at(bytes, offset)?;
        Ok(upload_status(upload, record, end))
    }

    pub(crate) fn status(&self, upload: UploadId) -> Result<UploadStatus, FilesError> {
        let record = self.record(upload)?;
        let metadata = temp_metadata(&temp_path(&record.path, upload), record.temp)?;
        Ok(upload_status(upload, record, metadata.len()))
    }

    pub(crate) fn commit(&self, upload: UploadId) -> Result<Entry, FilesError> {
        let _guard = self.guard();
        let record = self.record(upload)?;
        let temp = temp_path(&record.path, upload);
        let (file, received) = open_temp(&temp, record.temp)?;
        if received != record.size {
            return Err(FilesError::Incomplete {
                received,
                size: record.size,
            });
        }
        if let Some(mode) = destination_mode(&record.path)? {
            file.set_permissions(Permissions::from_mode(mode))?;
        }
        file.sync_all()?;
        fs::rename(&temp, &record.path)?;
        if let Err(error) = sync_parent(&record.path) {
            eprintln!(
                "cannot sync the directory of {}: {error}",
                record.path.display()
            );
        }
        if let Err(error) = self.remove_record(upload) {
            eprintln!(
                "upload record {:016x} left for the sweep: {error}",
                upload.0
            );
        }
        Ok(stat_entry(&record.path, entry_name(&record.path))?)
    }

    pub(crate) fn abort(&self, upload: UploadId) -> Result<(), FilesError> {
        let _guard = self.guard();
        let record = self.record(upload)?;
        let temp = temp_path(&record.path, upload);
        match temp_metadata(&temp, record.temp) {
            Ok(_) => fs::remove_file(&temp)?,
            Err(FilesError::UnknownUpload) => {}
            Err(error) => return Err(error),
        }
        Ok(self.remove_record(upload)?)
    }

    fn guard(&self) -> MutexGuard<'_, ()> {
        self.lock.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn unused_id(&self) -> Result<UploadId, FilesError> {
        loop {
            let upload = UploadId(random_id()?);
            if !self.record_path(upload).try_exists()? {
                return Ok(upload);
            }
        }
    }

    fn record_path(&self, upload: UploadId) -> PathBuf {
        self.records.join(format!("{:016x}", upload.0))
    }

    fn record(&self, upload: UploadId) -> Result<Record, FilesError> {
        let bytes = match fs::read(self.record_path(upload)) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Err(FilesError::UnknownUpload);
            }
            Err(error) => return Err(error.into()),
        };
        decode_record(&bytes).map_err(|error| FilesError::Io(error.to_string()))
    }

    fn write_record(&self, upload: UploadId, record: &Record) -> io::Result<()> {
        let bytes = postcard::to_stdvec(record).map_err(io::Error::other)?;
        let path = self.record_path(upload);
        let partial = path.with_extension("partial");
        let mut file = File::create_new(&partial)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        fs::rename(&partial, &path)?;
        File::open(&self.records)?.sync_all()
    }

    fn remove_record(&self, upload: UploadId) -> io::Result<()> {
        fs::remove_file(self.record_path(upload))
    }

    fn sweep(&self) {
        let entries = match fs::read_dir(&self.records) {
            Ok(entries) => entries,
            Err(error) => {
                eprintln!(
                    "upload sweep cannot read {}: {error}",
                    self.records.display()
                );
                return;
            }
        };
        for entry in entries {
            match entry {
                Ok(entry) => self.sweep_entry(&entry.path()),
                Err(error) => eprintln!("upload sweep entry unreadable: {error}"),
            }
        }
    }

    fn sweep_entry(&self, path: &Path) {
        let upload = path
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|name| name.len() == 16)
            .and_then(|name| u64::from_str_radix(name, 16).ok())
            .map(UploadId);
        let Some(upload) = upload else {
            return remove_logged(path);
        };
        let bytes = match fs::read(path) {
            Ok(bytes) => bytes,
            Err(error) => return eprintln!("upload record {} kept: {error}", path.display()),
        };
        match decode_record(&bytes) {
            Ok(record) => self.sweep_upload(upload, &record),
            Err(error) => {
                eprintln!("upload record {} unreadable: {error}", path.display());
                remove_logged(path);
            }
        }
    }

    fn sweep_upload(&self, upload: UploadId, record: &Record) {
        let temp = temp_path(&record.path, upload);
        let abandoned = match fs::symlink_metadata(&temp) {
            Ok(metadata) if record.temp.matches(&metadata) => is_stale(&metadata),
            Ok(_) => return remove_logged(&self.record_path(upload)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return remove_logged(&self.record_path(upload));
            }
            Err(error) => {
                eprintln!("upload temp {} kept: {error}", temp.display());
                return;
            }
        };
        if abandoned {
            remove_logged(&temp);
            remove_logged(&self.record_path(upload));
        }
    }
}

fn decode_record(bytes: &[u8]) -> Result<Record, postcard::Error> {
    postcard::from_bytes(bytes)
}

fn is_stale(metadata: &Metadata) -> bool {
    metadata
        .modified()
        .ok()
        .and_then(|modified| SystemTime::now().duration_since(modified).ok())
        .is_some_and(|age| age > ABANDONED_AFTER)
}

fn upload_status(upload: UploadId, record: Record, received: u64) -> UploadStatus {
    UploadStatus {
        upload,
        path: record.path,
        size: record.size,
        received,
    }
}

fn temp_path(path: &Path, upload: UploadId) -> PathBuf {
    path.with_file_name(format!("{TEMP_PREFIX}{:016x}", upload.0))
}

fn names_a_file(path: &Path) -> bool {
    let bytes = path.as_os_str().as_bytes();
    path.file_name().is_some() && !bytes.ends_with(b"/") && !bytes.ends_with(b"/.")
}

fn destination_mode(path: &Path) -> Result<Option<u32>, FilesError> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let file_type = metadata.file_type();
    if file_type.is_symlink() {
        Err(FilesError::Symlink)
    } else if file_type.is_dir() {
        Err(FilesError::IsADirectory)
    } else if file_type.is_file() {
        Ok(Some(metadata.mode() & PERMISSION_BITS))
    } else {
        Err(FilesError::SpecialFile)
    }
}

fn temp_metadata(temp: &Path, identity: TempIdentity) -> Result<Metadata, FilesError> {
    match fs::symlink_metadata(temp) {
        Ok(metadata) if identity.matches(&metadata) => Ok(metadata),
        Ok(_) => Err(FilesError::UnknownUpload),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Err(FilesError::UnknownUpload),
        Err(error) => Err(error.into()),
    }
}

fn open_temp(temp: &Path, identity: TempIdentity) -> Result<(File, u64), FilesError> {
    temp_metadata(temp, identity)?;
    let flags =
        OFlags::WRONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::NOCTTY | OFlags::CLOEXEC;
    let file = File::from(rustix::fs::open(temp, flags, Mode::empty())?);
    let metadata = file.metadata()?;
    if !identity.matches(&metadata) {
        return Err(FilesError::UnknownUpload);
    }
    Ok((file, metadata.len()))
}

fn sync_parent(path: &Path) -> io::Result<()> {
    match path.parent() {
        Some(parent) => File::open(parent)?.sync_all(),
        None => Ok(()),
    }
}

fn remove_logged(path: &Path) {
    if let Err(error) = fs::remove_file(path) {
        eprintln!("cannot remove {}: {error}", path.display());
    }
}
