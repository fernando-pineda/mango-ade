use mango_vault::{EntrySummary, VaultError, VaultRequest, VaultResponse};

use crate::support::{Daemon, RecordingTypist, TempDir, change, entry};

#[tokio::test]
async fn add_list_reveal_and_delete_round_trip() {
    let state = TempDir::new();
    let mut daemon = Daemon::start(state.path(), RecordingTypist::default()).await;

    for stored in [entry("github", "gh-secret"), entry("aws", "aws-secret")] {
        assert_eq!(
            daemon.request(VaultRequest::Add(stored)).await,
            VaultResponse::Stored
        );
    }
    assert_eq!(
        daemon.request(VaultRequest::List).await,
        VaultResponse::Entries(vec![
            EntrySummary::from(&entry("aws", "aws-secret")),
            EntrySummary::from(&entry("github", "gh-secret")),
        ])
    );
    assert_eq!(
        daemon
            .request(VaultRequest::Reveal {
                name: "github".to_owned(),
                session: None,
            })
            .await,
        VaultResponse::Entry(entry("github", "gh-secret"))
    );
    assert_eq!(
        daemon
            .request(VaultRequest::Delete {
                name: "github".to_owned()
            })
            .await,
        VaultResponse::Deleted
    );
    assert_eq!(
        daemon.request(VaultRequest::List).await,
        VaultResponse::Entries(vec![EntrySummary::from(&entry("aws", "aws-secret"))])
    );
    daemon.stop().await;
}

#[tokio::test]
async fn add_refuses_an_existing_name_and_keeps_the_stored_entry() {
    let state = TempDir::new();
    let mut daemon = Daemon::start(state.path(), RecordingTypist::default()).await;
    daemon
        .request(VaultRequest::Add(entry("github", "original")))
        .await;

    assert_eq!(
        daemon
            .request(VaultRequest::Add(entry("github", "intruder")))
            .await,
        VaultResponse::Error(VaultError::EntryExists("github".to_owned()))
    );
    assert_eq!(
        reveal(&mut daemon, "github").await,
        VaultResponse::Entry(entry("github", "original"))
    );
    daemon.stop().await;
}

#[tokio::test]
async fn update_with_a_password_replaces_every_field() {
    let state = TempDir::new();
    let mut daemon = Daemon::start(state.path(), RecordingTypist::default()).await;
    daemon
        .request(VaultRequest::Add(entry("github", "old")))
        .await;

    let mut edited = change("github", Some("new"));
    edited.note = "rotated".to_owned();
    assert_eq!(
        daemon
            .request(VaultRequest::Update {
                name: "github".to_owned(),
                change: edited,
            })
            .await,
        VaultResponse::Stored
    );

    let mut expected = entry("github", "new");
    expected.note = "rotated".to_owned();
    assert_eq!(
        reveal(&mut daemon, "github").await,
        VaultResponse::Entry(expected)
    );
    daemon.stop().await;
}

#[tokio::test]
async fn update_without_a_password_keeps_the_stored_password() {
    let state = TempDir::new();
    let mut daemon = Daemon::start(state.path(), RecordingTypist::default()).await;
    daemon
        .request(VaultRequest::Add(entry("github", "kept")))
        .await;

    let mut edited = change("github", None);
    edited.user = "renamed-user".to_owned();
    daemon
        .request(VaultRequest::Update {
            name: "github".to_owned(),
            change: edited,
        })
        .await;

    let mut expected = entry("github", "kept");
    expected.user = "renamed-user".to_owned();
    assert_eq!(
        reveal(&mut daemon, "github").await,
        VaultResponse::Entry(expected)
    );
    daemon.stop().await;
}

#[tokio::test]
async fn update_renames_the_entry_and_moves_its_password() {
    let state = TempDir::new();
    let mut daemon = Daemon::start(state.path(), RecordingTypist::default()).await;
    daemon
        .request(VaultRequest::Add(entry("github", "moved")))
        .await;

    assert_eq!(
        daemon
            .request(VaultRequest::Update {
                name: "github".to_owned(),
                change: change("gitlab", None),
            })
            .await,
        VaultResponse::Stored
    );

    assert_eq!(
        daemon.request(VaultRequest::List).await,
        VaultResponse::Entries(vec![EntrySummary::from(&entry("gitlab", "moved"))])
    );
    assert_eq!(
        reveal(&mut daemon, "gitlab").await,
        VaultResponse::Entry(entry("gitlab", "moved"))
    );
    daemon.stop().await;
}

#[tokio::test]
async fn update_refuses_unknown_empty_and_taken_names_without_changes() {
    let state = TempDir::new();
    let mut daemon = Daemon::start(state.path(), RecordingTypist::default()).await;
    for stored in [entry("github", "gh-secret"), entry("aws", "aws-secret")] {
        daemon.request(VaultRequest::Add(stored)).await;
    }
    let refused = [
        (
            "missing",
            change("missing", Some("x")),
            VaultError::UnknownEntry("missing".to_owned()),
        ),
        ("github", change("", Some("x")), VaultError::EmptyName),
        (
            "github",
            change("aws", Some("x")),
            VaultError::EntryExists("aws".to_owned()),
        ),
    ];

    for (name, edited, error) in refused {
        assert_eq!(
            daemon
                .request(VaultRequest::Update {
                    name: name.to_owned(),
                    change: edited,
                })
                .await,
            VaultResponse::Error(error)
        );
    }
    assert_eq!(
        reveal(&mut daemon, "github").await,
        VaultResponse::Entry(entry("github", "gh-secret"))
    );
    assert_eq!(
        reveal(&mut daemon, "aws").await,
        VaultResponse::Entry(entry("aws", "aws-secret"))
    );
    assert_eq!(
        daemon.request(VaultRequest::List).await,
        VaultResponse::Entries(vec![
            EntrySummary::from(&entry("aws", "aws-secret")),
            EntrySummary::from(&entry("github", "gh-secret")),
        ])
    );
    daemon.stop().await;
}

#[tokio::test]
async fn unknown_names_and_empty_names_return_family_errors() {
    let state = TempDir::new();
    let mut daemon = Daemon::start(state.path(), RecordingTypist::default()).await;
    let unknown = VaultResponse::Error(VaultError::UnknownEntry("missing".to_owned()));

    assert_eq!(
        daemon
            .request(VaultRequest::Reveal {
                name: "missing".to_owned(),
                session: None,
            })
            .await,
        unknown
    );
    assert_eq!(
        daemon
            .request(VaultRequest::Delete {
                name: "missing".to_owned()
            })
            .await,
        unknown
    );
    assert_eq!(
        daemon.request(VaultRequest::Add(entry("", "secret"))).await,
        VaultResponse::Error(VaultError::EmptyName)
    );
    daemon.stop().await;
}

async fn reveal(daemon: &mut Daemon, name: &str) -> VaultResponse {
    daemon
        .request(VaultRequest::Reveal {
            name: name.to_owned(),
            session: None,
        })
        .await
}
