use mango_protocol::session::SessionId;
use mango_vault::{VaultError, VaultRequest, VaultResponse};

use crate::support::{Daemon, RecordingTypist, TempDir, entry};

#[tokio::test]
async fn fill_types_user_tab_and_password_into_the_session_display() {
    let state = TempDir::new();
    let typist = RecordingTypist::default();
    let mut daemon = Daemon::start(state.path(), typist.clone()).await;
    daemon
        .request(VaultRequest::Put(entry("github", "gh-secret")))
        .await;

    let filled = daemon
        .request(VaultRequest::Fill {
            name: "github".to_owned(),
            session: SessionId(7),
        })
        .await;

    assert_eq!(filled, VaultResponse::Filled);
    assert_eq!(
        typist.typed(),
        vec![(SessionId(7), "github-user\tgh-secret".to_owned())]
    );
    daemon.stop().await;
}

#[tokio::test]
async fn fill_of_an_unknown_entry_types_nothing() {
    let state = TempDir::new();
    let typist = RecordingTypist::default();
    let mut daemon = Daemon::start(state.path(), typist.clone()).await;

    let filled = daemon
        .request(VaultRequest::Fill {
            name: "missing".to_owned(),
            session: SessionId(7),
        })
        .await;

    assert_eq!(
        filled,
        VaultResponse::Error(VaultError::UnknownEntry("missing".to_owned()))
    );
    assert!(typist.typed().is_empty());
    daemon.stop().await;
}

#[tokio::test]
async fn fill_reports_a_typing_failure_for_the_session() {
    let state = TempDir::new();
    let mut daemon = Daemon::start(state.path(), RecordingTypist::failing()).await;
    daemon
        .request(VaultRequest::Put(entry("github", "gh-secret")))
        .await;

    let filled = daemon
        .request(VaultRequest::Fill {
            name: "github".to_owned(),
            session: SessionId(7),
        })
        .await;

    assert_eq!(
        filled,
        VaultResponse::Error(VaultError::Typing(SessionId(7)))
    );
    daemon.stop().await;
}
