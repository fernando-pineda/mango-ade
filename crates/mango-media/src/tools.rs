use std::env;
use std::ffi::OsString;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::OnceLock;

use crate::MediaError;

static FFMPEG_ENCODERS: OnceLock<String> = OnceLock::new();

pub(crate) fn find_binary(name: &str) -> Option<PathBuf> {
    find_in(name, &search_dirs(env::var_os("PATH"), env::var_os("HOME")))
}

fn find_in(name: &str, dirs: &[PathBuf]) -> Option<PathBuf> {
    for dir in dirs {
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

fn search_dirs(path_var: Option<OsString>, home: Option<OsString>) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = path_var
        .as_deref()
        .map(env::split_paths)
        .into_iter()
        .flatten()
        .collect();
    for dir in fallback_dirs(home) {
        if !dirs.contains(&dir) {
            dirs.push(dir);
        }
    }
    dirs
}

#[cfg(unix)]
fn fallback_dirs(home: Option<OsString>) -> Vec<PathBuf> {
    let local = home
        .filter(|home| !home.is_empty())
        .map(|home| PathBuf::from(home).join(".local/bin"));
    ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin"]
        .into_iter()
        .map(PathBuf::from)
        .chain(local)
        .chain([PathBuf::from("/nix/var/nix/profiles/default/bin")])
        .collect()
}

#[cfg(not(unix))]
fn fallback_dirs(_home: Option<OsString>) -> Vec<PathBuf> {
    Vec::new()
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

#[cfg(all(test, unix))]
mod tests {
    use std::ffi::OsString;
    use std::os::unix::fs::PermissionsExt;
    use std::path::PathBuf;

    use super::{find_in, search_dirs};

    #[test]
    fn a_minimal_launchd_path_still_reaches_the_standard_install_folders() {
        let home = tempfile::TempDir::new().unwrap();
        let bin = home.path().join(".local/bin");
        std::fs::create_dir_all(&bin).unwrap();
        let tool = bin.join("mango-media-probe-tool");
        std::fs::write(&tool, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o755)).unwrap();

        let dirs = search_dirs(
            Some(OsString::from(
                "/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin",
            )),
            Some(home.path().as_os_str().to_owned()),
        );
        assert_eq!(
            dirs,
            [
                "/usr/bin",
                "/bin",
                "/usr/sbin",
                "/sbin",
                "/usr/local/bin",
                "/opt/homebrew/bin",
                "/opt/local/bin",
            ]
            .into_iter()
            .map(PathBuf::from)
            .chain([
                bin.clone(),
                PathBuf::from("/nix/var/nix/profiles/default/bin")
            ])
            .collect::<Vec<_>>()
        );
        assert_eq!(find_in("mango-media-probe-tool", &dirs), Some(tool.clone()));

        std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(find_in("mango-media-probe-tool", &dirs), None);
        assert_eq!(
            search_dirs(None, None).first(),
            Some(&PathBuf::from("/opt/homebrew/bin"))
        );
    }
}
