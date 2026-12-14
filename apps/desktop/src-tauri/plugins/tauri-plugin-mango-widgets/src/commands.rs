use serde::Serialize;
use tauri::{AppHandle, Runtime, command};

#[derive(Serialize)]
pub(crate) struct Synced {
    status: &'static str,
}

#[derive(Serialize)]
pub(crate) struct Pending {
    actions: String,
}

#[command]
pub(crate) fn sync_widgets<R: Runtime>(
    _app: AppHandle<R>,
    _snapshot: String,
    _places: Vec<String>,
    _known: Vec<String>,
) -> Synced {
    Synced {
        status: "unavailable",
    }
}

#[command]
pub(crate) fn pending_actions<R: Runtime>(_app: AppHandle<R>) -> Pending {
    Pending {
        actions: "[]".to_owned(),
    }
}

#[command]
pub(crate) fn ack_pending_actions<R: Runtime>(_app: AppHandle<R>, _ids: Vec<String>) {}

#[command]
pub(crate) fn register_listener<R: Runtime>(
    _app: AppHandle<R>,
    _event: String,
    _handler: tauri::ipc::Channel<serde_json::Value>,
) {
}

#[command]
pub(crate) fn remove_listener<R: Runtime>(_app: AppHandle<R>, _event: String, _channel_id: u32) {}
