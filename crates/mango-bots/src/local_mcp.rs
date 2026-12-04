use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use mango_protocol::bots::DiscoveredMcp;
use reqwest::Client;
use rustix::process::{Pid, Signal, kill_process_group};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

use crate::composio::{discover_mcp_configs, truncate_output};

pub(crate) const LOCAL_MCP_TOOLS: &[&str] = &["local_mcp_list", "local_mcp_call"];
const PROTOCOL_VERSION: &str = "2025-06-18";
const START_TIMEOUT: Duration = Duration::from_secs(30);
const CALL_TIMEOUT: Duration = Duration::from_secs(120);
const MAX_OUTPUT_BYTES: usize = 64 * 1024;
const MAX_TOOL_PAGES: usize = 20;
const MAX_MESSAGE_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct LocalTool {
    pub name: String,
    pub description: String,
    pub input_schema: Value,
}

#[derive(Debug, Clone, PartialEq)]
enum Transport {
    Stdio {
        command: String,
        args: Vec<String>,
        env: Vec<(String, String)>,
        cwd: Option<String>,
    },
    Http {
        url: String,
        headers: Vec<(String, String)>,
    },
    Unsupported(&'static str),
}

#[derive(Debug, Clone)]
pub(crate) struct LocalServer {
    pub found: DiscoveredMcp,
    transport: Transport,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct CallArgs {
    pub server: String,
    pub path: Option<String>,
    pub tool: String,
    pub arguments: Option<serde_json::Map<String, Value>>,
}

pub(crate) fn servers(home: Option<&Path>, env: &[(String, String)]) -> Vec<LocalServer> {
    discover_mcp_configs(home)
        .into_iter()
        .map(|(found, config)| LocalServer {
            found,
            transport: transport(&config, env),
        })
        .collect()
}

fn transport(config: &Value, env: &[(String, String)]) -> Transport {
    let pairs = |key: &str| -> Vec<(String, String)> {
        config
            .get(key)
            .and_then(Value::as_object)
            .map(|table| {
                table
                    .iter()
                    .filter_map(|(name, value)| {
                        value
                            .as_str()
                            .map(|value| (name.clone(), expand(value, env)))
                    })
                    .collect()
            })
            .unwrap_or_default()
    };
    if ["type", "transport"]
        .iter()
        .any(|key| config.get(*key).and_then(Value::as_str) == Some("sse"))
    {
        return Transport::Unsupported(
            "legacy SSE servers are not supported, only stdio and streamable HTTP",
        );
    }
    if let Some(url) = ["url", "serverUrl", "httpUrl"]
        .iter()
        .find_map(|key| config.get(*key).and_then(Value::as_str))
    {
        return Transport::Http {
            url: expand(url, env),
            headers: pairs("headers"),
        };
    }
    let Some(command) = config.get("command").and_then(Value::as_str) else {
        return Transport::Unsupported("its config has neither a command nor a url");
    };
    Transport::Stdio {
        command: expand(command, env),
        args: config
            .get("args")
            .and_then(Value::as_array)
            .map(|args| {
                args.iter()
                    .filter_map(Value::as_str)
                    .map(|arg| expand(arg, env))
                    .collect()
            })
            .unwrap_or_default(),
        env: pairs("env"),
        cwd: config
            .get("cwd")
            .and_then(Value::as_str)
            .map(|cwd| expand(cwd, env)),
    }
}

fn expand(value: &str, env: &[(String, String)]) -> String {
    let mut out = String::with_capacity(value.len());
    let mut rest = value;
    while let Some(start) = rest.find("${") {
        let Some(end) = rest[start..].find('}') else {
            break;
        };
        out.push_str(&rest[..start]);
        let name = &rest[start + 2..start + end];
        let found = env
            .iter()
            .rev()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.clone())
            .or_else(|| std::env::var(name).ok());
        out.push_str(&found.unwrap_or_default());
        rest = &rest[start + end + 1..];
    }
    out.push_str(rest);
    out
}

pub(crate) async fn list_tools(
    server: &LocalServer,
    env: &[(String, String)],
) -> Result<Vec<LocalTool>, String> {
    let mut session = Session::open(server, env).await?;
    let mut tools = Vec::new();
    let mut cursor: Option<String> = None;
    for _ in 0..MAX_TOOL_PAGES {
        let params = cursor
            .as_ref()
            .map_or_else(|| json!({}), |cursor| json!({ "cursor": cursor }));
        let result = session.request("tools/list", params, START_TIMEOUT).await?;
        tools.extend(
            result
                .get("tools")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|tool| {
                    Some(LocalTool {
                        name: tool.get("name")?.as_str()?.to_owned(),
                        description: tool
                            .get("description")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .to_owned(),
                        input_schema: tool.get("inputSchema").cloned().unwrap_or(Value::Null),
                    })
                }),
        );
        cursor = result
            .get("nextCursor")
            .and_then(Value::as_str)
            .map(str::to_owned);
        if cursor.is_none() {
            break;
        }
    }
    Ok(tools)
}

pub(crate) async fn call_tool(
    server: &LocalServer,
    env: &[(String, String)],
    tool: &str,
    arguments: Value,
) -> Result<String, String> {
    let mut session = Session::open(server, env).await?;
    let result = session
        .request(
            "tools/call",
            json!({ "name": tool, "arguments": arguments }),
            CALL_TIMEOUT,
        )
        .await?;
    format_call_result(&result)
}

pub(crate) fn format_call_result(result: &Value) -> Result<String, String> {
    let parts: Vec<String> = match result.get("content").and_then(Value::as_array) {
        Some(items) if !items.is_empty() => items
            .iter()
            .map(|item| match item.get("text").and_then(Value::as_str) {
                Some(text) => text.to_owned(),
                None => item.to_string(),
            })
            .collect(),
        _ => vec![
            result
                .get("structuredContent")
                .unwrap_or(result)
                .to_string(),
        ],
    };
    let text = truncate_output(&parts.join("\n"), MAX_OUTPUT_BYTES);
    if result.get("isError").and_then(Value::as_bool) == Some(true) {
        Err(text)
    } else {
        Ok(text)
    }
}

pub(crate) async fn list_all(
    bindings: &[(String, String)],
    servers: &[LocalServer],
    env: &[(String, String)],
) -> String {
    if bindings.is_empty() {
        return "no local MCP servers are registered for this bot; the owner enables them in the bot's MCP settings".to_owned();
    }
    let listed = futures_util::future::join_all(bindings.iter().map(|(name, path)| async move {
        let Some(server) = servers
            .iter()
            .find(|server| server.found.name == *name && server.found.path == *path)
        else {
            return format!(
                "## {name} ({path})\nenabled, not loaded: {path} no longer configures it\n"
            );
        };
        match list_tools(server, env).await {
            Ok(tools) => describe_tools(&server.found, &tools),
            Err(error) => format!(
                "## {} ({} {})\nenabled, not loaded: {error}\n",
                server.found.name, server.found.source, server.found.path
            ),
        }
    }))
    .await;
    truncate_output(&listed.concat(), MAX_OUTPUT_BYTES)
}

fn describe_tools(server: &DiscoveredMcp, tools: &[LocalTool]) -> String {
    let mut text = format!(
        "## {} ({}, {} {})\n",
        server.name, server.transport, server.source, server.path
    );
    text.push_str(&format!("enabled, loaded, tools: {}\n", tools.len()));
    for tool in tools {
        text.push_str(&format!("- {}: {}\n", tool.name, tool.description.trim()));
        if !tool.input_schema.is_null() {
            text.push_str(&format!("  input: {}\n", tool.input_schema));
        }
    }
    text
}

enum Session {
    Stdio(Box<StdioSession>),
    Http(HttpSession),
}

impl Session {
    async fn open(server: &LocalServer, env: &[(String, String)]) -> Result<Self, String> {
        let mut session = match &server.transport {
            Transport::Stdio {
                command,
                args,
                env: extra,
                cwd,
            } => Self::Stdio(Box::new(StdioSession::spawn(
                command,
                args,
                env,
                extra,
                cwd.as_deref(),
            )?)),
            Transport::Http { url, headers } => Self::Http(HttpSession::new(url, headers)?),
            Transport::Unsupported(reason) => return Err((*reason).to_owned()),
        };
        session
            .request(
                "initialize",
                json!({
                    "protocolVersion": PROTOCOL_VERSION,
                    "capabilities": {},
                    "clientInfo": { "name": "mango", "version": env!("CARGO_PKG_VERSION") },
                }),
                START_TIMEOUT,
            )
            .await?;
        session.notify("notifications/initialized").await?;
        Ok(session)
    }

    async fn request(
        &mut self,
        method: &str,
        params: Value,
        limit: Duration,
    ) -> Result<Value, String> {
        let answer = match self {
            Self::Stdio(session) => {
                tokio::time::timeout(limit, session.request(method, params)).await
            }
            Self::Http(session) => {
                tokio::time::timeout(limit, session.request(method, params)).await
            }
        };
        answer.map_err(|_| format!("{method} timed out after {} s", limit.as_secs()))?
    }

    async fn notify(&mut self, method: &str) -> Result<(), String> {
        let message = json!({ "jsonrpc": "2.0", "method": method });
        match self {
            Self::Stdio(session) => session.send(&message).await,
            Self::Http(session) => session.post(&message, None).await.map(drop),
        }
    }
}

struct StdioSession {
    _child: Child,
    group: Option<Pid>,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: u64,
}

impl StdioSession {
    fn spawn(
        command: &str,
        args: &[String],
        login_env: &[(String, String)],
        extra: &[(String, String)],
        cwd: Option<&str>,
    ) -> Result<Self, String> {
        let mut process = Command::new(command);
        process
            .args(args)
            .envs(login_env.iter().cloned())
            .envs(extra.iter().cloned())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .process_group(0)
            .kill_on_drop(true);
        if let Some(cwd) = cwd {
            process.current_dir(cwd);
        }
        let mut child = process.spawn().map_err(|error| match error.kind() {
            std::io::ErrorKind::NotFound => format!("{command} was not found on this machine"),
            kind => format!("cannot start {command}: {kind}"),
        })?;
        let group = child
            .id()
            .and_then(|pid| i32::try_from(pid).ok())
            .and_then(Pid::from_raw);
        let stdin = child.stdin.take().ok_or("the server has no input")?;
        let stdout = child.stdout.take().ok_or("the server has no output")?;
        Ok(Self {
            _child: child,
            group,
            stdin,
            stdout: BufReader::new(stdout),
            next_id: 0,
        })
    }

    async fn send(&mut self, message: &Value) -> Result<(), String> {
        let mut line = message.to_string();
        line.push('\n');
        self.stdin
            .write_all(line.as_bytes())
            .await
            .map_err(|_| "the server stopped reading its input".to_owned())?;
        self.stdin
            .flush()
            .await
            .map_err(|_| "the server stopped reading its input".to_owned())
    }

    async fn next_line(&mut self) -> Result<Option<Vec<u8>>, String> {
        let mut line = Vec::new();
        let read = (&mut self.stdout)
            .take(MAX_MESSAGE_BYTES)
            .read_until(b'\n', &mut line)
            .await
            .map_err(|_| "the server output could not be read".to_owned())?;
        if read == 0 {
            return Ok(None);
        }
        if !line.ends_with(b"\n") && line.len() as u64 == MAX_MESSAGE_BYTES {
            return Err("the server sent a message over 16 MiB".to_owned());
        }
        Ok(Some(line))
    }

    async fn request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.next_id += 1;
        let id = self.next_id;
        self.send(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))
            .await?;
        loop {
            let line = self
                .next_line()
                .await?
                .ok_or_else(|| format!("the server exited before answering {method}"))?;
            let Ok(message) = serde_json::from_slice::<Value>(&line) else {
                continue;
            };
            if message.get("method").is_some() {
                if let Some(request) = message.get("id") {
                    self.send(&unsupported(request)).await?;
                }
                continue;
            }
            if message.get("id") == Some(&json!(id)) {
                return rpc_result(message);
            }
        }
    }
}

impl Drop for StdioSession {
    fn drop(&mut self) {
        if let Some(group) = self.group {
            let _ = kill_process_group(group, Signal::KILL);
        }
    }
}

struct HttpSession {
    http: Client,
    url: String,
    headers: Vec<(String, String)>,
    session: Option<String>,
    next_id: u64,
}

impl HttpSession {
    fn new(url: &str, headers: &[(String, String)]) -> Result<Self, String> {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let http = Client::builder()
            .timeout(CALL_TIMEOUT)
            .build()
            .map_err(|error| error.without_url().to_string())?;
        Ok(Self {
            http,
            url: url.to_owned(),
            headers: headers.to_vec(),
            session: None,
            next_id: 0,
        })
    }

    async fn post(&mut self, message: &Value, id: Option<u64>) -> Result<Option<Value>, String> {
        let mut request = self
            .http
            .post(&self.url)
            .header(
                reqwest::header::ACCEPT,
                "application/json, text/event-stream",
            )
            .json(message);
        for (name, value) in &self.headers {
            request = request.header(name, value);
        }
        if let Some(session) = &self.session {
            request = request.header("Mcp-Session-Id", session);
        }
        let mut response = request
            .send()
            .await
            .map_err(|error| format!("cannot reach the server: {}", error.without_url()))?;
        let status = response.status();
        if !status.is_success() {
            return Err(format!("the server answered {status}"));
        }
        if let Some(session) = response
            .headers()
            .get("mcp-session-id")
            .and_then(|value| value.to_str().ok())
        {
            self.session = Some(session.to_owned());
        }
        let Some(id) = id else {
            return Ok(None);
        };
        let is_sse = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .is_some_and(|kind| kind.contains("text/event-stream"));
        let mut body = Vec::new();
        loop {
            if is_sse && let Some(answer) = sse_answer(&mut body, id) {
                return Ok(Some(answer));
            }
            let chunk = response
                .chunk()
                .await
                .map_err(|error| format!("cannot read the answer: {}", error.without_url()))?;
            let Some(chunk) = chunk else {
                break;
            };
            if (body.len() + chunk.len()) as u64 > MAX_MESSAGE_BYTES {
                return Err("the server sent a message over 16 MiB".to_owned());
            }
            body.extend(chunk.iter().filter(|byte| **byte != b'\r'));
        }
        if is_sse {
            body.extend_from_slice(b"\n\n");
            return sse_answer(&mut body, id)
                .map(Some)
                .ok_or_else(|| "the server closed its stream without answering".to_owned());
        }
        serde_json::from_slice(&body)
            .map(Some)
            .map_err(|_| "the server answered with invalid JSON".to_owned())
    }

    async fn request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.next_id += 1;
        let id = self.next_id;
        let message = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        let answer = self
            .post(&message, Some(id))
            .await?
            .ok_or_else(|| format!("the server sent no answer to {method}"))?;
        rpc_result(answer)
    }
}

fn sse_answer(body: &mut Vec<u8>, id: u64) -> Option<Value> {
    while let Some(end) = body.windows(2).position(|pair| pair == b"\n\n") {
        let event: Vec<u8> = body.drain(..end + 2).collect();
        let data = String::from_utf8_lossy(&event)
            .lines()
            .filter_map(|line| line.strip_prefix("data:"))
            .map(str::trim_start)
            .collect::<Vec<_>>()
            .join("\n");
        if let Ok(message) = serde_json::from_str::<Value>(&data)
            && message.get("method").is_none()
            && message.get("id") == Some(&json!(id))
        {
            return Some(message);
        }
    }
    None
}

fn unsupported(id: &Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": -32601, "message": "mango does not support this request" },
    })
}

fn rpc_result(message: Value) -> Result<Value, String> {
    if let Some(error) = message.get("error").filter(|error| !error.is_null()) {
        return Err(error
            .get("message")
            .and_then(Value::as_str)
            .map_or_else(|| error.to_string(), str::to_owned));
    }
    Ok(message.get("result").cloned().unwrap_or(Value::Null))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncWriteExt;

    fn found() -> DiscoveredMcp {
        DiscoveredMcp {
            name: "tracker".to_owned(),
            ..DiscoveredMcp::default()
        }
    }

    #[test]
    fn config_values_expand_variables_from_the_login_env() {
        let env = vec![("TOKEN".to_owned(), "abc".to_owned())];
        assert_eq!(expand("Bearer ${TOKEN}", &env), "Bearer abc");
        assert_eq!(expand("${MANGO_LOCAL_MCP_UNSET}x", &env), "x");
        assert_eq!(expand("${open", &env), "${open");
    }

    #[test]
    fn a_config_maps_to_stdio_http_or_unsupported() {
        let env = vec![("KEY".to_owned(), "k".to_owned())];
        assert_eq!(
            transport(
                &json!({ "command": "python3", "args": ["server.py"], "env": { "API": "${KEY}" }, "cwd": "/srv" }),
                &env,
            ),
            Transport::Stdio {
                command: "python3".to_owned(),
                args: vec!["server.py".to_owned()],
                env: vec![("API".to_owned(), "k".to_owned())],
                cwd: Some("/srv".to_owned()),
            }
        );
        assert_eq!(
            transport(
                &json!({ "serverUrl": "https://mcp.example.com", "headers": { "Authorization": "${KEY}" } }),
                &env
            ),
            Transport::Http {
                url: "https://mcp.example.com".to_owned(),
                headers: vec![("Authorization".to_owned(), "k".to_owned())],
            }
        );
        assert_eq!(
            transport(&json!({ "type": "stdio" }), &env),
            Transport::Unsupported("its config has neither a command nor a url")
        );
        assert!(matches!(
            transport(
                &json!({ "type": "sse", "url": "https://mcp.example.com/sse" }),
                &env
            ),
            Transport::Unsupported(_)
        ));
    }

    #[test]
    fn call_results_join_text_and_report_tool_errors() {
        assert_eq!(
            format_call_result(
                &json!({ "content": [{ "type": "text", "text": "a" }, { "type": "text", "text": "b" }] })
            ),
            Ok("a\nb".to_owned())
        );
        assert_eq!(
            format_call_result(&json!({ "content": [], "structuredContent": { "n": 1 } })),
            Ok("{\"n\":1}".to_owned())
        );
        assert_eq!(
            format_call_result(
                &json!({ "isError": true, "content": [{ "type": "text", "text": "no" }] })
            ),
            Err("no".to_owned())
        );
    }

    #[tokio::test]
    async fn a_missing_command_is_reported_without_its_arguments() {
        let server = LocalServer {
            found: found(),
            transport: Transport::Stdio {
                command: "mango-local-mcp-missing".to_owned(),
                args: vec!["--token=hidden".to_owned()],
                env: Vec::new(),
                cwd: None,
            },
        };
        let error = list_tools(&server, &[]).await.unwrap_err();
        assert_eq!(
            error,
            "mango-local-mcp-missing was not found on this machine"
        );
    }

    #[tokio::test]
    async fn a_server_that_exits_early_fails_instead_of_hanging() {
        let server = LocalServer {
            found: found(),
            transport: Transport::Stdio {
                command: "true".to_owned(),
                args: Vec::new(),
                env: Vec::new(),
                cwd: None,
            },
        };
        let error = call_tool(&server, &[], "echo", json!({}))
            .await
            .unwrap_err();
        assert!(
            error.contains("before answering initialize") || error.contains("stopped reading"),
            "{error}"
        );
    }

    async fn serve_http(listener: tokio::net::TcpListener) {
        loop {
            let (mut socket, _) = listener.accept().await.unwrap();
            tokio::spawn(async move {
                let mut raw = Vec::new();
                let mut buffer = [0u8; 4096];
                let (head, body) = loop {
                    let read = socket.read(&mut buffer).await.unwrap();
                    raw.extend_from_slice(&buffer[..read]);
                    let text = String::from_utf8_lossy(&raw).to_string();
                    if let Some((head, body)) = text.split_once("\r\n\r\n") {
                        let length = head
                            .lines()
                            .find_map(|line| {
                                line.to_lowercase()
                                    .strip_prefix("content-length:")
                                    .map(|n| n.trim().parse::<usize>().unwrap())
                            })
                            .unwrap_or(0);
                        if body.len() >= length {
                            break (head.to_lowercase(), body.to_owned());
                        }
                    }
                };
                let message: Value = serde_json::from_str(&body).unwrap();
                let authorized = head.contains("authorization: bearer k");
                let in_session = head.contains("mcp-session-id: s1");
                let reply = match message["method"].as_str().unwrap() {
                    _ if !authorized => {
                        "HTTP/1.1 401 Unauthorized\r\ncontent-length: 0\r\n\r\n".to_owned()
                    }
                    "initialize" => {
                        let body = json!({ "jsonrpc": "2.0", "id": message["id"], "result": {} })
                            .to_string();
                        format!(
                            "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\nmcp-session-id: s1\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                            body.len()
                        )
                    }
                    _ if !in_session => {
                        "HTTP/1.1 400 Bad Request\r\ncontent-length: 0\r\n\r\n".to_owned()
                    }
                    "notifications/initialized" => {
                        "HTTP/1.1 202 Accepted\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
                            .to_owned()
                    }
                    _ => format!(
                        "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\n\r\ndata: {}\r\n\r\ndata: {}\r\n\r\n",
                        json!({ "jsonrpc": "2.0", "method": "notifications/progress" }),
                        json!({ "jsonrpc": "2.0", "id": message["id"], "result": { "tools": [{ "name": "search" }] } }),
                    ),
                };
                socket.write_all(reply.as_bytes()).await.unwrap();
                tokio::time::sleep(Duration::from_secs(60)).await;
            });
        }
    }

    #[tokio::test]
    async fn an_http_server_keeps_its_session_and_answers_over_an_open_sse_stream() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(serve_http(listener));
        let env = vec![("KEY".to_owned(), "k".to_owned())];
        let config = json!({ "url": format!("http://{address}/mcp"), "headers": { "Authorization": "Bearer ${KEY}" } });
        let server = LocalServer {
            found: found(),
            transport: transport(&config, &env),
        };
        let tools = tokio::time::timeout(Duration::from_secs(10), list_tools(&server, &env))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            tools
                .iter()
                .map(|tool| tool.name.as_str())
                .collect::<Vec<_>>(),
            ["search"]
        );

        let denied = LocalServer {
            found: found(),
            transport: transport(&config, &[("KEY".to_owned(), "wrong".to_owned())]),
        };
        assert_eq!(
            list_tools(&denied, &[]).await.unwrap_err(),
            "the server answered 401 Unauthorized"
        );
    }

    #[test]
    fn tool_descriptions_name_the_server_and_inputs() {
        let tools = vec![LocalTool {
            name: "echo".to_owned(),
            description: "Echo.".to_owned(),
            input_schema: json!({ "type": "object" }),
        }];
        assert_eq!(
            describe_tools(&found(), &tools),
            "## tracker (,  )\nenabled, loaded, tools: 1\n- echo: Echo.\n  input: {\"type\":\"object\"}\n"
        );
    }

    #[tokio::test]
    async fn the_list_shows_every_registered_server_as_loaded_or_not() {
        assert!(
            list_all(&[], &[], &[])
                .await
                .starts_with("no local MCP servers are registered for this bot")
        );
        let broken = LocalServer {
            found: DiscoveredMcp {
                path: "/home/.mcp.json".to_owned(),
                ..found()
            },
            transport: Transport::Stdio {
                command: "mango-local-mcp-missing".to_owned(),
                args: Vec::new(),
                env: Vec::new(),
                cwd: None,
            },
        };
        let bindings = [
            ("gone".to_owned(), "/home/.mcp.json".to_owned()),
            ("tracker".to_owned(), "/home/.mcp.json".to_owned()),
        ];
        assert_eq!(
            list_all(&bindings, &[broken], &[]).await,
            "## gone (/home/.mcp.json)\nenabled, not loaded: /home/.mcp.json no longer configures it\n\
             ## tracker ( /home/.mcp.json)\nenabled, not loaded: mango-local-mcp-missing was not found on this machine\n"
        );
    }
}
