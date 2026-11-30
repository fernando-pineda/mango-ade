use std::fs;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::Path;

use mango_vault::{EntrySummary, VaultRequest, VaultResponse};
use rustix::fs::Mode;
use rustix::process::umask;

use crate::support::{Daemon, RecordingTypist, TempDir, entry, storage_error};

struct PermissiveUmask(Mode);

impl PermissiveUmask {
    fn set() -> Self {
        Self(umask(Mode::empty()))
    }
}

impl Drop for PermissiveUmask {
    fn drop(&mut self) {
        umask(self.0);
    }
}

fn mode(path: &Path) -> u32 {
    fs::metadata(path).unwrap().mode() & 0o777
}

fn reveal(name: &str) -> VaultRequest {
    VaultRequest::Reveal {
        name: name.to_owned(),
        session: None,
    }
}

async fn vault_with_one_entry(state: &Path) -> Daemon {
    let mut daemon = Daemon::start(state, RecordingTypist::default()).await;
    daemon
        .request(VaultRequest::Add(entry("github", "gh-secret")))
        .await;
    daemon
}

#[tokio::test]
async fn stored_files_hold_no_entry_field_in_clear_text() {
    let state = TempDir::new();
    let daemon = vault_with_one_entry(state.path()).await;
    let stored = entry("github", "gh-secret");

    for file in ["vault", "vault.key"] {
        let bytes = fs::read(state.path().join(file)).unwrap();
        for field in [
            &stored.name,
            &stored.user,
            stored.password.expose(),
            &stored.note,
        ] {
            assert!(
                !bytes
                    .windows(field.len())
                    .any(|window| window == field.as_bytes()),
                "{file} contains {field:?}"
            );
        }
    }
    daemon.stop().await;
}

#[tokio::test]
async fn a_modified_vault_fails_to_open_and_is_never_overwritten() {
    let state = TempDir::new();
    let mut daemon = vault_with_one_entry(state.path()).await;
    let vault = state.path().join("vault");
    let mut tampered = fs::read(&vault).unwrap();
    *tampered.last_mut().unwrap() ^= 1;
    fs::write(&vault, &tampered).unwrap();

    let listed = storage_error(daemon.request(VaultRequest::List).await);
    let added = storage_error(
        daemon
            .request(VaultRequest::Add(entry("aws", "aws-secret")))
            .await,
    );

    assert!(listed.contains("failed authentication"), "{listed}");
    assert_eq!(added, listed);
    assert_eq!(fs::read(&vault).unwrap(), tampered);
    daemon.stop().await;
}

#[tokio::test]
async fn a_wrong_key_fails_to_open_and_never_overwrites_the_vault() {
    let state = TempDir::new();
    let mut daemon = vault_with_one_entry(state.path()).await;
    let vault = state.path().join("vault");
    let sealed = fs::read(&vault).unwrap();
    fs::write(state.path().join("vault.key"), [7; 32]).unwrap();

    let added = storage_error(
        daemon
            .request(VaultRequest::Add(entry("aws", "aws-secret")))
            .await,
    );

    assert!(added.contains("the key does not match"), "{added}");
    assert_eq!(fs::read(&vault).unwrap(), sealed);
    daemon.stop().await;
}

#[tokio::test]
async fn a_missing_key_is_reported_and_never_regenerated() {
    let state = TempDir::new();
    let mut daemon = vault_with_one_entry(state.path()).await;
    let vault = state.path().join("vault");
    let sealed = fs::read(&vault).unwrap();
    fs::remove_file(state.path().join("vault.key")).unwrap();

    let added = storage_error(
        daemon
            .request(VaultRequest::Add(entry("aws", "aws-secret")))
            .await,
    );

    assert!(added.contains("is missing"), "{added}");
    assert_eq!(fs::read(&vault).unwrap(), sealed);
    assert!(!state.path().join("vault.key").exists());
    daemon.stop().await;
}

#[tokio::test]
async fn a_malformed_key_is_reported_and_never_replaced() {
    let state = TempDir::new();
    let key = state.path().join("vault.key");
    fs::write(&key, b"short").unwrap();
    let mut daemon = Daemon::start(state.path(), RecordingTypist::default()).await;

    let added = storage_error(
        daemon
            .request(VaultRequest::Add(entry("aws", "aws-secret")))
            .await,
    );

    assert!(added.contains("does not hold a 32-byte key"), "{added}");
    assert_eq!(fs::read(&key).unwrap(), b"short");
    assert!(!state.path().join("vault").exists());
    daemon.stop().await;
}

#[tokio::test]
async fn a_state_dir_open_to_other_users_is_refused() {
    let state = TempDir::new();
    fs::set_permissions(state.path(), fs::Permissions::from_mode(0o755)).unwrap();
    let mut daemon = Daemon::start(state.path(), RecordingTypist::default()).await;

    let added = storage_error(
        daemon
            .request(VaultRequest::Add(entry("aws", "aws-secret")))
            .await,
    );

    assert!(added.contains("open to group or other users"), "{added}");
    assert!(!state.path().join("vault.key").exists());
    daemon.stop().await;
}

#[tokio::test]
async fn files_and_directory_are_private_under_a_permissive_umask() {
    let root = TempDir::new();
    let state = root.path().join("state").join("vault");
    let daemon = {
        let _umask = PermissiveUmask::set();
        vault_with_one_entry(&state).await
    };

    assert_eq!(mode(&state), 0o700);
    assert_eq!(mode(&root.path().join("state")), 0o700);
    assert_eq!(mode(&state.join("vault")), 0o600);
    assert_eq!(mode(&state.join("vault.key")), 0o600);
    daemon.stop().await;
}

#[tokio::test]
async fn entries_survive_a_daemon_restart() {
    let state = TempDir::new();
    vault_with_one_entry(state.path()).await.stop().await;

    let mut restarted = Daemon::start(state.path(), RecordingTypist::default()).await;

    assert_eq!(
        restarted.request(reveal("github")).await,
        VaultResponse::Entry(entry("github", "gh-secret"))
    );
    restarted.stop().await;
}

#[tokio::test]
async fn a_crash_between_write_and_rename_keeps_the_previous_vault() {
    let state = TempDir::new();
    vault_with_one_entry(state.path()).await.stop().await;
    let temp = state.path().join("vault.tmp");
    fs::write(&temp, b"half written").unwrap();

    let mut restarted = Daemon::start(state.path(), RecordingTypist::default()).await;
    let revealed = restarted.request(reveal("github")).await;
    let added = restarted
        .request(VaultRequest::Add(entry("aws", "aws-secret")))
        .await;

    assert_eq!(revealed, VaultResponse::Entry(entry("github", "gh-secret")));
    assert_eq!(added, VaultResponse::Stored);
    assert_eq!(
        restarted.request(VaultRequest::List).await,
        VaultResponse::Entries(vec![
            EntrySummary::from(&entry("aws", "aws-secret")),
            EntrySummary::from(&entry("github", "gh-secret")),
        ])
    );
    assert!(!temp.exists());
    restarted.stop().await;
}

#[tokio::test]
async fn a_vault_never_written_lists_nothing_and_creates_no_directory() {
    let root = TempDir::new();
    let state = root.path().join("vault");
    let mut daemon = Daemon::start(&state, RecordingTypist::default()).await;

    let listed = daemon.request(VaultRequest::List).await;

    assert_eq!(listed, VaultResponse::Entries(Vec::new()));
    assert!(!state.exists());
    daemon.stop().await;
}

#[tokio::test]
async fn reading_from_a_state_dir_open_to_other_users_is_refused() {
    let state = TempDir::new();
    fs::set_permissions(state.path(), fs::Permissions::from_mode(0o755)).unwrap();
    let mut daemon = Daemon::start(state.path(), RecordingTypist::default()).await;

    let listed = storage_error(daemon.request(VaultRequest::List).await);

    assert!(listed.contains("open to group or other users"), "{listed}");
    daemon.stop().await;
}
