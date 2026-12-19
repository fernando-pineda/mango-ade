use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use mango_design::{
    BranchSpec, CommentAuthor, CommentStatus, Design, DesignComment, DesignRequest, DesignResponse,
    EdgeSpec, Journey, JourneyId, JourneyPatch, JourneySpec, NodeSpec, Platform, Provenance,
    ScreenSpec, VariantSpec, VariantSpecs,
};
use serde::Deserialize;
use serde_json::{Value, json};

use super::app_tools::creator;
use super::tools::{Annotations, Content, READS, Tool, WRITES, object, respond, text};
use crate::command::{CommandError, connect};

const NODES: &str = "Main-path nodes in order, left to right: {id (letter first, then letters, digits, _ or -), kind: screen|decision|text (default screen), title, subtitle?, state? (short caption under the title), screen? (key in screens, required for kind screen), nextLabel? (label of the auto edge to the next node), x?, y?, width?, height?}. Omit x/y/width/height to auto-lay out (mobile cards 200 wide, desktop-web 440, decisions 160, notes 220).";
const SCREENS: &str = "Map of screen key -> {title, light?: absolute path of the light capture, dark?: absolute path of the dark capture, platform?: desktop-web|mobile, historical?, versionLabel?, provenance?: {sourceRevision, device, runtime, locale, captureDate, fixture}}. Captures are PNG, JPEG or WebP files on this machine (at most 12 MiB each); give both themes when the product has them, one is accepted and the canvas marks the missing theme.";
const EDGES: &str = "Optional main-path edges {from, to, label?, tone?: neutral|error, points?: [[x, y], ...], labelAt?: [x, y]}. Omit to connect the main path in order; omit points to route automatically. Use tone error only for explicit failures or refusals.";
const BRANCHES: &str = "Optional collapsible branches under a main-path screen: {id, from (main screen node id), title, action (label of the pill under the screen), hotspot?: [x, y, width, height] in percent of the screenshot, nodes: [node], edges?: [edge], cols?}. Bounds and positions are computed when omitted.";
const MAX_CAPTURE_FILE: u64 = 12 * 1024 * 1024;

fn journey_schema(required: &[&str], update: bool) -> Value {
    let mut properties = json!({
        "title": { "type": "string", "minLength": 1, "maxLength": 300 },
        "subtitle": { "type": "string", "maxLength": 300 },
        "platform": { "type": "string", "enum": ["desktop-web", "mobile"] },
        "screens": { "type": "object", "additionalProperties": { "type": "object" }, "description": SCREENS },
        "nodes": { "type": "array", "items": { "type": "object" }, "description": NODES },
        "edges": { "type": "array", "items": { "type": "object" }, "description": EDGES },
        "branches": { "type": "array", "items": { "type": "object" }, "description": BRANCHES },
    });
    if update {
        properties["journey"] = json!({ "type": "integer", "minimum": 1 });
        properties["removeScreens"] = json!({ "type": "array", "items": { "type": "string" } });
    }
    object(properties, required)
}

fn journey_and(extra: Value, required: &[&str]) -> Value {
    let mut properties = json!({ "journey": { "type": "integer", "minimum": 1 } });
    if let (Some(target), Value::Object(extra)) = (properties.as_object_mut(), extra) {
        target.extend(extra);
    }
    object(properties, required)
}

pub fn tools() -> Vec<Tool> {
    vec![
        Tool {
            name: "design_list_journeys",
            description: "List the UI journeys in the owner's Mango Design tab (interactive review canvases of real screenshots) with id, title, platform, author agent, screen count and open review comments.",
            input_schema: || object(json!({}), &[]),
            annotations: READS,
            call: |arguments| Box::pin(respond(arguments, list_journeys)),
        },
        Tool {
            name: "design_get_journey",
            description: "Return one journey: screens with their light/dark captures (asset id, size, sha256), main-path nodes and edges with canvas coordinates, and branches.",
            input_schema: || journey_and(json!({}), &["journey"]),
            annotations: READS,
            call: |arguments| Box::pin(respond(arguments, get_journey)),
        },
        Tool {
            name: "design_create_journey",
            description: "Publish a UI journey to the owner's Mango Design tab from real screenshots on this machine. Give screens (local capture paths), the ordered main-path nodes and optional branches; image sizes, checksums, positions, edges and branch bounds are computed. You become the journey's author, so the owner's review comments come to you. Returns the journey with its id.",
            input_schema: || journey_schema(&["title", "screens", "nodes"], false),
            annotations: WRITES,
            call: |arguments| Box::pin(respond(arguments, create_journey)),
        },
        Tool {
            name: "design_update_journey",
            description: "Update a journey after changing the UI: new or re-captured screens (merged by key; removeScreens drops keys), and optionally the whole main path (nodes, edges) or branches. Omitted fields stay as they are; the layout is recomputed.",
            input_schema: || journey_schema(&["journey"], true),
            annotations: Annotations {
                idempotent_hint: true,
                ..WRITES
            },
            call: |arguments| Box::pin(respond(arguments, update_journey)),
        },
        Tool {
            name: "design_delete_journey",
            description: "Delete a journey, its review comments and the captures no other journey uses.",
            input_schema: || journey_and(json!({}), &["journey"]),
            annotations: Annotations {
                destructive_hint: true,
                idempotent_hint: true,
                ..WRITES
            },
            call: |arguments| Box::pin(respond(arguments, delete_journey)),
        },
        Tool {
            name: "design_list_comments",
            description: "List the owner's review comments on a journey: number, body, target frame ids (several for a bulk comment), the pin (frame id, x/y percent and theme) when it was dropped on a screenshot, the theme a bulk comment was written in, replies and status.",
            input_schema: || {
                journey_and(
                    json!({ "status": { "type": "string", "enum": ["open", "resolved", "all"], "default": "open" } }),
                    &["journey"],
                )
            },
            annotations: READS,
            call: |arguments| Box::pin(respond(arguments, list_comments)),
        },
        Tool {
            name: "design_reply_comment",
            description: "Reply to a review comment on a journey, for example to say what you changed or to ask a question.",
            input_schema: || {
                journey_and(
                    json!({
                        "comment": { "type": "integer", "minimum": 1 },
                        "body": { "type": "string", "minLength": 1, "maxLength": 8000 },
                    }),
                    &["journey", "comment", "body"],
                )
            },
            annotations: WRITES,
            call: |arguments| Box::pin(respond(arguments, reply_comment)),
        },
        Tool {
            name: "design_resolve_comment",
            description: "Resolve a review comment once the UI change is done and the journey shows the new captures (resolved false reopens it). An optional reply is posted first.",
            input_schema: || {
                journey_and(
                    json!({
                        "comment": { "type": "integer", "minimum": 1 },
                        "resolved": { "type": "boolean", "default": true },
                        "reply": { "type": "string", "maxLength": 8000 },
                    }),
                    &["journey", "comment"],
                )
            },
            annotations: Annotations {
                idempotent_hint: true,
                ..WRITES
            },
            call: |arguments| Box::pin(respond(arguments, resolve_comment)),
        },
    ]
}

async fn design(request: DesignRequest) -> Result<DesignResponse, CommandError> {
    match connect().await?.request::<Design>(request).await? {
        DesignResponse::Error(error) => Err(CommandError::Refused(error.to_string())),
        response => Ok(response),
    }
}

fn json_text(value: &Value) -> Vec<Content> {
    text(value.to_string())
}

fn expect_journey(response: DesignResponse) -> Result<Journey, CommandError> {
    match response {
        DesignResponse::Journey(journey) => Ok(journey),
        _ => Err(CommandError::UnexpectedReply),
    }
}

fn expect_comment(response: DesignResponse) -> Result<DesignComment, CommandError> {
    match response {
        DesignResponse::Comment(comment) => Ok(comment),
        _ => Err(CommandError::UnexpectedReply),
    }
}

fn published(journey: &Journey) -> Vec<Content> {
    let nodes: Vec<&str> = journey
        .graph
        .nodes
        .iter()
        .chain(journey.branches.iter().flat_map(|branch| &branch.nodes))
        .map(|node| node.id.as_str())
        .collect();
    json_text(&json!({
        "journey": journey.id,
        "title": journey.title,
        "platform": journey.platform,
        "authorBotId": journey.author_bot_id,
        "screens": journey.screens.len(),
        "nodes": nodes,
        "size": [journey.graph.width, journey.graph.height],
    }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NoArguments {}

async fn list_journeys(_: NoArguments) -> Result<Vec<Content>, CommandError> {
    match design(DesignRequest::ListJourneys).await? {
        DesignResponse::Journeys(journeys) => Ok(json_text(&json!(journeys))),
        _ => Err(CommandError::UnexpectedReply),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct JourneyOnly {
    journey: JourneyId,
}

async fn get_journey(arguments: JourneyOnly) -> Result<Vec<Content>, CommandError> {
    let journey = expect_journey(design(DesignRequest::GetJourney(arguments.journey)).await?)?;
    Ok(json_text(&json!(journey)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ScreenInput {
    title: String,
    light: Option<PathBuf>,
    dark: Option<PathBuf>,
    platform: Option<Platform>,
    #[serde(default)]
    historical: bool,
    version_label: Option<String>,
    provenance: Option<Provenance>,
}

async fn capture(path: &Path) -> Result<String, CommandError> {
    if !path.is_absolute() {
        return Err(CommandError::Refused(format!(
            "capture paths must be absolute: {}",
            path.display()
        )));
    }
    let io = |source| CommandError::Io {
        action: "read the capture",
        source,
    };
    if tokio::fs::metadata(path).await.map_err(io)?.len() > MAX_CAPTURE_FILE {
        return Err(CommandError::Refused(format!(
            "{} is larger than 12 MiB",
            path.display()
        )));
    }
    let bytes = tokio::fs::read(path).await.map_err(io)?;
    match design(DesignRequest::PutAsset { bytes }).await? {
        DesignResponse::Asset(asset) => Ok(asset.id),
        _ => Err(CommandError::UnexpectedReply),
    }
}

async fn variant(
    path: Option<&Path>,
    provenance: Option<&Provenance>,
) -> Result<Option<VariantSpec>, CommandError> {
    Ok(match path {
        Some(path) => Some(VariantSpec {
            asset: capture(path).await?,
            provenance: provenance.cloned(),
        }),
        None => None,
    })
}

async fn screens(
    inputs: BTreeMap<String, ScreenInput>,
) -> Result<BTreeMap<String, ScreenSpec>, CommandError> {
    let mut screens = BTreeMap::new();
    for (key, input) in inputs {
        let provenance = input.provenance.as_ref();
        let variants = VariantSpecs {
            light: variant(input.light.as_deref(), provenance).await?,
            dark: variant(input.dark.as_deref(), provenance).await?,
        };
        screens.insert(
            key,
            ScreenSpec {
                title: input.title,
                platform: input.platform,
                historical: input.historical,
                version_label: input.version_label,
                variants,
            },
        );
    }
    Ok(screens)
}

fn author() -> Result<Option<u64>, CommandError> {
    Ok(creator()?.map(|bot| bot.0))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateJourney {
    title: String,
    subtitle: Option<String>,
    platform: Option<Platform>,
    screens: BTreeMap<String, ScreenInput>,
    nodes: Vec<NodeSpec>,
    edges: Option<Vec<EdgeSpec>>,
    #[serde(default)]
    branches: Vec<BranchSpec>,
}

async fn create_journey(arguments: CreateJourney) -> Result<Vec<Content>, CommandError> {
    let spec = JourneySpec {
        title: arguments.title,
        subtitle: arguments.subtitle,
        platform: arguments.platform,
        author_bot_id: author()?,
        author_place: None,
        screens: screens(arguments.screens).await?,
        nodes: arguments.nodes,
        edges: arguments.edges,
        branches: arguments.branches,
    };
    let journey = expect_journey(design(DesignRequest::CreateJourney(spec)).await?)?;
    Ok(published(&journey))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct UpdateJourney {
    journey: JourneyId,
    title: Option<String>,
    subtitle: Option<String>,
    platform: Option<Platform>,
    screens: Option<BTreeMap<String, ScreenInput>>,
    #[serde(default)]
    remove_screens: Vec<String>,
    nodes: Option<Vec<NodeSpec>>,
    edges: Option<Vec<EdgeSpec>>,
    branches: Option<Vec<BranchSpec>>,
}

async fn update_journey(arguments: UpdateJourney) -> Result<Vec<Content>, CommandError> {
    let screens = match arguments.screens {
        Some(inputs) => Some(screens(inputs).await?),
        None => None,
    };
    let patch = JourneyPatch {
        title: arguments.title,
        subtitle: arguments.subtitle,
        platform: arguments.platform,
        author_bot_id: None,
        author_place: None,
        screens,
        remove_screens: arguments.remove_screens,
        nodes: arguments.nodes,
        edges: arguments.edges,
        branches: arguments.branches,
    };
    let journey = expect_journey(
        design(DesignRequest::UpdateJourney {
            journey: arguments.journey,
            patch,
        })
        .await?,
    )?;
    Ok(published(&journey))
}

async fn delete_journey(arguments: JourneyOnly) -> Result<Vec<Content>, CommandError> {
    design(DesignRequest::DeleteJourney(arguments.journey)).await?;
    Ok(text(format!("Deleted journey {}.", arguments.journey.0)))
}

#[derive(Deserialize, Default, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum StatusFilter {
    #[default]
    Open,
    Resolved,
    All,
}

impl StatusFilter {
    fn keeps(self, comment: &DesignComment) -> bool {
        match self {
            Self::All => true,
            Self::Open => comment.status == CommentStatus::Open,
            Self::Resolved => comment.status == CommentStatus::Resolved,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ListComments {
    journey: JourneyId,
    #[serde(default)]
    status: StatusFilter,
}

async fn list_comments(arguments: ListComments) -> Result<Vec<Content>, CommandError> {
    match design(DesignRequest::ListComments(arguments.journey)).await? {
        DesignResponse::Comments(comments) => {
            let shown: Vec<&DesignComment> = comments
                .iter()
                .filter(|comment| arguments.status.keeps(comment))
                .collect();
            Ok(json_text(&json!(shown)))
        }
        _ => Err(CommandError::UnexpectedReply),
    }
}

async fn reply(
    journey: JourneyId,
    comment: u64,
    body: String,
) -> Result<DesignComment, CommandError> {
    expect_comment(
        design(DesignRequest::ReplyComment {
            journey,
            comment,
            author: CommentAuthor::Agent,
            author_bot_id: author()?,
            body,
        })
        .await?,
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReplyComment {
    journey: JourneyId,
    comment: u64,
    body: String,
}

async fn reply_comment(arguments: ReplyComment) -> Result<Vec<Content>, CommandError> {
    let comment = reply(arguments.journey, arguments.comment, arguments.body).await?;
    Ok(json_text(&json!(comment)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ResolveComment {
    journey: JourneyId,
    comment: u64,
    resolved: Option<bool>,
    reply: Option<String>,
}

async fn resolve_comment(arguments: ResolveComment) -> Result<Vec<Content>, CommandError> {
    if let Some(body) = arguments.reply.filter(|body| !body.trim().is_empty()) {
        reply(arguments.journey, arguments.comment, body).await?;
    }
    let comment = expect_comment(
        design(DesignRequest::ResolveComment {
            journey: arguments.journey,
            comment: arguments.comment,
            resolved: arguments.resolved.unwrap_or(true),
        })
        .await?,
    )?;
    Ok(json_text(&json!(comment)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_design_tool_has_a_closed_object_schema_and_a_unique_name() {
        let table = tools();
        let mut names: Vec<&str> = table.iter().map(|tool| tool.name).collect();
        names.sort_unstable();
        names.dedup();
        assert_eq!(
            names,
            [
                "design_create_journey",
                "design_delete_journey",
                "design_get_journey",
                "design_list_comments",
                "design_list_journeys",
                "design_reply_comment",
                "design_resolve_comment",
                "design_update_journey",
            ]
        );
        for tool in &table {
            let schema = (tool.input_schema)();
            assert_eq!(schema["type"], "object", "{}", tool.name);
            assert_eq!(schema["additionalProperties"], false, "{}", tool.name);
        }
    }

    #[test]
    fn concise_agent_specs_parse_into_journey_parts() {
        let parsed: CreateJourney = serde_json::from_value(json!({
            "title": "Checkout",
            "platform": "mobile",
            "screens": { "cart": { "title": "Cart", "light": "/tmp/cart-light.png", "dark": "/tmp/cart-dark.png" } },
            "nodes": [
                { "id": "cart", "title": "Cart", "screen": "cart", "nextLabel": "Pay" },
                { "id": "paid", "kind": "decision", "title": "Paid?" },
            ],
            "branches": [{ "id": "errors", "from": "cart", "title": "Errors", "action": "Payment errors", "nodes": [{ "id": "declined", "kind": "text", "title": "Declined" }] }],
        }))
        .unwrap();
        assert_eq!(
            parsed.screens["cart"].light.as_deref(),
            Some(Path::new("/tmp/cart-light.png"))
        );
        assert_eq!(parsed.nodes[0].next_label.as_deref(), Some("Pay"));
        assert_eq!(parsed.branches[0].nodes[0].id, "declined");
        assert!(
            serde_json::from_value::<CreateJourney>(
                json!({ "title": "x", "screens": {}, "nodes": [], "bogus": 1 })
            )
            .is_err()
        );
    }

    #[tokio::test]
    async fn captures_must_be_absolute_paths() {
        match capture(Path::new("shots/a.png")).await {
            Err(CommandError::Refused(message)) => {
                assert!(message.contains("absolute"), "{message}")
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn comment_filters_default_to_open() {
        let parsed: ListComments = serde_json::from_value(json!({ "journey": 3 })).unwrap();
        assert!(parsed.status == StatusFilter::Open);
    }
}
