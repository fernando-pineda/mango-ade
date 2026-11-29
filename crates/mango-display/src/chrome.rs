use std::fs::OpenOptions;
use std::path::Path;
use std::time::Duration;

use tokio::time::Instant;

use crate::family::DisplayError;
use crate::files::{self, failed};
use crate::systemd::Slice;
use crate::tools::{self, CHROME};
use crate::x11::{Screen, SharedScreen, on_screen};
use crate::xvfb::{HEIGHT, WIDTH};

const START_TIMEOUT: Duration = Duration::from_secs(30);
const POLL: Duration = Duration::from_millis(100);
const LOG: &str = "chrome.log";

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
        .arg(format!("--window-size={WIDTH},{HEIGHT}"))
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
        if on_screen(&launch.screen, Screen::chrome_windows).await? > windows_before {
            return Ok(());
        }
        tokio::time::sleep(POLL).await;
    }
    Err(DisplayError::ChromeFailed(format!(
        "no window after {}s: {}",
        START_TIMEOUT.as_secs(),
        files::log_tail(&log_path)
    )))
}
