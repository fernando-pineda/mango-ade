use std::fs::File;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, BufReader};

use crate::family::DisplayError;
use crate::files::{self, failed};
use crate::systemd::Slice;
use crate::tools::{self, XVFB};
use crate::x11::Screen;
use crate::xauth;

pub const MAX_SIZE: (u16, u16) = (2560, 1600);
pub const START_SIZE: (u16, u16) = (1280, 800);
const MIN_SIZE: (u16, u16) = (320, 200);
const START_TIMEOUT: Duration = Duration::from_secs(10);
const XAUTHORITY: &str = "xauthority";
const LOG: &str = "xvfb.log";

pub struct Started {
    pub number: u32,
    pub screen: Screen,
}

pub fn xauthority(dir: &Path) -> PathBuf {
    dir.join(XAUTHORITY)
}

pub async fn start(slice: &Slice, dir: &Path) -> Result<Started, DisplayError> {
    let program = tools::require(XVFB)?;
    let mut command = slice.xvfb_command(&program)?;
    let cookie = xauth::create(&xauthority(dir))?;
    let log_path = dir.join(LOG);
    let log = File::create(&log_path).map_err(|error| failed(&log_path, error))?;
    let mut child = command
        .args(["-displayfd", "1", "-screen", "0"])
        .arg(format!("{}x{}x24", MAX_SIZE.0, MAX_SIZE.1))
        .args(["-noreset", "-nolisten", "tcp", "-auth"])
        .arg(xauthority(dir))
        .stdout(Stdio::piped())
        .stderr(log)
        .spawn()
        .map_err(|error| DisplayError::Failed(format!("cannot start Xvfb: {error}")))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| DisplayError::Failed("Xvfb stdout not captured".to_owned()))?;
    let mut line = String::new();
    let read =
        tokio::time::timeout(START_TIMEOUT, BufReader::new(stdout).read_line(&mut line)).await;
    let Some(number) = read
        .ok()
        .and_then(Result::ok)
        .and_then(|_| line.trim().parse::<u32>().ok())
    else {
        slice.stop().await?;
        return Err(DisplayError::Failed(format!(
            "Xvfb did not report a display: {}",
            files::log_tail(&log_path)
        )));
    };
    match connect_at_start_size(number, cookie).await {
        Ok(screen) => Ok(Started { number, screen }),
        Err(error) => {
            slice.stop().await?;
            Err(error)
        }
    }
}

pub fn fit(width: u16, height: u16) -> (u16, u16) {
    let scale = [
        1.0,
        f64::from(MAX_SIZE.0) / f64::from(width.max(1)),
        f64::from(MAX_SIZE.1) / f64::from(height.max(1)),
    ]
    .into_iter()
    .fold(f64::INFINITY, f64::min);
    let side = |size: u16, min: u16| {
        let scaled = (f64::from(size) * scale).floor() as u16;
        scaled.max(min) & !1
    };
    (side(width, MIN_SIZE.0), side(height, MIN_SIZE.1))
}

async fn connect_at_start_size(number: u32, cookie: Vec<u8>) -> Result<Screen, DisplayError> {
    let screen = connect(number, cookie).await?;
    tokio::task::spawn_blocking(move || {
        screen.resize(START_SIZE.0, START_SIZE.1)?;
        Ok(screen)
    })
    .await
    .map_err(|error| DisplayError::Failed(format!("X11 resize task failed: {error}")))?
}

pub async fn reconnect(number: u32, dir: &Path) -> Result<Screen, DisplayError> {
    connect(number, xauth::read_cookie(&xauthority(dir))?).await
}

async fn connect(number: u32, cookie: Vec<u8>) -> Result<Screen, DisplayError> {
    tokio::task::spawn_blocking(move || Screen::connect(number, &cookie))
        .await
        .map_err(|error| DisplayError::Failed(format!("X11 connect task failed: {error}")))?
}
