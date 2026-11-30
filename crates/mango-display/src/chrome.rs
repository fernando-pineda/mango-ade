use std::fs::OpenOptions;
use std::path::{Path, PathBuf};
use std::time::Duration;

use tokio::sync::mpsc;
use tokio::time::Instant;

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

pub struct Launch<'a> {
    pub slice: &'a Slice,
    pub number: u32,
    pub dir: &'a Path,
    pub xauthority: &'a Path,
    pub screen: SharedScreen,
}

pub async fn open(launch: Launch<'_>, profile: &Path, url: &str) -> Result<(), DisplayError> {
    let program = tools::require(CHROME)?;
    let log_path = launch.dir.join(LOG);
    let log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(|error| failed(&log_path, error))?;
    let log_err = log.try_clone().map_err(|error| failed(&log_path, error))?;
    let windows_before = on_screen(&launch.screen, Screen::chrome_windows).await?;
    if windows_before == 0 {
        wait_for_previous_exit(profile).await;
    }
    let (width, height) = on_screen(&launch.screen, |screen| {
        Ok((screen.width(), screen.height()))
    })
    .await?;
    let mut child = launch
        .slice
        .app_command(&program, launch.number, launch.xauthority)?
        .arg("--ozone-platform=x11")
        .arg(format!("--user-data-dir={}", profile.display()))
        .args([
            "--no-first-run",
            "--no-default-browser-check",
            "--password-store=basic",
            "--window-position=0,0",
        ])
        .arg(format!("--window-size={width},{height}"))
        .arg("--")
        .arg(url)
        .stdout(log)
        .stderr(log_err)
        .spawn()
        .map_err(|error| DisplayError::ChromeFailed(format!("cannot start: {error}")))?;
    let deadline = Instant::now() + START_TIMEOUT;
    while Instant::now() < deadline {
        if let Some(status) = child
            .try_wait()
            .map_err(|error| DisplayError::ChromeFailed(error.to_string()))?
        {
            return if status.success() {
                Ok(())
            } else {
                Err(DisplayError::ChromeFailed(format!(
                    "{status}: {}",
                    files::log_tail(&log_path)
                )))
            };
        }
        if on_screen(&launch.screen, move |screen| {
            Ok(screen.chrome_windows()? > windows_before && screen.is_chrome_focused()?)
        })
        .await?
        {
            return Ok(());
        }
        tokio::time::sleep(POLL).await;
    }
    Err(DisplayError::ChromeFailed(format!(
        "no focused window after {}s: {}",
        START_TIMEOUT.as_secs(),
        files::log_tail(&log_path)
    )))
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
