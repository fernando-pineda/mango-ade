use std::ffi::OsString;
use std::fs::{self, File, Metadata};
use std::io;
use std::os::unix::fs::MetadataExt;
use std::path::Path;

use rustix::fs::{Access, Mode, OFlags};

use crate::family::{Entry, EntryKind, FilesError};

pub(crate) fn stat_entry(path: &Path, name: OsString) -> io::Result<Entry> {
    let metadata = fs::symlink_metadata(path)?;
    let file_type = metadata.file_type();
    let kind = if file_type.is_symlink() {
        EntryKind::Symlink {
            target: fs::read_link(path)?,
        }
    } else if file_type.is_dir() {
        EntryKind::Directory
    } else if file_type.is_file() {
        EntryKind::File
    } else {
        EntryKind::Special
    };
    Ok(Entry {
        name,
        kind,
        size: metadata.len(),
        modified_ms: metadata
            .mtime()
            .saturating_mul(1000)
            .saturating_add(metadata.mtime_nsec() / 1_000_000),
        readable: rustix::fs::access(path, Access::READ_OK).is_ok(),
        writable: rustix::fs::access(path, Access::WRITE_OK).is_ok(),
    })
}

pub(crate) fn entry_name(path: &Path) -> OsString {
    path.file_name().unwrap_or(path.as_os_str()).to_owned()
}

pub(crate) fn open_regular(path: &Path) -> Result<File, FilesError> {
    refuse_non_regular(&fs::metadata(path)?)?;
    let flags = OFlags::RDONLY | OFlags::NONBLOCK | OFlags::NOCTTY | OFlags::CLOEXEC;
    let file = File::from(rustix::fs::open(path, flags, Mode::empty())?);
    refuse_non_regular(&file.metadata()?)?;
    Ok(file)
}

fn refuse_non_regular(metadata: &Metadata) -> Result<(), FilesError> {
    let file_type = metadata.file_type();
    if file_type.is_dir() {
        Err(FilesError::IsADirectory)
    } else if file_type.is_file() {
        Ok(())
    } else {
        Err(FilesError::SpecialFile)
    }
}
