use std::time::Duration;

use futures_util::SinkExt;
use mango_protocol::Family;
use mango_protocol::bus::{Bus, BusRequest};
use mango_protocol::session::SessionId;
use mango_protocol::{RequestHeader, RequestId, channel, client_handshake, encode};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;

use crate::support::{TempDir, WAIT, connect, fixture, inbox, sent, start_bus, texts};

const SETTLE: Duration = Duration::from_millis(50);

#[tokio::test]
async fn inbox_with_wait_blocks_until_a_message_arrives() {
    let state = TempDir::new();
    let daemon = start_bus(state.path(), fixture()).await;
    let mut waiting = connect(&daemon).await;
    let mut sender = connect(&daemon).await;

    let alone = tokio::spawn(async move { inbox(&mut waiting, 2, true).await });
    tokio::time::sleep(SETTLE).await;
    assert!(!alone.is_finished(), "an empty inbox must not answer");

    sent(&mut sender, Some(1), 2, false, "wake up").await;
    let messages = tokio::time::timeout(WAIT, alone)
        .await
        .expect("the waiting inbox answers when a message arrives")
        .unwrap();
    assert_eq!(texts(&messages), ["wake up"]);
    assert_eq!(messages[0].to, SessionId(2));

    assert!(inbox(&mut sender, 2, false).await.is_empty());

    daemon.stop().await.unwrap();
}

#[tokio::test]
async fn client_disconnecting_while_waiting_loses_no_message() {
    let state = TempDir::new();
    let daemon = start_bus(state.path(), fixture()).await;

    let stream = UnixStream::connect(&daemon.socket).await.unwrap();
    let mut raw = channel(stream);
    client_handshake(&mut raw, "bus-test", None).await.unwrap();
    let header = RequestHeader {
        id: RequestId(1),
        family: Bus::ID,
        family_version: Bus::VERSION,
    };
    let request = BusRequest::Inbox {
        session: SessionId(2),
        wait: true,
    };
    raw.send(encode(&header, &request).unwrap()).await.unwrap();
    let mut stream = raw.into_inner();
    stream.shutdown().await.unwrap();
    let mut rest = Vec::new();
    let read = tokio::time::timeout(WAIT, stream.read_to_end(&mut rest))
        .await
        .expect("the daemon ends the channel of a gone client");
    assert_eq!(read.unwrap(), 0, "the daemon closed the socket");
    drop(stream);
    tokio::time::sleep(SETTLE).await;

    let mut client = connect(&daemon).await;
    sent(&mut client, Some(1), 2, false, "kept").await;
    let messages = tokio::time::timeout(WAIT, inbox(&mut client, 2, true))
        .await
        .expect("a message taken by the gone client comes back")
        .clone();
    assert_eq!(texts(&messages), ["kept"]);

    daemon.stop().await.unwrap();
}
