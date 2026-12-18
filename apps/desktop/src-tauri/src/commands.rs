use std::path::PathBuf;
use std::sync::Arc;

use mango_design::{DesignRequest, DesignResponse, JourneyId};
use mango_display::family::OwnerInput;
use mango_protocol::bots::{
    Avatar, Bot, BotId, BotSpec, BotsRequest, Folder, FolderId, Group, GroupId, GroupSpec,
    ListedBot, PeerBot, SessionOptions,
};
use mango_protocol::session::{
    AgentProviderInfo, ProviderAuthStatus, ProviderTransport, Session, SessionId, SessionInfo,
    SessionRequest, SessionResponse,
};
use mango_vault::{Entry, EntryChange, EntrySummary};
use serde::Serialize;
#[cfg(desktop)]
use tauri::WebviewWindow;
use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody, Request, Response};
use tauri::{AppHandle, State};
use tauri_plugin_clipboard_manager::ClipboardExt;

use crate::attach::{Attachments, Size};
use crate::bots::{
    self, BotSettingsDto, ChunkDto, CustomComponentDto, CustomComponentSpecDto, HistoryDto,
    ProviderDto,
};
use crate::config::ConfigError;
use crate::config::PlaceId;
use crate::config::{self as settings_file, Settings, UsageCommand};
use crate::design::{self, WatchMessage, Watches};
use crate::display::{
    ControlOutcome, DisplaySize, InputOutcome, PasteOutcome, ViewTarget, Viewers,
};
use crate::files::{self, EntryKindDto};
use crate::host::{self, HostDetailsDto, HostStatsDto, RunOutputDto, SkillCopyDto};
use crate::keep_alive::{KeepAlive, KeepAwakeStatus};
use crate::links;
use crate::media;
use crate::mods::{self, ModEntry};
use crate::open_file;
use crate::paste::{self, PasteProgress};
use crate::permissions::{self, NotificationPermission};
use crate::place::{
    CommandError, DaemonUpdateResult, NewSession, PlaceSnapshot, Places, SessionDto, describe,
};
use crate::push::{self, PushEnvironment, PushStatusDto};
use crate::timeline::{self, TimelineEntryDto};
use crate::vault::{self, CopyOutcome};
#[cfg(desktop)]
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
        .map_err(bots::needs_update(&place, "create workers"))?;
    Ok(bot_session(info, bot))
}

fn bot_session(info: SessionInfo, bot: u64) -> SessionDto {
    let mut session = SessionDto::from(info);
    session.owner_bot = Some(bot);
    session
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
    let is_mobile = mobile.unwrap_or(cfg!(mobile));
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
pub async fn display_inputs(
    viewers: State<'_, Viewers>,
    viewer: u64,
    inputs: Vec<OwnerInput>,
) -> Result<InputOutcome, CommandError> {
    viewers.inputs(viewer, inputs).await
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
pub async fn display_is_active(
    places: State<'_, Places>,
    viewers: State<'_, Viewers>,
    target: ViewTarget,
) -> Result<bool, CommandError> {
    viewers.is_active(&places, target).await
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
pub async fn path_kinds(
    places: State<'_, Places>,
    place: PlaceId,
    paths: Vec<PathBuf>,
) -> Result<Vec<Option<EntryKindDto>>, CommandError> {
    files::kinds(&places.connector(place)?, paths).await
}

#[tauri::command]
pub async fn open_place_file(
    app: AppHandle,
    places: State<'_, Places>,
    place: PlaceId,
    path: PathBuf,
) -> Result<(), CommandError> {
    open_file::open(&app, places.connector(place.clone()), &place, path).await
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
pub async fn design_request(
    places: State<'_, Places>,
    place: PlaceId,
    request: DesignRequest,
) -> Result<DesignResponse, CommandError> {
    design::request(&places.connector(place)?, request).await
}

#[tauri::command]
pub async fn design_watch(
    places: State<'_, Places>,
    watches: State<'_, Watches>,
    place: PlaceId,
    journey: Option<u64>,
    messages: Channel<WatchMessage>,
) -> Result<u64, CommandError> {
    design::watch(
        &places.connector(place)?,
        watches.inner(),
        journey.map(JourneyId),
        messages,
    )
    .await
}

#[tauri::command]
pub fn design_unwatch(watches: State<'_, Watches>, id: u64) {
    watches.stop(id);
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

#[cfg(desktop)]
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

#[cfg(mobile)]
#[tauri::command]
pub fn zoom(zoom: State<'_, Zoom>, change: ZoomChange) -> Result<u16, ZoomError> {
    zoom.change(change)
}

#[tauri::command]
pub async fn keep_awake_status(
    keep_alive: State<'_, KeepAlive>,
) -> Result<KeepAwakeStatus, CommandError> {
    let keep_alive = keep_alive.inner().clone();
    tokio::task::spawn_blocking(move || keep_alive.keep_awake_status())
        .await
        .map_err(|error| CommandError::Refused(error.to_string()))
}

#[tauri::command]
pub async fn keep_awake_set(
    keep_alive: State<'_, KeepAlive>,
    active: bool,
) -> Result<KeepAwakeStatus, CommandError> {
    let keep_alive = keep_alive.inner().clone();
    tokio::task::spawn_blocking(move || keep_alive.set_keep_awake(active))
        .await
        .map_err(|error| CommandError::Refused(error.to_string()))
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

#[cfg(desktop)]
#[tauri::command]
pub fn local_daemon_issue(
    diagnostics: State<'_, crate::local_daemon::Diagnostics>,
) -> Option<crate::local_daemon::DaemonStartupIssue> {
    diagnostics.current()
}

#[cfg(mobile)]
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

#[cfg(desktop)]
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

#[cfg(mobile)]
#[tauri::command]
pub async fn set_local_remote_access(
    _app: AppHandle,
    places: State<'_, Places>,
    enabled: bool,
) -> Result<bool, CommandError> {
    places.save_local_remote_access(enabled).await
}

#[cfg(desktop)]
#[tauri::command]
pub async fn local_tailscale_address() -> Option<String> {
    use mango_transport::IdentitySource;

    mango_transport::TailscaleCli
        .local()
        .await
        .ok()
        .map(|node| node.ipv4.to_string())
}

#[cfg(mobile)]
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
pub async fn peer_bots(
    places: State<'_, Places>,
    place: PlaceId,
) -> Result<Vec<PeerBot>, CommandError> {
    bots::peers(&places.connector(place)?).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn message_bot(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
    from_place: String,
    from_bot: u64,
    from_name: String,
    from_avatar: Option<Avatar>,
    message: String,
) -> Result<(), CommandError> {
    bots::send_peer_message(
        &places.connector(place)?,
        bot,
        from_place,
        from_bot,
        from_name,
        from_avatar,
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
    keep_alive.set_place_replying(place, history.is_replying());
    Ok(history)
}

#[tauri::command]
pub async fn bot_attachment_range(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
    id: String,
    offset: u64,
    length: u64,
) -> Result<Response, CommandError> {
    bots::attachment_range(&places.connector(place)?, bot, id, offset, length)
        .await
        .map(Response::new)
}

#[tauri::command]
pub async fn bot_begin_upload(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
    kind: bots::UploadKindDto,
    size: u64,
) -> Result<String, CommandError> {
    bots::begin_upload(&places.connector(place.clone())?, bot, kind, size)
        .await
        .map_err(bots::needs_update(&place, "send large attachments"))
}

#[tauri::command]
pub async fn bot_discard_uploads(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
    uploads: Vec<String>,
) -> Result<(), CommandError> {
    bots::discard_uploads(&places.connector(place)?, bot, uploads).await
}

#[tauri::command]
pub async fn bot_upload_chunk(
    places: State<'_, Places>,
    request: Request<'_>,
) -> Result<(), CommandError> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(CommandError::BadInput("body must be raw bytes"));
    };
    let header = |name: &'static str| {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .ok_or(CommandError::BadInput(name))
    };
    let place = PlaceId::parse(header("mango-place")?)
        .map_err(|_| CommandError::BadInput("mango-place"))?;
    let bot = header("mango-bot")?
        .parse()
        .map_err(|_| CommandError::BadInput("mango-bot must be a number"))?;
    let offset = header("mango-offset")?
        .parse()
        .map_err(|_| CommandError::BadInput("mango-offset must be a number"))?;
    let upload = header("mango-upload")?.to_owned();
    bots::upload_chunk(
        &places.connector(place)?,
        bot,
        upload,
        offset,
        bytes.clone(),
    )
    .await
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
    reply_to: Option<u64>,
    chunks: Channel<ChunkDto>,
) -> Result<(), CommandError> {
    let _guard = keep_alive.acquire();
    bots::send(
        &places.connector(place)?,
        bot,
        bots::Outgoing {
            text,
            images: images.unwrap_or_default(),
            videos: videos.unwrap_or_default(),
            files: files.unwrap_or_default(),
            reply_to,
        },
        chunks,
    )
    .await
}

#[tauri::command]
pub async fn edit_bot_message(
    places: State<'_, Places>,
    keep_alive: State<'_, KeepAlive>,
    place: PlaceId,
    bot: u64,
    message_id: u64,
    text: String,
    chunks: Channel<ChunkDto>,
) -> Result<(), CommandError> {
    let _guard = keep_alive.acquire();
    bots::edit(&places.connector(place)?, bot, message_id, text, chunks).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn queue_bot_message(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
    text: String,
    images: Option<Vec<bots::MediaAttachmentInput>>,
    videos: Option<Vec<bots::MediaAttachmentInput>>,
    files: Option<Vec<bots::MediaAttachmentInput>>,
    reply_to: Option<u64>,
    steer: bool,
) -> Result<(), CommandError> {
    bots::enqueue(
        &places.connector(place.clone())?,
        bot,
        bots::Outgoing {
            text,
            images: images.unwrap_or_default(),
            videos: videos.unwrap_or_default(),
            files: files.unwrap_or_default(),
            reply_to,
        },
        steer,
    )
    .await
    .map_err(bots::needs_update(&place, "queue or steer messages"))
}

#[tauri::command]
pub async fn unqueue_bot_message(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
    id: u64,
) -> Result<(), CommandError> {
    bots::accepted(
        &places.connector(place.clone())?,
        BotsRequest::Unqueue {
            bot: BotId(bot),
            id,
        },
    )
    .await
    .map_err(bots::needs_update(&place, "queue or steer messages"))
}

#[tauri::command]
pub async fn steer_queued_bot_message(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
    id: u64,
) -> Result<(), CommandError> {
    bots::accepted(
        &places.connector(place.clone())?,
        BotsRequest::SteerQueued {
            bot: BotId(bot),
            id,
        },
    )
    .await
    .map_err(bots::needs_update(&place, "queue or steer messages"))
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
        BotsRequest::Subscribe(BotId(bot)),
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
pub async fn bot_gallery(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
) -> Result<Vec<bots::GenerationDto>, CommandError> {
    bots::gallery(&places.connector(place.clone())?, &place, bot).await
}

#[tauri::command]
pub async fn rate_bot_generation(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
    id: u64,
    feedback: Option<bots::FeedbackInput>,
) -> Result<(), CommandError> {
    bots::accepted(
        &places.connector(place.clone())?,
        BotsRequest::RateGeneration {
            bot: BotId(bot),
            id,
            feedback: feedback.map(Into::into),
        },
    )
    .await
    .map_err(bots::needs_update(&place, "rate generated images"))
}

#[tauri::command]
pub async fn delete_bot_generation(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
    id: u64,
) -> Result<(), CommandError> {
    bots::accepted(
        &places.connector(place.clone())?,
        BotsRequest::DeleteGeneration {
            bot: BotId(bot),
            id,
        },
    )
    .await
    .map_err(bots::needs_update(&place, "delete generated images"))
}

#[tauri::command]
pub async fn clear_bot(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
) -> Result<(), CommandError> {
    bots::accepted(&places.connector(place)?, BotsRequest::Clear(BotId(bot))).await
}

#[tauri::command]
pub async fn bot_organization(
    places: State<'_, Places>,
    place: PlaceId,
) -> Result<bots::OrganizationDto, CommandError> {
    bots::organization(&places.connector(place.clone())?)
        .await
        .map_err(bots::needs_update(&place, "use folders and groups"))
}

#[tauri::command]
pub async fn create_bot_folder(
    places: State<'_, Places>,
    place: PlaceId,
    name: String,
) -> Result<Folder, CommandError> {
    bots::folder(
        &places.connector(place)?,
        BotsRequest::CreateFolder { name },
    )
    .await
}

#[tauri::command]
pub async fn rename_bot_folder(
    places: State<'_, Places>,
    place: PlaceId,
    folder: u64,
    name: String,
) -> Result<Folder, CommandError> {
    bots::folder(
        &places.connector(place)?,
        BotsRequest::RenameFolder {
            folder: FolderId(folder),
            name,
        },
    )
    .await
}

#[tauri::command]
pub async fn delete_bot_folder(
    places: State<'_, Places>,
    place: PlaceId,
    folder: u64,
) -> Result<(), CommandError> {
    bots::accepted(
        &places.connector(place)?,
        BotsRequest::DeleteFolder(FolderId(folder)),
    )
    .await
}

#[tauri::command]
pub async fn move_bot(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
    folder: Option<u64>,
) -> Result<(), CommandError> {
    bots::accepted(
        &places.connector(place)?,
        BotsRequest::MoveBot {
            bot: BotId(bot),
            folder: folder.map(FolderId),
        },
    )
    .await
}

#[tauri::command]
pub async fn save_bot_group(
    places: State<'_, Places>,
    place: PlaceId,
    group: Option<u64>,
    spec: GroupSpec,
) -> Result<Group, CommandError> {
    bots::save_group(&places.connector(place)?, group, spec).await
}

#[tauri::command]
pub async fn delete_bot_group(
    places: State<'_, Places>,
    place: PlaceId,
    group: u64,
) -> Result<(), CommandError> {
    bots::accepted(
        &places.connector(place)?,
        BotsRequest::DeleteGroup(GroupId(group)),
    )
    .await
}

#[tauri::command]
pub async fn move_bot_group(
    places: State<'_, Places>,
    place: PlaceId,
    group: u64,
    folder: Option<u64>,
) -> Result<(), CommandError> {
    bots::accepted(
        &places.connector(place)?,
        BotsRequest::MoveGroup {
            group: GroupId(group),
            folder: folder.map(FolderId),
        },
    )
    .await
}

#[tauri::command]
pub async fn bot_group_history(
    places: State<'_, Places>,
    place: PlaceId,
    group: u64,
) -> Result<bots::GroupHistoryDto, CommandError> {
    bots::group_history(&places.connector(place)?, group).await
}

#[tauri::command]
pub async fn send_to_bot_group(
    places: State<'_, Places>,
    place: PlaceId,
    group: u64,
    text: String,
    reply_to: Option<u64>,
) -> Result<(), CommandError> {
    bots::accepted(
        &places.connector(place)?,
        BotsRequest::SendGroup {
            group: GroupId(group),
            text,
            reply_to,
        },
    )
    .await
}

#[tauri::command]
pub async fn subscribe_bot_group(
    places: State<'_, Places>,
    keep_alive: State<'_, KeepAlive>,
    place: PlaceId,
    group: u64,
    bot: u64,
    chunks: Channel<ChunkDto>,
) -> Result<bool, CommandError> {
    bots::subscribe(
        &places.connector(place)?,
        BotsRequest::SubscribeGroup {
            group: GroupId(group),
            bot: BotId(bot),
        },
        chunks,
        keep_alive.inner().clone(),
    )
    .await
}

#[tauri::command]
pub async fn stop_bot_group(
    places: State<'_, Places>,
    place: PlaceId,
    group: u64,
) -> Result<(), CommandError> {
    bots::accepted(
        &places.connector(place)?,
        BotsRequest::StopGroup(GroupId(group)),
    )
    .await
}

#[tauri::command]
pub async fn clear_bot_group(
    places: State<'_, Places>,
    place: PlaceId,
    group: u64,
) -> Result<(), CommandError> {
    bots::accepted(
        &places.connector(place)?,
        BotsRequest::ClearGroup(GroupId(group)),
    )
    .await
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
pub async fn bot_session_options(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
) -> Result<SessionOptions, CommandError> {
    bots::session_options(
        &places.connector(place.clone())?,
        &place,
        BotsRequest::SessionOptions(BotId(bot)),
    )
    .await
}

#[tauri::command]
pub async fn set_bot_model(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
    model: String,
) -> Result<SessionOptions, CommandError> {
    bots::session_options(
        &places.connector(place.clone())?,
        &place,
        BotsRequest::SetModel {
            bot: BotId(bot),
            model,
        },
    )
    .await
}

#[tauri::command]
pub async fn set_bot_effort(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
    effort: String,
) -> Result<SessionOptions, CommandError> {
    bots::session_options(
        &places.connector(place.clone())?,
        &place,
        BotsRequest::SetEffort {
            bot: BotId(bot),
            effort,
        },
    )
    .await
}

#[tauri::command]
pub async fn bot_settings(
    places: State<'_, Places>,
    place: PlaceId,
) -> Result<BotSettingsDto, CommandError> {
    bots::settings(
        &places.connector(place.clone())?,
        &place,
        BotsRequest::Settings,
    )
    .await
}

#[tauri::command]
pub async fn set_bot_settings(
    places: State<'_, Places>,
    place: PlaceId,
    settings: BotSettingsDto,
) -> Result<BotSettingsDto, CommandError> {
    bots::settings(
        &places.connector(place.clone())?,
        &place,
        BotsRequest::SetSettings(settings.into()),
    )
    .await
}

#[tauri::command]
pub async fn custom_components(
    places: State<'_, Places>,
    place: PlaceId,
) -> Result<Vec<CustomComponentDto>, CommandError> {
    bots::custom_components(&places.connector(place.clone())?, &place).await
}

#[tauri::command]
pub async fn save_custom_component(
    places: State<'_, Places>,
    place: PlaceId,
    spec: CustomComponentSpecDto,
    base_updated_at_ms: Option<u64>,
) -> Result<CustomComponentDto, CommandError> {
    bots::save_custom_component(
        &places.connector(place.clone())?,
        &place,
        spec,
        base_updated_at_ms,
    )
    .await
}

#[tauri::command]
pub async fn set_custom_component_enabled(
    places: State<'_, Places>,
    place: PlaceId,
    slug: String,
    enabled: bool,
) -> Result<CustomComponentDto, CommandError> {
    bots::set_custom_component_enabled(&places.connector(place.clone())?, &place, slug, enabled)
        .await
}

#[tauri::command]
pub async fn delete_custom_component(
    places: State<'_, Places>,
    place: PlaceId,
    slug: String,
) -> Result<(), CommandError> {
    bots::delete_custom_component(&places.connector(place.clone())?, &place, slug).await
}

#[tauri::command]
pub async fn bot_tasks(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
) -> Result<Vec<bots::ScheduledTaskDto>, CommandError> {
    bots::list_tasks(&places.connector(place)?, bot).await
}

#[tauri::command]
pub async fn bot_create_task(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
    spec: bots::ScheduledTaskSpecInput,
) -> Result<bots::ScheduledTaskDto, CommandError> {
    bots::create_task(&places.connector(place)?, bot, spec).await
}

#[tauri::command]
pub async fn bot_update_task(
    places: State<'_, Places>,
    place: PlaceId,
    bot: u64,
    task: u64,
    spec: bots::ScheduledTaskSpecInput,
) -> Result<bots::ScheduledTaskDto, CommandError> {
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
) -> Result<bots::ScheduledTaskDto, CommandError> {
    bots::run_task(&places.connector(place)?, bot, task).await
}

#[tauri::command]
pub async fn work_tasks(
    places: State<'_, Places>,
    place: PlaceId,
) -> Result<Vec<bots::WorkTaskDto>, CommandError> {
    bots::work_tasks(&places.connector(place.clone())?, &place).await
}

#[tauri::command]
pub async fn create_work_task(
    places: State<'_, Places>,
    place: PlaceId,
    spec: bots::WorkTaskSpecInput,
) -> Result<bots::WorkTaskDto, CommandError> {
    bots::work_task(
        &places.connector(place.clone())?,
        &place,
        BotsRequest::CreateWorkTask(spec.into()),
    )
    .await
}

#[tauri::command]
pub async fn update_work_task(
    places: State<'_, Places>,
    place: PlaceId,
    task: u64,
    patch: bots::WorkTaskPatchInput,
) -> Result<bots::WorkTaskDto, CommandError> {
    bots::work_task(
        &places.connector(place.clone())?,
        &place,
        BotsRequest::UpdateWorkTask {
            task,
            patch: patch.into(),
        },
    )
    .await
}

#[tauri::command]
pub async fn move_work_task(
    places: State<'_, Places>,
    place: PlaceId,
    task: u64,
    status: bots::WorkTaskStatusDto,
    index: u32,
) -> Result<bots::WorkTaskDto, CommandError> {
    bots::work_task(
        &places.connector(place.clone())?,
        &place,
        BotsRequest::MoveWorkTask {
            task,
            status: status.into(),
            index,
        },
    )
    .await
}

#[tauri::command]
pub async fn delete_work_task(
    places: State<'_, Places>,
    place: PlaceId,
    task: u64,
) -> Result<(), CommandError> {
    bots::accepted(
        &places.connector(place.clone())?,
        BotsRequest::DeleteWorkTask(task),
    )
    .await
    .map_err(bots::needs_update(&place, "use the Tasks board"))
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
    #[cfg_attr(desktop, allow(unused_variables))] app: AppHandle,
    request: Request<'_>,
) -> Result<Response, CommandError> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(CommandError::BadInput("body must be raw bytes"));
    };
    let attachment = media::AttachmentRequest::from_headers(request.headers())?;
    #[cfg(desktop)]
    let compressed = media::compress_attachment(attachment, bytes).await?;
    #[cfg(mobile)]
    let compressed = media::compress_attachment(&app, attachment, bytes).await?;
    compressed.into_frame().map(Response::new)
}

#[tauri::command]
pub fn set_app_foreground(places: State<'_, Places>, active: bool) {
    places.set_foreground(active);
}

#[tauri::command]
pub fn reconnect_place(places: State<'_, Places>, place: PlaceId) -> Result<(), CommandError> {
    places.reconnect(place)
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
