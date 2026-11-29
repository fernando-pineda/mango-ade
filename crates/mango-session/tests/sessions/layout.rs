use mango_protocol::session::{
    Session, SessionError, SessionEvent, SessionId, SessionRequest, SessionResponse, SplitDirection,
};

use crate::support::{Host, next_event};

#[tokio::test]
async fn layout_requests_reach_every_watcher() {
    let mut host = Host::start().await;
    let origin = host.create(None, "agent", "exec cat").await;
    let worker = host.create(Some(origin.id), "worker", "exec cat").await;
    let mut first = host.client().await;
    let mut second = host.client().await;
    let (response, mut first_events) = first
        .request_stream::<Session>(SessionRequest::Watch)
        .await
        .unwrap();
    assert_eq!(response, SessionResponse::Accepted);
    let (_, mut second_events) = second
        .request_stream::<Session>(SessionRequest::Watch)
        .await
        .unwrap();

    let mut client = host.client().await;
    let response = client
        .request::<Session>(SessionRequest::Layout {
            origin: origin.id,
            session: worker.id,
            direction: SplitDirection::Down,
        })
        .await
        .unwrap();

    assert_eq!(response, SessionResponse::Accepted);
    let expected = SessionEvent::Split {
        origin: origin.id,
        session: worker.id,
        direction: SplitDirection::Down,
    };
    assert_eq!(next_event(&mut first_events).await, expected);
    assert_eq!(next_event(&mut second_events).await, expected);
}

#[tokio::test]
async fn layout_names_only_live_sessions() {
    let mut host = Host::start().await;
    let origin = host.create(None, "agent", "exec cat").await;
    let mut client = host.client().await;
    let missing = SessionId(origin.id.0 + 100);

    let response = client
        .request::<Session>(SessionRequest::Layout {
            origin: origin.id,
            session: missing,
            direction: SplitDirection::Right,
        })
        .await
        .unwrap();

    assert_eq!(
        response,
        SessionResponse::Error(SessionError::NotFound(missing))
    );
}
