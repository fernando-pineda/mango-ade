pub mod audio;
pub mod cloud;
pub mod config;
pub mod gesture;
pub mod local;
#[cfg(target_os = "macos")]
mod macos;
pub mod model;
pub mod platform;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tokio::sync::Notify;

use crate::audio::{AudioCapture, InputDeviceInfo, TARGET_SAMPLE_RATE, encode_wav_pcm16};
use crate::config::{
    DictationConfig, DictationConfigPatch, DictationConfigPublic, EngineKind, LocalModelId,
    load_config, save_config,
};
use crate::gesture::{GestureAction, GestureMachine};
use crate::local::LocalTranscriber;
use crate::model::{
    DownloadProgress, DownloadState, delete_model, download_model, is_model_downloaded,
    model_disk_size, model_spec,
};
use crate::platform::{HotkeyMonitor, HotkeySignal};

#[derive(Debug, thiserror::Error)]
pub enum DictationError {
    #[error("I/O error at {path}: {source}")]
    Io {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error("Invalid configuration: {0}")]
    InvalidConfig(String),
    #[error("Audio error: {0}")]
    Audio(String),
    #[error("Local model is not downloaded yet")]
    ModelNotDownloaded,
    #[error("Network error: {0}")]
    Network(String),
    #[error("Transcription failed: {0}")]
    Transcription(String),
    #[error("Clipboard error: {0}")]
    Clipboard(String),
    #[error("Hotkey error: {0}")]
    Hotkey(String),
    #[error("Platform error: {0}")]
    Platform(String),
    #[error("Download cancelled")]
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DictationPhase {
    Idle,
    Listening,
    Locked,
    Transcribing,
    Pasted,
    Error,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DictationEvent {
    pub phase: DictationPhase,
    pub level: f32,
    pub text: Option<String>,
    pub error: Option<String>,
    pub auto_pasted: bool,
}

impl DictationEvent {
    pub fn idle() -> Self {
        Self {
            phase: DictationPhase::Idle,
            level: 0.0,
            text: None,
            error: None,
            auto_pasted: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PermissionKind {
    Microphone,
    Accessibility,
    InputMonitoring,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PermissionState {
    Granted,
    Denied,
    NotDetermined,
    Unknown,
    Unsupported,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionsStatus {
    pub supported: bool,
    pub microphone: PermissionState,
    pub accessibility: PermissionState,
    pub input_monitoring: PermissionState,
}

impl PermissionsStatus {
    pub const fn unsupported() -> Self {
        Self {
            supported: false,
            microphone: PermissionState::Unsupported,
            accessibility: PermissionState::Unsupported,
            input_monitoring: PermissionState::Unsupported,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalModelStatus {
    pub id: LocalModelId,
    pub name: String,
    pub downloaded: bool,
    pub loaded: bool,
    pub downloading: bool,
    pub disk_bytes: u64,
    pub approx_total_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DictationStatus {
    pub config: DictationConfigPublic,
    pub model: LocalModelStatus,
    pub permissions: PermissionsStatus,
    pub input_devices: Vec<InputDeviceInfo>,
    pub phase: DictationPhase,
    pub hotkey_error: Option<String>,
}

pub type StateCallback = Arc<dyn Fn(DictationEvent) + Send + Sync>;
pub type ProgressCallback = Arc<dyn Fn(DownloadProgress) + Send + Sync>;

struct InnerState {
    config: DictationConfig,
    gesture: GestureMachine,
    capture: Option<AudioCapture>,
    monitor: Option<HotkeyMonitor>,
    hotkey_error: Option<String>,
    phase: DictationPhase,
    download_cancel: Option<Arc<AtomicBool>>,
    manual_test_active: bool,
}

pub struct DictationRuntime {
    config_dir: PathBuf,
    models_root: PathBuf,
    started_at: Instant,
    state: Mutex<InnerState>,
    local: Arc<LocalTranscriber>,
    on_state: StateCallback,
    on_progress: ProgressCallback,
    deadline_notify: Arc<Notify>,
    generation: AtomicU64,
    tokio_handle: tokio::runtime::Handle,
}

impl DictationRuntime {
    pub fn start(
        config_dir: PathBuf,
        models_root: PathBuf,
        tokio_handle: tokio::runtime::Handle,
        on_state: StateCallback,
        on_progress: ProgressCallback,
    ) -> Arc<Self> {
        let config = load_config(&config_dir).unwrap_or_default();
        let local = Arc::new(LocalTranscriber::new(
            models_root.clone(),
            config.local_model,
            config.idle_unload_secs,
        ));

        let runtime = Arc::new(Self {
            config_dir,
            models_root,
            started_at: Instant::now(),
            state: Mutex::new(InnerState {
                config: config.clone(),
                gesture: GestureMachine::default(),
                capture: None,
                monitor: None,
                hotkey_error: None,
                phase: DictationPhase::Idle,
                download_cancel: None,
                manual_test_active: false,
            }),
            local,
            on_state,
            on_progress,
            deadline_notify: Arc::new(Notify::new()),
            generation: AtomicU64::new(0),
            tokio_handle: tokio_handle.clone(),
        });

        runtime.rebind_hotkey();

        let idle_rt = runtime.clone();
        tokio_handle.spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(10));
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                interval.tick().await;
                idle_rt.local.unload_if_idle(Instant::now());
            }
        });

        let tick_rt = runtime.clone();
        tokio_handle.spawn(async move {
            loop {
                let next_deadline = tick_rt
                    .state
                    .lock()
                    .ok()
                    .and_then(|s| s.gesture.next_deadline_ms());
                match next_deadline {
                    Some(deadline_ms) => {
                        let now_ms = tick_rt.now_ms();
                        let wait_ms = deadline_ms.saturating_sub(now_ms);
                        tokio::select! {
                            _ = tokio::time::sleep(Duration::from_millis(wait_ms)) => {
                                tick_rt.handle_tick();
                            }
                            _ = tick_rt.deadline_notify.notified() => {}
                        }
                    }
                    None => {
                        tick_rt.deadline_notify.notified().await;
                    }
                }
            }
        });

        runtime
    }

    fn now_ms(&self) -> u64 {
        self.started_at.elapsed().as_millis() as u64
    }

    pub fn status(&self) -> DictationStatus {
        let (config_pub, model_id, phase, downloading, hotkey_error) = {
            let guard = self.state.lock().expect("dictation state lock");
            (
                guard.config.public_view(),
                guard.config.local_model,
                guard.phase,
                guard.download_cancel.is_some(),
                guard.hotkey_error.clone(),
            )
        };
        let spec = model_spec(model_id);
        let approx_total_bytes: u64 = spec.files.iter().map(|f| f.approx_bytes).sum();
        let model = LocalModelStatus {
            id: model_id,
            name: spec.display_name.to_owned(),
            downloaded: is_model_downloaded(&self.models_root, model_id),
            loaded: self.local.is_loaded(),
            downloading,
            disk_bytes: model_disk_size(&self.models_root, model_id),
            approx_total_bytes,
        };
        DictationStatus {
            config: config_pub,
            model,
            permissions: platform::check_permissions(),
            input_devices: audio::list_input_devices(),
            phase,
            hotkey_error,
        }
    }

    pub fn save_config(
        self: &Arc<Self>,
        patch: DictationConfigPatch,
    ) -> Result<DictationStatus, DictationError> {
        let updated = {
            let mut guard = self
                .state
                .lock()
                .map_err(|_| DictationError::Platform("State lock poisoned".to_owned()))?;
            let mut next = guard.config.clone();
            next.apply_patch(patch);
            save_config(&self.config_dir, &next)?;
            guard.config = next.clone();
            next
        };

        self.local.set_idle_unload_secs(updated.idle_unload_secs);
        self.rebind_hotkey();
        Ok(self.status())
    }

    pub fn start_model_download(self: &Arc<Self>) -> Result<(), DictationError> {
        let (model_id, cancel) = {
            let mut guard = self
                .state
                .lock()
                .map_err(|_| DictationError::Platform("State lock poisoned".to_owned()))?;
            if guard.download_cancel.is_some() {
                return Ok(());
            }
            let cancel = Arc::new(AtomicBool::new(false));
            guard.download_cancel = Some(cancel.clone());
            (guard.config.local_model, cancel)
        };

        let rt = self.clone();
        self.tokio_handle.spawn(async move {
            let progress_cb = rt.on_progress.clone();
            let result = download_model(&rt.models_root, model_id, cancel, move |p| {
                progress_cb(p);
            })
            .await;

            if let Ok(mut guard) = rt.state.lock() {
                guard.download_cancel = None;
            }

            if let Err(err) = result
                && !matches!(err, DictationError::Cancelled)
            {
                (rt.on_progress)(DownloadProgress {
                    model_id,
                    state: DownloadState::Error,
                    downloaded_bytes: 0,
                    total_bytes: 0,
                    percent: 0.0,
                    current_file: None,
                    error: Some(err.to_string()),
                });
            }
        });
        Ok(())
    }

    pub fn cancel_model_download(&self) {
        if let Ok(guard) = self.state.lock()
            && let Some(cancel) = &guard.download_cancel
        {
            cancel.store(true, Ordering::Relaxed);
        }
    }

    pub fn delete_local_model(&self) -> Result<DictationStatus, DictationError> {
        self.cancel_model_download();
        self.local.unload();
        let model_id = self
            .state
            .lock()
            .map(|g| g.config.local_model)
            .unwrap_or_default();
        delete_model(&self.models_root, model_id)?;
        Ok(self.status())
    }

    pub async fn test_cloud(
        &self,
        patch_override: Option<config::CloudProviderPatch>,
    ) -> Result<String, DictationError> {
        let cloud_cfg = {
            let guard = self
                .state
                .lock()
                .map_err(|_| DictationError::Platform("State lock poisoned".to_owned()))?;
            let mut cfg = guard.config.clone();
            if let Some(cloud_patch) = patch_override {
                cfg.apply_patch(DictationConfigPatch {
                    enabled: cfg.enabled,
                    hotkey: cfg.hotkey.clone(),
                    engine: cfg.engine,
                    local_model: cfg.local_model,
                    idle_unload_secs: cfg.idle_unload_secs,
                    cloud: cloud_patch,
                    auto_paste: cfg.auto_paste,
                    show_overlay: cfg.show_overlay,
                    input_device: cfg.input_device.clone(),
                });
            }
            cfg.cloud
        };
        cloud::test_cloud_connection(&cloud_cfg).await
    }

    pub fn trigger_test_toggle(self: &Arc<Self>) -> Result<DictationPhase, DictationError> {
        let should_stop = {
            let guard = self
                .state
                .lock()
                .map_err(|_| DictationError::Platform("State lock poisoned".to_owned()))?;
            guard.manual_test_active && guard.capture.is_some()
        };

        if should_stop {
            let capture = {
                let mut guard = self
                    .state
                    .lock()
                    .map_err(|_| DictationError::Platform("State lock poisoned".to_owned()))?;
                guard.manual_test_active = false;
                guard.phase = DictationPhase::Transcribing;
                guard.capture.take()
            };
            self.emit_state(DictationEvent {
                phase: DictationPhase::Transcribing,
                level: 0.0,
                text: None,
                error: None,
                auto_pasted: false,
            });
            if let Some(capture) = capture {
                self.spawn_transcription(capture);
            }
            return Ok(DictationPhase::Transcribing);
        }

        self.start_capture_internal(DictationPhase::Locked, true)?;
        Ok(DictationPhase::Locked)
    }

    fn rebind_hotkey(self: &Arc<Self>) {
        let (enabled, hotkey) = {
            let mut guard = match self.state.lock() {
                Ok(g) => g,
                Err(_) => return,
            };
            guard.monitor = None;
            guard.hotkey_error = None;
            (guard.config.enabled, guard.config.hotkey.clone())
        };

        if !enabled {
            return;
        }

        let rt = self.clone();
        match HotkeyMonitor::start(
            hotkey,
            Arc::new(move |signal| {
                rt.handle_signal(signal);
            }),
        ) {
            Ok(monitor) => {
                if let Ok(mut guard) = self.state.lock() {
                    guard.monitor = Some(monitor);
                    guard.hotkey_error = None;
                }
            }
            Err(err) => {
                if let Ok(mut guard) = self.state.lock() {
                    guard.hotkey_error = Some(err.to_string());
                }
            }
        }
    }

    fn handle_signal(self: &Arc<Self>, signal: HotkeySignal) {
        let now = self.now_ms();
        let action = {
            let Ok(mut guard) = self.state.lock() else {
                return;
            };
            if !guard.config.enabled {
                return;
            }
            match signal {
                HotkeySignal::Down => guard.gesture.on_key_down(now),
                HotkeySignal::Up => guard.gesture.on_key_up(now),
                HotkeySignal::Escape => guard.gesture.on_escape(),
            }
        };
        self.apply_gesture_action(action);
        self.deadline_notify.notify_one();
    }

    fn handle_tick(self: &Arc<Self>) {
        let now = self.now_ms();
        let action = {
            let Ok(mut guard) = self.state.lock() else {
                return;
            };
            guard.gesture.on_tick(now)
        };
        self.apply_gesture_action(action);
    }

    fn apply_gesture_action(self: &Arc<Self>, action: GestureAction) {
        match action {
            GestureAction::Noop => {}
            GestureAction::StartCapture => {
                if let Err(err) = self.start_capture_internal(DictationPhase::Listening, false) {
                    if let Ok(mut guard) = self.state.lock() {
                        guard.gesture.on_escape();
                        guard.phase = DictationPhase::Error;
                    }
                    self.emit_error(err.to_string());
                }
            }
            GestureAction::ConfirmHold => {
                if let Ok(mut guard) = self.state.lock() {
                    guard.phase = DictationPhase::Listening;
                }
            }
            GestureAction::EnterLocked => {
                if let Ok(mut guard) = self.state.lock() {
                    guard.phase = DictationPhase::Locked;
                }
                self.emit_state(DictationEvent {
                    phase: DictationPhase::Locked,
                    level: 0.0,
                    text: None,
                    error: None,
                    auto_pasted: false,
                });
            }
            GestureAction::CancelCapture => {
                let capture = self.state.lock().ok().and_then(|mut g| {
                    g.phase = DictationPhase::Idle;
                    g.manual_test_active = false;
                    g.capture.take()
                });
                if let Some(capture) = capture {
                    capture.cancel();
                }
                self.generation.fetch_add(1, Ordering::Relaxed);
                self.emit_state(DictationEvent::idle());
            }
            GestureAction::StopAndTranscribe => {
                let capture = self.state.lock().ok().and_then(|mut g| {
                    g.phase = DictationPhase::Transcribing;
                    g.manual_test_active = false;
                    g.capture.take()
                });
                self.emit_state(DictationEvent {
                    phase: DictationPhase::Transcribing,
                    level: 0.0,
                    text: None,
                    error: None,
                    auto_pasted: false,
                });
                if let Some(capture) = capture {
                    self.spawn_transcription(capture);
                } else {
                    self.finish_to_idle();
                }
            }
        }
    }

    fn start_capture_internal(
        self: &Arc<Self>,
        phase: DictationPhase,
        manual_test: bool,
    ) -> Result<(), DictationError> {
        let input_device = self
            .state
            .lock()
            .ok()
            .and_then(|g| g.config.input_device.clone());

        let rt = self.clone();
        let on_level = Arc::new(move |level: f32| {
            let current_phase = rt.state.lock().ok().map(|g| g.phase);
            if matches!(
                current_phase,
                Some(DictationPhase::Listening | DictationPhase::Locked)
            ) {
                rt.emit_state(DictationEvent {
                    phase: current_phase.unwrap_or(DictationPhase::Listening),
                    level,
                    text: None,
                    error: None,
                    auto_pasted: false,
                });
            }
        });

        let capture = AudioCapture::start(input_device.as_deref(), on_level)?;
        let generation = self.generation.fetch_add(1, Ordering::Relaxed) + 1;
        let _ = generation;
        if let Ok(mut guard) = self.state.lock() {
            if let Some(prev) = guard.capture.take() {
                prev.cancel();
            }
            guard.capture = Some(capture);
            guard.phase = phase;
            guard.manual_test_active = manual_test;
        }

        self.emit_state(DictationEvent {
            phase,
            level: 0.0,
            text: None,
            error: None,
            auto_pasted: false,
        });
        Ok(())
    }

    fn spawn_transcription(self: &Arc<Self>, capture: AudioCapture) {
        let rt = self.clone();
        let generation = self.generation.fetch_add(1, Ordering::Relaxed) + 1;

        self.tokio_handle.spawn(async move {
            let samples = tokio::task::spawn_blocking(move || capture.stop())
                .await
                .unwrap_or_default();

            if samples.len() < (TARGET_SAMPLE_RATE as usize / 10) {
                rt.finish_to_idle();
                return;
            }

            let config = match rt.state.lock() {
                Ok(guard) => guard.config.clone(),
                Err(_) => {
                    rt.finish_to_idle();
                    return;
                }
            };

            let transcript = match config.engine {
                EngineKind::Local => {
                    let local = rt.local.clone();
                    tokio::task::spawn_blocking(move || local.transcribe(&samples))
                        .await
                        .unwrap_or_else(|e| Err(DictationError::Transcription(e.to_string())))
                }
                EngineKind::Cloud => {
                    let wav = encode_wav_pcm16(&samples, TARGET_SAMPLE_RATE);
                    cloud::transcribe_cloud(&config.cloud, wav).await
                }
            };

            match transcript {
                Ok(text) if text.trim().is_empty() => {
                    rt.finish_to_idle();
                }
                Ok(text) => {
                    let auto_paste = config.auto_paste;
                    let text_for_paste = text.clone();
                    let paste_res = tokio::task::spawn_blocking(move || {
                        platform::copy_and_paste(&text_for_paste, auto_paste)
                    })
                    .await
                    .unwrap_or_else(|e| Err(DictationError::Clipboard(e.to_string())));

                    match paste_res {
                        Ok(auto_pasted) => {
                            if let Ok(mut guard) = rt.state.lock() {
                                guard.gesture.on_transcription_finished();
                                guard.phase = DictationPhase::Pasted;
                            }
                            rt.emit_state(DictationEvent {
                                phase: DictationPhase::Pasted,
                                level: 0.0,
                                text: Some(text),
                                error: None,
                                auto_pasted,
                            });
                            rt.schedule_idle_reset(generation, Duration::from_millis(1500));
                        }
                        Err(err) => {
                            rt.emit_error(err.to_string());
                            rt.schedule_idle_reset(generation, Duration::from_millis(3200));
                        }
                    }
                }
                Err(err) => {
                    rt.emit_error(err.to_string());
                    rt.schedule_idle_reset(generation, Duration::from_millis(3200));
                }
            }
        });
    }

    fn finish_to_idle(&self) {
        if let Ok(mut guard) = self.state.lock() {
            guard.gesture.on_transcription_finished();
            guard.phase = DictationPhase::Idle;
        }
        self.emit_state(DictationEvent::idle());
    }

    fn emit_error(&self, message: String) {
        if let Ok(mut guard) = self.state.lock() {
            guard.gesture.on_transcription_finished();
            guard.phase = DictationPhase::Error;
        }
        self.emit_state(DictationEvent {
            phase: DictationPhase::Error,
            level: 0.0,
            text: None,
            error: Some(message),
            auto_pasted: false,
        });
    }

    fn schedule_idle_reset(self: &Arc<Self>, expected_gen: u64, delay: Duration) {
        let rt = self.clone();
        self.tokio_handle.spawn(async move {
            tokio::time::sleep(delay).await;
            if rt.generation.load(Ordering::Relaxed) == expected_gen {
                rt.finish_to_idle();
            }
        });
    }

    fn emit_state(&self, event: DictationEvent) {
        (self.on_state)(event);
    }

    pub fn should_show_overlay(&self) -> bool {
        self.state
            .lock()
            .map(|g| g.config.show_overlay)
            .unwrap_or(true)
    }
}
