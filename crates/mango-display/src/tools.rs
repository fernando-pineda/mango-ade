use std::env;
use std::ffi::OsString;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::sync::{PoisonError, RwLock};

use crate::family::DisplayError;

#[cfg(target_os = "linux")]
pub const XVFB: &str = "Xvfb";
#[cfg(target_os = "linux")]
pub const CHROME: &str = "google-chrome";
#[cfg(target_os = "linux")]
pub const BUN: &str = "bun";
#[cfg(target_os = "linux")]
pub const SYSTEMD_RUN: &str = "systemd-run";
#[cfg(target_os = "linux")]
pub const SYSTEMCTL: &str = "systemctl";
pub const FFMPEG: &str = "ffmpeg";

static LOGIN_PATH: RwLock<Option<String>> = RwLock::new(None);

pub fn set_login_path(path: Option<String>) {
    *LOGIN_PATH.write().unwrap_or_else(PoisonError::into_inner) = path;
}

pub fn find(tool: &str) -> Option<PathBuf> {
    let login = LOGIN_PATH
        .read()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
        .map(OsString::from);
    [login, env::var_os("PATH")]
        .iter()
        .flatten()
        .flat_map(env::split_paths)
        .map(|dir| dir.join(tool))
        .find(|candidate| is_executable(candidate))
}

pub fn require(tool: &str) -> Result<PathBuf, DisplayError> {
    find(tool).ok_or_else(|| DisplayError::Unavailable(format!("{tool} not found in PATH")))
}

fn is_executable(path: &std::path::Path) -> bool {
    path.metadata()
        .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
}
