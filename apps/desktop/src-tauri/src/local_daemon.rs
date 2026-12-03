use std::fs::{File, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use mango_transport::{default_socket_path, default_state_root, prepare_private_dir};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

const STARTUP_TIMEOUT: Duration = Duration::from_secs(5);
const POLL_INTERVAL: Duration = Duration::from_millis(150);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DaemonStartupIssue {
    AppTranslocated {
        path: String,
        log_path: Option<String>,
    },
    StartFailed {
        message: String,
        log_path: Option<String>,
    },
}

#[derive(Clone, Default)]
pub struct Diagnostics(Arc<Mutex<Option<DaemonStartupIssue>>>);

impl Diagnostics {
    pub fn current(&self) -> Option<DaemonStartupIssue> {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    fn set(&self, issue: Option<DaemonStartupIssue>) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = issue;
    }
}

pub fn is_app_translocated(path: &Path) -> bool {
    path.components()
        .any(|component| component.as_os_str() == "AppTranslocation")
}

pub fn daemon_args(remote_access: bool) -> &'static [&'static str] {
    if remote_access {
        &["daemon"]
    } else {
        &["daemon", "--local"]
    }
}

pub fn ensure_running(app: AppHandle, program: &Path, remote_access: bool) -> Diagnostics {
    let diagnostics = Diagnostics::default();
    let socket = match default_socket_path() {
        Ok(socket) => socket,
        Err(error) => {
            let message = format!("Cannot resolve local daemon socket path: {error}");
            eprintln!("local daemon not started: {error}");
            diagnostics.set(Some(DaemonStartupIssue::StartFailed {
                message,
                log_path: None,
            }));
            return diagnostics;
        }
    };
    let root = match default_state_root() {
        Ok(root) => root,
        Err(error) => {
            let message = format!("Cannot resolve local daemon state directory: {error}");
            eprintln!("local daemon not started: {error}");
            diagnostics.set(Some(DaemonStartupIssue::StartFailed {
                message,
                log_path: None,
            }));
            return diagnostics;
        }
    };
    let log_path = root.join("daemon.log");

    if cfg!(target_os = "macos")
        && let Ok(exe) = std::env::current_exe()
        && let Some(issue) = check_translocation(&exe, &log_path)
    {
        diagnostics.set(Some(issue));
        return diagnostics;
    }

    if UnixStream::connect(&socket).is_ok() {
        return diagnostics;
    }

    match spawn_daemon(program, &socket, &log_path, remote_access) {
        Ok(daemon) => {
            let diagnostics_bg = diagnostics.clone();
            let program_owned = program.to_path_buf();
            std::thread::spawn(move || {
                if let Some(issue) = wait_for_daemon_socket(
                    daemon,
                    &program_owned,
                    &socket,
                    &log_path,
                    STARTUP_TIMEOUT,
                    POLL_INTERVAL,
                ) {
                    diagnostics_bg.set(Some(issue.clone()));
                    if let Err(error) = app.emit("local-daemon-issue", Some(&issue)) {
                        eprintln!("local daemon issue not delivered: {error}");
                    }
                }
            });
        }
        Err(issue) => {
            diagnostics.set(Some(issue));
        }
    }

    diagnostics
}

pub async fn restart_local_daemon(
    app: &AppHandle,
    program: &Path,
    remote_access: bool,
    diagnostics: &Diagnostics,
) -> Result<(), String> {
    let socket = default_socket_path().map_err(|error| error.to_string())?;
    let root = default_state_root().map_err(|error| error.to_string())?;
    let log_path = root.join("daemon.log");
    let result = restart_daemon_at(program, &socket, &log_path, remote_access).await;
    let issue = result.as_ref().err().cloned();
    diagnostics.set(issue.clone());
    if let Err(error) = app.emit("local-daemon-issue", issue.as_ref()) {
        eprintln!("local daemon issue not delivered: {error}");
    }
    result.map_err(|issue| match issue {
        DaemonStartupIssue::AppTranslocated { path, .. } => {
            format!("local daemon cannot start from {path}")
        }
        DaemonStartupIssue::StartFailed { message, .. } => message,
    })
}

pub async fn restart_daemon_at(
    program: &Path,
    socket: &Path,
    log_path: &Path,
    remote_access: bool,
) -> Result<(), DaemonStartupIssue> {
    restart_daemon_at_with_stop_timeout(program, socket, log_path, remote_access, STARTUP_TIMEOUT)
        .await
}

async fn restart_daemon_at_with_stop_timeout(
    program: &Path,
    socket: &Path,
    log_path: &Path,
    remote_access: bool,
    stop_timeout: Duration,
) -> Result<(), DaemonStartupIssue> {
    stop_daemon_at(socket, log_path, remote_access, stop_timeout).await?;
    let program = program.to_path_buf();
    let socket = socket.to_path_buf();
    let log_path = log_path.to_path_buf();
    let log_for_error = log_path.display().to_string();
    tokio::task::spawn_blocking(move || {
        let daemon = spawn_daemon(&program, &socket, &log_path, remote_access)?;
        match wait_for_daemon_socket(
            daemon,
            &program,
            &socket,
            &log_path,
            STARTUP_TIMEOUT,
            POLL_INTERVAL,
        ) {
            Some(issue) => Err(issue),
            None => Ok(()),
        }
    })
    .await
    .map_err(|error| DaemonStartupIssue::StartFailed {
        message: format!("Cannot join local daemon startup task: {error}"),
        log_path: Some(log_for_error),
    })?
}

async fn stop_daemon_at(
    socket: &Path,
    log_path: &Path,
    remote_access: bool,
    timeout: Duration,
) -> Result<(), DaemonStartupIssue> {
    let Ok(stream) = tokio::net::UnixStream::connect(socket).await else {
        return Ok(());
    };
    let pid = stream
        .peer_cred()
        .ok()
        .and_then(|credentials| credentials.pid());
    drop(stream);
    let Some(pid) = pid else {
        return Ok(());
    };
    let stopping = format!(
        "[mango-desktop] stopping local daemon pid {pid} to apply remote_access={remote_access}"
    );
    eprintln!("{stopping}");
    append_log_line(log_path, &stopping);
    let _ = tokio::process::Command::new("/bin/kill")
        .args(["-TERM", &pid.to_string()])
        .status()
        .await;
    let deadline = Instant::now() + timeout;
    loop {
        if tokio::net::UnixStream::connect(socket).await.is_err() {
            return Ok(());
        }
        let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
            break;
        };
        tokio::time::sleep(POLL_INTERVAL.min(remaining)).await;
    }
    let message = "Local daemon did not stop in time to apply remote access change.".to_owned();
    eprintln!("[mango-desktop] {message}");
    append_log_line(log_path, &format!("[mango-desktop] {message}"));
    Err(DaemonStartupIssue::StartFailed {
        message,
        log_path: Some(log_path.display().to_string()),
    })
}

fn check_translocation(exe: &Path, log_path: &Path) -> Option<DaemonStartupIssue> {
    if !is_app_translocated(exe) {
        return None;
    }
    let exe_str = exe.display().to_string();
    let msg = format!(
        "[mango-desktop] refusing to start local daemon under macOS AppTranslocation ({exe_str}); move Mango.app to /Applications or ~/Applications and relaunch"
    );
    eprintln!("{msg}");
    append_log_line(log_path, &msg);
    Some(DaemonStartupIssue::AppTranslocated {
        path: exe_str,
        log_path: Some(log_path.display().to_string()),
    })
}

fn spawn_daemon(
    program: &Path,
    socket: &Path,
    log_path: &Path,
    remote_access: bool,
) -> Result<Child, DaemonStartupIssue> {
    let log_str = log_path.display().to_string();
    let mut log = open_log_at(log_path).map_err(|error| {
        let message = format!("Cannot open daemon log {log_str}: {error}");
        eprintln!("{message}");
        DaemonStartupIssue::StartFailed {
            message,
            log_path: Some(log_str.clone()),
        }
    })?;
    let _ = writeln!(
        log,
        "[mango-desktop] starting local daemon {} for socket {}",
        program.display(),
        socket.display()
    );
    let stderr_log = log.try_clone().map_err(|error| {
        let message = format!("Cannot prepare daemon log descriptor {log_str}: {error}");
        eprintln!("{message}");
        DaemonStartupIssue::StartFailed {
            message,
            log_path: Some(log_str.clone()),
        }
    })?;
    Command::new(program)
        .args(daemon_args(remote_access))
        .stdin(Stdio::null())
        .stdout(log)
        .stderr(stderr_log)
        .process_group(0)
        .spawn()
        .map_err(|error| {
            let message = format!("Cannot start local daemon {}: {error}", program.display());
            eprintln!("{message}");
            append_log_line(log_path, &format!("[mango-desktop] {message}"));
            DaemonStartupIssue::StartFailed {
                message,
                log_path: Some(log_str),
            }
        })
}

fn wait_for_daemon_socket(
    mut daemon: Child,
    program: &Path,
    socket: &Path,
    log_path: &Path,
    timeout: Duration,
    poll_interval: Duration,
) -> Option<DaemonStartupIssue> {
    let log_str = log_path.display().to_string();
    let deadline = Instant::now() + timeout;
    loop {
        if UnixStream::connect(socket).is_ok() {
            append_log_line(
                log_path,
                &format!(
                    "[mango-desktop] local daemon listening on {}",
                    socket.display()
                ),
            );
            std::thread::spawn(move || {
                let _ = daemon.wait();
            });
            return None;
        }
        match daemon.try_wait() {
            Ok(Some(status)) => {
                let message = format!(
                    "Local daemon {} exited before ready ({status}).",
                    program.display()
                );
                eprintln!("{message}");
                append_log_line(log_path, &format!("[mango-desktop] {message}"));
                return Some(DaemonStartupIssue::StartFailed {
                    message,
                    log_path: Some(log_str),
                });
            }
            Ok(None) => {}
            Err(error) => {
                let message = format!("Cannot check local daemon status: {error}");
                eprintln!("{message}");
                append_log_line(log_path, &format!("[mango-desktop] {message}"));
                std::thread::spawn(move || {
                    let _ = daemon.wait();
                });
                return Some(DaemonStartupIssue::StartFailed {
                    message,
                    log_path: Some(log_str),
                });
            }
        }
        let now = Instant::now();
        if now >= deadline {
            break;
        }
        std::thread::sleep(poll_interval.min(deadline - now));
    }

    std::thread::spawn(move || {
        let _ = daemon.wait();
    });
    let message = format!(
        "Timed out after {:.1}s waiting for local daemon socket {}.",
        timeout.as_secs_f32(),
        socket.display()
    );
    eprintln!("{message}");
    append_log_line(log_path, &format!("[mango-desktop] {message}"));
    Some(DaemonStartupIssue::StartFailed {
        message,
        log_path: Some(log_str),
    })
}

fn append_log_line(log_path: &Path, line: &str) {
    if let Ok(mut file) = open_log_at(log_path) {
        let _ = writeln!(file, "{line}");
    }
}

fn open_log_at(log_path: &Path) -> io::Result<File> {
    if let Some(root) = log_path.parent() {
        prepare_private_dir(root).map_err(io::Error::other)?;
    }
    OpenOptions::new()
        .create(true)
        .append(true)
        .mode(0o600)
        .open(log_path)
}

#[cfg(test)]
mod tests {
    use std::os::unix::net::UnixListener;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::Duration;

    use super::{
        DaemonStartupIssue, check_translocation, daemon_args, is_app_translocated, spawn_daemon,
        wait_for_daemon_socket,
    };

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let path = PathBuf::from("/tmp").join(format!(
                "mg-ld-test-{}-{}",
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
    fn detects_macos_app_translocation_paths() {
        assert!(is_app_translocated(Path::new(
            "/private/var/folders/xx/yy/T/AppTranslocation/1234-ABCD/d/Mango.app/Contents/MacOS/mango-desktop"
        )));
        assert!(!is_app_translocated(Path::new(
            "/Applications/Mango.app/Contents/MacOS/mango-desktop"
        )));
        assert!(!is_app_translocated(Path::new(
            "/Users/fernando/Applications/Mango.app/Contents/MacOS/mango-desktop"
        )));
        assert!(!is_app_translocated(Path::new(
            "/Applications/MyAppTranslocation/Mango.app/Contents/MacOS/mango-desktop"
        )));
    }

    #[test]
    fn check_translocation_logs_and_reports_issue() {
        let dir = TempDir::new();
        let log_path = dir.0.join("state/daemon.log");
        let translocated = Path::new(
            "/private/var/folders/xx/yy/T/AppTranslocation/1234/d/Mango.app/Contents/MacOS/mango-desktop",
        );

        let issue = check_translocation(translocated, &log_path).expect("expected issue");
        assert_eq!(
            issue,
            DaemonStartupIssue::AppTranslocated {
                path: translocated.display().to_string(),
                log_path: Some(log_path.display().to_string()),
            }
        );
        let log = std::fs::read_to_string(&log_path).unwrap();
        assert!(log.contains("AppTranslocation"), "{log}");
        assert!(log.contains("/Applications"), "{log}");
    }

    #[test]
    fn missing_binary_logs_and_reports_start_failed() {
        let dir = TempDir::new();
        let socket = dir.0.join("mango.sock");
        let log_path = dir.0.join("state/daemon.log");
        let missing = dir.0.join("does-not-exist");

        let issue = spawn_daemon(&missing, &socket, &log_path, false).unwrap_err();
        match issue {
            DaemonStartupIssue::StartFailed {
                message,
                log_path: reported_log,
            } => {
                assert!(message.contains("Cannot start local daemon"), "{message}");
                assert_eq!(reported_log, Some(log_path.display().to_string()));
            }
            other => panic!("unexpected issue: {other:?}"),
        }
        let log = std::fs::read_to_string(&log_path).unwrap();
        assert!(log.contains("Cannot start local daemon"), "{log}");
    }

    #[test]
    fn early_exit_logs_stderr_and_reports_start_failed() {
        let dir = TempDir::new();
        let socket = dir.0.join("mango.sock");
        let log_path = dir.0.join("state/daemon.log");
        let script = dir.0.join("fail.sh");
        std::fs::write(&script, "#!/bin/sh\necho 'daemon boot error' >&2\nexit 2\n").unwrap();
        let child = std::process::Command::new("/bin/sh")
            .arg(&script)
            .stdout(super::open_log_at(&log_path).unwrap())
            .stderr(super::open_log_at(&log_path).unwrap())
            .spawn()
            .unwrap();

        let issue = wait_for_daemon_socket(
            child,
            &script,
            &socket,
            &log_path,
            Duration::from_secs(2),
            Duration::from_millis(20),
        )
        .expect("expected failure issue");

        match issue {
            DaemonStartupIssue::StartFailed { message, .. } => {
                assert!(message.contains("exited before ready"), "{message}");
            }
            other => panic!("unexpected issue: {other:?}"),
        }
        let log = std::fs::read_to_string(&log_path).unwrap();
        assert!(log.contains("daemon boot error"), "{log}");
        assert!(log.contains("exited before ready"), "{log}");
    }

    #[test]
    fn timeout_waiting_for_socket_logs_and_reports_start_failed() {
        let dir = TempDir::new();
        let socket = dir.0.join("mango.sock");
        let log_path = dir.0.join("state/daemon.log");
        let child = std::process::Command::new("/bin/sh")
            .args(["-c", "sleep 0.25"])
            .spawn()
            .unwrap();

        let issue = wait_for_daemon_socket(
            child,
            Path::new("mango"),
            &socket,
            &log_path,
            Duration::from_millis(80),
            Duration::from_millis(20),
        )
        .expect("expected timeout issue");

        match issue {
            DaemonStartupIssue::StartFailed { message, .. } => {
                assert!(message.contains("Timed out"), "{message}");
            }
            other => panic!("unexpected issue: {other:?}"),
        }
        let log = std::fs::read_to_string(&log_path).unwrap();
        assert!(log.contains("Timed out"), "{log}");
    }

    #[test]
    fn succeeds_once_socket_becomes_connectable_within_timeout() {
        let dir = TempDir::new();
        let socket = dir.0.join("mango.sock");
        let log_path = dir.0.join("state/daemon.log");
        let child = std::process::Command::new("/bin/sh")
            .args(["-c", "sleep 0.3"])
            .spawn()
            .unwrap();

        let socket_for_thread = socket.clone();
        let listener_thread = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(40));
            let _listener = UnixListener::bind(&socket_for_thread).unwrap();
            std::thread::sleep(Duration::from_millis(150));
        });

        let issue = wait_for_daemon_socket(
            child,
            Path::new("mango"),
            &socket,
            &log_path,
            Duration::from_secs(2),
            Duration::from_millis(20),
        );
        listener_thread.join().unwrap();

        assert_eq!(issue, None);
        let log = std::fs::read_to_string(&log_path).unwrap();
        assert!(log.contains("listening on"), "{log}");
    }

    #[test]
    fn daemon_args_follow_remote_access() {
        assert_eq!(daemon_args(false), ["daemon", "--local"]);
        assert_eq!(daemon_args(true), ["daemon"]);
    }

    #[test]
    fn spawn_forwards_daemon_args() {
        use std::os::unix::fs::PermissionsExt;

        let dir = TempDir::new();
        let socket = dir.0.join("mango.sock");
        let log_path = dir.0.join("state/daemon.log");
        let script = dir.0.join("args.sh");
        std::fs::write(&script, "#!/bin/sh\necho \"args: $@\"\nexit 0\n").unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        for (remote_access, _expected) in [(false, "args: daemon --local"), (true, "args: daemon")]
        {
            let child = spawn_daemon(&script, &socket, &log_path, remote_access).unwrap();
            let issue = wait_for_daemon_socket(
                child,
                &script,
                &socket,
                &log_path,
                Duration::from_secs(2),
                Duration::from_millis(10),
            )
            .expect("script exits before creating the socket");
            assert!(matches!(issue, DaemonStartupIssue::StartFailed { .. }));
        }

        let log = std::fs::read_to_string(&log_path).unwrap();
        assert!(log.contains("args: daemon --local"), "{log}");
        assert!(log.contains("args: daemon\n"), "{log}");
    }

    #[test]
    #[ignore = "run by restart_refuses_to_race_a_daemon_that_ignores_sigterm"]
    fn stubborn_listener() {
        let socket = std::env::var_os("MANGO_TEST_STUBBORN_SOCKET").expect("socket env");
        let socket = PathBuf::from(socket);
        let _listener = UnixListener::bind(&socket).unwrap();
        std::fs::write(socket.with_extension("ready"), b"ready").unwrap();
        loop {
            std::thread::sleep(Duration::from_secs(60));
        }
    }

    #[tokio::test]
    async fn restart_refuses_to_race_a_daemon_that_ignores_sigterm() {
        let dir = TempDir::new();
        let socket = dir.0.join("mango.sock");
        let log_path = dir.0.join("state/daemon.log");
        let exe = std::env::current_exe().unwrap();
        let script = format!(
            "trap '' TERM; exec \"{}\" --ignored --exact local_daemon::tests::stubborn_listener",
            exe.display()
        );
        let mut child = std::process::Command::new("/bin/sh")
            .args(["-c", script.as_str()])
            .env("MANGO_TEST_STUBBORN_SOCKET", &socket)
            .spawn()
            .unwrap();
        let ready = socket.with_extension("ready");
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while !ready.exists() {
            assert!(
                std::time::Instant::now() < deadline,
                "stubborn listener did not start"
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }

        let started = std::time::Instant::now();
        let issue = super::restart_daemon_at_with_stop_timeout(
            Path::new("/missing/mango"),
            &socket,
            &log_path,
            true,
            Duration::from_millis(50),
        )
        .await
        .unwrap_err();
        assert!(started.elapsed() < Duration::from_secs(1));
        match issue {
            DaemonStartupIssue::StartFailed {
                message,
                log_path: reported,
            } => {
                assert_eq!(
                    message,
                    "Local daemon did not stop in time to apply remote access change."
                );
                assert_eq!(reported, Some(log_path.display().to_string()));
            }
            other => panic!("unexpected issue: {other:?}"),
        }
        let log = std::fs::read_to_string(&log_path).unwrap();
        assert!(log.contains("stopping local daemon pid"), "{log}");
        assert!(log.contains("did not stop in time"), "{log}");

        child.kill().unwrap();
        child.wait().unwrap();
    }
}
