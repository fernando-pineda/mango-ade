use std::path::PathBuf;

use mango_design::document::{Node, ProjectSettings};
use mango_design::{
    AGENT_ORIGIN, Design, DesignRequest, DesignResponse, NewPage, Page, PageId, PageSummary,
    Project, ProjectId, ProjectPatch, ProjectSpec, subtree,
};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use super::tools::{Annotations, Content, READS, Tool, WRITES, object, respond, text};
use crate::command::{CommandError, connect};

const NODE_FORMAT: &str = "A node is {id, parent, name, kind, x, y, width, height, visible, locked, style, frame, layout, text, code, component, asset, gridItem, bindings, shader, vector, motion}. kind is frame, group, rect, ellipse, line, text, code, instance, image or vector; frame needs frame, text needs text, code needs code, instance needs component (library item id), image needs asset (asset id), vector needs vector; layout only on frame or group. Top-level nodes use canvas coordinates; children are relative to their parent (layout parents place them). \
style: {fill: CSS color, var(--ds-color-<token>) or linear-gradient(...)/radial-gradient(...), stroke: {color, width, style: solid|dashed|dotted}, radius, corners: [tl, tr, br, bl], opacity 0..1, shadows: [{x, y, blur, spread, color, inset}] (at most 8), blur, backdropBlur (0..250), blendMode: normal|multiply|screen|overlay|darken|lighten|color-dodge|difference}. \
frame: {breakpoint: desktop|tablet|mobile|custom, clip}. \
layout: {mode: flex|grid|masonry, direction: row|column, gap, rowGap, columnGap, padding: [top, right, bottom, left], align: start|center|end|stretch, justify: start|center|end|space_between, wrap, columns, rows, autoFlow: row|column|dense}; grid columns/rows are a count or a CSS track list like \"repeat(3, 1fr)\" or \"240px 1fr\"; masonry columns is a count 2..12 and places children in the shortest column using their heights; grid children may set gridItem: {colSpan, rowSpan}. \
text: {content, fontSize, fontSizeUnit: px|rem|em|%|ch, fontWeight 100..900, lineHeight, lineHeightUnit: \"\" (unitless)|px|em|%, letterSpacing, letterSpacingUnit, fontFamily, align: left|center|right|justify, transform: none|uppercase|lowercase|capitalize, decoration: none|underline|line-through}. \
code: {language: html|jsx, source (at most 256 KiB)}; html renders live in a sandbox with Tailwind CSS classes (dark: follows the canvas theme), Lucide icons via <i data-lucide=\"name\"></i>, var(--ds-*) project tokens and libraries from cdn.jsdelivr.net, unpkg.com, esm.sh or cdnjs.cloudflare.com; a source that is one <svg> renders inline and transparent; jsx is shown as code. \
bindings: {gap|rowGap|columnGap|padding|radius|fontSize|lineHeight|letterSpacing|fontFamily|fontWeight|shadow: <token name>} binds a property to a project token (radius -> radii, gap/padding -> spacing, font* -> typography, shadow -> shadows); colors bind by writing var(--ds-color-<name>). \
shader: {enabled, preset: glass|liquid_glass|aurora|mesh_gradient|grain|custom, refract, depth, chroma, frost (0..100), tint, opacity 0..1, speed 0..10, fragmentSource (GLSL ES 1.00 fragment shader for custom, at most 16 KiB; uniforms u_time, u_resolution, u_refract, u_depth, u_chroma, u_frost, u_tint and float u_<name>), uniforms: {<name>: number}}. \
vector: {viewBox: {width, height}, paths: [{id, closed, points: [{x, y, inHandle: {x, y}, outHandle: {x, y}, pointType: corner|smooth|symmetric}]}], fillRule: nonzero|evenodd, strokeLinecap: butt|round|square, strokeLinejoin: miter|round|bevel, strokeDasharray, strokeDashoffset}; handles are absolute viewBox points; fill and stroke come from style. \
motion: {name, preset: fade_in|slide_up|slide_down|pop_bouncy|float|pulse|spin|svg_draw|glass_shimmer|custom, trigger: mount|hover|click|loop, durationMs 50..10000, delayMs 0..5000, iterations (0 = infinite), direction: normal|reverse|alternate, easing: ease|ease_in|ease_out|ease_in_out|linear|bouncy|spring|custom_bezier, overshoot 0..100, cubicBezier: [x1, y1, x2, y2], opacity, scale, translateX, translateY, rotate, blur and svgDraw (vector only) as [from, to]}.";
const MAX_PAGE_LIST: usize = 500;
const DEFAULT_PAGE_LIST: usize = 100;
const DEFAULT_NODE_LIMIT: usize = 400;
const MAX_ASSET_FILE: u64 = 12 * 1024 * 1024;

pub fn tools() -> Vec<Tool> {
    vec![
        Tool {
            name: "design_list_projects",
            description: "List the owner's Mango Design projects (the Design tab: an infinite canvas of pages and frames) with id, name, description, settings and page count.",
            input_schema: || object(json!({}), &[]),
            annotations: READS,
            call: |arguments| Box::pin(respond(arguments, list_projects)),
        },
        Tool {
            name: "design_get_project",
            description: "Return one Mango Design project with every page summary (id, name, position, revision, node count, canvas bounds).",
            input_schema: || {
                object(
                    json!({ "project": { "type": "integer", "minimum": 1 } }),
                    &["project"],
                )
            },
            annotations: READS,
            call: |arguments| Box::pin(respond(arguments, get_project)),
        },
        Tool {
            name: "design_create_project",
            description: "Create a Mango Design project. It starts with Page 1 holding an empty Desktop frame (1440x900, node id desktop). Returns the project.",
            input_schema: || {
                object(
                    json!({
                        "name": { "type": "string", "minLength": 1, "maxLength": 128 },
                        "description": { "type": "string", "maxLength": 2000 },
                    }),
                    &["name"],
                )
            },
            annotations: WRITES,
            call: |arguments| Box::pin(respond(arguments, create_project)),
        },
        Tool {
            name: "design_update_project",
            description: "Rename a Mango Design project or change its description, default breakpoint, canvas theme or design tokens. tokens is a JSON merge patch on {colors: {name: color}, spacing: {name: px}, radii: {name: px}, typography: {name: {family, size, weight, lineHeight}}, shadows: {name: box-shadow}} (null removes a token); names are lowercase letters, digits and -. Tokens become CSS variables on every page: --ds-color-<name>, --ds-space-<name>, --ds-radius-<name>, --ds-shadow-<name>, --ds-font-<name>-family/-size/-weight/-line-height. design_get_project returns them in settings.tokens.",
            input_schema: || {
                object(
                    json!({
                        "project": { "type": "integer", "minimum": 1 },
                        "name": { "type": "string", "minLength": 1, "maxLength": 128 },
                        "description": { "type": "string", "maxLength": 2000 },
                        "breakpoint": { "type": "string", "enum": ["desktop", "tablet", "mobile", "custom"] },
                        "theme": { "type": "string", "enum": ["light", "dark"] },
                        "tokens": { "type": "object" },
                    }),
                    &["project"],
                )
            },
            annotations: Annotations {
                idempotent_hint: true,
                ..WRITES
            },
            call: |arguments| Box::pin(respond(arguments, update_project)),
        },
        Tool {
            name: "design_list_pages",
            description: "List page summaries of a Mango Design project in order, optionally filtered by a case-insensitive name query, with offset and limit (default 100, at most 500).",
            input_schema: || {
                object(
                    json!({
                        "project": { "type": "integer", "minimum": 1 },
                        "query": { "type": "string" },
                        "offset": { "type": "integer", "minimum": 0 },
                        "limit": { "type": "integer", "minimum": 1, "maximum": MAX_PAGE_LIST },
                    }),
                    &["project"],
                )
            },
            annotations: READS,
            call: |arguments| Box::pin(respond(arguments, list_pages)),
        },
        Tool {
            name: "design_get_page",
            description: "Return a page's summary and its nodes in z-order (a flat list; parent links form the layer tree). detail outline returns only id, parent, name, kind and geometry. At most limit nodes are returned (default 400); truncated says when more exist.",
            input_schema: || {
                object(
                    json!({
                        "project": { "type": "integer", "minimum": 1 },
                        "page": { "type": "integer", "minimum": 1 },
                        "detail": { "type": "string", "enum": ["full", "outline"], "default": "full" },
                        "limit": { "type": "integer", "minimum": 1, "maximum": mango_design::MAX_NODES },
                    }),
                    &["project", "page"],
                )
            },
            annotations: READS,
            call: |arguments| Box::pin(respond(arguments, get_page)),
        },
        Tool {
            name: "design_create_page",
            description: "Add a page to a Mango Design project. Without nodes it holds one frame for the breakpoint (desktop 1440x900, tablet 768x1024, mobile 390x844, or custom width and height). The daemon places the page on the canvas next to the others. Returns the page summary.",
            input_schema: || {
                object(
                    json!({
                        "project": { "type": "integer", "minimum": 1 },
                        "name": { "type": "string", "minLength": 1, "maxLength": 128 },
                        "index": { "type": "integer", "minimum": 0, "description": "Position in the page list; defaults to the end." },
                        "breakpoint": { "type": "string", "enum": ["desktop", "tablet", "mobile", "custom"], "default": "desktop" },
                        "width": { "type": "number", "exclusiveMinimum": 0 },
                        "height": { "type": "number", "exclusiveMinimum": 0 },
                        "nodes": { "type": "array", "items": { "type": "object" }, "description": NODE_FORMAT },
                    }),
                    &["project", "name"],
                )
            },
            annotations: WRITES,
            call: |arguments| Box::pin(respond(arguments, create_page)),
        },
        Tool {
            name: "design_update_page",
            description: "Rename a page and/or move it to another position in the page list.",
            input_schema: || {
                object(
                    json!({
                        "project": { "type": "integer", "minimum": 1 },
                        "page": { "type": "integer", "minimum": 1 },
                        "name": { "type": "string", "minLength": 1, "maxLength": 128 },
                        "index": { "type": "integer", "minimum": 0 },
                    }),
                    &["project", "page"],
                )
            },
            annotations: Annotations {
                idempotent_hint: true,
                ..WRITES
            },
            call: |arguments| Box::pin(respond(arguments, update_page)),
        },
        Tool {
            name: "design_delete_page",
            description: "Delete a page. The daemon saves an automatic version first, so design_restore_version can bring it back.",
            input_schema: || {
                object(
                    json!({ "project": { "type": "integer", "minimum": 1 }, "page": { "type": "integer", "minimum": 1 } }),
                    &["project", "page"],
                )
            },
            annotations: Annotations {
                destructive_hint: true,
                idempotent_hint: true,
                ..WRITES
            },
            call: |arguments| Box::pin(respond(arguments, delete_page)),
        },
        Tool {
            name: "design_mutate_nodes",
            description: "Apply a batch of node changes to one page, all or nothing; the open Design tab updates live. Ops: {op: insert, node, index?} (id optional, generated when missing; set parent to place it inside a frame or group), {op: update, id, set} (set is a JSON merge patch on the node, null clears a field; parent and id cannot change), {op: delete, id} (removes the subtree), {op: move, id, parent, index} (reparent or reorder; index among the new siblings). Pass expected_revision to fail instead of overwriting newer edits. Returns the page summary with the new revision.",
            input_schema: || {
                object(
                    json!({
                        "project": { "type": "integer", "minimum": 1 },
                        "page": { "type": "integer", "minimum": 1 },
                        "ops": { "type": "array", "minItems": 1, "items": {
                            "type": "object",
                            "properties": {
                                "op": { "type": "string", "enum": ["insert", "update", "delete", "move"] },
                                "node": { "type": "object", "description": NODE_FORMAT },
                                "id": { "type": "string" },
                                "set": { "type": "object" },
                                "parent": { "type": ["string", "null"] },
                                "index": { "type": "integer", "minimum": 0 },
                            },
                            "required": ["op"],
                        } },
                        "expected_revision": { "type": "integer", "minimum": 1 },
                    }),
                    &["project", "page", "ops"],
                )
            },
            annotations: WRITES,
            call: |arguments| Box::pin(respond(arguments, mutate_nodes)),
        },
        Tool {
            name: "design_list_library",
            description: "List a project's saved library components (id, name, category, nodes). Insert one as an instance node ({kind: instance, component: <id>}) or copy its nodes.",
            input_schema: || {
                object(
                    json!({ "project": { "type": "integer", "minimum": 1 } }),
                    &["project"],
                )
            },
            annotations: READS,
            call: |arguments| Box::pin(respond(arguments, list_library)),
        },
        Tool {
            name: "design_save_component",
            description: "Save a node and everything inside it from a page as a reusable library component.",
            input_schema: || {
                object(
                    json!({
                        "project": { "type": "integer", "minimum": 1 },
                        "page": { "type": "integer", "minimum": 1 },
                        "node": { "type": "string", "minLength": 1 },
                        "name": { "type": "string", "minLength": 1, "maxLength": 128 },
                        "category": { "type": "string", "maxLength": 128 },
                    }),
                    &["project", "page", "node", "name"],
                )
            },
            annotations: WRITES,
            call: |arguments| Box::pin(respond(arguments, save_component)),
        },
        Tool {
            name: "design_list_assets",
            description: "List a project's image assets (id, name, mime, size). Show one with an image node ({kind: image, asset: <id>}).",
            input_schema: || {
                object(
                    json!({ "project": { "type": "integer", "minimum": 1 } }),
                    &["project"],
                )
            },
            annotations: READS,
            call: |arguments| Box::pin(respond(arguments, list_assets)),
        },
        Tool {
            name: "design_add_asset",
            description: "Copy a PNG, JPEG, GIF, WebP or SVG image (at most 12 MiB) from an absolute path on this machine into a project's assets and return the asset.",
            input_schema: || {
                object(
                    json!({
                        "project": { "type": "integer", "minimum": 1 },
                        "path": { "type": "string", "minLength": 1 },
                        "name": { "type": "string", "maxLength": 128 },
                    }),
                    &["project", "path"],
                )
            },
            annotations: WRITES,
            call: |arguments| Box::pin(respond(arguments, add_asset)),
        },
        Tool {
            name: "design_list_versions",
            description: "List a project's saved versions, newest first (named ones and automatic ones taken every 30 minutes of editing, before agent edits, page deletions and restores).",
            input_schema: || {
                object(
                    json!({ "project": { "type": "integer", "minimum": 1 } }),
                    &["project"],
                )
            },
            annotations: READS,
            call: |arguments| Box::pin(respond(arguments, list_versions)),
        },
        Tool {
            name: "design_create_version",
            description: "Save a named version of every page and library component of a project.",
            input_schema: || {
                object(
                    json!({
                        "project": { "type": "integer", "minimum": 1 },
                        "name": { "type": "string", "minLength": 1, "maxLength": 128 },
                    }),
                    &["project", "name"],
                )
            },
            annotations: WRITES,
            call: |arguments| Box::pin(respond(arguments, create_version)),
        },
        Tool {
            name: "design_restore_version",
            description: "Restore a project's pages and library to a saved version. The current state is saved as an automatic version first. Returns that safety version.",
            input_schema: || {
                object(
                    json!({
                        "project": { "type": "integer", "minimum": 1 },
                        "version": { "type": "integer", "minimum": 1 },
                    }),
                    &["project", "version"],
                )
            },
            annotations: Annotations {
                destructive_hint: true,
                ..WRITES
            },
            call: |arguments| Box::pin(respond(arguments, restore_version)),
        },
        Tool {
            name: "design_repo_status",
            description: "Return the Git repository linked to a Mango Design project, or null: its path, code folder (where Design pages sync as .tsx), current branch, local and remote branches, origin URL, unpushed commit count, and the changed files with added and deleted line counts. Linking, syncing, committing, pushing and pull requests stay with the owner in the Design tab.",
            input_schema: || {
                object(
                    json!({ "project": { "type": "integer", "minimum": 1 } }),
                    &["project"],
                )
            },
            annotations: READS,
            call: |arguments| Box::pin(respond(arguments, repo_status)),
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

fn project_json(project: &Project) -> Value {
    json!({
        "id": project.id,
        "name": project.name,
        "description": project.description,
        "settings": serde_json::from_str::<Value>(&project.settings).unwrap_or(Value::Null),
        "pageCount": project.page_count,
        "updatedAtMs": project.updated_at_ms,
    })
}

fn expect_project(response: DesignResponse) -> Result<Project, CommandError> {
    match response {
        DesignResponse::Project(project) => Ok(project),
        _ => Err(CommandError::UnexpectedReply),
    }
}

fn expect_summary(response: DesignResponse) -> Result<PageSummary, CommandError> {
    match response {
        DesignResponse::Summary(summary) => Ok(summary),
        DesignResponse::Summaries(mut summaries) if summaries.len() == 1 => Ok(summaries.remove(0)),
        _ => Err(CommandError::UnexpectedReply),
    }
}

async fn summaries(project: ProjectId) -> Result<(Project, Vec<PageSummary>), CommandError> {
    match design(DesignRequest::GetProject(project)).await? {
        DesignResponse::Detail(detail) => Ok((detail.project, detail.pages)),
        _ => Err(CommandError::UnexpectedReply),
    }
}

async fn page(project: ProjectId, page: PageId) -> Result<Page, CommandError> {
    match design(DesignRequest::GetPages {
        project,
        pages: vec![page],
    })
    .await?
    {
        DesignResponse::Pages(mut pages) if !pages.is_empty() => Ok(pages.remove(0)),
        _ => Err(CommandError::UnexpectedReply),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NoArguments {}

async fn list_projects(_: NoArguments) -> Result<Vec<Content>, CommandError> {
    match design(DesignRequest::ListProjects).await? {
        DesignResponse::Projects(projects) => Ok(json_text(&Value::Array(
            projects.iter().map(project_json).collect(),
        ))),
        _ => Err(CommandError::UnexpectedReply),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProjectOnly {
    project: ProjectId,
}

async fn get_project(arguments: ProjectOnly) -> Result<Vec<Content>, CommandError> {
    let (project, pages) = summaries(arguments.project).await?;
    Ok(json_text(
        &json!({ "project": project_json(&project), "pages": pages }),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateProject {
    name: String,
    #[serde(default)]
    description: String,
}

async fn create_project(arguments: CreateProject) -> Result<Vec<Content>, CommandError> {
    let project = expect_project(
        design(DesignRequest::CreateProject(ProjectSpec {
            name: arguments.name,
            description: arguments.description,
        }))
        .await?,
    )?;
    Ok(json_text(&project_json(&project)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UpdateProject {
    project: ProjectId,
    name: Option<String>,
    description: Option<String>,
    breakpoint: Option<String>,
    theme: Option<String>,
    tokens: Option<Map<String, Value>>,
}

async fn update_project(arguments: UpdateProject) -> Result<Vec<Content>, CommandError> {
    let settings = if arguments.breakpoint.is_some()
        || arguments.theme.is_some()
        || arguments.tokens.is_some()
    {
        let (current, _) = summaries(arguments.project).await?;
        let mut settings =
            serde_json::to_value(serde_json::from_str::<ProjectSettings>(&current.settings)?)?;
        let mut patch = Map::new();
        if let Some(tokens) = arguments.tokens {
            patch.insert("tokens".to_owned(), Value::Object(tokens));
        }
        if let Some(breakpoint) = arguments.breakpoint {
            patch.insert("breakpoint".to_owned(), Value::String(breakpoint));
        }
        if let Some(theme) = arguments.theme {
            patch.insert("theme".to_owned(), Value::String(theme));
        }
        mango_design::merge(&mut settings, Value::Object(patch));
        Some(settings.to_string())
    } else {
        None
    };
    let project = expect_project(
        design(DesignRequest::UpdateProject {
            project: arguments.project,
            patch: ProjectPatch {
                name: arguments.name,
                description: arguments.description,
                settings,
            },
        })
        .await?,
    )?;
    Ok(json_text(&project_json(&project)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ListPages {
    project: ProjectId,
    query: Option<String>,
    #[serde(default)]
    offset: usize,
    limit: Option<usize>,
}

async fn list_pages(arguments: ListPages) -> Result<Vec<Content>, CommandError> {
    let (_, pages) = summaries(arguments.project).await?;
    let query = arguments.query.unwrap_or_default().to_lowercase();
    let matching: Vec<&PageSummary> = pages
        .iter()
        .filter(|page| page.name.to_lowercase().contains(&query))
        .collect();
    let limit = arguments
        .limit
        .unwrap_or(DEFAULT_PAGE_LIST)
        .min(MAX_PAGE_LIST);
    let shown: Vec<&&PageSummary> = matching.iter().skip(arguments.offset).take(limit).collect();
    Ok(json_text(
        &json!({ "total": matching.len(), "pages": shown }),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Detail {
    Full,
    Outline,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GetPage {
    project: ProjectId,
    page: PageId,
    detail: Option<Detail>,
    limit: Option<usize>,
}

async fn get_page(arguments: GetPage) -> Result<Vec<Content>, CommandError> {
    let loaded = page(arguments.project, arguments.page).await?;
    let nodes: Vec<Value> = serde_json::from_str(&loaded.nodes)?;
    let limit = arguments.limit.unwrap_or(DEFAULT_NODE_LIMIT);
    let outline = matches!(arguments.detail, Some(Detail::Outline));
    let shown: Vec<Value> = nodes
        .iter()
        .take(limit)
        .map(|node| {
            if !outline {
                return node.clone();
            }
            let mut brief = Map::new();
            for key in ["id", "parent", "name", "kind", "x", "y", "width", "height"] {
                if let Some(value) = node.get(key) {
                    brief.insert(key.to_owned(), value.clone());
                }
            }
            Value::Object(brief)
        })
        .collect();
    Ok(json_text(&json!({
        "page": loaded.summary,
        "nodes": shown,
        "truncated": nodes.len() > limit,
    })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreatePage {
    project: ProjectId,
    name: String,
    index: Option<u32>,
    breakpoint: Option<String>,
    width: Option<f64>,
    height: Option<f64>,
    nodes: Option<Vec<Value>>,
}

fn new_id() -> Result<String, CommandError> {
    mango_daemon::random_hex::<4>()
        .map(|hex| format!("n{hex}"))
        .map_err(|error| CommandError::Refused(error.to_string()))
}

fn complete_node(node: &mut Value) -> Result<(), CommandError> {
    let Some(fields) = node.as_object_mut() else {
        return Err(CommandError::Refused(
            "each node must be an object".to_owned(),
        ));
    };
    if !fields.contains_key("id") {
        fields.insert("id".to_owned(), Value::String(new_id()?));
    }
    if !fields.contains_key("name") {
        let kind = fields.get("kind").and_then(Value::as_str).unwrap_or("node");
        let mut name = kind.to_owned();
        if let Some(first) = name.get_mut(0..1) {
            first.make_ascii_uppercase();
        }
        fields.insert("name".to_owned(), Value::String(name));
    }
    Ok(())
}

async fn create_page(arguments: CreatePage) -> Result<Vec<Content>, CommandError> {
    let mut nodes = match arguments.nodes {
        Some(nodes) => nodes,
        None => {
            let breakpoint = arguments.breakpoint.unwrap_or_else(|| "desktop".to_owned());
            let (width, height) = match breakpoint.as_str() {
                "tablet" => (768.0, 1024.0),
                "mobile" => (390.0, 844.0),
                _ => (1440.0, 900.0),
            };
            vec![json!({
                "id": "frame",
                "name": arguments.name,
                "kind": "frame",
                "x": 0,
                "y": 0,
                "width": arguments.width.unwrap_or(width),
                "height": arguments.height.unwrap_or(height),
                "style": { "fill": "#ffffff" },
                "frame": { "breakpoint": breakpoint },
            })]
        }
    };
    for node in &mut nodes {
        complete_node(node)?;
    }
    let summary = expect_summary(
        design(DesignRequest::CreatePages {
            project: arguments.project,
            pages: vec![NewPage {
                name: arguments.name,
                index: arguments.index,
                nodes: Value::Array(nodes).to_string(),
                placed: false,
            }],
        })
        .await?,
    )?;
    Ok(json_text(&json!(summary)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UpdatePage {
    project: ProjectId,
    page: PageId,
    name: Option<String>,
    index: Option<u32>,
}

async fn update_page(arguments: UpdatePage) -> Result<Vec<Content>, CommandError> {
    if let Some(name) = arguments.name {
        design(DesignRequest::RenamePage {
            project: arguments.project,
            page: arguments.page,
            name,
        })
        .await?;
    }
    if let Some(index) = arguments.index {
        design(DesignRequest::MovePage {
            project: arguments.project,
            page: arguments.page,
            index,
        })
        .await?;
    }
    let (_, pages) = summaries(arguments.project).await?;
    let summary = pages
        .into_iter()
        .find(|summary| summary.id == arguments.page)
        .ok_or(CommandError::UnexpectedReply)?;
    Ok(json_text(&json!(summary)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PageOnly {
    project: ProjectId,
    page: PageId,
}

async fn delete_page(arguments: PageOnly) -> Result<Vec<Content>, CommandError> {
    design(DesignRequest::DeletePage {
        project: arguments.project,
        page: arguments.page,
    })
    .await?;
    Ok(text("deleted; an automatic version was saved first"))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MutateNodes {
    project: ProjectId,
    page: PageId,
    ops: Vec<Value>,
    expected_revision: Option<u64>,
}

async fn mutate_nodes(arguments: MutateNodes) -> Result<Vec<Content>, CommandError> {
    let mut ops = arguments.ops;
    for op in &mut ops {
        if op.get("op").and_then(Value::as_str) == Some("insert")
            && let Some(node) = op.get_mut("node")
        {
            complete_node(node)?;
        }
    }
    let summary = expect_summary(
        design(DesignRequest::MutateNodes {
            project: arguments.project,
            page: arguments.page,
            origin: AGENT_ORIGIN.to_owned(),
            expected_revision: arguments.expected_revision,
            ops: Value::Array(ops).to_string(),
        })
        .await?,
    )?;
    Ok(json_text(&json!(summary)))
}

fn nodes_value(nodes: &str) -> Value {
    serde_json::from_str(nodes).unwrap_or(Value::Null)
}

async fn list_library(arguments: ProjectOnly) -> Result<Vec<Content>, CommandError> {
    match design(DesignRequest::ListLibrary(arguments.project)).await? {
        DesignResponse::Library(items) => Ok(json_text(&Value::Array(
            items
                .iter()
                .map(|item| json!({ "id": item.id, "name": item.name, "category": item.category, "nodes": nodes_value(&item.nodes) }))
                .collect(),
        ))),
        _ => Err(CommandError::UnexpectedReply),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SaveComponent {
    project: ProjectId,
    page: PageId,
    node: String,
    name: String,
    #[serde(default)]
    category: String,
}

async fn save_component(arguments: SaveComponent) -> Result<Vec<Content>, CommandError> {
    let loaded = page(arguments.project, arguments.page).await?;
    let nodes: Vec<Node> = serde_json::from_str(&loaded.nodes)?;
    let inside = subtree(&nodes, &arguments.node);
    let mut component: Vec<Node> = nodes
        .into_iter()
        .filter(|node| inside.contains(&node.id))
        .collect();
    let Some(root) = component.iter_mut().find(|node| node.id == arguments.node) else {
        return Err(CommandError::Refused(format!(
            "no node {:?} on this page",
            arguments.node
        )));
    };
    root.parent = None;
    root.x = 0.0;
    root.y = 0.0;
    match design(DesignRequest::SaveLibraryItem {
        project: arguments.project,
        name: arguments.name,
        category: arguments.category,
        nodes: serde_json::to_string(&component)?,
    })
    .await?
    {
        DesignResponse::LibraryItem(item) => Ok(json_text(
            &json!({ "id": item.id, "name": item.name, "category": item.category }),
        )),
        _ => Err(CommandError::UnexpectedReply),
    }
}

async fn list_assets(arguments: ProjectOnly) -> Result<Vec<Content>, CommandError> {
    match design(DesignRequest::ListAssets(arguments.project)).await? {
        DesignResponse::Assets(assets) => Ok(json_text(&json!(assets))),
        _ => Err(CommandError::UnexpectedReply),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AddAsset {
    project: ProjectId,
    path: PathBuf,
    name: Option<String>,
}

async fn add_asset(arguments: AddAsset) -> Result<Vec<Content>, CommandError> {
    if !arguments.path.is_absolute() {
        return Err(CommandError::Refused("path must be absolute".to_owned()));
    }
    let metadata = tokio::fs::metadata(&arguments.path)
        .await
        .map_err(|source| CommandError::Io {
            action: "read the asset",
            source,
        })?;
    if metadata.len() > MAX_ASSET_FILE {
        return Err(CommandError::Refused(
            "an asset is at most 12 MiB".to_owned(),
        ));
    }
    let bytes = tokio::fs::read(&arguments.path)
        .await
        .map_err(|source| CommandError::Io {
            action: "read the asset",
            source,
        })?;
    let name = arguments.name.unwrap_or_else(|| {
        arguments.path.file_name().map_or_else(
            || "asset".to_owned(),
            |name| name.to_string_lossy().into_owned(),
        )
    });
    match design(DesignRequest::AddAsset {
        project: arguments.project,
        name,
        bytes,
    })
    .await?
    {
        DesignResponse::Asset(asset) => Ok(json_text(&json!(asset))),
        _ => Err(CommandError::UnexpectedReply),
    }
}

async fn repo_status(arguments: ProjectOnly) -> Result<Vec<Content>, CommandError> {
    match design(DesignRequest::GetRepo(arguments.project)).await? {
        DesignResponse::Repo(status) => Ok(json_text(&json!(status))),
        _ => Err(CommandError::UnexpectedReply),
    }
}

async fn list_versions(arguments: ProjectOnly) -> Result<Vec<Content>, CommandError> {
    match design(DesignRequest::ListVersions(arguments.project)).await? {
        DesignResponse::Versions(versions) => Ok(json_text(&json!(versions))),
        _ => Err(CommandError::UnexpectedReply),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateVersion {
    project: ProjectId,
    name: String,
}

async fn create_version(arguments: CreateVersion) -> Result<Vec<Content>, CommandError> {
    match design(DesignRequest::CreateVersion {
        project: arguments.project,
        name: arguments.name,
    })
    .await?
    {
        DesignResponse::Version(version) => Ok(json_text(&json!(version))),
        _ => Err(CommandError::UnexpectedReply),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RestoreVersion {
    project: ProjectId,
    version: u64,
}

async fn restore_version(arguments: RestoreVersion) -> Result<Vec<Content>, CommandError> {
    match design(DesignRequest::RestoreVersion {
        project: arguments.project,
        version: arguments.version,
    })
    .await?
    {
        DesignResponse::Version(safety) => Ok(json_text(
            &json!({ "restored": arguments.version, "safetyVersion": safety }),
        )),
        _ => Err(CommandError::UnexpectedReply),
    }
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
        assert_eq!(names.len(), table.len());
        assert!(!names.contains(&"design_delete_project"));
        for tool in &table {
            let schema = (tool.input_schema)();
            assert_eq!(schema["type"], "object", "{}", tool.name);
            assert_eq!(schema["additionalProperties"], false, "{}", tool.name);
            assert!(tool.name.starts_with("design_"));
        }
    }

    #[test]
    fn inserted_nodes_get_an_id_and_a_name() {
        let mut node = json!({ "kind": "text", "x": 0 });
        complete_node(&mut node).unwrap();
        assert!(node["id"].as_str().unwrap().starts_with('n'));
        assert_eq!(node["name"], "Text");
        let mut named = json!({ "id": "keep", "name": "Mine", "kind": "rect" });
        complete_node(&mut named).unwrap();
        assert_eq!(named["id"], "keep");
        assert_eq!(named["name"], "Mine");
    }
}
