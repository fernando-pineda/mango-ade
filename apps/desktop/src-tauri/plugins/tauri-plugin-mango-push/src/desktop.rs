use serde::de::DeserializeOwned;
use tauri::{AppHandle, Runtime, plugin::PluginApi};

use crate::models::{PushNotificationPayload, PushTokenPayload};

pub fn init<R: Runtime, C: DeserializeOwned>(
    app: &AppHandle<R>,
    _api: PluginApi<R, C>,
) -> crate::Result<MangoPush<R>> {
    Ok(MangoPush(app.clone()))
}

pub struct MangoPush<R: Runtime>(AppHandle<R>);

impl<R: Runtime> MangoPush<R> {
    pub fn app(&self) -> &AppHandle<R> {
        &self.0
    }

    pub fn register_remote_notifications(&self) -> crate::Result<()> {
        Ok(())
    }

    pub fn get_push_token(&self) -> crate::Result<Option<PushTokenPayload>> {
        Ok(None)
    }

    pub fn get_initial_push_notification(&self) -> crate::Result<Option<PushNotificationPayload>> {
        Ok(None)
    }
}
