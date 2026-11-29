use std::fs::{self, File, FileTimes, Permissions};
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use mango_files::family::{
    EntryKind, FilesError, FilesRequest, FilesResponse, UploadId, UploadStatus,
};

use crate::support::{Host, begin, chunk};

const ABANDONED_AGE: Duration = Duration::from_secs(25 * 60 * 60);

fn status(upload: UploadId, path: &Path, size: u64, received: u64) -> FilesResponse {
    FilesResponse::Upload(UploadStatus {
        upload,
        path: path.to_owned(),
        size,
        received,
    })
}

fn temporaries(directory: &Path) -> Vec<PathBuf> {
    fs::read_dir(directory)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.to_string_lossy().contains(".mango-upload-"))
        .collect()
}

fn mode(path: &Path) -> u32 {
    fs::metadata(path).unwrap().permissions().mode() & 0o777
}

fn single_temporary(directory: &Path) -> PathBuf {
    let found = temporaries(directory);
    assert_eq!(found.len(), 1, "{found:?}");
    found[0].clone()
}

#[tokio::test]
async fn upload_reaches_the_final_name_only_on_a_complete_commit() {
    let mut host = Host::start().await;
    let path = host.work.join("upload.txt");
    let upload = host.start_upload(&path, 10).await;

    let first = host.call(chunk(upload, 0, b"0123")).await;
    assert!(!path.exists());
    let early_commit = host.call(FilesRequest::UploadCommit { upload }).await;
    assert!(!path.exists());
    let gap = host.call(chunk(upload, 2, b"xx")).await;
    let overflow = host.call(chunk(upload, 4, b"4567890123")).await;
    let last = host.call(chunk(upload, 4, b"456789")).await;
    let resumed = host.call(FilesRequest::UploadStatus { upload }).await;
    let committed = host.call(FilesRequest::UploadCommit { upload }).await;
    let after_commit = host.call(FilesRequest::UploadStatus { upload }).await;

    assert_eq!(first, status(upload, &path, 10, 4));
    assert_eq!(
        early_commit,
        FilesResponse::Error(FilesError::Incomplete {
            received: 4,
            size: 10
        })
    );
    assert_eq!(
        gap,
        FilesResponse::Error(FilesError::OffsetMismatch { received: 4 })
    );
    assert_eq!(
        overflow,
        FilesResponse::Error(FilesError::ExceedsSize { size: 10 })
    );
    assert_eq!(last, status(upload, &path, 10, 10));
    assert_eq!(resumed, status(upload, &path, 10, 10));
    let FilesResponse::Entry(entry) = committed else {
        panic!("commit failed: {committed:?}");
    };
    assert_eq!((entry.kind, entry.size), (EntryKind::File, 10));
    assert_eq!(fs::read(&path).unwrap(), b"0123456789");
    assert_eq!(temporaries(host.work.path()), Vec::<PathBuf>::new());
    assert_eq!(
        after_commit,
        FilesResponse::Error(FilesError::UnknownUpload)
    );
}

#[tokio::test]
async fn abort_removes_the_temporary_and_forgets_the_upload() {
    let mut host = Host::start().await;
    let path = host.work.join("aborted.bin");
    let upload = host.start_upload(&path, 8).await;
    host.send(upload, 0, b"1234").await;

    let aborted = host.call(FilesRequest::UploadAbort { upload }).await;
    let unknown = host.call(FilesRequest::UploadStatus { upload }).await;

    assert_eq!(aborted, FilesResponse::Aborted);
    assert_eq!(unknown, FilesResponse::Error(FilesError::UnknownUpload));
    assert!(!path.exists());
    assert_eq!(temporaries(host.work.path()), Vec::<PathBuf>::new());
}

#[tokio::test]
async fn unknown_upload_ids_are_refused_for_every_upload_step() {
    let mut host = Host::start().await;
    let upload = UploadId(0x5eed);
    let unknown = FilesResponse::Error(FilesError::UnknownUpload);

    assert_eq!(host.call(chunk(upload, 0, b"x")).await, unknown);
    assert_eq!(
        host.call(FilesRequest::UploadStatus { upload }).await,
        unknown
    );
    assert_eq!(
        host.call(FilesRequest::UploadCommit { upload }).await,
        unknown
    );
    assert_eq!(
        host.call(FilesRequest::UploadAbort { upload }).await,
        unknown
    );
}

#[tokio::test]
async fn replacing_a_private_file_keeps_its_permissions() {
    let mut host = Host::start().await;
    let path = host.work.join("secret.env");
    fs::write(&path, b"old").unwrap();
    fs::set_permissions(&path, Permissions::from_mode(0o600)).unwrap();
    let upload = host.start_upload(&path, 3).await;
    let temporary_mode = mode(&single_temporary(host.work.path()));
    host.send(upload, 0, b"new").await;

    let committed = host.call(FilesRequest::UploadCommit { upload }).await;

    assert!(
        matches!(committed, FilesResponse::Entry(_)),
        "{committed:?}"
    );
    assert_eq!(fs::read(&path).unwrap(), b"new");
    assert_eq!(temporary_mode & 0o077, 0);
    assert_eq!(mode(&path), 0o600);
}

#[tokio::test]
async fn symlink_and_directory_destinations_are_refused() {
    let mut host = Host::start().await;
    let victim = host.work.join("victim");
    fs::write(&victim, b"keep").unwrap();
    let link = host.work.join("link");
    symlink(&victim, &link).unwrap();

    assert_eq!(
        host.call(begin(&link, 1)).await,
        FilesResponse::Error(FilesError::Symlink)
    );
    assert_eq!(
        host.call(begin(host.work.path(), 1)).await,
        FilesResponse::Error(FilesError::IsADirectory)
    );
}

#[tokio::test]
async fn directory_style_destinations_are_refused_at_begin() {
    let mut host = Host::start().await;
    let invalid = FilesResponse::Error(FilesError::InvalidName);
    let trailing_slash = PathBuf::from(format!("{}/new/", host.work.path().display()));
    let trailing_dot = PathBuf::from(format!("{}/new/.", host.work.path().display()));

    assert_eq!(host.call(begin(&trailing_slash, 1)).await, invalid);
    assert_eq!(host.call(begin(&trailing_dot, 1)).await, invalid);
    assert_eq!(host.call(begin(Path::new("/"), 1)).await, invalid);
    assert_eq!(temporaries(host.work.path()), Vec::<PathBuf>::new());
}

#[tokio::test]
async fn commit_refuses_a_symlink_planted_after_begin() {
    let mut host = Host::start().await;
    let victim = host.work.join("victim");
    fs::write(&victim, b"keep").unwrap();
    let path = host.work.join("target");
    let upload = host.start_upload(&path, 4).await;
    host.send(upload, 0, b"evil").await;
    symlink(&victim, &path).unwrap();

    let committed = host.call(FilesRequest::UploadCommit { upload }).await;

    assert_eq!(committed, FilesResponse::Error(FilesError::Symlink));
    assert_eq!(fs::read(&victim).unwrap(), b"keep");
    assert!(
        fs::symlink_metadata(&path)
            .unwrap()
            .file_type()
            .is_symlink()
    );
}

#[tokio::test]
async fn a_temporary_replaced_by_a_hard_link_is_not_written() {
    let mut host = Host::start().await;
    let path = host.work.join("swapped");
    let upload = host.start_upload(&path, 8).await;
    let temporary = single_temporary(host.work.path());
    let victim = host.work.join("victim");
    fs::write(&victim, b"keep").unwrap();
    fs::remove_file(&temporary).unwrap();
    fs::hard_link(&victim, &temporary).unwrap();

    let written = host.call(chunk(upload, 4, b"evil")).await;
    let committed = host.call(FilesRequest::UploadCommit { upload }).await;

    assert_eq!(written, FilesResponse::Error(FilesError::UnknownUpload));
    assert_eq!(committed, FilesResponse::Error(FilesError::UnknownUpload));
    assert_eq!(fs::read(&victim).unwrap(), b"keep");
}

#[tokio::test]
async fn abandoned_temporaries_are_removed_when_the_service_opens() {
    let mut host = Host::start().await;
    let stale_path = host.work.join("stale");
    let fresh_path = host.work.join("fresh");
    let stale = host.start_upload(&stale_path, 8).await;
    let stale_temporary = single_temporary(host.work.path());
    let fresh = host.start_upload(&fresh_path, 8).await;
    host.send(fresh, 0, b"half").await;
    let old = SystemTime::now() - ABANDONED_AGE;
    File::options()
        .write(true)
        .open(&stale_temporary)
        .unwrap()
        .set_times(FileTimes::new().set_modified(old))
        .unwrap();

    let mut host = host.restart().await;

    assert!(!stale_temporary.exists());
    assert_eq!(
        host.call(FilesRequest::UploadStatus { upload: stale })
            .await,
        FilesResponse::Error(FilesError::UnknownUpload)
    );
    assert_eq!(
        host.call(FilesRequest::UploadStatus { upload: fresh })
            .await,
        status(fresh, &fresh_path, 8, 4)
    );
}

#[tokio::test]
async fn an_unreachable_stale_upload_does_not_block_new_uploads() {
    let mut host = Host::start().await;
    let locked = host.work.join("locked");
    fs::create_dir(&locked).unwrap();
    host.start_upload(&locked.join("stuck"), 4).await;
    fs::set_permissions(&locked, Permissions::from_mode(0o000)).unwrap();

    let path = host.work.join("next");
    let started = host.call(begin(&path, 2)).await;
    fs::set_permissions(&locked, Permissions::from_mode(0o700)).unwrap();

    assert!(matches!(started, FilesResponse::Upload(_)), "{started:?}");
}
