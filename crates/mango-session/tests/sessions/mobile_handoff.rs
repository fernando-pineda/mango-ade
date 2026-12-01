use mango_protocol::session::{Session, SessionEvent, SessionRequest, SessionResponse};

use crate::support::{Host, attach, attach_mobile, next_event, output_until};

#[tokio::test]
async fn mobile_attach_sets_presence_preserves_pty_size_and_clears_on_drop() {
    let mut host = Host::start().await;
    let info = host.create(None, "agent", "exec sh").await;
    assert!(!info.mobile_viewing);

    let mut watcher = host.client().await;
    let (response, mut watch_events) = watcher
        .request_stream::<Session>(SessionRequest::Watch)
        .await
        .unwrap();
    assert_eq!(response, SessionResponse::Accepted);

    {
        let mut mobile = host.client().await;
        let (mobile_snapshot, mut mobile_events) =
            attach_mobile(&mut mobile, info.id, 44, 30).await;
        assert_eq!((mobile_snapshot.cols, mobile_snapshot.rows), (44, 30));
        assert_eq!(
            next_event(&mut watch_events).await,
            SessionEvent::MobileViewing {
                session: info.id,
                viewing: true,
            }
        );
        assert!(host.list().await[0].mobile_viewing);

        let mut desktop = host.client().await;
        let (desktop_snapshot, mut desktop_events) = attach(&mut desktop, info.id, 120, 40).await;
        assert_eq!((desktop_snapshot.cols, desktop_snapshot.rows), (44, 30));

        host.input(info.id, b"stty size\n").await;
        output_until(&mut mobile_events, b"30 44").await;
        output_until(&mut desktop_events, b"30 44").await;
    }

    assert_eq!(
        next_event(&mut watch_events).await,
        SessionEvent::MobileViewing {
            session: info.id,
            viewing: false,
        }
    );
    assert!(!host.list().await[0].mobile_viewing);
}

#[tokio::test]
async fn desktop_takeover_detaches_mobile_clears_presence_and_resizes_pty() {
    let mut host = Host::start().await;
    let info = host.create(None, "agent", "exec sh").await;

    let mut watcher = host.client().await;
    let (_, mut watch_events) = watcher
        .request_stream::<Session>(SessionRequest::Watch)
        .await
        .unwrap();

    let mut mobile = host.client().await;
    let (_, mut mobile_events) = attach_mobile(&mut mobile, info.id, 44, 30).await;
    assert_eq!(
        next_event(&mut watch_events).await,
        SessionEvent::MobileViewing {
            session: info.id,
            viewing: true,
        }
    );

    let mut desktop = host.client().await;
    let (_, mut desktop_events) = attach(&mut desktop, info.id, 120, 40).await;

    let mut controller = host.client().await;
    let response = controller
        .request::<Session>(SessionRequest::Takeover {
            session: info.id,
            cols: 120,
            rows: 40,
        })
        .await
        .unwrap();
    assert_eq!(response, SessionResponse::Accepted);

    assert!(!host.list().await[0].mobile_viewing);
    assert_eq!(
        next_event(&mut watch_events).await,
        SessionEvent::MobileViewing {
            session: info.id,
            viewing: false,
        }
    );

    loop {
        match next_event(&mut mobile_events).await {
            SessionEvent::Output { .. } => {}
            SessionEvent::TakenOver { session } => {
                assert_eq!(session, info.id);
                break;
            }
            other => panic!("unexpected mobile event: {other:?}"),
        }
    }

    host.input(info.id, b"stty size\n").await;
    output_until(&mut desktop_events, b"40 120").await;
}

#[tokio::test]
async fn multiple_mobile_viewers_clear_presence_only_when_last_leaves() {
    let mut host = Host::start().await;
    let info = host.create(None, "agent", "exec cat").await;

    let mut watcher = host.client().await;
    let (_, mut watch_events) = watcher
        .request_stream::<Session>(SessionRequest::Watch)
        .await
        .unwrap();

    {
        let mut second = host.client().await;
        {
            let mut first = host.client().await;
            let _first_events = attach_mobile(&mut first, info.id, 44, 30).await;
            assert_eq!(
                next_event(&mut watch_events).await,
                SessionEvent::MobileViewing {
                    session: info.id,
                    viewing: true,
                }
            );

            let _second_events = attach_mobile(&mut second, info.id, 44, 30).await;
            assert!(host.list().await[0].mobile_viewing);
        }
        tokio::time::sleep(std::time::Duration::from_millis(80)).await;
        assert!(host.list().await[0].mobile_viewing);
    }
    assert_eq!(
        next_event(&mut watch_events).await,
        SessionEvent::MobileViewing {
            session: info.id,
            viewing: false,
        }
    );
    assert!(!host.list().await[0].mobile_viewing);
}
