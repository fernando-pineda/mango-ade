use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, MutexGuard, PoisonError};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::io::AsyncWriteExt;
use tokio::process::{ChildStdin, Command};
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::{Mutex, mpsc, oneshot, watch};
use tokio::time::MissedTickBehavior;

use crate::action::START_SIZE;
use crate::cdp::{Cdp, Event};
use crate::family::{
    Action, ActionOutput, App, Check, DisplayError, DoctorCheck, DoctorReport, OwnerInput,
    PageInfo, Surface, TabId, Target,
};
use crate::files::{self, failed};
use crate::page_input::{self, Page, Pointer};
use crate::service::clean_page_title;
use crate::state::Record;
use crate::tools::{self, FFMPEG};
use crate::video::{Capture, Feed};

pub use crate::page_input::Pressed;

const CHROME_APP: &str = "Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const APPS_LOG: &str = "apps.log";
const EXIT_GRACE: Duration = Duration::from_secs(10);
const COMMIT_TIMEOUT: Duration = Duration::from_secs(10);
const CREATE_TAB_TIMEOUT: Duration = Duration::from_secs(10);
const PRIMARY_TAB: TabId = TabId(0);
const TITLE_SYNC_INTERVAL: Duration = Duration::from_millis(200);
const WINDOW_CHROME_HEIGHT: u16 = 80;
const PIPE_FDS: &str = r#"exec "$0" "$@" 3<&0 4>&1 0</dev/null 1>&2"#;
const FLAGS: [&str; 8] = [
    "--headless=new",
    "--remote-debugging-pipe",
    "--use-mock-keychain",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-blink-features=AutomationControlled",
    "--mute-audio",
    "--window-size=1280,880",
];
const CAPTURE: [&str; 10] = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostats",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "-use_wallclock_as_timestamps",
    "1",
];

pub struct Backend;

pub struct Stack {
    program: PathBuf,
    launch_user_agent: Option<String>,
    platform_version: String,
    default_profile: PathBuf,
    log: PathBuf,
    instance: Mutex<Option<Instance>>,
    current: Arc<Current>,
    pointer: Pointer,
}

#[derive(Clone)]
struct BrowserIdentity {
    user_agent: String,
    full_version: String,
    major_version: String,
    grease_brand: String,
    grease_version: String,
    platform_version: String,
    architecture: &'static str,
}

struct Current {
    id: AtomicU64,
    pid: AtomicU32,
    page: watch::Sender<Option<Page>>,
    size: watch::Sender<(u16, u16)>,
    gone: watch::Sender<bool>,
    next_id: AtomicU64,
    identity: StdMutex<Option<BrowserIdentity>>,
    tabs: StdMutex<Tabs>,
    page_updates: watch::Sender<u64>,
}

#[derive(Default)]
struct Tabs {
    entries: HashMap<TabId, TabEntry>,
    active: Option<TabId>,
    target_to_tab: HashMap<String, TabId>,
    target_info: HashMap<String, PageInfo>,
    pending_create: Option<PendingCreate>,
}

struct TabEntry {
    pages: Vec<(String, Page)>,
}

#[derive(Clone)]
pub struct HostTabs {
    current: Arc<Current>,
    cdp: Cdp,
}

pub struct HostedTab {
    pub id: TabId,
    pub page: Page,
    pub title: String,
}

impl HostTabs {
    pub fn list(&self) -> Vec<HostedTab> {
        let tabs = self.current.tabs();
        let mut listed: Vec<HostedTab> = tabs
            .entries
            .iter()
            .filter_map(|(id, entry)| {
                let (target, page) = entry.pages.last()?;
                let title = tabs
                    .target_info
                    .get(target)
                    .map(|info| {
                        if info.title.is_empty() {
                            info.url.clone().unwrap_or_default()
                        } else {
                            info.title.clone()
                        }
                    })
                    .unwrap_or_default();
                Some(HostedTab {
                    id: *id,
                    page: page.clone(),
                    title,
                })
            })
            .collect();
        listed.sort_by_key(|tab| tab.id.0);
        listed
    }

    pub async fn open(&self) -> Result<Page, DisplayError> {
        let id = TabId::next_agent(self.current.tabs().entries.keys().copied());
        let page = self.current.create_tab(&self.cdp, id).await?;
        self.current.activate_tab(id, &page).await?;
        Ok(page)
    }

    pub async fn show(&self, id: TabId) -> Result<Page, DisplayError> {
        let page = self
            .current
            .top_page_of(id)
            .ok_or_else(|| DisplayError::Failed("that tab closed".to_owned()))?;
        self.current.activate_tab(id, &page).await?;
        Ok(page)
    }

    pub async fn close(&self, id: TabId) -> Result<(), DisplayError> {
        self.current.close_tab(&self.cdp, id).await.map(drop)
    }
}

struct PendingCreate {
    tab: TabId,
    reply: oneshot::Sender<Page>,
}

struct Instance {
    profile: PathBuf,
    cdp: Cdp,
    exited: watch::Receiver<bool>,
    kill: Option<oneshot::Sender<()>>,
}

#[derive(Deserialize)]
struct TargetInfo {
    #[serde(rename = "targetId")]
    id: String,
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    url: String,
}

#[derive(Deserialize)]
struct Targets {
    #[serde(rename = "targetInfos")]
    infos: Vec<TargetInfo>,
}

#[derive(Deserialize)]
struct Attached {
    #[serde(rename = "sessionId")]
    session: String,
}

#[derive(Deserialize)]
struct Navigated {
    #[serde(rename = "errorText")]
    error: Option<String>,
}

#[derive(Deserialize)]
struct BrowserVersion {
    product: String,
    #[serde(rename = "userAgent")]
    user_agent: String,
}

#[derive(Deserialize)]
struct NavigationHistory {
    #[serde(rename = "currentIndex")]
    current_index: usize,
    entries: Vec<NavigationEntry>,
}

#[derive(Deserialize)]
struct NavigationEntry {
    #[serde(default)]
    title: String,
    #[serde(default)]
    url: String,
}

#[derive(Deserialize)]
struct WindowForTarget {
    #[serde(rename = "windowId")]
    window_id: i64,
    bounds: WindowBounds,
}

#[derive(Deserialize)]
struct WindowBounds {
    #[serde(default)]
    width: i64,
    #[serde(default)]
    height: i64,
}

impl Backend {
    pub fn new(_instance: &str) -> Self {
        Self
    }

    pub async fn start(
        &self,
        _target: Target,
        dir: &Path,
        profile: &Path,
    ) -> Result<Stack, DisplayError> {
        let program = chrome()?;
        tools::require(FFMPEG)?;
        let probe_program = program.clone();
        let (launch_user_agent, platform_version) = tokio::task::spawn_blocking(move || {
            (chrome_user_agent(&probe_program), macos_platform_version())
        })
        .await
        .unwrap_or_else(|_| (None, "15.0.0".to_owned()));
        let stack = Stack {
            program,
            launch_user_agent,
            platform_version,
            default_profile: profile.to_path_buf(),
            log: dir.join(APPS_LOG),
            instance: Mutex::new(None),
            current: Arc::new(Current {
                id: AtomicU64::new(0),
                pid: AtomicU32::new(0),
                page: watch::Sender::new(None),
                size: watch::Sender::new(START_SIZE),
                gone: watch::Sender::new(false),
                next_id: AtomicU64::new(1),
                identity: StdMutex::new(None),
                tabs: StdMutex::new(Tabs::default()),
                page_updates: watch::Sender::new(0),
            }),
            pointer: Pointer::new(),
        };
        Ok(stack)
    }

    pub async fn adopt(&self, _record: &Record, _dir: &Path) -> Result<Stack, DisplayError> {
        Err(DisplayError::Failed(
            "the browser ended with the previous daemon".to_owned(),
        ))
    }

    pub async fn sweep(&self, _adopted: &[&Stack]) -> Result<(), DisplayError> {
        Ok(())
    }

    pub fn running(&self, _pid: u32) -> Option<Target> {
        None
    }

    pub fn apps(&self) -> Result<Vec<App>, DisplayError> {
        Ok(Vec::new())
    }

    pub async fn doctor(&self, _probe_dir: &Path) -> DoctorReport {
        let chrome = Check::from_result(chrome().map(|_| ()));
        let ffmpeg = Check::from_result(tools::require(FFMPEG).map(|_| ()));
        DoctorReport {
            ready: chrome == Check::Ok && ffmpeg == Check::Ok,
            checks: vec![
                DoctorCheck::new(
                    "chrome",
                    chrome,
                    "install Google Chrome from https://www.google.com/chrome/",
                ),
                DoctorCheck::new("ffmpeg", ffmpeg, "brew install ffmpeg"),
            ],
        }
    }
}

impl Tabs {
    fn fallback_active(&mut self) -> Option<Page> {
        let next_tab = self
            .entries
            .contains_key(&PRIMARY_TAB)
            .then_some(PRIMARY_TAB)
            .or_else(|| self.entries.keys().copied().min_by_key(|id| id.0));
        self.active = next_tab;
        next_tab.and_then(|id| {
            self.entries
                .get(&id)
                .and_then(|entry| entry.pages.last().map(|(_, page)| page.clone()))
        })
    }
}

impl Current {
    fn tabs(&self) -> MutexGuard<'_, Tabs> {
        self.tabs.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn notify_page_updates(&self) {
        self.page_updates.send_modify(|version| *version += 1);
    }

    fn set_active_page(&self, next: Option<Page>) -> bool {
        let changed = self.page.borrow().as_ref().map(|page| &page.session)
            != next.as_ref().map(|page| &page.session);
        if changed {
            self.page.send_replace(next);
        }
        changed
    }

    async fn create_tab(&self, cdp: &Cdp, tab_id: TabId) -> Result<Page, DisplayError> {
        let (reply, created) = oneshot::channel();
        self.tabs().pending_create = Some(PendingCreate { tab: tab_id, reply });
        let result = cdp
            .call::<Value>(None, "Target.createTarget", json!({ "url": "about:blank" }))
            .await;
        if let Err(error) = result {
            self.tabs().pending_create = None;
            return Err(error);
        }
        match tokio::time::timeout(CREATE_TAB_TIMEOUT, created).await {
            Ok(Ok(page)) => Ok(page),
            Ok(Err(_)) => {
                self.tabs().pending_create = None;
                Err(DisplayError::Failed(
                    "browser closed before creating tab".to_owned(),
                ))
            }
            Err(_) => {
                self.tabs().pending_create = None;
                Err(DisplayError::Failed(format!(
                    "new browser tab did not attach in {}s",
                    CREATE_TAB_TIMEOUT.as_secs()
                )))
            }
        }
    }

    async fn activate_tab(&self, tab_id: TabId, page: &Page) -> Result<(), DisplayError> {
        self.tabs().active = Some(tab_id);
        let size = *self.size.borrow();
        show(page, size).await?;
        self.set_active_page(Some(page.clone()));
        self.notify_page_updates();
        Ok(())
    }

    async fn close_tab(&self, cdp: &Cdp, tab: TabId) -> Result<bool, DisplayError> {
        let (targets, next_page, closed_last) = {
            let mut tabs = self.tabs();
            let Some(entry) = tabs.entries.remove(&tab) else {
                return Ok(false);
            };
            let targets: Vec<String> = entry.pages.into_iter().map(|(id, _)| id).collect();
            for target_id in &targets {
                tabs.target_to_tab.remove(target_id);
                tabs.target_info.remove(target_id);
            }
            let closed_last = tabs.entries.is_empty();
            let next_page = if tabs.active == Some(tab) {
                tabs.fallback_active()
            } else {
                None
            };
            (targets, next_page, closed_last)
        };
        if let Some(page) = &next_page {
            self.set_active_page(Some(page.clone()));
            let size = *self.size.borrow();
            let _ = show(page, size).await;
        } else if closed_last {
            self.set_active_page(None);
        }
        self.notify_page_updates();
        for target_id in targets {
            let _ = cdp
                .call::<Value>(None, "Target.closeTarget", json!({ "targetId": target_id }))
                .await;
        }
        Ok(closed_last)
    }

    fn top_page_of(&self, tab: TabId) -> Option<Page> {
        self.tabs()
            .entries
            .get(&tab)
            .and_then(|entry| entry.pages.last().map(|(_, page)| page.clone()))
    }

    fn page_info(&self, tab: Option<TabId>) -> PageInfo {
        let tabs = self.tabs();
        let entry = match tab {
            Some(id) => tabs.entries.get(&id),
            None => tabs
                .entries
                .get(&PRIMARY_TAB)
                .or_else(|| tabs.active.and_then(|id| tabs.entries.get(&id))),
        };
        entry
            .and_then(|entry| entry.pages.last())
            .and_then(|(target_id, _)| tabs.target_info.get(target_id))
            .cloned()
            .unwrap_or_default()
    }
}

impl Stack {
    pub fn adoptable_number(&self) -> Option<u32> {
        None
    }

    pub fn surface(&self) -> Surface {
        Surface::Chrome {
            pid: self.current.pid.load(Ordering::Relaxed),
        }
    }

    pub fn page_info(&self, tab: Option<TabId>) -> PageInfo {
        self.current.page_info(tab)
    }

    pub fn subscribe_page_info(&self) -> watch::Receiver<u64> {
        self.current.page_updates.subscribe()
    }

    pub async fn perform(&self, action: Action) -> Result<ActionOutput, DisplayError> {
        let page = self.running_page(PRIMARY_TAB).await?;
        page_input::perform(&page, &self.pointer, action, self.current_size()).await
    }

    pub async fn owner_input(
        &self,
        owner_input: OwnerInput,
        pressed: Pressed,
    ) -> Result<Pressed, DisplayError> {
        let current = self.current.page.borrow().clone();
        let page = match current {
            Some(page) => page,
            None => self.running_page(PRIMARY_TAB).await?,
        };
        page_input::owner(
            &page,
            &self.pointer,
            owner_input,
            pressed,
            self.current_size(),
        )
        .await
    }

    pub async fn release_all(&self, pressed: Pressed) -> Result<(), DisplayError> {
        let page = self.current.page.borrow().clone();
        match page {
            Some(page) => page_input::release_all(&page, &self.pointer, pressed).await,
            None => Ok(()),
        }
    }

    pub fn devtools_page(&self) -> Result<Page, DisplayError> {
        self.current.page.borrow().clone().ok_or_else(|| {
            DisplayError::Unavailable("the browser is not open; call browser_open first".to_owned())
        })
    }

    pub async fn has_browser(&self) -> Result<bool, DisplayError> {
        Ok(self.instance.lock().await.is_some())
    }

    pub async fn size(&self) -> Result<(u16, u16), DisplayError> {
        Ok(self.current_size())
    }

    pub async fn resize(&self, width: u16, height: u16) -> Result<(), DisplayError> {
        self.current.size.send_replace((width, height));
        let page = self.current.page.borrow().clone();
        match page {
            Some(page) => show(&page, (width, height)).await,
            None => Ok(()),
        }
    }

    pub fn watch_browser_closes(
        &self,
        _all_closed: mpsc::UnboundedSender<()>,
    ) -> Result<(), DisplayError> {
        Ok(())
    }

    pub async fn select_tab(&self, tab: Option<TabId>) -> Result<(), DisplayError> {
        let tab_id = tab.unwrap_or(PRIMARY_TAB);
        let Some(page) = self.current.top_page_of(tab_id) else {
            return Ok(());
        };
        self.current.activate_tab(tab_id, &page).await
    }

    pub async fn open_browser(
        &self,
        profile_dir: &Path,
        tab: Option<TabId>,
        url: &str,
    ) -> Result<(), DisplayError> {
        let tab_id = tab.unwrap_or(PRIMARY_TAB);
        let page = self.ensure_tab(profile_dir, tab_id).await?;
        self.current.activate_tab(tab_id, &page).await?;
        navigate_page(&page, url, &self.log).await
    }

    pub async fn open_browser_tab(
        &self,
        profile_dir: &Path,
        tab: Option<TabId>,
        url: &str,
    ) -> Result<(), DisplayError> {
        let tab_id = tab.unwrap_or(PRIMARY_TAB);
        let mut instance = self.instance.lock().await;
        if instance.is_none() {
            let started = self.launch(profile_dir, tab_id).await?;
            *instance = Some(started);
            drop(instance);
            let page = self.tab_page(tab_id)?;
            return navigate_page(&page, url, &self.log).await;
        }
        if let Some(page) = self.current.top_page_of(tab_id) {
            drop(instance);
            return self.current.activate_tab(tab_id, &page).await;
        }
        let cdp = instance
            .as_ref()
            .ok_or_else(|| DisplayError::Failed("the browser is not running".to_owned()))?
            .cdp
            .clone();
        let page = self.current.create_tab(&cdp, tab_id).await?;
        drop(instance);
        self.current.activate_tab(tab_id, &page).await?;
        navigate_page(&page, url, &self.log).await
    }

    pub async fn close_tab(&self, tab: TabId) -> Result<bool, DisplayError> {
        let cdp = self
            .instance
            .lock()
            .await
            .as_ref()
            .map(|instance| instance.cdp.clone());
        let Some(cdp) = cdp else {
            return Ok(false);
        };
        self.current.close_tab(&cdp, tab).await
    }

    pub async fn tab_host(&self) -> Result<HostTabs, DisplayError> {
        let cdp = self
            .instance
            .lock()
            .await
            .as_ref()
            .map(|instance| instance.cdp.clone())
            .ok_or_else(|| {
                DisplayError::Unavailable(
                    "the browser is not open; call browser_open first".to_owned(),
                )
            })?;
        Ok(HostTabs {
            current: self.current.clone(),
            cdp,
        })
    }

    pub fn launch_app(&self, app: &App) -> Result<(), DisplayError> {
        Err(DisplayError::UnknownApp(app.id.clone()))
    }

    pub fn gone(&self) -> Option<impl Future<Output = ()> + Send + 'static> {
        let mut gone = self.current.gone.subscribe();
        Some(async move {
            let _ = gone.wait_for(|is_gone| *is_gone).await;
        })
    }

    pub fn capture(&self, _run: &str) -> Result<Capture, DisplayError> {
        let mut command = Command::new(tools::require(FFMPEG)?);
        let size = self.current_size();
        command
            .args(CAPTURE)
            .args(["-video_size", &format!("{}x{}", size.0, size.1)])
            .args(["-i", "pipe:0"]);
        let pages = self.current.page.subscribe();
        let feed: Feed = Box::new(move |stdin| {
            tokio::spawn(async move {
                if let Err(error) = screencast(pages, stdin, size).await {
                    eprintln!("browser frames not fed to the encoder: {error}");
                }
            })
        });
        Ok(Capture {
            command,
            feed: Some(feed),
        })
    }

    pub async fn teardown(&self) -> Result<(), DisplayError> {
        self.current.id.store(0, Ordering::Relaxed);
        self.current.page.send_replace(None);
        *self.current.tabs() = Tabs::default();
        if let Some(instance) = self.instance.lock().await.take() {
            instance.close().await;
        }
        Ok(())
    }

    fn current_size(&self) -> (u16, u16) {
        *self.current.size.borrow()
    }

    async fn running_page(&self, tab_id: TabId) -> Result<Page, DisplayError> {
        let mut instance = self.instance.lock().await;
        if instance.is_none() {
            *instance = Some(self.launch(&self.default_profile, tab_id).await?);
        }
        drop(instance);
        self.current
            .top_page_of(tab_id)
            .or_else(|| self.current.page.borrow().clone())
            .ok_or_else(|| DisplayError::Failed("the browser has no page".to_owned()))
    }

    async fn ensure_tab(&self, profile: &Path, tab_id: TabId) -> Result<Page, DisplayError> {
        let mut instance = self.instance.lock().await;
        if instance
            .as_ref()
            .is_none_or(|running| running.profile != profile)
        {
            let started = self.launch(profile, tab_id).await?;
            if let Some(previous) = instance.replace(started) {
                previous.close().await;
            }
            drop(instance);
            return self.tab_page(tab_id);
        }
        if let Some(page) = self.current.top_page_of(tab_id) {
            return Ok(page);
        }
        let cdp = instance
            .as_ref()
            .ok_or_else(|| DisplayError::Failed("the browser is not running".to_owned()))?
            .cdp
            .clone();
        self.current.create_tab(&cdp, tab_id).await
    }

    fn tab_page(&self, tab_id: TabId) -> Result<Page, DisplayError> {
        self.current
            .top_page_of(tab_id)
            .ok_or_else(|| DisplayError::Failed("the browser has no page".to_owned()))
    }

    async fn launch(&self, profile: &Path, initial_tab: TabId) -> Result<Instance, DisplayError> {
        files::create_private_dir(profile)?;
        let (from_chrome, chrome_writes) = std::io::pipe().map_err(pipe_failed)?;
        let (chrome_reads, to_chrome) = std::io::pipe().map_err(pipe_failed)?;
        let log = append(&self.log)?;
        let mut command = Command::new("/bin/sh");
        command
            .arg("-c")
            .arg(PIPE_FDS)
            .arg(&self.program)
            .args(FLAGS)
            .arg(format!("--user-data-dir={}", profile.display()));
        if let Some(ua) = &self.launch_user_agent {
            command.arg(format!("--user-agent={ua}"));
        }
        let mut child = command
            .arg("about:blank")
            .stdin(Stdio::from(chrome_reads))
            .stdout(Stdio::from(chrome_writes))
            .stderr(log)
            .spawn()
            .map_err(|error| DisplayError::ChromeFailed(format!("cannot start: {error}")))?;
        let pid = child.id().unwrap_or(0);
        let cdp = Cdp::start(to_chrome, from_chrome)?;
        let id = self.current.next_id.fetch_add(1, Ordering::Relaxed);
        let (exited_tx, exited) = watch::channel(false);
        let (kill, killed) = oneshot::channel::<()>();
        let current = self.current.clone();
        tokio::spawn(async move {
            tokio::select! {
                _ = child.wait() => {}
                _ = killed => {
                    if let Err(error) = child.kill().await {
                        eprintln!("browser {pid} not killed: {error}");
                    }
                }
            }
            exited_tx.send_replace(true);
            if current.id.load(Ordering::Relaxed) == id {
                current.gone.send_replace(true);
            }
        });
        let instance = Instance {
            profile: profile.to_path_buf(),
            cdp: cdp.clone(),
            exited,
            kill: Some(kill),
        };
        let first = match first_page(&cdp, &self.platform_version, &self.log).await {
            Ok((target, page, identity)) => {
                *self
                    .current
                    .identity
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner) = Some(identity);
                show(&page, self.current_size())
                    .await
                    .map(|()| (target, page))
            }
            Err(error) => Err(error),
        };
        let (target, page) = match first {
            Ok(first) => first,
            Err(error) => {
                instance.close().await;
                return Err(DisplayError::ChromeFailed(format!(
                    "{error}: {}",
                    files::log_tail(&self.log)
                )));
            }
        };
        {
            let mut tabs = self.current.tabs();
            *tabs = Tabs::default();
            tabs.target_info
                .insert(target.id.clone(), page_info_from_target(&target));
            tabs.target_to_tab.insert(target.id.clone(), initial_tab);
            tabs.entries.insert(
                initial_tab,
                TabEntry {
                    pages: vec![(target.id, page.clone())],
                },
            );
            tabs.active = Some(initial_tab);
        }
        self.current.id.store(id, Ordering::Relaxed);
        self.current.pid.store(pid, Ordering::Relaxed);
        self.current.page.send_replace(Some(page));
        self.current.notify_page_updates();
        tokio::spawn(follow_pages(
            cdp,
            id,
            self.current.clone(),
            self.log.clone(),
        ));
        Ok(instance)
    }
}

impl Instance {
    async fn close(mut self) {
        let _ = self
            .cdp
            .call::<Value>(None, "Browser.close", json!({}))
            .await;
        let mut exited = self.exited.clone();
        let quit = tokio::time::timeout(EXIT_GRACE, exited.wait_for(|has_exited| *has_exited));
        if quit.await.is_ok() {
            return;
        }
        if let Some(kill) = self.kill.take() {
            let _ = kill.send(());
        }
        let _ = self.exited.wait_for(|has_exited| *has_exited).await;
    }
}

async fn navigate_page(page: &Page, url: &str, log: &Path) -> Result<(), DisplayError> {
    let mut events = page.cdp.events();
    let navigated: Navigated = page
        .cdp
        .call(Some(&page.session), "Page.navigate", json!({ "url": url }))
        .await?;
    if let Some(error) = navigated.error {
        return Err(DisplayError::Failed(format!("cannot open {url}: {error}")));
    }
    let committed = async {
        loop {
            match events.recv().await {
                Ok(event) if is_main_frame_commit(&event, &page.session) => return,
                Ok(_) | Err(RecvError::Lagged(_)) => {}
                Err(RecvError::Closed) => return,
            }
        }
    };
    if tokio::time::timeout(COMMIT_TIMEOUT, committed)
        .await
        .is_err()
    {
        log_line(log, &format!("{url} did not commit in time"));
    }
    Ok(())
}

fn normalize_page_info(raw_title: &str, raw_url: &str) -> PageInfo {
    let title_input = if !raw_url.is_empty() && raw_title == raw_url {
        ""
    } else {
        raw_title
    };
    PageInfo {
        title: clean_page_title(title_input),
        url: (!raw_url.is_empty()).then(|| raw_url.to_owned()),
    }
}

fn page_info_from_target(info: &TargetInfo) -> PageInfo {
    normalize_page_info(&info.title, &info.url)
}

fn merge_page_info(tabs: &mut Tabs, target_id: String, next: PageInfo) -> bool {
    let entry = tabs.target_info.entry(target_id).or_default();
    let title = if next.title.is_empty() && entry.url == next.url {
        entry.title.clone()
    } else {
        next.title
    };
    let merged = PageInfo {
        title,
        url: next.url.or_else(|| entry.url.clone()),
    };
    if *entry == merged {
        return false;
    }
    *entry = merged;
    true
}

impl BrowserIdentity {
    async fn fetch(cdp: &Cdp, platform_version: &str) -> Result<Self, DisplayError> {
        let version: BrowserVersion = cdp.call(None, "Browser.getVersion", json!({})).await?;
        let full_version = version
            .product
            .strip_prefix("Chrome/")
            .or_else(|| version.product.strip_prefix("HeadlessChrome/"))
            .unwrap_or(&version.product)
            .to_owned();
        let major_num = full_version
            .split('.')
            .next()
            .and_then(|part| part.parse::<usize>().ok())
            .unwrap_or(130);
        let major_version = major_num.to_string();
        let (grease_brand, grease_version) = grease_brand(major_num);
        let user_agent = version.user_agent.replace("HeadlessChrome/", "Chrome/");
        Ok(Self {
            user_agent,
            full_version,
            major_version,
            grease_brand,
            grease_version,
            platform_version: platform_version.to_owned(),
            architecture: if cfg!(target_arch = "aarch64") {
                "arm"
            } else {
                "x86"
            },
        })
    }

    fn override_params(&self) -> Value {
        json!({
            "userAgent": self.user_agent,
            "acceptLanguage": "en-US,en",
            "userAgentMetadata": {
                "brands": [
                    { "brand": "Chromium", "version": self.major_version },
                    { "brand": self.grease_brand, "version": self.grease_version },
                    { "brand": "Google Chrome", "version": self.major_version },
                ],
                "fullVersionList": [
                    { "brand": "Chromium", "version": self.full_version },
                    { "brand": self.grease_brand, "version": format!("{}.0.0.0", self.grease_version) },
                    { "brand": "Google Chrome", "version": self.full_version },
                ],
                "platform": "macOS",
                "platformVersion": self.platform_version,
                "architecture": self.architecture,
                "model": "",
                "mobile": false,
                "bitness": "64",
                "wow64": false,
            }
        })
    }
}

fn grease_brand(major: usize) -> (String, String) {
    const CHARS: [char; 11] = [' ', '(', ':', '-', '.', '/', ')', ';', '=', '?', '_'];
    const VERSIONS: [&str; 3] = ["8", "99", "24"];
    let c1 = CHARS[major % CHARS.len()];
    let c2 = CHARS[(major + 1) % CHARS.len()];
    (
        format!("Not{c1}A{c2}Brand"),
        VERSIONS[major % VERSIONS.len()].to_owned(),
    )
}

fn chrome_user_agent(program: &Path) -> Option<String> {
    let output = std::process::Command::new(program)
        .arg("--version")
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let major = stdout
        .split_whitespace()
        .find_map(|token| token.split('.').next()?.parse::<u32>().ok())?;
    Some(format!(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{major}.0.0.0 Safari/537.36"
    ))
}

fn macos_platform_version() -> String {
    let Ok(output) = std::process::Command::new("sw_vers")
        .arg("-productVersion")
        .output()
    else {
        return "15.0.0".to_owned();
    };
    if !output.status.success() {
        return "15.0.0".to_owned();
    }
    let raw = String::from_utf8_lossy(&output.stdout);
    let mut parts = raw.trim().split('.').filter(|p| !p.is_empty());
    let major = parts.next().unwrap_or("15");
    let minor = parts.next().unwrap_or("0");
    let patch = parts.next().unwrap_or("0");
    format!("{major}.{minor}.{patch}")
}

async fn configure_page(
    page: &Page,
    identity: Option<&BrowserIdentity>,
) -> Result<(), DisplayError> {
    let page_enable = page.send("Page.enable", json!({}));
    match identity {
        Some(identity) => {
            let set_ua = page.send("Emulation.setUserAgentOverride", identity.override_params());
            let (enable_res, ua_res) = tokio::join!(page_enable, set_ua);
            enable_res?;
            ua_res
        }
        None => page_enable.await,
    }
}

async fn refresh_page_title(cdp: Cdp, session: String, target_id: String, current: Arc<Current>) {
    let Ok(history) = cdp
        .call::<NavigationHistory>(Some(&session), "Page.getNavigationHistory", json!({}))
        .await
    else {
        return;
    };
    let Some(entry) = history.entries.get(history.current_index) else {
        return;
    };
    let next = normalize_page_info(&entry.title, &entry.url);
    let changed = {
        let mut tabs = current.tabs();
        if !tabs.target_to_tab.contains_key(&target_id) {
            return;
        }
        merge_page_info(&mut tabs, target_id, next)
    };
    if changed {
        current.notify_page_updates();
    }
}

async fn sync_target_titles(cdp: Cdp, current: Arc<Current>, in_flight: Arc<AtomicBool>) {
    if let Ok(targets) = cdp
        .call::<Targets>(None, "Target.getTargets", json!({}))
        .await
    {
        let changed = {
            let mut tabs = current.tabs();
            let mut changed = false;
            for info in targets.infos {
                if info.kind == "page" && tabs.target_to_tab.contains_key(&info.id) {
                    let next = page_info_from_target(&info);
                    changed |= merge_page_info(&mut tabs, info.id, next);
                }
            }
            changed
        };
        if changed {
            current.notify_page_updates();
        }
    }
    in_flight.store(false, Ordering::Release);
}

fn chrome() -> Result<PathBuf, DisplayError> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    [Some(PathBuf::from("/")), home]
        .into_iter()
        .flatten()
        .map(|root| root.join(CHROME_APP))
        .find(|candidate| candidate.is_file())
        .ok_or_else(|| {
            DisplayError::Unavailable(format!("Google Chrome not found in /{CHROME_APP}"))
        })
}

fn pipe_failed(error: std::io::Error) -> DisplayError {
    DisplayError::ChromeFailed(format!("cannot create the DevTools pipe: {error}"))
}

fn append(path: &Path) -> Result<File, DisplayError> {
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|error| failed(path, error))
}

async fn first_page(
    cdp: &Cdp,
    platform_version: &str,
    log: &Path,
) -> Result<(TargetInfo, Page, BrowserIdentity), DisplayError> {
    let identity = BrowserIdentity::fetch(cdp, platform_version).await?;
    let targets: Targets = cdp.call(None, "Target.getTargets", json!({})).await?;
    let target = targets
        .infos
        .into_iter()
        .find(|info| info.kind == "page")
        .ok_or_else(|| DisplayError::Failed("the browser opened no page".to_owned()))?;
    let attached: Attached = cdp
        .call(
            None,
            "Target.attachToTarget",
            json!({ "targetId": target.id, "flatten": true }),
        )
        .await?;
    let page = Page {
        cdp: cdp.clone(),
        session: attached.session,
        target_id: target.id.clone(),
    };
    configure_page(&page, Some(&identity)).await?;
    cdp.call::<Value>(
        None,
        "Target.setAutoAttach",
        json!({ "autoAttach": true, "waitForDebuggerOnStart": true, "flatten": true }),
    )
    .await?;
    if let Err(error) = cdp
        .call::<Value>(
            None,
            "Target.setDiscoverTargets",
            json!({ "discover": true }),
        )
        .await
    {
        log_line(log, &format!("target discovery not enabled: {error}"));
    }
    Ok((target, page, identity))
}

async fn follow_pages(cdp: Cdp, id: u64, current: Arc<Current>, log: PathBuf) {
    let mut events = cdp.events();
    let mut sync = tokio::time::interval(TITLE_SYNC_INTERVAL);
    sync.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let syncing = Arc::new(AtomicBool::new(false));
    loop {
        let event = tokio::select! {
            _ = sync.tick() => {
                if current.id.load(Ordering::Relaxed) != id {
                    return;
                }
                if syncing
                    .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                    .is_ok()
                {
                    tokio::spawn(sync_target_titles(
                        cdp.clone(),
                        current.clone(),
                        syncing.clone(),
                    ));
                }
                continue;
            }
            received = events.recv() => match received {
                Ok(event) => event,
                Err(RecvError::Lagged(_)) => continue,
                Err(RecvError::Closed) => return,
            },
        };
        if current.id.load(Ordering::Relaxed) != id {
            return;
        }
        match event.method.as_str() {
            "Target.attachedToTarget" => {
                handle_attached(&cdp, &event, &current, &log);
            }
            "Target.targetInfoChanged" => {
                handle_info_changed(&event, &current);
            }
            "Target.targetDestroyed" => {
                handle_destroyed(&event, &current, &log);
            }
            "Page.frameNavigated"
            | "Page.domContentEventFired"
            | "Page.loadEventFired"
            | "Page.frameStoppedLoading"
            | "Page.navigatedWithinDocument" => {
                if let Some(session) = event.session.clone()
                    && let Some(target_id) = session_target_id(&current, &session)
                {
                    tokio::spawn(refresh_page_title(
                        cdp.clone(),
                        session,
                        target_id,
                        current.clone(),
                    ));
                }
            }
            "Page.javascriptDialogOpening" => accept_dialog(&cdp, &event, &log),
            _ => {}
        }
    }
}

fn session_target_id(current: &Arc<Current>, session: &str) -> Option<String> {
    let tabs = current.tabs();
    tabs.entries.values().find_map(|entry| {
        entry
            .pages
            .iter()
            .find(|(_, page)| page.session == session)
            .map(|(id, _)| id.clone())
    })
}

fn handle_attached(cdp: &Cdp, event: &Event, current: &Arc<Current>, log: &Path) {
    let Some(session) = event.params["sessionId"].as_str().map(str::to_owned) else {
        return;
    };
    let Ok(info) = serde_json::from_value::<TargetInfo>(event.params["targetInfo"].clone()) else {
        return;
    };
    let page = Page {
        cdp: cdp.clone(),
        session,
        target_id: info.id.clone(),
    };
    let is_waiting = event.params["waitingForDebugger"].as_bool() == Some(true);
    let identity = current
        .identity
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone();
    let mut tabs = current.tabs();
    let is_new_page = info.kind == "page" && !tabs.target_to_tab.contains_key(&info.id);
    if !is_new_page {
        drop(tabs);
        tokio::spawn(start_attached(
            page,
            false,
            is_waiting,
            identity,
            log.to_path_buf(),
            None,
        ));
        return;
    }
    log_line(log, &format!("page {} attached", info.id));
    tabs.target_info
        .insert(info.id.clone(), page_info_from_target(&info));
    if let Some(pending) = tabs.pending_create.take() {
        tabs.target_to_tab.insert(info.id.clone(), pending.tab);
        tabs.entries.insert(
            pending.tab,
            TabEntry {
                pages: vec![(info.id, page.clone())],
            },
        );
        drop(tabs);
        current.notify_page_updates();
        tokio::spawn(start_attached(
            page,
            true,
            is_waiting,
            identity,
            log.to_path_buf(),
            Some(pending.reply),
        ));
        return;
    }
    let owner_tab = tabs.active.unwrap_or(PRIMARY_TAB);
    tabs.target_to_tab.insert(info.id.clone(), owner_tab);
    tabs.entries
        .entry(owner_tab)
        .or_insert_with(|| TabEntry { pages: Vec::new() })
        .pages
        .push((info.id, page.clone()));
    let should_show = tabs.active == Some(owner_tab);
    drop(tabs);
    tokio::spawn(start_attached(
        page.clone(),
        true,
        is_waiting,
        identity,
        log.to_path_buf(),
        None,
    ));
    current.notify_page_updates();
    if should_show && current.set_active_page(Some(page.clone())) {
        let size = *current.size.borrow();
        let log = log.to_path_buf();
        tokio::spawn(async move {
            if let Err(error) = show(&page, size).await {
                log_line(&log, &format!("page not shown: {error}"));
            }
        });
    }
}

fn handle_info_changed(event: &Event, current: &Arc<Current>) {
    let Ok(info) = serde_json::from_value::<TargetInfo>(event.params["targetInfo"].clone()) else {
        return;
    };
    if info.kind != "page" {
        return;
    }
    let next = page_info_from_target(&info);
    let changed = {
        let mut tabs = current.tabs();
        merge_page_info(&mut tabs, info.id, next)
    };
    if changed {
        current.notify_page_updates();
    }
}

fn handle_destroyed(event: &Event, current: &Arc<Current>, log: &Path) {
    let destroyed = event.params["targetId"].as_str().unwrap_or_default();
    let mut tabs = current.tabs();
    tabs.target_info.remove(destroyed);
    let Some(tab_id) = tabs.target_to_tab.remove(destroyed) else {
        return;
    };
    let mut next_top = None;
    if let Some(entry) = tabs.entries.get_mut(&tab_id) {
        entry.pages.retain(|(target, _)| target != destroyed);
        if entry.pages.is_empty() {
            tabs.entries.remove(&tab_id);
        }
    }
    if tabs.active == Some(tab_id) {
        if let Some(top) = tabs
            .entries
            .get(&tab_id)
            .and_then(|entry| entry.pages.last().map(|(_, page)| page.clone()))
        {
            next_top = Some(top);
        } else {
            next_top = tabs.fallback_active();
        }
    }
    drop(tabs);
    current.notify_page_updates();
    if let Some(top) = next_top
        && current.set_active_page(Some(top.clone()))
    {
        let size = *current.size.borrow();
        let log = log.to_path_buf();
        tokio::spawn(async move {
            if let Err(error) = show(&top, size).await {
                log_line(&log, &format!("page not shown: {error}"));
            }
        });
    }
}

async fn start_attached(
    page: Page,
    is_new_page: bool,
    is_waiting: bool,
    identity: Option<BrowserIdentity>,
    log: PathBuf,
    reply: Option<oneshot::Sender<Page>>,
) {
    let started = async {
        match (is_new_page, is_waiting) {
            (true, true) => {
                let (cfg_res, resume_res) = tokio::join!(
                    configure_page(&page, identity.as_ref()),
                    page.send("Runtime.runIfWaitingForDebugger", json!({})),
                );
                cfg_res?;
                resume_res?;
            }
            (true, false) => configure_page(&page, identity.as_ref()).await?,
            (false, true) => {
                page.send("Runtime.runIfWaitingForDebugger", json!({}))
                    .await?;
            }
            (false, false) => {}
        }
        if !is_new_page {
            page.cdp
                .call::<Value>(
                    None,
                    "Target.detachFromTarget",
                    json!({ "sessionId": page.session }),
                )
                .await?;
        }
        Ok::<(), DisplayError>(())
    };
    if let Err(error) = started.await {
        log_line(&log, &format!("target not started: {error}"));
    }
    if let Some(reply) = reply {
        let _ = reply.send(page);
    }
}

fn screen_size(width: u16, height: u16) -> (u16, u16) {
    const PRESETS: [(u16, u16); 3] = [(1440, 900), (1920, 1080), (2560, 1600)];
    let needed_height = height.saturating_add(WINDOW_CHROME_HEIGHT);
    PRESETS
        .into_iter()
        .find(|&(screen_w, screen_h)| screen_w >= width && screen_h >= needed_height)
        .unwrap_or((width, needed_height))
}

async fn show(page: &Page, (width, height): (u16, u16)) -> Result<(), DisplayError> {
    let (screen_width, screen_height) = screen_size(width, height);
    let target_width = i64::from(width);
    let target_height = i64::from(height.saturating_add(WINDOW_CHROME_HEIGHT));
    if let Ok(window) = page
        .cdp
        .call::<WindowForTarget>(
            None,
            "Browser.getWindowForTarget",
            json!({ "targetId": page.target_id }),
        )
        .await
        && (window.bounds.width != target_width || window.bounds.height != target_height)
    {
        let _ = page
            .cdp
            .call::<Value>(
                None,
                "Browser.setWindowBounds",
                json!({
                    "windowId": window.window_id,
                    "bounds": {
                        "width": target_width,
                        "height": target_height,
                    }
                }),
            )
            .await;
    }
    page.send(
        "Emulation.setDeviceMetricsOverride",
        json!({
            "width": width,
            "height": height,
            "deviceScaleFactor": 1,
            "mobile": false,
            "screenWidth": screen_width,
            "screenHeight": screen_height,
        }),
    )
    .await?;
    page.send("Page.bringToFront", json!({})).await
}

fn accept_dialog(cdp: &Cdp, event: &Event, log: &Path) {
    let Some(session) = event.session.clone() else {
        return;
    };
    let kind = event.params["type"].as_str().unwrap_or("dialog").to_owned();
    let message = event.params["message"]
        .as_str()
        .unwrap_or_default()
        .to_owned();
    let prompt = event.params["defaultPrompt"]
        .as_str()
        .unwrap_or_default()
        .to_owned();
    log_line(log, &format!("accepted {kind}: {message}"));
    let cdp = cdp.clone();
    tokio::spawn(async move {
        let accepted = cdp
            .call::<Value>(
                Some(&session),
                "Page.handleJavaScriptDialog",
                json!({ "accept": true, "promptText": prompt }),
            )
            .await;
        if let Err(error) = accepted {
            eprintln!("browser dialog not accepted: {error}");
        }
    });
}

fn is_main_frame_commit(event: &Event, session: &str) -> bool {
    event.method == "Page.frameNavigated"
        && event.session.as_deref() == Some(session)
        && event.params["frame"].get("parentId").is_none()
}

fn log_line(log: &Path, line: &str) {
    if let Err(error) = append(log)
        .and_then(|mut file| writeln!(file, "{line}").map_err(|error| failed(log, error)))
    {
        eprintln!("{line} (not logged: {error})");
    }
}

async fn screencast(
    mut pages: watch::Receiver<Option<Page>>,
    mut stdin: ChildStdin,
    size: (u16, u16),
) -> Result<(), DisplayError> {
    loop {
        let Some(page) = pages.borrow_and_update().clone() else {
            if pages.changed().await.is_err() {
                return Ok(());
            }
            continue;
        };
        let mut events = page.cdp.events();
        let started = async {
            page.send("Page.bringToFront", json!({})).await?;
            let _ = page.send("Page.stopScreencast", json!({})).await;
            page.send(
                "Page.startScreencast",
                json!({ "format": "png", "maxWidth": size.0, "maxHeight": size.1 }),
            )
            .await
        }
        .await;
        if let Err(error) = started {
            if error.to_string().contains("Not attached to an active page") {
                tokio::select! {
                    changed = pages.changed() => {
                        if changed.is_err() {
                            return Ok(());
                        }
                    }
                    () = tokio::time::sleep(Duration::from_millis(100)) => {}
                }
                continue;
            }
            return Err(error);
        }
        loop {
            let event = tokio::select! {
                changed = pages.changed() => {
                    let _ = page.send("Page.stopScreencast", json!({})).await;
                    if changed.is_err() {
                        return Ok(());
                    }
                    break;
                }
                event = events.recv() => event,
            };
            let event = match event {
                Ok(event) => event,
                Err(RecvError::Lagged(_)) => break,
                Err(RecvError::Closed) => {
                    if pages.changed().await.is_err() {
                        return Ok(());
                    }
                    break;
                }
            };
            if event.method != "Page.screencastFrame"
                || event.session.as_deref() != Some(&page.session)
            {
                continue;
            }
            page.send(
                "Page.screencastFrameAck",
                json!({ "sessionId": event.params["sessionId"] }),
            )
            .await?;
            let data = event.params["data"].as_str().unwrap_or_default().to_owned();
            let pixels = tokio::task::spawn_blocking(move || rgb(&data, size))
                .await
                .map_err(|error| DisplayError::Failed(format!("frame decode task: {error}")))?;
            match pixels {
                Ok(pixels) => {
                    if stdin.write_all(&pixels).await.is_err() {
                        return Ok(());
                    }
                }
                Err(error) => eprintln!("browser frame skipped: {error}"),
            }
        }
    }
}

fn rgb(data: &str, (width, height): (u16, u16)) -> Result<Vec<u8>, DisplayError> {
    let bad = |error: String| DisplayError::Failed(format!("browser frame: {error}"));
    let png = STANDARD
        .decode(data)
        .map_err(|error| bad(error.to_string()))?;
    let mut decoder = png::Decoder::new(Cursor::new(png));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder
        .read_info()
        .map_err(|error| bad(error.to_string()))?;
    let size = reader
        .output_buffer_size()
        .ok_or_else(|| bad("too large".to_owned()))?;
    let mut buffer = vec![0; size];
    let info = reader
        .next_frame(&mut buffer)
        .map_err(|error| bad(error.to_string()))?;
    if (info.width, info.height) != (u32::from(width), u32::from(height)) {
        return Err(bad(format!("{}x{}", info.width, info.height)));
    }
    buffer.truncate(info.buffer_size());
    match info.color_type {
        png::ColorType::Rgb => Ok(buffer),
        png::ColorType::Rgba => Ok(buffer
            .as_chunks::<4>()
            .0
            .iter()
            .flat_map(|[red, green, blue, _]| [*red, *green, *blue])
            .collect()),
        other => Err(bad(format!("color type {other:?}"))),
    }
}
