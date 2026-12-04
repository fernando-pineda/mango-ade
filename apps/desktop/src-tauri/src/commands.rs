use std::path::PathBuf;
use std::sync::Arc;

use mango_client::ClientError;
use mango_display::family::OwnerInput;
use mango_protocol::RequestError;
use mango_protocol::bots::{Bot, BotId, BotSpec, BotsRequest, ListedBot, Model};
use mango_protocol::session::{
    AgentProviderInfo, ProviderAuthStatus, ProviderTransport, Session, SessionId, SessionRequest,
    SessionResponse,
};
use mango_vault::{Entry, EntryChange, EntrySummary};
use serde::Serialize;
#[cfg(not(target_os = "ios"))]
use tauri::WebviewWindow;
use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody, Request, Response};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_clipboard_manager::ClipboardExt;

use crate::attach::{Attachments, Size};
use crate::bots::{self, ChunkDto, HistoryDto, ProviderDto};
use crate::calls;
use crate::config::ConfigError;
use crate::config::PlaceId;
use crate::config::{self as settings_file, Settings, UsageCommand};
use crate::dictation::{DictationManager, OverlayToggle};
use crate::display::{
    ControlOutcome, DisplaySize, InputOutcome, PasteOutcome, ViewTarget, Viewers,
};
use crate::file_browser::{self, EntryDto, EntryKindDto, PreviewDto, TransferDto, Transfers};
use crate::files;
use crate::host::{self, HostDetailsDto, HostStatsDto, RunOutputDto, SkillCopyDto};
use crate::keep_alive::KeepAlive;
use crate::links;
use crate::media;
use crate::mods::{self, ModEntry};
use crate::paste::{self, PasteProgress};
use crate::permissions::{self, NotificationPermission};
use crate::place::{
    CommandError, DaemonUpdateResult, NewSession, PlaceSnapshot, Places, SessionDto, describe,
};
use crate::push::{self, PushEnvironment, PushStatusDto};
use crate::timeline::{self, TimelineEntryDto};
use crate::vault::{self, CopyOutcome};
#[cfg(not(target_os = "ios"))]
use crate::zoom;
use crate::zoom::{Zoom, ZoomChange, ZoomError};

#[tauri::command]
pub fn places(places: State<'_, Places>) -> Vec<PlaceSnapshot> {
    places.snapshots()
}

#[tauri::command]
pub async fn create_session(
    places: State<'_, Places>,
    place: PlaceId,
    parent: Option<u64>,
    name: String,
    cwd: Option<String>,
    command: Vec<String>,
) -> Result<SessionDto, CommandError> {
    let session = NewSession {
        parent: parent.map(SessionId),
        name,
        cwd,
        command,
    };
    places.create(place, session).await
}

#[tauri::command]
pub async fn create_bot_worker(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
    name: String,
    cwd: Option<String>,
    command: Vec<String>,
) -> Result<SessionDto, CommandError> {
    let info = bots::create_worker(&places.connector(place.clone())?, bot, name, cwd, command)
        .await
        .map_err(|error| match error {
            CommandError::Client(ClientError::Failure(RequestError::Malformed)) => {
                CommandError::Refused(format!("Update the daemon on {place} to create workers."))
            }
            error => error,
        })?;
    let mut session = SessionDto::from(info);
    session.owner_bot = Some(bot);
    Ok(session)
}

#[tauri::command]
pub async fn close_session(
    places: State<'_, Places>,
    place: PlaceId,
    session: u64,
) -> Result<(), CommandError> {
    places.close(place, SessionId(session)).await
}

#[tauri::command]
pub async fn rename_session(
    places: State<'_, Places>,
    place: PlaceId,
    session: u64,
    name: String,
) -> Result<(), CommandError> {
    places.rename(place, SessionId(session), name).await
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentProviderDto {
    pub id: String,
    pub label: String,
    pub program: String,
    pub binary_path: Option<String>,
    pub installed: bool,
    pub auth_status: ProviderAuthStatus,
    pub default_command: Vec<String>,
    pub login_hint: Option<String>,
    pub install_hint: Option<String>,
    pub transports: Vec<ProviderTransport>,
}

impl From<AgentProviderInfo> for AgentProviderDto {
    fn from(info: AgentProviderInfo) -> Self {
        Self {
            id: info.id,
            label: info.label,
            program: info.program,
            binary_path: info.binary_path,
            installed: info.installed,
            auth_status: info.auth_status,
            default_command: info.default_command,
            login_hint: info.login_hint,
            install_hint: info.install_hint,
            transports: info.transports,
        }
    }
}

#[tauri::command]
pub async fn agent_providers(
    places: State<'_, Places>,
    place: PlaceId,
) -> Result<Vec<AgentProviderDto>, CommandError> {
    let mut client = places.connector(place)?.connect().await?;
    match client.request::<Session>(SessionRequest::Providers).await? {
        SessionResponse::Providers(providers) => {
            Ok(providers.into_iter().map(AgentProviderDto::from).collect())
        }
        SessionResponse::Error(error) => Err(CommandError::Refused(describe(&error))),
        _ => Err(CommandError::Unexpected),
    }
}

#[tauri::command]
pub async fn session_timeline(
    places: State<'_, Places>,
    place: PlaceId,
    session: u64,
) -> Result<Vec<TimelineEntryDto>, CommandError> {
    timeline::timeline(&places.connector(place)?, SessionId(session)).await
}

#[tauri::command]
pub async fn home_dir(places: State<'_, Places>, place: PlaceId) -> Result<String, CommandError> {
    files::home(&places.connector(place)?).await
}

#[tauri::command]
pub async fn host_stats(
    places: State<'_, Places>,
    place: PlaceId,
) -> Result<HostStatsDto, CommandError> {
    host::stats(&places.connector(place)?).await
}

#[tauri::command]
pub async fn list_folders(
    places: State<'_, Places>,
    place: PlaceId,
    path: PathBuf,
) -> Result<Vec<String>, CommandError> {
    files::folders(&places.connector(place)?, path).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn attach(
    places: State<'_, Places>,
    attachments: State<'_, Attachments>,
    place: PlaceId,
    session: u64,
    cols: u16,
    rows: u16,
    mobile: Option<bool>,
    output: Channel<InvokeResponseBody>,
) -> Result<u64, CommandError> {
    let size = terminal_size(cols, rows)?;
    let connector = places.connector(place.clone())?;
    let is_mobile = mobile.unwrap_or(cfg!(target_os = "ios"));
    let sink = Arc::new(move |frame: Vec<u8>| output.send(InvokeResponseBody::Raw(frame)).is_ok());
    Ok(attachments.attach(place, connector, SessionId(session), size, is_mobile, sink))
}

#[tauri::command]
pub fn detach(attachments: State<'_, Attachments>, attachment: u64) {
    attachments.detach(attachment);
}

#[tauri::command]
pub async fn display_watch(
    places: State<'_, Places>,
    viewers: State<'_, Viewers>,
    target: ViewTarget,
    browser: bool,
    size: Option<DisplaySize>,
    output: Channel<InvokeResponseBody>,
) -> Result<u64, CommandError> {
    let sink = Arc::new(move |frame: Vec<u8>| output.send(InvokeResponseBody::Raw(frame)).is_ok());
    viewers.watch(&places, target, browser, size, sink)
}

#[tauri::command]
pub fn display_unwatch(viewers: State<'_, Viewers>, viewer: u64) {
    viewers.unwatch(viewer);
}

#[tauri::command]
pub async fn display_resize(
    viewers: State<'_, Viewers>,
    viewer: u64,
    size: DisplaySize,
) -> Result<(), CommandError> {
    viewers.resize(viewer, size).await
}

#[tauri::command]
pub async fn display_control(
    viewers: State<'_, Viewers>,
    viewer: u64,
    take: bool,
) -> Result<ControlOutcome, CommandError> {
    viewers.control(viewer, take).await
}

#[tauri::command]
pub async fn display_input(
    viewers: State<'_, Viewers>,
    viewer: u64,
    input: OwnerInput,
) -> Result<InputOutcome, CommandError> {
    viewers.input(viewer, input).await
}

#[tauri::command]
pub async fn display_paste(
    app: AppHandle,
    viewers: State<'_, Viewers>,
    viewer: u64,
) -> Result<PasteOutcome, CommandError> {
    viewers.paste(app, viewer).await
}

#[tauri::command]
pub async fn display_is_page_only(
    viewers: State<'_, Viewers>,
    viewer: u64,
) -> Result<bool, CommandError> {
    viewers.is_page_only(viewer).await
}

#[tauri::command]
pub async fn display_open_url(
    viewers: State<'_, Viewers>,
    viewer: u64,
    url: String,
) -> Result<(), CommandError> {
    viewers.open_url(viewer, url).await
}

#[tauri::command]
pub async fn display_close_tab(
    places: State<'_, Places>,
    viewers: State<'_, Viewers>,
    target: ViewTarget,
) -> Result<(), CommandError> {
    viewers.close_tab(&places, target).await
}

#[tauri::command]
pub async fn resize(
    places: State<'_, Places>,
    attachments: State<'_, Attachments>,
    attachment: u64,
    cols: u16,
    rows: u16,
) -> Result<(), CommandError> {
    let (place, session) = attachments.resize(attachment, terminal_size(cols, rows)?)?;
    places.resize(place, session, cols, rows).await
}

#[tauri::command]
pub async fn takeover_session(
    places: State<'_, Places>,
    attachments: State<'_, Attachments>,
    place: PlaceId,
    session: u64,
    cols: u16,
    rows: u16,
) -> Result<(), CommandError> {
    let size = terminal_size(cols, rows)?;
    let session = SessionId(session);
    attachments.update_session_size(place.clone(), session, size);
    places.takeover(place, session, cols, rows).await
}

#[tauri::command]
pub async fn send_input(
    places: State<'_, Places>,
    request: Request<'_>,
) -> Result<(), CommandError> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(CommandError::BadInput("body must be raw bytes"));
    };
    let place = PlaceId::parse(header(&request, "mango-place")?)?;
    let session = header(&request, "mango-session")?
        .parse()
        .map_err(|_| CommandError::BadInput("session must be a number"))?;
    places.input(place, SessionId(session), bytes.clone()).await
}

fn header<'a>(request: &'a Request<'_>, name: &'static str) -> Result<&'a str, CommandError> {
    request
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .ok_or(CommandError::BadInput(name))
}

fn terminal_size(cols: u16, rows: u16) -> Result<Size, CommandError> {
    if cols == 0 || rows == 0 {
        return Err(CommandError::BadInput("terminal size must not be zero"));
    }
    Ok(Size { cols, rows })
}

#[tauri::command]
pub async fn list_entries(
    places: State<'_, Places>,
    place: PlaceId,
    path: PathBuf,
) -> Result<Vec<EntryDto>, CommandError> {
    file_browser::list(&places.connector(place)?, path).await
}

#[tauri::command]
pub async fn preview_file(
    places: State<'_, Places>,
    place: PlaceId,
    path: PathBuf,
) -> Result<PreviewDto, CommandError> {
    file_browser::preview(&places.connector(place)?, path).await
}

#[tauri::command]
pub async fn read_image(
    places: State<'_, Places>,
    place: PlaceId,
    path: PathBuf,
) -> Result<Response, CommandError> {
    let bytes = file_browser::image(&places.connector(place)?, path).await?;
    Ok(Response::new(bytes))
}

#[tauri::command]
pub async fn send_path(
    places: State<'_, Places>,
    place: PlaceId,
    session: u64,
    path: String,
) -> Result<(), CommandError> {
    file_browser::send_path(&places.connector(place)?, SessionId(session), path).await
}

#[tauri::command]
pub async fn path_kinds(
    places: State<'_, Places>,
    place: PlaceId,
    paths: Vec<PathBuf>,
) -> Result<Vec<Option<EntryKindDto>>, CommandError> {
    file_browser::kinds(&places.connector(place)?, paths).await
}

#[tauri::command]
pub fn open_url(app: AppHandle, url: String) -> Result<(), CommandError> {
    links::open_url(&app, &url)
}

#[tauri::command]
pub async fn clipboard_read_text(app: AppHandle) -> Result<Option<String>, CommandError> {
    tokio::task::spawn_blocking(move || paste::read_clipboard_text(&app))
        .await
        .map_err(|error| CommandError::Refused(error.to_string()))?
}

#[tauri::command]
pub async fn clipboard_write_text(app: AppHandle, text: String) -> Result<(), CommandError> {
    tokio::task::spawn_blocking(move || paste::write_clipboard_text(&app, text))
        .await
        .map_err(|error| CommandError::Refused(error.to_string()))?
}

#[tauri::command]
pub async fn paste_clipboard(
    app: AppHandle,
    places: State<'_, Places>,
    place: PlaceId,
    session: u64,
    progress: Channel<PasteProgress>,
) -> Result<String, CommandError> {
    let connector = places.connector(place.clone())?;
    let clipboard = tokio::task::spawn_blocking(move || paste::read_clipboard(&app))
        .await
        .map_err(|error| CommandError::Refused(error.to_string()))??;
    paste::paste(
        &connector,
        place,
        SessionId(session),
        clipboard,
        progress_sender(progress),
    )
    .await
}

#[tauri::command]
pub async fn paste_files(
    places: State<'_, Places>,
    place: PlaceId,
    session: u64,
    paths: Vec<PathBuf>,
    progress: Channel<PasteProgress>,
) -> Result<String, CommandError> {
    paste::paste_files(
        &places.connector(place.clone())?,
        place,
        SessionId(session),
        paths,
        progress_sender(progress),
    )
    .await
}

fn progress_sender(progress: Channel<PasteProgress>) -> impl Fn(PasteProgress) + Sync {
    move |update| {
        if let Err(error) = progress.send(update) {
            eprintln!("paste progress not delivered: {error}");
        }
    }
}

#[tauri::command]
pub async fn start_uploads(
    places: State<'_, Places>,
    transfers: State<'_, Transfers>,
    place: PlaceId,
    paths: Vec<PathBuf>,
    dir: PathBuf,
) -> Result<(), CommandError> {
    transfers
        .upload(place.clone(), &places.connector(place)?, paths, dir)
        .await;
    Ok(())
}

#[tauri::command]
pub async fn start_download(
    app: AppHandle,
    places: State<'_, Places>,
    transfers: State<'_, Transfers>,
    place: PlaceId,
    path: PathBuf,
) -> Result<(), CommandError> {
    let downloads = app
        .path()
        .download_dir()
        .map_err(|error| CommandError::Refused(error.to_string()))?;
    transfers.download(place.clone(), &places.connector(place)?, path, downloads)
}

#[tauri::command]
pub fn transfers(transfers: State<'_, Transfers>) -> Vec<TransferDto> {
    transfers.list()
}

#[tauri::command]
pub async fn remove_transfer(transfers: State<'_, Transfers>, id: u64) -> Result<(), CommandError> {
    transfers.remove(id);
    Ok(())
}

#[tauri::command]
pub async fn vault_entries(
    places: State<'_, Places>,
    place: PlaceId,
) -> Result<Vec<EntrySummary>, CommandError> {
    vault::entries(&places.connector(place)?).await
}

#[tauri::command]
pub async fn vault_reveal(
    places: State<'_, Places>,
    place: PlaceId,
    name: String,
) -> Result<String, CommandError> {
    let password = vault::password(&places.connector(place)?, name).await?;
    Ok(password.expose().to_owned())
}

#[tauri::command]
pub async fn vault_copy_password(
    app: AppHandle,
    places: State<'_, Places>,
    place: PlaceId,
    name: String,
) -> Result<(), CommandError> {
    let password = vault::password(&places.connector(place)?, name).await?;
    app.clipboard()
        .write_secret(password.expose())
        .map_err(|error| CommandError::Refused(format!("the clipboard is unavailable: {error}")))
}

#[tauri::command]
pub async fn vault_add(
    places: State<'_, Places>,
    place: PlaceId,
    entry: Entry,
) -> Result<(), CommandError> {
    vault::add(&places.connector(place)?, entry).await
}

#[tauri::command]
pub async fn vault_update(
    places: State<'_, Places>,
    place: PlaceId,
    name: String,
    change: EntryChange,
) -> Result<(), CommandError> {
    vault::update(&places.connector(place)?, name, change).await
}

#[tauri::command]
pub async fn vault_delete(
    places: State<'_, Places>,
    place: PlaceId,
    name: String,
) -> Result<(), CommandError> {
    vault::delete(&places.connector(place)?, name).await
}

#[tauri::command]
pub async fn vault_copy(
    places: State<'_, Places>,
    place: PlaceId,
    target: PlaceId,
    name: String,
    replace: bool,
) -> Result<CopyOutcome, CommandError> {
    let from = places.connector(place)?;
    let to = places.connector(target)?;
    vault::copy(&from, &to, name, replace).await
}

#[cfg(not(target_os = "ios"))]
#[tauri::command]
pub fn zoom(
    window: WebviewWindow,
    zoom: State<'_, Zoom>,
    change: ZoomChange,
) -> Result<u16, ZoomError> {
    let percent = zoom.change(change)?;
    window.set_zoom(zoom::factor(percent))?;
    Ok(percent)
}

#[cfg(target_os = "ios")]
#[tauri::command]
pub fn zoom(zoom: State<'_, Zoom>, change: ZoomChange) -> Result<u16, ZoomError> {
    zoom.change(change)
}

#[tauri::command]
pub fn zoom_level(zoom: State<'_, Zoom>) -> u16 {
    zoom.percent()
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsDto {
    #[serde(flatten)]
    file: Settings,
    app_version: &'static str,
    protocol_version: u16,
}

#[tauri::command]
pub async fn notification_permission_status() -> NotificationPermission {
    permissions::notification_permission_status().await
}

#[tauri::command]
pub async fn request_notification_permission() -> NotificationPermission {
    permissions::request_notification_permission().await
}

#[cfg(not(target_os = "ios"))]
#[tauri::command]
pub fn local_daemon_issue(
    diagnostics: State<'_, crate::local_daemon::Diagnostics>,
) -> Option<crate::local_daemon::DaemonStartupIssue> {
    diagnostics.current()
}

#[cfg(target_os = "ios")]
#[tauri::command]
pub fn local_daemon_issue() -> Option<()> {
    None
}

#[tauri::command]
pub fn settings() -> SettingsDto {
    SettingsDto {
        file: settings_file::settings(),
        app_version: env!("CARGO_PKG_VERSION"),
        protocol_version: mango_protocol::PROTOCOL_VERSION,
    }
}

#[tauri::command]
pub async fn save_host(
    places: State<'_, Places>,
    attachments: State<'_, Attachments>,
    address: String,
    name: String,
) -> Result<bool, CommandError> {
    places.save_host(&attachments, &address, &name).await
}

#[tauri::command]
pub async fn add_remote_host(
    places: State<'_, Places>,
    address: String,
    name: String,
    id: Option<String>,
) -> Result<PlaceId, CommandError> {
    places.add_remote_host(&address, &name, id.as_deref()).await
}

#[tauri::command]
pub async fn update_remote_host(
    places: State<'_, Places>,
    attachments: State<'_, Attachments>,
    id: PlaceId,
    address: String,
    name: String,
) -> Result<bool, CommandError> {
    places
        .update_remote_host(&attachments, &id, &address, &name)
        .await
}

#[tauri::command]
pub async fn remove_remote_host(
    places: State<'_, Places>,
    attachments: State<'_, Attachments>,
    id: PlaceId,
) -> Result<(), CommandError> {
    places.remove_remote_host(&attachments, &id).await
}

#[cfg(not(target_os = "ios"))]
#[tauri::command]
pub async fn set_local_remote_access(
    app: AppHandle,
    places: State<'_, Places>,
    diagnostics: State<'_, crate::local_daemon::Diagnostics>,
    enabled: bool,
) -> Result<bool, CommandError> {
    let program = crate::app_update::bundled_daemon_path().ok_or_else(|| {
        CommandError::Refused("the bundled local daemon is unavailable".to_owned())
    })?;
    let previous = crate::config::local_remote_access();
    let changed = places.save_local_remote_access(enabled).await?;
    if changed
        && let Err(error) =
            crate::local_daemon::restart_local_daemon(&app, program, enabled, &diagnostics).await
    {
        let _ = places.save_local_remote_access(previous).await;
        return Err(CommandError::Refused(error));
    }
    Ok(changed)
}

#[cfg(target_os = "ios")]
#[tauri::command]
pub async fn set_local_remote_access(
    _app: AppHandle,
    places: State<'_, Places>,
    enabled: bool,
) -> Result<bool, CommandError> {
    places.save_local_remote_access(enabled).await
}

#[cfg(not(target_os = "ios"))]
#[tauri::command]
pub async fn local_tailscale_address() -> Option<String> {
    use mango_transport::IdentitySource;

    mango_transport::TailscaleCli
        .local()
        .await
        .ok()
        .map(|node| node.ipv4.to_string())
}

#[cfg(target_os = "ios")]
#[tauri::command]
pub fn local_tailscale_address() -> Option<String> {
    None
}

#[tauri::command]
pub async fn save_skill_folders(
    places: State<'_, Places>,
    folders: Vec<String>,
) -> Result<Vec<String>, CommandError> {
    places.save_skill_folders(&folders).await
}

#[tauri::command]
pub async fn save_usage_shown(
    places: State<'_, Places>,
    id: String,
    shown: bool,
) -> Result<(), CommandError> {
    places.save_usage_shown(&id, shown).await
}

#[tauri::command]
pub async fn save_usage_command(
    places: State<'_, Places>,
    name: String,
    command: Option<UsageCommand>,
) -> Result<(), CommandError> {
    places.save_usage_command(&name, command.as_ref()).await
}

#[tauri::command]
pub async fn host_details(
    places: State<'_, Places>,
    place: PlaceId,
) -> Result<HostDetailsDto, CommandError> {
    host::details(&places.connector(place)?).await
}

#[tauri::command]
pub async fn skill_status(
    places: State<'_, Places>,
    place: PlaceId,
) -> Result<Vec<SkillCopyDto>, CommandError> {
    host::skill_status(&places.connector(place)?, settings_file::skill_folders()?).await
}

#[tauri::command]
pub async fn install_skill(
    places: State<'_, Places>,
    place: PlaceId,
    folder: String,
) -> Result<Vec<SkillCopyDto>, CommandError> {
    host::install_skill(&places.connector(place)?, folder).await
}

#[tauri::command]
pub async fn run_command(
    places: State<'_, Places>,
    place: PlaceId,
    program: String,
    args: Vec<String>,
) -> Result<RunOutputDto, CommandError> {
    host::run(&places.connector(place)?, program, args).await
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModsDto {
    folder: PathBuf,
    entries: Vec<ModEntry>,
    configs: toml::Table,
    config_error: Option<String>,
}

#[tauri::command]
pub fn mods() -> Result<ModsDto, CommandError> {
    let folder = mods::dir(&settings_file::config_path()?);
    let entries = mods::entries(&folder).map_err(|source| ConfigError::Read {
        path: folder.clone(),
        source,
    })?;
    let (configs, config_error) = match settings_file::mod_configs() {
        Ok(configs) => (configs, None),
        Err(error) => (toml::Table::new(), Some(error.to_string())),
    };
    Ok(ModsDto {
        folder,
        entries,
        configs,
        config_error,
    })
}

#[tauri::command]
pub async fn bots(
    places: State<'_, Places>,
    keep_alive: State<'_, KeepAlive>,
    place: PlaceId,
) -> Result<Vec<ListedBot>, CommandError> {
    let listed = bots::list(&places.connector(place.clone())?).await?;
    keep_alive.set_place_replying(place, listed.iter().any(|bot| bot.replying));
    Ok(listed)
}

#[tauri::command]
pub async fn all_bots(
    places: State<'_, Places>,
    keep_alive: State<'_, KeepAlive>,
) -> Result<Vec<bots::AggregatedBotDto>, CommandError> {
    let connected = places.connected_places();
    let mut tasks = tokio::task::JoinSet::new();
    for (index, (place, place_label, connector)) in connected.into_iter().enumerate() {
        tasks.spawn(async move {
            let listed = bots::list(&connector).await?;
            Ok::<_, CommandError>((index, place, place_label, listed))
        });
    }
    let mut listed_places = Vec::new();
    while let Some(joined) = tasks.join_next().await {
        if let Ok(Ok(listed)) = joined {
            listed_places.push(listed);
        }
    }
    listed_places.sort_by_key(|(index, ..)| *index);
    let mut aggregated = Vec::new();
    for (_, place, place_label, listed) in listed_places {
        keep_alive.set_place_replying(place.clone(), listed.iter().any(|bot| bot.replying));
        for item in listed {
            aggregated.push(bots::AggregatedBotDto {
                place: place.clone(),
                place_label: place_label.clone(),
                bot: item.bot,
                replying: item.replying,
            });
        }
    }
    Ok(aggregated)
}

#[tauri::command]
pub async fn message_bot(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
    from_place: String,
    from_bot: u64,
    from_name: String,
    message: String,
) -> Result<(), CommandError> {
    bots::send_peer_message(
        &places.connector(place)?,
        bot,
        from_place,
        from_bot,
        from_name,
        message,
    )
    .await
}

#[tauri::command]
pub async fn bot_providers(
    places: State<'_, Places>,
    place: PlaceId,
) -> Result<Vec<ProviderDto>, CommandError> {
    bots::providers(&places.connector(place)?).await
}

#[tauri::command]
pub async fn check_bot_providers(
    places: State<'_, Places>,
    place: PlaceId,
) -> Result<Vec<ProviderDto>, CommandError> {
    bots::check_providers(&places.connector(place)?).await
}

#[tauri::command]
pub async fn set_bot_provider_enabled(
    places: State<'_, Places>,
    place: PlaceId,
    provider: String,
    enabled: bool,
) -> Result<Vec<ProviderDto>, CommandError> {
    bots::set_provider_enabled(&places.connector(place)?, provider, enabled).await
}

#[tauri::command]
pub async fn bot_models(
    places: State<'_, Places>,
    place: PlaceId,
    provider: String,
) -> Result<Vec<Model>, CommandError> {
    bots::models(&places.connector(place)?, provider).await
}

#[tauri::command]
pub async fn save_bot(
    places: State<'_, Places>,
    place: PlaceId,
    bot: Option<u64>,
    spec: BotSpec,
) -> Result<Bot, CommandError> {
    bots::save(&places.connector(place)?, bot, spec).await
}

#[tauri::command]
pub async fn delete_bot(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
) -> Result<(), CommandError> {
    bots::accepted(&places.connector(place)?, BotsRequest::Delete(BotId(bot))).await
}

#[tauri::command]
pub async fn bot_history(
    places: State<'_, Places>,
    keep_alive: State<'_, KeepAlive>,
    place: PlaceId,
    bot: u64,
) -> Result<HistoryDto, CommandError> {
    let history = bots::history(&places.connector(place.clone())?, bot).await?;
    if history.is_replying() {
        keep_alive.set_place_replying(place, true);
    }
    Ok(history)
}

#[tauri::command]
pub async fn bot_attachment(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
    id: String,
) -> Result<Response, CommandError> {
    let bytes = bots::attachment(&places.connector(place)?, bot, id).await?;
    Ok(Response::new(bytes))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn send_to_bot(
    places: State<'_, Places>,
    keep_alive: State<'_, KeepAlive>,
    place: PlaceId,
    bot: u64,
    text: String,
    images: Option<Vec<bots::MediaAttachmentInput>>,
    videos: Option<Vec<bots::MediaAttachmentInput>>,
    files: Option<Vec<bots::MediaAttachmentInput>>,
    chunks: Channel<ChunkDto>,
) -> Result<(), CommandError> {
    let _guard = keep_alive.acquire();
    bots::send(
        &places.connector(place)?,
        bot,
        text,
        images.unwrap_or_default(),
        videos.unwrap_or_default(),
        files.unwrap_or_default(),
        chunks,
    )
    .await
}

#[tauri::command]
pub async fn subscribe_bot(
    places: State<'_, Places>,
    keep_alive: State<'_, KeepAlive>,
    place: PlaceId,
    bot: u64,
    chunks: Channel<ChunkDto>,
) -> Result<bool, CommandError> {
    bots::subscribe(
        &places.connector(place)?,
        bot,
        chunks,
        keep_alive.inner().clone(),
    )
    .await
}

#[tauri::command]
pub async fn stop_bot(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
) -> Result<(), CommandError> {
    bots::accepted(&places.connector(place)?, BotsRequest::Stop(BotId(bot))).await
}

#[tauri::command]
pub async fn refresh_bot(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
) -> Result<(), CommandError> {
    bots::accepted(&places.connector(place)?, BotsRequest::Refresh(BotId(bot))).await
}

#[tauri::command]
pub async fn bot_memory(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
) -> Result<Vec<String>, CommandError> {
    bots::memory(&places.connector(place)?, bot).await
}

#[tauri::command]
pub async fn set_bot_memory(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
    memory: Vec<String>,
) -> Result<(), CommandError> {
    let request = BotsRequest::SetMemory {
        bot: BotId(bot),
        memory,
    };
    bots::accepted(&places.connector(place)?, request).await
}

#[tauri::command]
pub async fn bot_screen(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
) -> Result<String, CommandError> {
    bots::screen(&places.connector(place)?, bot).await
}

#[tauri::command]
pub async fn bot_composio_status(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
) -> Result<bots::ComposioOverviewDto, CommandError> {
    bots::composio_status(&places.connector(place)?, bot).await
}

#[tauri::command]
pub async fn bot_composio_connect(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
    toolkit: String,
) -> Result<bots::ComposioAuthLinkDto, CommandError> {
    bots::composio_connect(&places.connector(place)?, bot, toolkit).await
}

#[tauri::command]
pub async fn bot_local_mcp_set(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
    name: String,
    path: String,
    enabled: bool,
) -> Result<bots::ComposioOverviewDto, CommandError> {
    bots::local_mcp_set(&places.connector(place)?, bot, name, path, enabled).await
}

#[tauri::command]
pub async fn bot_composio_disconnect(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
    toolkit: String,
) -> Result<(), CommandError> {
    bots::composio_disconnect(&places.connector(place)?, bot, toolkit).await
}

#[tauri::command]
pub async fn bot_composio_actions(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
    toolkit: String,
) -> Result<Vec<bots::ComposioActionInfoDto>, CommandError> {
    bots::composio_actions(&places.connector(place)?, bot, toolkit).await
}

#[tauri::command]
pub async fn bot_tasks(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
) -> Result<Vec<bots::AutomatedTaskDto>, CommandError> {
    bots::list_tasks(&places.connector(place)?, bot).await
}

#[tauri::command]
pub async fn bot_create_task(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
    spec: bots::AutomatedTaskSpecInput,
) -> Result<bots::AutomatedTaskDto, CommandError> {
    bots::create_task(&places.connector(place)?, bot, spec).await
}

#[tauri::command]
pub async fn bot_update_task(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
    task: u64,
    spec: bots::AutomatedTaskSpecInput,
) -> Result<bots::AutomatedTaskDto, CommandError> {
    bots::update_task(&places.connector(place)?, bot, task, spec).await
}

#[tauri::command]
pub async fn bot_delete_task(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
    task: u64,
) -> Result<(), CommandError> {
    bots::accepted(
        &places.connector(place)?,
        BotsRequest::DeleteTask {
            bot: BotId(bot),
            task,
        },
    )
    .await
}

#[tauri::command]
pub async fn bot_run_task(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
    task: u64,
) -> Result<bots::AutomatedTaskDto, CommandError> {
    bots::run_task(&places.connector(place)?, bot, task).await
}

#[tauri::command]
pub async fn register_push_device(
    places: State<'_, Places>,
    place: PlaceId,
    token: String,
    environment: PushEnvironment,
    device_name: Option<String>,
) -> Result<bool, CommandError> {
    push::register_device(&places.connector(place)?, token, environment, device_name).await
}

#[tauri::command]
pub async fn unregister_push_device(
    places: State<'_, Places>,
    place: PlaceId,
    token: String,
) -> Result<bool, CommandError> {
    push::unregister_device(&places.connector(place)?, token).await
}

#[tauri::command]
pub async fn push_status(
    places: State<'_, Places>,
    place: PlaceId,
) -> Result<PushStatusDto, CommandError> {
    push::status(&places.connector(place)?).await
}

#[tauri::command]
pub async fn compress_attachment(
    name: Option<String>,
    mime_type: String,
    bytes: Vec<u8>,
    max_bytes: Option<usize>,
) -> Result<media::CompressedAttachmentDto, CommandError> {
    media::compress_attachment(name, mime_type, bytes, max_bytes).await
}

#[tauri::command]
pub fn set_app_foreground(places: State<'_, Places>, active: bool) {
    places.set_foreground(active);
}

#[tauri::command]
pub async fn install_app_update(app: AppHandle, tag: String) -> Result<(), CommandError> {
    crate::app_update::install_app_update(app, tag)
        .await
        .map_err(CommandError::Refused)
}

#[tauri::command]
pub async fn update_daemon(
    places: State<'_, Places>,
    place: PlaceId,
    tag: String,
) -> Result<DaemonUpdateResult, CommandError> {
    places.update_daemon(place, tag).await
}

#[tauri::command]
pub async fn voice_settings(
    places: State<'_, Places>,
    place: PlaceId,
) -> Result<calls::VoiceSettingsDto, CommandError> {
    let dto = calls::get_voice_settings(&places.connector(place.clone())?).await?;
    places.set_protocol_warning(place, "calls", dto.protocol_warning.clone());
    Ok(dto)
}

#[tauri::command]
pub async fn save_voice_settings(
    places: State<'_, Places>,
    place: PlaceId,
    settings: calls::VoiceSettingsUpdateInput,
) -> Result<calls::VoiceSettingsDto, CommandError> {
    let dto = calls::save_voice_settings(&places.connector(place.clone())?, settings).await?;
    places.set_protocol_warning(place, "calls", dto.protocol_warning.clone());
    Ok(dto)
}

#[tauri::command]
pub async fn voice_list_voices(
    places: State<'_, Places>,
    place: PlaceId,
    provider: calls::VoiceProviderDto,
) -> Result<Vec<calls::VoiceOptionDto>, CommandError> {
    calls::list_voices(&places.connector(place)?, provider).await
}

#[tauri::command]
pub async fn voice_test(
    places: State<'_, Places>,
    place: PlaceId,
    provider: calls::VoiceProviderDto,
    voice_id: Option<String>,
    model: Option<String>,
    text: Option<String>,
) -> Result<calls::AudioClipDto, CommandError> {
    calls::test_voice(&places.connector(place)?, provider, voice_id, model, text).await
}

#[tauri::command]
pub async fn active_call(
    places: State<'_, Places>,
    place: PlaceId,
) -> Result<Option<calls::CallSnapshotDto>, CommandError> {
    calls::get_active_call(&places.connector(place.clone())?, place).await
}

#[tauri::command]
pub async fn start_user_call(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
) -> Result<calls::CallWithAudioDto, CommandError> {
    calls::start_user_call(&places.connector(place.clone())?, place, bot).await
}

#[tauri::command]
pub async fn answer_call(
    places: State<'_, Places>,
    place: PlaceId,
    call_id: String,
) -> Result<calls::CallWithAudioDto, CommandError> {
    calls::answer_call(&places.connector(place.clone())?, place, call_id).await
}

#[tauri::command]
pub async fn decline_call(
    places: State<'_, Places>,
    place: PlaceId,
    call_id: String,
) -> Result<calls::CallSnapshotDto, CommandError> {
    calls::decline_call(&places.connector(place.clone())?, place, call_id).await
}

#[tauri::command]
pub async fn end_call(
    places: State<'_, Places>,
    place: PlaceId,
    call_id: String,
) -> Result<calls::CallSnapshotDto, CommandError> {
    calls::end_call(&places.connector(place.clone())?, place, call_id).await
}

#[tauri::command]
pub async fn send_call_audio_turn(
    places: State<'_, Places>,
    place: PlaceId,
    call_id: String,
    mime_type: String,
    audio_base64: String,
) -> Result<calls::CallTurnReplyDto, CommandError> {
    calls::send_call_audio_turn(&places.connector(place)?, call_id, mime_type, audio_base64).await
}

#[tauri::command]
pub async fn send_call_text_turn(
    places: State<'_, Places>,
    place: PlaceId,
    call_id: String,
    text: String,
) -> Result<calls::CallTurnReplyDto, CommandError> {
    calls::send_call_text_turn(&places.connector(place)?, call_id, text).await
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub fn dictation_get_status(
    dictation: State<'_, DictationManager>,
) -> mango_dictation::DictationStatus {
    dictation.status()
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn dictation_get_status(_dictation: State<'_, DictationManager>) -> Result<(), String> {
    Err("Dictation is only available on desktop".to_owned())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub fn dictation_save_config(
    dictation: State<'_, DictationManager>,
    overlay_toggle: State<'_, OverlayToggle>,
    config: mango_dictation::config::DictationConfigPatch,
) -> Result<mango_dictation::DictationStatus, String> {
    overlay_toggle.set(config.show_overlay);
    dictation.save_config(config)
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn dictation_save_config(
    _dictation: State<'_, DictationManager>,
    _overlay_toggle: State<'_, OverlayToggle>,
) -> Result<(), String> {
    Err("Dictation is only available on desktop".to_owned())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub fn dictation_download_model(dictation: State<'_, DictationManager>) -> Result<(), String> {
    dictation.download_model()
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn dictation_download_model(_dictation: State<'_, DictationManager>) -> Result<(), String> {
    Err("Dictation is only available on desktop".to_owned())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub fn dictation_cancel_download(dictation: State<'_, DictationManager>) {
    dictation.cancel_download();
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn dictation_cancel_download(_dictation: State<'_, DictationManager>) {}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub fn dictation_delete_model(
    dictation: State<'_, DictationManager>,
) -> Result<mango_dictation::DictationStatus, String> {
    dictation.delete_model()
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn dictation_delete_model(_dictation: State<'_, DictationManager>) -> Result<(), String> {
    Err("Dictation is only available on desktop".to_owned())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub async fn dictation_test_cloud(
    dictation: State<'_, DictationManager>,
    cloud: Option<mango_dictation::config::CloudProviderPatch>,
) -> Result<String, String> {
    dictation.test_cloud(cloud).await
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub async fn dictation_test_cloud(
    _dictation: State<'_, DictationManager>,
) -> Result<String, String> {
    Err("Dictation is only available on desktop".to_owned())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub fn dictation_open_permission_settings(
    dictation: State<'_, DictationManager>,
    kind: mango_dictation::PermissionKind,
) -> Result<(), String> {
    dictation.open_permission_settings(kind)
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn dictation_open_permission_settings(
    _dictation: State<'_, DictationManager>,
) -> Result<(), String> {
    Err("Dictation is only available on desktop".to_owned())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub fn dictation_trigger_test(
    dictation: State<'_, DictationManager>,
) -> Result<mango_dictation::DictationPhase, String> {
    dictation.trigger_test()
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn dictation_trigger_test(_dictation: State<'_, DictationManager>) -> Result<(), String> {
    Err("Dictation is only available on desktop".to_owned())
}
