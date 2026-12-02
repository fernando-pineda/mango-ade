use serde::de::DeserializeOwned;
use tauri::{
    AppHandle, Runtime,
    plugin::{PluginApi, PluginHandle},
};

use crate::models::{PushNotificationPayload, PushTokenPayload};

#[cfg(target_os = "ios")]
#[allow(unsafe_code)]
tauri::ios_plugin_binding!(init_plugin_mango_push);

pub fn init<R: Runtime, C: DeserializeOwned>(
    _app: &AppHandle<R>,
    api: PluginApi<R, C>,
) -> crate::Result<MangoPush<R>> {
    #[cfg(target_os = "ios")]
    let handle = Some(api.register_ios_plugin(init_plugin_mango_push)?);
    #[cfg(not(target_os = "ios"))]
    let handle = {
        let _ = api;
        None
    };
    Ok(MangoPush(handle))
}

pub struct MangoPush<R: Runtime>(Option<PluginHandle<R>>);

impl<R: Runtime> MangoPush<R> {
    pub fn register_remote_notifications(&self) -> crate::Result<()> {
        if let Some(handle) = &self.0 {
            handle.run_mobile_plugin("registerRemoteNotifications", ())?;
        }
        Ok(())
    }

    pub fn get_push_token(&self) -> crate::Result<Option<PushTokenPayload>> {
        match &self.0 {
            Some(handle) => handle
                .run_mobile_plugin("getPushToken", ())
                .map_err(Into::into),
            None => Ok(None),
        }
    }

    pub fn get_initial_push_notification(&self) -> crate::Result<Option<PushNotificationPayload>> {
        match &self.0 {
            Some(handle) => handle
                .run_mobile_plugin("getInitialPushNotification", ())
                .map_err(Into::into),
            None => Ok(None),
        }
    }
}
