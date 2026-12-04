use std::collections::HashMap;
use std::fs::OpenOptions;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tokio::sync::{mpsc, watch};
use x11rb::protocol::xproto::Window;

use crate::apps;
use crate::chrome::{self, Launch};
use crate::doctor;
use crate::family::{
    Action, ActionOutput, App, DisplayError, DoctorReport, OwnerInput, PageInfo, Surface, TabId,
    Target,
};
use crate::files::failed;
use crate::input;
use crate::service::clean_page_title;
use crate::state::Record;
use crate::systemd::{self, Slice};
use crate::tools::{self, FFMPEG, XVFB};
use crate::video::Capture;
use crate::x11::{Screen, SharedScreen, on_screen};
use crate::xvfb;

pub use crate::input::Pressed;

const APPS_LOG: &str = "apps.log";
const APP_EXIT_GRACE: Duration = Duration::from_secs(10);
const PRIMARY_TAB: TabId = TabId(0);
const CAPTURE: [&str; 9] = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostats",
    "-nostdin",
    "-f",
    "x11grab",
    "-framerate",
    "30",
];
const DROP_REPEATS: [&str; 2] = ["-vf", "mpdecimate=hi=64:lo=64:frac=0"];

pub struct Backend {
    instance: String,
}

pub struct Stack {
    number: u32,
    slice: Slice,
    dir: PathBuf,
    screen: SharedScreen,
    tabs: Arc<TabState>,
    is_title_watched: AtomicBool,
    debugging: bool,
}

struct TabState {
    data: Mutex<Tabs>,
    updates: watch::Sender<u64>,
}

#[derive(Default)]
struct Tabs {
    windows: HashMap<TabId, Window>,
    active: Option<TabId>,
    titles: HashMap<Window, String>,
}

impl TabState {
    fn new() -> Self {
        Self {
            data: Mutex::new(Tabs::default()),
            updates: watch::Sender::new(0),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Tabs> {
        self.data.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn notify(&self) {
        self.updates.send_modify(|version| *version += 1);
    }

    fn window_of(&self, tab: TabId) -> Option<Window> {
        self.lock().windows.get(&tab).copied()
    }

    fn set_active(&self, tab: TabId) {
        self.lock().active = Some(tab);
    }

    fn set_window(&self, tab: TabId, window: Window) {
        let mut tabs = self.lock();
        tabs.windows.insert(tab, window);
        tabs.active = Some(tab);
    }

    fn record_title(&self, window: Window, raw_title: Option<String>) {
        let mut tabs = self.lock();
        let changed = match raw_title {
            Some(raw) => {
                let title = clean_page_title(&raw);
                let prev = tabs.titles.insert(window, title.clone());
                prev.as_deref() != Some(title.as_str())
            }
            None => {
                let removed = tabs.titles.remove(&window).is_some();
                tabs.windows.retain(|_, mapped| *mapped != window);
                removed
            }
        };
        drop(tabs);
        if changed {
            self.notify();
        }
    }

    fn page_info(&self, tab: Option<TabId>) -> PageInfo {
        let tabs = self.lock();
        let window = match tab {
            Some(id) => tabs.windows.get(&id).copied(),
            None => tabs
                .windows
                .get(&PRIMARY_TAB)
                .copied()
                .or_else(|| tabs.active.and_then(|id| tabs.windows.get(&id).copied())),
        };
        let title = window
            .and_then(|win| tabs.titles.get(&win))
            .cloned()
            .unwrap_or_default();
        PageInfo { title, url: None }
    }
}

impl Backend {
    pub fn new(instance: &str) -> Self {
        Self {
            instance: instance.to_owned(),
        }
    }

    pub async fn start(
        &self,
        target: Target,
        dir: &Path,
        _profile: &Path,
    ) -> Result<Stack, DisplayError> {
        tools::require(XVFB)?;
        let slice = Slice::of(&self.instance, target);
        let started = xvfb::start(&slice, dir).await?;
        Ok(Stack::new(
            started.number,
            slice,
            dir,
            started.screen,
            matches!(target, Target::Bot(_)),
        ))
    }

    pub async fn adopt(&self, record: &Record, dir: &Path) -> Result<Stack, DisplayError> {
        let slice = Slice::of(&self.instance, record.target);
        if !slice.runs_xvfb().await? {
            return Err(DisplayError::Failed(format!(
                "{} has no running Xvfb",
                slice.unit()
            )));
        }
        slice.stop_video().await?;
        let screen = xvfb::reconnect(record.number, dir).await?;
        Ok(Stack::new(
            record.number,
            slice,
            dir,
            screen,
            matches!(record.target, Target::Bot(_)),
        ))
    }

    pub async fn sweep(&self, adopted: &[&Stack]) -> Result<(), DisplayError> {
        let keep: Vec<Slice> = adopted.iter().map(|stack| stack.slice.clone()).collect();
        systemd::sweep(&self.instance, &keep).await
    }

    pub fn running(&self, pid: u32) -> Option<Target> {
        let cgroup = mango_daemon::cgroup_of(pid)?;
        cgroup
            .split('/')
            .find_map(|unit| Slice::target_of(&self.instance, unit))
    }

    pub fn apps(&self) -> Result<Vec<App>, DisplayError> {
        apps::list()
    }

    pub async fn doctor(&self, probe_dir: &Path) -> DoctorReport {
        doctor::report(&self.instance, probe_dir).await
    }
}

impl Stack {
    fn new(number: u32, slice: Slice, dir: &Path, screen: Screen, debugging: bool) -> Self {
        Self {
            number,
            slice,
            dir: dir.to_path_buf(),
            screen: Arc::new(Mutex::new(screen)),
            tabs: Arc::new(TabState::new()),
            is_title_watched: AtomicBool::new(false),
            debugging,
        }
    }

    pub fn adoptable_number(&self) -> Option<u32> {
        Some(self.number)
    }

    pub fn surface(&self) -> Surface {
        Surface::Xvfb {
            number: self.number,
            slice: self.slice.unit(),
        }
    }

    pub fn page_info(&self, tab: Option<TabId>) -> PageInfo {
        self.tabs.page_info(tab)
    }

    pub fn subscribe_page_info(&self) -> watch::Receiver<u64> {
        self.ensure_title_watch();
        self.tabs.updates.subscribe()
    }

    pub async fn perform(&self, action: Action) -> Result<ActionOutput, DisplayError> {
        input::perform(&self.screen, action).await
    }

    pub async fn owner_input(
        &self,
        owner_input: OwnerInput,
        pressed: Pressed,
    ) -> Result<Pressed, DisplayError> {
        input::owner(&self.screen, owner_input, pressed).await
    }

    pub async fn release_all(&self, pressed: Pressed) -> Result<(), DisplayError> {
        input::release_all(&self.screen, pressed).await
    }

    pub async fn size(&self) -> Result<(u16, u16), DisplayError> {
        on_screen(&self.screen, |screen| Ok((screen.width(), screen.height()))).await
    }

    pub async fn resize(&self, width: u16, height: u16) -> Result<(), DisplayError> {
        on_screen(&self.screen, move |screen| screen.resize(width, height)).await
    }

    pub fn watch_browser_closes(
        &self,
        all_closed: mpsc::UnboundedSender<()>,
    ) -> Result<(), DisplayError> {
        self.ensure_title_watch();
        chrome::watch_windows(self.number, xvfb::xauthority(&self.dir), all_closed)
    }

    pub async fn has_browser(&self) -> Result<bool, DisplayError> {
        Ok(on_screen(&self.screen, Screen::chrome_windows).await? > 0)
    }

    pub async fn select_tab(&self, tab: Option<TabId>) -> Result<(), DisplayError> {
        self.ensure_title_watch();
        let tab_id = tab.unwrap_or(PRIMARY_TAB);
        let Some(window) = self.live_window(tab_id).await? else {
            return Ok(());
        };
        on_screen(&self.screen, move |screen| screen.focus_window(window)).await?;
        self.tabs.set_active(tab_id);
        self.refresh_window_title(window).await;
        Ok(())
    }

    pub async fn open_browser(
        &self,
        profile_dir: &Path,
        tab: Option<TabId>,
        url: &str,
    ) -> Result<(), DisplayError> {
        self.ensure_title_watch();
        let tab_id = tab.unwrap_or(PRIMARY_TAB);
        let existing = self.live_window(tab_id).await?;
        let new_window = if let Some(window) = existing {
            on_screen(&self.screen, move |screen| screen.focus_window(window)).await?;
            false
        } else {
            tab.is_some()
        };
        self.launch_chrome_for_tab(profile_dir, tab_id, url, new_window)
            .await
    }

    pub async fn open_browser_tab(
        &self,
        profile_dir: &Path,
        tab: Option<TabId>,
        url: &str,
    ) -> Result<(), DisplayError> {
        self.ensure_title_watch();
        let tab_id = tab.unwrap_or(PRIMARY_TAB);
        if let Some(window) = self.live_window(tab_id).await? {
            on_screen(&self.screen, move |screen| screen.focus_window(window)).await?;
            self.tabs.set_active(tab_id);
            self.refresh_window_title(window).await;
            return Ok(());
        }
        if tab.is_none()
            && let Some(existing) = on_screen(&self.screen, Screen::focused_chrome_window).await?
        {
            self.tabs.set_window(PRIMARY_TAB, existing);
            self.refresh_window_title(existing).await;
            return Ok(());
        }
        self.launch_chrome_for_tab(profile_dir, tab_id, url, true)
            .await
    }

    async fn launch_chrome_for_tab(
        &self,
        profile_dir: &Path,
        tab_id: TabId,
        url: &str,
        new_window: bool,
    ) -> Result<(), DisplayError> {
        let xauthority = xvfb::xauthority(&self.dir);
        let launch = Launch {
            slice: &self.slice,
            number: self.number,
            dir: &self.dir,
            xauthority: &xauthority,
            screen: self.screen.clone(),
            debugging: self.debugging,
        };
        let window = chrome::open(launch, profile_dir, url, new_window).await?;
        if let Some(window) = window {
            self.tabs.set_window(tab_id, window);
            self.refresh_window_title(window).await;
        }
        Ok(())
    }

    pub async fn close_tab(&self, tab: TabId) -> Result<bool, DisplayError> {
        let (window, next_window) = {
            let mut tabs = self.tabs.lock();
            let Some(window) = tabs.windows.remove(&tab) else {
                return Ok(false);
            };
            tabs.titles.remove(&window);
            let next_window = if tabs.active == Some(tab) {
                let next_tab = tabs
                    .windows
                    .contains_key(&PRIMARY_TAB)
                    .then_some(PRIMARY_TAB)
                    .or_else(|| tabs.windows.keys().copied().min_by_key(|id| id.0));
                tabs.active = next_tab;
                next_tab.and_then(|id| tabs.windows.get(&id).copied())
            } else {
                None
            };
            (window, next_window)
        };
        let others = on_screen(&self.screen, move |screen| {
            let total = screen.chrome_windows()?;
            screen.close_window(window)?;
            Ok(total.saturating_sub(1))
        })
        .await?;
        if let Some(next) = next_window {
            let _ = on_screen(&self.screen, move |screen| screen.focus_window(next)).await;
        }
        self.tabs.notify();
        Ok(others == 0)
    }

    pub fn launch_app(&self, app: &App) -> Result<(), DisplayError> {
        let id = &app.id;
        let argv =
            apps::exec_argv(&app.exec).ok_or_else(|| DisplayError::UnknownApp(id.clone()))?;
        let program = resolve_program(&argv[0])?;
        let log_path = self.dir.join(APPS_LOG);
        let log = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .map_err(|error| failed(&log_path, error))?;
        let log_err = log.try_clone().map_err(|error| failed(&log_path, error))?;
        self.slice
            .app_command(&program, self.number, &xvfb::xauthority(&self.dir))?
            .args(&argv[1..])
            .stdout(log)
            .stderr(log_err)
            .spawn()
            .map_err(|error| DisplayError::Failed(format!("cannot launch {id}: {error}")))?;
        Ok(())
    }

    pub fn gone(&self) -> Option<std::future::Pending<()>> {
        None
    }

    pub fn capture(&self, run: &str) -> Result<Capture, DisplayError> {
        let mut command = self.slice.video_command(
            &tools::require(FFMPEG)?,
            self.number,
            &xvfb::xauthority(&self.dir),
            run,
        )?;
        command
            .args(CAPTURE)
            .args(["-i", &format!(":{}", self.number)])
            .args(DROP_REPEATS);
        Ok(Capture {
            command,
            feed: None,
        })
    }

    pub async fn teardown(&self) -> Result<(), DisplayError> {
        if let Err(error) = self.ask_windows_to_close().await {
            eprintln!(
                "windows of {} not asked to close: {error}",
                self.slice.unit()
            );
        }
        self.slice.wait_for_apps_to_exit(APP_EXIT_GRACE).await?;
        self.slice.stop().await
    }

    async fn live_window(&self, tab: TabId) -> Result<Option<Window>, DisplayError> {
        let Some(window) = self.tabs.window_of(tab) else {
            return Ok(None);
        };
        if on_screen(&self.screen, move |screen| screen.is_chrome_window(window)).await? {
            Ok(Some(window))
        } else {
            self.tabs.record_title(window, None);
            Ok(None)
        }
    }

    async fn refresh_window_title(&self, window: Window) {
        if let Ok(title) = on_screen(&self.screen, move |screen| screen.window_title(window)).await
        {
            self.tabs.record_title(window, title);
        }
    }

    fn ensure_title_watch(&self) {
        if self.is_title_watched.swap(true, Ordering::SeqCst) {
            return;
        }
        let tabs = Arc::downgrade(&self.tabs);
        let result = chrome::watch_titles(
            self.number,
            xvfb::xauthority(&self.dir),
            move |window, title| match tabs.upgrade() {
                Some(tabs) => {
                    tabs.record_title(window, title);
                    true
                }
                None => false,
            },
        );
        if let Err(error) = result {
            self.is_title_watched.store(false, Ordering::SeqCst);
            eprintln!("Chrome titles of :{} not watched: {error}", self.number);
        }
    }

    async fn ask_windows_to_close(&self) -> Result<(), DisplayError> {
        let screen = xvfb::reconnect(self.number, &self.dir).await?;
        tokio::task::spawn_blocking(move || screen.ask_windows_to_close())
            .await
            .map_err(|error| DisplayError::Failed(format!("display task failed: {error}")))?
    }
}

fn resolve_program(program: &str) -> Result<PathBuf, DisplayError> {
    if program.contains('/') {
        return Ok(Path::new(program).to_path_buf());
    }
    tools::require(program)
}
