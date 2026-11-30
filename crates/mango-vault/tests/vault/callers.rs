use mango_client::ClientError;
use mango_protocol::RequestError;
use mango_protocol::session::SessionId;
use mango_vault::{Vault, VaultRequest, VaultResponse};

use crate::support::{Daemon, RecordingTypist, SESSION, TempDir, change, entry};

fn refusal(result: Result<VaultResponse, ClientError>) -> String {
    match result {
        Err(ClientError::Failure(RequestError::Refused(reason))) => reason,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[tokio::test]
async fn session_may_not_edit_the_vault_or_fill_or_reveal_as_another_session() {
    let state = TempDir::new();
    let typist = RecordingTypist::default();
    let mut daemon = Daemon::start(state.path(), typist.clone()).await;
    daemon
        .request(VaultRequest::Add(entry("github", "gh-secret")))
        .await;
    let mut session = daemon.session_client().await;

    for request in [
        VaultRequest::Add(entry("gitlab", "gl-secret")),
        VaultRequest::Update {
            name: "github".to_owned(),
            change: change("github", Some("stolen")),
        },
        VaultRequest::Delete {
            name: "github".to_owned(),
        },
    ] {
        assert_eq!(
            refusal(session.request::<Vault>(request).await),
            "only the owner may edit the vault"
        );
    }
    assert_eq!(
        refusal(
            session
                .request::<Vault>(VaultRequest::Fill {
                    name: "github".to_owned(),
                    session: SessionId(8),
                })
                .await
        ),
        "session 7 may fill secrets only into its own display"
    );
    for as_another in [Some(SessionId(8)), None] {
        assert_eq!(
            refusal(
                session
                    .request::<Vault>(VaultRequest::Reveal {
                        name: "github".to_owned(),
                        session: as_another,
                    })
                    .await
            ),
            "session 7 may reveal secrets only as itself"
        );
    }
    assert!(typist.typed().is_empty());
    assert_eq!(
        session
            .request::<Vault>(VaultRequest::Reveal {
                name: "github".to_owned(),
                session: Some(SESSION),
            })
            .await
            .unwrap(),
        VaultResponse::Entry(entry("github", "gh-secret"))
    );
    drop(session);
    daemon.stop().await;
}

#[tokio::test]
async fn session_fills_its_own_display_and_lists_entries() {
    let state = TempDir::new();
    let typist = RecordingTypist::default();
    let mut daemon = Daemon::start(state.path(), typist.clone()).await;
    daemon
        .request(VaultRequest::Add(entry("github", "gh-secret")))
        .await;
    let mut session = daemon.session_client().await;

    let filled = session
        .request::<Vault>(VaultRequest::Fill {
            name: "github".to_owned(),
            session: SESSION,
        })
        .await
        .unwrap();
    let listed = session.request::<Vault>(VaultRequest::List).await.unwrap();

    assert_eq!(filled, VaultResponse::Filled);
    assert_eq!(
        typist.typed(),
        vec![(SESSION, "github-user\tgh-secret".to_owned())]
    );
    assert!(matches!(listed, VaultResponse::Entries(entries) if entries.len() == 1));
    drop(session);
    daemon.stop().await;
}
