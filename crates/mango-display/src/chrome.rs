use std::collections::HashSet;
use std::fs::OpenOptions;
use std::path::{Path, PathBuf};
use std::time::Duration;

use tokio::sync::mpsc;
use tokio::time::Instant;
use x11rb::protocol::xproto::Window;

use crate::family::DisplayError;
use crate::files::{self, failed};
use crate::systemd::Slice;
use crate::tools::{self, CHROME};
use crate::x11::{Screen, SharedScreen, on_screen};
use crate::xauth;

const START_TIMEOUT: Duration = Duration::from_secs(30);
const POLL: Duration = Duration::from_millis(100);
const PREVIOUS_EXIT_TIMEOUT: Duration = Duration::from_secs(10);
const LOG: &str = "chrome.log";
const SINGLETON_LOCK: &str = "SingletonLock";
const ACTIVE_PORT: &str = "DevToolsActivePort";
const ENDPOINT_TIMEOUT: Duration = Duration::from_secs(10);
const DEBUGGING: [&str; 3] = [
    "--remote-debugging-port=0",
    "--disable-blink-features=AutomationControlled",
    "--test-type",
];

pub struct Launch<'a> {
    pub slice: &'a Slice,
    pub number: u32,
    pub dir: &'a Path,
    pub xauthority: &'a Path,
    pub screen: SharedScreen,
    pub debugging: bool,
}

pub async fn open(
    launch: Launch<'_>,
    profile: &Path,
    url: &str,
    new_window: bool,
) -> Result<Option<Window>, DisplayError> {
    let program = tools::require(CHROME)?;
    let log_path = launch.dir.join(LOG);
    let log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(|error| failed(&log_path, error))?;
    let log_err = log.try_clone().map_err(|error| failed(&log_path, error))?;
    let before: HashSet<Window> = on_screen(&launch.screen, Screen::chrome_window_ids)
        .await?
        .into_iter()
        .collect();
    if before.is_empty() {
        wait_for_previous_exit(profile).await;
        if launch.debugging {
            forget_endpoint(profile)?;
        }
    }
    let (width, height) = on_screen(&launch.screen, |screen| {
        Ok((screen.width(), screen.height()))
    })
    .await?;
    let mut command = launch
        .slice
        .app_command(&program, launch.number, launch.xauthority)?;
    command
        .arg("--ozone-platform=x11")
        .arg(format!("--user-data-dir={}", profile.display()))
        .args([
            "--no-first-run",
            "--no-default-browser-check",
            "--password-store=basic",
            "--window-position=0,0",
            "--use-angle=gl",
            "--ignore-gpu-blocklist",
        ]);
    if launch.debugging {
        command.args(DEBUGGING);
    }
    if new_window && !before.is_empty() {
        command.arg("--new-window");
    }
    let mut child = command
        .arg(format!("--window-size={width},{height}"))
        .arg("--")
        .arg(url)
        .stdout(log)
        .stderr(log_err)
        .spawn()
        .map_err(|error| DisplayError::ChromeFailed(format!("cannot start: {error}")))?;
    let expect_new = new_window || before.is_empty();
    let mut exited = false;
    let deadline = Instant::now() + START_TIMEOUT;
    while Instant::now() < deadline {
        if !exited
            && let Some(status) = child
                .try_wait()
                .map_err(|error| DisplayError::ChromeFailed(error.to_string()))?
        {
            if !status.success() {
                return Err(DisplayError::ChromeFailed(format!(
                    "{status}: {}",
                    files::log_tail(&log_path)
                )));
            }
            exited = true;
            if !expect_new {
                return on_screen(&launch.screen, Screen::focused_chrome_window).await;
            }
        }
        let before_check = before.clone();
        let need_focus = before.is_empty();
        let found = on_screen(&launch.screen, move |screen| {
            let candidate = screen
                .chrome_window_ids()?
                .into_iter()
                .rev()
                .find(|window| !before_check.contains(window));
            let Some(window) = candidate else {
                return Ok(None);
            };
            if need_focus && !screen.is_chrome_focused()? {
                return Ok(None);
            }
            screen.focus_window(window)?;
            Ok(Some(window))
        })
        .await?;
        if let Some(window) = found {
            if launch.debugging && before.is_empty() {
                wait_for_endpoint(profile).await;
            }
            return Ok(Some(window));
        }
        tokio::time::sleep(POLL).await;
    }
    Err(DisplayError::ChromeFailed(format!(
        "no focused window after {}s: {}",
        START_TIMEOUT.as_secs(),
        files::log_tail(&log_path)
    )))
}

pub fn endpoint(profile: &Path) -> Option<String> {
    let active = std::fs::read_to_string(profile.join(ACTIVE_PORT)).ok()?;
    let mut lines = active.lines();
    let port: u16 = lines.next()?.parse().ok()?;
    let path = lines.next()?;
    Some(format!("ws://127.0.0.1:{port}{path}"))
}

fn forget_endpoint(profile: &Path) -> Result<(), DisplayError> {
    let path = profile.join(ACTIVE_PORT);
    match std::fs::remove_file(&path) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(failed(&path, error)),
        _ => Ok(()),
    }
}

async fn wait_for_endpoint(profile: &Path) {
    let deadline = Instant::now() + ENDPOINT_TIMEOUT;
    while endpoint(profile).is_none() && Instant::now() < deadline {
        tokio::time::sleep(POLL).await;
    }
}

async fn wait_for_previous_exit(profile: &Path) {
    let Ok(lock) = std::fs::read_link(profile.join(SINGLETON_LOCK)) else {
        return;
    };
    let Some(pid) = lock
        .to_str()
        .and_then(|lock| lock.rsplit_once('-'))
        .and_then(|(_, pid)| pid.parse::<u32>().ok())
    else {
        return;
    };
    let deadline = Instant::now() + PREVIOUS_EXIT_TIMEOUT;
    while is_running(pid) && Instant::now() < deadline {
        tokio::time::sleep(POLL).await;
    }
}

fn is_running(pid: u32) -> bool {
    std::fs::read_to_string(format!("/proc/{pid}/stat")).is_ok_and(|stat| {
        stat.rsplit_once(") ")
            .is_some_and(|(_, fields)| !fields.starts_with('Z'))
    })
}

pub fn watch_windows(
    number: u32,
    xauthority: PathBuf,
    all_closed: mpsc::UnboundedSender<()>,
) -> Result<(), DisplayError> {
    let screen = Screen::connect(number, &xauth::read_cookie(&xauthority)?)?;
    screen.watch_top_level_windows()?;
    std::thread::Builder::new()
        .name(format!("chrome-windows-{number}"))
        .spawn(move || {
            while screen.wait_for_last_chrome_window_to_close().is_ok() {
                if all_closed.send(()).is_err() {
                    return;
                }
            }
        })
        .map(drop)
        .map_err(|error| DisplayError::Failed(format!("cannot watch Chrome windows: {error}")))
}

pub fn watch_titles(
    number: u32,
    xauthority: PathBuf,
    on_change: impl FnMut(Window, Option<String>) -> bool + Send + 'static,
) -> Result<(), DisplayError> {
    let screen = Screen::connect(number, &xauth::read_cookie(&xauthority)?)?;
    std::thread::Builder::new()
        .name(format!("chrome-titles-{number}"))
        .spawn(move || {
            let _ = screen.watch_titles(on_change);
        })
        .map(drop)
        .map_err(|error| DisplayError::Failed(format!("cannot watch Chrome titles: {error}")))
}
