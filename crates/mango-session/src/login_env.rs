use std::io;
use std::path::{Path, PathBuf};
use std::process::{ExitStatus, Stdio};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use pty_process::Size as PtySize;
use rustix::process::{Pid, Signal, kill_process_group};
use serde::{Deserialize, Serialize};
use tokio::io::AsyncReadExt;
use tokio::process::{Child, ChildStdout};
use tokio::sync::watch;

use crate::holder::SESSION_ENV_REMOVED;

const SESSION_WAIT: Duration = Duration::from_secs(2);
const SHELL_LIMIT: Duration = Duration::from_secs(20);
const NOISE_DRAIN: Duration = Duration::from_millis(500);
const FRESH: Duration = Duration::from_secs(10);
const START_LINE: &[u8] = b"MANGO-LOGIN-ENV-START\n";
const END_LINE: &[u8] = b"\0MANGO-LOGIN-ENV-END\n";
const SCRIPT: &str =
    "printf '%s\\n' MANGO-LOGIN-ENV-START; /usr/bin/env -0; printf '%s\\n' MANGO-LOGIN-ENV-END";
const DROPPED: [&str; 5] = ["_", "SHLVL", "PWD", "OLDPWD", "GPG_TTY"];
const NOISE_KEPT: usize = 2048;
const NOISE_LINES: usize = 3;
const STATUS_FILE: &str = "login-env.json";

pub(crate) type Env = Vec<(String, String)>;

#[derive(Debug, Serialize, Deserialize)]
pub struct LoginEnvStatus {
    pub shell: Option<PathBuf>,
    pub error: Option<String>,
    pub variables: usize,
    pub millis: u64,
    pub slow: bool,
}

pub fn read_login_env_status(state_dir: &Path) -> io::Result<Option<LoginEnvStatus>> {
    match std::fs::read(state_dir.join(STATUS_FILE)) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(io::Error::other),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

#[derive(Debug, thiserror::Error)]
enum LoginEnvError {
    #[error("SHELL is not set for the daemon")]
    NoShell,
    #[error("cannot start the login shell: {0}")]
    Pty(#[from] pty_process::Error),
    #[error("cannot read the login shell output: {0}")]
    Read(#[from] io::Error),
    #[error("the login shell did not finish within {}s; last output: {noise}", SHELL_LIMIT.as_secs())]
    Timeout { noise: String },
    #[error(
        "the login shell exited ({status}) without printing its environment; last output: {noise}"
    )]
    NoEnvironment { status: ExitStatus, noise: String },
}

#[derive(Clone)]
pub(crate) struct LoginEnv(Arc<Shared>);

struct Shared {
    shell: Option<PathBuf>,
    status_file: PathBuf,
    state: Mutex<State>,
    finished: watch::Sender<()>,
}

#[derive(Default)]
struct State {
    env: Option<Env>,
    running: bool,
    finished_at: Option<Instant>,
    waited_out: bool,
}

impl LoginEnv {
    pub(crate) fn new(shell: Option<PathBuf>, state_dir: &Path) -> Self {
        Self(Arc::new(Shared {
            shell,
            status_file: state_dir.join(STATUS_FILE),
            state: Mutex::new(State::default()),
            finished: watch::Sender::new(()),
        }))
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.0.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn refresh(&self) {
        let mut state = self.state();
        let fresh = state
            .finished_at
            .is_some_and(|finished| finished.elapsed() < FRESH);
        if state.running || fresh {
            return;
        }
        state.running = true;
        state.waited_out = false;
        tokio::spawn(self.clone().resolve());
    }

    pub(crate) async fn current(&self) -> Env {
        let mut finished = self.0.finished.subscribe();
        self.refresh();
        let wait = {
            let state = self.state();
            state.env.is_none() && state.running && !state.waited_out
        };
        if wait
            && tokio::time::timeout(SESSION_WAIT, finished.changed())
                .await
                .is_err()
        {
            self.state().waited_out = true;
            eprintln!(
                "the login shell takes longer than {}s; sessions start with the daemon environment until it answers",
                SESSION_WAIT.as_secs()
            );
        }
        self.state().env.clone().unwrap_or_default()
    }

    async fn resolve(self) {
        let started = Instant::now();
        let resolved = match &self.0.shell {
            Some(shell) => run_login_shell(shell).await,
            None => Err(LoginEnvError::NoShell),
        };
        let elapsed = started.elapsed();
        let status = LoginEnvStatus {
            shell: self.0.shell.clone(),
            error: resolved.as_ref().err().map(ToString::to_string),
            variables: resolved.as_ref().map_or(0, Vec::len),
            millis: u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX),
            slow: elapsed > SESSION_WAIT,
        };
        if let Some(error) = &status.error {
            eprintln!("sessions keep the daemon environment: {error}");
        }
        if let Err(error) = self.write_status(&status) {
            eprintln!("cannot write {}: {error}", self.0.status_file.display());
        }
        {
            let mut state = self.state();
            state.running = false;
            state.finished_at = Some(Instant::now());
            if let Ok(env) = resolved {
                state.env = Some(env);
            }
        }
        self.0.finished.send_replace(());
    }

    fn write_status(&self, status: &LoginEnvStatus) -> io::Result<()> {
        let staged = self.0.status_file.with_extension("new");
        std::fs::write(
            &staged,
            serde_json::to_vec(status).map_err(io::Error::other)?,
        )?;
        std::fs::rename(&staged, &self.0.status_file)
    }
}

async fn run_login_shell(shell: &Path) -> Result<Env, LoginEnvError> {
    let (pty, pts) = pty_process::open()?;
    pty.resize(PtySize::new(24, 80))?;
    let mut command = pty_process::Command::new(shell)
        .args(["-l", "-i", "-c", SCRIPT])
        .stdout(Stdio::piped())
        .env("TERM", "xterm-256color")
        .env("COLORTERM", "truecolor");
    for key in SESSION_ENV_REMOVED {
        command = command.env_remove(key);
    }
    if let Some(home) = std::env::var_os("HOME") {
        command = command.current_dir(home);
    }
    let mut child = command.spawn(pts)?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| io::Error::other("the login shell stdout is not piped"))?;
    let noise = Arc::new(Mutex::new(Vec::new()));
    let mut drain = tokio::spawn(keep_last_output(pty, noise.clone()));
    let collected = match tokio::time::timeout(SHELL_LIMIT, collect(&mut child, stdout)).await {
        Ok(collected) => Some(collected?),
        Err(_) => {
            stop(&mut child).await?;
            None
        }
    };
    let status = match collected {
        Some((output, status)) => match parse_env(&output) {
            Some(env) => {
                drain.abort();
                return Ok(env);
            }
            None => Some(status),
        },
        None => None,
    };
    if tokio::time::timeout(NOISE_DRAIN, &mut drain).await.is_err() {
        drain.abort();
    }
    let noise = noise_text(&noise.lock().unwrap_or_else(PoisonError::into_inner));
    Err(match status {
        Some(status) => LoginEnvError::NoEnvironment { status, noise },
        None => LoginEnvError::Timeout { noise },
    })
}

async fn collect(child: &mut Child, mut stdout: ChildStdout) -> io::Result<(Vec<u8>, ExitStatus)> {
    let mut output = Vec::new();
    let mut chunk = [0; 8192];
    loop {
        let count = stdout.read(&mut chunk).await?;
        output.extend_from_slice(&chunk[..count]);
        if count == 0 || find(&output, END_LINE).is_some() {
            break;
        }
    }
    Ok((output, child.wait().await?))
}

async fn stop(child: &mut Child) -> io::Result<()> {
    if let Some(group) = child
        .id()
        .and_then(|pid| i32::try_from(pid).ok())
        .and_then(Pid::from_raw)
    {
        kill_process_group(group, Signal::KILL)?;
    }
    child.wait().await.map(drop)
}

async fn keep_last_output(mut pty: pty_process::Pty, kept: Arc<Mutex<Vec<u8>>>) {
    let mut chunk = [0; 4096];
    while let Ok(count @ 1..) = pty.read(&mut chunk).await {
        let mut kept = kept.lock().unwrap_or_else(PoisonError::into_inner);
        kept.extend_from_slice(&chunk[..count]);
        let excess = kept.len().saturating_sub(NOISE_KEPT);
        kept.drain(..excess);
    }
}

fn noise_text(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    let last = &lines[lines.len().saturating_sub(NOISE_LINES)..];
    if last.is_empty() {
        return "none".to_owned();
    }
    last.join(" / ")
}

fn parse_env(output: &[u8]) -> Option<Env> {
    let end = find(output, END_LINE)?;
    let start = rfind(&output[..end], START_LINE)? + START_LINE.len();
    Some(
        output[start..end]
            .split(|&byte| byte == 0)
            .filter_map(|entry| std::str::from_utf8(entry).ok()?.split_once('='))
            .filter(|(key, _)| !key.is_empty() && !DROPPED.contains(key))
            .map(|(key, value)| (key.to_owned(), value.to_owned()))
            .collect(),
    )
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

fn rfind(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .rposition(|window| window == needle)
}
