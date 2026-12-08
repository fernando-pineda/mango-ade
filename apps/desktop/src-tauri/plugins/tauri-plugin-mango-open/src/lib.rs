use std::path::Path;

#[cfg(target_os = "ios")]
use serde::Serialize;
use tauri::{
    Manager, Runtime,
    plugin::{Builder, PluginApi, TauriPlugin},
};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_mango_open);

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[cfg(mobile)]
    #[error(transparent)]
    PluginInvoke(#[from] tauri::plugin::mobile::PluginInvokeError),
    #[error("files open through the opener plugin on this platform")]
    Unsupported,
}

#[cfg(target_os = "ios")]
#[derive(Serialize)]
struct OpenFileArgs<'a> {
    path: &'a str,
}

pub struct MangoOpen<R: Runtime> {
    #[cfg(target_os = "ios")]
    handle: tauri::plugin::PluginHandle<R>,
    #[cfg(not(target_os = "ios"))]
    _runtime: std::marker::PhantomData<fn() -> R>,
}

impl<R: Runtime> MangoOpen<R> {
    #[cfg(target_os = "ios")]
    pub fn open_file(&self, path: &Path) -> Result<()> {
        let path = path.to_string_lossy();
        self.handle
            .run_mobile_plugin::<()>("openFile", OpenFileArgs { path: &path })
            .map_err(Into::into)
    }

    #[cfg(not(target_os = "ios"))]
    pub fn open_file(&self, _path: &Path) -> Result<()> {
        Err(Error::Unsupported)
    }
}

pub trait MangoOpenExt<R: Runtime> {
    fn mango_open(&self) -> &MangoOpen<R>;
}

impl<R: Runtime, T: Manager<R>> MangoOpenExt<R> for T {
    fn mango_open(&self) -> &MangoOpen<R> {
        self.state::<MangoOpen<R>>().inner()
    }
}

fn register<R: Runtime>(api: PluginApi<R, ()>) -> Result<MangoOpen<R>> {
    #[cfg(target_os = "ios")]
    return Ok(MangoOpen {
        handle: api.register_ios_plugin(init_plugin_mango_open)?,
    });
    #[cfg(not(target_os = "ios"))]
    {
        let _ = api;
        Ok(MangoOpen {
            _runtime: std::marker::PhantomData,
        })
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("mango-open")
        .setup(|app, api| {
            app.manage(register(api)?);
            Ok(())
        })
        .build()
}
