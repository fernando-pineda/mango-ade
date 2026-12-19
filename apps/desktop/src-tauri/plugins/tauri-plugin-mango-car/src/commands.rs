use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Runtime, command};

use crate::Result;
use crate::model::{CarAction, CarSnapshot};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SyncStatus {
    Written,
    Unavailable,
}

#[derive(Debug, Deserialize, Serialize)]
pub(crate) struct Synced {
    pub(crate) status: SyncStatus,
}

#[command]
pub(crate) async fn sync_car<R: Runtime>(
    app: AppHandle<R>,
    snapshot: CarSnapshot,
) -> Result<Synced> {
    let snapshot = snapshot.normalized()?.to_json()?;
    #[cfg(mobile)]
    return crate::mobile::sync(&app, snapshot).await;
    #[cfg(desktop)]
    {
        let _ = (app, snapshot);
        Ok(Synced {
            status: SyncStatus::Unavailable,
        })
    }
}

#[command]
pub(crate) async fn pending_car_actions<R: Runtime>(app: AppHandle<R>) -> Result<Vec<CarAction>> {
    #[cfg(mobile)]
    return crate::mobile::pending(&app).await;
    #[cfg(desktop)]
    {
        let _ = app;
        Ok(Vec::new())
    }
}

#[command]
pub(crate) async fn ack_car_actions<R: Runtime>(app: AppHandle<R>, ids: Vec<String>) -> Result<()> {
    #[cfg(mobile)]
    return crate::mobile::ack(&app, ids).await;
    #[cfg(desktop)]
    {
        let _ = (app, ids);
        Ok(())
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sync_status_keeps_the_native_wire_names() {
        assert_eq!(
            serde_json::to_value(Synced {
                status: SyncStatus::Unavailable
            })
            .unwrap(),
            serde_json::json!({ "status": "unavailable" })
        );
        let written: Synced = serde_json::from_str(r#"{"status":"written"}"#).unwrap();
        assert_eq!(written.status, SyncStatus::Written);
    }
}
