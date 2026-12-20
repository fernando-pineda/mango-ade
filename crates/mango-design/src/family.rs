use std::collections::BTreeMap;

use mango_protocol::{Family, FamilyId, bytes_or_base64};
use serde::{Deserialize, Serialize};

pub enum Design {}

impl Family for Design {
    const ID: FamilyId = FamilyId::DESIGN;
    const VERSION: u16 = 3;
    type Request = DesignRequest;
    type Response = DesignResponse;
    type Event = DesignEvent;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub struct JourneyId(pub u64);

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Platform {
    #[default]
    DesktopWeb,
    Mobile,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    Light,
    Dark,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NodeKind {
    #[default]
    Screen,
    Decision,
    Text,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tone {
    #[default]
    Neutral,
    Error,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Provenance {
    pub source_revision: Option<String>,
    pub device: Option<String>,
    pub runtime: Option<String>,
    pub locale: Option<String>,
    pub capture_date: Option<String>,
    pub fixture: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetInfo {
    pub id: String,
    pub mime: String,
    pub width: u32,
    pub height: u32,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Variant {
    pub asset_id: String,
    pub mime: String,
    pub width: u32,
    pub height: u32,
    pub sha256: String,
    #[serde(default)]
    pub provenance: Option<Provenance>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Variants {
    pub light: Option<Variant>,
    pub dark: Option<Variant>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Screen {
    pub title: String,
    #[serde(default)]
    pub platform: Option<Platform>,
    #[serde(default)]
    pub historical: bool,
    #[serde(default)]
    pub version_label: Option<String>,
    pub variants: Variants,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JourneyNode {
    pub id: String,
    pub kind: NodeKind,
    pub title: String,
    #[serde(default)]
    pub subtitle: Option<String>,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub state: Option<String>,
    #[serde(default)]
    pub screen: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JourneyEdge {
    pub from: String,
    pub to: String,
    pub points: Vec<[f64; 2]>,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub label_at: Option<[f64; 2]>,
    #[serde(default)]
    pub tone: Tone,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Graph {
    pub width: f64,
    pub height: f64,
    pub nodes: Vec<JourneyNode>,
    pub edges: Vec<JourneyEdge>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Branch {
    pub id: String,
    pub from: String,
    pub title: String,
    pub action: String,
    #[serde(default)]
    pub hotspot: Option<[f64; 4]>,
    pub bounds: Rect,
    pub nodes: Vec<JourneyNode>,
    pub edges: Vec<JourneyEdge>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Journey {
    pub id: JourneyId,
    pub title: String,
    pub subtitle: Option<String>,
    pub platform: Platform,
    pub author_bot_id: Option<u64>,
    pub author_place: Option<String>,
    pub screens: BTreeMap<String, Screen>,
    pub graph: Graph,
    pub branches: Vec<Branch>,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JourneySummary {
    pub id: JourneyId,
    pub title: String,
    pub subtitle: Option<String>,
    pub platform: Platform,
    pub author_bot_id: Option<u64>,
    pub author_place: Option<String>,
    pub screen_count: u32,
    pub open_comments: u32,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct VariantSpecs {
    pub light: Option<VariantSpec>,
    pub dark: Option<VariantSpec>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VariantSpec {
    pub asset: String,
    #[serde(default)]
    pub provenance: Option<Provenance>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenSpec {
    pub title: String,
    #[serde(default)]
    pub platform: Option<Platform>,
    #[serde(default)]
    pub historical: bool,
    #[serde(default)]
    pub version_label: Option<String>,
    pub variants: VariantSpecs,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeSpec {
    pub id: String,
    #[serde(default)]
    pub kind: NodeKind,
    pub title: String,
    #[serde(default)]
    pub subtitle: Option<String>,
    #[serde(default)]
    pub x: Option<f64>,
    #[serde(default)]
    pub y: Option<f64>,
    #[serde(default)]
    pub width: Option<f64>,
    #[serde(default)]
    pub height: Option<f64>,
    #[serde(default)]
    pub state: Option<String>,
    #[serde(default)]
    pub screen: Option<String>,
    #[serde(default)]
    pub next_label: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeSpec {
    pub from: String,
    pub to: String,
    #[serde(default)]
    pub points: Option<Vec<[f64; 2]>>,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub label_at: Option<[f64; 2]>,
    #[serde(default)]
    pub tone: Tone,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BranchSpec {
    pub id: String,
    pub from: String,
    pub title: String,
    pub action: String,
    #[serde(default)]
    pub hotspot: Option<[f64; 4]>,
    #[serde(default)]
    pub bounds: Option<Rect>,
    pub nodes: Vec<NodeSpec>,
    #[serde(default)]
    pub edges: Option<Vec<EdgeSpec>>,
    #[serde(default)]
    pub cols: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JourneySpec {
    pub title: String,
    #[serde(default)]
    pub subtitle: Option<String>,
    #[serde(default)]
    pub platform: Option<Platform>,
    #[serde(default)]
    pub author_bot_id: Option<u64>,
    #[serde(default)]
    pub author_place: Option<String>,
    #[serde(default)]
    pub screens: BTreeMap<String, ScreenSpec>,
    pub nodes: Vec<NodeSpec>,
    #[serde(default)]
    pub edges: Option<Vec<EdgeSpec>>,
    #[serde(default)]
    pub branches: Vec<BranchSpec>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct JourneyPatch {
    pub title: Option<String>,
    pub subtitle: Option<String>,
    pub platform: Option<Platform>,
    pub author_bot_id: Option<u64>,
    pub author_place: Option<String>,
    pub screens: Option<BTreeMap<String, ScreenSpec>>,
    pub remove_screens: Vec<String>,
    pub nodes: Option<Vec<NodeSpec>>,
    pub edges: Option<Vec<EdgeSpec>>,
    pub branches: Option<Vec<BranchSpec>>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CommentAuthor {
    #[default]
    Owner,
    Agent,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CommentStatus {
    #[default]
    Open,
    Resolved,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pin {
    pub node_id: String,
    pub x_pct: f64,
    pub y_pct: f64,
    pub theme: Theme,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommentReply {
    pub id: u64,
    pub author: CommentAuthor,
    pub author_bot_id: Option<u64>,
    pub body: String,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignComment {
    pub id: u64,
    pub journey_id: JourneyId,
    pub number: u32,
    pub target_node_ids: Vec<String>,
    pub pin: Option<Pin>,
    #[serde(default)]
    pub theme: Option<Theme>,
    pub author: CommentAuthor,
    pub author_bot_id: Option<u64>,
    pub body: String,
    pub status: CommentStatus,
    pub replies: Vec<CommentReply>,
    pub delivered_at_ms: Option<u64>,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewComment {
    pub target_node_ids: Vec<String>,
    #[serde(default)]
    pub pin: Option<Pin>,
    #[serde(default)]
    pub theme: Option<Theme>,
    #[serde(default)]
    pub author: CommentAuthor,
    #[serde(default)]
    pub author_bot_id: Option<u64>,
    pub body: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssetData {
    pub asset: AssetInfo,
    #[serde(with = "bytes_or_base64")]
    pub bytes: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DesignRequest {
    ListJourneys,
    GetJourney(JourneyId),
    CreateJourney(JourneySpec),
    UpdateJourney {
        journey: JourneyId,
        patch: JourneyPatch,
    },
    DeleteJourney(JourneyId),
    PutAsset {
        #[serde(with = "bytes_or_base64")]
        bytes: Vec<u8>,
    },
    GetAsset {
        journey: JourneyId,
        asset: String,
    },
    ListComments(JourneyId),
    AddComment {
        journey: JourneyId,
        comment: NewComment,
    },
    ReplyComment {
        journey: JourneyId,
        comment: u64,
        author: CommentAuthor,
        author_bot_id: Option<u64>,
        body: String,
    },
    ResolveComment {
        journey: JourneyId,
        comment: u64,
        resolved: bool,
    },
    DeleteComment {
        journey: JourneyId,
        comment: u64,
    },
    MarkDelivered {
        journey: JourneyId,
        comment: u64,
    },
    Watch(Option<JourneyId>),
}

impl DesignRequest {
    pub fn claimed_bot(&self) -> Option<u64> {
        match self {
            Self::CreateJourney(spec) => spec.author_bot_id,
            Self::UpdateJourney { patch, .. } => patch.author_bot_id,
            Self::AddComment { comment, .. } => comment.author_bot_id,
            Self::ReplyComment { author_bot_id, .. } => *author_bot_id,
            _ => None,
        }
    }

    pub fn claims_owner(&self) -> bool {
        match self {
            Self::AddComment { comment, .. } => comment.author == CommentAuthor::Owner,
            Self::ReplyComment { author, .. } => *author == CommentAuthor::Owner,
            Self::DeleteComment { .. } | Self::MarkDelivered { .. } => true,
            _ => false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DesignResponse {
    Journeys(Vec<JourneySummary>),
    Journey(Journey),
    Asset(AssetInfo),
    AssetData(AssetData),
    Comments(Vec<DesignComment>),
    Comment(DesignComment),
    Done,
    Error(DesignError),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DesignEvent {
    JourneyCreated(JourneySummary),
    JourneyUpdated(JourneySummary),
    JourneyDeleted(JourneyId),
    CommentAdded(DesignComment),
    CommentUpdated(DesignComment),
    CommentResolved(DesignComment),
    CommentDeleted { journey: JourneyId, comment: u64 },
    Resync,
}

impl DesignEvent {
    pub fn journey(&self) -> Option<JourneyId> {
        match self {
            Self::JourneyCreated(summary) | Self::JourneyUpdated(summary) => Some(summary.id),
            Self::CommentAdded(comment)
            | Self::CommentUpdated(comment)
            | Self::CommentResolved(comment) => Some(comment.journey_id),
            Self::JourneyDeleted(journey) | Self::CommentDeleted { journey, .. } => Some(*journey),
            Self::Resync => None,
        }
    }

    pub fn concerns(&self, watched: Option<JourneyId>) -> bool {
        matches!(
            self,
            Self::JourneyCreated(_)
                | Self::JourneyUpdated(_)
                | Self::JourneyDeleted(_)
                | Self::Resync
        ) || watched.is_some_and(|watched| self.journey() == Some(watched))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, thiserror::Error)]
#[serde(rename_all = "snake_case")]
pub enum DesignError {
    #[error("no journey {}", .0.0)]
    UnknownJourney(JourneyId),
    #[error("no comment {0} on this journey")]
    UnknownComment(u64),
    #[error("no asset {0:?} in this journey")]
    UnknownAsset(String),
    #[error("{0}")]
    Invalid(String),
    #[error("{0}")]
    Limit(String),
    #[error("design storage failed: {0}")]
    Storage(String),
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec() -> JourneySpec {
        JourneySpec {
            title: "Sign in".to_owned(),
            subtitle: None,
            platform: None,
            author_bot_id: None,
            author_place: None,
            screens: BTreeMap::new(),
            nodes: Vec::new(),
            edges: None,
            branches: Vec::new(),
        }
    }

    #[test]
    fn the_design_family_is_twelve_at_version_three() {
        assert_eq!(FamilyId::DESIGN, FamilyId(12));
        assert_eq!(Design::ID, FamilyId::DESIGN);
        assert_eq!(Design::VERSION, 3);
    }

    #[test]
    fn requests_round_trip_on_the_wire_and_in_json() {
        let journey = JourneyId(1);
        let requests = [
            DesignRequest::ListJourneys,
            DesignRequest::GetJourney(journey),
            DesignRequest::CreateJourney(spec()),
            DesignRequest::UpdateJourney {
                journey,
                patch: JourneyPatch::default(),
            },
            DesignRequest::DeleteJourney(journey),
            DesignRequest::PutAsset { bytes: vec![1] },
            DesignRequest::GetAsset {
                journey,
                asset: "ab".to_owned(),
            },
            DesignRequest::ListComments(journey),
            DesignRequest::AddComment {
                journey,
                comment: NewComment {
                    target_node_ids: vec!["a".to_owned()],
                    pin: Some(Pin {
                        node_id: "a".to_owned(),
                        x_pct: 10.0,
                        y_pct: 20.0,
                        theme: Theme::Dark,
                    }),
                    theme: Some(Theme::Dark),
                    author: CommentAuthor::Owner,
                    author_bot_id: None,
                    body: "b".to_owned(),
                },
            },
            DesignRequest::ReplyComment {
                journey,
                comment: 1,
                author: CommentAuthor::Agent,
                author_bot_id: Some(7),
                body: "done".to_owned(),
            },
            DesignRequest::ResolveComment {
                journey,
                comment: 1,
                resolved: true,
            },
            DesignRequest::DeleteComment {
                journey,
                comment: 1,
            },
            DesignRequest::MarkDelivered {
                journey,
                comment: 1,
            },
            DesignRequest::Watch(None),
        ];
        for (expected, request) in requests.iter().enumerate() {
            let encoded = postcard::to_allocvec(request).unwrap();
            assert_eq!(usize::from(encoded[0]), expected, "{request:?}");
            assert_eq!(
                &postcard::from_bytes::<DesignRequest>(&encoded).unwrap(),
                request
            );
            let json = serde_json::to_string(request).unwrap();
            assert_eq!(
                &serde_json::from_str::<DesignRequest>(&json).unwrap(),
                request
            );
        }
    }

    #[test]
    fn concise_json_specs_need_only_ids_titles_and_assets() {
        let parsed: DesignRequest = serde_json::from_value(serde_json::json!({
            "create_journey": {
                "title": "Sign in",
                "platform": "mobile",
                "screens": { "welcome": { "title": "Welcome", "variants": { "light": { "asset": "ab" } } } },
                "nodes": [{ "id": "welcome", "title": "Welcome", "screen": "welcome", "nextLabel": "Continue" }],
            }
        }))
        .unwrap();
        let DesignRequest::CreateJourney(spec) = parsed else {
            panic!("not a create");
        };
        assert_eq!(spec.platform, Some(Platform::Mobile));
        assert_eq!(spec.nodes[0].kind, NodeKind::Screen);
        assert_eq!(spec.nodes[0].next_label.as_deref(), Some("Continue"));
        assert!(spec.screens["welcome"].variants.dark.is_none());
    }

    #[test]
    fn asset_bytes_are_base64_in_json_and_raw_on_the_wire() {
        let request = DesignRequest::PutAsset {
            bytes: vec![1, 2, 3],
        };
        let json = serde_json::to_value(&request).unwrap();
        assert_eq!(json["put_asset"]["bytes"], "AQID");
        assert!(
            postcard::to_allocvec(&request)
                .unwrap()
                .ends_with(&[3, 1, 2, 3])
        );
    }

    #[test]
    fn only_the_owner_may_speak_as_the_owner() {
        let journey = JourneyId(1);
        let reply = |author| DesignRequest::ReplyComment {
            journey,
            comment: 1,
            author,
            author_bot_id: None,
            body: String::new(),
        };
        assert!(reply(CommentAuthor::Owner).claims_owner());
        assert!(!reply(CommentAuthor::Agent).claims_owner());
        assert!(
            DesignRequest::DeleteComment {
                journey,
                comment: 1
            }
            .claims_owner()
        );
        assert!(!DesignRequest::ListJourneys.claims_owner());
    }

    #[test]
    fn watchers_get_list_events_and_their_journey_comments_only() {
        let summary = JourneySummary {
            id: JourneyId(3),
            title: String::new(),
            subtitle: None,
            platform: Platform::Mobile,
            author_bot_id: None,
            author_place: None,
            screen_count: 0,
            open_comments: 0,
            created_at_ms: 0,
            updated_at_ms: 0,
        };
        assert!(DesignEvent::JourneyUpdated(summary).concerns(None));
        let deleted = DesignEvent::CommentDeleted {
            journey: JourneyId(3),
            comment: 1,
        };
        assert!(deleted.concerns(Some(JourneyId(3))));
        assert!(!deleted.concerns(Some(JourneyId(4))));
        assert!(!deleted.concerns(None));
    }
}
