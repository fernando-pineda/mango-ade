use std::sync::Arc;

use mango_client::ClientError;
use mango_protocol::session::{Session, SessionEvent, SessionId, SessionRequest, SplitDirection};
use serde::Serialize;
use tokio::task::JoinHandle;

use crate::config::PlaceId;
use crate::place::{Backoff, Connector, wait_retry};

pub type PublishSplit = Arc<dyn Fn(&Split) + Send + Sync>;
pub type PublishBrowserOpened = Arc<dyn Fn(&BrowserOpened) + Send + Sync>;
pub type PublishMobileViewing = Arc<dyn Fn(SessionId, bool) + Send + Sync>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Split {
    pub place: PlaceId,
    pub origin: u64,
    pub session: u64,
    pub edge: Edge,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BrowserOpened {
    pub place: PlaceId,
    pub session: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Edge {
    Right,
    Down,
}

pub fn start(
    place: PlaceId,
    connector: Connector,
    publish: PublishSplit,
    publish_browser_opened: PublishBrowserOpened,
    publish_mobile_viewing: PublishMobileViewing,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut last_reason = String::new();
        let mut backoff = Backoff::default();
        let mut foreground = connector.foreground();
        let mut reconnect = connector.reconnects();
        loop {
            if !*foreground.borrow() {
                if foreground.wait_for(|active| *active).await.is_err() {
                    break;
                }
                backoff.reset();
            }
            let reason = follow(
                place.clone(),
                &connector,
                &publish,
                &publish_browser_opened,
                &publish_mobile_viewing,
                &mut backoff,
            )
            .await
            .to_string();
            if reason != last_reason {
                eprintln!("layout events from {place:?} stopped: {reason}");
                last_reason = reason;
            }
            if !wait_retry(&mut backoff, &mut foreground, &mut reconnect).await {
                break;
            }
        }
    })
}

async fn follow(
    place: PlaceId,
    connector: &Connector,
    publish: &PublishSplit,
    publish_browser_opened: &PublishBrowserOpened,
    publish_mobile_viewing: &PublishMobileViewing,
    backoff: &mut Backoff,
) -> ClientError {
    let mut client = match connector.connect().await {
        Ok(client) => client,
        Err(error) => return error,
    };
    let mut events = match client
        .request_stream::<Session>(SessionRequest::Watch)
        .await
    {
        Ok((_, events)) => events,
        Err(error) => return error,
    };
    backoff.reset();
    loop {
        match events.next().await {
            Some(Ok(SessionEvent::Split {
                origin,
                session,
                direction,
            })) => publish(&Split {
                place: place.clone(),
                origin: origin.0,
                session: session.0,
                edge: match direction {
                    SplitDirection::Right => Edge::Right,
                    SplitDirection::Down => Edge::Down,
                },
            }),
            Some(Ok(SessionEvent::MobileViewing { session, viewing })) => {
                publish_mobile_viewing(session, viewing);
            }
            Some(Ok(SessionEvent::BrowserOpened { session })) => {
                publish_browser_opened(&BrowserOpened {
                    place: place.clone(),
                    session: session.0,
                });
            }
            Some(Ok(_)) => return ClientError::UnexpectedFrame,
            Some(Err(error)) => return error,
            None => return ClientError::Closed,
        }
    }
}
