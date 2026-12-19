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
        LatencyProbe, ReasoningEffort,
    };
    use mango_computer_use::driver::{
        DesktopDriver, DriverError, DriverEvent, PermissionKind, Permissions,
    };
    use mango_computer_use::driver::{OverlayCommand, PermissionState};
    use mango_computer_use::geometry::CoordinateSpace;
    use mango_computer_use::local::server::{LlamaServer, ModelFiles};
    use mango_computer_use::voice::{
        CATALOG, Microphone, VoiceEngine, VoiceLanguage, VoiceModelInfo, VoiceModelStatus,
        VoiceSettings,
    };
    use mango_computer_use::{
        ActionSpeed, EngineConfig, LiveCommand, LiveEngine, LiveEvent, LiveHandle, LoadStage,
        LocalPlanner, Mode, Narration, Planner, Startup,
    };
    use serde::{Deserialize, Serialize};
    use tauri::{AppHandle, Emitter, Manager, State};
    use tokio::sync::Mutex;
    use tokio::task::JoinHandle;

    use crate::config::{self, PlaceId};
    use crate::live_local::{InstalledApps, ModelSearch, NotesFile, locate};
    use crate::place::{CommandError, Places};
    use crate::vault;

    const DEFAULT_VAULT_KEY: &str = "litellm-cerebras-api-key";

    #[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
    #[serde(rename_all = "snake_case")]
    pub enum PlannerKind {
        #[default]
        #[serde(alias = "swooplet")]
        Local,
        Cerebras,
    }

    #[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
    #[serde(default)]
    pub struct LiveControlSettings {
        pub engine: PlannerKind,
        pub local_server: String,
        pub local_models: String,
        pub model: String,
        pub base_url: String,
        pub vault_key: String,
        pub escalation_model: String,
        pub escalate_on_stall: bool,
        pub reasoning: ReasoningEffort,
        pub action_speed: ActionSpeed,
        pub custom_instructions: String,
        pub history_frames: usize,
        pub coordinate_space: CoordinateSpace,
        pub mode: Mode,
        pub hotkey: String,
        pub pause_on_user_input: bool,
        pub overlay: bool,
        pub speak_feedback: bool,
        pub voice_engine: VoiceEngine,
        pub voice_language: VoiceLanguage,
        pub vad_sensitivity: f32,
        pub stability_ms: u64,
        pub microphone: String,
    }

    impl Default for LiveControlSettings {
        fn default() -> Self {
            Self {
                engine: PlannerKind::default(),
                local_server: String::new(),
                local_models: String::new(),
                model: DEFAULT_MODEL.to_owned(),
                base_url: DEFAULT_BASE_URL.to_owned(),
                vault_key: DEFAULT_VAULT_KEY.to_owned(),
                escalation_model: ESCALATION_MODEL.to_owned(),
                escalate_on_stall: true,
                reasoning: ReasoningEffort::High,
                action_speed: ActionSpeed::Balanced,
                custom_instructions: String::new(),
                history_frames: 2,
                coordinate_space: CoordinateSpace::Normalized,
                mode: Mode::Act,
                hotkey: "Ctrl+Space".to_owned(),
                pause_on_user_input: true,
                overlay: true,
                speak_feedback: false,
                voice_engine: VoiceEngine::WhisperLargeV3Turbo,
                voice_language: VoiceLanguage::Auto,
                vad_sensitivity: 0.6,
                stability_ms: 180,
                microphone: String::new(),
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
                microphone: self.microphone.clone(),
            }
        }

        fn narration(&self, system: Option<&str>) -> Narration {
            match self.voice_language {
                VoiceLanguage::Es => Narration::Es,
                VoiceLanguage::En => Narration::En,
                VoiceLanguage::Auto => Narration::for_language(system),
            }
        }

        fn engine(&self, system_language: Option<&str>, browser: Option<&str>) -> EngineConfig {
            let instructions = self.custom_instructions.trim();
            EngineConfig {
                narration: self.narration(system_language),
                space: self.coordinate_space,
                pause_on_user_input: self.pause_on_user_input,
                overlay: self.overlay,
                escalate_on_stall: self.escalate_on_stall,
                speed: self.action_speed,
                instructions: match browser {
                    Some(browser) => format!("The user's browser is {browser}: when they say browser, navegador or tabs they mean {browser}, so use open_app {browser}, never another browser.\n{instructions}").trim_end().to_owned(),
                    None => instructions.to_owned(),
                },
                history_frames: self.history_frames.min(3),
                speak_feedback: self.speak_feedback,
                stability: Duration::from_millis(self.stability_ms.clamp(0, 1_000)),
                ..EngineConfig::default()
            }
        }

        fn uses_cerebras(&self) -> bool {
            self.engine == PlannerKind::Cerebras
        }

        fn local_search(&self) -> ModelSearch {
            ModelSearch::chosen(&self.local_server, &self.local_models)
        }

        fn validate(&self) -> Result<(), CommandError> {
            if !self.uses_cerebras() || self.base_url.trim().starts_with("https://") {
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
                reasoning: self.reasoning,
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
        pub enabled: bool,
        pub settings: LiveControlSettings,
        pub voice_catalog: &'static [VoiceModelInfo],
    }

    #[derive(Default)]
    struct Inner {
        driver: Option<Arc<dyn DesktopDriver>>,
        engine: Option<LiveHandle>,
        engine_settings: Option<LiveControlSettings>,
        client: Option<(CerebrasConfig, String, Arc<CerebrasClient>)>,
        local: Option<Arc<LlamaServer>>,
        forward: Option<JoinHandle<()>>,
        listening: bool,
        enabled: bool,
    }

    #[derive(Default)]
    pub struct LiveControl {
        inner: Mutex<Inner>,
        starting: Mutex<()>,
        log: std::sync::Mutex<()>,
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
        if beside.is_file() || !cfg!(debug_assertions) {
            return beside.is_file().then_some(beside);
        }
        let built = exe
            .parent()?
            .join("mango-live-helper/release/mango-live-helper");
        built.is_file().then_some(built)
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

    const LOG_FILE: &str = "live-control.log";
    const LOG_LIMIT: u64 = 16 * 1024 * 1024;

    fn log_path(app: &AppHandle) -> Option<PathBuf> {
        app.path().app_log_dir().ok().map(|dir| dir.join(LOG_FILE))
    }

    fn write_log(app: &AppHandle, entry: &serde_json::Value) {
        use std::io::Write as _;
        let Some(path) = log_path(app) else {
            return;
        };
        let Some(live) = app.try_state::<LiveControl>() else {
            return;
        };
        let _guard = live
            .log
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if std::fs::metadata(&path).is_ok_and(|meta| meta.len() > LOG_LIMIT) {
            let _ = std::fs::rename(&path, path.with_extension("log.1"));
        }
        let at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |since| since.as_millis());
        let line = serde_json::json!({ "at_ms": at, "entry": entry });
        let written = path
            .parent()
            .map_or(Ok(()), std::fs::create_dir_all)
            .and_then(|()| {
                std::fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(&path)
            })
            .and_then(|mut file| writeln!(file, "{line}"));
        if let Err(error) = written {
            eprintln!("Live Control log not written: {error}");
        }
    }

    fn log_note(app: &AppHandle, kind: &str, message: impl ToString) {
        write_log(
            app,
            &serde_json::json!({ "type": kind, "message": message.to_string() }),
        );
    }

    fn emit_event(app: &AppHandle, event: LiveEvent) {
        if let Ok(entry) = serde_json::to_value(&event) {
            write_log(app, &entry);
        }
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
                if inner.enabled {
                    inner.enabled = false;
                    let _ = app.emit("live-control://enabled", false);
                }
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
                            let _ = handle.emit("live-control://hotkey", ());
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

        async fn local(
            &self,
            files: ModelFiles,
            startup: &Startup,
        ) -> Result<Arc<LlamaServer>, CommandError> {
            let known = self.inner.lock().await.local.take();
            if let Some(server) = known {
                if *server.files() == files && server.running().await {
                    self.inner.lock().await.local = Some(server.clone());
                    return Ok(server);
                }
                server.stop().await;
            }
            startup.loading(LoadStage::LocalModel).await;
            let server = Arc::new(LlamaServer::start(&files).await.map_err(refused)?);
            self.inner.lock().await.local = Some(server.clone());
            Ok(server)
        }

        async fn planner(
            &self,
            places: &Places,
            settings: &LiveControlSettings,
            driver: &dyn DesktopDriver,
            startup: &Startup,
        ) -> Result<Arc<dyn Planner>, CommandError> {
            if settings.engine == PlannerKind::Local {
                let files = locate(&settings.local_search()).map_err(refused)?;
                let server = self.local(files, startup).await?;
                let planner = Arc::new(LocalPlanner::new(
                    server.client(),
                    Arc::new(InstalledApps::standard()),
                    Arc::new(NotesFile::standard()),
                    driver.default_browser().map(str::to_owned),
                    settings.narration(driver.language()),
                ));
                let warm = planner.clone();
                tokio::spawn(async move { warm.warm().await });
                return Ok(planner);
            }
            let client = self.client(places, settings).await?;
            let warm = client.clone();
            tokio::spawn(async move {
                let _ = warm.models().await;
            });
            Ok(client)
        }

        async fn engine(
            &self,
            app: &AppHandle,
            places: &Places,
            startup: &Startup,
        ) -> Result<bool, CommandError> {
            let _starting = self.starting.lock().await;
            let settings = load_settings();
            settings.validate()?;
            {
                let inner = self.inner.lock().await;
                if inner.engine.is_some()
                    && inner.engine_settings.as_ref() == Some(&settings)
                    && inner.driver.as_ref().is_some_and(|driver| driver.alive())
                {
                    return Ok(false);
                }
            }
            let driver = self.driver(app).await?;
            let planner = self
                .planner(places, &settings, driver.as_ref(), startup)
                .await?;
            let previous = {
                let mut inner = self.inner.lock().await;
                inner.engine_settings = None;
                inner.engine.take()
            };
            if let Some(previous) = previous {
                previous.shutdown().await;
            }
            let handle = app.clone();
            let config = settings.engine(driver.language(), driver.default_browser());
            let engine = LiveEngine::spawn(
                driver,
                planner,
                config,
                Arc::new(move |event| emit_event(&handle, event)),
            );
            let mut inner = self.inner.lock().await;
            inner.engine = Some(engine);
            inner.engine_settings = Some(settings);
            Ok(true)
        }

        async fn set_enabled(
            &self,
            app: &AppHandle,
            places: &Places,
            enabled: bool,
        ) -> Result<bool, CommandError> {
            log_note(app, "enabled", enabled);
            if enabled {
                if let Err(error) = self.turn_on(app, places).await {
                    log_note(app, "enable_failed", format!("{error:?}"));
                    self.turn_off().await;
                    return Err(error);
                }
            } else {
                self.turn_off().await;
            }
            let _ = app.emit("live-control://enabled", enabled);
            Ok(enabled)
        }

        async fn turn_on(&self, app: &AppHandle, places: &Places) -> Result<(), CommandError> {
            let settings = load_settings();
            let driver = self.driver(app).await?;
            let handle = app.clone();
            let startup = Startup::new(
                driver.clone(),
                Arc::new(move |event| emit_event(&handle, event)),
                settings.narration(driver.language()),
                settings.overlay,
            );
            self.begin(app, places, &startup, driver.as_ref())
                .await
                .inspect_err(|error| startup.failed(&error.to_string()))
        }

        async fn begin(
            &self,
            app: &AppHandle,
            places: &Places,
            startup: &Startup,
            driver: &dyn DesktopDriver,
        ) -> Result<(), CommandError> {
            if !self.engine(app, places, startup).await? {
                return Ok(());
            }
            startup.loading(LoadStage::Voice).await;
            driver
                .listen(true, load_settings().voice())
                .await
                .map_err(refused)?;
            self.send(LiveCommand::Ready).await?;
            let mut inner = self.inner.lock().await;
            inner.listening = true;
            inner.enabled = true;
            Ok(())
        }

        async fn turn_off(&self) {
            let (engine, driver, local) = {
                let mut inner = self.inner.lock().await;
                inner.enabled = false;
                inner.listening = false;
                inner.engine_settings = None;
                (
                    inner.engine.take(),
                    inner.driver.clone(),
                    inner.local.take(),
                )
            };
            if let Some(driver) = &driver {
                let _ = driver.listen(false, load_settings().voice()).await;
            }
            if let Some(engine) = engine {
                engine.shutdown().await;
            }
            if let Some(local) = local {
                local.stop().await;
            }
            if let Some(driver) = driver {
                let _ = driver.set_agent_active(false).await;
                let _ = driver.overlay(&OverlayCommand::Hide).await;
            }
        }

        pub fn shutdown(&self) {
            tauri::async_runtime::block_on(async {
                let _ = tokio::time::timeout(Duration::from_secs(2), self.turn_off()).await;
            });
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
            enabled: inner.enabled,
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
        let previous = load_settings();
        let table = toml::Table::try_from(&settings).map_err(refused)?;
        config::save_live_control(&table).map_err(refused)?;
        let listening = {
            let inner = live.inner.lock().await;
            inner.listening.then(|| inner.driver.clone()).flatten()
        };
        if let Some(driver) = listening
            && previous.voice() != settings.voice()
        {
            let voice = settings.voice();
            driver.listen(true, voice).await.map_err(refused)?;
        }
        Ok(load_settings())
    }

    #[tauri::command]
    pub fn live_control_open_logs(app: AppHandle) -> Result<(), CommandError> {
        use tauri_plugin_opener::OpenerExt as _;
        let path = log_path(&app).ok_or_else(|| refused("No log folder for Live Control"))?;
        if !path.is_file() {
            log_note(&app, "opened", "logs");
        }
        app.opener().reveal_item_in_dir(path).map_err(refused)
    }

    #[tauri::command]
    pub async fn live_control_microphones(
        app: AppHandle,
        live: State<'_, LiveControl>,
    ) -> Result<Vec<Microphone>, CommandError> {
        live.driver(&app)
            .await?
            .microphones()
            .await
            .map_err(refused)
    }

    #[tauri::command]
    pub async fn live_control_permissions(
        app: AppHandle,
        live: State<'_, LiveControl>,
    ) -> Result<Permissions, CommandError> {
        let permissions = live.driver(&app).await?.permissions().await;
        let stale = permissions.screen_recording != PermissionState::Granted && {
            let mut inner = live.inner.lock().await;
            let idle = inner.engine.is_none() && !inner.enabled;
            if idle && let Some(driver) = inner.driver.take() {
                drop(driver);
                if let Some(forward) = inner.forward.take() {
                    forward.abort();
                }
            }
            idle
        };
        if stale {
            return Ok(live.driver(&app).await?.permissions().await);
        }
        Ok(permissions)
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

    #[derive(Debug, Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct LocalModelDto {
        pub found: bool,
        pub running: bool,
        pub server: Option<String>,
        pub model: Option<String>,
        pub reason: Option<String>,
    }

    #[tauri::command]
    pub async fn live_control_local_model(
        live: State<'_, LiveControl>,
    ) -> Result<LocalModelDto, CommandError> {
        let running = match live.inner.lock().await.local.clone() {
            Some(server) => server.running().await,
            None => false,
        };
        Ok(match locate(&load_settings().local_search()) {
            Ok(files) => LocalModelDto {
                found: true,
                running,
                server: Some(files.server.display().to_string()),
                model: Some(files.model.display().to_string()),
                reason: None,
            },
            Err(error) => LocalModelDto {
                found: false,
                running,
                server: None,
                model: None,
                reason: Some(error.to_string()),
            },
        })
    }

    #[tauri::command]
    pub async fn live_control_set_enabled(
        app: AppHandle,
        places: State<'_, Places>,
        live: State<'_, LiveControl>,
        enabled: bool,
    ) -> Result<bool, CommandError> {
        live.set_enabled(&app, &places, enabled).await
    }

    #[tauri::command]
    pub async fn live_control_stop(live: State<'_, LiveControl>) -> Result<(), CommandError> {
        match live.send(LiveCommand::Stop).await {
            Err(CommandError::Refused(_)) | Ok(()) => Ok(()),
            Err(error) => Err(error),
        }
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

    #[tauri::command]
    pub async fn live_control_cancel_voice_model_download(
        app: AppHandle,
        live: State<'_, LiveControl>,
        engine: VoiceEngine,
    ) -> Result<(), CommandError> {
        live.driver(&app)
            .await?
            .cancel_voice_model_download(engine)
            .await
            .map_err(refused)
    }

    #[tauri::command]
    pub async fn live_control_delete_voice_model(
        app: AppHandle,
        places: State<'_, Places>,
        live: State<'_, LiveControl>,
        engine: VoiceEngine,
    ) -> Result<LiveControlSettings, CommandError> {
        let driver = live.driver(&app).await?;
        driver.delete_voice_model(engine).await.map_err(refused)?;
        if live.inner.lock().await.enabled {
            live.set_enabled(&app, &places, false).await?;
        }
        Ok(load_settings())
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn only_https_cerebras_urls_are_accepted() {
            assert!(LiveControlSettings::default().validate().is_ok());
            let plain = LiveControlSettings {
                engine: PlannerKind::Cerebras,
                base_url: "http://cerebras.example".to_owned(),
                ..LiveControlSettings::default()
            };
            assert!(plain.validate().is_err());
        }

        #[test]
        fn the_local_engine_is_the_default_and_needs_no_cerebras() {
            let settings = LiveControlSettings::default();
            assert_eq!(settings.engine, PlannerKind::Local);
            let offline = LiveControlSettings {
                base_url: "http://cerebras.example".to_owned(),
                ..settings.clone()
            };
            assert!(!offline.uses_cerebras());
            assert!(offline.validate().is_ok());
            let text = toml::Table::try_from(&settings).unwrap().to_string();
            assert!(text.contains("engine = \"local\""));
            let chosen = |engine: &str| -> LiveControlSettings {
                format!("model = \"gpt-oss-120b\"\nengine = \"{engine}\"")
                    .parse::<toml::Table>()
                    .unwrap()
                    .try_into()
                    .unwrap()
            };
            assert_eq!(chosen("swooplet").engine, PlannerKind::Local);
            let earlier = chosen("cerebras");
            assert_eq!(earlier.engine, PlannerKind::Cerebras);
            assert!(earlier.uses_cerebras());
            assert_eq!(
                LiveControlSettings {
                    local_server: " /opt/llama-server ".to_owned(),
                    ..settings
                }
                .local_search()
                .server,
                Some(PathBuf::from("/opt/llama-server"))
            );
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
                voice_language: VoiceLanguage::Es,
                mode: Mode::Guide,
                ..LiveControlSettings::default()
            };
            let table = toml::Table::try_from(&settings).unwrap();
            let text = table.to_string();
            assert!(text.contains("voice_engine = \"whisper_large_v3_turbo\""));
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
                ..LiveControlSettings::default()
            };
            let engine = LiveControlSettings {
                custom_instructions: "  Use Apple Mail for email.  ".into(),
                history_frames: 9,
                ..settings.clone()
            }
            .engine(None, None);
            assert_eq!(engine.instructions, "Use Apple Mail for email.");
            let with_browser = settings.engine(None, Some("Dia"));
            assert_eq!(
                with_browser.instructions,
                "The user's browser is Dia: when they say browser, navegador or tabs they mean Dia, so use open_app Dia, never another browser."
            );
            assert_eq!(engine.history_frames, 3);
            assert_eq!(engine.stability, Duration::from_millis(1_000));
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
        live_control_local_model,
        live_control_set_enabled,
        live_control_stop,
        live_control_voice_models,
        live_control_microphones,
        live_control_open_logs,
        live_control_download_voice_model,
        live_control_cancel_voice_model_download,
        live_control_delete_voice_model,
    );
}
