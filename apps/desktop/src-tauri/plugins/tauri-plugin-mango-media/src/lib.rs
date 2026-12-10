use std::path::Path;

#[cfg(target_os = "ios")]
use serde::Serialize;
use tauri::{
    Manager, Runtime,
    plugin::{Builder, PluginApi, TauriPlugin},
};

pub mod plan;

pub use plan::VideoInfo;

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_mango_media);

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[cfg(mobile)]
    #[error(transparent)]
    PluginInvoke(#[from] tauri::plugin::mobile::PluginInvokeError),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(
        "the video is still {} after compression (limit {})",
        megabytes(*.smallest_bytes),
        megabytes(*.max_bytes)
    )]
    StillTooLarge { smallest_bytes: u64, max_bytes: u64 },
    #[error(
        "the video is too long to fit in {}; trim it to under {} minutes",
        megabytes(*.max_bytes),
        (.max_duration_secs / 60.0).floor()
    )]
    TooLong {
        max_duration_secs: f64,
        max_bytes: u64,
    },
    #[error("on-device video compression is not available on this platform")]
    Unsupported,
}

#[cfg(target_os = "ios")]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProbeArgs<'a> {
    path: &'a str,
}

#[cfg(target_os = "ios")]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EncodeArgs<'a> {
    input_path: &'a str,
    output_path: &'a str,
    width: u32,
    height: u32,
    fps: f64,
    video_bitrate: u32,
    audio_bitrate: u32,
}

fn megabytes(bytes: u64) -> String {
    format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
}

pub struct MangoMedia<R: Runtime> {
    #[cfg(target_os = "ios")]
    handle: tauri::plugin::PluginHandle<R>,
    #[cfg(not(target_os = "ios"))]
    _runtime: std::marker::PhantomData<fn() -> R>,
}

impl<R: Runtime> MangoMedia<R> {
    #[cfg(target_os = "ios")]
    pub fn compress_video(&self, input: &Path, output: &Path, max_bytes: u64) -> Result<VideoInfo> {
        let input_path = input.to_string_lossy();
        let output_path = output.to_string_lossy();
        let source: VideoInfo = self
            .handle
            .run_mobile_plugin("probeVideo", ProbeArgs { path: &input_path })?;
        let outcome = plan::compress(&source, max_bytes, |attempt| -> Result<VideoInfo> {
            let info: VideoInfo = self.handle.run_mobile_plugin(
                "encodeVideo",
                EncodeArgs {
                    input_path: &input_path,
                    output_path: &output_path,
                    width: attempt.width,
                    height: attempt.height,
                    fps: attempt.fps,
                    video_bitrate: attempt.video_bitrate,
                    audio_bitrate: attempt.audio_bitrate,
                },
            )?;
            let size_bytes = std::fs::metadata(output)?.len();
            Ok(VideoInfo { size_bytes, ..info })
        })?;
        match outcome {
            plan::Outcome::Fits(info) => Ok(info),
            plan::Outcome::StillTooLarge { smallest_bytes } => Err(Error::StillTooLarge {
                smallest_bytes,
                max_bytes,
            }),
            plan::Outcome::TooLong { max_duration_secs } => Err(Error::TooLong {
                max_duration_secs,
                max_bytes,
            }),
        }
    }

    #[cfg(not(target_os = "ios"))]
    pub fn compress_video(
        &self,
        _input: &Path,
        _output: &Path,
        _max_bytes: u64,
    ) -> Result<VideoInfo> {
        Err(Error::Unsupported)
    }
}

pub trait MangoMediaExt<R: Runtime> {
    fn mango_media(&self) -> &MangoMedia<R>;
}

impl<R: Runtime, T: Manager<R>> MangoMediaExt<R> for T {
    fn mango_media(&self) -> &MangoMedia<R> {
        self.state::<MangoMedia<R>>().inner()
    }
}

fn register<R: Runtime>(api: PluginApi<R, ()>) -> Result<MangoMedia<R>> {
    #[cfg(target_os = "ios")]
    return Ok(MangoMedia {
        handle: api.register_ios_plugin(init_plugin_mango_media)?,
    });
    #[cfg(not(target_os = "ios"))]
    {
        let _ = api;
        Ok(MangoMedia {
            _runtime: std::marker::PhantomData,
        })
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("mango-media")
        .setup(|app, api| {
            app.manage(register(api)?);
            Ok(())
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::Error;

    #[test]
    fn errors_describe_sizes_in_megabytes_and_durations_in_minutes() {
        let still = Error::StillTooLarge {
            smallest_bytes: 13 * 1024 * 1024,
            max_bytes: 12 * 1024 * 1024,
        };
        assert_eq!(
            still.to_string(),
            "the video is still 13.0 MB after compression (limit 12.0 MB)"
        );
        let long = Error::TooLong {
            max_duration_secs: 485.0,
            max_bytes: 12 * 1024 * 1024,
        };
        assert_eq!(
            long.to_string(),
            "the video is too long to fit in 12.0 MB; trim it to under 8 minutes"
        );
    }
}
