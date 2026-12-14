use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, PoisonError, Weak};
use std::time::Duration;

use mango_daemon::{BOT_TOOLS_ONLY, Caller, EventSink, SendError, Service};
use mango_protocol::bots::{
    BotId, BrowserStep, FlowCommand, ImageFormat, PageRequest, PageToolCall,
};
use mango_protocol::session::{SessionId, TimelineEvent};
use tokio::sync::broadcast::{self, error::RecvError};
use tokio::sync::{MappedMutexGuard, Mutex, MutexGuard, Notify, mpsc, watch};
use tokio::time::Instant;

use crate::action;
#[cfg(target_os = "macos")]
use crate::browser::TabMode;
use crate::browser::{Browser, Look, flow_store};
#[cfg(target_os = "linux")]
use crate::chrome;
use crate::control::Control;
use crate::family::{
    Action, ActionOutput, Display, DisplayError, DisplayEvent, DisplayInfo, DisplayRequest,
    DisplayResponse, DoctorReport, OwnerInput, PageInfo, TabId, Target, VideoFrame, WatchId,
};
use crate::files;
use crate::shot::{self, Shot};
use crate::stack::{Backend, Stack};
use crate::state::{Record, State};
use crate::timeline::{describe, opened};
use crate::tools;
use crate::video::{SharedFrame, Subscription, Video};

const DISPOSABLE_PROFILE: &str = "chrome-profile";
const OWNER_PROFILE: &str = "owner-profile";
const BOT_PROFILE: &str = "browser-profile";
const NEW_TAB: &str = "chrome://newtab/";
const MAX_PROFILE_NAME: usize = 64;
const CHROME_REOPEN_GUARD: Duration = Duration::from_secs(5);

pub type LoginPath =
    Arc<dyn Fn() -> Pin<Box<dyn Future<Output = Option<String>> + Send>> + Send + Sync>;

#[derive(Clone)]
pub struct DisplayService {
    inner: Arc<Inner>,
}

struct Inner {
    state_dir: PathBuf,
    bot_profiles: PathBuf,
    instance: String,
    backend: Backend,
    idle_timeout: Duration,
    login_path: LoginPath,
    registry: Mutex<Registry>,
    watches: StdMutex<HashMap<WatchId, Arc<Live>>>,
    next_watch: AtomicU64,
    doctor: Mutex<()>,
    timeline: mpsc::UnboundedSender<(SessionId, TimelineEvent)>,
    browser_opened: mpsc::UnboundedSender<SessionId>,
}

#[derive(Default)]
struct Registry {
    displays: HashMap<Target, Arc<Live>>,
    profiles: HashMap<String, Target>,
    closing: HashMap<Target, Arc<Notify>>,
}

struct Live {
    target: Target,
    dir: PathBuf,
    stack: Stack,
    activity: StdMutex<Activity>,
    video: Video,
    control: Control,
    chrome_start: Mutex<()>,
    chrome_reopened_at: StdMutex<Option<Instant>>,
    is_chrome_left_closed: AtomicBool,
    is_chrome_watched: AtomicBool,
    browser: Mutex<Option<Attached>>,
}

struct Attached {
    #[cfg(target_os = "linux")]
    key: String,
    browser: Browser,
}

impl DisplayService {
    pub async fn new(
        state_dir: PathBuf,
        bot_profiles: PathBuf,
        idle_timeout: Duration,
        login_path: LoginPath,
        timeline: mpsc::UnboundedSender<(SessionId, TimelineEvent)>,
        browser_opened: mpsc::UnboundedSender<SessionId>,
    ) -> Result<Self, DisplayError> {
        files::create_private_dir(&state_dir)?;
        let state = State::load_or_create(&state_dir)?;
        let inner = Arc::new(Inner {
            state_dir,
            bot_profiles,
            backend: Backend::new(&state.instance),
            instance: state.instance,
            idle_timeout,
            login_path,
            registry: Mutex::new(Registry::default()),
            watches: StdMutex::new(HashMap::new()),
            next_watch: AtomicU64::new(1),
            doctor: Mutex::new(()),
            timeline,
            browser_opened,
        });
        let mut registry = inner.registry.lock().await;
        let mut stale = Vec::new();
        for record in state.displays {
            match inner.adopt(&record).await {
                Ok(live) => {
                    for profile in record.profiles {
                        registry.profiles.insert(profile, record.target);
                    }
                    registry.displays.insert(record.target, live);
                }
                Err(error) => {
                    eprintln!("display of {:?} not adopted: {error}", record.target);
                    stale.push(inner.display_dir(record.target));
                }
            }
        }
        let adopted: Vec<&Stack> = registry.displays.values().map(|live| &live.stack).collect();
        if let Err(error) = inner.backend.sweep(&adopted).await {
            eprintln!("display slices of an earlier run not swept: {error}");
        }
        for dir in stale {
            files::remove_dir(&dir)?;
        }
        inner.persist(&registry)?;
        for live in registry.displays.values() {
            inner.watch_idle(live);
            inner.watch_exit(live);
            match live.stack.has_browser().await {
                Ok(false) => {}
                Ok(true) => inner.watch_chrome(live),
                Err(error) => eprintln!("Chrome windows of {:?} not counted: {error}", live.target),
            }
        }
        drop(registry);
        Ok(Self { inner })
    }

    pub async fn act(&self, target: Target, action: Action) -> Result<ActionOutput, DisplayError> {
        let live = self.inner.display(target).await?;
        let _busy = live.busy();
        let _resumed = if action::is_input(&action) {
            Some(live.control.agent_input().await)
        } else {
            None
        };
        live.stack.perform(action).await
    }

    pub async fn is_open(&self, target: Target) -> bool {
        self.inner
            .registry
            .lock()
            .await
            .displays
            .contains_key(&target)
    }

    pub async fn close(&self, target: Target) -> Result<(), DisplayError> {
        let mut registry = self.inner.registry.lock().await;
        let live = registry
            .displays
            .get(&target)
            .cloned()
            .ok_or(DisplayError::NotOpen(target))?;
        Inner::begin_close(&mut registry, &live);
        drop(registry);
        self.inner.finish_close(&live).await
    }

    pub async fn delete_bot(&self, bot: BotId) -> Result<(), DisplayError> {
        let closed = match self.close(Target::Bot(bot)).await {
            Err(DisplayError::NotOpen(_)) => Ok(()),
            closed => closed,
        };
        drop(self.inner.settled(Target::Bot(bot)).await);
        let removed = files::remove_dir(&self.inner.bot_profiles.join(bot.0.to_string()));
        closed.and(removed)
    }

    pub async fn open_url(
        &self,
        target: Target,
        url: &str,
        profile: Option<String>,
    ) -> Result<(), DisplayError> {
        if let Some(name) = &profile {
            validate_profile(name)?;
        }
        let live = self.inner.display(target).await?;
        let _busy = live.busy();
        #[cfg(target_os = "linux")]
        if matches!(target, Target::Bot(_)) && profile.is_none() && self.drive(&live, url).await? {
            return Ok(());
        }
        let _starting = live.chrome_start.lock().await;
        live.is_chrome_left_closed.store(false, Ordering::SeqCst);
        let profile_dir = match profile {
            Some(name) => self.inner.hold_profile(name, target).await?,
            None => self.inner.chrome_profile(&live).await,
        };
        live.open_chrome(&profile_dir, None, url).await?;
        self.inner.watch_chrome(&live);
        if let Target::Agent(session) = target {
            let _ = self.inner.browser_opened.send(session);
        }
        Ok(())
    }

    #[cfg(target_os = "linux")]
    async fn drive(&self, live: &Arc<Live>, url: &str) -> Result<bool, DisplayError> {
        {
            let _starting = live.chrome_start.lock().await;
            live.is_chrome_left_closed.store(false, Ordering::SeqCst);
            let profile_dir = self.inner.chrome_profile(live).await;
            live.open_browser_tab(&profile_dir, None, "about:blank")
                .await?;
            self.inner.watch_chrome(live);
        }
        drop(live.control.agent_input().await);
        let mut browser = match self.inner.browser(live).await {
            Ok(browser) => browser,
            Err(error @ DisplayError::Unavailable(_)) => {
                return Ok(without_devtools(live.target, error));
            }
            Err(error) => return Err(error),
        };
        browser.navigate(url).await.map(|()| true)
    }

    pub async fn browser_snapshot(
        &self,
        target: Target,
        look: Look,
    ) -> Result<String, DisplayError> {
        let live = self.inner.opened(target).await?;
        let _busy = live.busy();
        let mut browser = self.inner.browser(&live).await?;
        browser.snapshot(look).await
    }

    pub async fn browser_act(
        &self,
        target: Target,
        steps: &[BrowserStep],
    ) -> Result<String, String> {
        let live = self
            .inner
            .opened(target)
            .await
            .map_err(|error| error.to_string())?;
        let _busy = live.busy();
        let mut browser = self
            .inner
            .browser(&live)
            .await
            .map_err(|error| error.to_string())?;
        browser.act(steps, &live.control).await
    }

    pub async fn browser_flow(
        &self,
        target: Target,
        command: &FlowCommand,
    ) -> Result<String, String> {
        let Target::Bot(bot) = target else {
            return Err("flows are saved for agents' own browsers".to_owned());
        };
        let store = flow_store(&self.inner.bot_profiles.join(bot.0.to_string()));
        let live = self
            .inner
            .opened(target)
            .await
            .map_err(|error| error.to_string())?;
        let _busy = live.busy();
        let mut browser = self
            .inner
            .browser(&live)
            .await
            .map_err(|error| error.to_string())?;
        browser.flow(command, &store, &live.control).await
    }

    pub async fn browser_fetch(
        &self,
        target: Target,
        request: &PageRequest,
    ) -> Result<String, String> {
        let live = self
            .inner
            .opened(target)
            .await
            .map_err(|error| error.to_string())?;
        let _busy = live.busy();
        let mut browser = self
            .inner
            .browser(&live)
            .await
            .map_err(|error| error.to_string())?;
        browser.fetch(request, &live.control).await
    }

    pub async fn browser_network(
        &self,
        target: Target,
        filter: Option<&str>,
        id: Option<u32>,
    ) -> Result<String, DisplayError> {
        let live = self.inner.opened(target).await?;
        let _busy = live.busy();
        let browser = self.inner.browser(&live).await?;
        browser.network(filter, id).await
    }

    pub async fn page_tools(
        &self,
        target: Target,
        call: Option<&PageToolCall>,
    ) -> Result<String, String> {
        let live = self
            .inner
            .opened(target)
            .await
            .map_err(|error| error.to_string())?;
        let _busy = live.busy();
        let mut browser = self
            .inner
            .browser(&live)
            .await
            .map_err(|error| error.to_string())?;
        browser.page_tools(call, &live.control).await
    }

    pub async fn shot_scale(&self, target: Target) -> Result<f64, DisplayError> {
        let live = self.inner.display(target).await?;
        let (width, height) = live.stack.size().await?;
        Ok(shot::scale(width.into(), height.into()))
    }

    pub async fn shot(&self, target: Target, format: ImageFormat) -> Result<Shot, DisplayError> {
        match self.act(target, Action::Screenshot).await? {
            ActionOutput::Screenshot(screenshot) => {
                tokio::task::spawn_blocking(move || shot::encode(&screenshot.png, format))
                    .await
                    .map_err(|error| {
                        DisplayError::Failed(format!("screenshot not encoded: {error}"))
                    })?
            }
            other => Err(DisplayError::Failed(format!(
                "the display answered {other:?} to a screenshot"
            ))),
        }
    }

    async fn navigate(
        &self,
        target: Target,
        tab: Option<TabId>,
        url: &str,
    ) -> Result<(), DisplayError> {
        let live = self.inner.display(target).await?;
        let _busy = live.busy();
        let _starting = live.chrome_start.lock().await;
        live.is_chrome_left_closed.store(false, Ordering::SeqCst);
        let profile_dir = self.inner.chrome_profile(&live).await;
        live.open_chrome(&profile_dir, tab, url).await?;
        self.inner.watch_chrome(&live);
        Ok(())
    }

    async fn browser(&self, target: Target, tab: Option<TabId>) -> Result<(), DisplayError> {
        let live = self.inner.display(target).await?;
        let _busy = live.busy();
        let _starting = live.chrome_start.lock().await;
        live.is_chrome_left_closed.store(false, Ordering::SeqCst);
        let profile_dir = self.inner.chrome_profile(&live).await;
        live.open_browser_tab(&profile_dir, tab, NEW_TAB).await?;
        self.inner.watch_chrome(&live);
        Ok(())
    }

    async fn close_tab(&self, target: Target, tab: TabId) -> Result<(), DisplayError> {
        let live = {
            let registry = self.inner.registry.lock().await;
            registry.displays.get(&target).cloned()
        };
        let Some(live) = live else {
            return Ok(());
        };
        let _busy = live.busy();
        let _starting = live.chrome_start.lock().await;
        if live.stack.close_tab(tab).await? {
            live.is_chrome_left_closed.store(true, Ordering::SeqCst);
        }
        Ok(())
    }

    pub async fn start(&self, target: Target) -> Result<(), DisplayError> {
        self.inner.display(target).await.map(drop)
    }

    async fn resize(
        &self,
        target: Target,
        width: u16,
        height: u16,
    ) -> Result<DisplayResponse, DisplayError> {
        let (width, height) = action::fit(width, height);
        let live = self.inner.display(target).await?;
        let _busy = live.busy();
        let _starting = live.chrome_start.lock().await;
        let current = live.stack.size().await?;
        if current != (width, height) {
            live.video.pause();
            let resized = live.stack.resize(width, height).await;
            live.video.resume(&live.stack, &live.dir)?;
            resized?;
        }
        Ok(DisplayResponse::Resized { width, height })
    }

    async fn launch_app(&self, target: Target, id: &str) -> Result<(), DisplayError> {
        let app = self
            .inner
            .backend
            .apps()?
            .into_iter()
            .find(|app| app.id == id)
            .ok_or_else(|| DisplayError::UnknownApp(id.to_owned()))?;
        let live = self.inner.display(target).await?;
        let _busy = live.busy();
        live.stack.launch_app(&app)
    }

    async fn list(&self) -> Vec<DisplayInfo> {
        let registry = self.inner.registry.lock().await;
        let mut displays: Vec<DisplayInfo> = registry
            .displays
            .values()
            .map(|live| DisplayInfo {
                target: live.target,
                surface: live.stack.surface(),
                profiles: registry.profiles_of(live.target),
            })
            .collect();
        displays.sort_by(|a, b| a.surface.cmp(&b.surface));
        displays
    }

    async fn watch(
        &self,
        target: Target,
        tab: Option<TabId>,
        events: EventSink<Display>,
    ) -> Result<WatchId, DisplayError> {
        let live = self.inner.display(target).await?;
        live.stack.select_tab(tab).await?;
        let subscription = live
            .video
            .subscribe(&live.stack, &live.dir)?
            .ok_or(DisplayError::NotOpen(target))?;
        let page_updates = live.stack.subscribe_page_info();
        let watch = WatchId(self.inner.next_watch.fetch_add(1, Ordering::Relaxed));
        live.control.join(watch);
        self.inner.watches().insert(watch, live.clone());
        tokio::spawn(self.inner.clone().serve_watch(
            watch,
            live,
            tab,
            subscription,
            page_updates,
            events,
        ));
        Ok(watch)
    }

    async fn control(&self, watch: WatchId, take: bool) -> Result<DisplayResponse, DisplayError> {
        let live = self.inner.watched(watch)?;
        if take {
            live.control.take(watch).await?;
            Ok(DisplayResponse::Controlled)
        } else {
            live.control.release(watch, &live.stack).await?;
            Ok(DisplayResponse::Released)
        }
    }

    async fn input(&self, watch: WatchId, inputs: Vec<OwnerInput>) -> Result<(), DisplayError> {
        let live = self.inner.watched(watch)?;
        live.control.input(watch, &live.stack, inputs).await
    }

    fn record(&self, target: Target, action: String) {
        if let Target::Agent(session) = target {
            let _ = self
                .inner
                .timeline
                .send((session, TimelineEvent::Computer(action)));
        }
    }

    async fn doctor(&self) -> DoctorReport {
        let _probe = self.inner.doctor.lock().await;
        self.inner.refresh_login_path().await;
        self.inner
            .backend
            .doctor(&self.inner.state_dir.join("doctor"))
            .await
    }

    pub fn running(&self, pid: u32) -> Option<Target> {
        self.inner.backend.running(pid)
    }

    async fn respond(
        &self,
        request: DisplayRequest,
        events: EventSink<Display>,
    ) -> Result<DisplayResponse, DisplayError> {
        match request {
            DisplayRequest::Act { target, action } => {
                let described = describe(&action);
                let output = self.act(target, action).await?;
                self.record(target, described);
                Ok(DisplayResponse::Acted(output))
            }
            DisplayRequest::OpenUrl {
                target,
                url,
                profile,
            } => {
                self.open_url(target, &url, profile).await?;
                self.record(target, opened(&url));
                Ok(DisplayResponse::Opened)
            }
            DisplayRequest::Apps => self.inner.backend.apps().map(DisplayResponse::Apps),
            DisplayRequest::LaunchApp { target, app } => {
                self.launch_app(target, &app).await?;
                self.record(target, format!("launch {app}"));
                Ok(DisplayResponse::Launched)
            }
            DisplayRequest::Close { target } => {
                self.close(target).await.map(|()| DisplayResponse::Closed)
            }
            DisplayRequest::CloseTab { target, tab } => self
                .close_tab(target, tab)
                .await
                .map(|()| DisplayResponse::Closed),
            DisplayRequest::List => Ok(DisplayResponse::Displays(self.list().await)),
            DisplayRequest::Doctor => Ok(DisplayResponse::Doctor(self.doctor().await)),
            DisplayRequest::Watch { target, tab } => self
                .watch(target, tab, events)
                .await
                .map(DisplayResponse::Watching),
            DisplayRequest::Control { watch, take } => self.control(watch, take).await,
            DisplayRequest::Input { watch, input } => self
                .input(watch, vec![input])
                .await
                .map(|()| DisplayResponse::Delivered),
            DisplayRequest::Inputs { watch, inputs } => self
                .input(watch, inputs)
                .await
                .map(|()| DisplayResponse::Delivered),
            DisplayRequest::Browser { target, tab } => self
                .browser(target, tab)
                .await
                .map(|()| DisplayResponse::Opened),
            DisplayRequest::Navigate { target, tab, url } => {
                self.navigate(target, tab, &url).await?;
                self.record(target, opened(&url));
                Ok(DisplayResponse::Opened)
            }
            DisplayRequest::Resize {
                target,
                width,
                height,
            } => self.resize(target, width, height).await,
        }
    }
}

impl Service for DisplayService {
    type Family = Display;

    async fn handle(&self, request: DisplayRequest, events: EventSink<Display>) -> DisplayResponse {
        self.respond(request, events)
            .await
            .unwrap_or_else(DisplayResponse::Error)
    }

    fn authorize(&self, caller: Caller, request: &DisplayRequest) -> Result<(), String> {
        match caller {
            Caller::Owner => Ok(()),
            Caller::Session(session) => session_may(session, request),
            Caller::Bot(_) => Err(BOT_TOOLS_ONLY.to_owned()),
        }
    }
}

fn session_may(caller: SessionId, request: &DisplayRequest) -> Result<(), String> {
    match request {
        DisplayRequest::Act { target, .. }
        | DisplayRequest::OpenUrl { target, .. }
        | DisplayRequest::Browser { target, .. }
            if *target != Target::Agent(caller) =>
        {
            Err(format!("session {} may use only its own display", caller.0))
        }
        DisplayRequest::LaunchApp { .. }
        | DisplayRequest::Close { .. }
        | DisplayRequest::CloseTab { .. }
        | DisplayRequest::Watch { .. }
        | DisplayRequest::Control { .. }
        | DisplayRequest::Input { .. }
        | DisplayRequest::Inputs { .. }
        | DisplayRequest::Navigate { .. }
        | DisplayRequest::Resize { .. } => Err(
            "only the owner may launch apps on, close, watch, control or resize a display"
                .to_owned(),
        ),
        DisplayRequest::Act { .. }
        | DisplayRequest::OpenUrl { .. }
        | DisplayRequest::Browser { .. }
        | DisplayRequest::Apps
        | DisplayRequest::List
        | DisplayRequest::Doctor => Ok(()),
    }
}

impl Inner {
    async fn refresh_login_path(&self) {
        tools::set_login_path((self.login_path)().await);
    }

    fn display_dir(&self, target: Target) -> PathBuf {
        let key = match target {
            Target::Owner => "owner".to_owned(),
            Target::Agent(session) => format!("s{}", session.0),
            Target::Bot(bot) => format!("b{}", bot.0),
        };
        self.state_dir.join("displays").join(key)
    }

    async fn adopt(&self, record: &Record) -> Result<Arc<Live>, DisplayError> {
        let dir = self.display_dir(record.target);
        let stack = self.backend.adopt(record, &dir).await?;
        Ok(Arc::new(Live::new(record.target, dir, stack)))
    }

    async fn settled(&self, target: Target) -> MutexGuard<'_, Registry> {
        let mut registry = self.registry.lock().await;
        while let Some(closed) = registry.closing.get(&target).cloned() {
            let notified = closed.notified();
            drop(registry);
            notified.await;
            registry = self.registry.lock().await;
        }
        registry
    }

    async fn display(self: &Arc<Self>, target: Target) -> Result<Arc<Live>, DisplayError> {
        let mut registry = self.settled(target).await;
        if let Some(live) = registry.displays.get(&target) {
            return Ok(live.clone());
        }
        self.refresh_login_path().await;
        let dir = self.display_dir(target);
        files::remove_dir(&dir)?;
        files::create_private_dir(&dir)?;
        let profile = self.default_profile(&registry, target, &dir);
        let stack = self.backend.start(target, &dir, &profile).await?;
        let live = Arc::new(Live::new(target, dir, stack));
        registry.displays.insert(target, live.clone());
        self.persist(&registry)?;
        self.watch_idle(&live);
        self.watch_exit(&live);
        Ok(live)
    }

    async fn opened(&self, target: Target) -> Result<Arc<Live>, DisplayError> {
        self.settled(target)
            .await
            .displays
            .get(&target)
            .cloned()
            .ok_or(DisplayError::NotOpen(target))
    }

    async fn browser<'a>(
        &self,
        live: &'a Live,
    ) -> Result<MappedMutexGuard<'a, Browser>, DisplayError> {
        let mut slot = live.browser.lock().await;
        self.attach_devtools(live, &mut slot).await?;
        MutexGuard::try_map(slot, |slot| {
            slot.as_mut().map(|attached| &mut attached.browser)
        })
        .map_err(|_| DisplayError::Unavailable("the browser is not open".to_owned()))
    }

    #[cfg(target_os = "linux")]
    async fn attach_devtools(
        &self,
        live: &Live,
        slot: &mut Option<Attached>,
    ) -> Result<(), DisplayError> {
        let profile = self.chrome_profile(live).await;
        let endpoint = chrome::endpoint(&profile).ok_or_else(|| {
            DisplayError::Unavailable("the browser is not open; call browser_open first".to_owned())
        })?;
        if let Some(attached) = slot.as_ref()
            && attached.key == endpoint
            && attached.browser.is_alive().await
        {
            return Ok(());
        }
        let refs = slot.take().map(|attached| attached.browser.next_ref());
        let mut browser = Browser::connect(&endpoint).await?;
        browser.continue_refs(refs.unwrap_or_default());
        *slot = Some(Attached {
            key: endpoint,
            browser,
        });
        Ok(())
    }

    #[cfg(target_os = "macos")]
    async fn attach_devtools(
        &self,
        live: &Live,
        slot: &mut Option<Attached>,
    ) -> Result<(), DisplayError> {
        let page = live.stack.devtools_page()?;
        if let Some(attached) = slot.as_ref()
            && attached.browser.target_id() == page.target_id
            && attached.browser.is_alive().await
        {
            return Ok(());
        }
        let refs = slot.take().map(|attached| attached.browser.next_ref());
        let mut browser = Browser::new(page, TabMode::Hosted(live.stack.tab_host().await?));
        browser.continue_refs(refs.unwrap_or_default());
        browser.capture_network().await?;
        *slot = Some(Attached { browser });
        Ok(())
    }

    async fn hold_profile(&self, name: String, target: Target) -> Result<PathBuf, DisplayError> {
        let mut registry = self.registry.lock().await;
        if !registry.displays.contains_key(&target) {
            return Err(DisplayError::NotOpen(target));
        }
        match registry.profiles.get(&name) {
            Some(holder) if *holder != target => {
                return Err(DisplayError::ProfileHeld {
                    profile: name,
                    holder: *holder,
                });
            }
            Some(_) => {}
            None => {
                registry.profiles.insert(name.clone(), target);
                self.persist(&registry)?;
            }
        }
        Ok(self.state_dir.join("profiles").join(name))
    }

    async fn chrome_profile(&self, live: &Live) -> PathBuf {
        let registry = self.registry.lock().await;
        self.default_profile(&registry, live.target, &live.dir)
    }

    fn watch_chrome(self: &Arc<Self>, live: &Arc<Live>) {
        if live.target == Target::Owner || live.is_chrome_watched.swap(true, Ordering::SeqCst) {
            return;
        }
        let (all_closed, closes) = mpsc::unbounded_channel();
        if let Err(error) = live.stack.watch_browser_closes(all_closed) {
            live.is_chrome_watched.store(false, Ordering::SeqCst);
            eprintln!(
                "Chrome of {:?} is not reopened when closed: {error}",
                live.target
            );
            return;
        }
        tokio::spawn(reopen_closed_chrome(
            Arc::downgrade(self),
            Arc::downgrade(live),
            closes,
        ));
    }

    async fn reopen_chrome(&self, live: &Arc<Live>) -> Result<(), DisplayError> {
        let _starting = live.chrome_start.lock().await;
        if !self.is_registered(live).await {
            return Ok(());
        }
        if live.stack.has_browser().await? {
            return Ok(());
        }
        let last_restart = *live
            .chrome_reopened_at
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if live.is_chrome_left_closed.load(Ordering::SeqCst)
            || last_restart.is_some_and(|at| at.elapsed() < CHROME_REOPEN_GUARD)
        {
            live.is_chrome_left_closed.store(true, Ordering::SeqCst);
            return Err(DisplayError::Failed(format!(
                "Chrome closed again within {}s of its restart",
                CHROME_REOPEN_GUARD.as_secs()
            )));
        }
        *live
            .chrome_reopened_at
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Some(Instant::now());
        let profile_dir = self.chrome_profile(live).await;
        live.open_chrome(&profile_dir, None, NEW_TAB).await
    }

    async fn is_registered(&self, live: &Arc<Live>) -> bool {
        self.registry
            .lock()
            .await
            .displays
            .get(&live.target)
            .is_some_and(|current| Arc::ptr_eq(current, live))
    }

    fn bot_profile(&self, bot: BotId) -> PathBuf {
        self.bot_profiles.join(bot.0.to_string()).join(BOT_PROFILE)
    }

    fn default_profile(&self, registry: &Registry, target: Target, dir: &Path) -> PathBuf {
        match target {
            Target::Owner => self.state_dir.join(OWNER_PROFILE),
            Target::Agent(_) | Target::Bot(_) => {
                match registry.profiles_of(target).into_iter().next() {
                    Some(name) => self.state_dir.join("profiles").join(name),
                    None => match target {
                        Target::Bot(bot) => self.bot_profile(bot),
                        _ => dir.join(DISPOSABLE_PROFILE),
                    },
                }
            }
        }
    }

    fn begin_close(registry: &mut Registry, live: &Live) {
        registry.displays.remove(&live.target);
        registry
            .closing
            .insert(live.target, Arc::new(Notify::new()));
    }

    async fn finish_close(&self, live: &Live) -> Result<(), DisplayError> {
        live.video.close().await;
        let teardown = async {
            let _starting = live.chrome_start.lock().await;
            live.stack.teardown().await?;
            files::remove_dir(&live.dir)
        };
        let result = teardown.await;
        let mut registry = self.registry.lock().await;
        registry.profiles.retain(|_, holder| *holder != live.target);
        if let Some(closed) = registry.closing.remove(&live.target) {
            closed.notify_waiters();
        }
        result.and(self.persist(&registry))
    }

    fn watches(&self) -> std::sync::MutexGuard<'_, HashMap<WatchId, Arc<Live>>> {
        self.watches.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn watched(&self, watch: WatchId) -> Result<Arc<Live>, DisplayError> {
        self.watches()
            .get(&watch)
            .cloned()
            .ok_or(DisplayError::UnknownWatch(watch))
    }

    async fn serve_watch(
        self: Arc<Self>,
        watch: WatchId,
        live: Arc<Live>,
        tab: Option<TabId>,
        subscription: Subscription,
        mut page_updates: watch::Receiver<u64>,
        events: EventSink<Display>,
    ) {
        let Subscription {
            generation,
            gop,
            mut frames,
        } = subscription;
        let busy = live.busy();
        if let Err(error) =
            stream_watch(&live, tab, gop, &mut frames, &mut page_updates, &events).await
        {
            eprintln!("video of {:?} not sent: {error}", live.target);
        }
        live.video.leave(generation);
        drop(frames);
        self.watches().remove(&watch);
        if let Err(error) = live.control.leave(watch, &live.stack).await {
            eprintln!("control of {:?} not released: {error}", live.target);
        }
        drop(busy);
    }

    fn persist(&self, registry: &Registry) -> Result<(), DisplayError> {
        let state = State {
            instance: self.instance.clone(),
            displays: registry
                .displays
                .values()
                .filter_map(|live| {
                    Some(Record {
                        target: live.target,
                        number: live.stack.adoptable_number()?,
                        profiles: registry.profiles_of(live.target),
                    })
                })
                .collect(),
        };
        state.save(&self.state_dir)
    }

    fn watch_idle(self: &Arc<Self>, live: &Arc<Live>) {
        if live.target == Target::Owner {
            return;
        }
        tokio::spawn(close_when_idle(Arc::downgrade(self), Arc::downgrade(live)));
    }

    fn watch_exit(self: &Arc<Self>, live: &Arc<Live>) {
        if let Some(gone) = live.stack.gone() {
            tokio::spawn(close_when_gone(
                Arc::downgrade(self),
                Arc::downgrade(live),
                gone,
            ));
        }
    }

    async fn close_if_current(&self, live: &Arc<Live>) -> Result<(), DisplayError> {
        let mut registry = self.registry.lock().await;
        let is_current = registry
            .displays
            .get(&live.target)
            .is_some_and(|current| Arc::ptr_eq(current, live));
        if !is_current {
            return Ok(());
        }
        Self::begin_close(&mut registry, live);
        drop(registry);
        self.finish_close(live).await
    }

    async fn close_if_idle(&self, live: &Arc<Live>) -> Result<Watch, DisplayError> {
        let mut registry = self.registry.lock().await;
        let is_current = registry
            .displays
            .get(&live.target)
            .is_some_and(|current| Arc::ptr_eq(current, live));
        if !is_current {
            return Ok(Watch::Stop);
        }
        if live.idle_deadline(self.idle_timeout) > Instant::now() {
            return Ok(Watch::Continue);
        }
        Self::begin_close(&mut registry, live);
        drop(registry);
        self.finish_close(live).await?;
        Ok(Watch::Stop)
    }
}

async fn close_when_gone(inner: Weak<Inner>, live: Weak<Live>, gone: impl Future<Output = ()>) {
    gone.await;
    let (Some(inner), Some(live)) = (inner.upgrade(), live.upgrade()) else {
        return;
    };
    if let Err(error) = inner.close_if_current(&live).await {
        eprintln!(
            "display of {:?} not closed after its browser exited: {error}",
            live.target
        );
    }
}

enum Watch {
    Continue,
    Stop,
}

async fn stream_watch(
    live: &Live,
    tab: Option<TabId>,
    gop: Vec<SharedFrame>,
    frames: &mut broadcast::Receiver<SharedFrame>,
    page_updates: &mut watch::Receiver<u64>,
    events: &EventSink<Display>,
) -> Result<(), SendError> {
    let mut last_page = live.stack.page_info(tab);
    if has_page_info(&last_page) {
        events.send(DisplayEvent::Page(last_page.clone())).await?;
    }
    for frame in gop {
        send_frame(events, &frame).await?;
    }
    let mut is_skipping = false;
    let mut watch_pages = true;
    loop {
        tokio::select! {
            () = events.closed() => return Ok(()),
            changed = page_updates.changed(), if watch_pages => match changed {
                Ok(()) => {
                    let next = live.stack.page_info(tab);
                    if next != last_page {
                        last_page = next.clone();
                        events.send(DisplayEvent::Page(next)).await?;
                    }
                }
                Err(_) => watch_pages = false,
            },
            received = frames.recv() => match received {
                Ok(frame) => {
                    is_skipping &= !frame.key;
                    if !is_skipping {
                        send_frame(events, &frame).await?;
                    }
                }
                Err(RecvError::Lagged(_)) => is_skipping = true,
                Err(RecvError::Closed) => return events.send(DisplayEvent::Ended).await,
            },
        }
    }
}

fn has_page_info(info: &PageInfo) -> bool {
    !info.title.is_empty() || info.url.is_some()
}

async fn send_frame(events: &EventSink<Display>, frame: &SharedFrame) -> Result<(), SendError> {
    events
        .send(DisplayEvent::Frame(VideoFrame::clone(frame)))
        .await
}

async fn reopen_closed_chrome(
    inner: Weak<Inner>,
    live: Weak<Live>,
    mut closes: mpsc::UnboundedReceiver<()>,
) {
    while closes.recv().await.is_some() {
        let (Some(inner), Some(live)) = (inner.upgrade(), live.upgrade()) else {
            return;
        };
        if let Err(error) = inner.reopen_chrome(&live).await {
            eprintln!("Chrome of {:?} not reopened: {error}", live.target);
        }
    }
}

async fn close_when_idle(inner: Weak<Inner>, live: Weak<Live>) {
    loop {
        let Some(deadline) = inner
            .upgrade()
            .zip(live.upgrade())
            .map(|(inner, live)| live.idle_deadline(inner.idle_timeout))
        else {
            return;
        };
        tokio::time::sleep_until(deadline).await;
        let (Some(inner), Some(live)) = (inner.upgrade(), live.upgrade()) else {
            return;
        };
        match inner.close_if_idle(&live).await {
            Ok(Watch::Stop) => return,
            Ok(Watch::Continue) => {}
            Err(error) => {
                eprintln!("idle close of {:?} failed: {error}", live.target);
                tokio::time::sleep(inner.idle_timeout).await;
            }
        }
    }
}

impl Live {
    fn new(target: Target, dir: PathBuf, stack: Stack) -> Self {
        Self {
            target,
            dir,
            stack,
            activity: StdMutex::new(Activity {
                last: Instant::now(),
                running: 0,
            }),
            video: Video::new(),
            control: Control::new(),
            chrome_start: Mutex::new(()),
            chrome_reopened_at: StdMutex::new(None),
            is_chrome_left_closed: AtomicBool::new(false),
            is_chrome_watched: AtomicBool::new(false),
            browser: Mutex::new(None),
        }
    }

    async fn open_chrome(
        &self,
        profile_dir: &Path,
        tab: Option<TabId>,
        url: &str,
    ) -> Result<(), DisplayError> {
        files::create_private_dir(profile_dir)?;
        self.stack.open_browser(profile_dir, tab, url).await
    }

    async fn open_browser_tab(
        &self,
        profile_dir: &Path,
        tab: Option<TabId>,
        url: &str,
    ) -> Result<(), DisplayError> {
        files::create_private_dir(profile_dir)?;
        self.stack.open_browser_tab(profile_dir, tab, url).await
    }

    fn busy(&self) -> Busy<'_> {
        self.update_activity(|activity| activity.running += 1);
        Busy(self)
    }

    fn update_activity(&self, change: impl FnOnce(&mut Activity)) {
        let mut activity = self.activity.lock().unwrap_or_else(PoisonError::into_inner);
        change(&mut activity);
        activity.last = Instant::now();
    }

    fn idle_deadline(&self, timeout: Duration) -> Instant {
        let activity = self.activity.lock().unwrap_or_else(PoisonError::into_inner);
        if activity.running > 0 {
            Instant::now() + timeout
        } else {
            activity.last + timeout
        }
    }
}

struct Activity {
    last: Instant,
    running: usize,
}

struct Busy<'a>(&'a Live);

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.update_activity(|activity| activity.running -= 1);
    }
}

impl Registry {
    fn profiles_of(&self, target: Target) -> Vec<String> {
        let mut profiles: Vec<String> = self
            .profiles
            .iter()
            .filter(|(_, holder)| **holder == target)
            .map(|(name, _)| name.clone())
            .collect();
        profiles.sort();
        profiles
    }
}

pub(crate) fn clean_page_title(raw: &str) -> String {
    let trimmed = raw.trim();
    let stripped = trimmed
        .strip_suffix(" - Google Chrome")
        .or_else(|| trimmed.strip_suffix(" - Chromium"))
        .or_else(|| trimmed.strip_suffix(" — Google Chrome"))
        .or_else(|| trimmed.strip_suffix(" — Chromium"))
        .unwrap_or(trimmed)
        .trim();
    if stripped.is_empty()
        || stripped.eq_ignore_ascii_case("about:blank")
        || stripped.eq_ignore_ascii_case("chrome://newtab")
        || stripped.eq_ignore_ascii_case("chrome://newtab/")
        || stripped == "Google Chrome"
        || stripped == "Chromium"
    {
        return String::new();
    }
    stripped.to_owned()
}

#[cfg(target_os = "linux")]
fn without_devtools(target: Target, error: DisplayError) -> bool {
    eprintln!("{target:?} opens URLs without DevTools: {error}");
    false
}

fn validate_profile(name: &str) -> Result<(), DisplayError> {
    let is_valid = (1..=MAX_PROFILE_NAME).contains(&name.len())
        && name
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_'));
    if is_valid {
        Ok(())
    } else {
        Err(DisplayError::InvalidProfile(name.to_owned()))
    }
}
