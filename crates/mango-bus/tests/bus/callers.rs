use mango_client::{Client, ClientError};
use mango_protocol::RequestError;
use mango_protocol::bus::{Bus, BusRequest, BusResponse};
use mango_protocol::session::SessionId;

use crate::support::{TempDir, connect_as, fixture, start_bus};

async fn refusal(client: &mut Client, request: BusRequest) -> String {
    match client.request::<Bus>(request).await {
        Err(ClientError::Failure(RequestError::Refused(reason))) => reason,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[tokio::test]
async fn session_sends_and_reads_only_as_itself() {
    let state = TempDir::new();
    let daemon = start_bus(state.path(), fixture()).await;
    let mut session = connect_as(&daemon, 2).await;

    for from in [Some(SessionId(3)), None] {
        let request = BusRequest::Send {
            from,
            to: SessionId(1),
            tree: false,
            text: "forged".to_owned(),
        };
        assert_eq!(
            refusal(&mut session, request).await,
            "session 2 may send only as itself"
        );
    }
    let foreign_inbox = BusRequest::Inbox {
        session: SessionId(3),
        wait: false,
    };
    let foreign_history = BusRequest::History {
        session: SessionId(3),
        last: 10,
    };
    for request in [foreign_inbox, foreign_history] {
        assert_eq!(
            refusal(&mut session, request).await,
            "session 2 may read only its own inbox"
        );
    }

    let sent = session
        .request::<Bus>(BusRequest::Send {
            from: Some(SessionId(2)),
            to: SessionId(1),
            tree: false,
            text: "honest".to_owned(),
        })
        .await
        .unwrap();
    assert!(matches!(sent, BusResponse::Sent(_)));
    let history = session
        .request::<Bus>(BusRequest::History {
            session: SessionId(2),
            last: 10,
        })
        .await
        .unwrap();
    assert!(
        matches!(&history, BusResponse::Messages(messages) if messages.len() == 1),
        "{history:?}"
    );
    let inbox = session
        .request::<Bus>(BusRequest::Inbox {
            session: SessionId(2),
            wait: false,
        })
        .await
        .unwrap();
    assert_eq!(inbox, BusResponse::Messages(Vec::new()));
    drop(session);
    daemon.stop().await.unwrap();
}
