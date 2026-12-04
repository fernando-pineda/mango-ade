mod app_update;
mod attach;
mod bots;
mod calls;
mod commands;
mod config;
mod dictation;
mod display;
mod file_browser;
mod files;
mod host;
mod input;
mod keep_alive;
mod links;
#[cfg(not(target_os = "ios"))]
mod local_daemon;
mod media;
mod mods;
mod paste;
mod permissions;
mod place;
mod push;
#[cfg(test)]
mod test_daemon;
#[cfg(test)]
mod tests;
mod timeline;
mod vault;
mod watch;
mod zoom;

use std::sync::Arc;
#[cfg(not(target_os = "ios"))]
use std::sync::Mutex;

use tauri::{Emitter, Manager};

use crate::attach::Attachments;
use crate::bots::{BotReportDto, PublishBotReport};
use crate::calls::{CallEventDto, PublishCallEvent};
use crate::display::Viewers;
use crate::file_browser::{PublishTransfer, TransferDto, Transfers};
use crate::keep_alive::KeepAlive;
use crate::place::{PlaceSnapshot, Places, Publish, PublishRemoved};
use crate::watch::{BrowserOpened, PublishBrowserOpened, PublishSplit, Split};
use crate::zoom::Zoom;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn mobile_run() {
    if let Err(error) = run() {
        eprintln!("mango: {error}");
    }
}

pub fn run() -> Result<(), tauri::Error> {
    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .register_uri_scheme_protocol(
            mods::SCHEME,
            |_context, request| match config::config_path() {
                Ok(config) => mods::serve(&mods::dir(&config), request.uri().path()),
                Err(error) => {
                    eprintln!("mods unavailable: {error}");
                    tauri::http::Response::builder()
                        .status(tauri::http::StatusCode::NOT_FOUND)
                        .body(Vec::new())
                        .unwrap_or_default()
                }
            },
        )
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_mango_push::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            #[cfg(target_os = "ios")]
            config::set_config_dir(app.path().app_config_dir()?);
            #[cfg(not(target_os = "ios"))]
            {
                let bundled_mango = app.path().resolve_external_bin("mango")?;
                app_update::set_bundled_daemon_path(bundled_mango.clone());
                let diagnostics = local_daemon::ensure_running(
                    app.handle().clone(),
                    &bundled_mango,
                    config::local_remote_access(),
                );
                app.manage(diagnostics);
            }
            let handle = app.handle().clone();
            let publish: Publish = Arc::new(move |snapshot: &PlaceSnapshot| {
                if let Err(error) = handle.emit("place", snapshot) {
                    eprintln!("place update not delivered: {error}");
                }
            });
            let handle = app.handle().clone();
            let publish_split: PublishSplit = Arc::new(move |split: &Split| {
                if let Err(error) = handle.emit("split", split) {
                    eprintln!("layout split not delivered: {error}");
                }
            });
            let handle = app.handle().clone();
            let publish_browser_opened: PublishBrowserOpened =
                Arc::new(move |opened: &BrowserOpened| {
                    if let Err(error) = handle.emit("browser-opened", opened) {
                        eprintln!("browser opened not delivered: {error}");
                    }
                });
            let handle = app.handle().clone();
            let publish_bot_report: PublishBotReport = Arc::new(move |report: &BotReportDto| {
                if let Err(error) = handle.emit("bot-report", report) {
                    eprintln!("bot report not delivered: {error}");
                }
            });
            let handle = app.handle().clone();
            let publish_call_event: PublishCallEvent = Arc::new(move |event: &CallEventDto| {
                if let Err(error) = handle.emit("call-event", event) {
                    eprintln!("call event not delivered: {error}");
                }
            });
            let handle = app.handle().clone();
            let publish_removed: PublishRemoved = Arc::new(move |place: &config::PlaceId| {
                if let Err(error) = handle.emit("place-removed", place) {
                    eprintln!("place removal not delivered: {error}");
                }
            });
            let places = tauri::async_runtime::block_on(async {
                Places::start(
                    config::load(),
                    publish,
                    publish_split,
                    publish_browser_opened,
                    publish_bot_report,
                    publish_call_event,
                    publish_removed,
                )
            });
            let handle = app.handle().clone();
            let publish_transfer: PublishTransfer = Arc::new(move |transfer: &TransferDto| {
                if let Err(error) = handle.emit("transfer", transfer) {
                    eprintln!("transfer update not delivered: {error}");
                }
            });
            app.manage(places);
            app.manage(KeepAlive::default());
            app.manage(Attachments::default());
            app.manage(Viewers::default());
            app.manage(Transfers::new(publish_transfer));
            let zoom = Zoom::load(app.path().app_config_dir()?.join("zoom"));
            #[cfg(not(target_os = "ios"))]
            if let Some(window) = app.get_webview_window("main") {
                window.set_zoom(zoom::factor(zoom.percent()))?;
            }
            app.manage(zoom);
            dictation::setup(app)?;
            #[cfg(not(target_os = "ios"))]
            {
                let handle = app.handle().clone();
                let changed = move || {
                    if let Err(error) = handle.emit("mods", ()) {
                        eprintln!("mods change not delivered: {error}");
                    }
                };
                match mods::watch(&mango_transport::default_config_path()?, changed) {
                    Ok(watcher) => {
                        app.manage(Mutex::new(watcher));
                    }
                    Err(error) => eprintln!("mods are not reloaded on save: {error}"),
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::places,
            commands::create_session,
            commands::create_bot_worker,
            commands::close_session,
            commands::rename_session,
            commands::agent_providers,
            commands::home_dir,
            commands::list_folders,
            commands::host_stats,
            commands::attach,
            commands::detach,
            commands::resize,
            commands::takeover_session,
            commands::send_input,
            commands::display_watch,
            commands::display_unwatch,
            commands::display_resize,
            commands::display_control,
            commands::display_input,
            commands::display_paste,
            commands::display_is_page_only,
            commands::display_open_url,
            commands::display_close_tab,
            commands::list_entries,
            commands::preview_file,
            commands::read_image,
            commands::send_path,
            commands::path_kinds,
            commands::open_url,
            commands::clipboard_read_text,
            commands::clipboard_write_text,
            commands::paste_clipboard,
            commands::paste_files,
            commands::start_uploads,
            commands::start_download,
            commands::transfers,
            commands::remove_transfer,
            commands::vault_entries,
            commands::vault_reveal,
            commands::vault_copy_password,
            commands::vault_add,
            commands::vault_update,
            commands::vault_delete,
            commands::vault_copy,
            commands::zoom,
            commands::zoom_level,
            commands::settings,
            commands::local_daemon_issue,
            commands::notification_permission_status,
            commands::request_notification_permission,
            commands::save_host,
            commands::add_remote_host,
            commands::update_remote_host,
            commands::remove_remote_host,
            commands::set_local_remote_access,
            commands::local_tailscale_address,
            commands::save_skill_folders,
            commands::save_usage_shown,
            commands::save_usage_command,
            commands::host_details,
            commands::skill_status,
            commands::install_skill,
            commands::run_command,
            commands::mods,
            commands::session_timeline,
            commands::bots,
            commands::all_bots,
            commands::message_bot,
            commands::bot_providers,
            commands::check_bot_providers,
            commands::set_bot_provider_enabled,
            commands::bot_models,
            commands::save_bot,
            commands::delete_bot,
            commands::bot_history,
            commands::bot_attachment,
            commands::send_to_bot,
            commands::subscribe_bot,
            commands::stop_bot,
            commands::refresh_bot,
            commands::bot_memory,
            commands::set_bot_memory,
            commands::bot_screen,
            commands::bot_composio_status,
            commands::bot_composio_connect,
            commands::bot_composio_disconnect,
            commands::bot_local_mcp_set,
            commands::bot_composio_actions,
            commands::bot_tasks,
            commands::bot_create_task,
            commands::bot_update_task,
            commands::bot_delete_task,
            commands::bot_run_task,
            commands::register_push_device,
            commands::unregister_push_device,
            commands::push_status,
            commands::compress_attachment,
            commands::set_app_foreground,
            commands::install_app_update,
            commands::update_daemon,
            commands::voice_settings,
            commands::save_voice_settings,
            commands::voice_list_voices,
            commands::voice_test,
            commands::active_call,
            commands::start_user_call,
            commands::answer_call,
            commands::decline_call,
            commands::end_call,
            commands::send_call_audio_turn,
            commands::send_call_text_turn,
            commands::dictation_get_status,
            commands::dictation_save_config,
            commands::dictation_download_model,
            commands::dictation_cancel_download,
            commands::dictation_delete_model,
            commands::dictation_test_cloud,
            commands::dictation_open_permission_settings,
            commands::dictation_trigger_test,
        ])
        .run(tauri::generate_context!())
}
