use std::collections::{HashMap, VecDeque};
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use rustix::process::{Pid, Signal, kill_process_group};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin};

use crate::runners::{self, Prepared, Runner, Runners};
use tokio::sync::{mpsc, oneshot};

const PROTOCOL_VERSION: u64 = 1;
const METHOD_NOT_FOUND: i64 = -32601;
const STDERR_TAIL: usize = 2048;

#[derive(Debug, Clone, thiserror::Error)]
pub(crate) enum AcpError {
    #[error("cannot start {program}: {reason}")]
    Spawn { program: String, reason: String },
    #[error("the agent stopped{0}")]
    Stopped(String),
    #[error("the agent refused {method}: {message}")]
    Refused {
        method: String,
        code: i64,
        message: String,
    },
}

pub(crate) struct Launch<'a> {
    pub mango: &'a Path,
    pub program: &'a Path,
    pub args: &'a [String],
    pub env: Vec<(String, String)>,
    pub cwd: &'a Path,
    pub runner: Runner,
}

struct Registration {
    runners: Runners,
    pid: u32,
}

impl Drop for Registration {
    fn drop(&mut self) {
        self.runners.lock().stop(self.pid);
    }
}

type Reply = oneshot::Sender<Result<Value, AcpError>>;

#[derive(Default)]
struct Pending {
    replies: HashMap<u64, Reply>,
    stopped: Option<AcpError>,
}

pub(crate) struct Agent {
    outgoing: mpsc::UnboundedSender<Value>,
    pending: Arc<Mutex<Pending>>,
    next_id: AtomicU64,
    group: Option<Pid>,
    unit: Option<String>,
    _child: Child,
    _registration: Option<Registration>,
}

impl Agent {
    pub(crate) fn spawn(
        launch: Launch<'_>,
        runners: &Runners,
    ) -> Result<(Self, mpsc::UnboundedReceiver<Value>), AcpError> {
        let spawn_error = |reason: String| AcpError::Spawn {
            program: launch.program.display().to_string(),
            reason,
        };
        let Prepared { mut command, unit } = runners::prepare(
            launch.mango,
            launch.program,
            launch.args,
            launch.env,
            launch.runner,
            mango_daemon::under_systemd(),
        )
        .map_err(|error| spawn_error(format!("cannot name its scope: {error}")))?;
        let mut running = runners.lock();
        let mut child = command
            .current_dir(launch.cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|error| spawn_error(error.to_string()))?;
        let registration = child.id().map(|pid| {
            running.running.insert(pid, launch.runner);
            Registration {
                runners: runners.clone(),
                pid,
            }
        });
        drop(running);
        let group = child.id().and_then(|id| Pid::from_raw(id.cast_signed()));
        let (Some(stdin), Some(stdout), Some(stderr)) =
            (child.stdin.take(), child.stdout.take(), child.stderr.take())
        else {
            return Err(spawn_error("its standard streams are missing".to_owned()));
        };
        let (outgoing, to_agent) = mpsc::unbounded_channel();
        let (updates, received) = mpsc::unbounded_channel();
        let pending = Arc::new(Mutex::new(Pending::default()));
        let tail = Arc::new(Mutex::new(VecDeque::new()));
        tokio::spawn(write_lines(stdin, to_agent));
        tokio::spawn(keep_tail(stderr, tail.clone()));
        tokio::spawn(read_lines(
            stdout,
            outgoing.clone(),
            updates,
            pending.clone(),
            tail,
        ));
        Ok((
            Self {
                outgoing,
                pending,
                next_id: AtomicU64::new(1),
                group,
                unit,
                _child: child,
                _registration: registration,
            },
            received,
        ))
    }

    pub(crate) async fn initialize(&self) -> Result<Value, AcpError> {
        self.request(
            "initialize",
            json!({
                "protocolVersion": PROTOCOL_VERSION,
                "clientCapabilities": {
                    "fs": { "readTextFile": false, "writeTextFile": false },
                    "terminal": false,
                    "auth": { "terminal": true },
                },
                "clientInfo": { "name": "mango", "version": env!("CARGO_PKG_VERSION") },
            }),
        )
        .await
    }

    pub(crate) fn is_stopped(&self) -> bool {
        lock(&self.pending).stopped.is_some()
    }

    pub(crate) async fn request(&self, method: &str, params: Value) -> Result<Value, AcpError> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (reply, response) = oneshot::channel();
        {
            let mut pending = lock(&self.pending);
            if let Some(stopped) = &pending.stopped {
                return Err(stopped.clone());
            }
            pending.replies.insert(id, reply);
        }
        let message = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        if self.outgoing.send(message).is_err() {
            lock(&self.pending).replies.remove(&id);
            return Err(AcpError::Stopped(String::new()));
        }
        let result = response
            .await
            .unwrap_or_else(|_| Err(AcpError::Stopped(String::new())));
        result.map_err(|error| match error {
            AcpError::Refused { code, message, .. } => AcpError::Refused {
                method: method.to_owned(),
                code,
                message,
            },
            error => error,
        })
    }

    pub(crate) fn notify(&self, method: &str, params: Value) {
        let message = json!({ "jsonrpc": "2.0", "method": method, "params": params });
        if self.outgoing.send(message).is_err() {
            eprintln!("bots: {method} not sent, the agent stopped");
        }
    }
}

impl Drop for Agent {
    fn drop(&mut self) {
        if let Some(group) = self.group
            && let Err(error) = kill_process_group(group, Signal::KILL)
            && error != rustix::io::Errno::SRCH
        {
            eprintln!(
                "bots cannot stop agent group {}: {error}",
                group.as_raw_nonzero()
            );
        }
        if let Some(unit) = self.unit.take() {
            runners::stop_scope(unit);
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

async fn write_lines(mut stdin: ChildStdin, mut to_agent: mpsc::UnboundedReceiver<Value>) {
    while let Some(message) = to_agent.recv().await {
        let mut line = message.to_string();
        line.push('\n');
        if stdin.write_all(line.as_bytes()).await.is_err() || stdin.flush().await.is_err() {
            return;
        }
    }
}

async fn keep_tail(stderr: impl AsyncRead + Unpin, tail: Arc<Mutex<VecDeque<u8>>>) {
    let mut lines = BufReader::new(stderr).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let mut tail = lock(&tail);
        tail.extend(line.bytes().chain(*b"\n"));
        let excess = tail.len().saturating_sub(STDERR_TAIL);
        tail.drain(..excess);
    }
}

async fn read_lines(
    stdout: impl AsyncRead + Unpin,
    outgoing: mpsc::UnboundedSender<Value>,
    updates: mpsc::UnboundedSender<Value>,
    pending: Arc<Mutex<Pending>>,
    tail: Arc<Mutex<VecDeque<u8>>>,
) {
    let mut lines = BufReader::new(stdout).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let Ok(message) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        match (
            message.get("id"),
            message.get("method").and_then(Value::as_str),
        ) {
            (Some(id), Some(method)) => {
                if outgoing.send(answer(id.clone(), method)).is_err() {
                    break;
                }
            }
            (None, Some("session/update")) => {
                if let Some(params) = message.get("params")
                    && updates.send(params.clone()).is_err()
                {
                    break;
                }
            }
            (Some(id), None) => complete(&pending, id, &message),
            (None, _) => {}
        }
    }
    tokio::task::yield_now().await;
    let tail = String::from_utf8_lossy(&lock(&tail).iter().copied().collect::<Vec<_>>())
        .trim()
        .to_owned();
    let stopped = AcpError::Stopped(if tail.is_empty() {
        String::new()
    } else {
        format!(": {tail}")
    });
    let mut pending = lock(&pending);
    for (_, reply) in pending.replies.drain() {
        let _ = reply.send(Err(stopped.clone()));
    }
    pending.stopped = Some(stopped);
}

fn answer(id: Value, method: &str) -> Value {
    match method {
        "session/request_permission" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": { "outcome": { "outcome": "cancelled" } },
        }),
        method => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": METHOD_NOT_FOUND, "message": format!("Method not found: {method}") },
        }),
    }
}

fn complete(pending: &Mutex<Pending>, id: &Value, message: &Value) {
    let Some(id) = id.as_u64() else { return };
    let Some(reply) = lock(pending).replies.remove(&id) else {
        return;
    };
    let result = match message.get("error") {
        Some(error) => Err(AcpError::Refused {
            method: String::new(),
            code: error
                .get("code")
                .and_then(Value::as_i64)
                .unwrap_or_default(),
            message: error
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("unknown error")
                .to_owned(),
        }),
        None => Ok(message.get("result").cloned().unwrap_or(Value::Null)),
    };
    let _ = reply.send(result);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permission_requests_are_cancelled_and_other_agent_requests_are_unknown() {
        let permission = answer(json!(7), "session/request_permission");
        assert_eq!(permission["result"]["outcome"]["outcome"], "cancelled");
        for method in ["fs/read_text_file", "fs/write_text_file", "terminal/create"] {
            assert_eq!(answer(json!(1), method)["error"]["code"], METHOD_NOT_FOUND);
        }
    }
}
