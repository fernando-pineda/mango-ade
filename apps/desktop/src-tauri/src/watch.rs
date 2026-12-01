use std::sync::Arc;

use mango_client::ClientError;
use mango_protocol::session::{Session, SessionEvent, SessionId, SessionRequest, SplitDirection};
use serde::Serialize;
use tokio::task::JoinHandle;

use crate::config::PlaceId;
use crate::place::{Connector, RETRY};

pub type PublishSplit = Arc<dyn Fn(&Split) + Send + Sync>;
pub type PublishMobileViewing = Arc<dyn Fn(SessionId, bool) + Send + Sync>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Split {
    pub place: PlaceId,
    pub origin: u64,
    pub session: u64,
    pub edge: Edge,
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
    publish_mobile_viewing: PublishMobileViewing,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut last_reason = String::new();
        loop {
            let reason = follow(place, &connector, &publish, &publish_mobile_viewing)
                .await
                .to_string();
            if reason != last_reason {
                eprintln!("layout events from {place:?} stopped: {reason}");
                last_reason = reason;
            }
            tokio::time::sleep(RETRY).await;
        }
    })
}

async fn follow(
    place: PlaceId,
    connector: &Connector,
    publish: &PublishSplit,
    publish_mobile_viewing: &PublishMobileViewing,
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
    loop {
        match events.next().await {
            Some(Ok(SessionEvent::Split {
                origin,
                session,
                direction,
            })) => publish(&Split {
                place,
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
            Some(Ok(_)) => return ClientError::UnexpectedFrame,
            Some(Err(error)) => return error,
            None => return ClientError::Closed,
        }
    }
}
