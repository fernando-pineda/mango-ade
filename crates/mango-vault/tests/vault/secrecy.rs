use std::fs;
use std::os::unix::fs::PermissionsExt;

use mango_protocol::session::SessionId;
use mango_vault::{VaultRequest, VaultResponse};

use crate::support::{Daemon, RecordingTypist, TempDir, change, entry};

const SECRET: &str = "hunter2-correct-horse";

fn assert_hides_secret(response: &VaultResponse) {
    let debug = format!("{response:?}");
    assert!(!debug.contains(SECRET), "{debug}");
    if let VaultResponse::Error(error) = response {
        let display = error.to_string();
        assert!(!display.contains(SECRET), "{display}");
    }
}

fn fill(name: &str) -> VaultRequest {
    VaultRequest::Fill {
        name: name.to_owned(),
        session: SessionId(3),
    }
}

#[tokio::test]
async fn list_never_contains_a_password() {
    let state = TempDir::new();
    let mut daemon = Daemon::start(state.path(), RecordingTypist::default()).await;
    daemon
        .request(VaultRequest::Add(entry("github", SECRET)))
        .await;

    let listed = daemon.request(VaultRequest::List).await;

    assert!(matches!(&listed, VaultResponse::Entries(entries) if entries.len() == 1));
    assert_hides_secret(&listed);
    daemon.stop().await;
}

#[tokio::test]
async fn debug_output_of_requests_entries_and_passwords_hides_the_value() {
    let state = TempDir::new();
    let mut daemon = Daemon::start(state.path(), RecordingTypist::default()).await;
    let added = VaultRequest::Add(entry("github", SECRET));
    daemon.request(added.clone()).await;
    let update = VaultRequest::Update {
        name: "github".to_owned(),
        change: change("github", Some(SECRET)),
    };
    daemon.request(update.clone()).await;

    let revealed = daemon
        .request(VaultRequest::Reveal {
            name: "github".to_owned(),
            session: None,
        })
        .await;

    let VaultResponse::Entry(stored) = &revealed else {
        panic!("expected the entry, got {revealed:?}");
    };
    assert_eq!(stored.password.expose(), SECRET);
    for debug in [
        format!("{added:?}"),
        format!("{update:?}"),
        format!("{revealed:?}"),
        format!("{stored:?}"),
        format!("{:?}", stored.password),
    ] {
        assert!(!debug.contains(SECRET), "{debug}");
    }
    daemon.stop().await;
}

#[tokio::test]
async fn every_vault_error_hides_the_password() {
    let state = TempDir::new();
    let vault = state.path().join("vault");
    let key = state.path().join("vault.key");
    let mut daemon = Daemon::start(state.path(), RecordingTypist::failing()).await;
    daemon
        .request(VaultRequest::Add(entry("github", SECRET)))
        .await;
    let sealed = fs::read(&vault).unwrap();
    let mut responses = vec![
        daemon
            .request(VaultRequest::Reveal {
                name: "missing".to_owned(),
                session: None,
            })
            .await,
        daemon.request(VaultRequest::Add(entry("", SECRET))).await,
        daemon
            .request(VaultRequest::Add(entry("github", SECRET)))
            .await,
        daemon
            .request(VaultRequest::Update {
                name: "missing".to_owned(),
                change: change("missing", Some(SECRET)),
            })
            .await,
        daemon.request(fill("github")).await,
    ];

    let mut tampered = sealed.clone();
    *tampered.last_mut().unwrap() ^= 1;
    fs::write(&vault, &tampered).unwrap();
    responses.push(
        daemon
            .request(VaultRequest::Add(entry("github", SECRET)))
            .await,
    );
    fs::write(&vault, &sealed).unwrap();

    let real_key = fs::read(&key).unwrap();
    fs::write(&key, b"short").unwrap();
    responses.push(daemon.request(fill("github")).await);
    fs::remove_file(&key).unwrap();
    responses.push(daemon.request(fill("github")).await);
    fs::write(&key, &real_key).unwrap();

    fs::remove_file(&vault).unwrap();
    fs::create_dir(&vault).unwrap();
    responses.push(daemon.request(fill("github")).await);
    fs::remove_dir(&vault).unwrap();
    fs::write(&vault, &sealed).unwrap();

    fs::set_permissions(state.path(), fs::Permissions::from_mode(0o755)).unwrap();
    responses.push(
        daemon
            .request(VaultRequest::Add(entry("github", SECRET)))
            .await,
    );

    assert_eq!(responses.len(), 10);
    for response in &responses {
        assert!(matches!(response, VaultResponse::Error(_)), "{response:?}");
        assert_hides_secret(response);
    }
    daemon.stop().await;
}
