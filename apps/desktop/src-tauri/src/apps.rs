use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use mango_client::apps::{read_file, send};
use mango_client::{Client, ClientError};
use mango_protocol::apps::{
    AppDraft, AppFile, AppManifest, AppPatch, Apps, AppsError, AppsEvent, AppsRequest,
    AppsResponse, BackendState, BackendStatus,
};
use mango_protocol::{FamilyId, RequestError};
use serde::{Deserialize, Serialize};
use tauri::http::{Request, Response, StatusCode, Uri, header};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Runtime, State};
use tokio::task::JoinHandle;

use crate::config::PlaceId;
use crate::place::{CommandError, Connector, Places};

pub const SCHEME: &str = "mangoapp";
const TOKEN_QUERY: &str = "mango-token";
const TOKEN_BYTES: usize = 24;
const FILE_TIMEOUT: Duration = Duration::from_secs(20);
const RUNTIME: &str = include_str!("../../src/apps/frame-runtime.js");
const BASE_STYLE: &str = "html,body{margin:0}body{background:var(--mango-bg);color:var(--mango-text);font-family:var(--mango-font)}";
const UNSUPPORTED: &str = "this machine's daemon has no Mango Apps yet; update it";
const BACKEND_DIR: &str = "backend";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppDto {
    slug: String,
    name: String,
    description: String,
    icon: String,
    entry: String,
    tags: Vec<String>,
    created_at_ms: u64,
    updated_at_ms: u64,
    created_by_bot: Option<u64>,
    file_count: u32,
    total_bytes: u64,
    background: bool,
    has_backend: bool,
}

impl From<AppManifest> for AppDto {
    fn from(manifest: AppManifest) -> Self {
        Self {
            slug: manifest.slug,
            name: manifest.name,
            description: manifest.description,
            icon: manifest.icon,
            entry: manifest.entry,
            tags: manifest.tags,
            created_at_ms: manifest.created_at_ms,
            updated_at_ms: manifest.updated_at_ms,
            created_by_bot: manifest.created_by_bot.map(|bot| bot.0),
            file_count: manifest.file_count,
            total_bytes: manifest.total_bytes,
            background: manifest.background,
            has_backend: manifest.has_backend,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendStatusDto {
    state: &'static str,
    error: Option<String>,
    updated_at_ms: u64,
}

impl From<BackendStatus> for BackendStatusDto {
    fn from(status: BackendStatus) -> Self {
        Self {
            state: match status.state {
                BackendState::Building => "building",
                BackendState::Running => "running",
                BackendState::Stopped => "stopped",
                BackendState::Failed => "failed",
            },
            error: status.error,
            updated_at_ms: status.updated_at_ms,
        }
    }
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct BackendLogsDto {
    build: String,
    runtime: String,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppListing {
    apps: Vec<AppDto>,
    unsupported: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppFileDto {
    path: String,
    bytes: u64,
    text: Option<String>,
    base64: Option<String>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct AppDetailDto {
    app: AppDto,
    files: Vec<AppFileDto>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FileInput {
    path: String,
    text: Option<String>,
    base64: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DraftInput {
    slug: String,
    name: String,
    description: Option<String>,
    icon: Option<String>,
    entry: Option<String>,
    tags: Option<Vec<String>>,
    files: Vec<FileInput>,
    background: Option<bool>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PatchInput {
    name: Option<String>,
    description: Option<String>,
    icon: Option<String>,
    entry: Option<String>,
    tags: Option<Vec<String>>,
    files: Option<Vec<FileInput>>,
    remove: Option<Vec<String>>,
    replace_files: Option<bool>,
    background: Option<bool>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct KvEntryDto {
    key: String,
    value: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum AppsEventDto {
    Changed {
        app: AppDto,
    },
    Removed {
        slug: String,
    },
    Resync,
    Ended {
        reason: String,
    },
    BackendStatus {
        slug: String,
        status: BackendStatusDto,
    },
    BackendEvent {
        slug: String,
        event: String,
        data: String,
    },
}

impl From<AppsEvent> for AppsEventDto {
    fn from(event: AppsEvent) -> Self {
        match event {
            AppsEvent::Changed(manifest) => Self::Changed {
                app: manifest.into(),
            },
            AppsEvent::Removed { slug } => Self::Removed { slug },
            AppsEvent::Resync => Self::Resync,
            AppsEvent::BackendStatus { slug, status } => Self::BackendStatus {
                slug,
                status: status.into(),
            },
            AppsEvent::BackendEvent { slug, event, data } => {
                Self::BackendEvent { slug, event, data }
            }
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FrameTheme {
    dark: bool,
    tokens: HashMap<String, String>,
}

#[derive(Default)]
pub struct AppWatchers {
    next: AtomicU64,
    tasks: Arc<Mutex<HashMap<u64, JoinHandle<()>>>>,
}

impl AppWatchers {
    fn tasks(&self) -> MutexGuard<'_, HashMap<u64, JoinHandle<()>>> {
        self.tasks.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Drop for AppWatchers {
    fn drop(&mut self) {
        for (_, task) in self.tasks().drain() {
            task.abort();
        }
    }
}

struct Frame {
    place: PlaceId,
    slug: String,
    entry: String,
    head: String,
}

#[derive(Default)]
pub struct AppFrames(Mutex<HashMap<String, Frame>>);

impl AppFrames {
    fn frames(&self) -> MutexGuard<'_, HashMap<String, Frame>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn head(&self, token: &str, place: &PlaceId, slug: &str, path: &str) -> Option<String> {
        self.frames()
            .get(token)
            .filter(|frame| frame.place == *place && frame.slug == slug && frame.entry == path)
            .map(|frame| frame.head.clone())
    }
}

#[tauri::command]
pub async fn apps_list(
    places: State<'_, Places>,
    place: PlaceId,
) -> Result<AppListing, CommandError> {
    let mut client = places.connector(place)?.connect().await?;
    match client.request::<Apps>(AppsRequest::List).await {
        Ok(AppsResponse::Apps(apps)) => Ok(AppListing {
            apps: apps.into_iter().map(AppDto::from).collect(),
            unsupported: false,
        }),
        Ok(response) => Err(refused(response)),
        Err(error) if unsupported(&error) => Ok(AppListing {
            apps: Vec::new(),
            unsupported: true,
        }),
        Err(error) => Err(error.into()),
    }
}

#[tauri::command]
pub async fn app_get(
    places: State<'_, Places>,
    place: PlaceId,
    slug: String,
) -> Result<AppDetailDto, CommandError> {
    let response = request(
        &places.connector(place)?,
        AppsRequest::Get {
            slug,
            contents: true,
        },
    )
    .await?;
    let AppsResponse::App {
        manifest,
        files,
        contents,
    } = response
    else {
        return Err(CommandError::Unexpected);
    };
    let mut bodies: HashMap<String, Vec<u8>> = contents
        .into_iter()
        .map(|file| (file.path, file.content))
        .collect();
    Ok(AppDetailDto {
        app: manifest.into(),
        files: files
            .into_iter()
            .map(|info| {
                let (text, base64) = match bodies.remove(&info.path).map(String::from_utf8) {
                    Some(Ok(text)) => (Some(text), None),
                    Some(Err(binary)) => (None, Some(STANDARD.encode(binary.into_bytes()))),
                    None => (None, None),
                };
                AppFileDto {
                    path: info.path,
                    bytes: info.bytes,
                    text,
                    base64,
                }
            })
            .collect(),
    })
}

#[tauri::command]
pub async fn app_create(
    places: State<'_, Places>,
    place: PlaceId,
    draft: DraftInput,
) -> Result<AppDto, CommandError> {
    let request_body = AppsRequest::Create {
        draft: AppDraft {
            slug: draft.slug,
            name: draft.name,
            description: draft.description.unwrap_or_default(),
            icon: draft.icon.unwrap_or_default(),
            entry: draft.entry,
            tags: draft.tags.unwrap_or_default(),
            files: app_files(draft.files)?,
            uploads: Vec::new(),
            background: draft.background.unwrap_or(false),
        },
        created_by_bot: None,
    };
    manifest(request(&places.connector(place)?, request_body).await?)
}

#[tauri::command]
pub async fn app_update(
    places: State<'_, Places>,
    place: PlaceId,
    slug: String,
    patch: PatchInput,
) -> Result<AppDto, CommandError> {
    let request_body = AppsRequest::Update {
        slug,
        patch: AppPatch {
            name: patch.name,
            description: patch.description,
            icon: patch.icon,
            entry: patch.entry,
            tags: patch.tags,
            files: app_files(patch.files.unwrap_or_default())?,
            uploads: Vec::new(),
            remove: patch.remove.unwrap_or_default(),
            replace_files: patch.replace_files.unwrap_or(false),
            background: patch.background,
        },
    };
    manifest(request(&places.connector(place)?, request_body).await?)
}

#[tauri::command]
pub async fn app_delete(
    places: State<'_, Places>,
    place: PlaceId,
    slug: String,
) -> Result<(), CommandError> {
    match request(&places.connector(place)?, AppsRequest::Delete { slug }).await? {
        AppsResponse::Deleted => Ok(()),
        _ => Err(CommandError::Unexpected),
    }
}

#[tauri::command]
pub async fn app_kv_list(
    places: State<'_, Places>,
    place: PlaceId,
    slug: String,
) -> Result<Vec<KvEntryDto>, CommandError> {
    match request(&places.connector(place)?, AppsRequest::KvList { slug }).await? {
        AppsResponse::Kv(entries) => Ok(entries
            .into_iter()
            .map(|entry| KvEntryDto {
                key: entry.key,
                value: entry.value,
            })
            .collect()),
        _ => Err(CommandError::Unexpected),
    }
}

#[tauri::command]
pub async fn app_kv_get(
    places: State<'_, Places>,
    place: PlaceId,
    slug: String,
    key: String,
) -> Result<Option<String>, CommandError> {
    match request(&places.connector(place)?, AppsRequest::KvGet { slug, key }).await? {
        AppsResponse::Value(value) => Ok(value),
        _ => Err(CommandError::Unexpected),
    }
}

#[tauri::command]
pub async fn app_kv_set(
    places: State<'_, Places>,
    place: PlaceId,
    slug: String,
    key: String,
    value: String,
) -> Result<(), CommandError> {
    stored(
        request(
            &places.connector(place)?,
            AppsRequest::KvSet { slug, key, value },
        )
        .await?,
    )
}

#[tauri::command]
pub async fn app_kv_delete(
    places: State<'_, Places>,
    place: PlaceId,
    slug: String,
    key: String,
) -> Result<(), CommandError> {
    stored(
        request(
            &places.connector(place)?,
            AppsRequest::KvDelete { slug, key },
        )
        .await?,
    )
}

#[tauri::command]
pub async fn app_kv_clear(
    places: State<'_, Places>,
    place: PlaceId,
    slug: String,
) -> Result<(), CommandError> {
    stored(request(&places.connector(place)?, AppsRequest::KvClear { slug }).await?)
}

#[tauri::command]
pub async fn app_backend_status(
    places: State<'_, Places>,
    place: PlaceId,
    slug: String,
) -> Result<BackendStatusDto, CommandError> {
    backend_status(
        request(
            &places.connector(place)?,
            AppsRequest::BackendStatus { slug },
        )
        .await?,
    )
}

#[tauri::command]
pub async fn app_backend_logs(
    places: State<'_, Places>,
    place: PlaceId,
    slug: String,
) -> Result<BackendLogsDto, CommandError> {
    match request(&places.connector(place)?, AppsRequest::BackendLogs { slug }).await? {
        AppsResponse::BackendLogs { build, runtime } => Ok(BackendLogsDto { build, runtime }),
        _ => Err(CommandError::Unexpected),
    }
}

#[tauri::command]
pub async fn app_backend_call(
    places: State<'_, Places>,
    place: PlaceId,
    slug: String,
    method: String,
    params: String,
) -> Result<String, CommandError> {
    let body = AppsRequest::BackendCall {
        slug,
        method,
        params,
    };
    match request(&places.connector(place)?, body).await? {
        AppsResponse::BackendResult(result) => Ok(result),
        _ => Err(CommandError::Unexpected),
    }
}

#[tauri::command]
pub async fn app_backend_restart(
    places: State<'_, Places>,
    place: PlaceId,
    slug: String,
) -> Result<BackendStatusDto, CommandError> {
    backend_status(
        request(
            &places.connector(place)?,
            AppsRequest::BackendRestart { slug },
        )
        .await?,
    )
}

#[tauri::command]
pub async fn apps_watch(
    places: State<'_, Places>,
    watchers: State<'_, AppWatchers>,
    place: PlaceId,
    events: Channel<AppsEventDto>,
) -> Result<u64, CommandError> {
    let connector = places.connector(place)?;
    let id = watchers.next.fetch_add(1, Ordering::Relaxed) + 1;
    let tasks = watchers.tasks.clone();
    let (ready, started) = tokio::sync::oneshot::channel();
    {
        let mut running = watchers.tasks();
        let task = tokio::spawn(async move {
            let reason = follow(connector, &events, ready).await;
            if let Some(reason) = reason {
                let _ = events.send(AppsEventDto::Ended { reason });
            }
            tasks
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .remove(&id);
        });
        running.insert(id, task);
    }
    match started.await {
        Ok(Ok(())) => Ok(id),
        Ok(Err(error)) => Err(error),
        Err(_) => Err(CommandError::Refused(
            "the apps watch ended before starting".to_owned(),
        )),
    }
}

#[tauri::command]
pub fn apps_unwatch(watchers: State<'_, AppWatchers>, watcher: u64) {
    if let Some(task) = watchers.tasks().remove(&watcher) {
        task.abort();
    }
}

#[tauri::command]
pub fn app_frame_open(
    frames: State<'_, AppFrames>,
    place: PlaceId,
    slug: String,
    entry: String,
    name: String,
    theme: FrameTheme,
) -> Result<String, CommandError> {
    let token = random_token()?;
    let head = frame_head(&token, &place, &slug, &name, &theme);
    frames.frames().insert(
        token.clone(),
        Frame {
            place,
            slug,
            entry,
            head,
        },
    );
    Ok(token)
}

#[tauri::command]
pub fn app_frame_close(frames: State<'_, AppFrames>, token: String) {
    frames.frames().remove(&token);
}

pub async fn serve<R: Runtime>(app: &AppHandle<R>, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let Some(file_request) = FileRequest::parse(request.uri()) else {
        return status(StatusCode::BAD_REQUEST);
    };
    if is_backend(&file_request.path) {
        return status(StatusCode::NOT_FOUND);
    }
    let head = if is_html(&file_request.path) {
        let frames = app.state::<AppFrames>();
        match file_request.token.as_deref().and_then(|token| {
            frames.head(
                token,
                &file_request.place,
                &file_request.slug,
                &file_request.path,
            )
        }) {
            Some(head) => Some(head),
            None => return status(StatusCode::FORBIDDEN),
        }
    } else {
        None
    };
    let Ok(connector) = app.state::<Places>().connector(file_request.place.clone()) else {
        return status(StatusCode::NOT_FOUND);
    };
    match fetch(&connector, &file_request.slug, &file_request.path).await {
        Ok(file) => {
            let body = match head {
                Some(head) => inject(&String::from_utf8_lossy(&file.content), &head).into_bytes(),
                None => file.content,
            };
            file_response(&file_request, body)
        }
        Err(code) => status(code),
    }
}

async fn fetch(connector: &Connector, slug: &str, path: &str) -> Result<AppFile, StatusCode> {
    let mut client = tokio::time::timeout(FILE_TIMEOUT, connector.connect())
        .await
        .map_err(|_| StatusCode::GATEWAY_TIMEOUT)?
        .map_err(|_| StatusCode::BAD_GATEWAY)?;
    read_body(&mut client, slug, path).await
}

async fn read_body(client: &mut Client, slug: &str, path: &str) -> Result<AppFile, StatusCode> {
    match read_file(client, slug, path, FILE_TIMEOUT).await {
        Ok(AppsResponse::File(file)) => Ok(file),
        Err(ClientError::Io(error)) if error.kind() == std::io::ErrorKind::TimedOut => {
            Err(StatusCode::GATEWAY_TIMEOUT)
        }
        Ok(AppsResponse::Error(
            AppsError::UnknownApp(_)
            | AppsError::UnknownFile(_)
            | AppsError::InvalidPath(_)
            | AppsError::InvalidSlug(_),
        )) => Err(StatusCode::NOT_FOUND),
        Err(error) if unsupported(&error) => Err(StatusCode::NOT_IMPLEMENTED),
        _ => Err(StatusCode::BAD_GATEWAY),
    }
}

#[derive(Debug, PartialEq, Eq)]
struct FileRequest {
    place: PlaceId,
    slug: String,
    path: String,
    token: Option<String>,
    scope: String,
}

impl FileRequest {
    fn parse(uri: &Uri) -> Option<Self> {
        let mut segments = uri.path().trim_start_matches('/').splitn(3, '/');
        let place = PlaceId::parse(segments.next()?).ok()?;
        let slug = segments.next().filter(|slug| !slug.is_empty())?.to_owned();
        let path = percent_encoding::percent_decode_str(segments.next()?)
            .decode_utf8()
            .ok()?
            .into_owned();
        if path.is_empty() || slug.contains('%') {
            return None;
        }
        let token = uri.query().and_then(|query| {
            query.split('&').find_map(|pair| {
                pair.strip_prefix(TOKEN_QUERY)
                    .and_then(|rest| rest.strip_prefix('='))
                    .map(str::to_owned)
            })
        });
        let scope = format!(
            "{}://{}/{}/{slug}/",
            uri.scheme_str()?,
            uri.host()?,
            place.as_str()
        );
        Some(Self {
            place,
            slug,
            path,
            token,
            scope,
        })
    }
}

fn file_response(file_request: &FileRequest, body: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .header(header::CONTENT_TYPE, content_type(&file_request.path))
        .header(
            header::CONTENT_SECURITY_POLICY,
            frame_policy(&file_request.scope),
        )
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::REFERRER_POLICY, "no-referrer")
        .body(body)
        .unwrap_or_else(|_| status(StatusCode::INTERNAL_SERVER_ERROR))
}

fn frame_policy(scope: &str) -> String {
    format!(
        "default-src 'none'; script-src {scope} 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob: data:; style-src {scope} 'unsafe-inline' data:; img-src {scope} data: blob:; font-src {scope} data:; media-src {scope} data: blob:; connect-src {scope} data: blob:; worker-src blob:; frame-src 'none'; form-action 'none'; base-uri 'none'; sandbox allow-scripts allow-forms allow-modals"
    )
}

fn status(code: StatusCode) -> Response<Vec<u8>> {
    let mut response = Response::new(Vec::new());
    *response.status_mut() = code;
    response
}

fn is_backend(path: &str) -> bool {
    path.split('/')
        .next()
        .is_some_and(|first| first.eq_ignore_ascii_case(BACKEND_DIR))
}

fn is_html(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".html") || lower.ends_with(".htm")
}

fn content_type(path: &str) -> &'static str {
    let extension = path
        .rsplit_once('.')
        .map(|(_, extension)| extension.to_ascii_lowercase())
        .unwrap_or_default();
    match extension.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "wasm" => "application/wasm",
        "txt" | "md" => "text/plain; charset=utf-8",
        "csv" => "text/csv; charset=utf-8",
        "xml" => "application/xml",
        _ => "application/octet-stream",
    }
}

fn frame_head(token: &str, place: &PlaceId, slug: &str, name: &str, theme: &FrameTheme) -> String {
    let mut tokens: Vec<(&String, &String)> = theme
        .tokens
        .iter()
        .filter(|(key, value)| safe_token(key, value))
        .collect();
    tokens.sort();
    let variables: String = tokens
        .into_iter()
        .map(|(key, value)| format!("{key}:{value};"))
        .collect();
    let scheme = if theme.dark { "dark" } else { "light" };
    let boot = serde_json::json!({
        "slug": slug,
        "name": name,
        "place": place.as_str(),
        "theme": scheme,
    })
    .to_string();
    format!(
        "<style data-mango-theme>:root{{{variables}color-scheme:{scheme}}}{BASE_STYLE}</style><script data-mango-token=\"{token}\" data-mango-app=\"{}\">{RUNTIME}</script>",
        escape_attribute(&boot)
    )
}

fn safe_token(key: &str, value: &str) -> bool {
    let key_ok = key.strip_prefix("--mango-").is_some_and(|name| {
        !name.is_empty()
            && name
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
    });
    let value_ok = !value.is_empty()
        && value.len() <= 256
        && !value
            .chars()
            .any(|c| matches!(c, '<' | '>' | '{' | '}' | ';' | '\\') || c.is_control());
    key_ok && value_ok
}

fn escape_attribute(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn inject(document: &str, head: &str) -> String {
    let at = insertion_point(document);
    format!("{}{head}{}", &document[..at], &document[at..])
}

fn insertion_point(document: &str) -> usize {
    let lower = document.to_ascii_lowercase();
    let mut index = if lower.starts_with('\u{feff}') { 3 } else { 0 };
    loop {
        index += lower[index..].len() - lower[index..].trim_start().len();
        let rest = &lower[index..];
        if rest.starts_with("<!--") {
            match rest.find("-->") {
                Some(end) => index += end + 3,
                None => return index,
            }
        } else if rest.starts_with("<!doctype") || is_tag(rest, "html") {
            match rest.find('>') {
                Some(end) => index += end + 1,
                None => return index,
            }
        } else if is_tag(rest, "head") {
            return rest.find('>').map_or(index, |end| index + end + 1);
        } else {
            return index;
        }
    }
}

fn is_tag(rest: &str, name: &str) -> bool {
    rest.strip_prefix('<')
        .and_then(|after| after.strip_prefix(name))
        .is_some_and(|after| {
            after.starts_with(|c: char| c == '>' || c == '/' || c.is_ascii_whitespace())
        })
}

fn random_token() -> Result<String, CommandError> {
    let mut bytes = [0_u8; TOKEN_BYTES];
    getrandom::fill(&mut bytes).map_err(|error| {
        CommandError::Refused(format!("no randomness for the app frame: {error}"))
    })?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

async fn follow(
    connector: Connector,
    events: &Channel<AppsEventDto>,
    ready: tokio::sync::oneshot::Sender<Result<(), CommandError>>,
) -> Option<String> {
    let mut client = match connector.connect().await {
        Ok(client) => client,
        Err(error) => {
            let _ = ready.send(Err(error.into()));
            return None;
        }
    };
    let mut stream = match client.request_stream::<Apps>(AppsRequest::Watch).await {
        Ok((AppsResponse::Watching, stream)) => stream,
        Ok((response, _)) => {
            let _ = ready.send(Err(refused(response)));
            return None;
        }
        Err(error) if unsupported(&error) => {
            let _ = ready.send(Err(CommandError::Refused(UNSUPPORTED.to_owned())));
            return None;
        }
        Err(error) => {
            let _ = ready.send(Err(error.into()));
            return None;
        }
    };
    let _ = ready.send(Ok(()));
    loop {
        match stream.next().await {
            Some(Ok(event)) => {
                if events.send(event.into()).is_err() {
                    return None;
                }
            }
            Some(Err(error)) => return Some(error.to_string()),
            None => return Some("the daemon closed the apps watch".to_owned()),
        }
    }
}

fn app_files(files: Vec<FileInput>) -> Result<Vec<AppFile>, CommandError> {
    files
        .into_iter()
        .map(|file| {
            let content = match (file.text, file.base64) {
                (Some(text), None) => text.into_bytes(),
                (None, Some(encoded)) => STANDARD
                    .decode(encoded)
                    .map_err(|_| CommandError::BadInput("app file base64"))?,
                _ => return Err(CommandError::BadInput("app file needs text or base64")),
            };
            Ok(AppFile {
                path: file.path,
                content,
            })
        })
        .collect()
}

async fn request(connector: &Connector, body: AppsRequest) -> Result<AppsResponse, CommandError> {
    let mut client = connector.connect().await?;
    match send(&mut client, body).await {
        Ok(AppsResponse::Error(error)) => Err(CommandError::Refused(error.to_string())),
        Ok(response) => Ok(response),
        Err(error) if unsupported(&error) => Err(CommandError::Refused(UNSUPPORTED.to_owned())),
        Err(error) => Err(error.into()),
    }
}

fn unsupported(error: &ClientError) -> bool {
    match error {
        ClientError::Failure(RequestError::UnsupportedFamily(family)) => *family == FamilyId::APPS,
        ClientError::Failure(RequestError::FamilyVersionMismatch(mismatch)) => {
            mismatch.family == FamilyId::APPS
        }
        _ => false,
    }
}

fn refused(response: AppsResponse) -> CommandError {
    match response {
        AppsResponse::Error(error) => CommandError::Refused(error.to_string()),
        _ => CommandError::Unexpected,
    }
}

fn manifest(response: AppsResponse) -> Result<AppDto, CommandError> {
    match response {
        AppsResponse::Manifest(manifest) => Ok(manifest.into()),
        _ => Err(CommandError::Unexpected),
    }
}

fn backend_status(response: AppsResponse) -> Result<BackendStatusDto, CommandError> {
    match response {
        AppsResponse::BackendStatus(status) => Ok(status.into()),
        _ => Err(CommandError::Unexpected),
    }
}

fn stored(response: AppsResponse) -> Result<(), CommandError> {
    match response {
        AppsResponse::Stored => Ok(()),
        _ => Err(CommandError::Unexpected),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn theme() -> FrameTheme {
        FrameTheme {
            dark: true,
            tokens: HashMap::from([
                ("--mango-bg".to_owned(), "rgb(10 10 10)".to_owned()),
                (
                    "--mango-font".to_owned(),
                    "\"Inter\", sans-serif".to_owned(),
                ),
                ("--mango-evil".to_owned(), "red}</style><script>".to_owned()),
                ("color".to_owned(), "red".to_owned()),
            ]),
        }
    }

    #[test]
    fn file_requests_parse_place_slug_path_token_and_scope() {
        let uri: Uri =
            "mangoapp://localhost/vps-1/habit-tracker/assets/app%20x.js?mango-token=abc&x=1"
                .parse()
                .unwrap();
        assert_eq!(
            FileRequest::parse(&uri),
            Some(FileRequest {
                place: PlaceId::parse("vps-1").unwrap(),
                slug: "habit-tracker".to_owned(),
                path: "assets/app x.js".to_owned(),
                token: Some("abc".to_owned()),
                scope: "mangoapp://localhost/vps-1/habit-tracker/".to_owned(),
            })
        );
        let windows: Uri = "http://mangoapp.localhost/local/notes/index.html"
            .parse()
            .unwrap();
        let parsed = FileRequest::parse(&windows).unwrap();
        assert_eq!(parsed.scope, "http://mangoapp.localhost/local/notes/");
        assert_eq!(parsed.token, None);
        for bad in [
            "mangoapp://localhost/",
            "mangoapp://localhost/local/",
            "mangoapp://localhost/local/notes/",
            "mangoapp://localhost/Bad_Place/notes/index.html",
            "mangoapp://localhost/local/%2e%2e/index.html",
        ] {
            assert_eq!(FileRequest::parse(&bad.parse().unwrap()), None, "{bad}");
        }
    }

    #[test]
    fn the_runtime_goes_after_the_doctype_and_inside_the_head() {
        let head = "<!--mango-->";
        for (document, expected) in [
            (
                "<!doctype html><html><head><title>x</title></head>",
                "<!doctype html><html><head><!--mango--><title>x</title></head>",
            ),
            (
                "<!DOCTYPE html>\n<HTML lang=en>\n<Head data-x=\"1\">\n<b>",
                "<!DOCTYPE html>\n<HTML lang=en>\n<Head data-x=\"1\"><!--mango-->\n<b>",
            ),
            (
                "<!doctype html><body><p>no head</p>",
                "<!doctype html><!--mango--><body><p>no head</p>",
            ),
            (
                "<p>bare</p><script>const s = '<head>'</script>",
                "<!--mango--><p>bare</p><script>const s = '<head>'</script>",
            ),
            (
                "<!-- <head> --><!doctype html><header>",
                "<!-- <head> --><!doctype html><!--mango--><header>",
            ),
            ("<!doctype html>", "<!doctype html><!--mango-->"),
            ("\u{feff}<head>é", "\u{feff}<head><!--mango-->é"),
            ("", "<!--mango-->"),
        ] {
            assert_eq!(inject(document, head), expected, "{document:?}");
        }
    }

    #[test]
    fn the_frame_head_carries_safe_tokens_the_token_and_escaped_boot_data() {
        let head = frame_head(
            "deadbeef",
            &PlaceId::local(),
            "notes",
            "Ana's \"notes\" <b>",
            &theme(),
        );
        assert!(head.starts_with("<style data-mango-theme>:root{--mango-bg:rgb(10 10 10);--mango-font:\"Inter\", sans-serif;color-scheme:dark}"));
        assert!(!head.contains("evil"));
        assert!(!head.contains("color:red"));
        assert!(head.contains("data-mango-token=\"deadbeef\""));
        assert!(head.contains("data-mango-app=\"{&quot;name&quot;:&quot;Ana's \\&quot;notes\\&quot; &lt;b&gt;&quot;,&quot;place&quot;:&quot;local&quot;,&quot;slug&quot;:&quot;notes&quot;,&quot;theme&quot;:&quot;dark&quot;}\""));
        assert!(head.contains("window"));
        assert!(head.ends_with("</script>"));
    }

    #[test]
    fn app_documents_get_a_scoped_policy_with_no_network_and_a_sandbox() {
        let policy = frame_policy("mangoapp://localhost/local/notes/");
        assert!(policy.starts_with(
            "default-src 'none'; script-src mangoapp://localhost/local/notes/ 'unsafe-inline'"
        ));
        assert!(policy.contains("connect-src mangoapp://localhost/local/notes/ data: blob:;"));
        assert!(!policy.contains("https:"));
        assert!(!policy.contains(" mangoapp: "));
        assert!(policy.contains("frame-src 'none'"));
        assert!(policy.ends_with("sandbox allow-scripts allow-forms allow-modals"));
        assert_eq!(content_type("a/b.MJS"), "text/javascript; charset=utf-8");
        assert_eq!(content_type("data.bin"), "application/octet-stream");
        assert_eq!(content_type("noext"), "application/octet-stream");
    }

    #[test]
    fn backend_sources_are_never_served_to_the_frame() {
        for path in [
            "backend",
            "backend/Cargo.toml",
            "backend/src/main.rs",
            "Backend/Cargo.toml",
            "BACKEND/src/main.rs",
        ] {
            assert!(is_backend(path), "{path}");
        }
        let uri: Uri = "mangoapp://localhost/local/feed/backend%2Fsrc/main.rs"
            .parse()
            .unwrap();
        assert!(is_backend(&FileRequest::parse(&uri).unwrap().path));
        for path in [
            "index.html",
            "backends/x.js",
            "assets/backend/x.js",
            "backend.js",
        ] {
            assert!(!is_backend(path), "{path}");
        }
        assert!(
            frame_policy("mangoapp://localhost/local/feed/").starts_with("default-src 'none';")
        );
    }

    #[test]
    fn frame_tokens_only_open_their_own_app() {
        let frames = AppFrames::default();
        frames.frames().insert(
            "t1".to_owned(),
            Frame {
                place: PlaceId::local(),
                slug: "notes".to_owned(),
                entry: "index.html".to_owned(),
                head: "<h>".to_owned(),
            },
        );
        assert_eq!(
            frames.head("t1", &PlaceId::local(), "notes", "index.html"),
            Some("<h>".to_owned())
        );
        assert_eq!(
            frames.head("t1", &PlaceId::local(), "notes", "about.html"),
            None
        );
        assert_eq!(
            frames.head("t1", &PlaceId::local(), "other", "index.html"),
            None
        );
        assert_eq!(
            frames.head("t1", &PlaceId::host(), "notes", "index.html"),
            None
        );
        assert_eq!(
            frames.head("t2", &PlaceId::local(), "notes", "index.html"),
            None
        );
        assert_eq!(random_token().unwrap().len(), TOKEN_BYTES * 2);
        assert_ne!(random_token().unwrap(), random_token().unwrap());
    }

    #[test]
    fn editor_files_need_exactly_one_encoding() {
        let files = app_files(vec![
            FileInput {
                path: "index.html".to_owned(),
                text: Some("<p>".to_owned()),
                base64: None,
            },
            FileInput {
                path: "a.png".to_owned(),
                text: None,
                base64: Some("AAE=".to_owned()),
            },
        ])
        .unwrap();
        assert_eq!(files[1].content, [0, 1]);
        for (text, base64) in [
            (None, None),
            (Some("a".to_owned()), Some("AA==".to_owned())),
        ] {
            assert!(
                app_files(vec![FileInput {
                    path: "x".to_owned(),
                    text,
                    base64
                }])
                .is_err()
            );
        }
    }

    #[tokio::test]
    async fn served_files_larger_than_a_frame_arrive_whole() {
        use mango_daemon::{DaemonConfig, Services, serve_until};
        use mango_protocol::MAX_FRAME_LENGTH;

        let dir = std::env::temp_dir().join(format!("mango-apps-serve-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        std::os::unix::fs::DirBuilderExt::mode(&mut std::fs::DirBuilder::new(), 0o700)
            .create(&dir)
            .unwrap();
        let socket = dir.join("mango.sock");
        let services = Services::new()
            .with(mango_apps::AppsService::open(&dir.join("apps")).unwrap())
            .unwrap();
        let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
        let config = DaemonConfig {
            socket: socket.clone(),
            quic_port: None,
        };
        let daemon = tokio::spawn(serve_until(
            config,
            crate::test_daemon::NoNetwork,
            services,
            async {
                stopped.await.ok();
            },
        ));
        for _ in 0..500 {
            if socket.exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let mut client = Client::connect_unix(&socket).await.unwrap();
        let video: Vec<u8> = (0..MAX_FRAME_LENGTH + 5)
            .map(|index| (index % 253) as u8)
            .collect();
        let created = send(
            &mut client,
            AppsRequest::Create {
                draft: AppDraft {
                    slug: "film".to_owned(),
                    name: "Film".to_owned(),
                    description: String::new(),
                    icon: String::new(),
                    entry: None,
                    tags: Vec::new(),
                    files: vec![
                        AppFile {
                            path: "index.html".to_owned(),
                            content: b"<video src=clip.mp4>".to_vec(),
                        },
                        AppFile {
                            path: "clip.mp4".to_owned(),
                            content: video.clone(),
                        },
                    ],
                    uploads: Vec::new(),
                    background: false,
                },
                created_by_bot: None,
            },
        )
        .await
        .unwrap();
        assert!(matches!(created, AppsResponse::Manifest(_)));
        let served = read_body(&mut client, "film", "clip.mp4").await.unwrap();
        assert_eq!(served.content, video);
        assert_eq!(
            read_body(&mut client, "film", "missing.mp4").await,
            Err(StatusCode::NOT_FOUND)
        );
        drop(client);
        stop.send(()).unwrap();
        daemon.await.unwrap().unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
