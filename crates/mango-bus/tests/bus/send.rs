use mango_protocol::bus::{BusError, BusResponse};
use mango_protocol::session::SessionId;

use crate::support::{TempDir, connect, fixture, inbox, now_ms, send, sent, start_bus, texts};

#[tokio::test]
async fn send_to_one_session_stores_one_message() {
    let state = TempDir::new();
    let daemon = start_bus(state.path(), fixture()).await;
    let mut client = connect(&daemon).await;

    let before = now_ms();
    let ids = sent(&mut client, Some(1), 2, false, "hello").await;
    let after = now_ms();
    assert_eq!(ids.len(), 1);

    let messages = inbox(&mut client, 2, false).await;
    assert_eq!(messages.len(), 1);
    let message = &messages[0];
    assert_eq!(message.id, ids[0]);
    assert_eq!(message.from, Some(SessionId(1)));
    assert_eq!(message.to, SessionId(2));
    assert_eq!(message.text, "hello");
    assert!(
        (before..=after).contains(&message.sent_at_ms),
        "sent_at_ms {} is between {} and {}",
        message.sent_at_ms,
        before,
        after
    );

    assert!(inbox(&mut client, 4, false).await.is_empty());

    daemon.stop().await.unwrap();
}

#[tokio::test]
async fn send_with_tree_stores_one_message_per_session_of_the_subtree() {
    let state = TempDir::new();
    let daemon = start_bus(state.path(), fixture()).await;
    let mut client = connect(&daemon).await;

    let ids = sent(&mut client, Some(5), 1, true, "broadcast").await;
    assert_eq!(
        ids.len(),
        4,
        "session 1, its child 2, its grandchild 4 and its child 3"
    );

    for session in [1, 2, 3, 4] {
        let messages = inbox(&mut client, session, false).await;
        assert_eq!(texts(&messages), ["broadcast"], "session {session}");
        assert_eq!(messages[0].to, SessionId(session));
        assert_eq!(messages[0].from, Some(SessionId(5)));
    }
    for session in [5] {
        assert!(
            inbox(&mut client, session, false).await.is_empty(),
            "session {session}"
        );
    }

    daemon.stop().await.unwrap();
}

#[tokio::test]
async fn send_to_unknown_session_returns_the_family_error() {
    let state = TempDir::new();
    let daemon = start_bus(state.path(), fixture()).await;
    let mut client = connect(&daemon).await;

    let unknown = BusResponse::Error(BusError::UnknownSession(SessionId(99)));
    assert_eq!(send(&mut client, Some(1), 99, false, "lost").await, unknown);
    assert_eq!(send(&mut client, Some(1), 99, true, "lost").await, unknown);
    assert_eq!(send(&mut client, Some(99), 1, false, "lost").await, unknown);
    assert!(inbox(&mut client, 1, false).await.is_empty());

    daemon.stop().await.unwrap();
}

#[tokio::test]
async fn send_without_a_sender_stores_the_message() {
    let state = TempDir::new();
    let daemon = start_bus(state.path(), fixture()).await;
    let mut client = connect(&daemon).await;

    sent(&mut client, None, 3, false, "from the daemon").await;
    let messages = inbox(&mut client, 3, false).await;
    assert_eq!(texts(&messages), ["from the daemon"]);
    assert_eq!(messages[0].from, None);

    daemon.stop().await.unwrap();
}
