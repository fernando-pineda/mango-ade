use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use rustix::process::{Pid, Signal, kill_process_group};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin};
use tokio::sync::{mpsc, oneshot};

use crate::providers::TransportKind;
use crate::runners::{self, Prepared, Runner, Runners};

const PROTOCOL_VERSION: u64 = 1;
const METHOD_NOT_FOUND: i64 = -32601;
const STDERR_TAIL: usize = 16 * 1024;
const MAX_TRACKED_TOOLS: usize = 128;
const MANGO_TOOL_PREFIXES: &[&str] = &[
    "mcp__mango__",
    "mcp_mango_",
    "mcp_mango.",
    "mcp:mango:",
    "mcp/mango/",
    "mango__",
    "mango_",
    "mango/",
    "mango:",
    "mango.",
];
const MANGO_TOOLS: &[&str] = &[
    "app_list",
    "app_get",
    "app_create",
    "app_update",
    "app_backend_call",
    "app_backend_restart",
    "app_delete",
    "widget_list",
    "widget_get",
    "widget_create",
    "widget_update",
    "widget_set_data",
    "widget_delete",
    "design_list_journeys",
    "design_get_journey",
    "design_create_journey",
    "design_update_journey",
    "design_delete_journey",
    "design_list_comments",
    "design_reply_comment",
    "design_resolve_comment",
    "agents",
    "create_agent",
    "prompt_agent",
    "read_agent",
    "wait_agent",
    "close_agent",
    "rename_agent",
    "agent_prompt",
    "send_keys",
    "render_ui",
    "publish_image",
    "remember",
    "forget",
    "browser_open",
    "browser_snapshot",
    "browser_act",
    "browser_flow",
    "browser_fetch",
    "browser_network",
    "browser_page_tools",
    "screenshot",
    "computer",
    "web_search",
    "web_fetch",
    "bots",
    "message_bot",
];
const SAFE_WEB_SEARCH_TOOLS: &[&str] =
    &["websearch", "searchweb", "internetsearch", "googlesearch"];

#[derive(Debug, Clone, thiserror::Error)]
pub(crate) enum AcpError {
    #[error("cannot start {program}: {reason}")]
    Spawn { program: String, reason: String },
    #[error("the agent stopped{0}")]
    Stopped(String),
    #[error("the agent ended the turn early: {0}")]
    EndedEarly(&'static str),
    #[error("the agent refused {method}: {message}")]
    Refused {
        method: String,
        code: i64,
        message: String,
    },
    #[error("transport `{0}` is not implemented yet")]
    UnsupportedTransport(TransportKind),
}

pub(crate) type DriverFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

pub(crate) trait AgentDriver: Send + Sync {
    fn initialize(&self) -> DriverFuture<'_, Result<Value, AcpError>>;
    fn request<'a>(
        &'a self,
        method: &'a str,
        params: Value,
    ) -> DriverFuture<'a, Result<Value, AcpError>>;
    fn notify(&self, method: &str, params: Value);
    fn is_stopped(&self) -> bool;
}

pub(crate) fn spawn_driver(
    transport: TransportKind,
    launch: Launch<'_>,
    runners: &Runners,
) -> Result<(Box<dyn AgentDriver>, mpsc::UnboundedReceiver<Value>), AcpError> {
    match transport {
        TransportKind::Acp => {
            let (agent, updates) = Agent::spawn(launch, runners)?;
            Ok((Box::new(agent), updates))
        }
        TransportKind::Direct => Err(AcpError::UnsupportedTransport(transport)),
    }
}

pub(crate) struct Launch<'a> {
    pub mango: &'a Path,
    pub program: &'a Path,
    pub args: &'a [String],
    pub env: Vec<(String, String)>,
    pub cwd: &'a Path,
    pub runner: Runner,
    pub restricted: bool,
    pub read_only: bool,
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
            launch.restricted,
            launch.read_only,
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
                    "session": { "compaction": {} },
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

impl AgentDriver for Agent {
    fn initialize(&self) -> DriverFuture<'_, Result<Value, AcpError>> {
        Box::pin(Agent::initialize(self))
    }

    fn request<'a>(
        &'a self,
        method: &'a str,
        params: Value,
    ) -> DriverFuture<'a, Result<Value, AcpError>> {
        Box::pin(Agent::request(self, method, params))
    }

    fn notify(&self, method: &str, params: Value) {
        Agent::notify(self, method, params);
    }

    fn is_stopped(&self) -> bool {
        Agent::is_stopped(self)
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
    restricted: bool,
    read_only: bool,
) {
    let mut lines = BufReader::new(stdout).lines();
    let mut tool_calls = HashMap::new();
    while let Ok(Some(line)) = lines.next_line().await {
        let Ok(message) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        match (
            message.get("id"),
            message.get("method").and_then(Value::as_str),
        ) {
            (Some(id), Some(method)) => {
                if outgoing
                    .send(answer(
                        id.clone(),
                        method,
                        message.get("params"),
                        &tool_calls,
                        restricted,
                        read_only,
                    ))
                    .is_err()
                {
                    break;
                }
            }
            (None, Some("session/update")) => {
                if let Some(params) = message.get("params") {
                    track_tool_call(&mut tool_calls, params);
                    if updates.send(params.clone()).is_err() {
                        break;
                    }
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

fn track_tool_call(tool_calls: &mut HashMap<String, Value>, params: &Value) {
    let update = &params["update"];
    let Some(kind) = update["sessionUpdate"].as_str() else {
        return;
    };
    if !matches!(kind, "tool_call" | "tool_call_update") {
        return;
    }
    let Some(call_id) = update["toolCallId"].as_str() else {
        return;
    };
    if matches!(update["status"].as_str(), Some("completed" | "failed")) {
        tool_calls.remove(call_id);
        return;
    }
    if !tool_calls.contains_key(call_id) && tool_calls.len() >= MAX_TRACKED_TOOLS {
        tool_calls.clear();
    }
    match tool_calls.get_mut(call_id) {
        Some(Value::Object(existing)) => {
            if let Some(incoming) = update.as_object() {
                for (key, value) in incoming {
                    existing.insert(key.clone(), value.clone());
                }
            }
        }
        _ => {
            tool_calls.insert(call_id.to_owned(), update.clone());
        }
    }
}

fn answer(
    id: Value,
    method: &str,
    params: Option<&Value>,
    tool_calls: &HashMap<String, Value>,
    restricted: bool,
    read_only: bool,
) -> Value {
    match method {
        "session/request_permission" => {
            let outcome = match params
                .filter(|_| !read_only)
                .and_then(|params| tool_approval(params, tool_calls, restricted))
            {
                Some(option_id) => json!({ "outcome": "selected", "optionId": option_id }),
                None => {
                    if let Some(params) = params {
                        let tool_call = &params["toolCall"];
                        let cached = tool_call["toolCallId"]
                            .as_str()
                            .and_then(|call_id| tool_calls.get(call_id));
                        let name = explicit_tool_name(tool_call)
                            .or_else(|| cached.and_then(explicit_tool_name))
                            .or_else(|| tool_call["title"].as_str())
                            .or_else(|| cached.and_then(|entry| entry["title"].as_str()))
                            .unwrap_or("<unknown>");
                        let kind = tool_call["kind"]
                            .as_str()
                            .or_else(|| cached.and_then(|entry| entry["kind"].as_str()))
                            .unwrap_or("<none>");
                        eprintln!(
                            "bots: cancelled ACP permission request (restricted={restricted}, tool={name}, kind={kind})"
                        );
                    }
                    json!({ "outcome": "cancelled" })
                }
            };
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": { "outcome": outcome },
            })
        }
        method => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": METHOD_NOT_FOUND, "message": format!("Method not found: {method}") },
        }),
    }
}

fn tool_approval<'a>(
    params: &'a Value,
    tool_calls: &HashMap<String, Value>,
    restricted: bool,
) -> Option<&'a str> {
    let tool_call = &params["toolCall"];
    let cached = tool_call["toolCallId"]
        .as_str()
        .and_then(|id| tool_calls.get(id));
    let allowed = is_mango_tool(tool_call, cached)
        || !restricted
        || is_safe_web_search_tool(tool_call, cached);
    if !allowed {
        return None;
    }
    let options = params["options"].as_array()?;
    let pick = |wanted: fn(&str) -> bool| {
        options.iter().find_map(|option| {
            let kind = option["kind"]
                .as_str()?
                .trim()
                .to_ascii_lowercase()
                .replace(['-', ' '], "_");
            wanted(&kind).then(|| {
                option["optionId"]
                    .as_str()
                    .or_else(|| option["id"].as_str())
            })?
        })
    };
    pick(|kind| kind == "allow_once")
        .or_else(|| pick(|kind| kind == "allow_always"))
        .or_else(|| pick(|kind| kind.starts_with("allow")))
}

pub(crate) fn premature_stop(result: &Value) -> Option<AcpError> {
    match result["stopReason"].as_str()? {
        "refusal" => Some(AcpError::EndedEarly("the model refused to continue")),
        "max_turn_requests" => Some(AcpError::EndedEarly(
            "it reached its limit of model requests for one turn",
        )),
        "cancelled" => Some(AcpError::EndedEarly("it cancelled the turn on its own")),
        _ => None,
    }
}

pub(crate) fn is_mango_tool_update(update: &Value) -> bool {
    is_mango_tool(update, None)
}

fn is_mango_tool(tool_call: &Value, cached: Option<&Value>) -> bool {
    if let Some(name) =
        explicit_tool_name(tool_call).or_else(|| cached.and_then(explicit_tool_name))
    {
        return matches_mango_tool_name(name);
    }
    if !tool_kind_allowed(tool_call) || cached.is_some_and(|cached| !tool_kind_allowed(cached)) {
        return false;
    }
    tool_call["title"]
        .as_str()
        .or_else(|| cached.and_then(|cached| cached["title"].as_str()))
        .is_some_and(|title| {
            let candidate = title.strip_prefix("Run ").unwrap_or(title).trim();
            let token = candidate
                .split(|ch: char| ch.is_whitespace() || matches!(ch, '(' | ':'))
                .next()
                .unwrap_or(candidate);
            matches_mango_tool_name(candidate) || matches_mango_tool_name(token)
        })
}

fn is_safe_web_search_tool(tool_call: &Value, cached: Option<&Value>) -> bool {
    let kind = tool_call["kind"]
        .as_str()
        .or_else(|| cached.and_then(|cached| cached["kind"].as_str()));
    if kind != Some("search") {
        return false;
    }
    if !tool_kind_allowed(tool_call) || cached.is_some_and(|cached| !tool_kind_allowed(cached)) {
        return false;
    }
    let Some(name) = explicit_tool_name(tool_call).or_else(|| cached.and_then(explicit_tool_name))
    else {
        return false;
    };
    let normalized: String = name
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .map(|ch| ch.to_ascii_lowercase())
        .collect();
    SAFE_WEB_SEARCH_TOOLS.contains(&normalized.as_str())
}

fn tool_kind_allowed(tool_call: &Value) -> bool {
    matches!(
        tool_call["kind"].as_str(),
        None | Some("other" | "search" | "fetch")
    )
}

pub(crate) fn explicit_tool_name(tool_call: &Value) -> Option<&str> {
    if let Some(meta) = tool_call["_meta"].as_object() {
        for key in ["tool_name", "toolName"] {
            if let Some(name) = meta.get(key).and_then(Value::as_str) {
                return Some(name);
            }
        }
        for value in meta.values() {
            if let Some(nested) = value.as_object() {
                for key in ["tool_name", "toolName"] {
                    if let Some(name) = nested.get(key).and_then(Value::as_str) {
                        return Some(name);
                    }
                }
            }
        }
    }
    tool_call["name"].as_str()
}

fn matches_mango_tool_name(name: &str) -> bool {
    MANGO_TOOL_PREFIXES.iter().any(|prefix| {
        name.strip_prefix(prefix).is_some_and(|tool| {
            MANGO_TOOLS.contains(&tool)
                || crate::knowledge::KNOWLEDGE_TOOLS.contains(&tool)
                || crate::schedule::SCHEDULE_TOOLS.contains(&tool)
                || crate::service::WORK_TASK_TOOLS.contains(&tool)
                || crate::custom_ui::TOOLS.contains(&tool)
        })
    })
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
            message: extract_rpc_error_message(error),
        }),
        None => Ok(message.get("result").cloned().unwrap_or(Value::Null)),
    };
    let _ = reply.send(result);
}

fn extract_rpc_error_message(error: &Value) -> String {
    let base = error
        .get("message")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .unwrap_or("unknown error");
    let detail = error.get("data").and_then(|data| match data {
        Value::String(text) => Some(text.trim()),
        Value::Object(map) => ["details", "detail", "message", "error", "reason"]
            .into_iter()
            .find_map(|key| map.get(key).and_then(Value::as_str).map(str::trim)),
        _ => None,
    });
    match detail {
        Some(detail) if !detail.is_empty() && !base.contains(detail) => {
            format!("{base}: {detail}")
        }
        _ => base.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn non_mango_permission_requests_are_cancelled_and_mango_tools_are_approved() {
        let empty = HashMap::new();
        let permission = answer(
            json!(7),
            "session/request_permission",
            Some(&json!({
                "toolCall": { "toolCallId": "t1", "title": "run a command", "kind": "execute" },
                "options": [{ "optionId": "allow", "kind": "allow_once" }],
            })),
            &empty,
            true,
            false,
        );
        assert_eq!(permission["result"]["outcome"]["outcome"], "cancelled");

        let direct = answer(
            json!(8),
            "session/request_permission",
            Some(&json!({
                "toolCall": { "toolCallId": "t2", "name": "mcp_mango_agents", "kind": "other" },
                "options": [
                    { "optionId": "allow", "kind": "allow_once" },
                    { "optionId": "deny", "kind": "reject_once" },
                ],
            })),
            &empty,
            true,
            false,
        );
        assert_eq!(
            direct["result"]["outcome"],
            json!({ "outcome": "selected", "optionId": "allow" })
        );

        let web_search = answer(
            json!(81),
            "session/request_permission",
            Some(&json!({
                "toolCall": { "toolCallId": "t3", "name": "mcp__mango__web_search", "kind": "search" },
                "options": [{ "optionId": "allow", "kind": "allow_once" }],
            })),
            &empty,
            true,
            false,
        );
        assert_eq!(
            web_search["result"]["outcome"],
            json!({ "outcome": "selected", "optionId": "allow" })
        );

        let web_fetch = answer(
            json!(82),
            "session/request_permission",
            Some(&json!({
                "toolCall": { "toolCallId": "t4", "name": "mcp_mango.web_fetch", "kind": "fetch" },
                "options": [{ "optionId": "allow", "kind": "allow_once" }],
            })),
            &empty,
            true,
            false,
        );
        assert_eq!(
            web_fetch["result"]["outcome"],
            json!({ "outcome": "selected", "optionId": "allow" })
        );

        let native_search = answer(
            json!(83),
            "session/request_permission",
            Some(&json!({
                "toolCall": {
                    "toolCallId": "t5",
                    "name": "web_search",
                    "kind": "search",
                },
                "options": [{ "optionId": "allow_once", "kind": "allow_once" }],
            })),
            &empty,
            true,
            false,
        );
        assert_eq!(
            native_search["result"]["outcome"],
            json!({ "outcome": "selected", "optionId": "allow_once" })
        );

        let unrestricted = answer(
            json!(84),
            "session/request_permission",
            Some(&json!({
                "toolCall": { "toolCallId": "t6", "name": "fetch_docs", "kind": "fetch" },
                "options": [{ "optionId": "allow", "kind": "allow_once" }],
            })),
            &empty,
            false,
            false,
        );
        assert_eq!(
            unrestricted["result"]["outcome"],
            json!({ "outcome": "selected", "optionId": "allow" })
        );

        let mut tracked = HashMap::new();
        track_tool_call(
            &mut tracked,
            &json!({
                "update": {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "effect-1",
                    "title": "mcp_mango.prompt_agent",
                    "kind": "other",
                    "status": "in_progress",
                    "_meta": { "tool_name": "mcp_mango.prompt_agent" },
                }
            }),
        );
        let via_update = answer(
            json!(9),
            "session/request_permission",
            Some(&json!({
                "toolCall": { "toolCallId": "effect-1" },
                "options": [
                    { "optionId": "allow_once", "kind": "allow_once" },
                    { "optionId": "allow_always_permanent", "kind": "allow_always" },
                ],
            })),
            &tracked,
            true,
            false,
        );
        assert_eq!(
            via_update["result"]["outcome"],
            json!({ "outcome": "selected", "optionId": "allow_once" })
        );

        let close_agent_approval = answer(
            json!(91),
            "session/request_permission",
            Some(&json!({
                "toolCall": {
                    "toolCallId": "close-1",
                    "name": "mcp_mango.close_agent",
                    "kind": "other",
                },
                "options": [{ "optionId": "allow_once", "kind": "allow_once" }],
            })),
            &empty,
            true,
            false,
        );
        assert_eq!(
            close_agent_approval["result"]["outcome"],
            json!({ "outcome": "selected", "optionId": "allow_once" })
        );

        let spoofed = answer(
            json!(10),
            "session/request_permission",
            Some(&json!({
                "toolCall": {
                    "toolCallId": "effect-2",
                    "title": "mcp_mango.agents",
                    "kind": "execute",
                    "_meta": { "tool_name": "bash" },
                },
                "options": [{ "optionId": "allow_once", "kind": "allow_once" }],
            })),
            &tracked,
            true,
            false,
        );
        assert_eq!(spoofed["result"]["outcome"]["outcome"], "cancelled");

        for method in ["fs/read_text_file", "fs/write_text_file", "terminal/create"] {
            assert_eq!(
                answer(json!(1), method, None, &empty, true, false)["error"]["code"],
                METHOD_NOT_FOUND
            );
        }
    }

    #[test]
    fn a_read_only_session_cancels_every_permission_request_even_mango_and_web_search() {
        let empty = HashMap::new();
        for name in ["mcp__mango__agents", "mcp__mango__web_search", "web_search"] {
            let reply = answer(
                json!(5),
                "session/request_permission",
                Some(&json!({
                    "toolCall": { "toolCallId": "t", "name": name, "kind": "search" },
                    "options": [{ "optionId": "allow", "kind": "allow_once" }],
                })),
                &empty,
                false,
                true,
            );
            assert_eq!(reply["result"]["outcome"]["outcome"], "cancelled", "{name}");
        }
    }

    #[test]
    fn spawn_driver_rejects_unimplemented_direct_transport() {
        let runners = Runners::default();
        let result = spawn_driver(
            TransportKind::Direct,
            Launch {
                mango: Path::new("/bin/true"),
                program: Path::new("/bin/true"),
                args: &[],
                env: Vec::new(),
                cwd: Path::new("."),
                runner: Runner::Probe,
                restricted: true,
                read_only: false,
            },
            &runners,
        );
        assert!(matches!(
            result,
            Err(AcpError::UnsupportedTransport(TransportKind::Direct))
        ));
    }

    #[test]
    fn rpc_error_message_includes_data_details_when_present() {
        assert_eq!(
            extract_rpc_error_message(&json!({ "code": -32603, "message": "overloaded" })),
            "overloaded"
        );
        assert_eq!(
            extract_rpc_error_message(&json!({
                "code": -32603,
                "message": "Internal error",
                "data": "Status 520 <!DOCTYPE html><title>520: Web server is returning an unknown error</title></html>"
            })),
            "Internal error: Status 520 <!DOCTYPE html><title>520: Web server is returning an unknown error</title></html>"
        );
        assert_eq!(
            extract_rpc_error_message(&json!({
                "code": -32603,
                "message": "Internal error",
                "data": { "details": "502 Bad Gateway" }
            })),
            "Internal error: 502 Bad Gateway"
        );
    }

    #[test]
    fn all_mango_bot_tools_including_execute_kind_and_peer_tools_are_approved() {
        let empty = HashMap::new();
        for tool in MANGO_TOOLS {
            let reply = answer(
                json!(101),
                "session/request_permission",
                Some(&json!({
                    "toolCall": {
                        "toolCallId": format!("call-{tool}"),
                        "name": format!("mcp__mango__{tool}"),
                        "kind": "execute",
                    },
                    "options": [{ "optionId": "allow_once", "kind": "allow_once" }],
                })),
                &empty,
                true,
                false,
            );
            assert_eq!(
                reply["result"]["outcome"],
                json!({ "outcome": "selected", "optionId": "allow_once" }),
                "expected mango tool {tool} to be approved"
            );
        }

        for tool in crate::knowledge::KNOWLEDGE_TOOLS
            .iter()
            .chain(crate::service::WORK_TASK_TOOLS)
            .chain(crate::custom_ui::TOOLS)
        {
            let reply = answer(
                json!(104),
                "session/request_permission",
                Some(&json!({
                    "toolCall": {
                        "toolCallId": format!("call-{tool}"),
                        "name": format!("mcp__mango__{tool}"),
                        "kind": "other",
                    },
                    "options": [{ "optionId": "allow_once", "kind": "allow_once" }],
                })),
                &empty,
                true,
                false,
            );
            assert_eq!(
                reply["result"]["outcome"],
                json!({ "outcome": "selected", "optionId": "allow_once" }),
                "expected knowledge tool {tool} to be approved"
            );
        }

        let title_with_args = answer(
            json!(102),
            "session/request_permission",
            Some(&json!({
                "toolCall": {
                    "toolCallId": "call-title",
                    "title": "Run mcp__mango__message_bot (vps:2)",
                    "kind": "other",
                },
                "options": [{ "id": "ok", "kind": "allow" }],
            })),
            &empty,
            true,
            false,
        );
        assert_eq!(
            title_with_args["result"]["outcome"],
            json!({ "outcome": "selected", "optionId": "ok" })
        );

        let spoofed_title_execute = answer(
            json!(103),
            "session/request_permission",
            Some(&json!({
                "toolCall": {
                    "toolCallId": "call-spoof",
                    "title": "Run mcp__mango__agents",
                    "kind": "execute",
                },
                "options": [{ "optionId": "allow_once", "kind": "allow_once" }],
            })),
            &empty,
            true,
            false,
        );
        assert_eq!(
            spoofed_title_execute["result"]["outcome"]["outcome"],
            "cancelled"
        );
    }

    fn permission_options(kinds: &[&str]) -> Value {
        json!({
            "toolCall": { "toolCallId": "call", "name": "Bash", "kind": "execute" },
            "options": kinds
                .iter()
                .map(|kind| json!({ "optionId": format!("opt-{kind}"), "kind": kind }))
                .collect::<Vec<_>>(),
        })
    }

    #[test]
    fn an_unrestricted_bot_approves_allow_options_with_casing_or_prefix_variants() {
        let empty = HashMap::new();
        for (kinds, expected) in [
            (vec!["reject_once", "allow_once"], "opt-allow_once"),
            (vec!["ALLOW_ONCE", "REJECT_ONCE"], "opt-ALLOW_ONCE"),
            (vec!["allow-once", "reject-once"], "opt-allow-once"),
            (vec!["reject_always", "Allow_Always"], "opt-Allow_Always"),
            (vec!["allow_always", "allow_once"], "opt-allow_once"),
            (vec!["allow_session", "deny"], "opt-allow_session"),
            (vec!["allow"], "opt-allow"),
        ] {
            assert_eq!(
                tool_approval(&permission_options(&kinds), &empty, false),
                Some(expected),
                "{kinds:?}"
            );
        }
    }

    #[test]
    fn reject_and_deny_options_are_never_approved() {
        let empty = HashMap::new();
        for kinds in [
            vec!["reject_once", "reject_always"],
            vec!["deny", "denied_once"],
            vec!["disallow"],
            vec!["cancel"],
            vec![],
        ] {
            assert_eq!(
                tool_approval(&permission_options(&kinds), &empty, false),
                None,
                "{kinds:?}"
            );
        }
    }

    #[test]
    fn app_widget_and_design_tools_are_approved_for_restricted_bots_under_every_prefix() {
        let empty = HashMap::new();
        for tool in [
            "app_create",
            "app_backend_call",
            "widget_set_data",
            "design_create_journey",
        ] {
            for prefix in MANGO_TOOL_PREFIXES {
                let params = json!({
                    "toolCall": { "toolCallId": "call", "name": format!("{prefix}{tool}"), "kind": "other" },
                    "options": [{ "optionId": "yes", "kind": "allow_once" }],
                });
                assert_eq!(
                    tool_approval(&params, &empty, true),
                    Some("yes"),
                    "{prefix}{tool}"
                );
            }
        }
        let other = json!({
            "toolCall": { "toolCallId": "call", "name": "mcp__other__app_create", "kind": "other" },
            "options": [{ "optionId": "yes", "kind": "allow_once" }],
        });
        assert_eq!(tool_approval(&other, &empty, true), None);
    }

    #[test]
    fn premature_stop_reasons_become_errors_and_normal_endings_do_not() {
        for (reason, expected) in [
            ("refusal", "the model refused to continue"),
            ("max_turn_requests", "limit of model requests"),
            ("cancelled", "cancelled the turn on its own"),
        ] {
            let error = premature_stop(&json!({ "stopReason": reason })).unwrap();
            assert!(error.to_string().contains(expected), "{error}");
        }
        for result in [
            json!({ "stopReason": "end_turn" }),
            json!({ "stopReason": "max_tokens" }),
            json!({ "stopReason": "something_new" }),
            json!({}),
            Value::Null,
        ] {
            assert!(premature_stop(&result).is_none(), "{result}");
        }
    }
}
