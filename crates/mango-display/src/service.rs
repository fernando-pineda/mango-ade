use std::collections::HashMap;
use std::fs::OpenOptions;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, PoisonError, Weak};
use std::time::Duration;

use mango_daemon::{Caller, EventSink, SendError, Service};
use mango_protocol::session::{SessionId, TimelineEvent};
use tokio::sync::broadcast::{self, error::RecvError};
use tokio::sync::{Mutex, Notify, mpsc};
use tokio::time::Instant;

use crate::apps;
use crate::chrome::{self, Launch};
use crate::control::Control;
use crate::doctor;
use crate::family::{
    Action, ActionOutput, Display, DisplayError, DisplayEvent, DisplayInfo, DisplayRequest,
    DisplayResponse, DoctorReport, OwnerInput, Target, VideoFrame, WatchId,
};
use crate::files::{self, failed};
use crate::input;
use crate::state::{Record, State};
use crate::systemd::{self, Slice};
use crate::timeline::{describe, opened};
use crate::tools;
use crate::video::{Capture, SharedFrame, Subscription, Video};
use crate::x11::{Screen, SharedScreen, on_screen};
use crate::xvfb;

const DISPOSABLE_PROFILE: &str = "chrome-profile";
const OWNER_PROFILE: &str = "owner-profile";
const NEW_TAB: &str = "chrome://newtab/";
const APPS_LOG: &str = "apps.log";
const MAX_PROFILE_NAME: usize = 64;
const APP_EXIT_GRACE: Duration = Duration::from_secs(10);
const CHROME_REOPEN_GUARD: Duration = Duration::from_secs(5);

#[derive(Clone)]
pub struct DisplayService {
    inner: Arc<Inner>,
}

struct Inner {
    state_dir: PathBuf,
    instance: String,
    idle_timeout: Duration,
    registry: Mutex<Registry>,
    watches: StdMutex<HashMap<WatchId, Arc<Live>>>,
    next_watch: AtomicU64,
    doctor: Mutex<()>,
    timeline: mpsc::UnboundedSender<(SessionId, TimelineEvent)>,
}

#[derive(Default)]
struct Registry {
    displays: HashMap<Target, Arc<Live>>,
    profiles: HashMap<String, Target>,
    closing: HashMap<Target, Arc<Notify>>,
}

struct Live {
    target: Target,
    number: u32,
    slice: Slice,
    dir: PathBuf,
    screen: SharedScreen,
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
        timeline: mpsc::UnboundedSender<(SessionId, TimelineEvent)>,
    ) -> Result<Self, DisplayError> {
        files::create_private_dir(&state_dir)?;
        let state = State::load_or_create(&state_dir)?;
        let inner = Arc::new(Inner {
            state_dir,
            instance: state.instance,
            idle_timeout,
            registry: Mutex::new(Registry::default()),
            watches: StdMutex::new(HashMap::new()),
            next_watch: AtomicU64::new(1),
            doctor: Mutex::new(()),
            timeline,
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
        let adopted: Vec<Slice> = registry
            .displays
            .values()
            .map(|live| live.slice.clone())
            .collect();
        if let Err(error) = systemd::sweep(&inner.instance, &adopted).await {
            eprintln!("display slices of an earlier run not swept: {error}");
        }
        for dir in stale {
            files::remove_dir(&dir)?;
        }
        inner.persist(&registry)?;
        for live in registry.displays.values() {
            inner.watch_idle(live);
            match on_screen(&live.screen, Screen::chrome_windows).await {
                Ok(0) => {}
                Ok(_) => inner.watch_chrome(live),
                Err(error) => eprintln!("Chrome windows of {:?} not counted: {error}", live.target),
            }
        }
        drop(registry);
        Ok(Self { inner })
    }

    pub async fn act(&self, target: Target, action: Action) -> Result<ActionOutput, DisplayError> {
        let live = self.inner.display(target).await?;
        let _busy = live.busy();
        let _resumed = if input::is_input(&action) {
            Some(live.control.agent_input().await)
        } else {
            None
        };
        input::perform(&live.screen, action).await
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

    async fn open_url(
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
        if on_screen(&live.screen, Screen::chrome_windows).await? > 0 {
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
        let (width, height) = xvfb::fit(width, height);
        let live = self.inner.display(target).await?;
        let _busy = live.busy();
        let _starting = live.chrome_start.lock().await;
        let current =
            on_screen(&live.screen, |screen| Ok((screen.width(), screen.height()))).await?;
        if current != (width, height) {
            live.video.pause();
            let resized = on_screen(&live.screen, move |screen| screen.resize(width, height)).await;
            live.video.resume(&live.capture())?;
            resized?;
        }
        Ok(DisplayResponse::Resized { width, height })
    }

    async fn launch_app(&self, target: Target, id: &str) -> Result<(), DisplayError> {
        let app = apps::list()?
            .into_iter()
            .find(|app| app.id == id)
            .ok_or_else(|| DisplayError::UnknownApp(id.to_owned()))?;
        let argv =
            apps::exec_argv(&app.exec).ok_or_else(|| DisplayError::UnknownApp(id.to_owned()))?;
        let program = resolve_program(&argv[0])?;
        let live = self.inner.display(target).await?;
        let _busy = live.busy();
        let log_path = live.dir.join(APPS_LOG);
        let log = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .map_err(|error| failed(&log_path, error))?;
        let log_err = log.try_clone().map_err(|error| failed(&log_path, error))?;
        live.slice
            .app_command(&program, live.number, &xvfb::xauthority(&live.dir))?
            .args(&argv[1..])
            .stdout(log)
            .stderr(log_err)
            .spawn()
            .map_err(|error| DisplayError::Failed(format!("cannot launch {id}: {error}")))?;
        Ok(())
    }

    async fn list(&self) -> Vec<DisplayInfo> {
        let registry = self.inner.registry.lock().await;
        let mut displays: Vec<DisplayInfo> = registry
            .displays
            .values()
            .map(|live| DisplayInfo {
                target: live.target,
                number: live.number,
                slice: live.slice.unit(),
                profiles: registry.profiles_of(live.target),
            })
            .collect();
        displays.sort_by_key(|display| display.number);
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
            .subscribe(&live.capture())?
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
            live.control.release(watch, &live.screen).await?;
            Ok(DisplayResponse::Released)
        }
    }

    async fn input(&self, watch: WatchId, owner_input: OwnerInput) -> Result<(), DisplayError> {
        let live = self.inner.watched(watch)?;
        live.control.input(watch, &live.screen, owner_input).await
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
        doctor::report(&self.inner.instance, &self.inner.state_dir.join("doctor")).await
    }

    pub fn agent_running(&self, pid: u32) -> Option<SessionId> {
        let cgroup = mango_daemon::cgroup_of(pid)?;
        cgroup
            .split('/')
            .find_map(|unit| Slice::agent_of(&self.inner.instance, unit))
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
            DisplayRequest::Apps => apps::list().map(DisplayResponse::Apps),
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
        }
    }
}

fn session_may(caller: SessionId, request: &DisplayRequest) -> Result<(), String> {
    match request {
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
        | DisplayRequest::Doctor => Ok(()),
    }
}

impl Inner {
    fn display_dir(&self, target: Target) -> PathBuf {
        let key = match target {
            Target::Owner => "owner".to_owned(),
            Target::Agent(session) => format!("s{}", session.0),
        };
        self.state_dir.join("displays").join(key)
    }

    async fn adopt(&self, record: &Record) -> Result<Arc<Live>, DisplayError> {
        let slice = Slice::of(&self.instance, record.target);
        if !slice.runs_xvfb().await? {
            return Err(DisplayError::Failed(format!(
                "{} has no running Xvfb",
                slice.unit()
            )));
        }
        slice.stop_video().await?;
        let dir = self.display_dir(record.target);
        let screen = xvfb::reconnect(record.number, &dir).await?;
        Ok(Arc::new(Live::new(
            record.target,
            record.number,
            slice,
            dir,
            screen,
        )))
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
        tools::require(tools::XVFB)?;
        let dir = self.display_dir(target);
        files::remove_dir(&dir)?;
        files::create_private_dir(&dir)?;
        let slice = Slice::of(&self.instance, target);
        let started = xvfb::start(&slice, &dir).await?;
        let live = Arc::new(Live::new(
            target,
            started.number,
            slice,
            dir,
            started.screen,
        ));
        registry.displays.insert(target, live.clone());
        self.persist(&registry)?;
        self.watch_idle(&live);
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
        match live.target {
            Target::Owner => self.state_dir.join(OWNER_PROFILE),
            Target::Agent(_) => self
                .held_profile_dir(live.target)
                .await
                .unwrap_or_else(|| live.dir.join(DISPOSABLE_PROFILE)),
        }
    }

    fn watch_chrome(self: &Arc<Self>, live: &Arc<Live>) {
        if live.target == Target::Owner || live.is_chrome_watched.swap(true, Ordering::SeqCst) {
            return;
        }
        let (all_closed, closes) = mpsc::unbounded_channel();
        if let Err(error) =
            chrome::watch_windows(live.number, xvfb::xauthority(&live.dir), all_closed)
        {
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
        if on_screen(&live.screen, Screen::chrome_windows).await? > 0 {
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

    async fn held_profile_dir(&self, target: Target) -> Option<PathBuf> {
        let registry = self.registry.lock().await;
        let name = registry.profiles_of(target).into_iter().next()?;
        Some(self.state_dir.join("profiles").join(name))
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
            if let Err(error) = ask_windows_to_close(live).await {
                eprintln!("windows of {:?} not asked to close: {error}", live.target);
            }
            live.slice.wait_for_apps_to_exit(APP_EXIT_GRACE).await?;
            live.slice.stop().await?;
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
        if let Err(error) = live.control.leave(watch, &live.screen).await {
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
                .map(|live| Record {
                    target: live.target,
                    number: live.number,
                    profiles: registry.profiles_of(live.target),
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

async fn ask_windows_to_close(live: &Live) -> Result<(), DisplayError> {
    let screen = xvfb::reconnect(live.number, &live.dir).await?;
    tokio::task::spawn_blocking(move || screen.ask_windows_to_close())
        .await
        .map_err(|error| DisplayError::Failed(format!("display task failed: {error}")))?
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
    fn new(target: Target, number: u32, slice: Slice, dir: PathBuf, screen: Screen) -> Self {
        Self {
            target,
            number,
            slice,
            dir,
            screen: Arc::new(StdMutex::new(screen)),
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
        let launch = Launch {
            slice: &self.slice,
            number: self.number,
            dir: &self.dir,
            xauthority: &xvfb::xauthority(&self.dir),
            screen: self.screen.clone(),
        };
        chrome::open(launch, profile_dir, url).await
    }

    fn capture(&self) -> Capture<'_> {
        Capture {
            slice: &self.slice,
            number: self.number,
            dir: &self.dir,
        }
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

fn resolve_program(program: &str) -> Result<PathBuf, DisplayError> {
    if program.contains('/') {
        return Ok(Path::new(program).to_path_buf());
    }
    tools::require(program)
}
