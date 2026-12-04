use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde_json::Value;
use tokio::process::Command;
use tokio::sync::Mutex;
use tokio::time::Instant;

use crate::family::DisplayError;
use crate::files::{self, failed};
use crate::tools::{self, BUN};

const ENGINE: &str = "patchright-core";
const SCRIPT: &str = "driver.mjs";
const FILES: [(&str, &str); 3] = [
    ("package.json", include_str!("../driver/package.json")),
    ("bun.lock", include_str!("../driver/bun.lock")),
    (SCRIPT, include_str!("../driver/driver.mjs")),
];
const ACTIVE_PORT: &str = "DevToolsActivePort";
const INSTALLED: &str = "installed";
const NOT_ATTACHED: i32 = 2;
const INSTALL_TIMEOUT: Duration = Duration::from_secs(180);
const GOTO_TIMEOUT: Duration = Duration::from_secs(60);
const ENDPOINT_TIMEOUT: Duration = Duration::from_secs(10);
const POLL: Duration = Duration::from_millis(100);
const RETRY_INSTALL_AFTER: Duration = Duration::from_secs(600);

pub struct Driver {
    dir: PathBuf,
    failed_install: Mutex<Option<Instant>>,
}

impl Driver {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            failed_install: Mutex::new(None),
        }
    }

    pub async fn ready(&self) -> Result<PathBuf, DisplayError> {
        let bun = tools::require(BUN)?;
        let mut failed_install = self.failed_install.lock().await;
        if let Some(at) = *failed_install
            && at.elapsed() < RETRY_INSTALL_AFTER
        {
            return Err(unavailable(format!(
                "bun install failed less than {}s ago",
                RETRY_INSTALL_AFTER.as_secs()
            )));
        }
        files::create_private_dir(&self.dir)?;
        for (name, contents) in FILES {
            let path = self.dir.join(name);
            if std::fs::read_to_string(&path).ok().as_deref() != Some(contents) {
                files::write_private(&path, contents.as_bytes())?;
            }
        }
        let installed = self.dir.join(INSTALLED);
        if std::fs::read_to_string(&installed).ok() != pinned_version() {
            if let Err(error) = self.install(&bun).await {
                *failed_install = Some(Instant::now());
                return Err(error);
            }
            files::write_private(&installed, pinned_version().unwrap_or_default().as_bytes())?;
        }
        *failed_install = None;
        Ok(bun)
    }

    async fn install(&self, bun: &Path) -> Result<(), DisplayError> {
        let run = Command::new(bun)
            .args([
                "install",
                "--frozen-lockfile",
                "--ignore-scripts",
                "--production",
            ])
            .current_dir(&self.dir)
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .output();
        let output = tokio::time::timeout(INSTALL_TIMEOUT, run)
            .await
            .map_err(|_| {
                unavailable(format!(
                    "bun install did not finish in {}s",
                    INSTALL_TIMEOUT.as_secs()
                ))
            })?
            .map_err(|error| unavailable(format!("cannot run bun install: {error}")))?;
        if output.status.success() {
            return Ok(());
        }
        Err(unavailable(format!(
            "bun install failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        )))
    }

    pub async fn goto(&self, bun: &Path, endpoint: &str, url: &str) -> Result<(), DisplayError> {
        let run = Command::new(bun)
            .arg(SCRIPT)
            .args([endpoint, url])
            .current_dir(&self.dir)
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .output();
        let output = tokio::time::timeout(GOTO_TIMEOUT, run)
            .await
            .map_err(|_| {
                DisplayError::ChromeFailed(format!(
                    "{url} did not load in {}s",
                    GOTO_TIMEOUT.as_secs()
                ))
            })?
            .map_err(|error| {
                DisplayError::ChromeFailed(format!("cannot run the browser driver: {error}"))
            })?;
        let said = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        match output.status.code() {
            Some(0) => Ok(()),
            Some(NOT_ATTACHED) => Err(unavailable(format!("cannot attach to Chrome: {said}"))),
            _ => Err(DisplayError::ChromeFailed(said)),
        }
    }
}

pub fn endpoint(profile: &Path) -> Option<String> {
    let active = std::fs::read_to_string(profile.join(ACTIVE_PORT)).ok()?;
    let mut lines = active.lines();
    let port: u16 = lines.next()?.parse().ok()?;
    let path = lines.next()?;
    Some(format!("ws://127.0.0.1:{port}{path}"))
}

pub fn forget_endpoint(profile: &Path) -> Result<(), DisplayError> {
    let path = profile.join(ACTIVE_PORT);
    match std::fs::remove_file(&path) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(failed(&path, error)),
        _ => Ok(()),
    }
}

pub async fn wait_for_endpoint(profile: &Path) {
    let deadline = Instant::now() + ENDPOINT_TIMEOUT;
    while endpoint(profile).is_none() && Instant::now() < deadline {
        tokio::time::sleep(POLL).await;
    }
}

fn pinned_version() -> Option<String> {
    let package: Value = serde_json::from_str(FILES[0].1).ok()?;
    package["dependencies"][ENGINE].as_str().map(str::to_owned)
}

fn unavailable(reason: String) -> DisplayError {
    DisplayError::Unavailable(reason)
}
