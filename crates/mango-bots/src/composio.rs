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
pub const DEFAULT_CONNECT_URL: &str = "https://connect.composio.dev/mcp";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_OUTPUT_BYTES: usize = 4096;
const TOOLKIT_PAGE_LIMIT: &str = "1000";
const MAX_PAGINATION_PAGES: usize = 20;
const SOURCES_TOML: &str = include_str!("../mcp_sources.toml");
const CONNECT_TOOLKITS: &[(&str, &str, &str, &str)] = &[
    (
        "github",
        "GitHub",
        "Developer Tools",
        "Repositories, issues, and pull requests",
    ),
    (
        "gmail",
        "Gmail",
        "Communication",
        "Read, search, and send emails",
    ),
    (
        "slack",
        "Slack",
        "Communication",
        "Channels, messages, and workspace search",
    ),
    (
        "notion",
        "Notion",
        "Productivity",
        "Pages, databases, and docs",
    ),
    (
        "linear",
        "Linear",
        "Issue Tracking",
        "Issues, projects, and cycles",
    ),
    (
        "googlecalendar",
        "Google Calendar",
        "Productivity",
        "Events, availability, and scheduling",
    ),
    (
        "googledrive",
        "Google Drive",
        "Storage",
        "Files, folders, and sharing",
    ),
    (
        "googlesheets",
        "Google Sheets",
        "Productivity",
        "Spreadsheets and cell data",
    ),
    (
        "googledocs",
        "Google Docs",
        "Productivity",
        "Documents and collaborative editing",
    ),
    (
        "jira",
        "Jira",
        "Issue Tracking",
        "Issues, sprints, and boards",
    ),
    (
        "discord",
        "Discord",
        "Communication",
        "Servers, channels, and messages",
    ),
    (
        "figma",
        "Figma",
        "Design",
        "Files, comments, and design tokens",
    ),
    (
        "stripe",
        "Stripe",
        "Payments",
        "Customers, invoices, and charges",
    ),
    (
        "supabase",
        "Supabase",
        "Database",
        "Postgres tables, auth, and edge functions",
    ),
    (
        "vercel",
        "Vercel",
        "Developer Tools",
        "Deployments, projects, and domains",
    ),
    (
        "postgres",
        "PostgreSQL",
        "Database",
        "SQL queries and schema inspection",
    ),
    (
        "sentry",
        "Sentry",
        "Monitoring",
        "Issues, events, and releases",
    ),
    (
        "hubspot",
        "HubSpot",
        "CRM",
        "Contacts, deals, and pipelines",
    ),
    (
        "salesforce",
        "Salesforce",
        "CRM",
        "Accounts, leads, and opportunities",
    ),
    (
        "airtable",
        "Airtable",
        "Database",
        "Bases, tables, and records",
    ),
    (
        "trello",
        "Trello",
        "Project Management",
        "Boards, lists, and cards",
    ),
    (
        "asana",
        "Asana",
        "Project Management",
        "Tasks, projects, and sections",
    ),
    (
        "dropbox",
        "Dropbox",
        "Storage",
        "Files, folders, and shared links",
    ),
    (
        "twitter",
        "X (Twitter)",
        "Social",
        "Posts, timelines, and search",
    ),
    (
        "zoom",
        "Zoom",
        "Communication",
        "Meetings, recordings, and webinars",
    ),
    (
        "shopify",
        "Shopify",
        "Commerce",
        "Orders, products, and customers",
    ),
    (
        "confluence",
        "Confluence",
        "Documentation",
        "Spaces, pages, and comments",
    ),
    (
        "zendesk",
        "Zendesk",
        "Support",
        "Tickets, users, and macros",
    ),
    (
        "intercom",
        "Intercom",
        "Support",
        "Conversations, contacts, and articles",
    ),
    (
        "gitlab",
        "GitLab",
        "Developer Tools",
        "Projects, merge requests, and pipelines",
    ),
    (
        "bitbucket",
        "Bitbucket",
        "Developer Tools",
        "Repositories and pull requests",
    ),
    (
        "clickup",
        "ClickUp",
        "Project Management",
        "Tasks, lists, and spaces",
    ),
    (
        "monday",
        "monday.com",
        "Project Management",
        "Boards, items, and updates",
    ),
    (
        "mailchimp",
        "Mailchimp",
        "Marketing",
        "Audiences, campaigns, and reports",
    ),
    (
        "outlook",
        "Microsoft Outlook",
        "Communication",
        "Mail, contacts, and calendar",
    ),
    (
        "microsoftteams",
        "Microsoft Teams",
        "Communication",
        "Teams, channels, and chats",
    ),
    (
        "docker",
        "Docker Hub",
        "Developer Tools",
        "Repositories, tags, and images",
    ),
    (
        "posthog",
        "PostHog",
        "Analytics",
        "Events, insights, and feature flags",
    ),
    (
        "snowflake",
        "Snowflake",
        "Data Warehouse",
        "Warehouses, queries, and tables",
    ),
];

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
    pub alias: Option<String>,
}

#[derive(Debug, Clone)]
pub(crate) struct ToolkitEntry {
    pub slug: String,
    pub label: String,
    pub logo: Option<String>,
    pub description: Option<String>,
    pub category: Option<String>,
}

#[derive(Clone, Copy)]
enum AuthMode<'a> {
    Platform(&'a str),
    Connect(&'a str),
}

fn classify_key(raw: &str) -> Result<AuthMode<'_>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Composio API key is empty".to_owned());
    }
    if trimmed.starts_with("ck_") {
        Ok(AuthMode::Connect(trimmed))
    } else {
        Ok(AuthMode::Platform(trimmed))
    }
}

pub(crate) fn is_connect_key(raw: &str) -> bool {
    matches!(classify_key(raw), Ok(AuthMode::Connect(_)))
}

pub(crate) fn connect_catalog_slugs(extra_slugs: &[String]) -> Vec<String> {
    let mut slugs: Vec<String> = CONNECT_TOOLKITS
        .iter()
        .map(|(slug, _, _, _)| (*slug).to_owned())
        .collect();
    for extra in extra_slugs {
        let normalized = normalize_toolkit(extra);
        if !normalized.is_empty() && !slugs.contains(&normalized) {
            slugs.push(normalized);
        }
    }
    slugs
}

pub(crate) fn build_overview(
    configured: bool,
    detected_mcps: Vec<DiscoveredMcp>,
    accounts: &[ConnectedAccount],
    toolkits: &[ToolkitEntry],
    errors: Vec<String>,
) -> ComposioOverview {
    let integrations = merge_integrations(accounts, toolkits);
    ComposioOverview {
        configured,
        vault_entry: COMPOSIO_VAULT_ENTRY.to_owned(),
        detected_mcps,
        integrations,
        error: combine_errors(errors),
    }
}

fn derive_connect_url(base_url: &str) -> String {
    let clean = base_url.trim_end_matches('/');
    if clean.ends_with("/mcp") {
        return clean.to_owned();
    }
    if let Some(prefix) = clean.strip_suffix("/api/v3") {
        return format!("{prefix}/mcp");
    }
    format!("{clean}/mcp")
}

#[derive(Clone)]
pub(crate) struct ComposioClient {
    http: Client,
    base_url: String,
    connect_url: String,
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
        let custom = base_url
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty());
        match custom {
            Some(resolved) => {
                let normalized = resolved.trim_end_matches('/').to_owned();
                let connect_url = derive_connect_url(&normalized);
                Self {
                    http,
                    base_url: normalized,
                    connect_url,
                }
            }
            None => Self {
                http,
                base_url: DEFAULT_BASE_URL.to_owned(),
                connect_url: DEFAULT_CONNECT_URL.to_owned(),
            },
        }
    }

    pub(crate) fn user_id(bot: BotId) -> String {
        format!("mango-bot-{}", bot.0)
    }

    pub(crate) async fn list_remote_accounts(
        &self,
        api_key: &str,
        bot: BotId,
        connect_slugs: &[String],
    ) -> Result<Vec<ConnectedAccount>, String> {
        match classify_key(api_key)? {
            AuthMode::Connect(key) => self.connect_list_accounts(key, connect_slugs).await,
            AuthMode::Platform(key) => {
                let user_id = Self::user_id(bot);
                self.platform_list_connected_accounts(key, &user_id).await
            }
        }
    }

    pub(crate) async fn list_toolkits(&self, api_key: &str) -> Result<Vec<ToolkitEntry>, String> {
        match classify_key(api_key)? {
            AuthMode::Connect(_) => Ok(connect_catalog_toolkits()),
            AuthMode::Platform(key) => self.platform_list_toolkits(key).await,
        }
    }

    async fn platform_list_connected_accounts(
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
                    alias: None,
                })
            })
            .collect())
    }

    async fn platform_list_toolkits(&self, api_key: &str) -> Result<Vec<ToolkitEntry>, String> {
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
        alias: Option<&str>,
    ) -> Result<ComposioAuthLink, String> {
        let slug = validate_slug(toolkit, "toolkit")?;
        match classify_key(api_key)? {
            AuthMode::Connect(key) => self.connect_initiate_connection(key, &slug, alias).await,
            AuthMode::Platform(key) => self.platform_initiate_connection(key, bot, &slug).await,
        }
    }

    pub(crate) async fn disconnect_account(
        &self,
        api_key: &str,
        toolkit: &str,
        account_id: &str,
    ) -> Result<(), String> {
        let slug = validate_slug(toolkit, "toolkit")?;
        let trimmed_id = account_id.trim();
        if trimmed_id.is_empty() {
            return Ok(());
        }
        match classify_key(api_key)? {
            AuthMode::Connect(key) => self.connect_remove_account(key, &slug, trimmed_id).await,
            AuthMode::Platform(key) => self.platform_delete_account(key, trimmed_id).await,
        }
    }

    async fn platform_initiate_connection(
        &self,
        api_key: &str,
        bot: BotId,
        slug: &str,
    ) -> Result<ComposioAuthLink, String> {
        let auth_config_id = self.ensure_auth_config(api_key, slug).await?;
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
            toolkit: slug.to_owned(),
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
        match classify_key(api_key)? {
            AuthMode::Connect(key) => self.connect_list_actions(key, &slug).await,
            AuthMode::Platform(key) => self.platform_list_actions(key, &slug).await,
        }
    }

    async fn platform_list_actions(
        &self,
        api_key: &str,
        slug: &str,
    ) -> Result<Vec<ComposioActionInfo>, String> {
        let url = format!("{}/tools", self.base_url);
        let response = self
            .http
            .get(&url)
            .header("x-api-key", api_key)
            .query(&[("toolkit_slug", slug), ("limit", "50")])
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
                    .unwrap_or_else(|| slug.to_owned());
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
        connected_account_id: &str,
    ) -> Result<String, String> {
        let _ = validate_slug(toolkit, "toolkit")?;
        let action_slug = validate_action_slug(action)?;
        let account_id = connected_account_id.trim();
        if account_id.is_empty() {
            return Err("No connected Composio account id for this bot".to_owned());
        }
        match classify_key(api_key)? {
            AuthMode::Connect(key) => {
                self.connect_execute_action(key, &action_slug, arguments, account_id)
                    .await
            }
            AuthMode::Platform(key) => {
                self.platform_execute_action(key, bot, &action_slug, arguments, account_id)
                    .await
            }
        }
    }

    async fn platform_execute_action(
        &self,
        api_key: &str,
        bot: BotId,
        action_slug: &str,
        arguments: Value,
        connected_account_id: &str,
    ) -> Result<String, String> {
        let user_id = Self::user_id(bot);
        let payload = json!({
            "user_id": user_id,
            "connected_account_id": connected_account_id,
            "arguments": arguments,
        });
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
        format_execution_body(&body, action_slug)
    }

    async fn platform_delete_account(&self, api_key: &str, account_id: &str) -> Result<(), String> {
        let url = format!("{}/connected_accounts/{account_id}", self.base_url);
        let response = self
            .http
            .delete(&url)
            .header("x-api-key", api_key)
            .query(&[("revoke_on_delete", "true")])
            .send()
            .await
            .map_err(|error| format!("Composio disconnect failed: {error}"))?;
        let status = response.status();
        if status.is_success() || status.as_u16() == 404 {
            return Ok(());
        }
        let text = response
            .text()
            .await
            .map_err(|error| format!("failed to read Composio response: {error}"))?;
        Err(extract_http_error(status, &text, "disconnect account"))
    }

    async fn call_connect_tool(
        &self,
        api_key: &str,
        tool_name: &str,
        arguments: Value,
        operation: &str,
    ) -> Result<Value, String> {
        let response = self
            .http
            .post(&self.connect_url)
            .header("x-consumer-api-key", api_key)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream")
            .header("User-Agent", "mango-ade/1.1")
            .json(&json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": tool_name,
                    "arguments": arguments,
                }
            }))
            .send()
            .await
            .map_err(|error| format!("Composio Connect {operation} failed: {error}"))?;
        parse_mcp_response(response, operation).await
    }

    async fn connect_list_accounts(
        &self,
        api_key: &str,
        toolkits: &[String],
    ) -> Result<Vec<ConnectedAccount>, String> {
        if toolkits.is_empty() {
            return Ok(Vec::new());
        }
        let specs: Vec<Value> = toolkits
            .iter()
            .map(|slug| json!({ "name": slug, "action": "list" }))
            .collect();
        let body = self
            .call_connect_tool(
                api_key,
                "COMPOSIO_MANAGE_CONNECTIONS",
                json!({ "toolkits": specs }),
                "list connected accounts",
            )
            .await?;
        let Some(results) = body.pointer("/data/results").and_then(Value::as_object) else {
            return Ok(Vec::new());
        };
        let mut accounts = Vec::new();
        for (raw_key, entry) in results {
            let toolkit = first_str(entry, &["toolkit"])
                .map(normalize_toolkit)
                .filter(|slug| !slug.is_empty())
                .unwrap_or_else(|| normalize_toolkit(raw_key));
            if toolkit.is_empty() {
                continue;
            }
            let entry_status = first_str(entry, &["status"]);
            if let Some(items) = entry.get("accounts").and_then(Value::as_array)
                && !items.is_empty()
            {
                for item in items {
                    let status = first_str(item, &["status", "state"]).or(entry_status);
                    let state = parse_connection_state(status);
                    if state == ComposioConnectionState::Disconnected {
                        continue;
                    }
                    let id = first_str(
                        item,
                        &[
                            "id",
                            "account_id",
                            "accountId",
                            "connected_account_id",
                            "nanoid",
                            "alias",
                        ],
                    )
                    .map(str::to_owned)
                    .unwrap_or_else(|| format!("connect-{toolkit}"));
                    let alias = first_str(item, &["alias"]).map(str::to_owned);
                    accounts.push(ConnectedAccount {
                        id,
                        toolkit: toolkit.clone(),
                        state,
                        auth_config_id: None,
                        alias,
                    });
                }
            } else if parse_connection_state(entry_status) == ComposioConnectionState::Connected {
                accounts.push(ConnectedAccount {
                    id: format!("connect-{toolkit}"),
                    toolkit,
                    state: ComposioConnectionState::Connected,
                    auth_config_id: None,
                    alias: None,
                });
            }
        }
        Ok(accounts)
    }

    async fn connect_initiate_connection(
        &self,
        api_key: &str,
        slug: &str,
        alias: Option<&str>,
    ) -> Result<ComposioAuthLink, String> {
        let mut spec = json!({ "name": slug, "action": "add" });
        if let Some(alias) = alias.map(str::trim).filter(|value| !value.is_empty()) {
            spec["alias"] = Value::String(alias.to_owned());
        }
        let body = self
            .call_connect_tool(
                api_key,
                "COMPOSIO_MANAGE_CONNECTIONS",
                json!({ "toolkits": [spec] }),
                "initiate connection",
            )
            .await?;
        let entry = body
            .pointer(&format!("/data/results/{slug}"))
            .or_else(|| {
                body.pointer("/data/results")
                    .and_then(Value::as_object)
                    .and_then(|map| map.values().next())
            })
            .or_else(|| body.get("data"))
            .unwrap_or(&body);
        let redirect_url = first_str(
            entry,
            &["redirect_url", "redirectUrl", "auth_url", "authUrl", "url"],
        )
        .or_else(|| first_str(&body, &["redirect_url", "redirectUrl"]))
        .ok_or_else(|| {
            first_str(entry, &["message", "error"])
                .or_else(|| first_str(&body, &["message", "error"]))
                .map(|msg| format!("Composio returned no OAuth redirect URL: {msg}"))
                .unwrap_or_else(|| "Composio returned no OAuth redirect URL".to_owned())
        })?
        .to_owned();
        let connected_account_id = first_str(
            entry,
            &[
                "connected_account_id",
                "connectedAccountId",
                "account_id",
                "accountId",
                "id",
            ],
        )
        .map(str::to_owned);
        Ok(ComposioAuthLink {
            toolkit: slug.to_owned(),
            redirect_url,
            connected_account_id,
        })
    }

    async fn connect_list_actions(
        &self,
        api_key: &str,
        slug: &str,
    ) -> Result<Vec<ComposioActionInfo>, String> {
        let body = self
            .call_connect_tool(
                api_key,
                "COMPOSIO_SEARCH_TOOLS",
                json!({
                    "queries": [
                        { "use_case": format!("{slug} list get read search") },
                        { "use_case": format!("{slug} create send update post") },
                        { "use_case": format!("manage {slug} workspace account") }
                    ],
                    "search_strategy": "tool_search",
                    "session": { "generate_id": true }
                }),
                "list actions",
            )
            .await?;
        let mut actions = Vec::new();
        let mut seen = BTreeSet::new();
        if let Some(schemas) = body
            .pointer("/data/tool_schemas")
            .and_then(Value::as_object)
        {
            let prefix = format!("{}_", slug.to_ascii_uppercase());
            for (schema_key, schema) in schemas {
                let item_toolkit = first_str(schema, &["toolkit"])
                    .map(normalize_toolkit)
                    .filter(|value| !value.is_empty());
                let matches_toolkit = item_toolkit.as_deref() == Some(slug)
                    || (item_toolkit.is_none() && schema_key.starts_with(&prefix));
                if !matches_toolkit {
                    continue;
                }
                let action_slug = first_str(schema, &["tool_slug", "slug"])
                    .unwrap_or(schema_key)
                    .to_owned();
                if !seen.insert(action_slug.clone()) {
                    continue;
                }
                let name = first_str(schema, &["name", "display_name"])
                    .map(str::to_owned)
                    .unwrap_or_else(|| title_case(&action_slug.to_ascii_lowercase()));
                let description = schema
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .trim()
                    .to_owned();
                actions.push(ComposioActionInfo {
                    slug: action_slug,
                    name,
                    description,
                    toolkit: slug.to_owned(),
                });
            }
        }
        actions.sort_by(|left, right| left.slug.cmp(&right.slug));
        Ok(actions)
    }

    async fn connect_remove_account(
        &self,
        api_key: &str,
        slug: &str,
        account_id: &str,
    ) -> Result<(), String> {
        let body = self
            .call_connect_tool(
                api_key,
                "COMPOSIO_MANAGE_CONNECTIONS",
                json!({
                    "toolkits": [{
                        "name": slug,
                        "action": "remove",
                        "account_id": account_id,
                    }]
                }),
                "disconnect account",
            )
            .await?;
        let entry = body
            .pointer(&format!("/data/results/{slug}"))
            .or_else(|| {
                body.pointer("/data/results")
                    .and_then(Value::as_object)
                    .and_then(|map| map.values().next())
            })
            .unwrap_or(&body);
        if entry.get("successful").and_then(Value::as_bool) == Some(false)
            || entry.get("error").is_some_and(|value| !value.is_null())
        {
            let detail = first_str(entry, &["error", "message"])
                .unwrap_or("disconnect failed")
                .to_owned();
            if detail.to_ascii_lowercase().contains("not found") {
                return Ok(());
            }
            return Err(detail);
        }
        Ok(())
    }

    async fn connect_execute_action(
        &self,
        api_key: &str,
        action_slug: &str,
        arguments: Value,
        connected_account_id: &str,
    ) -> Result<String, String> {
        let mut tool_item = json!({
            "tool_slug": action_slug,
            "arguments": arguments,
        });
        if !connected_account_id.starts_with("connect-") {
            tool_item["account"] = Value::String(connected_account_id.to_owned());
        }
        let body = self
            .call_connect_tool(
                api_key,
                "COMPOSIO_MULTI_EXECUTE_TOOL",
                json!({
                    "tools": [tool_item],
                    "sync_response_to_workbench": false,
                    "thought": format!("Execute {action_slug} for automated task")
                }),
                "execute action",
            )
            .await?;
        let entry = body
            .pointer("/data/results/0")
            .or_else(|| body.get("data"))
            .unwrap_or(&body);
        if entry.get("successful").and_then(Value::as_bool) == Some(false)
            || entry.get("error").is_some_and(|value| !value.is_null())
        {
            return format_execution_body(entry, action_slug);
        }
        let result_body = entry
            .get("response")
            .or_else(|| entry.get("data"))
            .unwrap_or(entry);
        let summary = match result_body {
            Value::String(text) => text.clone(),
            value => serde_json::to_string_pretty(value).unwrap_or_else(|_| value.to_string()),
        };
        Ok(truncate_output(&summary, MAX_OUTPUT_BYTES))
    }
}

pub(crate) fn discover_mcps(home_override: Option<&Path>) -> Vec<DiscoveredMcp> {
    discover_mcp_configs(home_override)
        .into_iter()
        .map(|(found, _)| found)
        .collect()
}

pub(crate) fn discover_mcp_configs(home_override: Option<&Path>) -> Vec<(DiscoveredMcp, Value)> {
    let Some(home) = home_override.map(Path::to_path_buf).or_else(home_dir) else {
        return Vec::new();
    };
    let parsed: SourcesFile =
        toml::from_str(SOURCES_TOML).unwrap_or(SourcesFile { source: Vec::new() });
    let mut seen = BTreeSet::new();
    let mut found = Vec::new();
    for source in parsed.source {
        let Ok(raw) = std::fs::read_to_string(home.join(&source.path)) else {
            continue;
        };
        let Ok(json) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let origin = McpOrigin {
            label: &source.label,
            path: format!("~/{}", source.path),
        };
        collect_mcp_tables(&json, &origin, &mut seen, &mut found);
    }
    found
}

struct McpOrigin<'a> {
    label: &'a str,
    path: String,
}

fn collect_mcp_tables(
    root: &Value,
    origin: &McpOrigin<'_>,
    seen: &mut BTreeSet<(String, String)>,
    out: &mut Vec<(DiscoveredMcp, Value)>,
) {
    for key in ["mcpServers", "mcp_servers", "servers"] {
        if let Some(table) = root.get(key).and_then(Value::as_object) {
            collect_servers(table, origin, seen, out);
        }
    }
    if let Some(projects) = root.get("projects").and_then(Value::as_object) {
        for project in projects.values() {
            for key in ["mcpServers", "mcp_servers"] {
                if let Some(table) = project.get(key).and_then(Value::as_object) {
                    collect_servers(table, origin, seen, out);
                }
            }
        }
    }
}

fn collect_servers(
    table: &serde_json::Map<String, Value>,
    origin: &McpOrigin<'_>,
    seen: &mut BTreeSet<(String, String)>,
    out: &mut Vec<(DiscoveredMcp, Value)>,
) {
    for (name, config) in table {
        let normalized = normalize_toolkit(name);
        if normalized.is_empty() || normalized == "mango" {
            continue;
        }
        let (transport, target) = server_transport(config);
        if seen.insert((name.clone(), origin.path.clone())) {
            out.push((
                DiscoveredMcp {
                    name: name.clone(),
                    source: origin.label.to_owned(),
                    path: origin.path.clone(),
                    transport,
                    target,
                    ..DiscoveredMcp::default()
                },
                config.clone(),
            ));
        }
    }
}

fn server_transport(config: &Value) -> (String, String) {
    if let Some(url) = first_str(config, &["url", "serverUrl", "httpUrl"]) {
        let endpoint = url.split(['?', '#']).next().unwrap_or_default();
        let visible = match endpoint.split_once("://") {
            Some((scheme, rest)) => {
                let host = rest.split_once('@').map_or(rest, |(_, host)| host);
                format!("{scheme}://{host}")
            }
            None => endpoint.to_owned(),
        };
        return ("http".to_owned(), visible);
    }
    if let Some(command) = config.get("command").and_then(Value::as_str) {
        return ("stdio".to_owned(), command.to_owned());
    }
    ("configured".to_owned(), String::new())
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
                state: ComposioConnectionState::Disconnected,
                connected_account_id: None,
                auth_config_id: None,
            },
        );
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
            left.label.to_lowercase(),
            left.toolkit.as_str(),
        );
        let right_key = (
            std::cmp::Reverse(state_rank(right.state)),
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

fn connect_catalog_toolkits() -> Vec<ToolkitEntry> {
    CONNECT_TOOLKITS
        .iter()
        .map(|(slug, label, category, description)| ToolkitEntry {
            slug: (*slug).to_owned(),
            label: (*label).to_owned(),
            logo: Some(format!("https://logos.composio.dev/api/{slug}")),
            description: Some((*description).to_owned()),
            category: Some((*category).to_owned()),
        })
        .collect()
}

fn combine_errors(errors: Vec<String>) -> Option<String> {
    let mut unique = Vec::new();
    for error in errors {
        if !unique.contains(&error) {
            unique.push(error);
        }
    }
    if unique.is_empty() {
        return None;
    }
    let auth_error = unique
        .iter()
        .find(|msg| msg.contains("401") || msg.contains("403") || msg.contains("Invalid API key"));
    if unique.len() > 1
        && let Some(first_auth) = auth_error
    {
        return Some(first_auth.clone());
    }
    Some(unique.join("; "))
}

fn format_execution_body(body: &Value, action_slug: &str) -> Result<String, String> {
    if body.get("successful").and_then(Value::as_bool) == Some(false)
        || body.get("error").is_some_and(|value| !value.is_null())
    {
        let reason = body
            .get("error")
            .and_then(|value| match value {
                Value::String(text) if !text.trim().is_empty() => Some(text.clone()),
                other
                    if !other.is_null() && !other.as_str().is_some_and(|s| s.trim().is_empty()) =>
                {
                    Some(other.to_string())
                }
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
        _ => serde_json::to_string_pretty(body).unwrap_or_else(|_| body.to_string()),
    };
    Ok(truncate_output(&summary, MAX_OUTPUT_BYTES))
}

fn extract_http_error(status: reqwest::StatusCode, text: &str, operation: &str) -> String {
    let detail = serde_json::from_str::<Value>(text)
        .ok()
        .and_then(|json| {
            first_str(&json, &["reason", "message", "detail"])
                .or_else(|| json.pointer("/error/message").and_then(Value::as_str))
                .or_else(|| first_str(&json, &["error"]))
                .map(str::to_owned)
        })
        .unwrap_or_else(|| truncate_output(text.trim(), 240));
    if status.as_u16() == 401 || status.as_u16() == 403 {
        return format!(
            "Composio authentication failed ({status}): {detail}. Check your Composio API key (ak_... or ck_...) in Vault."
        );
    }
    format!("Composio {operation} returned {status}: {detail}")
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
        return Err(extract_http_error(status, &text, operation));
    }
    serde_json::from_str(&text)
        .map_err(|error| format!("Composio {operation} returned invalid JSON: {error}"))
}

async fn parse_mcp_response(response: reqwest::Response, operation: &str) -> Result<Value, String> {
    let status = response.status();
    let is_sse = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|ct| ct.to_ascii_lowercase().contains("text/event-stream"));
    let text = response
        .text()
        .await
        .map_err(|error| format!("Composio Connect {operation} read failed: {error}"))?;
    if !status.is_success() {
        return Err(extract_http_error(status, &text, operation));
    }
    let rpc = parse_rpc_payload(&text, is_sse, operation)?;
    if let Some(error) = rpc.get("error").filter(|value| !value.is_null()) {
        let message = first_str(error, &["message"])
            .map(str::to_owned)
            .unwrap_or_else(|| error.to_string());
        return Err(format!("Composio Connect {operation} failed: {message}"));
    }
    let result = rpc.get("result").unwrap_or(&rpc);
    let is_error = result.get("isError").and_then(Value::as_bool) == Some(true);
    let content_text = result
        .get("content")
        .and_then(Value::as_array)
        .and_then(|items| {
            items
                .iter()
                .find_map(|item| item.get("text").and_then(Value::as_str))
        });
    let payload = match content_text {
        Some(raw) => serde_json::from_str::<Value>(raw).unwrap_or_else(|_| json!({ "text": raw })),
        None => result.clone(),
    };
    if is_error || payload.get("successful").and_then(Value::as_bool) == Some(false) {
        let reason = first_str(&payload, &["error", "message", "text"])
            .map(str::to_owned)
            .unwrap_or_else(|| truncate_output(&payload.to_string(), 240));
        return Err(format!("Composio Connect {operation} failed: {reason}"));
    }
    Ok(payload)
}

fn parse_rpc_payload(text: &str, is_sse: bool, operation: &str) -> Result<Value, String> {
    if is_sse
        || text
            .lines()
            .any(|line| line.trim_start().starts_with("data:"))
    {
        let mut last = None;
        for line in text.lines() {
            let trimmed = line.trim();
            let Some(data) = trimmed.strip_prefix("data:") else {
                continue;
            };
            let json_text = data.trim();
            if json_text.is_empty() || json_text == "[DONE]" {
                continue;
            }
            if let Ok(parsed) = serde_json::from_str::<Value>(json_text) {
                if parsed.get("result").is_some() || parsed.get("error").is_some() {
                    return Ok(parsed);
                }
                last = Some(parsed);
            }
        }
        return last
            .ok_or_else(|| format!("Composio Connect {operation} returned an empty SSE stream"));
    }
    serde_json::from_str(text)
        .map_err(|error| format!("Composio Connect {operation} returned invalid JSON: {error}"))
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

pub(crate) fn validate_slug(raw: &str, field: &str) -> Result<String, String> {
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

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;

    struct TestServer {
        base_url: String,
        handle: tokio::task::JoinHandle<()>,
    }

    impl Drop for TestServer {
        fn drop(&mut self) {
            self.handle.abort();
        }
    }

    impl TestServer {
        async fn start<F>(handler: F) -> Self
        where
            F: Fn(
                    &str,
                    &str,
                    Option<&str>,
                    Option<&str>,
                    &str,
                ) -> (&'static str, &'static str, String)
                + Send
                + Sync
                + 'static,
        {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let handler = Arc::new(handler);
            let handle = tokio::spawn(async move {
                while let Ok((mut stream, _)) = listener.accept().await {
                    let handler = handler.clone();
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
                                && let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n")
                            {
                                header_end = Some(pos + 4);
                                for line in String::from_utf8_lossy(&buf[..pos]).lines() {
                                    if let Some((name, val)) = line.split_once(':')
                                        && name.eq_ignore_ascii_case("content-length")
                                    {
                                        content_length = val.trim().parse().unwrap_or(0);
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
                        let body =
                            String::from_utf8_lossy(&buf[end..end + content_length]).to_string();
                        let mut lines = head.lines();
                        let first = lines.next().unwrap_or_default();
                        let mut parts = first.split_whitespace();
                        let method = parts.next().unwrap_or_default().to_owned();
                        let path = parts.next().unwrap_or_default().to_owned();
                        let mut api_key = None;
                        let mut consumer_key = None;
                        for line in lines {
                            if let Some((name, val)) = line.split_once(':') {
                                if name.eq_ignore_ascii_case("x-api-key") {
                                    api_key = Some(val.trim().to_owned());
                                } else if name.eq_ignore_ascii_case("x-consumer-api-key") {
                                    consumer_key = Some(val.trim().to_owned());
                                }
                            }
                        }
                        let (status, content_type, reply_body) = handler(
                            &method,
                            &path,
                            api_key.as_deref(),
                            consumer_key.as_deref(),
                            &body,
                        );
                        let reply = format!(
                            "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply_body}",
                            reply_body.len()
                        );
                        let _ = stream.write_all(reply.as_bytes()).await;
                    });
                }
            });
            Self {
                base_url: format!("http://{addr}/api/v3"),
                handle,
            }
        }
    }

    #[test]
    fn parse_rpc_payload_handles_sse_and_json() {
        let sse = ": connected\n\nevent: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"ok\":true}}\n\n";
        let parsed = parse_rpc_payload(sse, true, "test").unwrap();
        assert_eq!(parsed["result"]["ok"], json!(true));

        let plain = "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"ok\":false}}";
        let parsed_plain = parse_rpc_payload(plain, false, "test").unwrap();
        assert_eq!(parsed_plain["result"]["ok"], json!(false));
    }

    #[test]
    fn combine_errors_deduplicates_identical_and_auth_errors() {
        let auth_a = "Composio authentication failed (401 Unauthorized): Invalid API key. Check your Composio API key (ak_... or ck_...) in Vault.".to_owned();
        let auth_b = "Composio authentication failed (401 Unauthorized): Invalid API key. Check your Composio API key (ak_... or ck_...) in Vault.".to_owned();
        assert_eq!(combine_errors(vec![auth_a.clone(), auth_b]), Some(auth_a));
        assert_eq!(
            combine_errors(vec!["first".to_owned(), "second".to_owned()]),
            Some("first; second".to_owned())
        );
        assert_eq!(combine_errors(Vec::new()), None);
    }

    #[test]
    fn whitespace_only_key_is_rejected() {
        assert!(classify_key("   \n\t ").is_err());
        assert!(!is_connect_key("   \n\t "));
        assert!(is_connect_key("  ck_abc "));
        assert!(!is_connect_key("ak_abc"));
    }

    #[tokio::test]
    async fn ck_key_routes_to_connect_mcp_with_trimmed_key_and_sse_or_json() {
        let server = TestServer::start(|method, path, api_key, consumer_key, body| {
            assert_eq!(method, "POST");
            assert_eq!(path, "/mcp");
            assert!(api_key.is_none());
            if consumer_key != Some("ck_valid_123") {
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
            let rpc: Value = serde_json::from_str(body).unwrap();
            let tool_name = rpc.pointer("/params/name").and_then(Value::as_str).unwrap();
            match tool_name {
                "COMPOSIO_MANAGE_CONNECTIONS" => {
                    let action = rpc
                        .pointer("/params/arguments/toolkits/0/action")
                        .and_then(Value::as_str)
                        .unwrap();
                    if action == "add" {
                        assert_eq!(
                            rpc.pointer("/params/arguments/toolkits/0/alias")
                                .and_then(Value::as_str),
                            Some("mango-scope-bot-7-test")
                        );
                        let inner = json!({
                            "successful": true,
                            "data": {
                                "results": {
                                    "github": {
                                        "toolkit": "github",
                                        "redirect_url": "https://connect.composio.dev/link/ck_gh_1",
                                        "account_id": "acc_gh_1"
                                    }
                                }
                            }
                        })
                        .to_string();
                        return (
                            "200 OK",
                            "application/json",
                            json!({
                                "jsonrpc": "2.0",
                                "id": 1,
                                "result": { "content": [{ "type": "text", "text": inner }] }
                            })
                            .to_string(),
                        );
                    }
                    if action == "remove" {
                        assert_eq!(
                            rpc.pointer("/params/arguments/toolkits/0/account_id")
                                .and_then(Value::as_str),
                            Some("acc_gh_1")
                        );
                        let inner = json!({
                            "successful": true,
                            "data": { "results": { "github": { "successful": true } } }
                        })
                        .to_string();
                        return (
                            "200 OK",
                            "application/json",
                            json!({
                                "jsonrpc": "2.0",
                                "id": 1,
                                "result": { "content": [{ "type": "text", "text": inner }] }
                            })
                            .to_string(),
                        );
                    }
                    let inner = json!({
                        "successful": true,
                        "data": {
                            "results": {
                                "github": {
                                    "toolkit": "github",
                                    "status": "active",
                                    "accounts": [{
                                        "id": "acc_gh_1",
                                        "alias": "mango-scope-bot-7-test",
                                        "status": "ACTIVE"
                                    }]
                                },
                                "slack": {
                                    "toolkit": "slack",
                                    "status": "initiated",
                                    "accounts": []
                                }
                            }
                        }
                    })
                    .to_string();
                    let sse = format!(
                        ": connected\n\nevent: message\ndata: {}\n\n",
                        json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "result": { "content": [{ "type": "text", "text": inner }], "isError": false }
                        })
                    );
                    ("200 OK", "text/event-stream", sse)
                }
                "COMPOSIO_SEARCH_TOOLS" => {
                    let inner = json!({
                        "successful": true,
                        "data": {
                            "tool_schemas": {
                                "GITHUB_CREATE_ISSUE": {
                                    "toolkit": "GITHUB",
                                    "tool_slug": "GITHUB_CREATE_ISSUE",
                                    "description": "Create a GitHub issue"
                                },
                                "STRALE_OTHER": {
                                    "toolkit": "STRALE",
                                    "tool_slug": "STRALE_OTHER",
                                    "description": "Unrelated"
                                }
                            }
                        }
                    })
                    .to_string();
                    let sse = format!(
                        "event: message\ndata: {}\n\n",
                        json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "result": { "content": [{ "type": "text", "text": inner }] }
                        })
                    );
                    ("200 OK", "text/event-stream", sse)
                }
                "COMPOSIO_MULTI_EXECUTE_TOOL" => {
                    assert_eq!(
                        rpc.pointer("/params/arguments/tools/0/account")
                            .and_then(Value::as_str),
                        Some("acc_gh_1")
                    );
                    let inner = json!({
                        "successful": true,
                        "data": {
                            "results": [{
                                "successful": true,
                                "response": { "issues": 2 }
                            }]
                        }
                    })
                    .to_string();
                    (
                        "200 OK",
                        "application/json",
                        json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "result": { "content": [{ "type": "text", "text": inner }] }
                        })
                        .to_string(),
                    )
                }
                other => panic!("unexpected tool {other}"),
            }
        })
        .await;

        let client = ComposioClient::new(Some(server.base_url.clone()));
        let slugs = connect_catalog_slugs(&[]);
        let accounts = client
            .list_remote_accounts("  ck_valid_123 \n", BotId(7), &slugs)
            .await
            .unwrap();
        let toolkits = client.list_toolkits("  ck_valid_123 \n").await.unwrap();
        let overview = build_overview(true, Vec::new(), &accounts, &toolkits, Vec::new());
        assert!(overview.configured);
        assert!(overview.error.is_none());
        let github = overview
            .integrations
            .iter()
            .find(|item| item.toolkit == "github")
            .unwrap();
        assert_eq!(github.state, ComposioConnectionState::Connected);
        assert_eq!(accounts[0].alias.as_deref(), Some("mango-scope-bot-7-test"));
        let slack = overview
            .integrations
            .iter()
            .find(|item| item.toolkit == "slack")
            .unwrap();
        assert_eq!(slack.state, ComposioConnectionState::Disconnected);

        let link = client
            .initiate_connection(
                " ck_valid_123 ",
                BotId(7),
                "github",
                Some("mango-scope-bot-7-test"),
            )
            .await
            .unwrap();
        assert_eq!(
            link.redirect_url,
            "https://connect.composio.dev/link/ck_gh_1"
        );
        assert_eq!(link.connected_account_id.as_deref(), Some("acc_gh_1"));

        let actions = client.list_actions("ck_valid_123", "github").await.unwrap();
        assert_eq!(actions.len(), 1);
        assert_eq!(actions[0].slug, "GITHUB_CREATE_ISSUE");

        let output = client
            .execute_action(
                "ck_valid_123",
                BotId(7),
                "github",
                "GITHUB_CREATE_ISSUE",
                json!({}),
                "acc_gh_1",
            )
            .await
            .unwrap();
        assert!(output.contains("\"issues\": 2"));

        client
            .disconnect_account("ck_valid_123", "github", "acc_gh_1")
            .await
            .unwrap();

        let err = client
            .list_remote_accounts("ck_bad", BotId(7), &slugs)
            .await
            .unwrap_err();
        assert!(err.contains("401 Unauthorized"));
        assert!(err.contains("Bearer token rejected"));
    }

    #[tokio::test]
    async fn ak_key_routes_to_platform_v3_and_deduplicates_401() {
        let server = TestServer::start(|method, path, api_key, consumer_key, _body| {
            assert!(consumer_key.is_none());
            if api_key != Some("ak_valid_456") {
                return (
                    "401 Unauthorized",
                    "application/json",
                    json!({ "error": { "message": "Invalid API key" } }).to_string(),
                );
            }
            match (method, path.split('?').next().unwrap_or(path)) {
                ("GET", "/api/v3/connected_accounts") => (
                    "200 OK",
                    "application/json",
                    json!({ "items": [] }).to_string(),
                ),
                ("GET", "/api/v3/toolkits") => (
                    "200 OK",
                    "application/json",
                    json!({
                        "items": [{
                            "slug": "github",
                            "name": "GitHub",
                            "logo": "https://logos.composio.dev/api/github"
                        }]
                    })
                    .to_string(),
                ),
                _ => ("404 Not Found", "application/json", json!({}).to_string()),
            }
        })
        .await;

        let client = ComposioClient::new(Some(server.base_url.clone()));
        let accounts = client
            .list_remote_accounts(" ak_valid_456 ", BotId(1), &[])
            .await
            .unwrap();
        let toolkits = client.list_toolkits(" ak_valid_456 ").await.unwrap();
        let ok_overview = build_overview(true, Vec::new(), &accounts, &toolkits, Vec::new());
        assert!(ok_overview.configured);
        assert!(ok_overview.error.is_none());
        assert_eq!(ok_overview.integrations.len(), 1);

        let err_accounts = client.list_remote_accounts("ak_bad", BotId(1), &[]).await;
        let err_toolkits = client.list_toolkits("ak_bad").await;
        let mut errors = Vec::new();
        if let Err(e) = err_accounts {
            errors.push(e);
        }
        if let Err(e) = err_toolkits {
            errors.push(e);
        }
        let err_overview = build_overview(true, Vec::new(), &[], &[], errors);
        assert!(err_overview.configured);
        let msg = err_overview.error.unwrap();
        assert!(msg.contains("401 Unauthorized"));
        assert!(!msg.contains(';'));
    }

    #[tokio::test]
    #[ignore = "live check against connect.composio.dev/mcp using COMPOSIO_LIVE_KEY"]
    async fn live_connect_overview_and_actions() {
        let key = std::env::var("COMPOSIO_LIVE_KEY").expect("COMPOSIO_LIVE_KEY env var");
        let client = ComposioClient::new(None);
        let slugs = connect_catalog_slugs(&[]);
        let accounts = client
            .list_remote_accounts(&key, BotId(1), &slugs)
            .await
            .unwrap();
        let toolkits = client.list_toolkits(&key).await.unwrap();
        let overview = build_overview(true, Vec::new(), &accounts, &toolkits, Vec::new());
        assert!(overview.configured);
        assert!(
            overview.error.is_none(),
            "unexpected error: {:?}",
            overview.error
        );
        assert!(!overview.integrations.is_empty());
        let actions = client.list_actions(&key, "github").await.unwrap();
        assert!(!actions.is_empty());
        println!(
            "live overview: integrations={}, github_actions={}",
            overview.integrations.len(),
            actions.len()
        );
    }

    #[test]
    fn local_mcps_keep_their_source_and_never_become_composio_toolkits() {
        let home = std::env::temp_dir().join(format!("mango-mcp-discovery-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(home.join(".config/mango")).unwrap();
        std::fs::write(
            home.join(".config/mango/mcp.json"),
            json!({
                "mcpServers": {
                    "comsec-slack": {
                        "command": "npx",
                        "args": ["-y", "slack-mcp", "--token", "xoxb-secret"],
                        "env": { "SLACK_TOKEN": "xoxb-secret" }
                    },
                    "tracker": { "serverUrl": "https://user:secret@mcp.example.com/tracker?api_key=secret#frag" },
                    "mango": { "command": "mango", "args": ["mcp"] }
                }
            })
            .to_string(),
        )
        .unwrap();
        std::fs::create_dir_all(home.join(".cursor")).unwrap();
        std::fs::write(
            home.join(".cursor/mcp.json"),
            json!({ "mcpServers": { "comsec-slack": { "command": "uvx" } } }).to_string(),
        )
        .unwrap();

        let detected = discover_mcps(Some(&home));
        let _ = std::fs::remove_dir_all(&home);

        assert_eq!(
            detected,
            vec![
                DiscoveredMcp {
                    name: "comsec-slack".to_owned(),
                    source: "Editor MCP config".to_owned(),
                    path: "~/.cursor/mcp.json".to_owned(),
                    transport: "stdio".to_owned(),
                    target: "uvx".to_owned(),
                    ..DiscoveredMcp::default()
                },
                DiscoveredMcp {
                    name: "comsec-slack".to_owned(),
                    source: "Mango MCP config".to_owned(),
                    path: "~/.config/mango/mcp.json".to_owned(),
                    transport: "stdio".to_owned(),
                    target: "npx".to_owned(),
                    ..DiscoveredMcp::default()
                },
                DiscoveredMcp {
                    name: "tracker".to_owned(),
                    source: "Mango MCP config".to_owned(),
                    path: "~/.config/mango/mcp.json".to_owned(),
                    transport: "http".to_owned(),
                    target: "https://mcp.example.com/tracker".to_owned(),
                    ..DiscoveredMcp::default()
                },
            ]
        );
        assert!(
            detected
                .iter()
                .all(|mcp| !format!("{mcp:?}").contains("secret"))
        );

        let overview = build_overview(
            true,
            detected.clone(),
            &[],
            &connect_catalog_toolkits(),
            Vec::new(),
        );
        assert_eq!(overview.detected_mcps, detected);
        assert!(
            overview
                .integrations
                .iter()
                .all(|item| item.toolkit != "comsec_slack" && item.toolkit != "tracker")
        );
        assert_eq!(connect_catalog_slugs(&[]).len(), CONNECT_TOOLKITS.len());
    }
}
