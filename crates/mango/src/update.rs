use std::io;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;

use clap::Args;
use mango_host::tools_update::{
    MAX_TOOLS_BYTES, ScratchDir, TOOLS_ASSET, ToolsEnv, ToolsUpdate, install_tools_tarball,
};
use tokio::process::Command;

use crate::command::{CommandError, capture};
use crate::updater::{find_checksum, sha256_hex};

const RELEASES: &str = "https://github.com/fernando-pineda/mango-ade/releases/latest/download";
const STAGED: &str = ".mango-update";
const CHECKSUMS: &str = "SHA256SUMS.txt";
const DOWNLOAD_SECONDS: u64 = 120;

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
        update_tools(&args.from, &installed).await;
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
    update_tools(&args.from, &installed).await;
    Ok(())
}

async fn update_tools(from: &str, installed: &Path) {
    match install_tools(from, installed).await {
        Ok(update) if !update.is_empty() => println!("updated {update}"),
        Ok(_) => {}
        Err(error) => {
            eprintln!("mango: mango-tools and the mango skill stay as they were: {error}")
        }
    }
}

async fn install_tools(from: &str, installed: &Path) -> Result<ToolsUpdate, String> {
    let env = ToolsEnv::from_process(installed.parent()).map_err(|error| error.to_string())?;
    if !env.wants_update() {
        return Ok(ToolsUpdate::default());
    }
    let scratch = ScratchDir::create().map_err(|error| error.to_string())?;
    let base = from.trim_end_matches('/');
    let tgz = scratch.path().join(TOOLS_ASSET);
    download(&format!("{base}/{TOOLS_ASSET}"), &tgz, MAX_TOOLS_BYTES)
        .await
        .map_err(|error| format!("this release has no usable {TOOLS_ASSET}: {error}"))?;
    let sums = scratch.path().join(CHECKSUMS);
    if download(&format!("{base}/{CHECKSUMS}"), &sums, MAX_TOOLS_BYTES)
        .await
        .is_ok()
    {
        verify(&tgz, &sums)?;
    }
    install_tools_tarball(&tgz, &env)
        .await
        .map_err(|error| error.to_string())
}

async fn download(url: &str, into: &Path, max_bytes: u64) -> Result<(), CommandError> {
    capture(
        Command::new("curl")
            .args(["-fsSL", "--max-time"])
            .arg(DOWNLOAD_SECONDS.to_string())
            .arg("--max-filesize")
            .arg(max_bytes.to_string())
            .arg("-o")
            .arg(into)
            .arg(url),
    )
    .await
    .map(drop)
}

fn verify(tgz: &Path, sums: &Path) -> Result<(), String> {
    let listed = std::fs::read_to_string(sums)
        .map_err(|error| format!("cannot read {CHECKSUMS}: {error}"))?;
    let expected = find_checksum(Some(&listed), None, TOOLS_ASSET)
        .ok_or_else(|| format!("{CHECKSUMS} has no checksum for {TOOLS_ASSET}"))?;
    let archive =
        std::fs::read(tgz).map_err(|error| format!("cannot read {TOOLS_ASSET}: {error}"))?;
    let actual = sha256_hex(&archive);
    if actual == expected {
        return Ok(());
    }
    Err(format!(
        "SHA-256 mismatch for {TOOLS_ASSET}: expected {expected}, got {actual}"
    ))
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
