use std::process::Stdio;
use std::time::Duration;

use rustix::process::{Pid, Signal, kill_process_group};
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::process::Command;

use crate::family::RunOutput;

#[derive(Debug, Clone, Copy)]
pub struct RunLimits {
    pub time: Duration,
    pub output: usize,
}

pub const RUN_LIMITS: RunLimits = RunLimits {
    time: Duration::from_secs(60),
    output: 1024 * 1024,
};

#[derive(Debug, thiserror::Error)]
pub enum RunError {
    #[error("cannot run {program}: {source}")]
    Spawn {
        program: String,
        source: std::io::Error,
    },
    #[error("{program} failed: {source}")]
    Wait {
        program: String,
        source: std::io::Error,
    },
    #[error("{program} still running after {} s", .limits.time.as_secs_f32())]
    TooLong { program: String, limits: RunLimits },
    #[error("{program} printed more than {} bytes", .limits.output)]
    TooMuchOutput { program: String, limits: RunLimits },
}

enum Failure {
    Io(std::io::Error),
    TooMuchOutput,
}

impl From<std::io::Error> for Failure {
    fn from(error: std::io::Error) -> Self {
        Self::Io(error)
    }
}

pub async fn run(
    program: String,
    args: Vec<String>,
    path: Option<&str>,
    limits: RunLimits,
) -> Result<RunOutput, RunError> {
    let mut command = Command::new(&program);
    command
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0)
        .kill_on_drop(true);
    if let Some(path) = path {
        command.env("PATH", path);
    }
    if let Some(home) = std::env::var_os("HOME") {
        command.current_dir(home);
    }
    let mut child = command.spawn().map_err(|source| RunError::Spawn {
        program: program.clone(),
        source,
    })?;
    let group = child
        .id()
        .and_then(|id| i32::try_from(id).ok())
        .and_then(Pid::from_raw);
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let work = async {
        tokio::try_join!(
            capped(stdout, limits.output),
            capped(stderr, limits.output),
            async { Ok(child.wait().await?) },
        )
    };
    let finished = tokio::time::timeout(limits.time, work).await;
    if let Some(group) = group {
        let _ = kill_process_group(group, Signal::KILL);
    }
    match finished {
        Ok(Ok((stdout, stderr, status))) => Ok(RunOutput {
            code: status.code(),
            stdout: String::from_utf8_lossy(&stdout).into_owned(),
            stderr: String::from_utf8_lossy(&stderr).into_owned(),
        }),
        Ok(Err(Failure::Io(source))) => Err(RunError::Wait { program, source }),
        Ok(Err(Failure::TooMuchOutput)) => Err(RunError::TooMuchOutput { program, limits }),
        Err(_) => Err(RunError::TooLong { program, limits }),
    }
}

async fn capped(stream: Option<impl AsyncRead + Unpin>, limit: usize) -> Result<Vec<u8>, Failure> {
    let mut bytes = Vec::new();
    if let Some(stream) = stream {
        stream
            .take(u64::try_from(limit).unwrap_or(u64::MAX).saturating_add(1))
            .read_to_end(&mut bytes)
            .await?;
    }
    if bytes.len() > limit {
        return Err(Failure::TooMuchOutput);
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::time::Duration;

    use rustix::process::{Pid, test_kill_process};

    use super::{RUN_LIMITS, RunError, RunLimits, run};

    struct Folder(PathBuf);

    impl Folder {
        fn new(name: &str) -> Self {
            let path =
                std::env::temp_dir().join(format!("mango-host-run-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&path);
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn sh(script: &str) -> (String, Vec<String>) {
        ("sh".to_owned(), vec!["-c".to_owned(), script.to_owned()])
    }

    #[tokio::test]
    async fn run_returns_the_exit_code_and_both_streams() {
        let (program, args) = sh("echo out; echo err >&2; exit 3");
        let output = run(program, args, None, RUN_LIMITS).await.unwrap();
        assert_eq!(output.code, Some(3));
        assert_eq!(output.stdout, "out\n");
        assert_eq!(output.stderr, "err\n");
    }

    #[tokio::test]
    async fn a_missing_program_is_an_error() {
        let error = run(
            "/nonexistent/mango-run-test".to_owned(),
            Vec::new(),
            None,
            RUN_LIMITS,
        )
        .await
        .unwrap_err();
        assert!(matches!(error, RunError::Spawn { .. }));
    }

    #[tokio::test]
    async fn programs_are_found_on_the_given_path() {
        let folder = Folder::new("path");
        let script = folder.0.join("mango-run-only-here");
        std::fs::write(&script, "#!/bin/sh\necho found\n").unwrap();
        std::fs::set_permissions(&script, std::os::unix::fs::PermissionsExt::from_mode(0o755))
            .unwrap();
        let path = format!("{}:/usr/bin:/bin", folder.0.display());
        let output = run(
            "mango-run-only-here".to_owned(),
            Vec::new(),
            Some(&path),
            RUN_LIMITS,
        )
        .await
        .unwrap();
        assert_eq!(output.stdout, "found\n");
    }

    #[tokio::test]
    async fn output_past_the_limit_is_an_error() {
        let limits = RunLimits {
            output: 1000,
            ..RUN_LIMITS
        };
        let (program, args) = sh("printf '%1000s' x");
        assert_eq!(
            run(program, args, None, limits).await.unwrap().stdout.len(),
            1000
        );
        let (program, args) = sh("printf '%1001s' x");
        let error = run(program, args, None, limits).await.unwrap_err();
        assert!(matches!(error, RunError::TooMuchOutput { .. }), "{error}");
    }

    #[tokio::test]
    async fn a_command_past_the_time_limit_is_stopped_with_its_children() {
        let folder = Folder::new("time");
        let pid_file = folder.0.join("pid");
        let limits = RunLimits {
            time: Duration::from_millis(500),
            ..RUN_LIMITS
        };
        let (program, args) = sh(&format!(
            "sleep 30 & echo $! > {}; wait",
            pid_file.display()
        ));
        let error = run(program, args, None, limits).await.unwrap_err();
        assert!(matches!(error, RunError::TooLong { .. }), "{error}");
        let pid: i32 = std::fs::read_to_string(&pid_file)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        let pid = Pid::from_raw(pid).unwrap();
        let mut gone = false;
        for _ in 0..50 {
            if test_kill_process(pid).is_err() {
                gone = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(gone, "the background child outlived the run");
    }
}
