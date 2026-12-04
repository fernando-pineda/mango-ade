use std::collections::HashMap;
use std::fs::DirBuilder;
use std::net::SocketAddr;
use std::os::unix::fs::DirBuilderExt;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use mango_bots::{
    BotsConfig, BotsService, COMPOSIO_VAULT_ENTRY, DEFAULT_COMPACT_AFTER,
    DEFAULT_COMPACT_MIN_MESSAGES, DEFAULT_MAX_WORKERS, DEFAULT_REFRESH, Host, NewWorker,
};
use mango_client::Client;
use mango_daemon::{DaemonConfig, Services, serve_until};
use mango_protocol::bots::{
    Action, AutomatedTaskSpec, Avatar, Bot, BotId, BotSpec, Bots, BotsRequest, BotsResponse,
    ComposioConnectionState, Computer, Outcome, Part, Role, TaskRunStatus,
};
use mango_protocol::session::{OwnedSession, SessionId, SessionInfo};
use mango_transport::{IdentityError, IdentitySource, LocalNode, UserId};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::oneshot;

struct NoNetwork;

impl IdentitySource for NoNetwork {
    async fn local(&self) -> Result<LocalNode, IdentityError> {
        Err(IdentityError::NotRunning("Stopped".to_owned()))
    }

    async fn whois(&self, _peer: SocketAddr) -> Result<Option<UserId>, IdentityError> {
        Ok(None)
    }
}

#[derive(Clone, Default)]
struct FakeHost {
    secrets: Arc<Mutex<HashMap<String, String>>>,
}

impl FakeHost {
    fn set_secret(&self, key: &str, value: &str) {
        self.secrets
            .lock()
            .unwrap()
            .insert(key.to_owned(), value.to_owned());
    }
}

impl Host for FakeHost {
    async fn agents(&self) -> Result<Vec<OwnedSession>, String> {
        Ok(Vec::new())
    }

    async fn create_agent(&self, _bot: BotId, _worker: NewWorker) -> Result<SessionInfo, String> {
        Err("not implemented".to_owned())
    }

    async fn prompt(&self, _agent: SessionId, _text: &str) -> Result<(), String> {
        Ok(())
    }

    async fn read(&self, _agent: SessionId, _lines: u32) -> Result<String, String> {
        Ok(String::new())
    }

    async fn close_agent(&self, agent: SessionId, _tree: bool) -> Result<Vec<SessionId>, String> {
        Ok(vec![agent])
    }

    async fn browse(&self, _bot: BotId, _url: &str) -> Result<(), String> {
        Ok(())
    }

    async fn screenshot(&self, _bot: BotId) -> Result<Vec<u8>, String> {
        Ok(Vec::new())
    }

    async fn open_screen(&self, _bot: BotId) -> Result<Option<Vec<u8>>, String> {
        Ok(None)
    }

    async fn computer(&self, _bot: BotId, _action: Computer) -> Result<(), String> {
        Ok(())
    }

    async fn close_display(&self, _bot: BotId) {}

    async fn password(&self, entry: &str) -> Result<Option<String>, String> {
        Ok(self.secrets.lock().unwrap().get(entry).cloned())
    }

    async fn login_env(&self) -> Vec<(String, String)> {
        Vec::new()
    }

    async fn read_login_env_again(&self) -> Vec<(String, String)> {
        Vec::new()
    }
}

#[derive(Default)]
struct MockComposioState {
    expected_api_key: String,
    auth_configs: HashMap<String, String>,
    accounts: Vec<MockAccount>,
    executed: Vec<(String, Value)>,
    removed: Vec<String>,
}

#[derive(Clone)]
struct MockAccount {
    id: String,
    user_id: String,
    toolkit: String,
    status: String,
    auth_config_id: String,
    alias: Option<String>,
}

struct MockComposioServer {
    base_url: String,
    state: Arc<Mutex<MockComposioState>>,
    handle: tokio::task::JoinHandle<()>,
}

impl Drop for MockComposioServer {
    fn drop(&mut self) {
        self.handle.abort();
    }
}

impl MockComposioServer {
    async fn start(expected_api_key: &str) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let state = Arc::new(Mutex::new(MockComposioState {
            expected_api_key: expected_api_key.to_owned(),
            ..MockComposioState::default()
        }));
        let shared = state.clone();
        let handle = tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let state = shared.clone();
                tokio::spawn(async move {
                    let mut buf = Vec::new();
                    let mut chunk = [0u8; 4096];
                    let mut header_end = None;
                    let mut content_length = 0usize;
                    loop {
                        let Ok(read) = stream.read(&mut chunk).await else {
                            return;
                        };
                        if read == 0 {
                            break;
                        }
                        buf.extend_from_slice(&chunk[..read]);
                        if header_end.is_none()
                            && let Some(pos) =
                                buf.windows(4).position(|window| window == b"\r\n\r\n")
                        {
                            header_end = Some(pos + 4);
                            let headers = String::from_utf8_lossy(&buf[..pos]);
                            for line in headers.lines() {
                                if let Some((name, value)) = line.split_once(':')
                                    && name.eq_ignore_ascii_case("content-length")
                                {
                                    content_length = value.trim().parse().unwrap_or(0);
                                }
                            }
                        }
                        if let Some(end) = header_end
                            && buf.len() >= end + content_length
                        {
                            break;
                        }
                    }
                    let Some(end) = header_end else {
                        return;
                    };
                    let head = String::from_utf8_lossy(&buf[..end]).to_string();
                    let body = String::from_utf8_lossy(&buf[end..end + content_length]).to_string();
                    let (status, content_type, response_body) = route_mock(&state, &head, &body);
                    let reply = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response_body}",
                        response_body.len()
                    );
                    let _ = stream.write_all(reply.as_bytes()).await;
                });
            }
        });
        Self {
            base_url: format!("http://{addr}/api/v3"),
            state,
            handle,
        }
    }

    fn activate_account(&self, connected_account_id: &str) {
        let mut guard = self.state.lock().unwrap();
        for account in &mut guard.accounts {
            if account.id == connected_account_id {
                account.status = "ACTIVE".to_owned();
            }
        }
    }

    fn seed_legacy_connect_account(&self, id: &str, toolkit: &str) {
        let mut guard = self.state.lock().unwrap();
        guard.accounts.push(MockAccount {
            id: id.to_owned(),
            user_id: String::new(),
            toolkit: toolkit.to_owned(),
            status: "ACTIVE".to_owned(),
            auth_config_id: String::new(),
            alias: None,
        });
    }
}

fn route_mock(
    state: &Arc<Mutex<MockComposioState>>,
    head: &str,
    body: &str,
) -> (&'static str, &'static str, String) {
    let mut lines = head.lines();
    let request_line = lines.next().unwrap_or_default();
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or_default();
    let target = parts.next().unwrap_or_default();
    let mut api_key = None;
    let mut consumer_key = None;
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("x-api-key") {
                api_key = Some(value.trim().to_owned());
            } else if name.eq_ignore_ascii_case("x-consumer-api-key") {
                consumer_key = Some(value.trim().to_owned());
            }
        }
    }
    let mut guard = state.lock().unwrap();
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let json_body: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    if method == "POST" && path == "/mcp" {
        if consumer_key.as_deref() != Some(guard.expected_api_key.as_str()) {
            return (
                "401 Unauthorized",
                "application/json",
                json!({
                    "error": "Authorization required",
                    "reason": "Bearer token rejected"
                })
                .to_string(),
            );
        }
        let tool = json_body
            .pointer("/params/name")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let inner = match tool {
            "COMPOSIO_MANAGE_CONNECTIONS" => {
                let toolkits = json_body
                    .pointer("/params/arguments/toolkits")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let mut results = serde_json::Map::new();
                for item in toolkits {
                    let slug = item
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_owned();
                    let action = item.get("action").and_then(Value::as_str).unwrap_or("list");
                    if action == "add" {
                        let id = format!("ca_{}_{}", slug, guard.accounts.len() + 1);
                        let alias = item.get("alias").and_then(Value::as_str).map(str::to_owned);
                        guard.accounts.push(MockAccount {
                            id: id.clone(),
                            user_id: String::new(),
                            toolkit: slug.clone(),
                            status: "INITIATED".to_owned(),
                            auth_config_id: String::new(),
                            alias,
                        });
                        results.insert(
                            slug,
                            json!({
                                "toolkit": item.get("name"),
                                "redirect_url": format!("https://connect.composio.dev/link/{id}"),
                                "connected_account_id": id,
                            }),
                        );
                    } else if action == "remove" {
                        let account_id = item
                            .get("account_id")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .to_owned();
                        guard.accounts.retain(|account| account.id != account_id);
                        guard.removed.push(account_id);
                        results.insert(slug, json!({ "successful": true }));
                    } else {
                        let accounts: Vec<Value> = guard
                            .accounts
                            .iter()
                            .filter(|account| account.toolkit == slug)
                            .map(|account| {
                                let mut entry = json!({
                                    "id": account.id,
                                    "status": account.status,
                                });
                                if let Some(ref alias) = account.alias {
                                    entry["alias"] = Value::String(alias.clone());
                                }
                                entry
                            })
                            .collect();
                        let status = if accounts.iter().any(|a| a["status"] == "ACTIVE") {
                            "active"
                        } else {
                            "initiated"
                        };
                        results.insert(
                            slug.clone(),
                            json!({
                                "toolkit": slug,
                                "status": status,
                                "accounts": accounts,
                            }),
                        );
                    }
                }
                json!({ "successful": true, "data": { "results": results } })
            }
            "COMPOSIO_SEARCH_TOOLS" => json!({
                "successful": true,
                "data": {
                    "tool_schemas": {
                        "GITHUB_LIST_ITEMS": {
                            "toolkit": "GITHUB",
                            "tool_slug": "GITHUB_LIST_ITEMS",
                            "description": "Lists recent items"
                        }
                    }
                }
            }),
            "COMPOSIO_MULTI_EXECUTE_TOOL" => {
                let first_tool = json_body
                    .pointer("/params/arguments/tools/0")
                    .cloned()
                    .unwrap_or(Value::Null);
                let slug = first_tool
                    .get("tool_slug")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned();
                guard.executed.push((slug.clone(), first_tool.clone()));
                json!({
                    "successful": true,
                    "data": {
                        "results": [{
                            "successful": true,
                            "response": {
                                "action": slug,
                                "count": 3,
                                "account": first_tool.get("account")
                            }
                        }]
                    }
                })
            }
            other => json!({ "successful": false, "error": format!("unknown tool {other}") }),
        };
        let sse = format!(
            "event: message\ndata: {}\n\n",
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "result": {
                    "content": [{ "type": "text", "text": inner.to_string() }]
                }
            })
        );
        return ("200 OK", "text/event-stream", sse);
    }
    if api_key.as_deref() != Some(guard.expected_api_key.as_str()) {
        return (
            "401 Unauthorized",
            "application/json",
            json!({ "message": "invalid api key" }).to_string(),
        );
    }
    let query_param = |key: &str| {
        query.split('&').find_map(|pair| {
            let (k, v) = pair.split_once('=')?;
            (k == key).then_some(v)
        })
    };
    let (status, payload) = match (method, path) {
        ("GET", "/api/v3/connected_accounts") => {
            let user_id = query_param("user_ids").unwrap_or_default();
            let items: Vec<Value> = guard
                .accounts
                .iter()
                .filter(|account| user_id.is_empty() || account.user_id == user_id)
                .map(|account| {
                    json!({
                        "id": account.id,
                        "status": account.status,
                        "toolkit": { "slug": account.toolkit },
                        "auth_config": { "id": account.auth_config_id },
                    })
                })
                .collect();
            ("200 OK", json!({ "items": items }))
        }
        ("GET", "/api/v3/toolkits") => match query_param("cursor") {
            Some("page2") => (
                "200 OK",
                json!({
                    "data": [
                        {
                            "slug": "notion",
                            "name": "Notion",
                            "logo": "https://logos.composio.dev/api/notion",
                            "description": "Manage docs and databases",
                            "categories": ["Productivity"]
                        },
                        {
                            "slug": "asana",
                            "name": "Asana",
                            "meta": {
                                "logo": "https://logos.composio.dev/api/asana",
                                "description": "Track team projects",
                                "categories": [{ "name": "Project Management" }]
                            }
                        }
                    ],
                    "next_cursor": null
                }),
            ),
            _ => (
                "200 OK",
                json!({
                    "items": [
                        {
                            "slug": "github",
                            "name": "GitHub",
                            "meta": {
                                "logo": "https://logos.composio.dev/api/github",
                                "description": "Repositories and pull requests",
                                "categories": ["Developer Tools"]
                            }
                        },
                        {
                            "slug": "linear",
                            "name": "Linear",
                            "logo": "https://logos.composio.dev/api/linear",
                            "category": "Issue Tracking"
                        }
                    ],
                    "next_cursor": "page2"
                }),
            ),
        },
        ("GET", "/api/v3/auth_configs") => {
            let toolkit = query_param("toolkit_slug").unwrap_or_default();
            let items: Vec<Value> = guard
                .auth_configs
                .get(toolkit)
                .map(|id| vec![json!({ "id": id, "toolkit": { "slug": toolkit } })])
                .unwrap_or_default();
            ("200 OK", json!({ "items": items }))
        }
        ("POST", "/api/v3/auth_configs") => {
            let toolkit = json_body
                .pointer("/toolkit/slug")
                .and_then(Value::as_str)
                .unwrap_or("unknown")
                .to_owned();
            let id = format!("ac_{toolkit}_1");
            guard.auth_configs.insert(toolkit, id.clone());
            ("200 OK", json!({ "auth_config": { "id": id } }))
        }
        ("POST", "/api/v3/connected_accounts/link") => {
            let auth_config_id = json_body["auth_config_id"]
                .as_str()
                .unwrap_or_default()
                .to_owned();
            let user_id = json_body["user_id"].as_str().unwrap_or_default().to_owned();
            let toolkit = guard
                .auth_configs
                .iter()
                .find_map(|(slug, id)| (id == &auth_config_id).then(|| slug.clone()))
                .unwrap_or_else(|| "github".to_owned());
            let id = format!("ca_{}_{}", toolkit, guard.accounts.len() + 1);
            guard.accounts.push(MockAccount {
                id: id.clone(),
                user_id,
                toolkit: toolkit.clone(),
                status: "INITIATED".to_owned(),
                auth_config_id,
                alias: None,
            });
            (
                "200 OK",
                json!({
                    "redirect_url": format!("https://connect.composio.dev/link/{id}"),
                    "connected_account_id": id,
                }),
            )
        }
        ("GET", "/api/v3/tools") => {
            let toolkit = query_param("toolkit_slug").unwrap_or("github");
            (
                "200 OK",
                json!({
                    "items": [
                        {
                            "slug": format!("{}_LIST_ITEMS", toolkit.to_ascii_uppercase()),
                            "name": "List items",
                            "description": "Lists recent items",
                            "toolkit": { "slug": toolkit }
                        }
                    ]
                }),
            )
        }
        ("DELETE", path) if path.starts_with("/api/v3/connected_accounts/") => {
            let account_id = path
                .trim_start_matches("/api/v3/connected_accounts/")
                .to_owned();
            guard.accounts.retain(|account| account.id != account_id);
            guard.removed.push(account_id);
            ("200 OK", json!({ "deleted": true }))
        }
        ("POST", path) if path.starts_with("/api/v3/tools/execute/") => {
            let slug = path.trim_start_matches("/api/v3/tools/execute/").to_owned();
            guard.executed.push((slug.clone(), json_body.clone()));
            (
                "200 OK",
                json!({
                    "successful": true,
                    "data": {
                        "action": slug,
                        "count": 3,
                        "account": json_body.get("connected_account_id")
                    }
                }),
            )
        }
        _ => (
            "404 Not Found",
            json!({ "message": format!("unhandled {method} {path}") }),
        ),
    };
    (status, "application/json", payload.to_string())
}

struct TempDir(PathBuf);

impl TempDir {
    fn new(prefix: &str) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let id = NEXT.fetch_add(1, Ordering::SeqCst);
        let path = std::env::temp_dir().join(format!("{prefix}-{}-{id}", std::process::id()));
        DirBuilder::new().mode(0o700).create(&path).unwrap();
        Self(path)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn test_bot_spec(name: &str) -> BotSpec {
    BotSpec {
        name: name.to_owned(),
        avatar: Avatar {
            shape: "mug".to_owned(),
            color: "#ff6a1a".to_owned(),
        },
        provider: "demo".to_owned(),
        model: None,
        effort: None,
        soul: String::new(),
        instructions: String::new(),
        turn_reminder: String::new(),
        calls_enabled: false,
        call_rules: String::new(),
        voice_id: None,
        call_cooldown_secs: Some(300),
        workspace: None,
        answer_prompts: Vec::new(),
        trust_worker_dirs: false,
    }
}

async fn send(client: &mut Client, request: BotsRequest) -> BotsResponse {
    client.request::<Bots>(request).await.unwrap()
}

async fn create_bot(client: &mut Client, name: &str) -> Bot {
    match send(client, BotsRequest::Create(test_bot_spec(name))).await {
        BotsResponse::Bot(bot) => bot,
        other => panic!("expected Bot response, got {other:?}"),
    }
}

#[tokio::test]
async fn composio_oauth_direct_action_and_scheduled_task_persist_to_chat() {
    let temp = TempDir::new("mbt");
    let home = temp.0.join("home");
    std::fs::create_dir_all(home.join(".config/mango")).unwrap();
    std::fs::write(
        home.join(".config/mango/mcp.json"),
        json!({
            "mcpServers": {
                "github-mcp": { "command": "npx", "args": ["-y", "github-server"] },
                "slack": { "url": "https://mcp.example.com/slack" }
            }
        })
        .to_string(),
    )
    .unwrap();

    let server = MockComposioServer::start("test-composio-secret").await;
    let host = FakeHost::default();
    let socket = temp.0.join("mango.sock");
    let service = BotsService::open(
        BotsConfig {
            state_dir: temp.0.join("state"),
            providers_file: temp.0.join("providers.toml"),
            mango_program: PathBuf::from("mango"),
            daemon_socket: socket.clone(),
            composio_base_url: Some(server.base_url.clone()),
            mcp_home: Some(home),
            task_poll_interval: Some(Duration::from_millis(80)),
            compact_after: DEFAULT_COMPACT_AFTER,
            compact_min_messages: DEFAULT_COMPACT_MIN_MESSAGES,
            max_workers: DEFAULT_MAX_WORKERS,
            refresh: DEFAULT_REFRESH,
        },
        host.clone(),
    )
    .unwrap();
    let services = Services::new().with(service).unwrap();
    let (shutdown, stopped) = oneshot::channel();
    let daemon_task = tokio::spawn(serve_until(
        DaemonConfig {
            socket: socket.clone(),
            quic_port: None,
        },
        NoNetwork,
        services,
        async {
            let _ = stopped.await;
        },
    ));
    let wait_deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    while !socket.exists() {
        if daemon_task.is_finished() {
            let outcome = daemon_task.await.unwrap();
            panic!("daemon exited before creating socket: {outcome:?}");
        }
        assert!(tokio::time::Instant::now() < wait_deadline);
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    let mut client = Client::connect_unix(&socket).await.unwrap();
    let bot = create_bot(&mut client, "OpsBot").await;

    let initial = match send(&mut client, BotsRequest::ComposioStatus(bot.id)).await {
        BotsResponse::ComposioStatus(overview) => overview,
        other => panic!("expected ComposioStatus, got {other:?}"),
    };
    assert!(!initial.configured);
    assert_eq!(initial.vault_entry, COMPOSIO_VAULT_ENTRY);
    assert_eq!(
        initial
            .detected_mcps
            .iter()
            .map(|mcp| (mcp.name.as_str(), mcp.path.as_str(), mcp.transport.as_str()))
            .collect::<Vec<_>>(),
        vec![
            ("github-mcp", "~/.config/mango/mcp.json", "stdio"),
            ("slack", "~/.config/mango/mcp.json", "http"),
        ]
    );
    assert!(initial.integrations.is_empty());

    host.set_secret(COMPOSIO_VAULT_ENTRY, "test-composio-secret");

    let link = match send(
        &mut client,
        BotsRequest::ComposioConnect {
            bot: bot.id,
            toolkit: "github".to_owned(),
        },
    )
    .await
    {
        BotsResponse::ComposioAuthLink(link) => link,
        other => panic!("expected ComposioAuthLink, got {other:?}"),
    };
    assert_eq!(link.toolkit, "github");
    assert!(
        link.redirect_url
            .starts_with("https://connect.composio.dev/link/")
    );
    let account_id = link.connected_account_id.clone().expect("account id");

    let pending = match send(&mut client, BotsRequest::ComposioStatus(bot.id)).await {
        BotsResponse::ComposioStatus(overview) => overview,
        other => panic!("expected ComposioStatus, got {other:?}"),
    };
    assert!(pending.configured);
    let github_pending = pending
        .integrations
        .iter()
        .find(|item| item.toolkit == "github")
        .unwrap();
    assert_eq!(github_pending.state, ComposioConnectionState::Pending);

    server.activate_account(&account_id);

    let connected = match send(&mut client, BotsRequest::ComposioStatus(bot.id)).await {
        BotsResponse::ComposioStatus(overview) => overview,
        other => panic!("expected ComposioStatus, got {other:?}"),
    };
    let github_connected = connected
        .integrations
        .iter()
        .find(|item| item.toolkit == "github")
        .unwrap();
    assert_eq!(github_connected.state, ComposioConnectionState::Connected);
    assert_eq!(
        github_connected.connected_account_id.as_deref(),
        Some(account_id.as_str())
    );
    assert_eq!(
        github_connected.logo.as_deref(),
        Some("https://logos.composio.dev/api/github")
    );
    assert_eq!(
        github_connected.category.as_deref(),
        Some("Developer Tools")
    );
    assert_eq!(
        connected
            .integrations
            .iter()
            .map(|item| item.toolkit.as_str())
            .collect::<Vec<_>>(),
        vec!["github", "asana", "linear", "notion"]
    );
    assert_eq!(
        connected.integrations[3].logo.as_deref(),
        Some("https://logos.composio.dev/api/notion")
    );

    let notion_link = match send(
        &mut client,
        BotsRequest::ComposioConnect {
            bot: bot.id,
            toolkit: "notion".to_owned(),
        },
    )
    .await
    {
        BotsResponse::ComposioAuthLink(link) => link,
        other => panic!("expected ComposioAuthLink for notion, got {other:?}"),
    };
    let with_pending = match send(&mut client, BotsRequest::ComposioStatus(bot.id)).await {
        BotsResponse::ComposioStatus(overview) => overview,
        other => panic!("expected ComposioStatus, got {other:?}"),
    };
    let ordered: Vec<&str> = with_pending
        .integrations
        .iter()
        .map(|item| item.toolkit.as_str())
        .collect();
    assert_eq!(ordered, vec!["github", "notion", "asana", "linear"]);
    let _ = notion_link;

    let actions = match send(
        &mut client,
        BotsRequest::ComposioActions {
            bot: bot.id,
            toolkit: "github".to_owned(),
        },
    )
    .await
    {
        BotsResponse::ComposioActions(actions) => actions,
        other => panic!("expected ComposioActions, got {other:?}"),
    };
    assert_eq!(actions.len(), 1);
    assert_eq!(actions[0].slug, "GITHUB_LIST_ITEMS");

    let manual_task = match send(
        &mut client,
        BotsRequest::CreateTask {
            bot: bot.id,
            spec: AutomatedTaskSpec {
                name: "Sync issues".to_owned(),
                toolkit: "github".to_owned(),
                action: "GITHUB_LIST_ITEMS".to_owned(),
                params_json: r#"{"repo":"mango-ade"}"#.to_owned(),
                schedule_secs: 0,
                enabled: false,
            },
        },
    )
    .await
    {
        BotsResponse::Task(task) => task,
        other => panic!("expected Task, got {other:?}"),
    };
    assert_eq!(manual_task.last_status, TaskRunStatus::Idle);

    let executed = match send(
        &mut client,
        BotsRequest::RunTask {
            bot: bot.id,
            task: manual_task.id,
        },
    )
    .await
    {
        BotsResponse::Task(task) => task,
        other => panic!("expected Task after RunTask, got {other:?}"),
    };
    assert_eq!(executed.last_status, TaskRunStatus::Succeeded);
    assert!(executed.last_run_ms.is_some());
    assert!(
        executed
            .last_output
            .as_deref()
            .unwrap_or_default()
            .contains("GITHUB_LIST_ITEMS")
    );

    let scheduled_task = match send(
        &mut client,
        BotsRequest::CreateTask {
            bot: bot.id,
            spec: AutomatedTaskSpec {
                name: "Hourly check".to_owned(),
                toolkit: "github".to_owned(),
                action: "GITHUB_LIST_ITEMS".to_owned(),
                params_json: r#"{"state":"open"}"#.to_owned(),
                schedule_secs: 60,
                enabled: true,
            },
        },
    )
    .await
    {
        BotsResponse::Task(task) => task,
        other => panic!("expected scheduled Task, got {other:?}"),
    };

    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    loop {
        let tasks = match send(&mut client, BotsRequest::ListTasks(bot.id)).await {
            BotsResponse::Tasks(tasks) => tasks,
            other => panic!("expected Tasks, got {other:?}"),
        };
        let found = tasks
            .iter()
            .find(|task| task.id == scheduled_task.id)
            .unwrap();
        if found.last_status == TaskRunStatus::Succeeded {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "scheduled task did not fire in time: {found:?}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    let history = match send(&mut client, BotsRequest::History(bot.id)).await {
        BotsResponse::History { messages, .. } => messages,
        other => panic!("expected History, got {other:?}"),
    };
    assert!(history.len() >= 2);
    assert!(history.iter().all(|message| message.role == Role::Bot));
    assert!(history.iter().any(|message| {
        message.parts.iter().any(|part| {
            matches!(
                part,
                Part::Tool {
                    action: Action::ComposioExecute { toolkit, action, .. },
                    outcome: Some(Outcome::Text(_)),
                    ..
                } if toolkit == "github" && action == "GITHUB_LIST_ITEMS"
            )
        }) && message
            .parts
            .iter()
            .any(|part| matches!(part, Part::Text(text) if text.contains("Hourly check")))
    }));

    let executed_calls = server.state.lock().unwrap().executed.clone();
    assert!(executed_calls.len() >= 2);
    assert_eq!(
        executed_calls[0].1["connected_account_id"],
        Value::String(account_id)
    );

    let deleted = send(
        &mut client,
        BotsRequest::DeleteTask {
            bot: bot.id,
            task: manual_task.id,
        },
    )
    .await;
    assert_eq!(deleted, BotsResponse::Accepted);

    let _ = shutdown.send(());
    let _ = daemon_task.await;
}

#[tokio::test]
async fn composio_connect_consumer_key_flow_and_deduped_401() {
    let temp = TempDir::new("mbt-ck");
    let server = MockComposioServer::start("ck_test_consumer_key").await;
    let host = FakeHost::default();
    let socket = temp.0.join("mango.sock");
    let service = BotsService::open(
        BotsConfig {
            state_dir: temp.0.join("state"),
            providers_file: temp.0.join("providers.toml"),
            mango_program: PathBuf::from("mango"),
            daemon_socket: socket.clone(),
            composio_base_url: Some(server.base_url.clone()),
            mcp_home: Some(temp.0.join("empty-home")),
            task_poll_interval: None,
            compact_after: DEFAULT_COMPACT_AFTER,
            compact_min_messages: DEFAULT_COMPACT_MIN_MESSAGES,
            max_workers: DEFAULT_MAX_WORKERS,
            refresh: DEFAULT_REFRESH,
        },
        host.clone(),
    )
    .unwrap();
    let services = Services::new().with(service).unwrap();
    let (shutdown, stopped) = oneshot::channel();
    let daemon_task = tokio::spawn(serve_until(
        DaemonConfig {
            socket: socket.clone(),
            quic_port: None,
        },
        NoNetwork,
        services,
        async {
            let _ = stopped.await;
        },
    ));
    let wait_deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    while !socket.exists() {
        assert!(tokio::time::Instant::now() < wait_deadline);
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    let mut client = Client::connect_unix(&socket).await.unwrap();
    let bot = create_bot(&mut client, "ConnectBot").await;

    host.set_secret(COMPOSIO_VAULT_ENTRY, "ck_wrong_key");
    let rejected = match send(&mut client, BotsRequest::ComposioStatus(bot.id)).await {
        BotsResponse::ComposioStatus(overview) => overview,
        other => panic!("expected ComposioStatus, got {other:?}"),
    };
    assert!(rejected.configured);
    let err = rejected.error.expect("expected 401 error");
    assert!(err.contains("401 Unauthorized"));
    assert!(!err.contains(';'));

    host.set_secret(COMPOSIO_VAULT_ENTRY, "  ck_test_consumer_key \n");
    let initial = match send(&mut client, BotsRequest::ComposioStatus(bot.id)).await {
        BotsResponse::ComposioStatus(overview) => overview,
        other => panic!("expected ComposioStatus, got {other:?}"),
    };
    assert!(initial.configured);
    assert!(initial.error.is_none());
    let github = initial
        .integrations
        .iter()
        .find(|item| item.toolkit == "github")
        .unwrap();
    assert_eq!(github.state, ComposioConnectionState::Disconnected);

    let link = match send(
        &mut client,
        BotsRequest::ComposioConnect {
            bot: bot.id,
            toolkit: "github".to_owned(),
        },
    )
    .await
    {
        BotsResponse::ComposioAuthLink(link) => link,
        other => panic!("expected ComposioAuthLink, got {other:?}"),
    };
    let account_id = link.connected_account_id.expect("account id");
    server.activate_account(&account_id);

    let connected = match send(&mut client, BotsRequest::ComposioStatus(bot.id)).await {
        BotsResponse::ComposioStatus(overview) => overview,
        other => panic!("expected ComposioStatus, got {other:?}"),
    };
    let github_connected = connected
        .integrations
        .iter()
        .find(|item| item.toolkit == "github")
        .unwrap();
    assert_eq!(github_connected.state, ComposioConnectionState::Connected);

    let actions = match send(
        &mut client,
        BotsRequest::ComposioActions {
            bot: bot.id,
            toolkit: "github".to_owned(),
        },
    )
    .await
    {
        BotsResponse::ComposioActions(actions) => actions,
        other => panic!("expected ComposioActions, got {other:?}"),
    };
    assert_eq!(actions[0].slug, "GITHUB_LIST_ITEMS");

    let task = match send(
        &mut client,
        BotsRequest::CreateTask {
            bot: bot.id,
            spec: AutomatedTaskSpec {
                name: "Connect sync".to_owned(),
                toolkit: "github".to_owned(),
                action: "GITHUB_LIST_ITEMS".to_owned(),
                params_json: "{}".to_owned(),
                schedule_secs: 0,
                enabled: false,
            },
        },
    )
    .await
    {
        BotsResponse::Task(task) => task,
        other => panic!("expected Task, got {other:?}"),
    };

    let ran = match send(
        &mut client,
        BotsRequest::RunTask {
            bot: bot.id,
            task: task.id,
        },
    )
    .await
    {
        BotsResponse::Task(task) => task,
        other => panic!("expected Task, got {other:?}"),
    };
    assert_eq!(ran.last_status, TaskRunStatus::Succeeded);
    let executed_calls = server.state.lock().unwrap().executed.clone();
    assert_eq!(executed_calls.len(), 1);
    assert_eq!(executed_calls[0].1["account"], Value::String(account_id));

    let _ = shutdown.send(());
    let _ = daemon_task.await;
}

struct TestDaemon {
    _dir: TempDir,
    shutdown: oneshot::Sender<()>,
    daemon_task: tokio::task::JoinHandle<Result<(), mango_daemon::DaemonError>>,
}

impl TestDaemon {
    async fn start(prefix: &str, api_key: &str) -> (Self, MockComposioServer, Client) {
        let dir = TempDir::new(prefix);
        let socket = dir.0.join("mango.sock");
        let server = MockComposioServer::start(api_key).await;
        let host = FakeHost::default();
        host.set_secret(COMPOSIO_VAULT_ENTRY, api_key);
        let service = BotsService::open(
            BotsConfig {
                state_dir: dir.0.join("state"),
                providers_file: dir.0.join("providers.toml"),
                mango_program: PathBuf::from("mango"),
                daemon_socket: socket.clone(),
                composio_base_url: Some(server.base_url.clone()),
                mcp_home: Some(dir.0.join("empty-home")),
                task_poll_interval: None,
                compact_after: DEFAULT_COMPACT_AFTER,
                compact_min_messages: DEFAULT_COMPACT_MIN_MESSAGES,
                max_workers: DEFAULT_MAX_WORKERS,
                refresh: DEFAULT_REFRESH,
            },
            host,
        )
        .unwrap();
        let services = Services::new().with(service).unwrap();
        let (shutdown, stopped) = oneshot::channel();
        let daemon_task = tokio::spawn(serve_until(
            DaemonConfig {
                socket: socket.clone(),
                quic_port: None,
            },
            NoNetwork,
            services,
            async {
                let _ = stopped.await;
            },
        ));
        let wait_deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        while !socket.exists() {
            assert!(tokio::time::Instant::now() < wait_deadline);
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let client = Client::connect_unix(&socket).await.unwrap();
        (
            Self {
                _dir: dir,
                shutdown,
                daemon_task,
            },
            server,
            client,
        )
    }

    async fn stop(self) {
        let _ = self.shutdown.send(());
        let _ = self.daemon_task.await;
    }
}

#[tokio::test]
async fn composio_connect_isolates_bots_supports_multi_account_reconnect_and_disconnect() {
    let (daemon, server, mut client) =
        TestDaemon::start("mbt-per-bot-ck", "ck_shared_consumer_key").await;
    server.seed_legacy_connect_account("github_violer-chagan", "github");
    let bot_lydia = create_bot(&mut client, "Lydia").await;
    let bot_mango = create_bot(&mut client, "Mango").await;

    for bot in [&bot_lydia, &bot_mango] {
        let overview = match send(&mut client, BotsRequest::ComposioStatus(bot.id)).await {
            BotsResponse::ComposioStatus(overview) => overview,
            other => panic!("expected ComposioStatus, got {other:?}"),
        };
        let github = overview
            .integrations
            .iter()
            .find(|item| item.toolkit == "github")
            .unwrap();
        assert_eq!(github.state, ComposioConnectionState::Disconnected);
        assert!(github.connected_account_id.is_none());
    }

    let mango_task = match send(
        &mut client,
        BotsRequest::CreateTask {
            bot: bot_mango.id,
            spec: AutomatedTaskSpec {
                name: "Mango github check".to_owned(),
                toolkit: "github".to_owned(),
                action: "GITHUB_LIST_ITEMS".to_owned(),
                params_json: "{}".to_owned(),
                schedule_secs: 0,
                enabled: false,
            },
        },
    )
    .await
    {
        BotsResponse::Task(task) => task,
        other => panic!("expected Task, got {other:?}"),
    };
    let failed_mango_run = match send(
        &mut client,
        BotsRequest::RunTask {
            bot: bot_mango.id,
            task: mango_task.id,
        },
    )
    .await
    {
        BotsResponse::Task(task) => task,
        other => panic!("expected Task, got {other:?}"),
    };
    assert_eq!(failed_mango_run.last_status, TaskRunStatus::Failed);
    assert!(
        failed_mango_run
            .last_output
            .as_deref()
            .unwrap_or_default()
            .contains("No connected Composio account")
    );
    assert!(server.state.lock().unwrap().executed.is_empty());

    let lydia_link = match send(
        &mut client,
        BotsRequest::ComposioConnect {
            bot: bot_lydia.id,
            toolkit: "github".to_owned(),
        },
    )
    .await
    {
        BotsResponse::ComposioAuthLink(link) => link,
        other => panic!("expected ComposioAuthLink, got {other:?}"),
    };
    let lydia_acc = lydia_link.connected_account_id.expect("lydia account id");
    server.activate_account(&lydia_acc);

    let lydia_status = match send(&mut client, BotsRequest::ComposioStatus(bot_lydia.id)).await {
        BotsResponse::ComposioStatus(overview) => overview,
        other => panic!("expected ComposioStatus, got {other:?}"),
    };
    let lydia_gh = lydia_status
        .integrations
        .iter()
        .find(|item| item.toolkit == "github")
        .unwrap();
    assert_eq!(lydia_gh.state, ComposioConnectionState::Connected);
    assert_eq!(
        lydia_gh.connected_account_id.as_deref(),
        Some(lydia_acc.as_str())
    );

    let mango_status = match send(&mut client, BotsRequest::ComposioStatus(bot_mango.id)).await {
        BotsResponse::ComposioStatus(overview) => overview,
        other => panic!("expected ComposioStatus, got {other:?}"),
    };
    let mango_gh = mango_status
        .integrations
        .iter()
        .find(|item| item.toolkit == "github")
        .unwrap();
    assert_eq!(mango_gh.state, ComposioConnectionState::Disconnected);
    assert!(mango_gh.connected_account_id.is_none());

    let mango_link = match send(
        &mut client,
        BotsRequest::ComposioConnect {
            bot: bot_mango.id,
            toolkit: "github".to_owned(),
        },
    )
    .await
    {
        BotsResponse::ComposioAuthLink(link) => link,
        other => panic!("expected ComposioAuthLink, got {other:?}"),
    };
    let mango_acc = mango_link.connected_account_id.expect("mango account id");
    assert_ne!(mango_acc, lydia_acc);
    server.activate_account(&mango_acc);

    let lydia_task = match send(
        &mut client,
        BotsRequest::CreateTask {
            bot: bot_lydia.id,
            spec: AutomatedTaskSpec {
                name: "Lydia github check".to_owned(),
                toolkit: "github".to_owned(),
                action: "GITHUB_LIST_ITEMS".to_owned(),
                params_json: "{}".to_owned(),
                schedule_secs: 0,
                enabled: false,
            },
        },
    )
    .await
    {
        BotsResponse::Task(task) => task,
        other => panic!("expected Task, got {other:?}"),
    };
    let ran_lydia = match send(
        &mut client,
        BotsRequest::RunTask {
            bot: bot_lydia.id,
            task: lydia_task.id,
        },
    )
    .await
    {
        BotsResponse::Task(task) => task,
        other => panic!("expected Task, got {other:?}"),
    };
    assert_eq!(ran_lydia.last_status, TaskRunStatus::Succeeded);

    let ran_mango = match send(
        &mut client,
        BotsRequest::RunTask {
            bot: bot_mango.id,
            task: mango_task.id,
        },
    )
    .await
    {
        BotsResponse::Task(task) => task,
        other => panic!("expected Task, got {other:?}"),
    };
    assert_eq!(ran_mango.last_status, TaskRunStatus::Succeeded);
    {
        let executed = server.state.lock().unwrap().executed.clone();
        assert_eq!(executed.len(), 2);
        assert_eq!(executed[0].1["account"], Value::String(lydia_acc.clone()));
        assert_eq!(executed[1].1["account"], Value::String(mango_acc.clone()));
    }

    let reconnect_link = match send(
        &mut client,
        BotsRequest::ComposioConnect {
            bot: bot_lydia.id,
            toolkit: "github".to_owned(),
        },
    )
    .await
    {
        BotsResponse::ComposioAuthLink(link) => link,
        other => panic!("expected ComposioAuthLink, got {other:?}"),
    };
    let lydia_acc_v2 = reconnect_link
        .connected_account_id
        .expect("reconnected account id");
    assert_ne!(lydia_acc_v2, lydia_acc);

    let while_reconnecting =
        match send(&mut client, BotsRequest::ComposioStatus(bot_lydia.id)).await {
            BotsResponse::ComposioStatus(overview) => overview,
            other => panic!("expected ComposioStatus, got {other:?}"),
        };
    let while_gh = while_reconnecting
        .integrations
        .iter()
        .find(|item| item.toolkit == "github")
        .unwrap();
    assert_eq!(while_gh.state, ComposioConnectionState::Connected);
    assert_eq!(
        while_gh.connected_account_id.as_deref(),
        Some(lydia_acc.as_str())
    );

    server.activate_account(&lydia_acc_v2);
    let after_reconnect = match send(&mut client, BotsRequest::ComposioStatus(bot_lydia.id)).await {
        BotsResponse::ComposioStatus(overview) => overview,
        other => panic!("expected ComposioStatus, got {other:?}"),
    };
    let reconnected_gh = after_reconnect
        .integrations
        .iter()
        .find(|item| item.toolkit == "github")
        .unwrap();
    assert_eq!(reconnected_gh.state, ComposioConnectionState::Connected);
    assert_eq!(
        reconnected_gh.connected_account_id.as_deref(),
        Some(lydia_acc_v2.as_str())
    );

    let disconnect_reply = send(
        &mut client,
        BotsRequest::ComposioDisconnect {
            bot: bot_lydia.id,
            toolkit: "github".to_owned(),
        },
    )
    .await;
    assert_eq!(disconnect_reply, BotsResponse::Accepted);
    assert!(server.state.lock().unwrap().removed.contains(&lydia_acc_v2));

    let lydia_after_disconnect =
        match send(&mut client, BotsRequest::ComposioStatus(bot_lydia.id)).await {
            BotsResponse::ComposioStatus(overview) => overview,
            other => panic!("expected ComposioStatus, got {other:?}"),
        };
    assert_eq!(
        lydia_after_disconnect
            .integrations
            .iter()
            .find(|item| item.toolkit == "github")
            .unwrap()
            .state,
        ComposioConnectionState::Disconnected
    );

    let mango_after_lydia_disconnect =
        match send(&mut client, BotsRequest::ComposioStatus(bot_mango.id)).await {
            BotsResponse::ComposioStatus(overview) => overview,
            other => panic!("expected ComposioStatus, got {other:?}"),
        };
    let mango_still = mango_after_lydia_disconnect
        .integrations
        .iter()
        .find(|item| item.toolkit == "github")
        .unwrap();
    assert_eq!(mango_still.state, ComposioConnectionState::Connected);
    assert_eq!(
        mango_still.connected_account_id.as_deref(),
        Some(mango_acc.as_str())
    );

    let mango_run_after = match send(
        &mut client,
        BotsRequest::RunTask {
            bot: bot_mango.id,
            task: mango_task.id,
        },
    )
    .await
    {
        BotsResponse::Task(task) => task,
        other => panic!("expected Task, got {other:?}"),
    };
    assert_eq!(mango_run_after.last_status, TaskRunStatus::Succeeded);

    daemon.stop().await;
}

#[tokio::test]
async fn composio_connect_migrates_unique_legacy_owner_without_leaking_to_other_bots() {
    let (daemon, server, mut client) = TestDaemon::start("mbt-legacy-ck", "ck_legacy_key").await;
    server.seed_legacy_connect_account("github_legacy_owner", "github");
    let bot_owner = create_bot(&mut client, "LegacyOwner").await;
    let bot_other = create_bot(&mut client, "OtherBot").await;

    let legacy_task = match send(
        &mut client,
        BotsRequest::CreateTask {
            bot: bot_owner.id,
            spec: AutomatedTaskSpec {
                name: "Existing github sync".to_owned(),
                toolkit: "github".to_owned(),
                action: "GITHUB_LIST_ITEMS".to_owned(),
                params_json: "{}".to_owned(),
                schedule_secs: 0,
                enabled: false,
            },
        },
    )
    .await
    {
        BotsResponse::Task(task) => task,
        other => panic!("expected Task, got {other:?}"),
    };

    let other_status = match send(&mut client, BotsRequest::ComposioStatus(bot_other.id)).await {
        BotsResponse::ComposioStatus(overview) => overview,
        other => panic!("expected ComposioStatus, got {other:?}"),
    };
    assert_eq!(
        other_status
            .integrations
            .iter()
            .find(|item| item.toolkit == "github")
            .unwrap()
            .state,
        ComposioConnectionState::Disconnected
    );

    let owner_status = match send(&mut client, BotsRequest::ComposioStatus(bot_owner.id)).await {
        BotsResponse::ComposioStatus(overview) => overview,
        other => panic!("expected ComposioStatus, got {other:?}"),
    };
    let owner_gh = owner_status
        .integrations
        .iter()
        .find(|item| item.toolkit == "github")
        .unwrap();
    assert_eq!(owner_gh.state, ComposioConnectionState::Connected);
    assert_eq!(
        owner_gh.connected_account_id.as_deref(),
        Some("github_legacy_owner")
    );

    let ran_legacy = match send(
        &mut client,
        BotsRequest::RunTask {
            bot: bot_owner.id,
            task: legacy_task.id,
        },
    )
    .await
    {
        BotsResponse::Task(task) => task,
        other => panic!("expected Task, got {other:?}"),
    };
    assert_eq!(ran_legacy.last_status, TaskRunStatus::Succeeded);

    assert_eq!(
        send(
            &mut client,
            BotsRequest::ComposioDisconnect {
                bot: bot_owner.id,
                toolkit: "github".to_owned(),
            },
        )
        .await,
        BotsResponse::Accepted
    );
    let owner_after = match send(&mut client, BotsRequest::ComposioStatus(bot_owner.id)).await {
        BotsResponse::ComposioStatus(overview) => overview,
        other => panic!("expected ComposioStatus, got {other:?}"),
    };
    assert_eq!(
        owner_after
            .integrations
            .iter()
            .find(|item| item.toolkit == "github")
            .unwrap()
            .state,
        ComposioConnectionState::Disconnected
    );

    daemon.stop().await;
}

#[tokio::test]
async fn composio_platform_isolates_bots_and_disconnects_per_bot() {
    let (daemon, server, mut client) =
        TestDaemon::start("mbt-platform-per-bot", "ak_platform_key").await;
    let bot_a = create_bot(&mut client, "PlatformA").await;
    let bot_b = create_bot(&mut client, "PlatformB").await;

    let link_a = match send(
        &mut client,
        BotsRequest::ComposioConnect {
            bot: bot_a.id,
            toolkit: "github".to_owned(),
        },
    )
    .await
    {
        BotsResponse::ComposioAuthLink(link) => link,
        other => panic!("expected ComposioAuthLink, got {other:?}"),
    };
    let acc_a = link_a.connected_account_id.expect("acc_a");
    server.activate_account(&acc_a);

    let status_b = match send(&mut client, BotsRequest::ComposioStatus(bot_b.id)).await {
        BotsResponse::ComposioStatus(overview) => overview,
        other => panic!("expected ComposioStatus, got {other:?}"),
    };
    assert_eq!(
        status_b
            .integrations
            .iter()
            .find(|item| item.toolkit == "github")
            .unwrap()
            .state,
        ComposioConnectionState::Disconnected
    );

    let link_b = match send(
        &mut client,
        BotsRequest::ComposioConnect {
            bot: bot_b.id,
            toolkit: "github".to_owned(),
        },
    )
    .await
    {
        BotsResponse::ComposioAuthLink(link) => link,
        other => panic!("expected ComposioAuthLink, got {other:?}"),
    };
    let acc_b = link_b.connected_account_id.expect("acc_b");
    server.activate_account(&acc_b);

    assert_eq!(
        send(
            &mut client,
            BotsRequest::ComposioDisconnect {
                bot: bot_a.id,
                toolkit: "github".to_owned(),
            },
        )
        .await,
        BotsResponse::Accepted
    );
    assert!(server.state.lock().unwrap().removed.contains(&acc_a));

    let status_a_after = match send(&mut client, BotsRequest::ComposioStatus(bot_a.id)).await {
        BotsResponse::ComposioStatus(overview) => overview,
        other => panic!("expected ComposioStatus, got {other:?}"),
    };
    assert_eq!(
        status_a_after
            .integrations
            .iter()
            .find(|item| item.toolkit == "github")
            .unwrap()
            .state,
        ComposioConnectionState::Disconnected
    );

    let status_b_after = match send(&mut client, BotsRequest::ComposioStatus(bot_b.id)).await {
        BotsResponse::ComposioStatus(overview) => overview,
        other => panic!("expected ComposioStatus, got {other:?}"),
    };
    assert_eq!(
        status_b_after
            .integrations
            .iter()
            .find(|item| item.toolkit == "github")
            .unwrap()
            .state,
        ComposioConnectionState::Connected
    );

    daemon.stop().await;
}
