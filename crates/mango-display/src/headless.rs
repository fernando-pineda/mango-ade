use std::fs::{File, OpenOptions};
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use mango_protocol::session::SessionId;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::io::AsyncWriteExt;
use tokio::process::{ChildStdin, Command};
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::{Mutex, mpsc, oneshot, watch};

use crate::action::START_SIZE;
use crate::cdp::{Cdp, Event};
use crate::family::{
    Action, ActionOutput, App, Check, DisplayError, DoctorCheck, DoctorReport, OwnerInput, Surface,
    Target,
};
use crate::files::{self, failed};
use crate::page_input::{self, Page, Pointer};
use crate::state::Record;
use crate::tools::{self, FFMPEG};
use crate::video::{Capture, Feed};

pub use crate::page_input::Pressed;

const CHROME_APP: &str = "Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const APPS_LOG: &str = "apps.log";
const EXIT_GRACE: Duration = Duration::from_secs(10);
const COMMIT_TIMEOUT: Duration = Duration::from_secs(10);
const PIPE_FDS: &str = r#"exec "$0" "$@" 3<&0 4>&1 0</dev/null 1>&2"#;
const FLAGS: [&str; 16] = [
    "--headless=new",
    "--remote-debugging-pipe",
    "--use-mock-keychain",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-component-update",
    "--disable-background-networking",
    "--disable-sync",
    "--disable-default-apps",
    "--disable-features=Translate,OptimizationHints,MediaRouter,AutofillServerCommunication,CertificateTransparencyComponentUpdater",
    "--metrics-recording-only",
    "--no-pings",
    "--disable-gpu",
    "--hide-scrollbars",
    "--mute-audio",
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
    default_profile: PathBuf,
    log: PathBuf,
    instance: Mutex<Option<Instance>>,
    current: Arc<Current>,
    pointer: Pointer,
}

struct Current {
    id: AtomicU64,
    pid: AtomicU32,
    page: watch::Sender<Option<Page>>,
    size: watch::Sender<(u16, u16)>,
    gone: watch::Sender<bool>,
    next_id: AtomicU64,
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
        let stack = Stack {
            program,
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

    pub fn agent_running(&self, _pid: u32) -> Option<SessionId> {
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

impl Stack {
    pub fn adoptable_number(&self) -> Option<u32> {
        None
    }

    pub fn surface(&self) -> Surface {
        Surface::Chrome {
            pid: self.current.pid.load(Ordering::Relaxed),
        }
    }

    pub async fn perform(&self, action: Action) -> Result<ActionOutput, DisplayError> {
        let page = self.running_page().await?;
        page_input::perform(&page, &self.pointer, action, self.current_size()).await
    }

    pub async fn owner_input(
        &self,
        owner_input: OwnerInput,
        pressed: Pressed,
    ) -> Result<Pressed, DisplayError> {
        page_input::owner(
            &self.running_page().await?,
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

    pub async fn open_browser(&self, profile_dir: &Path, url: &str) -> Result<(), DisplayError> {
        let page = self.page_of(profile_dir).await?;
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
            log_line(&self.log, &format!("{url} did not commit in time"));
        }
        Ok(())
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
        if let Some(instance) = self.instance.lock().await.take() {
            instance.close().await;
        }
        Ok(())
    }

    fn current_size(&self) -> (u16, u16) {
        *self.current.size.borrow()
    }

    async fn running_page(&self) -> Result<Page, DisplayError> {
        let mut instance = self.instance.lock().await;
        if instance.is_none() {
            *instance = Some(self.launch(&self.default_profile).await?);
        }
        drop(instance);
        self.page()
    }

    async fn page_of(&self, profile: &Path) -> Result<Page, DisplayError> {
        let mut instance = self.instance.lock().await;
        if instance
            .as_ref()
            .is_none_or(|running| running.profile != profile)
        {
            let started = self.launch(profile).await?;
            if let Some(previous) = instance.replace(started) {
                previous.close().await;
            }
        }
        drop(instance);
        self.page()
    }

    fn page(&self) -> Result<Page, DisplayError> {
        self.current
            .page
            .borrow()
            .clone()
            .ok_or_else(|| DisplayError::Failed("the browser has no page".to_owned()))
    }

    async fn launch(&self, profile: &Path) -> Result<Instance, DisplayError> {
        files::create_private_dir(profile)?;
        let (from_chrome, chrome_writes) = std::io::pipe().map_err(pipe_failed)?;
        let (chrome_reads, to_chrome) = std::io::pipe().map_err(pipe_failed)?;
        let log = append(&self.log)?;
        let mut child = Command::new("/bin/sh")
            .arg("-c")
            .arg(PIPE_FDS)
            .arg(&self.program)
            .args(FLAGS)
            .arg(format!("--user-data-dir={}", profile.display()))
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
        let first = match first_page(&cdp, &self.log).await {
            Ok(page) => show(&page, self.current_size()).await.map(|()| page),
            Err(error) => Err(error),
        };
        let page = match first {
            Ok(page) => page,
            Err(error) => {
                instance.close().await;
                return Err(DisplayError::ChromeFailed(format!(
                    "{error}: {}",
                    files::log_tail(&self.log)
                )));
            }
        };
        self.current.id.store(id, Ordering::Relaxed);
        self.current.pid.store(pid, Ordering::Relaxed);
        self.current.page.send_replace(Some(page.clone()));
        tokio::spawn(follow_pages(
            cdp,
            page,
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

async fn first_page(cdp: &Cdp, log: &Path) -> Result<Page, DisplayError> {
    cdp.call::<Value>(
        None,
        "Target.setDiscoverTargets",
        json!({ "discover": true }),
    )
    .await?;
    let targets: Targets = cdp.call(None, "Target.getTargets", json!({})).await?;
    let target = targets
        .infos
        .into_iter()
        .find(|info| info.kind == "page")
        .ok_or_else(|| DisplayError::Failed("the browser opened no page".to_owned()))?;
    attach(cdp, &target.id, log).await
}

async fn attach(cdp: &Cdp, target: &str, log: &Path) -> Result<Page, DisplayError> {
    let attached: Attached = cdp
        .call(
            None,
            "Target.attachToTarget",
            json!({ "targetId": target, "flatten": true }),
        )
        .await?;
    let page = Page {
        cdp: cdp.clone(),
        session: attached.session,
    };
    page.send("Page.enable", json!({})).await?;
    log_line(log, &format!("page {target} attached"));
    Ok(page)
}

async fn follow_pages(cdp: Cdp, first: Page, id: u64, current: Arc<Current>, log: PathBuf) {
    let mut events = cdp.events();
    let mut pages: Vec<(String, Page)> = Vec::new();
    if let Some(target) = target_of(&cdp, &first).await {
        pages.push((target, first));
    }
    let auto_attach =
        json!({ "autoAttach": true, "waitForDebuggerOnStart": true, "flatten": true });
    if let Err(error) = cdp
        .call::<Value>(None, "Target.setAutoAttach", auto_attach)
        .await
    {
        log_line(&log, &format!("new pages are not followed: {error}"));
    }
    loop {
        let event = match events.recv().await {
            Ok(event) => event,
            Err(RecvError::Lagged(skipped)) => {
                log_line(&log, &format!("{skipped} browser events skipped"));
                continue;
            }
            Err(RecvError::Closed) => return,
        };
        match event.method.as_str() {
            "Target.attachedToTarget" => {
                let (Some(session), Ok(info)) = (
                    event.params["sessionId"].as_str(),
                    serde_json::from_value::<TargetInfo>(event.params["targetInfo"].clone()),
                ) else {
                    continue;
                };
                let page = Page {
                    cdp: cdp.clone(),
                    session: session.to_owned(),
                };
                let is_new_page =
                    info.kind == "page" && !pages.iter().any(|(target, _)| *target == info.id);
                let is_waiting = event.params["waitingForDebugger"].as_bool() == Some(true);
                tokio::spawn(start_attached(
                    page.clone(),
                    is_new_page,
                    is_waiting,
                    log.clone(),
                ));
                if !is_new_page {
                    continue;
                }
                log_line(&log, &format!("page {} attached", info.id));
                pages.push((info.id, page));
            }
            "Target.targetDestroyed" => {
                let destroyed = event.params["targetId"].as_str().unwrap_or_default();
                pages.retain(|(target, _)| target != destroyed);
            }
            "Page.javascriptDialogOpening" => accept_dialog(&cdp, &event, &log),
            _ => continue,
        }
        let Some((_, top)) = pages.last() else {
            continue;
        };
        let is_new_top =
            current.page.borrow().as_ref().map(|page| &page.session) != Some(&top.session);
        if current.id.load(Ordering::Relaxed) == id && is_new_top {
            let size = *current.size.borrow();
            let (top, log) = (top.clone(), log.clone());
            current.page.send_replace(Some(top.clone()));
            tokio::spawn(async move {
                if let Err(error) = show(&top, size).await {
                    log_line(&log, &format!("page not shown: {error}"));
                }
            });
        }
    }
}

async fn start_attached(page: Page, is_new_page: bool, is_waiting: bool, log: PathBuf) {
    let started = async {
        if is_new_page {
            page.send("Page.enable", json!({})).await?;
        }
        if is_waiting {
            page.send("Runtime.runIfWaitingForDebugger", json!({}))
                .await?;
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
}

async fn show(page: &Page, (width, height): (u16, u16)) -> Result<(), DisplayError> {
    page.send(
        "Emulation.setDeviceMetricsOverride",
        json!({ "width": width, "height": height, "deviceScaleFactor": 1, "mobile": false }),
    )
    .await?;
    page.send("Page.bringToFront", json!({})).await
}

async fn target_of(cdp: &Cdp, page: &Page) -> Option<String> {
    let info: Value = cdp
        .call(Some(&page.session), "Target.getTargetInfo", json!({}))
        .await
        .ok()?;
    info["targetInfo"]["targetId"].as_str().map(str::to_owned)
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
        page.send("Page.stopScreencast", json!({})).await?;
        page.send(
            "Page.startScreencast",
            json!({ "format": "png", "maxWidth": size.0, "maxHeight": size.1 }),
        )
        .await?;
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
