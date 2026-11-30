mod attach;
mod commands;
mod config;
mod display;
mod file_browser;
mod files;
mod host;
mod input;
mod links;
mod local_daemon;
mod paste;
mod place;
#[cfg(test)]
mod test_daemon;
#[cfg(test)]
mod tests;
mod vault;
mod watch;
mod zoom;

use std::sync::Arc;

use tauri::{Emitter, Manager};

use crate::attach::Attachments;
use crate::display::Viewers;
use crate::file_browser::{PublishTransfer, TransferDto, Transfers};
use crate::place::{PlaceSnapshot, Places, Publish};
use crate::watch::{PublishSplit, Split};
use crate::zoom::Zoom;

pub fn run() -> Result<(), tauri::Error> {
    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(|app| {
            local_daemon::ensure_running(&app.path().resolve_external_bin("mango")?);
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
            let places = tauri::async_runtime::block_on(async {
                Places::start(config::load(), publish, publish_split)
            });
            let handle = app.handle().clone();
            let publish_transfer: PublishTransfer = Arc::new(move |transfer: &TransferDto| {
                if let Err(error) = handle.emit("transfer", transfer) {
                    eprintln!("transfer update not delivered: {error}");
                }
            });
            app.manage(places);
            app.manage(Attachments::default());
            app.manage(Viewers::default());
            app.manage(Transfers::new(publish_transfer));
            let zoom = Zoom::load(app.path().app_config_dir()?.join("zoom"));
            if let Some(window) = app.get_webview_window("main") {
                window.set_zoom(zoom::factor(zoom.percent()))?;
            }
            app.manage(zoom);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::places,
            commands::create_session,
            commands::close_session,
            commands::home_dir,
            commands::list_folders,
            commands::host_stats,
            commands::attach,
            commands::detach,
            commands::resize,
            commands::send_input,
            commands::display_watch,
            commands::display_unwatch,
            commands::display_control,
            commands::display_input,
            commands::list_entries,
            commands::preview_file,
            commands::read_image,
            commands::send_path,
            commands::path_kinds,
            commands::open_url,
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
            commands::save_host,
            commands::save_skill_folders,
            commands::host_details,
            commands::skill_status,
            commands::install_skill,
        ])
        .run(tauri::generate_context!())
}
