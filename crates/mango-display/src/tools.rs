use std::env;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;

use crate::family::DisplayError;

pub const XVFB: &str = "Xvfb";
pub const CHROME: &str = "google-chrome";
pub const SYSTEMD_RUN: &str = "systemd-run";
pub const SYSTEMCTL: &str = "systemctl";
pub const FFMPEG: &str = "ffmpeg";

pub fn find(tool: &str) -> Option<PathBuf> {
    let path = env::var_os("PATH")?;
    env::split_paths(&path)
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
