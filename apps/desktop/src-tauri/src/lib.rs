mod attach;
mod commands;
mod config;
mod files;
mod host;
mod input;
mod local_daemon;
mod place;
#[cfg(test)]
mod test_daemon;
#[cfg(test)]
mod tests;
mod watch;

use std::sync::Arc;

use tauri::{Emitter, Manager};

use crate::attach::Attachments;
use crate::config::PlaceId;
use crate::place::{PlaceSnapshot, Places, Publish};
use crate::watch::{PublishSplit, Split};

pub fn run() -> Result<(), tauri::Error> {
    tauri::Builder::default()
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
                let places = Places::start(config::load(), publish);
                for place in [PlaceId::Host, PlaceId::Local] {
                    if let Ok(connector) = places.connector(place) {
                        watch::start(place, connector, publish_split.clone());
                    }
                }
                places
            });
            app.manage(places);
            app.manage(Attachments::default());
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
        ])
        .run(tauri::generate_context!())
}
