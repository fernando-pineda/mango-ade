#[cfg(desktop)]
use tauri::{AppHandle, Runtime, State, command};

#[cfg(desktop)]
use crate::{MangoPush, PushNotificationPayload, PushTokenPayload, Result};

#[cfg(desktop)]
#[command]
pub(crate) fn register_remote_notifications<R: Runtime>(
    _app: AppHandle<R>,
    push: State<'_, MangoPush<R>>,
) -> Result<()> {
    push.register_remote_notifications()
}

#[cfg(desktop)]
#[command]
pub(crate) fn get_push_token<R: Runtime>(
    _app: AppHandle<R>,
    push: State<'_, MangoPush<R>>,
) -> Result<Option<PushTokenPayload>> {
    push.get_push_token()
}

#[cfg(desktop)]
#[command]
pub(crate) fn get_initial_push_notification<R: Runtime>(
    _app: AppHandle<R>,
    push: State<'_, MangoPush<R>>,
) -> Result<Option<PushNotificationPayload>> {
    push.get_initial_push_notification()
}

#[cfg(desktop)]
#[command]
pub(crate) fn register_listener<R: Runtime>(
    _app: AppHandle<R>,
    _event: String,
    _handler: tauri::ipc::Channel<serde_json::Value>,
) {
}

#[cfg(desktop)]
#[command]
pub(crate) fn remove_listener<R: Runtime>(_app: AppHandle<R>, _event: String, _channel_id: u32) {}
