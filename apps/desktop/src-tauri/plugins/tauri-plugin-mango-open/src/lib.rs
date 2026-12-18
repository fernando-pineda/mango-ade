use std::path::Path;

#[cfg(mobile)]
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

#[cfg(mobile)]
#[derive(Serialize)]
struct OpenFileArgs<'a> {
    path: &'a str,
}

#[cfg(target_os = "android")]
#[derive(Serialize)]
struct ShareFilesArgs {
    paths: Vec<String>,
}

pub struct MangoOpen<R: Runtime> {
    #[cfg(mobile)]
    handle: tauri::plugin::PluginHandle<R>,
    #[cfg(desktop)]
    _runtime: std::marker::PhantomData<fn() -> R>,
}

impl<R: Runtime> MangoOpen<R> {
    #[cfg(mobile)]
    pub fn open_file(&self, path: &Path) -> Result<()> {
        let path = path.to_string_lossy();
        self.handle
            .run_mobile_plugin::<()>("openFile", OpenFileArgs { path: &path })
            .map_err(Into::into)
    }

    #[cfg(desktop)]
    pub fn open_file(&self, _path: &Path) -> Result<()> {
        Err(Error::Unsupported)
    }

    #[cfg(target_os = "android")]
    pub fn share_files(&self, paths: &[std::path::PathBuf]) -> Result<()> {
        let paths = paths
            .iter()
            .map(|path| path.to_string_lossy().into_owned())
            .collect();
        self.handle
            .run_mobile_plugin::<()>("shareFiles", ShareFilesArgs { paths })
            .map_err(Into::into)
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
    #[cfg(target_os = "android")]
    return Ok(MangoOpen {
        handle: api.register_android_plugin("app.mango.open", "MangoOpenPlugin")?,
    });
    #[cfg(desktop)]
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
