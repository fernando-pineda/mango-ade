use std::io;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;

use clap::Args;
use tokio::process::Command;

use crate::command::{CommandError, capture};

const RELEASES: &str = "https://github.com/fernando-pineda/mango-ade/releases/latest/download";
const STAGED: &str = ".mango-update";

#[derive(Args)]
pub struct UpdateArgs {
    #[arg(long, value_name = "URL", default_value = RELEASES)]
    from: String,
}

pub async fn run(args: UpdateArgs) -> Result<(), CommandError> {
    let installed = std::env::current_exe().map_err(|source| CommandError::Io {
        action: "locate the mango binary",
        source,
    })?;
    #[cfg(target_os = "macos")]
    refuse_app_bundle(&installed)?;
    let staged = installed.with_file_name(STAGED);
    let url = format!(
        "{}/mango-{}-{}",
        args.from.trim_end_matches('/'),
        std::env::consts::OS,
        std::env::consts::ARCH
    );
    let version = match stage(&url, &staged).await {
        Ok(version) => version,
        Err(error) => {
            if let Err(leftover) = discard(&staged) {
                eprintln!("mango: {leftover}");
            }
            return Err(error);
        }
    };
    let current = format!("mango {}", env!("CARGO_PKG_VERSION"));
    if version == current {
        discard(&staged)?;
        println!("{current} is up to date");
        return Ok(());
    }
    #[cfg(target_os = "linux")]
    let restart = service_runs(&installed).await;
    std::fs::rename(&staged, &installed).map_err(|source| CommandError::Write {
        path: installed.clone(),
        source,
    })?;
    println!("{current} -> {version}");
    #[cfg(target_os = "linux")]
    if restart {
        capture(Command::new("systemctl").args(["--user", "restart", "mango.service"])).await?;
        println!("restarted mango.service");
    }
    #[cfg(target_os = "macos")]
    println!("the Local daemon runs the Mango app's own mango; update the app to update it");
    Ok(())
}

async fn stage(url: &str, staged: &Path) -> Result<String, CommandError> {
    capture(
        Command::new("curl")
            .args(["-fsSL", "-o"])
            .arg(staged)
            .arg(url),
    )
    .await
    .map_err(|error| CommandError::Update(format!("cannot download {url}: {error}")))?;
    std::fs::set_permissions(staged, std::fs::Permissions::from_mode(0o755)).map_err(|source| {
        CommandError::Write {
            path: staged.to_owned(),
            source,
        }
    })?;
    let version = capture(Command::new(staged).arg("--version"))
        .await
        .map_err(|error| {
            CommandError::Update(format!("the download from {url} does not run: {error}"))
        })?;
    Ok(version.trim().to_owned())
}

fn discard(staged: &Path) -> Result<(), CommandError> {
    match std::fs::remove_file(staged) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(source) => Err(CommandError::Write {
            path: staged.to_owned(),
            source,
        }),
    }
}

#[cfg(target_os = "macos")]
fn refuse_app_bundle(installed: &Path) -> Result<(), CommandError> {
    if installed
        .ancestors()
        .any(|dir| dir.extension().is_some_and(|extension| extension == "app"))
    {
        return Err(CommandError::Update(format!(
            "{} belongs to the Mango app; update the app instead",
            installed.display()
        )));
    }
    Ok(())
}

#[cfg(target_os = "linux")]
async fn service_runs(installed: &Path) -> bool {
    let main_pid = capture(Command::new("systemctl").args([
        "--user",
        "show",
        "mango.service",
        "--property=MainPID",
        "--value",
    ]))
    .await;
    match main_pid {
        Ok(pid) => std::fs::read_link(format!("/proc/{}/exe", pid.trim()))
            .is_ok_and(|running| running == installed),
        Err(error) => {
            eprintln!(
                "mango: cannot ask systemd whether mango.service runs {}: {error}; restart the daemon yourself if it does",
                installed.display()
            );
            false
        }
    }
}
