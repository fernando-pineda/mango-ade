use mango_bus::MAX_TEXT_BYTES;
use mango_protocol::bus::{BusError, BusResponse, Message};
use mango_protocol::session::SessionId;
use mango_protocol::{MAX_FRAME_LENGTH, ReplyHeader, RequestId, encode};

use crate::support::{TempDir, connect, fixture, history, inbox, send, sent, start_bus};

fn letter(index: usize) -> String {
    char::from(b'a' + index as u8)
        .to_string()
        .repeat(MAX_TEXT_BYTES)
}

fn frame_size(messages: &[Message]) -> usize {
    let header = ReplyHeader::Response { id: RequestId(1) };
    encode(&header, &BusResponse::Messages(messages.to_vec()))
        .unwrap()
        .len()
}

#[tokio::test]
async fn send_refuses_a_text_over_the_limit() {
    let state = TempDir::new();
    let daemon = start_bus(state.path(), fixture()).await;
    let mut client = connect(&daemon).await;

    let long = "x".repeat(MAX_TEXT_BYTES + 1);
    assert_eq!(
        send(&mut client, Some(1), 2, false, &long).await,
        BusResponse::Error(BusError::TooLarge)
    );
    assert_eq!(
        send(&mut client, Some(1), 1, true, &long).await,
        BusResponse::Error(BusError::TooLarge),
        "a tree send is refused before any receiver is resolved"
    );
    for session in [1, 2, 3, 4] {
        assert!(
            inbox(&mut client, session, false).await.is_empty(),
            "session {session}"
        );
    }
    assert!(history(&mut client, 2, 10).await.unwrap().is_empty());

    daemon.stop().await.unwrap();
}

#[tokio::test]
async fn inbox_drains_an_oversized_backlog_in_frame_sized_batches() {
    let state = TempDir::new();
    let daemon = start_bus(state.path(), fixture()).await;
    let mut client = connect(&daemon).await;

    let count = MAX_FRAME_LENGTH / MAX_TEXT_BYTES + 2;
    let expected: Vec<String> = (0..count).map(letter).collect();
    for text in &expected {
        sent(&mut client, Some(1), 3, false, text).await;
    }

    let mut collected: Vec<String> = Vec::new();
    let mut batches = 0;
    loop {
        let batch = inbox(&mut client, 3, false).await;
        assert!(
            frame_size(&batch) < MAX_FRAME_LENGTH,
            "a batch of {} messages stays inside one frame",
            batch.len()
        );
        if batch.is_empty() {
            break;
        }
        assert!(
            batch.len() < count,
            "an oversized backlog comes back in more than one batch"
        );
        collected.extend(batch.into_iter().map(|message| message.text));
        batches += 1;
    }

    assert!(batches > 1, "the backlog took {batches} batch");
    assert_eq!(collected, expected);

    daemon.stop().await.unwrap();
}

#[tokio::test]
async fn history_stops_at_a_frame_sized_window() {
    let state = TempDir::new();
    let daemon = start_bus(state.path(), fixture()).await;
    let mut client = connect(&daemon).await;

    let count = MAX_FRAME_LENGTH / MAX_TEXT_BYTES + 2;
    let expected: Vec<String> = (0..count).map(letter).collect();
    for text in &expected {
        sent(&mut client, Some(1), 3, false, text).await;
    }

    let messages = history(&mut client, 3, count as u32).await.unwrap();
    assert!(
        frame_size(&messages) < MAX_FRAME_LENGTH,
        "the history window stays inside one frame"
    );
    assert!(!messages.is_empty());
    let returned: Vec<String> = messages
        .iter()
        .map(|message| message.text.clone())
        .collect();
    assert_eq!(
        returned,
        expected[count - returned.len()..],
        "the newest messages"
    );
    assert_eq!(messages.last().unwrap().to, SessionId(3));

    daemon.stop().await.unwrap();
}

#[tokio::test]
async fn inbox_charges_multibyte_text_by_encoded_bytes() {
    let state = TempDir::new();
    let daemon = start_bus(state.path(), fixture()).await;
    let mut client = connect(&daemon).await;

    let emoji = "\u{1F600}".repeat(MAX_TEXT_BYTES / 4);
    assert_eq!(emoji.len(), MAX_TEXT_BYTES, "four bytes per character");
    let count = 20;
    for _ in 0..count {
        sent(&mut client, Some(1), 3, false, &emoji).await;
    }

    let mut collected = 0;
    let mut batches = 0;
    loop {
        let batch = inbox(&mut client, 3, false).await;
        assert!(
            frame_size(&batch) < MAX_FRAME_LENGTH,
            "a batch of {} multibyte messages stays inside one frame",
            batch.len()
        );
        if batch.is_empty() {
            break;
        }
        batches += 1;
        collected += batch.len();
    }
    assert_eq!(collected, count);
    assert!(batches > 1, "the multibyte backlog took {batches} batch");

    daemon.stop().await.unwrap();
}
