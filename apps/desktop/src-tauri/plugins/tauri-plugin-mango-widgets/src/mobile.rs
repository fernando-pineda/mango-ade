use serde::de::DeserializeOwned;
use tauri::Runtime;
use tauri::plugin::PluginApi;

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_mango_widgets);

pub fn init<R: Runtime, C: DeserializeOwned>(api: PluginApi<R, C>) -> crate::Result<()> {
    #[cfg(target_os = "ios")]
    api.register_ios_plugin(init_plugin_mango_widgets)?;
    #[cfg(not(target_os = "ios"))]
    let _ = api;
    Ok(())
}
