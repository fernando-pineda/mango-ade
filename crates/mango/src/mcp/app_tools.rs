use std::env;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use mango_protocol::apps::{
    AppDraft, AppFile, AppManifest, AppPatch, Apps, AppsRequest, AppsResponse, DEFAULT_ENTRY,
};
use mango_protocol::bots::BotId;
use serde::Deserialize;
use serde_json::{Value, json};

use super::tools::{Annotations, Content, READS, Tool, WRITES, object, respond, text};
use crate::command::{CommandError, connect};

const BOT_ID_VARIABLE: &str = "MANGO_BOT_ID";

pub fn tools() -> Vec<Tool> {
    vec![
        Tool {
            name: "app_list",
            description: "List the Mango Apps on this machine (slug, name, description, icon, entry, tags, creator, file count, size, background flag and backend status) as JSON. Mango Apps are self-contained web apps the owner opens from the Apps tab in Mango on desktop and mobile.",
            input_schema: || object(json!({}), &[]),
            annotations: READS,
            call: |arguments| Box::pin(respond(arguments, |_: NoArguments| list())),
        },
        Tool {
            name: "app_get",
            description: "Inspect one Mango App: its manifest, its files (with contents unless contents is false; text as UTF-8, binary as base64), the status and build and runtime logs of its Rust backend when it has one, and optionally its saved storage keys and values.",
            input_schema: || {
                object(
                    json!({
                        "slug": slug_schema(),
                        "contents": { "type": "boolean", "default": true, "description": "Include file contents." },
                        "storage": { "type": "boolean", "default": false, "description": "Include the app's window.mango.storage keys and values." },
                    }),
                    &["slug"],
                )
            },
            annotations: READS,
            call: |arguments| Box::pin(respond(arguments, get)),
        },
        Tool {
            name: "app_create",
            description: "Create a Mango App: a self-contained web app (HTML, JS, CSS, SVG, JSON and assets, no build step) that runs in a sandboxed frame in the owner's Apps tab. Give html for a single-file app or files for a bundle with relative paths; the entry (default index.html) must be an HTML file. Inside the app, window.mango gives persistent storage (storage.get/set/delete/list, async, JSON values), app metadata, theme tokens and agent.send; style with the injected --mango-* CSS variables so the app matches Mango in light and dark mode. The frame has no network: for internet, external APIs (AWS and others), local or tailnet services or data that refreshes on its own, add a Rust crate under backend/ (backend/Cargo.toml with exactly one binary and backend/src/main.rs). Mango builds it with cargo on this machine after every backend/ change and runs it in its own process group with MANGO_APP_DATA_DIR (writable), MANGO_APP_SLUG and MANGO_APP_DIR set. It speaks NDJSON over stdio: each stdin line is {\"id\":n,\"method\":\"name\",\"params\":value} and it must answer on stdout with {\"id\":n,\"ok\":true,\"result\":value} or {\"id\":n,\"ok\":false,\"error\":\"message\"}; a stdout line {\"event\":\"name\",\"data\":value} pushes an event to the open app. Write logs to stderr, never to stdout, and exit when stdin closes. The frontend calls it with await mango.backend.call(method, params), listens with mango.backend.onEvent((event, data) => ...) and reads mango.backend.status() or onStatus(callback). Set background to true for a backend that polls or refreshes on timers; otherwise it starts on the first call and stops after 5 idle minutes.",
            input_schema: || {
                object(
                    json!({
                        "slug": slug_schema(),
                        "name": { "type": "string", "minLength": 1, "maxLength": 80 },
                        "description": { "type": "string", "maxLength": 500 },
                        "icon": { "type": "string", "maxLength": 16, "description": "One emoji shown next to the app name." },
                        "entry": { "type": "string", "description": "Entry HTML path, default index.html." },
                        "tags": { "type": "array", "items": { "type": "string" }, "maxItems": 16 },
                        "html": { "type": "string", "description": "Shortcut for a single-file app: the content of index.html." },
                        "files": files_schema(),
                        "background": background_schema(),
                    }),
                    &["slug", "name"],
                )
            },
            annotations: WRITES,
            call: |arguments| Box::pin(respond(arguments, create)),
        },
        Tool {
            name: "app_update",
            description: "Update a Mango App: change its metadata and add or replace files (patch), remove files, or replace the whole bundle with replace_files. The owner's open app reloads with the new version; its saved storage is kept. A change under backend/ rebuilds and restarts its Rust backend; frontend-only changes leave the running backend alone.",
            input_schema: || {
                object(
                    json!({
                        "slug": slug_schema(),
                        "name": { "type": "string", "minLength": 1, "maxLength": 80 },
                        "description": { "type": "string", "maxLength": 500 },
                        "icon": { "type": "string", "maxLength": 16 },
                        "entry": { "type": "string" },
                        "tags": { "type": "array", "items": { "type": "string" }, "maxItems": 16 },
                        "html": { "type": "string", "description": "New content of index.html." },
                        "files": files_schema(),
                        "remove": { "type": "array", "items": { "type": "string" }, "description": "Paths of files to delete." },
                        "replace_files": { "type": "boolean", "default": false, "description": "Drop every file not given in this call." },
                        "background": background_schema(),
                    }),
                    &["slug"],
                )
            },
            annotations: WRITES,
            call: |arguments| Box::pin(respond(arguments, update)),
        },
        Tool {
            name: "app_backend_call",
            description: "Call a method on a Mango App's Rust backend exactly as the app does with mango.backend.call, to test it. Waits for an in-flight build and starts the backend if needed; returns the JSON result.",
            input_schema: || {
                object(
                    json!({
                        "slug": slug_schema(),
                        "method": { "type": "string", "minLength": 1 },
                        "params": { "description": "Any JSON value, default {}." },
                    }),
                    &["slug", "method"],
                )
            },
            annotations: WRITES,
            call: |arguments| Box::pin(respond(arguments, backend_call)),
        },
        Tool {
            name: "app_backend_restart",
            description: "Restart a Mango App's Rust backend, or build it again when its last build failed. Returns the backend status.",
            input_schema: || object(json!({ "slug": slug_schema() }), &["slug"]),
            annotations: WRITES,
            call: |arguments| Box::pin(respond(arguments, backend_restart)),
        },
        Tool {
            name: "app_delete",
            description: "Delete a Mango App with its files and saved storage.",
            input_schema: || object(json!({ "slug": slug_schema() }), &["slug"]),
            annotations: Annotations {
                destructive_hint: true,
                ..WRITES
            },
            call: |arguments| Box::pin(respond(arguments, delete)),
        },
    ]
}

fn background_schema() -> Value {
    json!({ "type": "boolean", "description": "Keep the Rust backend running all the time (started with Mango, restarted if it crashes) instead of on demand." })
}

fn slug_schema() -> Value {
    json!({ "type": "string", "pattern": "^[a-z0-9]+(-[a-z0-9]+)*$", "maxLength": 48, "description": "Lowercase id such as habit-tracker." })
}

fn files_schema() -> Value {
    json!({
        "type": "array",
        "maxItems": 256,
        "items": {
            "type": "object",
            "properties": {
                "path": { "type": "string", "description": "Relative path such as index.html or assets/logo.png." },
                "content": { "type": "string" },
                "encoding": { "type": "string", "enum": ["utf8", "base64"], "default": "utf8" },
            },
            "required": ["path", "content"],
            "additionalProperties": false,
        },
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NoArguments {}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GetArguments {
    slug: String,
    contents: Option<bool>,
    storage: Option<bool>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateArguments {
    slug: String,
    name: String,
    description: Option<String>,
    icon: Option<String>,
    entry: Option<String>,
    tags: Option<Vec<String>>,
    html: Option<String>,
    files: Option<Vec<FileArgument>>,
    background: Option<bool>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UpdateArguments {
    slug: String,
    name: Option<String>,
    description: Option<String>,
    icon: Option<String>,
    entry: Option<String>,
    tags: Option<Vec<String>>,
    html: Option<String>,
    files: Option<Vec<FileArgument>>,
    remove: Option<Vec<String>>,
    replace_files: Option<bool>,
    background: Option<bool>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SlugArguments {
    slug: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CallArguments {
    slug: String,
    method: String,
    params: Option<Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FileArgument {
    path: String,
    content: String,
    encoding: Option<Encoding>,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Encoding {
    Utf8,
    Base64,
}

fn app_files(
    html: Option<String>,
    files: Option<Vec<FileArgument>>,
) -> Result<Vec<AppFile>, CommandError> {
    let mut decoded = files
        .unwrap_or_default()
        .into_iter()
        .map(|file| {
            let content = match file.encoding.unwrap_or(Encoding::Utf8) {
                Encoding::Utf8 => file.content.into_bytes(),
                Encoding::Base64 => STANDARD.decode(file.content).map_err(|error| {
                    CommandError::Refused(format!("{} is not valid base64: {error}", file.path))
                })?,
            };
            Ok(AppFile {
                path: file.path,
                content,
            })
        })
        .collect::<Result<Vec<_>, CommandError>>()?;
    if let Some(html) = html {
        if decoded.iter().any(|file| file.path == DEFAULT_ENTRY) {
            return Err(CommandError::Refused(format!(
                "give {DEFAULT_ENTRY} either as html or in files, not both"
            )));
        }
        decoded.push(AppFile {
            path: DEFAULT_ENTRY.to_owned(),
            content: html.into_bytes(),
        });
    }
    Ok(decoded)
}

pub(super) fn creator() -> Result<Option<BotId>, CommandError> {
    env::var(BOT_ID_VARIABLE)
        .ok()
        .map(|value| {
            value.parse().map(BotId).map_err(|_| {
                CommandError::Refused(format!("{BOT_ID_VARIABLE} is not a bot id: {value:?}"))
            })
        })
        .transpose()
}

fn create_request(
    arguments: CreateArguments,
    creator: Option<BotId>,
) -> Result<AppsRequest, CommandError> {
    Ok(AppsRequest::Create {
        draft: AppDraft {
            slug: arguments.slug,
            name: arguments.name,
            description: arguments.description.unwrap_or_default(),
            icon: arguments.icon.unwrap_or_default(),
            entry: arguments.entry,
            tags: arguments.tags.unwrap_or_default(),
            files: app_files(arguments.html, arguments.files)?,
            background: arguments.background.unwrap_or(false),
        },
        created_by_bot: creator,
    })
}

fn update_request(arguments: UpdateArguments) -> Result<AppsRequest, CommandError> {
    Ok(AppsRequest::Update {
        slug: arguments.slug,
        patch: AppPatch {
            name: arguments.name,
            description: arguments.description,
            icon: arguments.icon,
            entry: arguments.entry,
            tags: arguments.tags,
            files: app_files(arguments.html, arguments.files)?,
            remove: arguments.remove.unwrap_or_default(),
            replace_files: arguments.replace_files.unwrap_or(false),
            background: arguments.background,
        },
    })
}

async fn request(request: AppsRequest) -> Result<AppsResponse, CommandError> {
    match connect().await?.request::<Apps>(request).await? {
        AppsResponse::Error(error) => Err(CommandError::Refused(error.to_string())),
        response => Ok(response),
    }
}

fn json_text(value: &Value) -> Vec<Content> {
    text(value.to_string())
}

fn unexpected(response: &AppsResponse) -> CommandError {
    CommandError::Refused(format!("unexpected answer {response:?}"))
}

async fn list() -> Result<Vec<Content>, CommandError> {
    let apps = match request(AppsRequest::List).await? {
        AppsResponse::Apps(apps) => apps,
        other => return Err(unexpected(&other)),
    };
    let mut listed = Vec::with_capacity(apps.len());
    for manifest in apps {
        let mut entry = json!(manifest);
        if manifest.has_backend {
            entry["backend"] = backend_status(&manifest.slug).await?;
        }
        listed.push(entry);
    }
    Ok(json_text(&Value::Array(listed)))
}

async fn backend_status(slug: &str) -> Result<Value, CommandError> {
    match request(AppsRequest::BackendStatus {
        slug: slug.to_owned(),
    })
    .await?
    {
        AppsResponse::BackendStatus(status) => Ok(json!(status)),
        other => Err(unexpected(&other)),
    }
}

async fn backend(manifest: &AppManifest) -> Result<Value, CommandError> {
    let status = backend_status(&manifest.slug).await?;
    match request(AppsRequest::BackendLogs {
        slug: manifest.slug.clone(),
    })
    .await?
    {
        AppsResponse::BackendLogs { build, runtime } => Ok(json!({
            "status": status,
            "build_log": build,
            "runtime_log": runtime,
        })),
        other => Err(unexpected(&other)),
    }
}

async fn get(arguments: GetArguments) -> Result<Vec<Content>, CommandError> {
    let contents = arguments.contents.unwrap_or(true);
    let response = request(AppsRequest::Get {
        slug: arguments.slug.clone(),
        contents,
    })
    .await?;
    let AppsResponse::App {
        manifest,
        files,
        contents: bodies,
    } = response
    else {
        return Err(unexpected(&response));
    };
    let files: Vec<Value> = files
        .into_iter()
        .map(|info| {
            let mut entry = json!({ "path": info.path, "bytes": info.bytes });
            if let Some(body) = bodies.iter().find(|body| body.path == info.path) {
                let (content, encoding) = match std::str::from_utf8(&body.content) {
                    Ok(utf8) => (utf8.to_owned(), "utf8"),
                    Err(_) => (STANDARD.encode(&body.content), "base64"),
                };
                entry["content"] = json!(content);
                entry["encoding"] = json!(encoding);
            }
            entry
        })
        .collect();
    let mut app = json!({ "manifest": manifest, "files": files });
    if manifest.has_backend {
        app["backend"] = backend(&manifest).await?;
    }
    if arguments.storage.unwrap_or(false) {
        match request(AppsRequest::KvList {
            slug: arguments.slug,
        })
        .await?
        {
            AppsResponse::Kv(entries) => app["storage"] = json!(entries),
            other => return Err(unexpected(&other)),
        }
    }
    Ok(json_text(&app))
}

async fn create(arguments: CreateArguments) -> Result<Vec<Content>, CommandError> {
    match request(create_request(arguments, creator()?)?).await? {
        AppsResponse::Manifest(manifest) => Ok(json_text(&json!(manifest))),
        other => Err(unexpected(&other)),
    }
}

async fn update(arguments: UpdateArguments) -> Result<Vec<Content>, CommandError> {
    match request(update_request(arguments)?).await? {
        AppsResponse::Manifest(manifest) => Ok(json_text(&json!(manifest))),
        other => Err(unexpected(&other)),
    }
}

async fn backend_call(arguments: CallArguments) -> Result<Vec<Content>, CommandError> {
    let params = arguments.params.unwrap_or_else(|| json!({}));
    match request(AppsRequest::BackendCall {
        slug: arguments.slug,
        method: arguments.method,
        params: params.to_string(),
    })
    .await?
    {
        AppsResponse::BackendResult(result) => Ok(text(result)),
        other => Err(unexpected(&other)),
    }
}

async fn backend_restart(arguments: SlugArguments) -> Result<Vec<Content>, CommandError> {
    match request(AppsRequest::BackendRestart {
        slug: arguments.slug,
    })
    .await?
    {
        AppsResponse::BackendStatus(status) => Ok(json_text(&json!(status))),
        other => Err(unexpected(&other)),
    }
}

async fn delete(arguments: SlugArguments) -> Result<Vec<Content>, CommandError> {
    let slug = arguments.slug;
    match request(AppsRequest::Delete { slug: slug.clone() }).await? {
        AppsResponse::Deleted => Ok(text(format!("Deleted app {slug}."))),
        other => Err(unexpected(&other)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse<T: for<'de> Deserialize<'de>>(value: Value) -> T {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn create_takes_html_or_files_and_decodes_base64_assets() {
        let request = create_request(
            parse(json!({
                "slug": "notes",
                "name": "Notes",
                "html": "<h1>Notes</h1>",
                "files": [
                    { "path": "app.js", "content": "1" },
                    { "path": "logo.png", "content": "AAEC", "encoding": "base64" },
                ],
            })),
            Some(BotId(9)),
        )
        .unwrap();
        let AppsRequest::Create {
            draft,
            created_by_bot,
        } = request
        else {
            panic!("expected a create request");
        };
        assert_eq!(created_by_bot, Some(BotId(9)));
        assert_eq!(draft.entry, None);
        assert!(!draft.background);
        assert_eq!(
            draft
                .files
                .iter()
                .map(|file| (file.path.as_str(), file.content.clone()))
                .collect::<Vec<_>>(),
            [
                ("app.js", b"1".to_vec()),
                ("logo.png", vec![0, 1, 2]),
                ("index.html", b"<h1>Notes</h1>".to_vec()),
            ]
        );
        assert!(
            create_request(
                parse(json!({
                    "slug": "x",
                    "name": "X",
                    "html": "a",
                    "files": [{ "path": "index.html", "content": "b" }],
                })),
                None,
            )
            .is_err()
        );
        assert!(
            create_request(
                parse(json!({
                    "slug": "x",
                    "name": "X",
                    "files": [{ "path": "a.png", "content": "%%", "encoding": "base64" }],
                })),
                None,
            )
            .is_err()
        );
        assert!(
            serde_json::from_value::<CreateArguments>(
                json!({ "slug": "x", "name": "X", "extra": 1 })
            )
            .is_err()
        );
    }

    #[test]
    fn update_keeps_omitted_fields_untouched() {
        let AppsRequest::Update { slug, patch } = update_request(parse(json!({
            "slug": "notes",
            "html": "<p>v2</p>",
            "remove": ["old.js"],
        })))
        .unwrap() else {
            panic!("expected an update request");
        };
        assert_eq!(slug, "notes");
        assert_eq!(patch.name, None);
        assert_eq!(patch.tags, None);
        assert!(!patch.replace_files);
        assert_eq!(patch.remove, ["old.js"]);
        assert_eq!(patch.background, None);
        assert_eq!(patch.files[0].path, "index.html");
    }

    #[test]
    fn the_app_tools_are_listed_with_their_names() {
        let names: Vec<&str> = tools().iter().map(|tool| tool.name).collect();
        assert_eq!(
            names,
            [
                "app_list",
                "app_get",
                "app_create",
                "app_update",
                "app_backend_call",
                "app_backend_restart",
                "app_delete"
            ]
        );
    }
}
