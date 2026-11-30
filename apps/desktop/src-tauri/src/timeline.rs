use mango_protocol::bus::{Bus, BusError, BusRequest, BusResponse, Message};
use mango_protocol::session::{
    Session, SessionError, SessionId, SessionRequest, SessionResponse, TimelineEntry, TimelineEvent,
};
use serde::Serialize;

use crate::place::{CommandError, Connector, SessionState, describe};

pub const TIMELINE_LAST: u32 = 500;

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineEntryDto {
    pub at_ms: u64,
    #[serde(flatten)]
    pub event: TimelineEventDto,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TimelineEventDto {
    Message {
        from: Option<u64>,
        to: u64,
        text: String,
    },
    Status {
        state: SessionState,
        text: Option<String>,
    },
    Computer {
        action: String,
    },
    Secret {
        name: String,
    },
}

impl From<TimelineEntry> for TimelineEntryDto {
    fn from(entry: TimelineEntry) -> Self {
        let event = match entry.event {
            TimelineEvent::Status(status) => TimelineEventDto::Status {
                state: SessionState::from(status.state),
                text: status.text,
            },
            TimelineEvent::Computer(action) => TimelineEventDto::Computer { action },
            TimelineEvent::Secret(name) => TimelineEventDto::Secret { name },
        };
        Self {
            at_ms: entry.at_ms,
            event,
        }
    }
}

impl From<Message> for TimelineEntryDto {
    fn from(message: Message) -> Self {
        Self {
            at_ms: message.sent_at_ms,
            event: TimelineEventDto::Message {
                from: message.from.map(|from| from.0),
                to: message.to.0,
                text: message.text,
            },
        }
    }
}

pub async fn timeline(
    connector: &Connector,
    session: SessionId,
) -> Result<Vec<TimelineEntryDto>, CommandError> {
    let mut client = connector.connect().await?;
    let recorded = match client
        .request::<Session>(SessionRequest::Timeline {
            session,
            last: TIMELINE_LAST,
        })
        .await?
    {
        SessionResponse::Timeline(entries) => entries,
        SessionResponse::Error(SessionError::NotFound(id)) => {
            return Err(CommandError::NotFound(id));
        }
        SessionResponse::Error(error) => return Err(CommandError::Refused(describe(&error))),
        _ => return Err(CommandError::Unexpected),
    };
    let messages = match client
        .request::<Bus>(BusRequest::History {
            session,
            last: TIMELINE_LAST,
        })
        .await?
    {
        BusResponse::Messages(messages) => messages,
        BusResponse::Error(BusError::UnknownSession(id)) => return Err(CommandError::NotFound(id)),
        BusResponse::Error(BusError::TooLarge) => {
            return Err(CommandError::Refused(
                "the message history is too large".to_owned(),
            ));
        }
        BusResponse::Error(BusError::Storage) => {
            return Err(CommandError::Refused(
                "the daemon could not read the messages".to_owned(),
            ));
        }
        BusResponse::Sent(_) => return Err(CommandError::Unexpected),
    };
    let mut entries: Vec<TimelineEntryDto> = recorded
        .into_iter()
        .map(TimelineEntryDto::from)
        .chain(messages.into_iter().map(TimelineEntryDto::from))
        .collect();
    entries.sort_by_key(|entry| entry.at_ms);
    let keep_from = entries.len().saturating_sub(TIMELINE_LAST as usize);
    Ok(entries.split_off(keep_from))
}
