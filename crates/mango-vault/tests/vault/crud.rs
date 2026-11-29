use mango_vault::{EntrySummary, VaultError, VaultRequest, VaultResponse};

use crate::support::{Daemon, RecordingTypist, TempDir, entry};

#[tokio::test]
async fn put_list_reveal_and_delete_round_trip() {
    let state = TempDir::new();
    let mut daemon = Daemon::start(state.path(), RecordingTypist::default()).await;

    for stored in [entry("github", "gh-secret"), entry("aws", "aws-secret")] {
        assert_eq!(
            daemon.request(VaultRequest::Put(stored)).await,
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
                name: "github".to_owned()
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
async fn put_replaces_the_entry_with_the_same_name() {
    let state = TempDir::new();
    let mut daemon = Daemon::start(state.path(), RecordingTypist::default()).await;
    daemon
        .request(VaultRequest::Put(entry("github", "old")))
        .await;

    let mut edited = entry("github", "new");
    edited.note = "rotated".to_owned();
    daemon.request(VaultRequest::Put(edited.clone())).await;

    assert_eq!(
        daemon
            .request(VaultRequest::Reveal {
                name: "github".to_owned()
            })
            .await,
        VaultResponse::Entry(edited)
    );
    assert_eq!(
        daemon.request(VaultRequest::List).await,
        VaultResponse::Entries(vec![EntrySummary {
            name: "github".to_owned(),
            user: "github-user".to_owned(),
            note: "rotated".to_owned(),
        }])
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
                name: "missing".to_owned()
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
        daemon.request(VaultRequest::Put(entry("", "secret"))).await,
        VaultResponse::Error(VaultError::EmptyName)
    );
    daemon.stop().await;
}
