#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod desktop {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};

    use mango_dictation::config::{CloudProviderPatch, DictationConfigPatch};
    use mango_dictation::{
        DictationEvent, DictationPhase, DictationRuntime, DictationStatus, PermissionKind, platform,
    };
    use tauri::{App, AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

    pub const OVERLAY_LABEL: &str = "dictation-overlay";
    const OVERLAY_WIDTH: f64 = 248.0;
    const OVERLAY_HEIGHT: f64 = 56.0;

    pub struct DictationManager {
        runtime: Arc<DictationRuntime>,
    }

    impl DictationManager {
        pub fn status(&self) -> DictationStatus {
            self.runtime.status()
        }

        pub fn save_config(&self, patch: DictationConfigPatch) -> Result<DictationStatus, String> {
            self.runtime.save_config(patch).map_err(|e| e.to_string())
        }

        pub fn download_model(&self) -> Result<(), String> {
            self.runtime
                .start_model_download()
                .map_err(|e| e.to_string())
        }

        pub fn cancel_download(&self) {
            self.runtime.cancel_model_download();
        }

        pub fn delete_model(&self) -> Result<DictationStatus, String> {
            self.runtime.delete_local_model().map_err(|e| e.to_string())
        }

        pub async fn test_cloud(
            &self,
            override_cfg: Option<CloudProviderPatch>,
        ) -> Result<String, String> {
            self.runtime
                .test_cloud(override_cfg)
                .await
                .map_err(|e| e.to_string())
        }

        pub fn open_permission_settings(&self, kind: PermissionKind) -> Result<(), String> {
            platform::open_permission_settings(kind).map_err(|e| e.to_string())
        }

        pub fn trigger_test(&self) -> Result<DictationPhase, String> {
            self.runtime
                .trigger_test_toggle()
                .map_err(|e| e.to_string())
        }
    }

    pub fn setup(app: &App) -> Result<(), tauri::Error> {
        create_overlay_window(app);

        let config_dir = app.path().app_config_dir()?;
        let models_root = app.path().app_data_dir()?.join("models");
        let tokio_handle =
            tauri::async_runtime::block_on(async { tokio::runtime::Handle::current() });

        let overlay_visible = Arc::new(AtomicBool::new(false));
        let show_overlay_enabled = Arc::new(AtomicBool::new(true));

        let app_for_state = app.handle().clone();
        let visible_flag = overlay_visible.clone();
        let enabled_flag = show_overlay_enabled.clone();
        let on_state = Arc::new(move |event: DictationEvent| {
            let _ = app_for_state.emit("dictation-state", &event);
            let want_visible =
                event.phase != DictationPhase::Idle && enabled_flag.load(Ordering::Relaxed);
            let was_visible = visible_flag.swap(want_visible, Ordering::Relaxed);
            if want_visible != was_visible {
                set_overlay_visibility(&app_for_state, want_visible);
            }
        });

        let app_for_progress = app.handle().clone();
        let on_progress = Arc::new(move |progress| {
            let _ = app_for_progress.emit("dictation-download-progress", &progress);
        });

        let runtime =
            DictationRuntime::start(config_dir, models_root, tokio_handle, on_state, on_progress);
        show_overlay_enabled.store(runtime.should_show_overlay(), Ordering::Relaxed);

        let manager = DictationManager { runtime };
        app.manage(OverlayToggle(show_overlay_enabled));
        app.manage(manager);
        Ok(())
    }

    pub struct OverlayToggle(Arc<AtomicBool>);

    impl OverlayToggle {
        pub fn set(&self, show: bool) {
            self.0.store(show, Ordering::Relaxed);
        }
    }

    fn create_overlay_window(app: &App) {
        let builder = WebviewWindowBuilder::new(
            app,
            OVERLAY_LABEL,
            WebviewUrl::App("index.html?window=dictation-overlay".into()),
        )
        .title("Mango Dictation")
        .inner_size(OVERLAY_WIDTH, OVERLAY_HEIGHT)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .focused(false)
        .visible(false);

        match builder.build() {
            Ok(window) => {
                let _ = window.set_focusable(false);
                #[cfg(target_os = "macos")]
                if let Ok(ns_window) = window.ns_window() {
                    platform::configure_overlay_window(ns_window);
                }
            }
            Err(error) => {
                eprintln!("dictation overlay window unavailable: {error}");
            }
        }
    }

    fn set_overlay_visibility(app: &AppHandle, visible: bool) {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let Some(window) = handle.get_webview_window(OVERLAY_LABEL) else {
                return;
            };
            #[cfg(target_os = "macos")]
            {
                if let Ok(ns_window) = window.ns_window() {
                    if visible {
                        platform::show_overlay_window(ns_window);
                    } else {
                        platform::hide_overlay_window(ns_window);
                    }
                    return;
                }
            }
            if visible {
                let _ = window.show();
            } else {
                let _ = window.hide();
            }
        });
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub use desktop::{DictationManager, OverlayToggle, setup};

#[cfg(any(target_os = "android", target_os = "ios"))]
mod mobile_stub {
    use tauri::App;

    pub struct DictationManager;
    pub struct OverlayToggle;

    impl OverlayToggle {
        pub fn set(&self, _show: bool) {}
    }

    pub fn setup(app: &App) -> Result<(), tauri::Error> {
        use tauri::Manager;
        app.manage(OverlayToggle);
        app.manage(DictationManager);
        Ok(())
    }
}

#[cfg(any(target_os = "android", target_os = "ios"))]
pub use mobile_stub::{DictationManager, OverlayToggle, setup};
