use tauri::{
    Manager, Runtime,
    plugin::{Builder, TauriPlugin},
};

mod commands;
#[cfg(desktop)]
mod desktop;
mod error;
#[cfg(mobile)]
mod mobile;
mod models;

#[cfg(desktop)]
use desktop::MangoPush;
#[cfg(mobile)]
use mobile::MangoPush;

pub use error::{Error, Result};
pub use models::{PushNotificationPayload, PushTokenPayload};

pub trait MangoPushExt<R: Runtime> {
    fn mango_push(&self) -> &MangoPush<R>;
}

impl<R: Runtime, T: Manager<R>> MangoPushExt<R> for T {
    fn mango_push(&self) -> &MangoPush<R> {
        self.state::<MangoPush<R>>().inner()
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    let builder = Builder::new("mango-push");
    #[cfg(desktop)]
    let builder = builder.invoke_handler(tauri::generate_handler![
        commands::register_remote_notifications,
        commands::get_push_token,
        commands::get_initial_push_notification,
        commands::register_listener,
        commands::remove_listener,
    ]);
    builder
        .setup(|app, api| {
            #[cfg(mobile)]
            let push = mobile::init(app, api)?;
            #[cfg(desktop)]
            let push = desktop::init(app, api)?;
            app.manage(push);
            Ok(())
        })
        .build()
}
