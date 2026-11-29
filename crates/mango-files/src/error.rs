use std::io;

use rustix::io::Errno;

use crate::family::FilesError;

impl From<Errno> for FilesError {
    fn from(errno: Errno) -> Self {
        io::Error::from(errno).into()
    }
}

impl From<io::Error> for FilesError {
    fn from(error: io::Error) -> Self {
        if error.raw_os_error() == Some(Errno::LOOP.raw_os_error()) {
            return Self::Symlink;
        }
        match error.kind() {
            io::ErrorKind::NotFound => Self::NotFound,
            io::ErrorKind::PermissionDenied => Self::PermissionDenied,
            io::ErrorKind::NotADirectory => Self::NotADirectory,
            io::ErrorKind::IsADirectory => Self::IsADirectory,
            io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded => Self::StorageFull,
            io::ErrorKind::ReadOnlyFilesystem => Self::ReadOnly,
            _ => Self::Io(error.to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_and_quota_exceeded_destinations_map_to_storage_full() {
        assert_eq!(FilesError::from(Errno::NOSPC), FilesError::StorageFull);
        assert_eq!(FilesError::from(Errno::DQUOT), FilesError::StorageFull);
    }

    #[test]
    fn read_only_destination_maps_to_read_only() {
        assert_eq!(FilesError::from(Errno::ROFS), FilesError::ReadOnly);
    }

    #[test]
    fn symlink_refused_by_nofollow_maps_to_symlink() {
        assert_eq!(FilesError::from(Errno::LOOP), FilesError::Symlink);
    }
}
