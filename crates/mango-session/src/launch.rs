use std::ffi::OsString;
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom};
use std::os::unix::fs::OpenOptionsExt;
use std::path::PathBuf;
use std::process::Stdio;

use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};

use mango_protocol::session::SessionId;

use crate::dir::SessionDir;
use crate::identity::scope_unit;
use crate::wire::{HolderSpec, SpecError, write_spec};

const READY_LINE: &str = "ready\n";
const LOG_EXCERPT: u64 = 2048;

#[derive(Debug, Clone)]
pub struct HolderCommand {
    pub program: PathBuf,
    pub args: Vec<OsString>,
}

#[derive(Debug, thiserror::Error)]
pub(crate) enum LaunchError {
    #[error(transparent)]
    Spec(#[from] SpecError),
    #[error("cannot open the holder log: {0}")]
    Log(io::Error),
    #[error("cannot start the holder: {0}")]
    Spawn(io::Error),
    #[error("the holder did not start: {0}")]
    NotReady(String),
    #[error("cannot read random bytes: {0}")]
    Random(getrandom::Error),
}

pub(crate) async fn launch(
    holder: &HolderCommand,
    session: SessionId,
    dir: &SessionDir,
    spec: &HolderSpec,
) -> Result<(), LaunchError> {
    write_spec(dir, spec)?;
    let log = OpenOptions::new()
        .create(true)
        .append(true)
        .mode(0o600)
        .open(dir.holder_log())
        .map_err(LaunchError::Log)?;
    let mut child = holder_command(holder, session)?
        .arg(dir.path())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(log)
        .spawn()
        .map_err(LaunchError::Spawn)?;
    let ready = read_ready_line(&mut child).await;
    tokio::spawn(reap(child));
    match ready {
        Ok(line) if line == READY_LINE => Ok(()),
        Ok(_) => Err(LaunchError::NotReady(log_excerpt(dir))),
        Err(error) => Err(LaunchError::NotReady(format!(
            "{error}; {}",
            log_excerpt(dir)
        ))),
    }
}

fn holder_command(holder: &HolderCommand, session: SessionId) -> Result<Command, LaunchError> {
    let mut command = if std::env::var_os("INVOCATION_ID").is_some() {
        let unit = scope_unit(session).map_err(LaunchError::Random)?;
        let mut scoped = Command::new("systemd-run");
        scoped
            .args(["--user", "--scope", "--quiet", "--collect"])
            .arg(format!("--unit={unit}"))
            .arg("--")
            .arg(&holder.program);
        scoped
    } else {
        Command::new(&holder.program)
    };
    command.args(&holder.args);
    Ok(command)
}

async fn read_ready_line(child: &mut Child) -> io::Result<String> {
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| io::Error::other("holder stdout is not piped"))?;
    let mut line = String::new();
    BufReader::new(stdout).read_line(&mut line).await?;
    Ok(line)
}

async fn reap(mut child: Child) {
    if let Err(error) = child.wait().await {
        eprintln!("waiting for a holder failed: {error}");
    }
}

fn log_excerpt(dir: &SessionDir) -> String {
    let path = dir.holder_log();
    let read = || -> io::Result<String> {
        let mut file = File::open(&path)?;
        let len = file.metadata()?.len();
        file.seek(SeekFrom::Start(len.saturating_sub(LOG_EXCERPT)))?;
        let mut tail = Vec::new();
        file.read_to_end(&mut tail)?;
        Ok(String::from_utf8_lossy(&tail).trim().to_owned())
    };
    read().unwrap_or_else(|error| format!("holder log {} unreadable: {error}", path.display()))
}
