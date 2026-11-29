use std::ffi::OsString;
use std::fs::{self, File, FileTimes, Permissions};
use std::os::unix::fs::{MetadataExt, PermissionsExt, symlink};
use std::os::unix::net::UnixListener;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use mango_files::family::{
    Entry, EntryKind, FilesError, FilesRequest, FilesResponse, Listing, MAX_PAGE,
};

use crate::support::{Host, begin, read};

const FIFTY_THOUSAND: usize = 50_000;
const FAR_FUTURE_SECONDS: u64 = 92_233_720_368_547_758;

fn modified_ms(path: &Path) -> i64 {
    let metadata = fs::symlink_metadata(path).unwrap();
    metadata
        .mtime()
        .saturating_mul(1000)
        .saturating_add(metadata.mtime_nsec() / 1_000_000)
}

fn entry(path: &Path, kind: EntryKind, readable: bool, writable: bool) -> Entry {
    Entry {
        name: path.file_name().unwrap().to_owned(),
        kind,
        size: fs::symlink_metadata(path).unwrap().len(),
        modified_ms: modified_ms(path),
        readable,
        writable,
    }
}

fn list(path: &Path, after: Option<OsString>, limit: u32) -> FilesRequest {
    FilesRequest::List {
        path: path.to_owned(),
        after,
        limit,
    }
}

fn stat(path: &Path) -> FilesRequest {
    FilesRequest::Stat {
        path: path.to_owned(),
    }
}

#[tokio::test]
async fn home_is_the_daemon_users_home_directory() {
    let mut host = Host::start().await;
    host.assert_still_serving().await;
}

#[tokio::test]
async fn listing_reports_every_kind_with_size_time_and_access() {
    let mut host = Host::start().await;
    let file = host.work.join("a.txt");
    fs::write(&file, b"hello").unwrap();
    let directory = host.work.join("d");
    fs::create_dir(&directory).unwrap();
    let link = host.work.join("link");
    symlink("a.txt", &link).unwrap();
    let read_only = host.work.join("ro.txt");
    fs::write(&read_only, b"r").unwrap();
    fs::set_permissions(&read_only, Permissions::from_mode(0o444)).unwrap();
    let socket = host.work.join("sock");
    let _listener = UnixListener::bind(&socket).unwrap();

    let listing = host.call(list(host.work.path(), None, MAX_PAGE)).await;

    let expected = vec![
        entry(&file, EntryKind::File, true, true),
        entry(&directory, EntryKind::Directory, true, true),
        entry(
            &link,
            EntryKind::Symlink {
                target: PathBuf::from("a.txt"),
            },
            true,
            true,
        ),
        entry(&read_only, EntryKind::File, true, false),
        entry(&socket, EntryKind::Special, true, true),
    ];
    assert_eq!(
        listing,
        FilesResponse::Listing(Listing {
            entries: expected,
            next_after: None,
        })
    );
}

#[tokio::test]
async fn stat_reports_a_symlink_without_following_it_and_names_the_root() {
    let mut host = Host::start().await;
    let link = host.work.join("dangling");
    symlink("/nonexistent-target", &link).unwrap();

    let linked = host.call(stat(&link)).await;
    let root = host.call(stat(Path::new("/"))).await;

    let dangling = EntryKind::Symlink {
        target: PathBuf::from("/nonexistent-target"),
    };
    assert_eq!(
        linked,
        FilesResponse::Entry(entry(&link, dangling, false, false))
    );
    let FilesResponse::Entry(root) = root else {
        panic!("root stat failed: {root:?}");
    };
    assert_eq!(
        (root.name, root.kind),
        (OsString::from("/"), EntryKind::Directory)
    );
}

#[tokio::test]
async fn a_file_time_beyond_the_millisecond_range_still_stats() {
    let mut host = Host::start().await;
    let path = host.work.join("future");
    let far_future = SystemTime::UNIX_EPOCH + Duration::from_secs(FAR_FUTURE_SECONDS);
    File::create(&path)
        .unwrap()
        .set_times(FileTimes::new().set_modified(far_future))
        .unwrap();

    let stat = host.call(stat(&path)).await;

    assert_eq!(
        stat,
        FilesResponse::Entry(entry(&path, EntryKind::File, true, true))
    );
}

#[tokio::test]
async fn relative_and_missing_paths_return_distinct_errors() {
    let mut host = Host::start().await;
    let missing = host.work.join("missing");

    assert_eq!(
        host.call(stat(Path::new("relative/path"))).await,
        FilesResponse::Error(FilesError::NotAbsolute)
    );
    assert_eq!(
        host.call(stat(&missing)).await,
        FilesResponse::Error(FilesError::NotFound)
    );
    assert_eq!(
        host.call(read(&missing, 0, 16)).await,
        FilesResponse::Error(FilesError::NotFound)
    );
    host.assert_still_serving().await;
}

#[tokio::test]
async fn unreadable_directory_is_permission_denied_for_list_read_and_upload() {
    let mut host = Host::start().await;
    let locked = host.work.join("locked");
    fs::create_dir(&locked).unwrap();
    File::create(locked.join("inside")).unwrap();
    fs::set_permissions(&locked, Permissions::from_mode(0o000)).unwrap();

    let listed = host.call(list(&locked, None, 10)).await;
    let read_inside = host.call(read(&locked.join("inside"), 0, 16)).await;
    let upload_inside = host.call(begin(&locked.join("new"), 1)).await;
    fs::set_permissions(&locked, Permissions::from_mode(0o700)).unwrap();

    let denied = FilesResponse::Error(FilesError::PermissionDenied);
    assert_eq!(listed, denied);
    assert_eq!(read_inside, denied);
    assert_eq!(upload_inside, denied);
    host.assert_still_serving().await;
}

#[tokio::test]
async fn entries_that_cannot_be_inspected_are_left_out_of_the_listing() {
    let mut host = Host::start().await;
    let unsearchable = host.work.join("unsearchable");
    fs::create_dir(&unsearchable).unwrap();
    File::create(unsearchable.join("hidden")).unwrap();
    fs::set_permissions(&unsearchable, Permissions::from_mode(0o400)).unwrap();

    let listed = host.call(list(&unsearchable, None, 10)).await;
    fs::set_permissions(&unsearchable, Permissions::from_mode(0o700)).unwrap();

    assert_eq!(
        listed,
        FilesResponse::Listing(Listing {
            entries: Vec::new(),
            next_after: None,
        })
    );
}

#[tokio::test]
async fn listing_a_file_and_reading_a_directory_are_refused() {
    let mut host = Host::start().await;
    let file = host.work.join("plain");
    fs::write(&file, b"x").unwrap();

    assert_eq!(
        host.call(list(&file, None, 10)).await,
        FilesResponse::Error(FilesError::NotADirectory)
    );
    assert_eq!(
        host.call(read(host.work.path(), 0, 16)).await,
        FilesResponse::Error(FilesError::IsADirectory)
    );
}

#[tokio::test]
async fn special_files_are_refused_for_read_preview_and_upload() {
    let mut host = Host::start().await;
    let socket = host.work.join("sock");
    let _listener = UnixListener::bind(&socket).unwrap();
    let device = Path::new("/dev/null");
    let special = FilesResponse::Error(FilesError::SpecialFile);

    assert_eq!(host.call(read(&socket, 0, 16)).await, special);
    assert_eq!(host.call(read(device, 0, 16)).await, special);
    let preview = FilesRequest::Preview {
        path: socket.clone(),
    };
    assert_eq!(host.call(preview).await, special);
    assert_eq!(host.call(begin(&socket, 1)).await, special);
    assert_eq!(host.call(begin(device, 1)).await, special);
    host.assert_still_serving().await;
}

#[tokio::test]
async fn fifty_thousand_entries_list_in_bounded_sorted_pages() {
    let mut host = Host::start().await;
    let directory = host.work.join("many");
    fs::create_dir(&directory).unwrap();
    let mut expected: Vec<OsString> = (0..FIFTY_THOUSAND)
        .map(|index| OsString::from(format!("entry-{index}")))
        .collect();
    for name in &expected {
        File::create(directory.join(name)).unwrap();
    }
    expected.sort();

    let mut listed = Vec::new();
    let mut after = None;
    loop {
        let FilesResponse::Listing(page) = host.call(list(&directory, after, u32::MAX)).await
        else {
            panic!("listing failed");
        };
        assert!(!page.entries.is_empty() && page.entries.len() <= MAX_PAGE as usize);
        listed.extend(page.entries.into_iter().map(|entry| entry.name));
        after = page.next_after;
        if after.is_none() {
            break;
        }
    }

    assert_eq!(listed, expected);
}
