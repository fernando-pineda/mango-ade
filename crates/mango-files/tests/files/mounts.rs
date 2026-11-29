use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::process::Command;

use mango_files::family::{FilesError, FilesRequest, FilesResponse, MAX_CHUNK};

use crate::support::{Host, TempDir, begin, chunk};

struct Tmpfs(PathBuf);

impl Tmpfs {
    fn mount(point: &Path, options: &str) -> Self {
        let owner = std::fs::metadata(point).unwrap();
        let options = format!(
            "{options},uid={},gid={},mode=0700",
            owner.uid(),
            owner.gid()
        );
        let status = Command::new("sudo")
            .args([
                "-n",
                "mount",
                "-t",
                "tmpfs",
                "-o",
                &options,
                "mango-files-test",
            ])
            .arg(point)
            .status()
            .unwrap();
        assert!(status.success(), "mount failed: {status}");
        Self(point.to_owned())
    }
}

impl Drop for Tmpfs {
    fn drop(&mut self) {
        let status = Command::new("sudo")
            .args(["-n", "umount"])
            .arg(&self.0)
            .status()
            .unwrap();
        assert!(status.success(), "umount failed: {status}");
    }
}

#[tokio::test]
#[ignore = "mounts a 1 MiB tmpfs with sudo -n"]
async fn a_full_destination_returns_storage_full_and_the_daemon_keeps_serving() {
    let mut host = Host::start().await;
    let point = TempDir::new();
    let _tmpfs = Tmpfs::mount(point.path(), "size=1m");
    let path = point.join("too-big.bin");
    let block = vec![7; MAX_CHUNK as usize];
    let upload = host.start_upload(&path, 4 * u64::from(MAX_CHUNK)).await;

    let mut offset = 0;
    let failure = loop {
        match host.call(chunk(upload, offset, &block)).await {
            FilesResponse::Upload(status) => offset = status.received,
            other => break other,
        }
        assert!(
            offset < 4 * u64::from(MAX_CHUNK),
            "the 1 MiB tmpfs never filled"
        );
    };
    assert_eq!(failure, FilesResponse::Error(FilesError::StorageFull));
    host.assert_still_serving().await;
    assert_eq!(
        host.call(FilesRequest::UploadAbort { upload }).await,
        FilesResponse::Aborted
    );
    assert!(!path.exists());
}

#[tokio::test]
#[ignore = "mounts a read-only tmpfs with sudo -n"]
async fn a_read_only_destination_returns_read_only_and_the_daemon_keeps_serving() {
    let mut host = Host::start().await;
    let point = TempDir::new();
    let _tmpfs = Tmpfs::mount(point.path(), "ro,size=1m");

    let refused = host.call(begin(&point.join("file.txt"), 1)).await;

    assert_eq!(refused, FilesResponse::Error(FilesError::ReadOnly));
    host.assert_still_serving().await;
}
