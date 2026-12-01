use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Once;
use std::time::Duration;

use mango_protocol::bots::{
    BotId, ComposioActionInfo, ComposioAuthLink, ComposioConnectionState, ComposioIntegration,
    ComposioOverview, DiscoveredMcp,
};
use reqwest::Client;
use serde::Deserialize;
use serde_json::{Value, json};

pub const COMPOSIO_VAULT_ENTRY: &str = "composio";
pub const DEFAULT_BASE_URL: &str = "https://backend.composio.dev/api/v3";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_OUTPUT_BYTES: usize = 4096;
const TOOLKIT_PAGE_LIMIT: &str = "1000";
const MAX_PAGINATION_PAGES: usize = 20;
const SOURCES_TOML: &str = include_str!("../mcp_sources.toml");

static INSTALL_TLS: Once = Once::new();

#[derive(Deserialize)]
struct SourcesFile {
    #[serde(default)]
    source: Vec<SourceEntry>,
}

#[derive(Deserialize)]
struct SourceEntry {
    label: String,
    path: String,
}

#[derive(Debug, Clone)]
pub(crate) struct ConnectedAccount {
    pub id: String,
    pub toolkit: String,
    pub state: ComposioConnectionState,
    pub auth_config_id: Option<String>,
}

#[derive(Debug, Clone)]
pub(crate) struct ToolkitEntry {
    pub slug: String,
    pub label: String,
    pub logo: Option<String>,
    pub description: Option<String>,
    pub category: Option<String>,
}

#[derive(Clone)]
pub(crate) struct ComposioClient {
    http: Client,
    base_url: String,
}

impl ComposioClient {
    pub(crate) fn new(base_url: Option<String>) -> Self {
        INSTALL_TLS.call_once(|| {
            let _ = rustls::crypto::ring::default_provider().install_default();
        });
        let http = Client::builder()
            .timeout(REQUEST_TIMEOUT)
            .build()
            .unwrap_or_else(|_| Client::new());
        let resolved = base_url
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_BASE_URL.to_owned());
        Self {
            http,
            base_url: resolved.trim_end_matches('/').to_owned(),
        }
    }

    pub(crate) fn user_id(bot: BotId) -> String {
        format!("mango-bot-{}", bot.0)
    }

    pub(crate) async fn overview(
        &self,
        api_key: Option<&str>,
        bot: BotId,
        detected_mcps: Vec<DiscoveredMcp>,
    ) -> ComposioOverview {
        let Some(api_key) = api_key.filter(|key| !key.trim().is_empty()) else {
            let integrations = merge_integrations(&detected_mcps, &[], &[]);
            return ComposioOverview {
                configured: false,
                vault_entry: COMPOSIO_VAULT_ENTRY.to_owned(),
                detected_mcps,
                integrations,
                error: None,
            };
        };
        let user_id = Self::user_id(bot);
        let (accounts_result, toolkits_result) = tokio::join!(
            self.list_connected_accounts(api_key, &user_id),
            self.list_toolkits(api_key)
        );
        let mut errors = Vec::new();
        let accounts = match accounts_result {
            Ok(items) => items,
            Err(error) => {
                errors.push(error);
                Vec::new()
            }
        };
        let toolkits = match toolkits_result {
            Ok(items) => items,
            Err(error) => {
                errors.push(error);
                Vec::new()
            }
        };
        let integrations = merge_integrations(&detected_mcps, &accounts, &toolkits);
        ComposioOverview {
            configured: true,
            vault_entry: COMPOSIO_VAULT_ENTRY.to_owned(),
            detected_mcps,
            integrations,
            error: (!errors.is_empty()).then(|| errors.join("; ")),
        }
    }

    pub(crate) async fn list_connected_accounts(
        &self,
        api_key: &str,
        user_id: &str,
    ) -> Result<Vec<ConnectedAccount>, String> {
        let items = self
            .get_paginated(
                api_key,
                "connected_accounts",
                &[("user_ids", user_id), ("limit", "200")],
                "list connected accounts",
            )
            .await?;
        Ok(items
            .iter()
            .filter_map(|item| {
                let id = first_str(item, &["id", "nanoid"])?.to_owned();
                let toolkit = item
                    .pointer("/toolkit/slug")
                    .and_then(Value::as_str)
                    .or_else(|| first_str(item, &["toolkit_slug", "toolkitSlug", "appName"]))
                    .map(normalize_toolkit)?;
                if toolkit.is_empty() {
                    return None;
                }
                let state = parse_connection_state(item.get("status").and_then(Value::as_str));
                let auth_config_id = item
                    .pointer("/auth_config/id")
                    .and_then(Value::as_str)
                    .or_else(|| first_str(item, &["auth_config_id", "authConfigId"]))
                    .map(str::to_owned);
                Some(ConnectedAccount {
                    id,
                    toolkit,
                    state,
                    auth_config_id,
                })
            })
            .collect())
    }

    pub(crate) async fn list_toolkits(&self, api_key: &str) -> Result<Vec<ToolkitEntry>, String> {
        let items = self
            .get_paginated(
                api_key,
                "toolkits",
                &[("limit", TOOLKIT_PAGE_LIMIT)],
                "list toolkits",
            )
            .await?;
        let mut by_slug: BTreeMap<String, ToolkitEntry> = BTreeMap::new();
        for item in &items {
            let Some(raw_slug) = first_str(item, &["slug", "key", "name"]) else {
                continue;
            };
            let slug = normalize_toolkit(raw_slug);
            if slug.is_empty() {
                continue;
            }
            let label = first_str(item, &["name", "display_name"])
                .map(str::to_owned)
                .unwrap_or_else(|| title_case(&slug));
            let logo = extract_logo(item);
            let description = extract_description(item);
            let category = extract_category(item);
            by_slug.entry(slug.clone()).or_insert(ToolkitEntry {
                slug,
                label,
                logo,
                description,
                category,
            });
        }
        Ok(by_slug.into_values().collect())
    }

    async fn get_paginated(
        &self,
        api_key: &str,
        path: &str,
        base_query: &[(&str, &str)],
        operation: &str,
    ) -> Result<Vec<Value>, String> {
        let url = format!("{}/{path}", self.base_url);
        let mut collected = Vec::new();
        let mut cursor: Option<String> = None;
        let mut seen_cursors = BTreeSet::new();
        for _ in 0..MAX_PAGINATION_PAGES {
            let mut query: Vec<(&str, &str)> = base_query.to_vec();
            if let Some(ref token) = cursor {
                query.push(("cursor", token.as_str()));
            }
            let response = self
                .http
                .get(&url)
                .header("x-api-key", api_key)
                .query(&query)
                .send()
                .await
                .map_err(|error| format!("Composio request failed: {error}"))?;
            let body = parse_json_response(response, operation).await?;
            let page_items = extract_items(&body);
            if page_items.is_empty() {
                break;
            }
            collected.extend(page_items.iter().cloned());
            let Some(next) = extract_next_cursor(&body) else {
                break;
            };
            if !seen_cursors.insert(next.clone()) {
                break;
            }
            cursor = Some(next);
        }
        Ok(collected)
    }

    pub(crate) async fn initiate_connection(
        &self,
        api_key: &str,
        bot: BotId,
        toolkit: &str,
    ) -> Result<ComposioAuthLink, String> {
        let slug = validate_slug(toolkit, "toolkit")?;
        let auth_config_id = self.ensure_auth_config(api_key, &slug).await?;
        let url = format!("{}/connected_accounts/link", self.base_url);
        let response = self
            .http
            .post(&url)
            .header("x-api-key", api_key)
            .json(&json!({
                "auth_config_id": auth_config_id,
                "user_id": Self::user_id(bot),
            }))
            .send()
            .await
            .map_err(|error| format!("Composio connect failed: {error}"))?;
        let body = parse_json_response(response, "initiate connection").await?;
        let redirect_url = first_str(&body, &["redirect_url", "redirectUrl"])
            .ok_or_else(|| "Composio returned no OAuth redirect URL".to_owned())?
            .to_owned();
        let connected_account_id =
            first_str(&body, &["connected_account_id", "connectedAccountId", "id"])
                .map(str::to_owned);
        Ok(ComposioAuthLink {
            toolkit: slug,
            redirect_url,
            connected_account_id,
        })
    }

    async fn ensure_auth_config(&self, api_key: &str, toolkit: &str) -> Result<String, String> {
        let url = format!("{}/auth_configs", self.base_url);
        let list_response = self
            .http
            .get(&url)
            .header("x-api-key", api_key)
            .query(&[("toolkit_slug", toolkit)])
            .send()
            .await
            .map_err(|error| format!("Composio auth config lookup failed: {error}"))?;
        let list_body = parse_json_response(list_response, "list auth configs").await?;
        if let Some(existing) = extract_items(&list_body)
            .iter()
            .find_map(|item| first_str(item, &["id", "auth_config_id"]))
        {
            return Ok(existing.to_owned());
        }
        let create_response = self
            .http
            .post(&url)
            .header("x-api-key", api_key)
            .json(&json!({
                "toolkit": { "slug": toolkit },
                "auth_config": {
                    "type": "use_composio_managed_auth",
                    "name": format!("mango-{toolkit}"),
                }
            }))
            .send()
            .await
            .map_err(|error| format!("Composio auth config creation failed: {error}"))?;
        let create_body = parse_json_response(create_response, "create auth config").await?;
        create_body
            .pointer("/auth_config/id")
            .and_then(Value::as_str)
            .or_else(|| first_str(&create_body, &["id", "auth_config_id"]))
            .map(str::to_owned)
            .ok_or_else(|| format!("Composio returned no auth config for {toolkit}"))
    }

    pub(crate) async fn list_actions(
        &self,
        api_key: &str,
        toolkit: &str,
    ) -> Result<Vec<ComposioActionInfo>, String> {
        let slug = validate_slug(toolkit, "toolkit")?;
        let url = format!("{}/tools", self.base_url);
        let response = self
            .http
            .get(&url)
            .header("x-api-key", api_key)
            .query(&[("toolkit_slug", slug.as_str()), ("limit", "50")])
            .send()
            .await
            .map_err(|error| format!("Composio tools lookup failed: {error}"))?;
        let body = parse_json_response(response, "list actions").await?;
        let items = extract_items(&body);
        Ok(items
            .iter()
            .filter_map(|item| {
                let action_slug = first_str(item, &["slug", "name"])?.to_owned();
                let name = first_str(item, &["name", "display_name"])
                    .unwrap_or(&action_slug)
                    .to_owned();
                let description = item
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .trim()
                    .to_owned();
                let item_toolkit = item
                    .pointer("/toolkit/slug")
                    .and_then(Value::as_str)
                    .map(normalize_toolkit)
                    .filter(|value| !value.is_empty())
                    .unwrap_or_else(|| slug.clone());
                Some(ComposioActionInfo {
                    slug: action_slug,
                    name,
                    description,
                    toolkit: item_toolkit,
                })
            })
            .collect())
    }

    pub(crate) async fn execute_action(
        &self,
        api_key: &str,
        bot: BotId,
        toolkit: &str,
        action: &str,
        arguments: Value,
    ) -> Result<String, String> {
        let toolkit_slug = validate_slug(toolkit, "toolkit")?;
        let action_slug = validate_action_slug(action)?;
        let user_id = Self::user_id(bot);
        let accounts = self.list_connected_accounts(api_key, &user_id).await?;
        let connected_account_id = accounts
            .iter()
            .find(|account| {
                account.toolkit == toolkit_slug
                    && account.state == ComposioConnectionState::Connected
            })
            .map(|account| account.id.clone());
        let mut payload = json!({
            "user_id": user_id,
            "arguments": arguments,
        });
        if let Some(account_id) = connected_account_id {
            payload["connected_account_id"] = Value::String(account_id);
        }
        let url = format!("{}/tools/execute/{action_slug}", self.base_url);
        let response = self
            .http
            .post(&url)
            .header("x-api-key", api_key)
            .json(&payload)
            .send()
            .await
            .map_err(|error| format!("Composio action execution failed: {error}"))?;
        let body = parse_json_response(response, "execute action").await?;
        if body.get("successful").and_then(Value::as_bool) == Some(false) {
            let reason = body
                .get("error")
                .and_then(|value| match value {
                    Value::String(text) => Some(text.clone()),
                    other if !other.is_null() => Some(other.to_string()),
                    _ => None,
                })
                .unwrap_or_else(|| format!("{action_slug} failed"));
            return Err(truncate_output(&reason, MAX_OUTPUT_BYTES));
        }
        let summary = match body.get("data") {
            Some(Value::String(text)) => text.clone(),
            Some(value) if !value.is_null() => {
                serde_json::to_string_pretty(value).unwrap_or_else(|_| value.to_string())
            }
            _ => serde_json::to_string_pretty(&body).unwrap_or_else(|_| body.to_string()),
        };
        Ok(truncate_output(&summary, MAX_OUTPUT_BYTES))
    }
}

pub(crate) fn discover_mcps(home_override: Option<&Path>) -> Vec<DiscoveredMcp> {
    let Some(home) = home_override.map(Path::to_path_buf).or_else(home_dir) else {
        return Vec::new();
    };
    let parsed: SourcesFile =
        toml::from_str(SOURCES_TOML).unwrap_or(SourcesFile { source: Vec::new() });
    let mut seen = BTreeSet::new();
    let mut found = Vec::new();
    for source in parsed.source {
        let path = home.join(&source.path);
        let Ok(raw) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(json) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        collect_mcp_tables(&json, &source.label, &mut seen, &mut found);
    }
    found
}

fn collect_mcp_tables(
    root: &Value,
    source_label: &str,
    seen: &mut BTreeSet<(String, String, String)>,
    out: &mut Vec<DiscoveredMcp>,
) {
    for key in ["mcpServers", "mcp_servers", "servers"] {
        if let Some(table) = root.get(key).and_then(Value::as_object) {
            collect_servers(table, source_label, seen, out);
        }
    }
    if let Some(projects) = root.get("projects").and_then(Value::as_object) {
        for project in projects.values() {
            for key in ["mcpServers", "mcp_servers"] {
                if let Some(table) = project.get(key).and_then(Value::as_object) {
                    collect_servers(table, source_label, seen, out);
                }
            }
        }
    }
}

fn collect_servers(
    table: &serde_json::Map<String, Value>,
    source_label: &str,
    seen: &mut BTreeSet<(String, String, String)>,
    out: &mut Vec<DiscoveredMcp>,
) {
    for (name, config) in table {
        let toolkit = infer_toolkit(name, config);
        if toolkit.is_empty() || toolkit == "mango" {
            continue;
        }
        let (transport, target) = server_transport(config);
        let dedupe_key = (toolkit.clone(), name.clone(), source_label.to_owned());
        if seen.insert(dedupe_key) {
            out.push(DiscoveredMcp {
                name: name.clone(),
                toolkit,
                source: source_label.to_owned(),
                transport,
                target,
            });
        }
    }
}

fn server_transport(config: &Value) -> (String, String) {
    if let Some(url) = first_str(config, &["url", "serverUrl", "httpUrl"]) {
        return ("http".to_owned(), url.to_owned());
    }
    if let Some(command) = config.get("command").and_then(Value::as_str) {
        return ("stdio".to_owned(), command.to_owned());
    }
    ("configured".to_owned(), String::new())
}

fn infer_toolkit(name: &str, config: &Value) -> String {
    let from_name = normalize_toolkit(name);
    if !from_name.is_empty() && from_name != "composio" {
        return from_name;
    }
    if let Some(url) = first_str(config, &["url", "serverUrl", "httpUrl"])
        && let Some(segment) = url.split('/').rfind(|part| !part.is_empty())
    {
        let from_url = normalize_toolkit(segment);
        if !from_url.is_empty() && from_url != "mcp" && from_url != "sse" {
            return from_url;
        }
    }
    from_name
}

pub(crate) fn normalize_toolkit(raw: &str) -> String {
    let mut cleaned = raw
        .trim()
        .to_lowercase()
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() { ch } else { '_' })
        .collect::<String>();
    while cleaned.contains("__") {
        cleaned = cleaned.replace("__", "_");
    }
    let mut trimmed = cleaned.trim_matches('_').to_owned();
    for prefix in ["composio_", "mcp_", "server_"] {
        if let Some(rest) = trimmed.strip_prefix(prefix)
            && !rest.is_empty()
        {
            trimmed = rest.to_owned();
        }
    }
    for suffix in ["_composio", "_mcp", "_server", "_tools"] {
        if let Some(rest) = trimmed.strip_suffix(suffix)
            && !rest.is_empty()
        {
            trimmed = rest.to_owned();
        }
    }
    match trimmed.as_str() {
        "gh" => "github".to_owned(),
        "gcal" | "google_calendar" => "googlecalendar".to_owned(),
        "gdrive" | "google_drive" => "googledrive".to_owned(),
        "gsheets" | "google_sheets" => "googlesheets".to_owned(),
        "gdocs" | "google_docs" => "googledocs".to_owned(),
        _ => trimmed,
    }
}

fn merge_integrations(
    detected: &[DiscoveredMcp],
    accounts: &[ConnectedAccount],
    toolkits: &[ToolkitEntry],
) -> Vec<ComposioIntegration> {
    let mut by_slug: BTreeMap<String, ComposioIntegration> = BTreeMap::new();
    for toolkit in toolkits {
        by_slug.insert(
            toolkit.slug.clone(),
            ComposioIntegration {
                toolkit: toolkit.slug.clone(),
                label: toolkit.label.clone(),
                logo: toolkit.logo.clone(),
                description: toolkit.description.clone(),
                category: toolkit.category.clone(),
                detected_from: Vec::new(),
                state: ComposioConnectionState::Disconnected,
                connected_account_id: None,
                auth_config_id: None,
            },
        );
    }
    for mcp in detected {
        let entry = by_slug
            .entry(mcp.toolkit.clone())
            .or_insert_with(|| ComposioIntegration {
                toolkit: mcp.toolkit.clone(),
                label: title_case(&mcp.toolkit),
                logo: None,
                description: None,
                category: None,
                detected_from: Vec::new(),
                state: ComposioConnectionState::Disconnected,
                connected_account_id: None,
                auth_config_id: None,
            });
        let origin = format!("{} ({})", mcp.name, mcp.source);
        if !entry.detected_from.contains(&origin) {
            entry.detected_from.push(origin);
        }
    }
    for account in accounts {
        let entry = by_slug
            .entry(account.toolkit.clone())
            .or_insert_with(|| ComposioIntegration {
                toolkit: account.toolkit.clone(),
                label: title_case(&account.toolkit),
                logo: None,
                description: None,
                category: None,
                detected_from: Vec::new(),
                state: ComposioConnectionState::Disconnected,
                connected_account_id: None,
                auth_config_id: None,
            });
        if state_rank(account.state) >= state_rank(entry.state) {
            entry.state = account.state;
            entry.connected_account_id = Some(account.id.clone());
            if account.auth_config_id.is_some() {
                entry.auth_config_id = account.auth_config_id.clone();
            }
        }
    }
    let mut list: Vec<ComposioIntegration> = by_slug.into_values().collect();
    list.sort_by(|left, right| {
        let left_key = (
            std::cmp::Reverse(state_rank(left.state)),
            left.detected_from.is_empty(),
            left.label.to_lowercase(),
            left.toolkit.as_str(),
        );
        let right_key = (
            std::cmp::Reverse(state_rank(right.state)),
            right.detected_from.is_empty(),
            right.label.to_lowercase(),
            right.toolkit.as_str(),
        );
        left_key.cmp(&right_key)
    });
    list
}

fn state_rank(state: ComposioConnectionState) -> u8 {
    match state {
        ComposioConnectionState::Connected => 2,
        ComposioConnectionState::Pending => 1,
        ComposioConnectionState::Disconnected => 0,
    }
}

fn parse_connection_state(status: Option<&str>) -> ComposioConnectionState {
    match status.unwrap_or_default().to_ascii_uppercase().as_str() {
        "ACTIVE" | "CONNECTED" => ComposioConnectionState::Connected,
        "INITIATED" | "INITIALIZING" | "PENDING" => ComposioConnectionState::Pending,
        _ => ComposioConnectionState::Disconnected,
    }
}

async fn parse_json_response(
    response: reqwest::Response,
    operation: &str,
) -> Result<Value, String> {
    let status = response.status();
    let text = response
        .text()
        .await
        .map_err(|error| format!("Composio {operation} read failed: {error}"))?;
    if !status.is_success() {
        let detail = serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|json| {
                first_str(&json, &["message", "error", "detail"])
                    .or_else(|| json.pointer("/error/message").and_then(Value::as_str))
                    .map(str::to_owned)
            })
            .unwrap_or_else(|| truncate_output(text.trim(), 240));
        return Err(format!("Composio {operation} returned {status}: {detail}"));
    }
    serde_json::from_str(&text)
        .map_err(|error| format!("Composio {operation} returned invalid JSON: {error}"))
}

fn extract_items(body: &Value) -> &[Value] {
    for key in ["items", "data"] {
        if let Some(items) = body.get(key).and_then(Value::as_array) {
            return items.as_slice();
        }
    }
    if let Some(items) = body.as_array() {
        return items.as_slice();
    }
    &[]
}

fn extract_next_cursor(body: &Value) -> Option<String> {
    first_str(body, &["next_cursor", "nextCursor"]).map(str::to_owned)
}

fn extract_logo(item: &Value) -> Option<String> {
    first_str(item, &["logo", "logo_url", "icon"])
        .or_else(|| item.pointer("/meta/logo").and_then(Value::as_str))
        .or_else(|| item.pointer("/meta/logo_url").and_then(Value::as_str))
        .map(str::trim)
        .filter(|url| url.starts_with("https://") || url.starts_with("http://"))
        .map(str::to_owned)
}

fn extract_description(item: &Value) -> Option<String> {
    first_str(item, &["description"])
        .or_else(|| item.pointer("/meta/description").and_then(Value::as_str))
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
}

fn extract_category(item: &Value) -> Option<String> {
    if let Some(direct) = first_str(item, &["category"])
        .or_else(|| item.pointer("/meta/category").and_then(Value::as_str))
    {
        return Some(direct.trim().to_owned());
    }
    let list = item
        .get("categories")
        .and_then(Value::as_array)
        .or_else(|| item.pointer("/meta/categories").and_then(Value::as_array))?;
    list.iter().find_map(|entry| {
        entry
            .as_str()
            .or_else(|| first_str(entry, &["name", "slug"]))
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
    })
}

fn first_str<'a>(value: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter()
        .find_map(|key| value.get(*key).and_then(Value::as_str))
        .filter(|text| !text.trim().is_empty())
}

fn validate_slug(raw: &str, field: &str) -> Result<String, String> {
    let normalized = normalize_toolkit(raw);
    if normalized.is_empty() {
        return Err(format!("{field} cannot be empty"));
    }
    Ok(normalized)
}

fn validate_action_slug(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || !trimmed
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-')
    {
        return Err(
            "action slug must contain only letters, digits, underscores, or hyphens".to_owned(),
        );
    }
    Ok(trimmed.to_owned())
}

fn title_case(slug: &str) -> String {
    slug.split('_')
        .filter(|part| !part.is_empty())
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                Some(first) => format!("{}{}", first.to_ascii_uppercase(), chars.as_str()),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

pub(crate) fn truncate_output(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_owned();
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &text[..end])
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}
