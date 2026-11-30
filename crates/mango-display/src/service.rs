use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, PoisonError, Weak};
use std::time::Duration;

use mango_daemon::{BOT_TOOLS_ONLY, Caller, EventSink, SendError, Service};
use mango_protocol::session::{SessionId, TimelineEvent};
use tokio::sync::broadcast::{self, error::RecvError};
use tokio::sync::{Mutex, Notify, mpsc};
use tokio::time::Instant;

use crate::action;
use crate::control::Control;
use crate::family::{
    Action, ActionOutput, Display, DisplayError, DisplayEvent, DisplayInfo, DisplayRequest,
    DisplayResponse, DoctorReport, OwnerInput, Target, VideoFrame, WatchId,
};
use crate::files;
use crate::stack::{Backend, Stack};
use crate::state::{Record, State};
use crate::timeline::{describe, opened};
use crate::tools;
use crate::video::{SharedFrame, Subscription, Video};

const DISPOSABLE_PROFILE: &str = "chrome-profile";
const OWNER_PROFILE: &str = "owner-profile";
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
    instance: String,
    backend: Backend,
    idle_timeout: Duration,
    login_path: LoginPath,
    registry: Mutex<Registry>,
    watches: StdMutex<HashMap<WatchId, Arc<Live>>>,
    next_watch: AtomicU64,
    doctor: Mutex<()>,
    timeline: mpsc::UnboundedSender<(SessionId, TimelineEvent)>,
    desktop_allowed: StdMutex<HashSet<SessionId>>,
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
}

impl DisplayService {
    pub async fn new(
        state_dir: PathBuf,
        idle_timeout: Duration,
        login_path: LoginPath,
        timeline: mpsc::UnboundedSender<(SessionId, TimelineEvent)>,
    ) -> Result<Self, DisplayError> {
        files::create_private_dir(&state_dir)?;
        let state = State::load_or_create(&state_dir)?;
        let inner = Arc::new(Inner {
            state_dir,
            backend: Backend::new(&state.instance),
            instance: state.instance,
            idle_timeout,
            login_path,
            registry: Mutex::new(Registry::default()),
            watches: StdMutex::new(HashMap::new()),
            next_watch: AtomicU64::new(1),
            doctor: Mutex::new(()),
            timeline,
            desktop_allowed: StdMutex::new(HashSet::new()),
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
        let _starting = live.chrome_start.lock().await;
        live.is_chrome_left_closed.store(false, Ordering::SeqCst);
        let profile_dir = match profile {
            Some(name) => self.inner.hold_profile(name, target).await?,
            None => live.dir.join(DISPOSABLE_PROFILE),
        };
        live.open_chrome(&profile_dir, url).await?;
        self.inner.watch_chrome(&live);
        Ok(())
    }

    async fn browser(&self, target: Target) -> Result<(), DisplayError> {
        let live = self.inner.display(target).await?;
        let _busy = live.busy();
        let _starting = live.chrome_start.lock().await;
        live.is_chrome_left_closed.store(false, Ordering::SeqCst);
        if live.stack.has_browser().await? {
            return Ok(());
        }
        let profile_dir = self.inner.chrome_profile(&live).await;
        live.open_chrome(&profile_dir, NEW_TAB).await?;
        self.inner.watch_chrome(&live);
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
        let live = self.inner.display(target).await?;
        let _busy = live.busy();
        if target == Target::Desktop {
            let (width, height) = live.stack.size().await?;
            return Ok(DisplayResponse::Resized { width, height });
        }
        let (width, height) = action::fit(width, height);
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
        events: EventSink<Display>,
    ) -> Result<WatchId, DisplayError> {
        let live = self.inner.display(target).await?;
        let subscription = live
            .video
            .subscribe(&live.stack, &live.dir)?
            .ok_or(DisplayError::NotOpen(target))?;
        let watch = WatchId(self.inner.next_watch.fetch_add(1, Ordering::Relaxed));
        live.control.join(watch);
        self.inner.watches().insert(watch, live.clone());
        tokio::spawn(
            self.inner
                .clone()
                .serve_watch(watch, live, subscription, events),
        );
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

    async fn input(&self, watch: WatchId, owner_input: OwnerInput) -> Result<(), DisplayError> {
        let live = self.inner.watched(watch)?;
        live.control.input(watch, &live.stack, owner_input).await
    }

    fn record(&self, target: Target, action: String) {
        if let Target::Agent(session) = target {
            self.record_for(session, action);
        }
    }

    fn record_for(&self, session: SessionId, action: String) {
        let _ = self
            .inner
            .timeline
            .send((session, TimelineEvent::Computer(action)));
    }

    fn allow_desktop(&self, session: SessionId, allowed: bool) {
        let mut sessions = self.inner.desktop_allowed();
        if allowed {
            sessions.insert(session);
        } else {
            sessions.remove(&session);
        }
    }

    pub fn forget_session(&self, session: SessionId) {
        self.allow_desktop(session, false);
    }

    async fn open_on_desktop(&self, url: &str) -> Result<(), DisplayError> {
        let url = desktop_url(url)?;
        let live = self.inner.display(Target::Desktop).await?;
        let _busy = live.busy();
        live.stack.open_browser(Path::new(""), &url).await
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
                target: Target::Desktop,
                url,
                ..
            } => self
                .open_on_desktop(&url)
                .await
                .map(|()| DisplayResponse::Opened),
            DisplayRequest::Close {
                target: Target::Desktop,
            }
            | DisplayRequest::Browser {
                target: Target::Desktop,
            } => Err(DisplayError::InvalidAction(
                "the desktop cannot be closed or given a browser".to_owned(),
            )),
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
            DisplayRequest::List => Ok(DisplayResponse::Displays(self.list().await)),
            DisplayRequest::Doctor => Ok(DisplayResponse::Doctor(self.doctor().await)),
            DisplayRequest::Watch { target } => self
                .watch(target, events)
                .await
                .map(DisplayResponse::Watching),
            DisplayRequest::Control { watch, take } => self.control(watch, take).await,
            DisplayRequest::Input { watch, input } => self
                .input(watch, input)
                .await
                .map(|()| DisplayResponse::Delivered),
            DisplayRequest::Browser { target } => {
                self.browser(target).await.map(|()| DisplayResponse::Opened)
            }
            DisplayRequest::Resize {
                target,
                width,
                height,
            } => self.resize(target, width, height).await,
            DisplayRequest::DesktopAct { session, action } => {
                let described = describe(&action);
                let output = self.act(Target::Desktop, action).await?;
                self.record_for(session, format!("{described} on the desktop"));
                Ok(DisplayResponse::Acted(output))
            }
            DisplayRequest::DesktopOpenUrl { session, url } => {
                self.open_on_desktop(&url).await?;
                self.record_for(session, format!("{} on the desktop", opened(&url)));
                Ok(DisplayResponse::Opened)
            }
            DisplayRequest::AllowDesktop { session, allowed } => {
                self.allow_desktop(session, allowed);
                Ok(DisplayResponse::DesktopAllowed)
            }
            DisplayRequest::AskDesktopPermissions => {
                self.inner.backend.ask_desktop_permissions()?;
                Ok(DisplayResponse::Doctor(self.doctor().await))
            }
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
            Caller::Session(session) => session_may(
                session,
                request,
                self.inner.desktop_allowed().contains(&session),
            ),
            Caller::Bot(_) => Err(BOT_TOOLS_ONLY.to_owned()),
        }
    }
}

fn session_may(
    caller: SessionId,
    request: &DisplayRequest,
    desktop_allowed: bool,
) -> Result<(), String> {
    match request {
        DisplayRequest::DesktopAct { session, .. }
        | DisplayRequest::DesktopOpenUrl { session, .. }
            if *session != caller =>
        {
            Err(format!("session {} may act only as itself", caller.0))
        }
        DisplayRequest::DesktopAct { .. } | DisplayRequest::DesktopOpenUrl { .. }
            if !desktop_allowed =>
        {
            Err(format!(
                "the owner has not allowed session {} on the desktop: mango desktop allow {}",
                caller.0, caller.0
            ))
        }
        DisplayRequest::AllowDesktop { .. } | DisplayRequest::AskDesktopPermissions => {
            Err("only the owner may allow the desktop or ask for its permissions".to_owned())
        }
        DisplayRequest::Act { target, .. }
        | DisplayRequest::OpenUrl { target, .. }
        | DisplayRequest::Browser { target }
            if *target != Target::Agent(caller) =>
        {
            Err(format!("session {} may use only its own display", caller.0))
        }
        DisplayRequest::LaunchApp { .. }
        | DisplayRequest::Close { .. }
        | DisplayRequest::Watch { .. }
        | DisplayRequest::Control { .. }
        | DisplayRequest::Input { .. }
        | DisplayRequest::Resize { .. } => Err(
            "only the owner may launch apps on, close, watch, control or resize a display"
                .to_owned(),
        ),
        DisplayRequest::Act { .. }
        | DisplayRequest::OpenUrl { .. }
        | DisplayRequest::Browser { .. }
        | DisplayRequest::Apps
        | DisplayRequest::List
        | DisplayRequest::Doctor
        | DisplayRequest::DesktopAct { .. }
        | DisplayRequest::DesktopOpenUrl { .. } => Ok(()),
    }
}

fn desktop_url(url: &str) -> Result<String, DisplayError> {
    let invalid = || DisplayError::InvalidAction(format!("not an http or https URL: {url}"));
    let parsed = url::Url::parse(url).map_err(|_| invalid())?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err(invalid());
    }
    Ok(parsed.into())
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
            Target::Desktop => "desktop".to_owned(),
        };
        self.state_dir.join("displays").join(key)
    }

    async fn adopt(&self, record: &Record) -> Result<Arc<Live>, DisplayError> {
        let dir = self.display_dir(record.target);
        let stack = self.backend.adopt(record, &dir).await?;
        Ok(Arc::new(Live::new(record.target, dir, stack)))
    }

    async fn display(self: &Arc<Self>, target: Target) -> Result<Arc<Live>, DisplayError> {
        let mut registry = self.registry.lock().await;
        while let Some(closed) = registry.closing.get(&target).cloned() {
            let notified = closed.notified();
            drop(registry);
            notified.await;
            registry = self.registry.lock().await;
        }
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
        if matches!(live.target, Target::Owner | Target::Desktop)
            || live.is_chrome_watched.swap(true, Ordering::SeqCst)
        {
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
        live.open_chrome(&profile_dir, NEW_TAB).await
    }

    async fn is_registered(&self, live: &Arc<Live>) -> bool {
        self.registry
            .lock()
            .await
            .displays
            .get(&live.target)
            .is_some_and(|current| Arc::ptr_eq(current, live))
    }

    fn default_profile(&self, registry: &Registry, target: Target, dir: &Path) -> PathBuf {
        match target {
            Target::Owner | Target::Desktop => self.state_dir.join(OWNER_PROFILE),
            Target::Agent(_) | Target::Bot(_) => {
                match registry.profiles_of(target).into_iter().next() {
                    Some(name) => self.state_dir.join("profiles").join(name),
                    None => dir.join(DISPOSABLE_PROFILE),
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

    fn desktop_allowed(&self) -> std::sync::MutexGuard<'_, HashSet<SessionId>> {
        self.desktop_allowed
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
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
        subscription: Subscription,
        events: EventSink<Display>,
    ) {
        let Subscription {
            generation,
            gop,
            mut frames,
        } = subscription;
        let busy = live.busy();
        if let Err(error) = stream_frames(gop, &mut frames, &events).await {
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
        if matches!(live.target, Target::Owner | Target::Desktop) {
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

async fn stream_frames(
    gop: Vec<SharedFrame>,
    frames: &mut broadcast::Receiver<SharedFrame>,
    events: &EventSink<Display>,
) -> Result<(), SendError> {
    for frame in gop {
        send_frame(events, &frame).await?;
    }
    let mut is_skipping = false;
    loop {
        let received = tokio::select! {
            () = events.closed() => return Ok(()),
            received = frames.recv() => received,
        };
        match received {
            Ok(frame) => {
                is_skipping &= !frame.key;
                if !is_skipping {
                    send_frame(events, &frame).await?;
                }
            }
            Err(RecvError::Lagged(_)) => is_skipping = true,
            Err(RecvError::Closed) => return events.send(DisplayEvent::Ended).await,
        }
    }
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
        }
    }

    async fn open_chrome(&self, profile_dir: &Path, url: &str) -> Result<(), DisplayError> {
        files::create_private_dir(profile_dir)?;
        self.stack.open_browser(profile_dir, url).await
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
