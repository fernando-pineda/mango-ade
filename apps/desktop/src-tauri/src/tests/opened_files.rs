use std::path::{Path, PathBuf};
use std::sync::Arc;

use super::{Daemon, Host};
use crate::config::{PlaceConfig, PlaceId, Target};
use crate::files::{self, EntryKindDto};
use crate::open_file::download;
use crate::place::{CommandError, Connector, Places};

const MIB: usize = 1024 * 1024;
const LIMIT: u64 = 8 * MIB as u64;

fn host_places(host: &Host) -> Places {
    let config = PlaceConfig {
        id: PlaceId::host(),
        label: "host".to_owned(),
        target: Ok(Target::Unix(host.socket())),
    };
    Places::start(
        vec![config],
        Arc::new(|_: &_| {}),
        Arc::new(|_: &_| {}),
        Arc::new(|_: &_| {}),
        Arc::new(|_: &_| {}),
        Arc::new(|_: &PlaceId| {}),
    )
}

fn folder(host: &Host, name: &str) -> PathBuf {
    let path = host.dir.join(name);
    std::fs::create_dir_all(&path).unwrap();
    path
}

fn pattern(length: usize, seed: u8) -> Vec<u8> {
    (0..length)
        .map(|index| (index % 251) as u8 ^ seed)
        .collect()
}

fn connector(places: &Places) -> Connector {
    places.connector(PlaceId::host()).unwrap()
}

fn tree(dir: &Path) -> Vec<String> {
    let mut found = Vec::new();
    for entry in std::fs::read_dir(dir).into_iter().flatten() {
        let entry = entry.unwrap();
        let name = entry.file_name().to_string_lossy().into_owned();
        if entry.file_type().unwrap().is_dir() {
            found.extend(
                tree(&entry.path())
                    .into_iter()
                    .map(|inner| format!("{name}/{inner}")),
            );
        } else {
            found.push(name);
        }
    }
    found.sort();
    found
}

fn refusal(result: Result<PathBuf, CommandError>) -> String {
    match result {
        Err(CommandError::Refused(reason)) => reason,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_remote_file_lands_in_the_cache_under_its_own_name_with_the_same_bytes() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let remote = folder(&host, "remote");
    let cache = host.dir.join("cache");
    let data = pattern(3 * MIB + 1, 5);
    std::fs::write(remote.join("report.pdf"), &data).unwrap();

    let local = download(
        &connector(&places),
        &PlaceId::host(),
        remote.join("report.pdf"),
        &cache,
        LIMIT,
    )
    .await
    .unwrap();

    assert!(local.starts_with(&cache));
    assert_eq!(local.file_name().unwrap(), "report.pdf");
    assert!(std::fs::read(&local).unwrap() == data);
    assert_eq!(tree(&cache).len(), 1);
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn opening_again_replaces_the_copy_and_same_names_from_two_folders_stay_apart() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let first = folder(&host, "a");
    let second = folder(&host, "b");
    let cache = host.dir.join("cache");
    std::fs::write(first.join("notes.md"), b"old").unwrap();
    std::fs::write(second.join("notes.md"), b"other").unwrap();
    let to_host = connector(&places);

    let before = download(
        &to_host,
        &PlaceId::host(),
        first.join("notes.md"),
        &cache,
        LIMIT,
    )
    .await
    .unwrap();
    std::fs::write(first.join("notes.md"), b"new and longer").unwrap();
    let after = download(
        &to_host,
        &PlaceId::host(),
        first.join("notes.md"),
        &cache,
        LIMIT,
    )
    .await
    .unwrap();
    let other = download(
        &to_host,
        &PlaceId::host(),
        second.join("notes.md"),
        &cache,
        LIMIT,
    )
    .await
    .unwrap();

    assert_eq!(before, after);
    assert_ne!(after, other);
    assert_eq!(std::fs::read(&after).unwrap(), b"new and longer");
    assert_eq!(std::fs::read(&other).unwrap(), b"other");
    assert_eq!(tree(&cache).len(), 2);
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_symlink_and_an_empty_file_download_their_target_bytes() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let remote = folder(&host, "links");
    let cache = host.dir.join("cache");
    std::fs::write(remote.join("photo.png"), b"\x89PNG data").unwrap();
    std::os::unix::fs::symlink("photo.png", remote.join("alias.png")).unwrap();
    std::fs::write(remote.join("empty.txt"), b"").unwrap();
    let to_host = connector(&places);

    let alias = download(
        &to_host,
        &PlaceId::host(),
        remote.join("alias.png"),
        &cache,
        LIMIT,
    )
    .await
    .unwrap();
    let empty = download(
        &to_host,
        &PlaceId::host(),
        remote.join("empty.txt"),
        &cache,
        LIMIT,
    )
    .await
    .unwrap();

    assert_eq!(alias.file_name().unwrap(), "alias.png");
    assert_eq!(std::fs::read(&alias).unwrap(), b"\x89PNG data");
    assert_eq!(std::fs::read(&empty).unwrap(), b"");
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn folders_missing_and_relative_paths_are_refused_and_leave_nothing_behind() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let remote = folder(&host, "refusals");
    let cache = host.dir.join("cache");
    std::fs::create_dir(remote.join("inner")).unwrap();
    let to_host = connector(&places);

    let folder_refusal = download(
        &to_host,
        &PlaceId::host(),
        remote.join("inner"),
        &cache,
        LIMIT,
    )
    .await;
    let missing = download(
        &to_host,
        &PlaceId::host(),
        remote.join("gone.pdf"),
        &cache,
        LIMIT,
    )
    .await;
    let relative = download(
        &to_host,
        &PlaceId::host(),
        PathBuf::from("inner/x.pdf"),
        &cache,
        LIMIT,
    )
    .await;
    let nameless = download(&to_host, &PlaceId::host(), remote.join(".."), &cache, LIMIT).await;

    assert_eq!(refusal(folder_refusal), "is a folder");
    assert_eq!(refusal(missing), "the path does not exist");
    assert_eq!(refusal(relative), "the path is not absolute");
    assert!(matches!(
        nameless,
        Err(CommandError::BadInput("the path does not name a file"))
    ));
    assert!(tree(&cache).is_empty());
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn two_opens_of_one_file_at_once_both_get_the_whole_file() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let remote = folder(&host, "twice");
    let cache = host.dir.join("cache");
    let data = pattern(3 * MIB + 7, 9);
    std::fs::write(remote.join("big.bin"), &data).unwrap();
    let to_host = connector(&places);

    let place = PlaceId::host();
    let (first, second) = tokio::join!(
        download(&to_host, &place, remote.join("big.bin"), &cache, LIMIT),
        download(&to_host, &place, remote.join("big.bin"), &cache, LIMIT),
    );

    assert_eq!(first.as_ref().unwrap(), second.as_ref().unwrap());
    assert!(std::fs::read(first.unwrap()).unwrap() == data);
    assert_eq!(tree(&cache).len(), 1);
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_file_over_the_limit_is_refused_and_leaves_nothing_behind() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let remote = folder(&host, "large");
    let cache = host.dir.join("cache");
    std::fs::write(remote.join("dump.sql"), pattern(2 * MIB + 1, 3)).unwrap();

    let refused = download(
        &connector(&places),
        &PlaceId::host(),
        remote.join("dump.sql"),
        &cache,
        2 * MIB as u64,
    )
    .await;

    assert_eq!(refusal(refused), "the file is larger than 2 MiB");
    assert!(tree(&cache).is_empty());
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn kinds_tell_files_and_folders_apart_and_paths_that_cannot_be_checked_have_none() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host);
    let dir = folder(&host, "tree");
    let file = dir.join("main.rs");
    std::fs::write(&file, b"fn main() {}").unwrap();

    let kinds = files::kinds(
        &connector(&places),
        vec![
            file.clone(),
            dir.clone(),
            dir.join("missing.rs"),
            file.join("inside"),
            dir.join("x".repeat(300)),
        ],
    )
    .await
    .unwrap();

    assert_eq!(
        kinds,
        [
            Some(EntryKindDto::File),
            Some(EntryKindDto::Directory),
            None,
            None,
            None
        ]
    );
    daemon.stop().await;
}
