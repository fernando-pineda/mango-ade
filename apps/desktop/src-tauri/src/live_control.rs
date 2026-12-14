#[cfg(desktop)]
pub use desktop::*;
#[cfg(mobile)]
pub use mobile::*;

#[cfg(desktop)]
mod desktop {
    use std::path::PathBuf;
    use std::sync::Arc;
    use std::time::Duration;

    use mango_computer_use::cerebras::{
        CerebrasClient, CerebrasConfig, DEFAULT_BASE_URL, DEFAULT_MODEL, ESCALATION_MODEL,
        LatencyProbe,
    };
    use mango_computer_use::driver::{
        DesktopDriver, DriverError, DriverEvent, PermissionKind, Permissions,
    };
    use mango_computer_use::geometry::CoordinateSpace;
    use mango_computer_use::voice::{
        CATALOG, VoiceEngine, VoiceLanguage, VoiceModelInfo, VoiceModelStatus, VoiceSettings,
    };
    use mango_computer_use::{
        ActionSpeed, EngineConfig, LiveCommand, LiveEngine, LiveEvent, LiveHandle, Mode,
        SpeechEvent,
    };
    use serde::{Deserialize, Serialize};
    use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};
    use tokio::sync::Mutex;
    use tokio::task::JoinHandle;

    use crate::config::{self, PlaceId};
    use crate::place::{CommandError, Places};
    use crate::vault;

    pub const HUD_LABEL: &str = "live-control-hud";
    const DEFAULT_VAULT_KEY: &str = "litellm-cerebras-api-key";

    #[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
    #[serde(default)]
    pub struct LiveControlSettings {
        pub model: String,
        pub base_url: String,
        pub vault_key: String,
        pub escalation_model: String,
        pub escalate_on_stall: bool,
        pub action_speed: ActionSpeed,
        pub custom_instructions: String,
        pub history_frames: usize,
        pub coordinate_space: CoordinateSpace,
        pub mode: Mode,
        pub hotkey: String,
        pub confirm_sensitive: bool,
        pub pause_on_user_input: bool,
        pub overlay: bool,
        pub speak_feedback: bool,
        pub voice_engine: VoiceEngine,
        pub voice_language: VoiceLanguage,
        pub vad_sensitivity: f32,
        pub stability_ms: u64,
    }

    impl Default for LiveControlSettings {
        fn default() -> Self {
            Self {
                model: DEFAULT_MODEL.to_owned(),
                base_url: DEFAULT_BASE_URL.to_owned(),
                vault_key: DEFAULT_VAULT_KEY.to_owned(),
                escalation_model: ESCALATION_MODEL.to_owned(),
                escalate_on_stall: true,
                action_speed: ActionSpeed::Balanced,
                custom_instructions: String::new(),
                history_frames: 2,
                coordinate_space: CoordinateSpace::Normalized,
                mode: Mode::Act,
                hotkey: "Ctrl+Space".to_owned(),
                confirm_sensitive: true,
                pause_on_user_input: true,
                overlay: true,
                speak_feedback: false,
                voice_engine: VoiceEngine::AppleOnDevice,
                voice_language: VoiceLanguage::Auto,
                vad_sensitivity: 0.6,
                stability_ms: 180,
            }
        }
    }

    impl LiveControlSettings {
        fn voice(&self) -> VoiceSettings {
            VoiceSettings {
                engine: self.voice_engine,
                language: self.voice_language,
                vad_sensitivity: self.vad_sensitivity.clamp(0.0, 1.0),
                speak_feedback: self.speak_feedback,
            }
        }

        fn engine(&self) -> EngineConfig {
            EngineConfig {
                space: self.coordinate_space,
                confirm_sensitive: self.confirm_sensitive,
                pause_on_user_input: self.pause_on_user_input,
                overlay: self.overlay,
                escalate_on_stall: self.escalate_on_stall,
                speed: self.action_speed,
                instructions: self.custom_instructions.trim().to_owned(),
                history_frames: self.history_frames.min(3),
                speak_feedback: self.speak_feedback,
                stability: Duration::from_millis(self.stability_ms.clamp(0, 1_000)),
                ..EngineConfig::default()
            }
        }

        fn validate(&self) -> Result<(), CommandError> {
            if self.base_url.trim().starts_with("https://") {
                Ok(())
            } else {
                Err(refused("The Cerebras URL must start with https://"))
            }
        }

        fn hotkey_keys(&self) -> Vec<String> {
            self.hotkey
                .split('+')
                .map(|key| match key.trim().to_ascii_lowercase().as_str() {
                    "cmdorctrl" | "commandorcontrol" | "command" => "cmd".to_owned(),
                    "control" => "ctrl".to_owned(),
                    "option" => "alt".to_owned(),
                    other => other.to_owned(),
                })
                .collect()
        }

        fn cerebras(&self) -> CerebrasConfig {
            CerebrasConfig {
                base_url: self.base_url.trim_end_matches('/').to_owned(),
                model: self.model.clone(),
                escalation_model: Some(self.escalation_model.trim().to_owned())
                    .filter(|model| !model.is_empty() && *model != self.model),
                ..CerebrasConfig::default()
            }
        }
    }

    pub fn load_settings() -> LiveControlSettings {
        config::live_control()
            .ok()
            .and_then(|table| table.try_into().ok())
            .unwrap_or_default()
    }

    #[derive(Debug, Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct StatusDto {
        pub platform: &'static str,
        pub driver: Option<&'static str>,
        pub available: bool,
        pub reason: Option<String>,
        pub running: bool,
        pub listening: bool,
        pub hud_open: bool,
        pub settings: LiveControlSettings,
        pub voice_catalog: &'static [VoiceModelInfo],
    }

    #[derive(Default)]
    struct Inner {
        driver: Option<Arc<dyn DesktopDriver>>,
        engine: Option<LiveHandle>,
        engine_settings: Option<LiveControlSettings>,
        client: Option<(CerebrasConfig, String, Arc<CerebrasClient>)>,
        forward: Option<JoinHandle<()>>,
        listening: bool,
    }

    #[derive(Default)]
    pub struct LiveControl {
        inner: Mutex<Inner>,
        starting: Mutex<()>,
    }

    fn platform() -> &'static str {
        if cfg!(target_os = "macos") {
            "macos"
        } else if cfg!(target_os = "linux") {
            "linux"
        } else {
            "other"
        }
    }

    fn refused(error: impl ToString) -> CommandError {
        CommandError::Refused(error.to_string())
    }

    fn helper_path() -> Option<PathBuf> {
        if let Some(path) = std::env::var_os("MANGO_LIVE_HELPER") {
            return Some(PathBuf::from(path));
        }
        let exe = std::env::current_exe().ok()?;
        let beside = exe.parent()?.join("mango-live-helper");
        beside.is_file().then_some(beside)
    }

    async fn open_driver() -> Result<Arc<dyn DesktopDriver>, DriverError> {
        #[cfg(target_os = "macos")]
        {
            let path = helper_path().ok_or_else(|| {
                DriverError::Unavailable(
                    "mango-live-helper is not installed next to Mango".to_owned(),
                )
            })?;
            let driver = mango_computer_use::helper::HelperDriver::spawn(&path).await?;
            if let Err(error) = driver.register_hotkey(load_settings().hotkey_keys()).await {
                eprintln!("Live Control hotkey not registered: {error}");
            }
            Ok(Arc::new(driver))
        }
        #[cfg(target_os = "linux")]
        {
            let _ = helper_path;
            let display = std::env::var("DISPLAY")
                .ok()
                .filter(|display| !display.is_empty())
                .ok_or_else(|| {
                    DriverError::Unavailable(
                        "Live Control needs an X11 display on Linux".to_owned(),
                    )
                })?;
            Ok(Arc::new(mango_computer_use::linux::X11Driver::new(display)))
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        {
            let _ = helper_path;
            Err(DriverError::Unavailable(
                "Live Control runs on macOS and Linux".to_owned(),
            ))
        }
    }

    fn emit_event(app: &AppHandle, event: LiveEvent) {
        let (name, delivered) = match &event {
            LiveEvent::State { .. } => (
                "live-control://state",
                app.emit("live-control://state", &event),
            ),
            LiveEvent::Step(step) => ("live-control://step", app.emit("live-control://step", step)),
            LiveEvent::Overlay(command) => (
                "live-control://overlay",
                app.emit("live-control://overlay", command),
            ),
            LiveEvent::Transcript { .. } => (
                "live-control://transcript",
                app.emit("live-control://transcript", &event),
            ),
            LiveEvent::Confirmation { .. } => (
                "live-control://confirmation",
                app.emit("live-control://confirmation", &event),
            ),
            LiveEvent::Say { .. } => ("live-control://say", app.emit("live-control://say", &event)),
            LiveEvent::Error { .. } => (
                "live-control://error",
                app.emit("live-control://error", &event),
            ),
        };
        if let Err(error) = delivered {
            eprintln!("{name} not delivered: {error}");
        }
    }

    impl LiveControl {
        async fn driver(&self, app: &AppHandle) -> Result<Arc<dyn DesktopDriver>, CommandError> {
            let mut inner = self.inner.lock().await;
            if let Some(driver) = &inner.driver {
                if driver.alive() {
                    return Ok(driver.clone());
                }
                inner.driver = None;
                inner.engine = None;
                inner.engine_settings = None;
                inner.listening = false;
                if let Some(forward) = inner.forward.take() {
                    forward.abort();
                }
            }
            let driver = open_driver().await.map_err(refused)?;
            let mut events = driver.subscribe();
            let handle = app.clone();
            inner.forward = Some(tokio::spawn(async move {
                loop {
                    match events.recv().await {
                        Ok(DriverEvent::VoiceModel(status)) => {
                            let _ = handle.emit("live-control://voice-model", status);
                        }
                        Ok(DriverEvent::Level { rms }) => {
                            let _ = handle.emit("live-control://level", rms);
                        }
                        Ok(DriverEvent::Hotkey) => {
                            if let Err(error) = toggle_hud(&handle) {
                                eprintln!("Live Control HUD not toggled: {error:?}");
                            }
                        }
                        Ok(_) | Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    }
                }
            }));
            inner.driver = Some(driver.clone());
            Ok(driver)
        }

        async fn client(
            &self,
            places: &Places,
            settings: &LiveControlSettings,
        ) -> Result<Arc<CerebrasClient>, CommandError> {
            settings.validate()?;
            let config = settings.cerebras();
            {
                let inner = self.inner.lock().await;
                if let Some((known, vault_key, client)) = &inner.client
                    && *known == config
                    && *vault_key == settings.vault_key
                {
                    return Ok(client.clone());
                }
            }
            let connector = places.connector(PlaceId::local())?;
            let password = vault::password(&connector, settings.vault_key.clone()).await?;
            let client = Arc::new(
                CerebrasClient::new(config.clone(), password.expose().to_owned())
                    .map_err(refused)?,
            );
            self.inner.lock().await.client =
                Some((config, settings.vault_key.clone(), client.clone()));
            Ok(client)
        }

        async fn engine(
            &self,
            app: &AppHandle,
            places: &Places,
        ) -> Result<tokio::sync::mpsc::Sender<LiveCommand>, CommandError> {
            let _starting = self.starting.lock().await;
            let settings = load_settings();
            settings.validate()?;
            {
                let inner = self.inner.lock().await;
                if let (Some(engine), Some(known)) = (&inner.engine, &inner.engine_settings)
                    && *known == settings
                    && inner.driver.as_ref().is_some_and(|driver| driver.alive())
                {
                    return Ok(engine.sender());
                }
            }
            let driver = self.driver(app).await?;
            let client = self.client(places, &settings).await?;
            let previous = {
                let mut inner = self.inner.lock().await;
                inner.engine_settings = None;
                inner.engine.take()
            };
            if let Some(previous) = previous {
                previous.shutdown().await;
            }
            let warm = client.clone();
            tokio::spawn(async move {
                let _ = warm.models().await;
            });
            let handle = app.clone();
            let engine = LiveEngine::spawn(
                driver,
                client,
                settings.engine(),
                Arc::new(move |event| emit_event(&handle, event)),
            );
            let sender = engine.sender();
            let mut inner = self.inner.lock().await;
            inner.engine = Some(engine);
            inner.engine_settings = Some(settings);
            Ok(sender)
        }

        async fn send(&self, command: LiveCommand) -> Result<(), CommandError> {
            let inner = self.inner.lock().await;
            let engine = inner
                .engine
                .as_ref()
                .ok_or_else(|| refused("Live Control is not running"))?;
            if engine.send(command).await {
                Ok(())
            } else {
                Err(refused("Live Control stopped"))
            }
        }
    }

    #[tauri::command]
    pub async fn live_control_status(
        app: AppHandle,
        live: State<'_, LiveControl>,
    ) -> Result<StatusDto, CommandError> {
        let settings = load_settings();
        let inner = live.inner.lock().await;
        let (available, reason) = match (&inner.driver, platform()) {
            (Some(_), _) => (true, None),
            (None, "macos") => match helper_path() {
                Some(_) => (true, None),
                None => (
                    false,
                    Some("mango-live-helper is not installed next to Mango".to_owned()),
                ),
            },
            (None, "linux") => match std::env::var("DISPLAY") {
                Ok(display) if !display.is_empty() => (true, None),
                _ => (
                    false,
                    Some("Live Control needs an X11 display on Linux".to_owned()),
                ),
            },
            _ => (
                false,
                Some("Live Control runs on macOS and Linux".to_owned()),
            ),
        };
        Ok(StatusDto {
            platform: platform(),
            driver: inner.driver.as_ref().map(|driver| driver.name()),
            available,
            reason,
            running: inner.engine.is_some(),
            listening: inner.listening,
            hud_open: app.get_webview_window(HUD_LABEL).is_some(),
            settings,
            voice_catalog: CATALOG,
        })
    }

    #[tauri::command]
    pub async fn live_control_save_settings(
        live: State<'_, LiveControl>,
        settings: LiveControlSettings,
    ) -> Result<LiveControlSettings, CommandError> {
        settings.validate()?;
        let driver = live.inner.lock().await.driver.clone();
        if settings.hotkey != load_settings().hotkey
            && let Some(driver) = driver
        {
            match driver.register_hotkey(settings.hotkey_keys()).await {
                Ok(()) | Err(DriverError::Unsupported(_)) => {}
                Err(error) => return Err(refused(error)),
            }
        }
        let table = toml::Table::try_from(&settings).map_err(refused)?;
        config::save_live_control(&table).map_err(refused)?;
        Ok(load_settings())
    }

    #[tauri::command]
    pub async fn live_control_permissions(
        app: AppHandle,
        live: State<'_, LiveControl>,
    ) -> Result<Permissions, CommandError> {
        Ok(live.driver(&app).await?.permissions().await)
    }

    #[tauri::command]
    pub async fn live_control_request_permission(
        app: AppHandle,
        live: State<'_, LiveControl>,
        kind: PermissionKind,
    ) -> Result<Permissions, CommandError> {
        let driver = live.driver(&app).await?;
        driver.request_permission(kind).await.map_err(refused)?;
        Ok(driver.permissions().await)
    }

    #[tauri::command]
    pub async fn live_control_open_permission_settings(
        app: AppHandle,
        live: State<'_, LiveControl>,
        kind: PermissionKind,
    ) -> Result<(), CommandError> {
        live.driver(&app)
            .await?
            .open_permission_settings(kind)
            .await
            .map_err(refused)
    }

    #[tauri::command]
    pub async fn live_control_test_cerebras(
        places: State<'_, Places>,
        live: State<'_, LiveControl>,
    ) -> Result<LatencyProbe, CommandError> {
        let client = live.client(&places, &load_settings()).await?;
        Ok(client.probe().await)
    }

    #[tauri::command]
    pub async fn live_control_start(
        app: AppHandle,
        places: State<'_, Places>,
        live: State<'_, LiveControl>,
        goal: String,
        mode: Mode,
    ) -> Result<(), CommandError> {
        let goal = goal.trim().to_owned();
        if goal.is_empty() {
            return Err(refused("Tell Live Control what to do"));
        }
        let engine = live.engine(&app, &places).await?;
        engine
            .send(LiveCommand::Start { goal, mode })
            .await
            .map_err(|_| refused("Live Control stopped"))
    }

    #[tauri::command]
    pub async fn live_control_steer(
        live: State<'_, LiveControl>,
        text: String,
    ) -> Result<(), CommandError> {
        live.send(LiveCommand::Steer { text }).await
    }

    #[tauri::command]
    pub async fn live_control_set_mode(
        live: State<'_, LiveControl>,
        mode: Mode,
    ) -> Result<(), CommandError> {
        live.send(LiveCommand::SetMode(mode)).await
    }

    #[tauri::command]
    pub async fn live_control_pause(live: State<'_, LiveControl>) -> Result<(), CommandError> {
        live.send(LiveCommand::Pause).await
    }

    #[tauri::command]
    pub async fn live_control_resume(live: State<'_, LiveControl>) -> Result<(), CommandError> {
        live.send(LiveCommand::Resume).await
    }

    #[tauri::command]
    pub async fn live_control_stop(live: State<'_, LiveControl>) -> Result<(), CommandError> {
        match live.send(LiveCommand::Stop).await {
            Err(CommandError::Refused(_)) | Ok(()) => Ok(()),
            Err(error) => Err(error),
        }
    }

    #[tauri::command]
    pub async fn live_control_confirm(
        live: State<'_, LiveControl>,
        approve: bool,
    ) -> Result<(), CommandError> {
        live.send(LiveCommand::Confirm { approve }).await
    }

    #[tauri::command]
    pub async fn live_control_dismiss_annotation(
        live: State<'_, LiveControl>,
        id: u64,
    ) -> Result<(), CommandError> {
        live.send(LiveCommand::DismissAnnotation { id }).await
    }

    #[tauri::command]
    pub async fn live_control_voice_start(
        app: AppHandle,
        places: State<'_, Places>,
        live: State<'_, LiveControl>,
    ) -> Result<(), CommandError> {
        live.engine(&app, &places).await?;
        let driver = live.driver(&app).await?;
        driver
            .listen(true, load_settings().voice())
            .await
            .map_err(refused)?;
        live.inner.lock().await.listening = true;
        Ok(())
    }

    #[tauri::command]
    pub async fn live_control_voice_stop(
        app: AppHandle,
        live: State<'_, LiveControl>,
    ) -> Result<(), CommandError> {
        let driver = live.driver(&app).await?;
        live.inner.lock().await.listening = false;
        driver
            .listen(false, load_settings().voice())
            .await
            .map_err(refused)
    }

    #[tauri::command]
    pub async fn live_control_voice_transcript(
        app: AppHandle,
        places: State<'_, Places>,
        live: State<'_, LiveControl>,
        text: String,
        is_final: bool,
    ) -> Result<(), CommandError> {
        let engine = live.engine(&app, &places).await?;
        let event = if is_final {
            SpeechEvent::Final { text }
        } else {
            SpeechEvent::Partial { text }
        };
        engine
            .send(LiveCommand::Speech(event))
            .await
            .map_err(|_| refused("Live Control stopped"))
    }

    #[tauri::command]
    pub async fn live_control_voice_models(
        app: AppHandle,
        live: State<'_, LiveControl>,
    ) -> Result<Vec<VoiceModelStatus>, CommandError> {
        match live.driver(&app).await {
            Ok(driver) => Ok(driver.voice_models().await),
            Err(CommandError::Refused(reason)) => {
                Ok(mango_computer_use::voice::unavailable_everywhere(&reason))
            }
            Err(error) => Err(error),
        }
    }

    #[tauri::command]
    pub async fn live_control_download_voice_model(
        app: AppHandle,
        live: State<'_, LiveControl>,
        engine: VoiceEngine,
    ) -> Result<(), CommandError> {
        live.driver(&app)
            .await?
            .download_voice_model(engine)
            .await
            .map_err(refused)
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
    #[serde(rename_all = "snake_case")]
    pub enum HudDock {
        Left,
        Center,
        Right,
    }

    const HUD_WIDTH: f64 = 560.0;
    const HUD_HEIGHT: f64 = 68.0;
    const HUD_MARGIN: f64 = 16.0;
    const HUD_TOP: f64 = 36.0;

    fn hud_position(monitor: &tauri::Monitor, edge: HudDock) -> (f64, f64) {
        let scale = monitor.scale_factor();
        let left = f64::from(monitor.position().x) / scale;
        let width = f64::from(monitor.size().width) / scale;
        let x = match edge {
            HudDock::Left => left + HUD_MARGIN,
            HudDock::Center => left + (width - HUD_WIDTH) / 2.0,
            HudDock::Right => left + width - HUD_WIDTH - HUD_MARGIN,
        };
        (x, f64::from(monitor.position().y) / scale + HUD_TOP)
    }

    fn hud_changed(app: &AppHandle, open: bool) {
        if let Err(error) = app.emit("live-control://hud", open) {
            eprintln!("live-control://hud not delivered: {error}");
        }
    }

    fn open_hud(app: &AppHandle) -> Result<(), CommandError> {
        if let Some(window) = app.get_webview_window(HUD_LABEL) {
            window.show().map_err(refused)?;
            window.set_focus().map_err(refused)?;
            hud_changed(app, true);
            return Ok(());
        }
        let (x, y) = app
            .primary_monitor()
            .ok()
            .flatten()
            .map_or((400.0, HUD_TOP), |monitor| {
                hud_position(&monitor, HudDock::Center)
            });
        let window = WebviewWindowBuilder::new(app, HUD_LABEL, WebviewUrl::App("hud.html".into()))
            .title("Live Control")
            .inner_size(HUD_WIDTH, HUD_HEIGHT)
            .position(x, y)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .resizable(false)
            .always_on_top(true)
            .visible_on_all_workspaces(true)
            .skip_taskbar(true)
            .content_protected(true)
            .build()
            .map_err(refused)?;
        let handle = app.clone();
        window.on_window_event(move |event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                hud_changed(&handle, false);
            }
        });
        hud_changed(app, true);
        Ok(())
    }

    fn close_hud(app: &AppHandle) -> Result<(), CommandError> {
        match app.get_webview_window(HUD_LABEL) {
            Some(window) => window.close().map_err(refused),
            None => {
                hud_changed(app, false);
                Ok(())
            }
        }
    }

    fn toggle_hud(app: &AppHandle) -> Result<bool, CommandError> {
        if app.get_webview_window(HUD_LABEL).is_some() {
            close_hud(app)?;
            Ok(false)
        } else {
            open_hud(app)?;
            Ok(true)
        }
    }

    #[tauri::command]
    pub fn live_control_open_hud(app: AppHandle) -> Result<(), CommandError> {
        open_hud(&app)
    }

    #[tauri::command]
    pub fn live_control_toggle_hud(app: AppHandle) -> Result<bool, CommandError> {
        toggle_hud(&app)
    }

    #[tauri::command]
    pub fn live_control_dock_hud(app: AppHandle, edge: HudDock) -> Result<(), CommandError> {
        let window = app
            .get_webview_window(HUD_LABEL)
            .ok_or_else(|| refused("The Live Control HUD is closed"))?;
        let monitor = window
            .current_monitor()
            .ok()
            .flatten()
            .or_else(|| app.primary_monitor().ok().flatten())
            .ok_or_else(|| refused("No display for the HUD"))?;
        let (x, y) = hud_position(&monitor, edge);
        window
            .set_position(tauri::LogicalPosition::new(x, y))
            .map_err(refused)
    }

    #[tauri::command]
    pub fn live_control_close_hud(app: AppHandle) -> Result<(), CommandError> {
        close_hud(&app)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn only_https_cerebras_urls_are_accepted() {
            assert!(LiveControlSettings::default().validate().is_ok());
            let plain = LiveControlSettings {
                base_url: "http://cerebras.example".to_owned(),
                ..LiveControlSettings::default()
            };
            assert!(plain.validate().is_err());
        }

        #[test]
        fn hotkeys_use_the_helper_key_names() {
            let settings = LiveControlSettings {
                hotkey: "CmdOrCtrl+Option+Space".to_owned(),
                ..LiveControlSettings::default()
            };
            assert_eq!(settings.hotkey_keys(), ["cmd", "alt", "space"]);
        }

        #[test]
        fn settings_round_trip_through_toml_with_defaults() {
            let settings = LiveControlSettings {
                voice_engine: VoiceEngine::ParakeetTdtV3,
                voice_language: VoiceLanguage::Es,
                mode: Mode::Guide,
                ..LiveControlSettings::default()
            };
            let table = toml::Table::try_from(&settings).unwrap();
            let text = table.to_string();
            assert!(text.contains("voice_engine = \"parakeet_tdt_v3\""));
            assert!(text.contains("vault_key = \"litellm-cerebras-api-key\""));
            assert!(!text.contains("mistral"));
            let back: LiveControlSettings =
                text.parse::<toml::Table>().unwrap().try_into().unwrap();
            assert_eq!(back, settings);
            let partial: LiveControlSettings = "model = \"gpt-oss-120b\""
                .parse::<toml::Table>()
                .unwrap()
                .try_into()
                .unwrap();
            assert_eq!(partial.model, "gpt-oss-120b");
            assert_eq!(partial.vault_key, DEFAULT_VAULT_KEY);
            assert!(partial.confirm_sensitive);
            assert_eq!(partial.hotkey, "Ctrl+Space");
            assert_eq!(partial.action_speed, ActionSpeed::Balanced);
            assert_eq!(
                partial.cerebras().escalation_model.as_deref(),
                Some(ESCALATION_MODEL)
            );
            let same = LiveControlSettings {
                model: ESCALATION_MODEL.into(),
                ..LiveControlSettings::default()
            };
            assert_eq!(same.cerebras().escalation_model, None);
        }

        #[test]
        fn settings_drive_the_engine_and_voice() {
            let settings = LiveControlSettings {
                stability_ms: 5_000,
                vad_sensitivity: 3.0,
                confirm_sensitive: false,
                ..LiveControlSettings::default()
            };
            let engine = LiveControlSettings {
                custom_instructions: "  Use Apple Mail for email.  ".into(),
                history_frames: 9,
                ..settings.clone()
            }
            .engine();
            assert_eq!(engine.instructions, "Use Apple Mail for email.");
            assert_eq!(engine.history_frames, 3);
            assert_eq!(engine.stability, Duration::from_millis(1_000));
            assert!(!engine.confirm_sensitive);
            assert!((settings.voice().vad_sensitivity - 1.0).abs() < f32::EPSILON);
            assert_eq!(settings.cerebras().model, DEFAULT_MODEL);
        }
    }
}

#[cfg(mobile)]
mod mobile {
    use crate::place::CommandError;

    fn desktop_only() -> CommandError {
        CommandError::Refused("Live Control runs on the desktop app only".to_owned())
    }

    macro_rules! desktop_only {
        ($($name:ident),* $(,)?) => {
            $(
                #[tauri::command]
                pub fn $name() -> Result<(), CommandError> {
                    Err(desktop_only())
                }
            )*
        };
    }

    desktop_only!(
        live_control_status,
        live_control_save_settings,
        live_control_permissions,
        live_control_request_permission,
        live_control_open_permission_settings,
        live_control_test_cerebras,
        live_control_start,
        live_control_steer,
        live_control_set_mode,
        live_control_pause,
        live_control_resume,
        live_control_stop,
        live_control_confirm,
        live_control_dismiss_annotation,
        live_control_voice_start,
        live_control_voice_stop,
        live_control_voice_transcript,
        live_control_voice_models,
        live_control_download_voice_model,
        live_control_open_hud,
        live_control_dock_hud,
        live_control_toggle_hud,
        live_control_close_hud,
    );
}
