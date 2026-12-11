use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::future::Future;
use std::io;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::process::{ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::Duration;

use mango_protocol::apps::{AppsError, AppsEvent, BackendState, BackendStatus};
use ring::digest::{Context, SHA256};
use rustix::process::{Pid, Signal, kill_process_group};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{broadcast, oneshot, watch};
use tokio::task::JoinHandle;
use tokio::time::Instant;

use crate::store::{CARGO_TARGET, now_ms};

pub type Env = Vec<(String, String)>;
pub type Files = BTreeMap<String, Vec<u8>>;
type Waiter = oneshot::Sender<Result<String, String>>;

const CARGO_MANIFEST: &str = "Cargo.toml";
const CARGO_LOCK: &str = "Cargo.lock";
const SOURCE_DIR: &str = "backend-src";
const BINARY: &str = "backend-bin";
const STAGED_BINARY: &str = "backend-bin.new";
const BINARY_HASH: &str = "backend-bin.hash";
const DATA_DIR: &str = "data";
const LOG_BYTES: usize = 32 * 1024;
const MAX_LINE_BYTES: usize = 1024 * 1024;
const MAX_PARAMS_BYTES: usize = 1024 * 1024;
const BUILD_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const PID_FILE: &str = "backend.pid";
const CALL_TIMEOUT: Duration = Duration::from_secs(60);
const IDLE_TIMEOUT: Duration = Duration::from_secs(5 * 60);
const IDLE_CHECK: Duration = Duration::from_secs(30);
const FIRST_BACKOFF: Duration = Duration::from_secs(1);
const MAX_BACKOFF: Duration = Duration::from_secs(60);
const HEALTHY_AFTER: Duration = Duration::from_secs(60);

pub trait BackendEnv: Send + Sync + 'static {
    fn env(&self) -> Pin<Box<dyn Future<Output = Env> + Send + '_>>;
}

pub struct InheritedEnv;

impl BackendEnv for InheritedEnv {
    fn env(&self) -> Pin<Box<dyn Future<Output = Env> + Send + '_>> {
        Box::pin(async { std::env::vars().collect() })
    }
}

#[derive(Clone)]
pub(crate) struct Backends(Arc<Inner>);

struct Inner {
    root: PathBuf,
    env: Box<dyn BackendEnv>,
    events: broadcast::Sender<AppsEvent>,
    pushes: broadcast::Sender<AppsEvent>,
    slots: Mutex<HashMap<String, Arc<Slot>>>,
    builds: Arc<tokio::sync::Mutex<()>>,
}

struct Slot {
    slug: String,
    events: broadcast::Sender<AppsEvent>,
    pushes: broadcast::Sender<AppsEvent>,
    status: watch::Sender<BackendStatus>,
    runtime_log: Arc<Mutex<Log>>,
    state: Mutex<SlotState>,
}

#[derive(Default)]
struct SlotState {
    hash: Option<String>,
    background: bool,
    built: bool,
    epoch: u64,
    removed: bool,
    failures: u32,
    build: Option<JoinHandle<()>>,
    process: Option<Arc<Process>>,
    build_log: String,
}

impl SlotState {
    fn building(&self) -> bool {
        self.hash.is_none()
            || self
                .build
                .as_ref()
                .is_some_and(|build| !build.is_finished())
    }
}

impl Drop for SlotState {
    fn drop(&mut self) {
        if let Some(build) = self.build.take() {
            build.abort();
        }
    }
}

struct Process {
    group: Group,
    pending: Arc<Pending>,
    stdin: tokio::sync::Mutex<ChildStdin>,
    next_id: AtomicU64,
    last_active: Arc<Mutex<Instant>>,
    started: Instant,
    exited: watch::Receiver<bool>,
}

#[derive(Default)]
struct Pending(Mutex<Option<HashMap<u64, Waiter>>>);

struct Group {
    pid: u32,
    exited: Arc<AtomicBool>,
}

impl Group {
    fn kill(&self) {
        if !self.exited.load(Ordering::SeqCst) {
            kill_group(self.pid);
        }
    }
}

fn kill_group(pid: u32) {
    if let Some(pid) = i32::try_from(pid).ok().and_then(Pid::from_raw) {
        kill_process_group(pid, Signal::KILL).ok();
    }
}

fn touch(instant: &Mutex<Instant>) {
    *instant.lock().unwrap_or_else(PoisonError::into_inner) = Instant::now();
}

impl Drop for Group {
    fn drop(&mut self) {
        self.kill();
    }
}

#[derive(Default)]
struct Log(Vec<u8>);

impl Log {
    fn push(&mut self, bytes: &[u8]) {
        self.0.extend_from_slice(bytes);
        if self.0.len() > LOG_BYTES {
            let cut = self.0.len() - LOG_BYTES;
            self.0.drain(..cut);
        }
    }

    fn text(&self) -> String {
        String::from_utf8_lossy(&self.0).into_owned()
    }
}

#[derive(Deserialize)]
struct Reply {
    id: Option<u64>,
    ok: Option<bool>,
    result: Option<Value>,
    error: Option<Value>,
    event: Option<String>,
    data: Option<Value>,
}

#[derive(Deserialize)]
struct CargoMessage {
    reason: String,
    executable: Option<PathBuf>,
    target: Option<CargoTarget>,
}

#[derive(Deserialize)]
struct CargoTarget {
    name: String,
    kind: Vec<String>,
}

impl Backends {
    pub(crate) fn new(
        root: PathBuf,
        env: Box<dyn BackendEnv>,
        events: broadcast::Sender<AppsEvent>,
        pushes: broadcast::Sender<AppsEvent>,
    ) -> Self {
        Self(Arc::new(Inner {
            root,
            env,
            events,
            pushes,
            slots: Mutex::new(HashMap::new()),
            builds: Arc::default(),
        }))
    }

    pub(crate) async fn sync(&self, slug: &str, background: bool, files: Files, resume: bool) {
        if !files.contains_key(CARGO_MANIFEST) {
            self.remove(slug).await;
            let app = self.0.root.join(slug);
            for leftover in [SOURCE_DIR, BINARY, STAGED_BINARY, BINARY_HASH] {
                if let Err(error) = remove_any(&app.join(leftover)) {
                    eprintln!("cannot remove the backend of {slug}: {error}");
                }
            }
            return;
        }
        let hash = digest(&files);
        if resume {
            self.0.kill_stale(slug);
        }
        let slot = self.0.slot(slug);
        let start = {
            let mut state = slot.state();
            let became_background = background && !state.background;
            state.background = background;
            let retry = !state.built && state.build.is_none();
            if state.hash.as_deref() == Some(hash.as_str()) && !retry {
                became_background.then_some(state.epoch)
            } else {
                state.hash = Some(hash.clone());
                state.epoch += 1;
                state.failures = 0;
                if let Some(build) = state.build.take() {
                    build.abort();
                }
                if resume && self.0.binary_matches(slug, &hash) {
                    state.built = true;
                    slot.publish(BackendState::Stopped, None);
                    background.then_some(state.epoch)
                } else {
                    state.built = false;
                    state.build = Some(tokio::spawn(build(
                        Arc::downgrade(&self.0),
                        Arc::downgrade(&slot),
                        files,
                        hash,
                        state.epoch,
                    )));
                    slot.publish(BackendState::Building, None);
                    None
                }
            }
        };
        if let Some(epoch) = start {
            self.0.start(&slot, epoch).await.ok();
        }
    }

    pub(crate) async fn remove(&self, slug: &str) {
        let removed = self.0.slots().remove(slug);
        if let Some(slot) = removed {
            let (build, process) = {
                let mut state = slot.state();
                state.epoch += 1;
                state.removed = true;
                (state.build.take(), state.process.take())
            };
            if let Some(build) = build {
                build.abort();
                build.await.ok();
            }
            if let Some(process) = process {
                process.stop().await;
            }
        }
    }

    pub(crate) fn status(&self, slug: &str) -> BackendStatus {
        self.0.slot(slug).status.borrow().clone()
    }

    pub(crate) fn logs(&self, slug: &str) -> (String, String) {
        let slot = self.0.slot(slug);
        let build = slot.state().build_log.clone();
        let runtime = slot.log().text();
        (build, runtime)
    }

    pub(crate) async fn call(
        &self,
        slug: &str,
        method: String,
        params: String,
    ) -> Result<String, AppsError> {
        if params.len() > MAX_PARAMS_BYTES {
            return Err(AppsError::TooLarge(format!(
                "backend call params may be at most {MAX_PARAMS_BYTES} bytes"
            )));
        }
        let params: Value = serde_json::from_str(&params)
            .map_err(|_| AppsError::Invalid("backend call params must be JSON text".to_owned()))?;
        let slot = self.0.existing(slug)?;
        let deadline = Instant::now() + CALL_TIMEOUT;
        let process = loop {
            let mut status = slot.status.subscribe();
            let epoch = {
                let state = slot.state();
                if state.removed {
                    return Err(AppsError::NoBackend(slug.to_owned()));
                }
                if let Some(process) = &state.process {
                    break process.clone();
                }
                if state.building() {
                    None
                } else if state.built {
                    Some(state.epoch)
                } else {
                    return Err(AppsError::Backend(
                        "the backend failed to build; read its logs".to_owned(),
                    ));
                }
            };
            match epoch {
                Some(epoch) => {
                    if let Some(process) = self.0.start(&slot, epoch).await? {
                        break process;
                    }
                }
                None => tokio::time::timeout_at(deadline, status.changed())
                    .await
                    .map_err(|_| {
                        AppsError::Backend(
                            "the backend is still building; call again once it runs".to_owned(),
                        )
                    })?
                    .map_err(|_| AppsError::NoBackend(slug.to_owned()))?,
            }
        };
        process.call(&method, params, deadline).await
    }

    pub(crate) async fn restart(
        &self,
        slug: &str,
        files: Files,
        background: bool,
    ) -> Result<BackendStatus, AppsError> {
        let slot = self.0.existing(slug)?;
        let (process, epoch, built) = {
            let mut state = slot.state();
            if state.building() {
                return Ok(slot.status.borrow().clone());
            }
            (state.process.take(), state.epoch, state.built)
        };
        if let Some(process) = process {
            process.stop().await;
        }
        if built {
            slot.state().failures = 0;
            self.0.start(&slot, epoch).await?;
        } else {
            self.sync(slug, background, files, false).await;
        }
        Ok(slot.status.borrow().clone())
    }

    pub(crate) fn register(&self, slug: &str) {
        self.0.slot(slug).publish(BackendState::Building, None);
    }
}

impl Inner {
    fn slots(&self) -> MutexGuard<'_, HashMap<String, Arc<Slot>>> {
        self.slots.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn slot(&self, slug: &str) -> Arc<Slot> {
        self.slots()
            .entry(slug.to_owned())
            .or_insert_with(|| {
                Arc::new(Slot {
                    slug: slug.to_owned(),
                    events: self.events.clone(),
                    pushes: self.pushes.clone(),
                    status: watch::Sender::new(BackendStatus {
                        state: BackendState::Stopped,
                        error: None,
                        updated_at_ms: now_ms(),
                    }),
                    runtime_log: Arc::default(),
                    state: Mutex::default(),
                })
            })
            .clone()
    }

    fn existing(&self, slug: &str) -> Result<Arc<Slot>, AppsError> {
        self.slots()
            .get(slug)
            .cloned()
            .ok_or_else(|| AppsError::NoBackend(slug.to_owned()))
    }

    fn app_dir(&self, slug: &str) -> PathBuf {
        self.root.join(slug)
    }

    fn kill_stale(&self, slug: &str) {
        let app = self.app_dir(slug);
        let Ok(saved) = fs::read_to_string(app.join(PID_FILE)) else {
            return;
        };
        fs::remove_file(app.join(PID_FILE)).ok();
        let Some(pid) = saved.trim().parse::<i32>().ok().and_then(Pid::from_raw) else {
            return;
        };
        let binary = app.join(BINARY);
        let listed = std::process::Command::new("ps")
            .args(["-o", "args=", "-p"])
            .arg(pid.as_raw_nonzero().to_string())
            .output();
        let ours = listed.is_ok_and(|listed| {
            String::from_utf8_lossy(&listed.stdout)
                .trim_start()
                .starts_with(&*binary.to_string_lossy())
        });
        if ours {
            kill_process_group(pid, Signal::KILL).ok();
        }
    }

    fn binary_matches(&self, slug: &str, hash: &str) -> bool {
        let app = self.app_dir(slug);
        app.join(BINARY).is_file()
            && fs::read_to_string(app.join(BINARY_HASH)).is_ok_and(|saved| saved == hash)
    }

    async fn start(
        self: &Arc<Self>,
        slot: &Arc<Slot>,
        epoch: u64,
    ) -> Result<Option<Arc<Process>>, AppsError> {
        let env = self.env.env().await;
        let app = self.app_dir(&slot.slug);
        let mut state = slot.state();
        if state.epoch != epoch || !state.built || state.removed {
            return Ok(None);
        }
        if let Some(process) = &state.process {
            return Ok(Some(process.clone()));
        }
        let data = app.join(DATA_DIR);
        fs::create_dir_all(&data).map_err(|error| AppsError::Storage(error.to_string()))?;
        let mut command = Command::new(app.join(BINARY));
        command
            .current_dir(&data)
            .env_clear()
            .envs(env)
            .env("MANGO_APP_SLUG", &slot.slug)
            .env("MANGO_APP_DIR", &app)
            .env("MANGO_APP_DATA_DIR", &data)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .process_group(0);
        let spawned = command.spawn();
        let mut child = match spawned {
            Ok(child) => child,
            Err(error) => {
                let message = format!("cannot start the backend: {error}");
                slot.log().push(format!("{message}\n").as_bytes());
                slot.publish(BackendState::Failed, Some(message.clone()));
                return Err(AppsError::Backend(message));
            }
        };
        let (Some(pid), Some(stdin), Some(stdout), Some(stderr)) = (
            child.id(),
            child.stdin.take(),
            child.stdout.take(),
            child.stderr.take(),
        ) else {
            return Err(AppsError::Backend("the backend has no pipes".to_owned()));
        };
        let exited_flag = Arc::new(AtomicBool::new(false));
        let (exited_sender, exited) = watch::channel(false);
        let pending = Arc::new(Pending(Mutex::new(Some(HashMap::new()))));
        let last_active = Arc::new(Mutex::new(Instant::now()));
        let process = Arc::new(Process {
            group: Group {
                pid,
                exited: exited_flag.clone(),
            },
            pending: pending.clone(),
            stdin: tokio::sync::Mutex::new(stdin),
            next_id: AtomicU64::new(0),
            last_active: last_active.clone(),
            started: Instant::now(),
            exited,
        });
        state.process = Some(process.clone());
        drop(state);
        if let Err(error) = fs::write(app.join(PID_FILE), pid.to_string()) {
            eprintln!("cannot record the backend of {}: {error}", slot.slug);
        }
        slot.log()
            .push(format!("[mango] backend started (pid {pid})\n").as_bytes());
        slot.publish(BackendState::Running, None);
        tokio::spawn(read_replies(
            stdout,
            Replies {
                pending,
                slug: slot.slug.clone(),
                pushes: slot.pushes.clone(),
                log: slot.runtime_log.clone(),
                last_active,
                group: Group {
                    pid,
                    exited: exited_flag.clone(),
                },
            },
        ));
        tokio::spawn(read_log(stderr, slot.runtime_log.clone()));
        tokio::spawn(wait_exit(
            child,
            exited_flag,
            exited_sender,
            Arc::downgrade(self),
            Arc::downgrade(slot),
            Arc::downgrade(&process),
        ));
        tokio::spawn(stop_when_idle(
            Arc::downgrade(slot),
            Arc::downgrade(&process),
        ));
        Ok(Some(process))
    }

    fn exited(
        self: Arc<Self>,
        slot: Weak<Slot>,
        process: Weak<Process>,
        status: ExitStatus,
    ) -> Pin<Box<dyn Future<Output = ()> + Send>> {
        Box::pin(self.restart_after_exit(slot, process, status))
    }

    async fn restart_after_exit(
        self: Arc<Self>,
        slot: Weak<Slot>,
        process: Weak<Process>,
        status: ExitStatus,
    ) {
        let Some(slot) = slot.upgrade() else {
            return;
        };
        let restart = {
            let mut state = slot.state();
            let current = state
                .process
                .as_ref()
                .is_some_and(|running| Weak::ptr_eq(&Arc::downgrade(running), &process));
            if !current {
                return;
            }
            let lived = state
                .process
                .take()
                .map_or(Duration::ZERO, |running| running.started.elapsed());
            slot.log()
                .push(format!("[mango] backend exited ({status})\n").as_bytes());
            if state.building() {
                return;
            }
            if !state.background {
                let error = (!status.success()).then(|| format!("the backend exited ({status})"));
                slot.publish(BackendState::Stopped, error);
                return;
            }
            if lived >= HEALTHY_AFTER {
                state.failures = 0;
            }
            let delay = FIRST_BACKOFF
                .saturating_mul(1 << state.failures.min(6))
                .min(MAX_BACKOFF);
            state.failures += 1;
            slot.publish(
                BackendState::Failed,
                Some(format!(
                    "the backend exited ({status}); restarting in {} s",
                    delay.as_secs()
                )),
            );
            (delay, state.epoch)
        };
        let (delay, epoch) = restart;
        let slot = Arc::downgrade(&slot);
        let inner = Arc::downgrade(&self);
        drop(self);
        tokio::time::sleep(delay).await;
        let (Some(slot), Some(inner)) = (slot.upgrade(), inner.upgrade()) else {
            return;
        };
        let still_wanted = {
            let state = slot.state();
            state.background && state.process.is_none() && state.epoch == epoch
        };
        if still_wanted {
            inner.start(&slot, epoch).await.ok();
        }
    }
}

impl Slot {
    fn state(&self) -> MutexGuard<'_, SlotState> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn log(&self) -> MutexGuard<'_, Log> {
        self.runtime_log
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    fn publish(&self, state: BackendState, error: Option<String>) {
        let status = BackendStatus {
            state,
            error,
            updated_at_ms: now_ms(),
        };
        self.status.send_replace(status.clone());
        let _ = self.events.send(AppsEvent::BackendStatus {
            slug: self.slug.clone(),
            status,
        });
    }
}

impl Pending {
    fn insert(&self, id: u64, sender: Waiter) -> bool {
        match self
            .0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_mut()
        {
            Some(waiting) => {
                waiting.insert(id, sender);
                true
            }
            None => false,
        }
    }

    fn take(&self, id: u64) -> Option<Waiter> {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_mut()
            .and_then(|waiting| waiting.remove(&id))
    }

    fn is_empty(&self) -> bool {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_ref()
            .is_none_or(HashMap::is_empty)
    }

    fn close(&self) {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).take();
    }
}

impl Process {
    async fn call(
        &self,
        method: &str,
        params: Value,
        deadline: Instant,
    ) -> Result<String, AppsError> {
        touch(&self.last_active);
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let (sender, receiver) = oneshot::channel();
        if !self.pending.insert(id, sender) {
            return Err(AppsError::Backend("the backend has stopped".to_owned()));
        }
        let mut line = json!({ "id": id, "method": method, "params": params }).to_string();
        line.push('\n');
        let written = tokio::time::timeout_at(deadline, async {
            let mut stdin = self.stdin.lock().await;
            stdin.write_all(line.as_bytes()).await?;
            stdin.flush().await
        })
        .await;
        let unreachable = match written {
            Ok(Ok(())) => None,
            Ok(Err(error)) => Some(format!("cannot reach the backend: {error}")),
            Err(_) => {
                self.group.kill();
                Some("the backend stopped reading its input".to_owned())
            }
        };
        if let Some(error) = unreachable {
            self.pending.take(id);
            return Err(AppsError::Backend(error));
        }
        let answer = tokio::time::timeout_at(deadline, receiver).await;
        touch(&self.last_active);
        match answer {
            Ok(Ok(Ok(result))) => Ok(result),
            Ok(Ok(Err(error))) => Err(AppsError::Backend(error)),
            Ok(Err(_)) => Err(AppsError::Backend(format!(
                "the backend stopped before answering {method}"
            ))),
            Err(_) => {
                self.pending.take(id);
                Err(AppsError::Backend(format!(
                    "the backend did not answer {method} within {} s",
                    CALL_TIMEOUT.as_secs()
                )))
            }
        }
    }

    async fn stop(&self) {
        self.group.kill();
        let mut exited = self.exited.clone();
        exited.wait_for(|done| *done).await.ok();
    }
}

struct Replies {
    pending: Arc<Pending>,
    slug: String,
    pushes: broadcast::Sender<AppsEvent>,
    log: Arc<Mutex<Log>>,
    last_active: Arc<Mutex<Instant>>,
    group: Group,
}

async fn read_replies(stdout: impl AsyncRead + Unpin, replies: Replies) {
    let Replies {
        pending,
        slug,
        pushes,
        log,
        last_active,
        group,
    } = replies;
    let note = |line: String| {
        log.lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(line.as_bytes());
    };
    let mut reader = BufReader::new(stdout);
    let mut line = Vec::new();
    loop {
        line.clear();
        let read = (&mut reader)
            .take(MAX_LINE_BYTES as u64 + 1)
            .read_until(b'\n', &mut line)
            .await;
        match read {
            Ok(0) | Err(_) => break,
            Ok(_) if line.len() > MAX_LINE_BYTES => {
                note(format!(
                    "[mango] a stdout line is longer than {MAX_LINE_BYTES} bytes\n"
                ));
                break;
            }
            Ok(_) => {}
        }
        let text = String::from_utf8_lossy(&line);
        let text = text.trim();
        if text.is_empty() {
            continue;
        }
        match serde_json::from_str::<Reply>(text) {
            Ok(Reply {
                id: Some(id),
                ok,
                result,
                error,
                ..
            }) => {
                if let Some(waiting) = pending.take(id) {
                    let outcome = if ok == Some(true) {
                        Ok(result.unwrap_or(Value::Null).to_string())
                    } else {
                        Err(match error {
                            Some(Value::String(message)) => message,
                            Some(other) => other.to_string(),
                            None => "the backend reported an error".to_owned(),
                        })
                    };
                    let _ = waiting.send(outcome);
                }
            }
            Ok(Reply {
                event: Some(event),
                data,
                ..
            }) => {
                touch(&last_active);
                let _ = pushes.send(AppsEvent::BackendEvent {
                    slug: slug.clone(),
                    event,
                    data: data.unwrap_or(Value::Null).to_string(),
                });
            }
            _ => note(format!("[stdout] {}\n", truncate(text, 1024))),
        }
    }
    pending.close();
    drop(group);
}

async fn read_log(mut stderr: impl AsyncRead + Unpin, log: Arc<Mutex<Log>>) {
    let mut buffer = [0u8; 4096];
    while let Ok(read) = stderr.read(&mut buffer).await {
        if read == 0 {
            break;
        }
        log.lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(&buffer[..read]);
    }
}

async fn wait_exit(
    mut child: Child,
    exited_flag: Arc<AtomicBool>,
    exited: watch::Sender<bool>,
    inner: Weak<Inner>,
    slot: Weak<Slot>,
    process: Weak<Process>,
) {
    let pid = child.id();
    let status = child.wait().await;
    if let Some(pid) = pid {
        kill_group(pid);
    }
    exited_flag.store(true, Ordering::SeqCst);
    exited.send_replace(true);
    let (Some(inner), Some(live)) = (inner.upgrade(), slot.upgrade()) else {
        return;
    };
    let pid_file = inner.app_dir(&live.slug).join(PID_FILE);
    drop(live);
    let recorded = fs::read_to_string(&pid_file).ok();
    if pid.is_some_and(|pid| recorded.as_deref() == Some(pid.to_string().as_str())) {
        fs::remove_file(&pid_file).ok();
    }
    if let Ok(status) = status {
        inner.exited(slot, process, status).await;
    }
}

async fn stop_when_idle(slot: Weak<Slot>, process: Weak<Process>) {
    loop {
        tokio::time::sleep(IDLE_CHECK).await;
        let (Some(running), Some(slot)) = (process.upgrade(), slot.upgrade()) else {
            return;
        };
        let idle = running
            .last_active
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .elapsed()
            >= IDLE_TIMEOUT;
        if !idle || !running.pending.is_empty() {
            continue;
        }
        let stopped = {
            let mut state = slot.state();
            let current = state
                .process
                .as_ref()
                .is_some_and(|current| Arc::ptr_eq(current, &running));
            if state.background || !current {
                None
            } else {
                state
                    .process
                    .take()
                    .map(|stopped| (stopped, state.building()))
            }
        };
        if let Some((stopped, building)) = stopped {
            slot.log()
                .push(b"[mango] backend stopped after being idle\n");
            stopped.stop().await;
            if !building {
                slot.publish(BackendState::Stopped, None);
            }
            return;
        }
    }
}

async fn build(inner: Weak<Inner>, slot: Weak<Slot>, files: Files, hash: String, epoch: u64) {
    let Some(strong) = inner.upgrade() else {
        return;
    };
    let builds = strong.builds.clone();
    drop(strong);
    let _turn = builds.lock_owned().await;
    let Some(strong) = inner.upgrade() else {
        return;
    };
    let env = strong.env.env().await;
    let target = strong.root.join(CARGO_TARGET);
    let Some(app) = slot.upgrade().map(|live| strong.app_dir(&live.slug)) else {
        return;
    };
    drop(strong);
    let outcome = tokio::time::timeout(BUILD_TIMEOUT, compile(&app, &target, &files, &hash, env))
        .await
        .unwrap_or_else(|_| {
            let summary = format!(
                "cargo build did not finish within {} minutes",
                BUILD_TIMEOUT.as_secs() / 60
            );
            Err((summary.clone(), summary))
        });
    let (Some(strong), Some(slot)) = (inner.upgrade(), slot.upgrade()) else {
        return;
    };
    let (old, failed) = {
        let mut state = slot.state();
        if state.epoch != epoch {
            return;
        }
        state.build = None;
        let old = state.process.take();
        match outcome {
            Ok(log) => {
                state.built = true;
                state.build_log = log;
                (old, None)
            }
            Err((summary, log)) => {
                state.built = false;
                state.build_log = log;
                (old, Some(summary))
            }
        }
    };
    if let Some(old) = old {
        old.stop().await;
    }
    if let Some(summary) = failed {
        slot.publish(BackendState::Failed, Some(summary));
        return;
    }
    let start = slot.state().background;
    if start {
        strong.start(&slot, epoch).await.ok();
    } else {
        slot.publish(BackendState::Stopped, None);
    }
}

async fn compile(
    app: &Path,
    target: &Path,
    files: &Files,
    hash: &str,
    env: Env,
) -> Result<String, (String, String)> {
    let failed = |summary: String| (summary.clone(), summary);
    let source = app.join(SOURCE_DIR);
    write_sources(&source, files)
        .map_err(|error| failed(format!("cannot write the backend sources: {error}")))?;
    let mut command = Command::new("cargo");
    command
        .args([
            "build",
            "--release",
            "--message-format=json-render-diagnostics",
            "--manifest-path",
        ])
        .arg(source.join(CARGO_MANIFEST))
        .current_dir(&source)
        .env_clear()
        .envs(env)
        .env("CARGO_TARGET_DIR", target)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .process_group(0);
    let mut child = command
        .spawn()
        .map_err(|error| failed(format!("cannot run cargo: {error}")))?;
    let exited = Arc::new(AtomicBool::new(false));
    let _group = child.id().map(|pid| Group {
        pid,
        exited: exited.clone(),
    });
    let log = Arc::new(Mutex::new(Log::default()));
    let stderr = child
        .stderr
        .take()
        .map(|stderr| tokio::spawn(read_log(stderr, log.clone())));
    let mut executables = Vec::new();
    if let Some(stdout) = child.stdout.take() {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if let Ok(CargoMessage {
                reason,
                executable: Some(executable),
                target: Some(target),
            }) = serde_json::from_str(&line)
                && reason == "compiler-artifact"
                && target.kind.iter().any(|kind| kind == "bin")
            {
                executables.push((target.name, executable));
            }
        }
    }
    let status = child.wait().await;
    exited.store(true, Ordering::SeqCst);
    if let Some(stderr) = stderr {
        stderr.await.ok();
    }
    let log = log.lock().unwrap_or_else(PoisonError::into_inner).text();
    let fail = |summary: String| {
        let log = if log.is_empty() {
            summary.clone()
        } else {
            format!("{log}\n{summary}")
        };
        (summary, log)
    };
    match status {
        Ok(status) if status.success() => {}
        Ok(status) => return Err(fail(format!("cargo build failed ({status})"))),
        Err(error) => return Err(fail(format!("cargo build failed: {error}"))),
    }
    let executable = match executables.as_slice() {
        [(_, executable)] => executable.clone(),
        [] => return Err(fail("the backend crate builds no binary".to_owned())),
        several => {
            let names: Vec<&str> = several.iter().map(|(name, _)| name.as_str()).collect();
            return Err(fail(format!(
                "the backend crate builds several binaries ({}); keep exactly one",
                names.join(", ")
            )));
        }
    };
    install(app, &executable, hash)
        .map_err(|error| fail(format!("cannot install the backend binary: {error}")))?;
    Ok(log)
}

fn write_sources(source: &Path, files: &Files) -> io::Result<()> {
    fs::create_dir_all(source)?;
    let mut pending = vec![source.to_owned()];
    while let Some(dir) = pending.pop() {
        for entry in fs::read_dir(&dir)? {
            let entry = entry?;
            let path = entry.path();
            let relative = path
                .strip_prefix(source)
                .map_err(io::Error::other)?
                .to_string_lossy()
                .into_owned();
            if entry.file_type()?.is_dir() {
                if files
                    .keys()
                    .any(|file| file.starts_with(&format!("{relative}/")))
                {
                    pending.push(path);
                } else {
                    remove_any(&path)?;
                }
            } else if !files.contains_key(&relative) && relative != CARGO_LOCK {
                remove_any(&path)?;
            }
        }
    }
    for (path, content) in files {
        let target = source.join(path);
        if fs::read(&target).is_ok_and(|current| current == *content) {
            continue;
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(target, content)?;
    }
    Ok(())
}

fn install(app: &Path, executable: &Path, hash: &str) -> io::Result<()> {
    let staged = app.join(STAGED_BINARY);
    fs::copy(executable, &staged)?;
    fs::set_permissions(&staged, fs::Permissions::from_mode(0o700))?;
    fs::rename(&staged, app.join(BINARY))?;
    fs::write(app.join(BINARY_HASH), hash)
}

fn digest(files: &Files) -> String {
    let mut context = Context::new(&SHA256);
    for (path, content) in files {
        context.update(&(path.len() as u64).to_le_bytes());
        context.update(path.as_bytes());
        context.update(&(content.len() as u64).to_le_bytes());
        context.update(content);
    }
    context
        .finish()
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn truncate(text: &str, limit: usize) -> &str {
    match text.char_indices().nth(limit) {
        Some((index, _)) => &text[..index],
        None => text,
    }
}

fn remove_any(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_dir() => fs::remove_dir_all(path),
        Ok(_) => fs::remove_file(path),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_source_digest_changes_with_any_path_or_byte() {
        let base: Files = BTreeMap::from([
            ("Cargo.toml".to_owned(), b"[package]".to_vec()),
            ("src/main.rs".to_owned(), b"fn main() {}".to_vec()),
        ]);
        let same = base.clone();
        assert_eq!(digest(&base), digest(&same));
        let mut edited = base.clone();
        edited.insert("src/main.rs".to_owned(), b"fn main() { }".to_vec());
        assert_ne!(digest(&base), digest(&edited));
        let mut renamed = base.clone();
        let body = renamed.remove("src/main.rs").unwrap();
        renamed.insert("src/mai.rs".to_owned(), body);
        assert_ne!(digest(&base), digest(&renamed));
        assert_eq!(digest(&base).len(), 64);
    }

    #[test]
    fn logs_keep_only_the_newest_bytes() {
        let mut log = Log::default();
        log.push(&vec![b'a'; LOG_BYTES]);
        log.push(b"tail");
        assert_eq!(log.0.len(), LOG_BYTES);
        assert!(log.text().ends_with("atail"));
        assert_eq!(truncate("héllo", 2), "hé");
    }
}
