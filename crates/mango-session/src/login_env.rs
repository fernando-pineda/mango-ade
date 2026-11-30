use std::io;
use std::path::{Path, PathBuf};
use std::process::{ExitStatus, Stdio};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use pty_process::Size as PtySize;
use rustix::process::{Pid, Signal, kill_process_group};
use serde::{Deserialize, Serialize};
use tokio::io::AsyncReadExt;
use tokio::process::{Child, ChildStdout};
use tokio::sync::watch;

use crate::holder::SESSION_ENV_REMOVED;

pub const LOGIN_ENV_REREAD: Duration = Duration::from_secs(60);
const SHELL_LIMIT: Duration = Duration::from_secs(20);
const NOISE_DRAIN: Duration = Duration::from_millis(500);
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
    #[serde(default)]
    pub kept: bool,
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
pub(crate) struct LoginEnv(watch::Receiver<Option<Env>>);

impl LoginEnv {
    pub(crate) fn start(shell: Option<PathBuf>, state_dir: &Path) -> Self {
        let (readings, env) = watch::channel(None);
        tokio::spawn(keep_reading(
            shell,
            state_dir.join(STATUS_FILE),
            readings,
            LOGIN_ENV_REREAD,
        ));
        Self(env)
    }

    pub(crate) async fn current(&self) -> Env {
        let mut env = self.0.clone();
        env.wait_for(Option::is_some)
            .await
            .map(|env| env.clone().unwrap_or_default())
            .unwrap_or_default()
    }
}

async fn keep_reading(
    shell: Option<PathBuf>,
    status_file: PathBuf,
    readings: watch::Sender<Option<Env>>,
    every: Duration,
) {
    let Some(shell) = shell else {
        publish(
            &readings,
            &status_file,
            None,
            Err(LoginEnvError::NoShell),
            Duration::ZERO,
            false,
        );
        return;
    };
    let mut failing = false;
    loop {
        let started = Instant::now();
        let read = run_login_shell(&shell).await;
        failing = publish(
            &readings,
            &status_file,
            Some(&shell),
            read,
            started.elapsed(),
            failing,
        );
        tokio::select! {
            () = tokio::time::sleep(every) => {}
            () = readings.closed() => return,
        }
    }
}

fn publish(
    readings: &watch::Sender<Option<Env>>,
    status_file: &Path,
    shell: Option<&Path>,
    read: Result<Env, LoginEnvError>,
    elapsed: Duration,
    was_failing: bool,
) -> bool {
    let has_login_env = readings
        .borrow()
        .as_ref()
        .is_some_and(|env| !env.is_empty());
    let status = LoginEnvStatus {
        shell: shell.map(Path::to_owned),
        error: read.as_ref().err().map(ToString::to_string),
        variables: read.as_ref().map_or(0, Vec::len),
        millis: u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX),
        kept: read.is_err() && has_login_env,
    };
    if let Err(error) = write_status(status_file, &status) {
        eprintln!("cannot write {}: {error}", status_file.display());
    }
    match read {
        Ok(env) => {
            readings.send_replace(Some(env));
            false
        }
        Err(error) => {
            if !was_failing {
                let source = if status.kept {
                    "the earlier login"
                } else {
                    "the daemon"
                };
                eprintln!("sessions keep {source} environment: {error}");
            }
            readings.send_if_modified(|env| {
                let first = env.is_none();
                env.get_or_insert_with(Vec::new);
                first
            });
            true
        }
    }
}

fn write_status(status_file: &Path, status: &LoginEnvStatus) -> io::Result<()> {
    let staged = status_file.with_extension("new");
    std::fs::write(
        &staged,
        serde_json::to_vec(status).map_err(io::Error::other)?,
    )?;
    std::fs::rename(&staged, status_file)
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

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    use super::*;

    struct FakeShell {
        dir: PathBuf,
        shell: PathBuf,
        profile: PathBuf,
    }

    impl FakeShell {
        fn new(name: &str, profile: &str) -> Self {
            let dir =
                std::env::temp_dir().join(format!("mango-login-env-{name}-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            let profile_path = dir.join("profile");
            std::fs::write(&profile_path, profile).unwrap();
            let shell = dir.join("shell");
            std::fs::write(
                &shell,
                format!(
                    "#!/bin/sh\n. {}\nexec /bin/sh -c \"$4\"\n",
                    profile_path.display()
                ),
            )
            .unwrap();
            std::fs::set_permissions(&shell, std::fs::Permissions::from_mode(0o755)).unwrap();
            Self {
                dir,
                shell,
                profile: profile_path,
            }
        }

        fn edit_profile(&self, profile: &str) {
            let staged = self.profile.with_extension("new");
            std::fs::write(&staged, profile).unwrap();
            std::fs::rename(&staged, &self.profile).unwrap();
        }

        fn read_every(&self, every: Duration) -> LoginEnv {
            let (readings, env) = watch::channel(None);
            tokio::spawn(keep_reading(
                Some(self.shell.clone()),
                self.dir.join(STATUS_FILE),
                readings,
                every,
            ));
            LoginEnv(env)
        }
    }

    impl Drop for FakeShell {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn mark(env: &Env) -> Option<&str> {
        env.iter()
            .find_map(|(key, value)| (key == "MARK").then_some(value.as_str()))
    }

    #[tokio::test]
    async fn an_edited_startup_file_reaches_new_sessions_without_a_restart() {
        let fake = FakeShell::new("edited", "export MARK=first\n");
        let env = fake.read_every(Duration::from_millis(100));
        assert_eq!(mark(&env.current().await), Some("first"));

        fake.edit_profile("export MARK=second\n");

        let deadline = Instant::now() + Duration::from_secs(10);
        while mark(&env.current().await) != Some("second") {
            assert!(
                Instant::now() < deadline,
                "the edit never reached a reading"
            );
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    #[tokio::test]
    async fn a_session_does_not_wait_for_a_reading_after_the_first() {
        let fake = FakeShell::new("busy", "sleep 1\nexport MARK=read\n");
        let env = fake.read_every(Duration::ZERO);
        assert_eq!(mark(&env.current().await), Some("read"));

        for _ in 0..5 {
            let started = Instant::now();
            assert_eq!(mark(&env.current().await), Some("read"));
            assert!(
                started.elapsed() < Duration::from_millis(100),
                "{:?}",
                started.elapsed()
            );
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
    }

    #[tokio::test]
    async fn a_failed_reading_keeps_the_earlier_login_environment() {
        let fake = FakeShell::new("failed", "export MARK=good\n");
        let env = fake.read_every(Duration::from_millis(100));
        assert_eq!(mark(&env.current().await), Some("good"));

        fake.edit_profile("exit 1\n");

        let deadline = Instant::now() + Duration::from_secs(10);
        while !read_login_env_status(&fake.dir)
            .unwrap()
            .is_some_and(|status| status.kept)
        {
            assert!(Instant::now() < deadline, "no failed reading was recorded");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert_eq!(mark(&env.current().await), Some("good"));
    }
}
