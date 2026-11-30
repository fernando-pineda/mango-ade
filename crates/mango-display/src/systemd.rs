use std::io;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use tokio::process::Command;
use tokio::time::Instant;

use mango_protocol::bots::BotId;
use mango_protocol::session::SessionId;

use crate::family::{DisplayError, Target};
use crate::files::failed;
use crate::tools::{self, SYSTEMCTL, SYSTEMD_RUN};

const CGROUP_ROOT: &str = "/sys/fs/cgroup";
const XVFB_SCOPE_SUFFIX: &str = "-xvfb";
const VIDEO_SCOPE_INFIX: &str = "-video-";
const EXIT_POLL: Duration = Duration::from_millis(100);
const ZOMBIE: &str = "Z";
const SESSION_BUS: &str = "DBUS_SESSION_BUS_ADDRESS";
const NO_SESSION_BUS_KEEPS_CHROME_IN_SLICE: &str = "disabled:";
const AGENT_PREFIX: &str = "s";
const BOT_PREFIX: &str = "b";
const SLICE_SUFFIX: &str = ".slice";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Slice {
    stem: String,
}

impl Slice {
    pub fn of(instance: &str, target: Target) -> Self {
        let key = match target {
            Target::Owner => "owner".to_owned(),
            Target::Agent(session) => format!("{AGENT_PREFIX}{}", session.0),
            Target::Bot(bot) => format!("{BOT_PREFIX}{}", bot.0),
            Target::Desktop => "desktop".to_owned(),
        };
        Self::named(instance, &key)
    }

    pub fn target_of(instance: &str, unit: &str) -> Option<Target> {
        let id = |prefix| {
            unit.strip_prefix(&Self::named(instance, prefix).stem)?
                .strip_suffix(SLICE_SUFFIX)?
                .parse()
                .ok()
        };
        id(AGENT_PREFIX)
            .map(|session| Target::Agent(SessionId(session)))
            .or_else(|| id(BOT_PREFIX).map(|bot| Target::Bot(BotId(bot))))
    }

    pub fn doctor(instance: &str) -> Self {
        Self::named(instance, "doctor")
    }

    fn named(instance: &str, key: &str) -> Self {
        Self {
            stem: format!("mango-{instance}_{key}"),
        }
    }

    pub fn unit(&self) -> String {
        format!("{}{SLICE_SUFFIX}", self.stem)
    }

    fn xvfb_scope(&self) -> String {
        format!("{}{XVFB_SCOPE_SUFFIX}", self.stem)
    }

    pub fn app_command(
        &self,
        program: &Path,
        number: u32,
        xauthority: &Path,
    ) -> Result<Command, DisplayError> {
        let mut command = self.command(program)?;
        on_display(&mut command, number, xauthority);
        Ok(command)
    }

    pub fn video_command(
        &self,
        program: &Path,
        number: u32,
        xauthority: &Path,
        run: &str,
    ) -> Result<Command, DisplayError> {
        let unit = format!("{}{VIDEO_SCOPE_INFIX}{run}", self.stem);
        let mut command = self.scoped(Some(&unit), program)?;
        on_display(&mut command, number, xauthority);
        Ok(command)
    }

    pub async fn stop_video(&self) -> Result<(), DisplayError> {
        systemctl(&[
            "stop".to_owned(),
            format!("{}{VIDEO_SCOPE_INFIX}*.scope", self.stem),
        ])
        .await?;
        Ok(())
    }

    pub fn xvfb_command(&self, program: &Path) -> Result<Command, DisplayError> {
        self.scoped(Some(&self.xvfb_scope()), program)
    }

    pub fn command(&self, program: &Path) -> Result<Command, DisplayError> {
        self.scoped(None, program)
    }

    fn scoped(&self, unit: Option<&str>, program: &Path) -> Result<Command, DisplayError> {
        let mut command = Command::new(tools::require(SYSTEMD_RUN)?);
        command
            .args(["--user", "--scope", "--quiet", "--collect"])
            .args(["-p", "TimeoutStopSec=5s"])
            .arg(format!("--slice={}", self.unit()));
        if let Some(unit) = unit {
            command.arg(format!("--unit={unit}"));
        }
        command.arg("--").arg(program).stdin(Stdio::null());
        Ok(command)
    }

    pub async fn wait_for_apps_to_exit(&self, grace: Duration) -> Result<(), DisplayError> {
        let apps = self.app_scopes().await?;
        let deadline = Instant::now() + grace;
        while Instant::now() < deadline && any_alive(&apps)? {
            tokio::time::sleep(EXIT_POLL).await;
        }
        Ok(())
    }

    pub async fn stop(&self) -> Result<(), DisplayError> {
        systemctl(&["stop".to_owned(), self.unit()]).await?;
        Ok(())
    }

    pub async fn runs_xvfb(&self) -> Result<bool, DisplayError> {
        let Some(cgroup) = self.cgroup().await? else {
            return Ok(false);
        };
        let scope = cgroup.join(format!("{}.scope", self.xvfb_scope()));
        Ok(!procs(&scope)?.is_empty())
    }

    async fn app_scopes(&self) -> Result<Vec<PathBuf>, DisplayError> {
        let Some(cgroup) = self.cgroup().await? else {
            return Ok(Vec::new());
        };
        let entries = match std::fs::read_dir(&cgroup) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(failed(&cgroup, error)),
        };
        let xvfb = format!("{}.scope", self.xvfb_scope());
        let mut scopes = Vec::new();
        for entry in entries {
            let path = entry.map_err(|error| failed(&cgroup, error))?.path();
            let is_app = path
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.ends_with(".scope") && name != xvfb);
            if is_app {
                scopes.push(path);
            }
        }
        Ok(scopes)
    }

    pub async fn cgroup(&self) -> Result<Option<PathBuf>, DisplayError> {
        let output = systemctl(&[
            "show".to_owned(),
            "-p".to_owned(),
            "ControlGroup".to_owned(),
            "--value".to_owned(),
            self.unit(),
        ])
        .await?;
        let path = output.trim();
        Ok((!path.is_empty()).then(|| Path::new(CGROUP_ROOT).join(path.trim_start_matches('/'))))
    }
}

fn on_display(command: &mut Command, number: u32, xauthority: &Path) {
    command
        .env("DISPLAY", format!(":{number}"))
        .env("XAUTHORITY", xauthority)
        .env("XDG_SESSION_TYPE", "x11")
        .env(SESSION_BUS, NO_SESSION_BUS_KEEPS_CHROME_IN_SLICE)
        .env_remove("WAYLAND_DISPLAY")
        .env_remove("WAYLAND_SOCKET");
}

fn procs(scope: &Path) -> Result<Vec<u32>, DisplayError> {
    let path = scope.join("cgroup.procs");
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(failed(&path, error)),
    };
    text.lines()
        .map(|line| {
            line.parse()
                .map_err(|_| DisplayError::Failed(format!("{}: bad pid {line:?}", path.display())))
        })
        .collect()
}

fn any_alive(scopes: &[PathBuf]) -> Result<bool, DisplayError> {
    for scope in scopes {
        if procs(scope)?.into_iter().any(is_alive) {
            return Ok(true);
        }
    }
    Ok(false)
}

fn is_alive(pid: u32) -> bool {
    std::fs::read_to_string(format!("/proc/{pid}/stat"))
        .ok()
        .and_then(|stat| {
            let (_, after_command) = stat.rsplit_once(')')?;
            after_command
                .split_whitespace()
                .next()
                .map(|state| state != ZOMBIE)
        })
        .unwrap_or(false)
}

pub async fn sweep(instance: &str, keep: &[Slice]) -> Result<(), DisplayError> {
    let listed = systemctl(&[
        "list-units".to_owned(),
        "--plain".to_owned(),
        "--no-legend".to_owned(),
        "--type=slice".to_owned(),
        format!("mango-{instance}_*"),
    ])
    .await?;
    for unit in listed
        .lines()
        .filter_map(|line| line.split_whitespace().next())
    {
        let Some(stem) = unit.strip_suffix(SLICE_SUFFIX) else {
            continue;
        };
        let slice = Slice {
            stem: stem.to_owned(),
        };
        if !keep.contains(&slice) {
            slice.stop().await?;
        }
    }
    Ok(())
}

async fn systemctl(args: &[String]) -> Result<String, DisplayError> {
    let output = Command::new(tools::require(SYSTEMCTL)?)
        .arg("--user")
        .args(args)
        .stdin(Stdio::null())
        .output()
        .await
        .map_err(|error| DisplayError::Failed(format!("cannot run systemctl: {error}")))?;
    if !output.status.success() {
        return Err(DisplayError::Failed(format!(
            "systemctl --user {} failed: {}",
            args.join(" "),
            String::from_utf8_lossy(&output.stderr).trim()
        )));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_display_slice_names_its_agent_or_bot() {
        for target in [Target::Agent(SessionId(3)), Target::Bot(BotId(3))] {
            let unit = format!("{}{SLICE_SUFFIX}", Slice::of("i", target).stem);
            assert_eq!(Slice::target_of("i", &unit), Some(target), "{unit}");
        }
        let owner = format!("{}{SLICE_SUFFIX}", Slice::of("i", Target::Owner).stem);
        assert_eq!(Slice::target_of("i", &owner), None);
        let other = format!(
            "{}{SLICE_SUFFIX}",
            Slice::of("j", Target::Bot(BotId(3))).stem
        );
        assert_eq!(Slice::target_of("i", &other), None);
    }
}
