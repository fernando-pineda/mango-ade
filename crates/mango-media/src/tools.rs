use std::env;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::OnceLock;

use crate::MediaError;

static FFMPEG_ENCODERS: OnceLock<String> = OnceLock::new();

pub(crate) fn find_binary(name: &str) -> Option<PathBuf> {
    let path_var = env::var_os("PATH")?;
    for dir in env::split_paths(&path_var) {
        let candidate = dir.join(name);
        if is_executable_file(&candidate) {
            return Some(candidate);
        }
        #[cfg(windows)]
        {
            if let Some(exts) = env::var_os("PATHEXT") {
                for ext in exts.to_string_lossy().split(';') {
                    let ext = ext.trim();
                    if ext.is_empty() {
                        continue;
                    }
                    let with_ext = dir.join(format!("{name}{ext}"));
                    if is_executable_file(&with_ext) {
                        return Some(with_ext);
                    }
                }
            }
        }
    }
    None
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

pub(crate) fn require_binary(name: &'static str) -> Result<PathBuf, MediaError> {
    find_binary(name).ok_or(MediaError::ToolNotFound { tool: name })
}

pub(crate) fn ffmpeg_supports_encoder(ffmpeg: &Path, encoder: &str) -> bool {
    let encoders = FFMPEG_ENCODERS.get_or_init(|| {
        Command::new(ffmpeg)
            .args(["-hide_banner", "-encoders"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output()
            .ok()
            .filter(|out| out.status.success())
            .map(|out| String::from_utf8_lossy(&out.stdout).into_owned())
            .unwrap_or_default()
    });
    encoders.lines().any(|line| {
        line.split_whitespace()
            .nth(1)
            .is_some_and(|name| name == encoder)
    })
}

pub(crate) fn run_command(
    bin: &Path,
    tool: &'static str,
    args: &[&str],
    stdin_bytes: Option<&[u8]>,
) -> Result<Output, MediaError> {
    let mut cmd = Command::new(bin);
    cmd.args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(if stdin_bytes.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        });

    let mut child = cmd.spawn().map_err(|error| MediaError::CommandFailed {
        tool,
        detail: error.to_string(),
    })?;

    if let Some(input) = stdin_bytes {
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| MediaError::CommandFailed {
                tool,
                detail: "failed to open stdin pipe".to_owned(),
            })?;
        let owned = input.to_vec();
        let writer = std::thread::spawn(move || {
            let _ = stdin.write_all(&owned);
        });
        let output = child
            .wait_with_output()
            .map_err(|error| MediaError::CommandFailed {
                tool,
                detail: error.to_string(),
            })?;
        let _ = writer.join();
        return Ok(output);
    }

    child
        .wait_with_output()
        .map_err(|error| MediaError::CommandFailed {
            tool,
            detail: error.to_string(),
        })
}

pub(crate) fn stderr_excerpt(stderr: &[u8]) -> String {
    let text = String::from_utf8_lossy(stderr);
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return "command exited with non-zero status".to_owned();
    }
    let last_lines: Vec<&str> = trimmed.lines().rev().take(4).collect();
    last_lines.into_iter().rev().collect::<Vec<_>>().join(" | ")
}
