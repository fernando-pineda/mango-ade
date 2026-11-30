use std::os::unix::fs::PermissionsExt;

use mango_protocol::bus::{BusError, BusResponse};
use mango_protocol::session::SessionId;

use crate::support::{
    MemoryTree, TempDir, connect, fixture, history, inbox, send, sent, start_bus, texts,
};

#[tokio::test]
async fn history_returns_the_last_n_messages_regardless_of_taken_state() {
    let state = TempDir::new();
    let daemon = start_bus(state.path(), fixture()).await;
    let mut client = connect(&daemon).await;

    sent(&mut client, Some(1), 2, false, "a").await;
    sent(&mut client, Some(1), 2, false, "b").await;
    assert_eq!(texts(&inbox(&mut client, 2, false).await), ["a", "b"]);
    sent(&mut client, Some(2), 3, false, "c").await;
    sent(&mut client, Some(5), 2, false, "d").await;

    assert_eq!(
        texts(&history(&mut client, 2, 3).await.unwrap()),
        ["b", "c", "d"]
    );
    assert_eq!(
        texts(&history(&mut client, 2, 10).await.unwrap()),
        ["a", "b", "c", "d"]
    );

    daemon.stop().await.unwrap();
}

#[tokio::test]
async fn history_of_an_unknown_session_returns_the_family_error() {
    let state = TempDir::new();
    let daemon = start_bus(state.path(), fixture()).await;
    let mut client = connect(&daemon).await;

    assert_eq!(
        history(&mut client, 99, 5).await,
        Err(BusError::UnknownSession(SessionId(99)))
    );

    daemon.stop().await.unwrap();
}

#[tokio::test]
async fn history_of_an_exited_session_that_is_still_listed_keeps_its_messages() {
    let state = TempDir::new();
    let daemon = start_bus(state.path(), fixture()).await;
    let mut client = connect(&daemon).await;
    sent(&mut client, Some(1), 5, false, "review this").await;
    sent(&mut client, Some(5), 1, false, "approved").await;
    daemon.stop().await.unwrap();

    let exited = MemoryTree::new(&[(1, None)]).with_exited(&[5]);
    let daemon = start_bus(state.path(), exited).await;
    let mut client = connect(&daemon).await;

    assert_eq!(
        texts(&history(&mut client, 5, 10).await.unwrap()),
        ["review this", "approved"]
    );
    assert_eq!(
        send(&mut client, Some(1), 5, false, "late").await,
        BusResponse::Error(BusError::UnknownSession(SessionId(5)))
    );

    daemon.stop().await.unwrap();
}

#[tokio::test]
async fn history_of_a_quiet_session_is_empty() {
    let state = TempDir::new();
    let daemon = start_bus(state.path(), fixture()).await;
    let mut client = connect(&daemon).await;

    assert!(history(&mut client, 5, 5).await.unwrap().is_empty());

    daemon.stop().await.unwrap();
}

#[tokio::test]
async fn the_message_store_directory_is_private() {
    let root = TempDir::new();
    let state = root.path().join("bus");
    let daemon = start_bus(&state, fixture()).await;

    let mode = std::fs::metadata(&state).unwrap().permissions().mode() & 0o777;

    assert_eq!(mode, 0o700);
    daemon.stop().await.unwrap();
}
