use std::net::Ipv4Addr;
use std::sync::{Arc, Mutex, PoisonError};

use futures_util::{SinkExt, StreamExt};
use mango_client::{Client, ClientError};
use mango_daemon::{Callers, Evidence, Services};
use mango_protocol::core::{Core, CoreRequest, CoreResponse};
use mango_protocol::session::{Session, SessionId, SessionKey, SessionRequest};
use mango_protocol::{
    Family, FamilyId, FamilyVersionMismatch, Hello, MAX_FRAME_LENGTH, PROTOCOL_VERSION,
    ReplyHeader, RequestError, RequestHeader, RequestId, Side, channel, decode_header, encode,
};
use tokio::io::AsyncWriteExt;
use tokio::net::{UnixListener, UnixStream};
use tokio_util::bytes::Bytes;

use crate::support::{Daemon, FakeIdentity, TempDir};

const LOCALHOST: Ipv4Addr = Ipv4Addr::LOCALHOST;

async fn daemon() -> Daemon {
    Daemon::start(FakeIdentity::owner_at(LOCALHOST), Services::new()).await
}

fn hello_from(version: u16, trailing: &[u8]) -> Bytes {
    let hello = Hello {
        client_version: "test".to_owned(),
        session_key: None,
    };
    let mut frame = version.to_be_bytes().to_vec();
    frame.extend(postcard::to_allocvec(&hello).unwrap());
    frame.extend_from_slice(trailing);
    Bytes::from(frame)
}

async fn reply_to_first_frame(daemon: &Daemon, frame: Bytes) -> Vec<Vec<u8>> {
    let mut raw = channel(UnixStream::connect(&daemon.socket).await.unwrap());
    raw.send(frame).await.unwrap();
    let mut replies = Vec::new();
    while let Some(Ok(reply)) = raw.next().await {
        replies.push(reply.to_vec());
    }
    replies
}

async fn ping(client: &mut Client) {
    assert_eq!(
        client.request::<Core>(CoreRequest::Ping).await.unwrap(),
        CoreResponse::Pong
    );
}

#[tokio::test]
async fn older_client_gets_only_the_daemon_version_and_a_close() {
    let daemon = daemon().await;
    let replies = reply_to_first_frame(&daemon, hello_from(PROTOCOL_VERSION - 1, b"")).await;
    assert_eq!(replies, vec![PROTOCOL_VERSION.to_be_bytes().to_vec()]);
}

#[tokio::test]
async fn newer_client_with_unknown_hello_fields_gets_only_the_daemon_version() {
    let daemon = daemon().await;
    let frame = hello_from(PROTOCOL_VERSION + 1, &[0xff, 0x00, 0xff]);
    let replies = reply_to_first_frame(&daemon, frame).await;
    assert_eq!(replies, vec![PROTOCOL_VERSION.to_be_bytes().to_vec()]);
}

#[tokio::test]
async fn request_before_hello_reads_as_a_version_and_dispatches_nothing() {
    let daemon = daemon().await;
    let header = RequestHeader {
        id: RequestId(1),
        family: Core::ID,
        family_version: Core::VERSION,
    };
    let frame = encode(&header, &CoreRequest::Ping).unwrap();
    let replies = reply_to_first_frame(&daemon, frame).await;
    assert_eq!(replies, vec![PROTOCOL_VERSION.to_be_bytes().to_vec()]);
}

#[tokio::test]
async fn first_frame_shorter_than_the_version_closes_without_reply() {
    let daemon = daemon().await;
    let replies = reply_to_first_frame(&daemon, Bytes::from_static(&[0x01])).await;
    assert!(replies.is_empty());
}

#[tokio::test]
async fn matching_version_with_undecodable_hello_closes_without_reply() {
    let daemon = daemon().await;
    let mut frame = PROTOCOL_VERSION.to_be_bytes().to_vec();
    frame.extend_from_slice(&[0xff, 0xff, 0xff, 0xff, 0xff]);
    let replies = reply_to_first_frame(&daemon, Bytes::from(frame)).await;
    assert!(replies.is_empty());
}

#[tokio::test]
async fn oversized_frame_closes_the_channel_without_reading_it() {
    let daemon = daemon().await;
    let mut stream = UnixStream::connect(&daemon.socket).await.unwrap();
    let declared = u32::try_from(MAX_FRAME_LENGTH + 1).unwrap();
    stream.write_all(&declared.to_be_bytes()).await.unwrap();
    let mut raw = channel(stream);
    assert!(raw.next().await.is_none());
}

#[tokio::test]
async fn client_dropped_mid_handshake_leaves_the_daemon_serving() {
    let daemon = daemon().await;
    let mut stream = UnixStream::connect(&daemon.socket).await.unwrap();
    stream.write_all(&[0x00, 0x00]).await.unwrap();
    drop(stream);
    let mut client = Client::connect_unix(&daemon.socket).await.unwrap();
    ping(&mut client).await;
}

async fn fake_daemon_replying(reply: &'static [u8]) -> (TempDir, std::path::PathBuf) {
    let dir = TempDir::new();
    let socket = dir.path().join("fake.sock");
    let listener = UnixListener::bind(&socket).unwrap();
    tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut raw = channel(stream);
        raw.next().await.unwrap().unwrap();
        raw.send(Bytes::from_static(reply)).await.unwrap();
    });
    (dir, socket)
}

async fn mismatch_from(reply: &'static [u8]) -> String {
    let (_dir, socket) = fake_daemon_replying(reply).await;
    match Client::connect_unix(&socket).await {
        Err(error @ ClientError::Handshake(_)) => error.to_string(),
        Err(other) => panic!("expected a handshake error, got {other}"),
        Ok(_) => panic!("expected a handshake error, got a connection"),
    }
}

#[tokio::test]
async fn client_facing_a_newer_daemon_says_update_the_client() {
    assert_eq!(
        mismatch_from(&[0x00, 0x02]).await,
        "protocol mismatch: client speaks v1, daemon speaks v2; update the client"
    );
}

#[tokio::test]
async fn client_facing_an_older_daemon_says_update_the_daemon() {
    assert_eq!(
        mismatch_from(&[0x00, 0x00]).await,
        "protocol mismatch: client speaks v1, daemon speaks v0; update the daemon"
    );
}

#[tokio::test]
async fn client_reads_the_version_alone_when_a_future_daemon_adds_fields() {
    assert_eq!(
        mismatch_from(&[0x00, 0x02, 0xff, 0x01]).await,
        "protocol mismatch: client speaks v1, daemon speaks v2; update the client"
    );
}

#[tokio::test]
async fn unserved_family_fails_that_request_and_keeps_the_channel() {
    let daemon = daemon().await;
    let mut client = Client::connect_unix(&daemon.socket).await.unwrap();
    let error = client
        .request::<Session>(SessionRequest::List)
        .await
        .unwrap_err();
    assert!(matches!(
        error,
        ClientError::Failure(RequestError::UnsupportedFamily(FamilyId::SESSION))
    ));
    ping(&mut client).await;
}

enum CoreNext {}

impl Family for CoreNext {
    const ID: FamilyId = FamilyId::CORE;
    const VERSION: u16 = Core::VERSION + 1;
    type Request = CoreRequest;
    type Response = CoreResponse;
    type Event = mango_protocol::NoEvent;
}

#[tokio::test]
async fn family_version_mismatch_names_the_side_to_update() {
    let daemon = daemon().await;
    let mut client = Client::connect_unix(&daemon.socket).await.unwrap();
    let error = client
        .request::<CoreNext>(CoreRequest::Ping)
        .await
        .unwrap_err();
    let ClientError::Failure(RequestError::FamilyVersionMismatch(mismatch)) = error else {
        panic!("expected a family version mismatch, got {error}");
    };
    assert_eq!(
        mismatch,
        FamilyVersionMismatch {
            family: FamilyId::CORE,
            client: Core::VERSION + 1,
            daemon: Core::VERSION
        }
    );
    assert_eq!(mismatch.side_to_update(), Side::Daemon);
    ping(&mut client).await;
}

enum CoreWithText {}

impl Family for CoreWithText {
    const ID: FamilyId = FamilyId::CORE;
    const VERSION: u16 = Core::VERSION;
    type Request = String;
    type Response = CoreResponse;
    type Event = mango_protocol::NoEvent;
}

#[tokio::test]
async fn undecodable_request_body_fails_that_request_and_keeps_the_channel() {
    let daemon = daemon().await;
    let mut client = Client::connect_unix(&daemon.socket).await.unwrap();
    let error = client
        .request::<CoreWithText>("x".to_owned())
        .await
        .unwrap_err();
    assert!(matches!(
        error,
        ClientError::Failure(RequestError::Malformed)
    ));
    ping(&mut client).await;
}

#[derive(Clone)]
struct RecordedCallers {
    evidence: Evidence,
    key_owner: Option<SessionId>,
    examined: Arc<Mutex<Vec<u32>>>,
    keys: Arc<Mutex<Vec<SessionKey>>>,
}

impl RecordedCallers {
    fn new(evidence: Evidence, key_owner: Option<SessionId>) -> Self {
        Self {
            evidence,
            key_owner,
            examined: Arc::default(),
            keys: Arc::default(),
        }
    }

    fn examined(&self) -> Vec<u32> {
        self.examined
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    fn keys(&self) -> Vec<SessionKey> {
        self.keys
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }
}

impl Callers for RecordedCallers {
    fn examine(&self, pid: u32) -> Evidence {
        self.examined
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(pid);
        self.evidence.clone()
    }

    fn session_with_key(&self, key: &SessionKey) -> Option<SessionId> {
        self.keys
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(key.clone());
        self.key_owner
    }
}

async fn daemon_identifying(callers: RecordedCallers) -> Daemon {
    Daemon::start(
        FakeIdentity::owner_at(LOCALHOST),
        Services::new().identify_with(callers),
    )
    .await
}

async fn refusals(client: &mut Client) -> Vec<String> {
    let mut reasons = Vec::new();
    for _ in 0..2 {
        match client.request::<Core>(CoreRequest::Ping).await {
            Err(ClientError::Failure(RequestError::Refused(reason))) => reasons.push(reason),
            other => panic!("expected a refusal, got {other:?}"),
        }
    }
    reasons
}

#[tokio::test]
async fn hello_without_a_session_key_from_an_older_client_is_served() {
    let callers = RecordedCallers::new(Evidence::Session(SessionId(7)), None);
    let daemon = daemon_identifying(callers.clone()).await;
    let mut raw = channel(UnixStream::connect(&daemon.socket).await.unwrap());
    let mut hello = PROTOCOL_VERSION.to_be_bytes().to_vec();
    hello.extend(postcard::to_allocvec("older client").unwrap());
    raw.send(Bytes::from(hello)).await.unwrap();
    let welcome = raw.next().await.unwrap().unwrap();
    assert_eq!(welcome[..2], PROTOCOL_VERSION.to_be_bytes());
    let header = RequestHeader {
        id: RequestId(1),
        family: Core::ID,
        family_version: Core::VERSION,
    };
    raw.send(encode(&header, &CoreRequest::Ping).unwrap())
        .await
        .unwrap();
    let reply = raw.next().await.unwrap().unwrap();
    let (reply_header, body) = decode_header::<ReplyHeader>(&reply).unwrap();
    assert_eq!(reply_header, ReplyHeader::Response { id: RequestId(1) });
    let pong: CoreResponse = postcard::from_bytes(body).unwrap();
    assert_eq!(pong, CoreResponse::Pong);
    assert_eq!(callers.examined(), vec![std::process::id()]);
    assert!(callers.keys().is_empty());
    daemon.stop().await.unwrap();
}

#[tokio::test]
async fn session_key_names_the_caller_when_its_process_proves_nothing() {
    let callers = RecordedCallers::new(Evidence::None, Some(SessionId(7)));
    let daemon = daemon_identifying(callers.clone()).await;
    let key = SessionKey("feed".to_owned());
    let mut client = Client::connect_unix_as(&daemon.socket, Some(key.clone()))
        .await
        .unwrap();
    ping(&mut client).await;
    assert_eq!(callers.examined(), vec![std::process::id()]);
    assert_eq!(callers.keys(), vec![key]);
    daemon.stop().await.unwrap();
}

#[tokio::test]
async fn process_evidence_outranks_the_session_key() {
    let callers = RecordedCallers::new(Evidence::Session(SessionId(7)), Some(SessionId(8)));
    let daemon = daemon_identifying(callers.clone()).await;
    let mut client = Client::connect_unix_as(&daemon.socket, Some(SessionKey("feed".to_owned())))
        .await
        .unwrap();
    ping(&mut client).await;
    assert!(callers.keys().is_empty());
    daemon.stop().await.unwrap();
}

#[tokio::test]
async fn unknown_session_key_gets_every_request_refused() {
    let callers = RecordedCallers::new(Evidence::None, None);
    let daemon = daemon_identifying(callers).await;
    let mut client = Client::connect_unix_as(&daemon.socket, Some(SessionKey("stale".to_owned())))
        .await
        .unwrap();
    assert_eq!(
        refusals(&mut client).await,
        vec!["the session key matches no listed session"; 2]
    );
    daemon.stop().await.unwrap();
}

#[tokio::test]
async fn unproven_caller_without_a_key_gets_every_request_refused() {
    let reason = "process 4242 ended before mango could identify the caller";
    let callers = RecordedCallers::new(Evidence::Unproven(reason.to_owned()), None);
    let daemon = daemon_identifying(callers).await;
    let mut client = Client::connect_unix(&daemon.socket).await.unwrap();
    assert_eq!(refusals(&mut client).await, vec![reason; 2]);
    daemon.stop().await.unwrap();
}
