use std::io;
use std::os::unix::fs::PermissionsExt;
#[cfg(any(not(target_os = "linux"), test))]
use std::path::Path;
#[cfg(not(target_os = "linux"))]
use std::path::PathBuf;

use clap::Args;
use mango_client::ClientError;
use mango_protocol::PROTOCOL_VERSION;
use mango_session::{LaunchAliases, LoginEnvStatus, read_login_env_status};
use mango_transport::{
    IdentityError, IdentitySource, TailscaleCli, default_config_path, default_state_root,
};
use serde::Serialize;

use crate::command::{CommandError, connect, print_json};
use crate::ping;

#[cfg(target_os = "linux")]
const START_TAILSCALE: &str = "sudo tailscale up";
#[cfg(not(target_os = "linux"))]
const START_TAILSCALE: &str = "open -a Tailscale";
#[cfg(any(not(target_os = "linux"), test))]
const MACOS_INSTALL_FIX: &str = "curl -fsSL https://raw.githubusercontent.com/fernando-pineda/mango-ade/develop/install.sh | sh (or download Mango-macos-aarch64.app.zip from https://github.com/fernando-pineda/mango-ade/releases/latest)";

#[cfg(target_os = "linux")]
fn start_daemon_fix() -> &'static str {
    "systemctl --user enable --now mango.service"
}

#[cfg(target_os = "linux")]
fn restart_daemon_fix() -> &'static str {
    "systemctl --user restart mango.service"
}

#[cfg(not(target_os = "linux"))]
fn start_daemon_fix() -> &'static str {
    macos_fixes().0
}

#[cfg(not(target_os = "linux"))]
fn restart_daemon_fix() -> &'static str {
    macos_fixes().1
}

#[cfg(not(target_os = "linux"))]
fn macos_fixes() -> (&'static str, &'static str) {
    let user_app = std::env::var_os("HOME")
        .map(PathBuf::from)
        .map(|home| home.join("Applications/Mango.app"));
    macos_daemon_fixes(Path::new("/Applications/Mango.app"), user_app.as_deref())
}

#[cfg(any(not(target_os = "linux"), test))]
fn macos_daemon_fixes(system_app: &Path, user_app: Option<&Path>) -> (&'static str, &'static str) {
    if system_app.is_dir() {
        (
            "open -a Mango",
            "pkill -f 'mango daemon --local'; open -a Mango",
        )
    } else if user_app.is_some_and(Path::is_dir) {
        (
            "open -a ~/Applications/Mango.app",
            "pkill -f 'mango daemon --local'; open -a ~/Applications/Mango.app",
        )
    } else {
        (MACOS_INSTALL_FIX, MACOS_INSTALL_FIX)
    }
}

#[derive(Args)]
pub struct DoctorArgs {
    #[arg(long)]
    json: bool,
}

#[derive(Serialize)]
struct Check {
    name: String,
    required: bool,
    ok: bool,
    detail: String,
    fix: Option<String>,
}

impl Check {
    fn ok(name: impl Into<String>, required: bool, detail: String) -> Self {
        Self {
            name: name.into(),
            required,
            ok: true,
            detail,
            fix: None,
        }
    }

    fn missing(name: impl Into<String>, required: bool, detail: String, fix: Option<&str>) -> Self {
        Self {
            name: name.into(),
            required,
            ok: false,
            detail,
            fix: fix.map(str::to_owned),
        }
    }

    fn line(&self) -> String {
        let mut line = format!(
            "{:<8} {:<16} {}",
            if self.ok { "ok" } else { "missing" },
            self.name,
            self.detail
        );
        if !self.ok && !self.required {
            line.push_str("  (optional)");
        }
        if let Some(fix) = &self.fix {
            line.push_str("  fix: ");
            line.push_str(fix);
        }
        line
    }
}

pub async fn run(args: DoctorArgs) -> Result<(), CommandError> {
    let mut checks = vec![
        daemon().await,
        state(),
        tailscale().await,
        launch_aliases(),
        session_env(),
    ];
    checks.extend(tool_clis(std::env::var_os("PATH")));
    #[cfg(target_os = "linux")]
    checks.extend(linux::checks().await);
    #[cfg(target_os = "macos")]
    checks.extend(display::checks().await);
    if args.json {
        print_json(&checks)?;
    } else {
        for check in &checks {
            println!("{}", check.line());
        }
    }
    match checks
        .iter()
        .filter(|check| check.required && !check.ok)
        .count()
    {
        0 => Ok(()),
        missing => Err(CommandError::Unhealthy(missing)),
    }
}

async fn daemon() -> Check {
    const NAME: &str = "daemon";
    let cli = env!("CARGO_PKG_VERSION");
    let reached =
        async { Ok::<_, CommandError>(ping::daemon_version(&mut connect().await?).await?) };
    match reached.await {
        Ok(daemon) if daemon == cli => Check::ok(
            NAME,
            true,
            format!("daemon {daemon}, cli {cli}, protocol {PROTOCOL_VERSION}"),
        ),
        Ok(daemon) => Check::missing(
            NAME,
            true,
            format!("daemon {daemon} differs from cli {cli}"),
            Some(restart_daemon_fix()),
        ),
        Err(CommandError::Client(error @ ClientError::Handshake(_))) => {
            Check::missing(NAME, true, error.to_string(), Some("mango update"))
        }
        Err(error) => Check::missing(NAME, true, error.to_string(), Some(start_daemon_fix())),
    }
}

fn state() -> Check {
    const NAME: &str = "state";
    let root = match default_state_root() {
        Ok(root) => root,
        Err(error) => return Check::missing(NAME, true, error.to_string(), None),
    };
    match std::fs::metadata(&root) {
        Ok(metadata) if !metadata.is_dir() => Check::missing(
            NAME,
            true,
            format!("{} is not a directory", root.display()),
            None,
        ),
        Ok(metadata) if metadata.permissions().mode() & 0o077 != 0 => Check::missing(
            NAME,
            true,
            format!(
                "{} is open to other users (mode {:o})",
                root.display(),
                metadata.permissions().mode() & 0o777
            ),
            Some(&format!("chmod 700 '{}'", root.display())),
        ),
        Ok(_) => Check::ok(NAME, true, format!("{} (mode 700)", root.display())),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Check::missing(
            NAME,
            true,
            format!("{} does not exist yet", root.display()),
            Some(start_daemon_fix()),
        ),
        Err(error) => Check::missing(
            NAME,
            true,
            format!("cannot read {}: {error}", root.display()),
            None,
        ),
    }
}

async fn tailscale() -> Check {
    const NAME: &str = "tailscale";
    match TailscaleCli.local().await {
        Ok(node) => Check::ok(NAME, false, format!("running, {}", node.ipv4)),
        Err(IdentityError::Spawn(error)) => Check::missing(
            NAME,
            false,
            format!("not installed: {error}"),
            Some("https://tailscale.com/download"),
        ),
        Err(IdentityError::NotRunning(state)) => Check::missing(
            NAME,
            false,
            format!("not running ({state})"),
            Some(START_TAILSCALE),
        ),
        Err(error) => Check::missing(NAME, false, error.to_string(), None),
    }
}

fn launch_aliases() -> Check {
    const NAME: &str = "launch aliases";
    let loaded = default_config_path()
        .map_err(|error| error.to_string())
        .and_then(|path| LaunchAliases::load(&path).map_err(|error| error.to_string()));
    match loaded {
        Ok(aliases) => Check::ok(NAME, false, format!("{} loaded", aliases.count())),
        Err(error) => Check::missing(NAME, false, error, None),
    }
}

const TOOL_CLIS: [&str; 3] = ["mango-tools", "mango-mem", "mango-wiki"];
const TOOLS_FIX: &str = "run install.sh again without --no-tools";

fn tool_clis(path: Option<std::ffi::OsString>) -> Vec<Check> {
    TOOL_CLIS
        .iter()
        .map(|name| {
            let found = path.as_ref().and_then(|path| {
                std::env::split_paths(path)
                    .map(|dir| dir.join(name))
                    .find(|file| {
                        file.metadata().is_ok_and(|meta| {
                            meta.is_file() && meta.permissions().mode() & 0o111 != 0
                        })
                    })
            });
            match found {
                Some(file) => Check::ok(*name, false, file.display().to_string()),
                None => Check::missing(*name, false, "not on PATH".to_owned(), Some(TOOLS_FIX)),
            }
        })
        .collect()
}

fn session_env() -> Check {
    const NAME: &str = "session env";
    let status = default_state_root()
        .map_err(|error| error.to_string())
        .and_then(|root| {
            read_login_env_status(&root.join("session")).map_err(|error| error.to_string())
        });
    match status {
        Ok(Some(status)) => login_env_check(NAME, status),
        Ok(None) => Check::missing(
            NAME,
            false,
            "the daemon has not read the login shell yet".to_owned(),
            Some(start_daemon_fix()),
        ),
        Err(error) => Check::missing(NAME, false, error, None),
    }
}

fn login_env_check(name: &'static str, status: LoginEnvStatus) -> Check {
    let shell = status.shell.map_or_else(
        || "no shell".to_owned(),
        |shell| shell.display().to_string(),
    );
    if let Some(error) = status.error {
        let kept = if status.kept {
            "; sessions keep the earlier reading"
        } else {
            ""
        };
        return Check::missing(name, false, format!("{shell}: {error}{kept}"), None);
    }
    Check::ok(
        name,
        false,
        format!(
            "from {shell} in {} ms, {} variables",
            status.millis, status.variables
        ),
    )
}

#[cfg(target_os = "linux")]
mod linux {
    use std::collections::HashMap;
    use std::path::Path;

    use tokio::process::Command;

    use super::{Check, start_daemon_fix};
    use crate::command::capture;

    const INSTALL: &str = "curl -fsSL https://raw.githubusercontent.com/fernando-pineda/mango-ade/develop/install.sh | sh";

    pub async fn checks() -> Vec<Check> {
        let mut checks = super::display::checks().await;
        checks.push(service().await);
        checks.push(linger());
        checks
    }

    async fn service() -> Check {
        const NAME: &str = "service";
        let shown = capture(Command::new("systemctl").args([
            "--user",
            "show",
            "mango.service",
            "--property=LoadState,ActiveState,UnitFileState",
        ]))
        .await;
        let shown = match shown {
            Ok(shown) => shown,
            Err(error) => return Check::missing(NAME, false, error.to_string(), None),
        };
        let properties: HashMap<&str, &str> = shown
            .lines()
            .filter_map(|line| line.split_once('='))
            .collect();
        let property = |key| properties.get(key).copied().unwrap_or("unknown");
        if property("LoadState") == "not-found" {
            return Check::missing(
                NAME,
                false,
                "mango.service is not installed".to_owned(),
                Some(INSTALL),
            );
        }
        let detail = format!(
            "mango.service {}, {}",
            property("ActiveState"),
            property("UnitFileState")
        );
        if property("ActiveState") == "active" && property("UnitFileState") == "enabled" {
            Check::ok(NAME, false, detail)
        } else {
            Check::missing(NAME, false, detail, Some(start_daemon_fix()))
        }
    }

    fn linger() -> Check {
        const NAME: &str = "linger";
        let Ok(user) = std::env::var("USER") else {
            return Check::missing(NAME, false, "USER is not set".to_owned(), None);
        };
        if Path::new("/var/lib/systemd/linger").join(&user).exists() {
            Check::ok(NAME, false, format!("enabled for {user}"))
        } else {
            Check::missing(
                NAME,
                false,
                format!("off for {user}: the daemon stops when {user} logs out"),
                Some("loginctl enable-linger $USER"),
            )
        }
    }
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
mod display {
    use mango_display::family::{
        Check as DisplayCheck, DisplayRequest, DisplayResponse, DoctorReport,
    };

    use super::Check;
    use crate::command::{CommandError, connect, display_request};

    pub async fn checks() -> Vec<Check> {
        let report = async {
            match display_request(&mut connect().await?, DisplayRequest::Doctor).await? {
                DisplayResponse::Doctor(report) => Ok(report),
                _ => Err(CommandError::UnexpectedReply),
            }
        };
        match report.await {
            Ok(report) => display_checks(report),
            Err(error) => vec![Check::missing("display", false, error.to_string(), None)],
        }
    }

    fn display_checks(report: DoctorReport) -> Vec<Check> {
        report
            .checks
            .into_iter()
            .map(|check| match check.check {
                DisplayCheck::Ok => Check::ok(check.name, false, "available".to_owned()),
                DisplayCheck::Missing(reason) => {
                    Check::missing(check.name, false, reason, Some(&check.fix))
                }
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::{MACOS_INSTALL_FIX, TOOLS_FIX, macos_daemon_fixes, tool_clis};
    use std::os::unix::fs::PermissionsExt;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let path = std::env::temp_dir().join(format!(
                "mango-doctor-test-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::SeqCst)
            ));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn doctor_reports_each_tool_cli_found_on_path_and_how_to_get_the_others() {
        let dir = TempDir::new();
        for (name, mode) in [("mango-mem", 0o755), ("mango-wiki", 0o644)] {
            let file = dir.0.join(name);
            std::fs::write(&file, "#!/bin/sh\n").unwrap();
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(mode)).unwrap();
        }
        let checks = tool_clis(Some(dir.0.clone().into_os_string()));
        let lines: Vec<(&str, bool, &str, Option<&str>)> = checks
            .iter()
            .map(|check| {
                (
                    check.name.as_str(),
                    check.ok,
                    check.detail.as_str(),
                    check.fix.as_deref(),
                )
            })
            .collect();
        let found = dir.0.join("mango-mem").display().to_string();
        assert_eq!(
            lines,
            [
                ("mango-tools", false, "not on PATH", Some(TOOLS_FIX)),
                ("mango-mem", true, found.as_str(), None),
                ("mango-wiki", false, "not on PATH", Some(TOOLS_FIX)),
            ]
        );
        assert!(checks.iter().all(|check| !check.required));
    }

    #[test]
    fn macos_fixes_require_an_installed_app_bundle() {
        let dir = TempDir::new();
        let system_app = dir.0.join("SystemApplications/Mango.app");
        let user_app = dir.0.join("UserApplications/Mango.app");

        let (start, restart) = macos_daemon_fixes(&system_app, Some(&user_app));
        assert_eq!(start, MACOS_INSTALL_FIX);
        assert_eq!(restart, MACOS_INSTALL_FIX);
        assert!(!start.contains("open -a Mango"));

        std::fs::create_dir_all(&user_app).unwrap();
        let (start, restart) = macos_daemon_fixes(&system_app, Some(&user_app));
        assert_eq!(start, "open -a ~/Applications/Mango.app");
        assert_eq!(
            restart,
            "pkill -f 'mango daemon --local'; open -a ~/Applications/Mango.app"
        );

        std::fs::create_dir_all(&system_app).unwrap();
        let (start, restart) = macos_daemon_fixes(&system_app, Some(&user_app));
        assert_eq!(start, "open -a Mango");
        assert_eq!(restart, "pkill -f 'mango daemon --local'; open -a Mango");
    }
}
