use std::io;
use std::os::unix::fs::PermissionsExt;

use clap::Args;
use mango_client::ClientError;
use mango_protocol::PROTOCOL_VERSION;
use mango_session::{LOGIN_ENV_REREAD, LaunchAliases, LoginEnvStatus, read_login_env_status};
use mango_transport::{
    IdentityError, IdentitySource, TailscaleCli, default_config_path, default_state_root,
};
use serde::Serialize;

use crate::command::{CommandError, connect, print_json};
use crate::ping;

#[cfg(target_os = "linux")]
const START_DAEMON: &str = "systemctl --user enable --now mango.service";
#[cfg(target_os = "linux")]
const RESTART_DAEMON: &str = "systemctl --user restart mango.service";
#[cfg(target_os = "linux")]
const START_TAILSCALE: &str = "sudo tailscale up";
#[cfg(not(target_os = "linux"))]
const START_DAEMON: &str = "open -a Mango";
#[cfg(not(target_os = "linux"))]
const RESTART_DAEMON: &str = "pkill -f 'mango daemon --local'; open -a Mango";
#[cfg(not(target_os = "linux"))]
const START_TAILSCALE: &str = "open -a Tailscale";

#[derive(Args)]
pub struct DoctorArgs {
    #[arg(long)]
    json: bool,
}

#[derive(Serialize)]
struct Check {
    name: &'static str,
    required: bool,
    ok: bool,
    detail: String,
    fix: Option<String>,
}

impl Check {
    fn ok(name: &'static str, required: bool, detail: String) -> Self {
        Self {
            name,
            required,
            ok: true,
            detail,
            fix: None,
        }
    }

    fn missing(name: &'static str, required: bool, detail: String, fix: Option<&str>) -> Self {
        Self {
            name,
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
    #[cfg(target_os = "linux")]
    checks.extend(linux::checks().await);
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
            Some(RESTART_DAEMON),
        ),
        Err(CommandError::Client(error @ ClientError::Handshake(_))) => {
            Check::missing(NAME, true, error.to_string(), Some("mango update"))
        }
        Err(error) => Check::missing(NAME, true, error.to_string(), Some(START_DAEMON)),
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
            Some(START_DAEMON),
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
            Some(START_DAEMON),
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
            "from {shell} in {} ms, {} variables, read again every {} s",
            status.millis,
            status.variables,
            LOGIN_ENV_REREAD.as_secs()
        ),
    )
}

#[cfg(target_os = "linux")]
mod linux {
    use std::collections::HashMap;
    use std::path::Path;

    use mango_display::family::{
        Check as DisplayCheck, DisplayRequest, DisplayResponse, DoctorReport,
    };
    use tokio::process::Command;

    use super::{Check, START_DAEMON};
    use crate::command::{CommandError, capture, connect, display_request};

    const INSTALL: &str = "curl -fsSL https://raw.githubusercontent.com/fernando-pineda/mango-ade/develop/install.sh | sh";

    pub async fn checks() -> Vec<Check> {
        let mut checks = display().await;
        checks.push(service().await);
        checks.push(linger());
        checks
    }

    async fn display() -> Vec<Check> {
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
        [
            ("xvfb", report.xvfb, "sudo apt install xvfb"),
            (
                "chrome",
                report.chrome,
                "install Google Chrome from https://www.google.com/chrome/, or make its chrome-sandbox setuid root",
            ),
            ("xtest", report.xtest, "sudo apt install xvfb"),
            (
                "systemd-scope",
                report.systemd_scope,
                "loginctl enable-linger $USER, then log in again so the user systemd manager runs",
            ),
            (
                "user-namespaces",
                report.user_namespaces,
                "sudo sysctl -w user.max_user_namespaces=15000 or sudo sysctl -w kernel.unprivileged_userns_clone=1, whichever the detail names",
            ),
        ]
        .into_iter()
        .map(|(name, check, fix)| match check {
            DisplayCheck::Ok => Check::ok(name, false, "available".to_owned()),
            DisplayCheck::Missing(reason) => Check::missing(name, false, reason, Some(fix)),
        })
        .collect()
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
            Check::missing(NAME, false, detail, Some(START_DAEMON))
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
