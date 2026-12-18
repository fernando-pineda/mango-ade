mod app_update;
mod apps;
mod attach;
mod bots;
mod commands;
mod config;
mod design;
mod display;
mod files;
mod host;
mod input;
mod keep_alive;
mod links;
mod live_control;
#[cfg(desktop)]
mod local_daemon;
mod media;
mod mods;
mod notifications;
mod open_file;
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
mod voice;
mod watch;
mod widgets;
mod zoom;

use std::sync::Arc;
#[cfg(desktop)]
use std::sync::Mutex;

use tauri::{Emitter, Manager};

use crate::attach::Attachments;
use crate::bots::{BotReportDto, PublishBotReport};
use crate::display::Viewers;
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
        .register_asynchronous_uri_scheme_protocol(design::SCHEME, |context, request, responder| {
            let app = context.app_handle().clone();
            tauri::async_runtime::spawn(async move {
                responder.respond(design::serve(&app, request).await);
            });
        })
        .register_asynchronous_uri_scheme_protocol(apps::SCHEME, |context, request, responder| {
            let app = context.app_handle().clone();
            tauri::async_runtime::spawn(async move {
                responder.respond(apps::serve(&app, request).await);
            });
        })
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_mango_push::init())
        .plugin(tauri_plugin_mango_widgets::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_mango_open::init())
        .plugin(tauri_plugin_mango_media::init())
        .setup(|app| {
            #[cfg(mobile)]
            config::set_config_dir(app.path().app_config_dir()?);
            #[cfg(desktop)]
            {
                let bundled_mango = app.path().resolve_external_bin("mango")?;
                app_update::set_bundled_daemon_path(bundled_mango.clone());
                #[cfg(target_os = "macos")]
                tauri::async_runtime::spawn(app_update::sync_cli_on_launch(bundled_mango.clone()));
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
                    publish_removed,
                )
            });
            app.manage(places);
            app.manage(Attachments::default());
            app.manage(Viewers::default());
            app.manage(design::Watches::default());
            let keep_alive = KeepAlive::default();
            let stale = keep_alive.clone();
            tauri::async_runtime::spawn_blocking(move || stale.restore_stale_keep_awake());
            app.manage(keep_alive);
            app.manage(apps::AppWatchers::default());
            app.manage(apps::AppFrames::default());
            app.manage(widgets::WidgetWatchers::default());
            app.manage(voice::VoiceCalls::default());
            app.manage(widgets::PendingLink::default());
            #[cfg(desktop)]
            app.manage(live_control::LiveControl::default());
            notifications::install(app.handle());
            tauri::async_runtime::spawn(open_file::forget_opened(open_file::opened_dir(
                app.handle(),
            )?));
            let zoom = Zoom::load(app.path().app_config_dir()?.join("zoom"));
            #[cfg(desktop)]
            if let Some(window) = app.get_webview_window("main") {
                window.set_zoom(zoom::factor(zoom.percent()))?;
            }
            app.manage(zoom);
            #[cfg(desktop)]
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
            commands::display_inputs,
            commands::display_paste,
            commands::display_is_page_only,
            commands::display_is_active,
            commands::display_open_url,
            commands::display_close_tab,
            commands::path_kinds,
            commands::open_place_file,
            commands::open_url,
            commands::clipboard_read_text,
            commands::clipboard_write_text,
            commands::paste_clipboard,
            commands::paste_files,
            commands::design_request,
            commands::design_watch,
            design::design_export_frames_png,
            commands::design_unwatch,
            commands::vault_entries,
            commands::vault_reveal,
            commands::vault_copy_password,
            commands::vault_add,
            commands::vault_update,
            commands::vault_delete,
            commands::vault_copy,
            commands::zoom,
            commands::zoom_level,
            commands::keep_awake_status,
            commands::keep_awake_set,
            commands::settings,
            commands::local_daemon_issue,
            commands::notification_permission_status,
            commands::request_notification_permission,
            notifications::show_notification,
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
            commands::peer_bots,
            commands::message_bot,
            commands::bot_providers,
            commands::check_bot_providers,
            commands::set_bot_provider_enabled,
            commands::save_bot,
            commands::delete_bot,
            commands::bot_history,
            commands::bot_attachment_range,
            commands::bot_begin_upload,
            commands::bot_discard_uploads,
            commands::bot_upload_chunk,
            commands::send_to_bot,
            commands::edit_bot_message,
            commands::queue_bot_message,
            commands::unqueue_bot_message,
            commands::steer_queued_bot_message,
            commands::subscribe_bot,
            commands::stop_bot,
            commands::clear_bot,
            commands::bot_gallery,
            commands::rate_bot_generation,
            commands::delete_bot_generation,
            commands::bot_memory,
            commands::bot_organization,
            commands::create_bot_folder,
            commands::rename_bot_folder,
            commands::delete_bot_folder,
            commands::move_bot,
            commands::save_bot_group,
            commands::delete_bot_group,
            commands::move_bot_group,
            commands::bot_group_history,
            commands::send_to_bot_group,
            commands::subscribe_bot_group,
            commands::stop_bot_group,
            commands::clear_bot_group,
            commands::bot_session_options,
            commands::set_bot_model,
            commands::set_bot_effort,
            commands::bot_settings,
            commands::set_bot_settings,
            commands::custom_components,
            commands::save_custom_component,
            commands::delete_custom_component,
            commands::set_custom_component_enabled,
            commands::bot_tasks,
            commands::bot_create_task,
            commands::bot_update_task,
            commands::bot_delete_task,
            commands::bot_run_task,
            commands::work_tasks,
            commands::create_work_task,
            commands::update_work_task,
            commands::move_work_task,
            commands::delete_work_task,
            commands::register_push_device,
            commands::unregister_push_device,
            commands::push_status,
            commands::compress_attachment,
            commands::set_app_foreground,
            commands::reconnect_place,
            commands::install_app_update,
            commands::update_daemon,
            apps::apps_list,
            apps::app_get,
            apps::app_create,
            apps::app_update,
            apps::app_delete,
            apps::app_kv_list,
            apps::app_kv_get,
            apps::app_kv_set,
            apps::app_kv_delete,
            apps::app_kv_clear,
            apps::app_backend_status,
            apps::app_backend_logs,
            apps::app_backend_call,
            apps::app_backend_restart,
            apps::apps_watch,
            apps::apps_unwatch,
            apps::app_frame_open,
            apps::app_frame_close,
            widgets::widgets_list,
            widgets::widget_get,
            widgets::widget_create,
            widgets::widget_update,
            widgets::widget_set_data,
            widgets::widget_apply_action,
            widgets::widget_refresh,
            widgets::widget_delete,
            widgets::widgets_watch,
            widgets::widgets_unwatch,
            widgets::widget_take_link,
            voice::voice_status,
            voice::voice_set_settings,
            voice::voice_start,
            voice::voice_audio,
            voice::voice_hangup,
            live_control::live_control_status,
            live_control::live_control_save_settings,
            live_control::live_control_permissions,
            live_control::live_control_request_permission,
            live_control::live_control_open_permission_settings,
            live_control::live_control_test_cerebras,
            live_control::live_control_start,
            live_control::live_control_steer,
            live_control::live_control_set_mode,
            live_control::live_control_pause,
            live_control::live_control_resume,
            live_control::live_control_stop,
            live_control::live_control_confirm,
            live_control::live_control_dismiss_annotation,
            live_control::live_control_voice_start,
            live_control::live_control_voice_stop,
            live_control::live_control_voice_transcript,
            live_control::live_control_voice_models,
            live_control::live_control_download_voice_model,
            live_control::live_control_open_hud,
            live_control::live_control_dock_hud,
            live_control::live_control_toggle_hud,
            live_control::live_control_close_hud,
        ])
        .build(tauri::generate_context!())?
        .run(|app, event| {
            #[cfg(target_os = "ios")]
            if let tauri::RunEvent::Opened { urls } = &event {
                let urls: Vec<String> = urls.iter().map(ToString::to_string).collect();
                widgets::opened(app, &app.state::<widgets::PendingLink>(), &urls);
            }
            if let tauri::RunEvent::Exit = event
                && let Some(keep_alive) = app.try_state::<KeepAlive>()
            {
                keep_alive.shutdown_manual_keep_awake();
            }
        });
    Ok(())
}
