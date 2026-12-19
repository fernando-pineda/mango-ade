use serde::{Deserialize, Serialize};
use tauri::plugin::{PluginApi, PluginHandle};
use tauri::{AppHandle, Manager, Runtime};

use crate::Result;
use crate::commands::Synced;
use crate::model::{CarAction, parse_actions};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_mango_car);

pub struct MangoCar<R: Runtime>(PluginHandle<R>);

#[derive(Serialize)]
struct SyncArgs {
    snapshot: String,
}

#[derive(Deserialize)]
struct Pending {
    actions: String,
}

#[derive(Serialize)]
struct AckArgs {
    ids: Vec<String>,
}

pub fn register<R: Runtime>(api: PluginApi<R, ()>) -> Result<MangoCar<R>> {
    #[cfg(target_os = "ios")]
    let handle = api.register_ios_plugin(init_plugin_mango_car)?;
    #[cfg(target_os = "android")]
    let handle = api.register_android_plugin("app.mango.car", "MangoCarPlugin")?;
    Ok(MangoCar(handle))
}

fn handle<R: Runtime>(app: &AppHandle<R>) -> PluginHandle<R> {
    app.state::<MangoCar<R>>().0.clone()
}

pub async fn sync<R: Runtime>(app: &AppHandle<R>, snapshot: String) -> Result<Synced> {
    Ok(handle(app)
        .run_mobile_plugin_async("syncCar", SyncArgs { snapshot })
        .await?)
}

pub async fn pending<R: Runtime>(app: &AppHandle<R>) -> Result<Vec<CarAction>> {
    let pending: Pending = handle(app)
        .run_mobile_plugin_async("pendingActions", ())
        .await?;
    let (actions, rejected) = parse_actions(&pending.actions)?;
    if !rejected.is_empty() {
        ack(app, rejected).await?;
    }
    Ok(actions)
}

pub async fn ack<R: Runtime>(app: &AppHandle<R>, ids: Vec<String>) -> Result<()> {
    Ok(handle(app)
        .run_mobile_plugin_async("ackActions", AckArgs { ids })
        .await?)
}
