use tauri::{
    Runtime,
    plugin::{Builder, TauriPlugin},
};

#[cfg(desktop)]
mod commands;
mod error;
#[cfg(mobile)]
mod mobile;

pub use error::{Error, Result};

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    let builder = Builder::new("mango-widgets");
    #[cfg(desktop)]
    let builder = builder.invoke_handler(tauri::generate_handler![
        commands::sync_widgets,
        commands::pending_actions,
        commands::ack_pending_actions,
        commands::register_listener,
        commands::remove_listener,
    ]);
    builder
        .setup(|_app, _api| {
            #[cfg(mobile)]
            mobile::init(_api)?;
            Ok(())
        })
        .build()
}
