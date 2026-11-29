mod attach;
mod commands;
mod config;
mod input;
mod place;
#[cfg(test)]
mod test_daemon;
#[cfg(test)]
mod tests;

use std::sync::Arc;

use tauri::{Emitter, Manager};

use crate::attach::Attachments;
use crate::place::{PlaceSnapshot, Places, Publish};

pub fn run() -> Result<(), tauri::Error> {
    tauri::Builder::default()
        .setup(|app| {
            let handle = app.handle().clone();
            let publish: Publish = Arc::new(move |snapshot: &PlaceSnapshot| {
                if let Err(error) = handle.emit("place", snapshot) {
                    eprintln!("place update not delivered: {error}");
                }
            });
            let places =
                tauri::async_runtime::block_on(async { Places::start(config::load(), publish) });
            app.manage(places);
            app.manage(Attachments::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::places,
            commands::create_session,
            commands::attach,
            commands::detach,
            commands::resize,
            commands::send_input,
        ])
        .run(tauri::generate_context!())
}
