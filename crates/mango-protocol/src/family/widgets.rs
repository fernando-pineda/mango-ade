use serde::{Deserialize, Serialize};

use super::bots::BotId;
use super::{Family, FamilyId};

pub enum Widgets {}

impl Family for Widgets {
    const ID: FamilyId = FamilyId::WIDGETS;
    const VERSION: u16 = 1;
    type Request = WidgetsRequest;
    type Response = WidgetsResponse;
    type Event = WidgetsEvent;
}

pub const MAX_SLUG_LENGTH: usize = 48;
pub const MAX_WIDGETS: usize = 100;
pub const MAX_SPEC_BYTES: usize = 64 * 1024;
pub const MAX_VALUE_BYTES: usize = 256 * 1024;
pub const MAX_NODES: usize = 200;
pub const MAX_DEPTH: usize = 12;
pub const MIN_REFRESH_SECS: u64 = 60;

pub fn is_slug(slug: &str) -> bool {
    !slug.is_empty()
        && slug.len() <= MAX_SLUG_LENGTH
        && slug.split('-').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
        })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WidgetSize {
    Small,
    Medium,
    Large,
}

impl WidgetSize {
    pub const ALL: [Self; 3] = [Self::Small, Self::Medium, Self::Large];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Small => "small",
            Self::Medium => "medium",
            Self::Large => "large",
        }
    }

    pub fn parse(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|size| size.as_str() == name)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RefreshStatus {
    pub last_refresh_ms: Option<u64>,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Widget {
    pub slug: String,
    pub spec: String,
    pub created_by_bot: Option<BotId>,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
    pub revision: u64,
    pub refresh: RefreshStatus,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum WidgetsRequest {
    List,
    Get {
        slug: String,
    },
    Create {
        slug: String,
        spec: String,
        created_by_bot: Option<BotId>,
    },
    Update {
        slug: String,
        patch: String,
    },
    Delete {
        slug: String,
    },
    SetData {
        slug: String,
        data: String,
        merge: bool,
    },
    ApplyAction {
        slug: String,
        action: String,
    },
    Refresh {
        slug: String,
    },
    Watch,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum WidgetsResponse {
    Widgets(Vec<Widget>),
    Widget(Widget),
    Deleted,
    Watching,
    Error(WidgetsError),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum WidgetsEvent {
    Created(Widget),
    Updated(Widget),
    DataChanged(Widget),
    Deleted { slug: String },
    Resync,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, thiserror::Error)]
pub enum WidgetsError {
    #[error("no widget named {0:?}")]
    UnknownWidget(String),
    #[error("a widget named {0:?} already exists")]
    WidgetExists(String),
    #[error("invalid widget slug {0:?}: use 1 to 48 lowercase letters, digits and single hyphens")]
    InvalidSlug(String),
    #[error("{0}")]
    Invalid(String),
    #[error("{0}")]
    TooLarge(String),
    #[error("widget storage failed: {0}")]
    Storage(String),
    #[error("widget refresh failed: {0}")]
    Refresh(String),
}

#[cfg(test)]
mod tests {
    use super::*;

    fn widget() -> Widget {
        Widget {
            slug: "scoreboard".to_owned(),
            spec: "{\"title\":\"Score\"}".to_owned(),
            created_by_bot: Some(BotId(7)),
            created_at_ms: 1,
            updated_at_ms: 2,
            revision: 3,
            refresh: RefreshStatus {
                last_refresh_ms: Some(4),
                last_error: Some("timeout".to_owned()),
            },
        }
    }

    fn round_trip<T: Serialize + serde::de::DeserializeOwned + PartialEq + std::fmt::Debug>(
        value: &T,
    ) {
        let bytes = postcard::to_allocvec(value).unwrap();
        assert_eq!(&postcard::from_bytes::<T>(&bytes).unwrap(), value);
    }

    #[test]
    fn widgets_requests_responses_and_events_round_trip_postcard() {
        for request in [
            WidgetsRequest::List,
            WidgetsRequest::Get {
                slug: "a".to_owned(),
            },
            WidgetsRequest::Create {
                slug: "a".to_owned(),
                spec: "{}".to_owned(),
                created_by_bot: Some(BotId(3)),
            },
            WidgetsRequest::Update {
                slug: "a".to_owned(),
                patch: "{\"title\":\"B\"}".to_owned(),
            },
            WidgetsRequest::Delete {
                slug: "a".to_owned(),
            },
            WidgetsRequest::SetData {
                slug: "a".to_owned(),
                data: "{\"n\":1}".to_owned(),
                merge: true,
            },
            WidgetsRequest::ApplyAction {
                slug: "a".to_owned(),
                action: "{\"type\":\"refresh\"}".to_owned(),
            },
            WidgetsRequest::Refresh {
                slug: "a".to_owned(),
            },
            WidgetsRequest::Watch,
        ] {
            round_trip(&request);
        }
        for response in [
            WidgetsResponse::Widgets(vec![widget()]),
            WidgetsResponse::Widget(widget()),
            WidgetsResponse::Deleted,
            WidgetsResponse::Watching,
            WidgetsResponse::Error(WidgetsError::UnknownWidget("x".to_owned())),
            WidgetsResponse::Error(WidgetsError::Refresh("502".to_owned())),
        ] {
            round_trip(&response);
        }
        for event in [
            WidgetsEvent::Created(widget()),
            WidgetsEvent::Updated(widget()),
            WidgetsEvent::DataChanged(widget()),
            WidgetsEvent::Deleted {
                slug: "a".to_owned(),
            },
            WidgetsEvent::Resync,
        ] {
            round_trip(&event);
        }
    }

    #[test]
    fn widgets_wire_tags_stay_stable() {
        assert_eq!(FamilyId::WIDGETS, FamilyId(13));
        assert_eq!(Widgets::VERSION, 1);
        assert_eq!(postcard::to_allocvec(&WidgetsRequest::List).unwrap(), [0]);
        assert_eq!(postcard::to_allocvec(&WidgetsRequest::Watch).unwrap(), [8]);
        assert_eq!(
            postcard::to_allocvec(&WidgetsResponse::Watching).unwrap(),
            [3]
        );
        assert_eq!(postcard::to_allocvec(&WidgetsEvent::Resync).unwrap(), [4]);
    }

    #[test]
    fn widget_sizes_parse_their_names() {
        for size in WidgetSize::ALL {
            assert_eq!(WidgetSize::parse(size.as_str()), Some(size));
        }
        assert_eq!(WidgetSize::parse("huge"), None);
    }
}
