use tauri::{
    Runtime,
    plugin::{Builder, TauriPlugin},
};

mod commands;
mod error;
#[cfg(mobile)]
mod mobile;
mod model;

pub use error::{Error, Result};
pub use model::{
    ActionKind, AgentSection, AgentStatus, CarAction, CarAgent, CarAvatar, CarChannel, CarSnapshot,
    CarVoice, VoicePhase,
};

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    let builder = Builder::new("mango-car");
    #[cfg(desktop)]
    let builder = builder.invoke_handler(tauri::generate_handler![
        commands::sync_car,
        commands::pending_car_actions,
        commands::ack_car_actions,
        commands::register_listener,
        commands::remove_listener,
    ]);
    #[cfg(mobile)]
    let builder = builder.invoke_handler(tauri::generate_handler![
        commands::sync_car,
        commands::pending_car_actions,
        commands::ack_car_actions,
    ]);
    builder
        .setup(|_app, _api| {
            #[cfg(mobile)]
            {
                use tauri::Manager;
                _app.manage(mobile::register(_api)?);
            }
            Ok(())
        })
        .build()
}
