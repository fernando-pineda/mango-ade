use std::sync::Arc;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use mango_client::ClientError;
use mango_protocol::bots::{
    Action, ArtifactKind, Bot, BotEvent, BotFile, BotId, BotImage, BotSpec, BotVideo, Bots,
    BotsError, BotsRequest, BotsResponse, ChatMessage, ComposioAuthLink, ComposioConnectionState,
    ComposioIntegration, ComposioOverview, Computer, DiscoveredMcp, Effort, ListedBot, Model,
    Outcome, Part, Provider, ProviderStatus, Role, Schedule, ScheduledTask, ScheduledTaskSpec,
    ScrollDirection, TaskRunStatus,
};
use mango_protocol::session::SessionInfo;
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tokio::task::JoinHandle;

use crate::config::PlaceId;
use crate::keep_alive::KeepAlive;
use crate::place::{
    Backoff, CommandError, Connector, ReportProtocolWarning, protocol_warning, wait_retry,
};

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum ChunkDto {
    Text { delta: String },
    Reasoning { delta: String },
    ToolStarted { call: u64, action: ActionDto },
    ToolEnded { call: u64, outcome: OutcomeDto },
    Finished,
    Failed { message: String },
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "name", rename_all = "snake_case")]
pub enum ActionDto {
    Agents,
    PromptAgent {
        agent: u64,
        text: String,
    },
    ReadAgent {
        agent: u64,
        lines: u32,
    },
    WaitAgent {
        agent: u64,
        seconds: u32,
    },
    ShowArtifact {
        title: String,
        kind: &'static str,
        language: Option<String>,
        content: String,
    },
    Remember {
        text: String,
    },
    Forget {
        number: u32,
    },
    BrowserOpen {
        url: String,
    },
    Screenshot,
    Computer {
        summary: String,
    },
    WebSearch {
        query: String,
        max_results: u32,
    },
    WebFetch {
        url: String,
    },
    ToolCall {
        tool: String,
        input: String,
    },
    ComposioList,
    ComposioExecute {
        toolkit: String,
        action: String,
        params_json: String,
    },
    CreateAgent {
        agent_name: String,
        program: String,
        args: Vec<String>,
        cwd: Option<String>,
        parent: Option<u64>,
        prompt: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum OutcomeDto {
    Text { text: String },
    Image { data: String },
    Failed { reason: String },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaAttachmentInput {
    pub mime_type: String,
    #[serde(default)]
    pub name: Option<String>,
    pub data_base64: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum PartDto {
    Text {
        text: String,
    },
    Reasoning {
        text: String,
    },
    Tool {
        call: u64,
        action: ActionDto,
        outcome: Option<OutcomeDto>,
    },
    Image {
        #[serde(rename = "mimeType")]
        mime_type: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        data: String,
    },
    Video {
        #[serde(rename = "mimeType")]
        mime_type: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        size: u64,
        #[serde(rename = "attachmentId")]
        attachment_id: String,
    },
    File {
        #[serde(rename = "mimeType")]
        mime_type: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        size: u64,
        #[serde(rename = "attachmentId")]
        attachment_id: String,
    },
}

#[derive(Debug, Clone, Serialize)]
pub struct ProviderDto {
    id: String,
    label: String,
    restricted: bool,
    status: ProviderStatusDto,
    efforts: Vec<Effort>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "state", rename_all = "kebab-case")]
pub enum ProviderStatusDto {
    Ready,
    TurnedOff,
    NotFound {
        command: String,
        install: Option<String>,
    },
    NeedsVaultEntry {
        entry: String,
    },
    VaultUnreadable {
        error: String,
    },
    NeedsLogin {
        logins: Vec<LoginDto>,
    },
    CannotStart {
        error: String,
    },
}

#[derive(Debug, Clone, Serialize)]
pub struct LoginDto {
    name: String,
    description: String,
    command: Vec<String>,
}

impl From<Provider> for ProviderDto {
    fn from(provider: Provider) -> Self {
        let status = match provider.status {
            ProviderStatus::Ready => ProviderStatusDto::Ready,
            ProviderStatus::TurnedOff => ProviderStatusDto::TurnedOff,
            ProviderStatus::NotFound { command, install } => {
                ProviderStatusDto::NotFound { command, install }
            }
            ProviderStatus::NeedsVaultEntry { entry } => {
                ProviderStatusDto::NeedsVaultEntry { entry }
            }
            ProviderStatus::VaultUnreadable(error) => ProviderStatusDto::VaultUnreadable { error },
            ProviderStatus::NeedsLogin(logins) => ProviderStatusDto::NeedsLogin {
                logins: logins
                    .into_iter()
                    .map(|login| LoginDto {
                        name: login.name,
                        description: login.description,
                        command: login.command,
                    })
                    .collect(),
            },
            ProviderStatus::CannotStart(error) => ProviderStatusDto::CannotStart { error },
        };
        Self {
            id: provider.id,
            label: provider.label,
            restricted: provider.restricted,
            status,
            efforts: provider.efforts,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentOriginDto {
    session: u64,
    name: String,
    program: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageDto {
    role: &'static str,
    parts: Vec<PartDto>,
    sent_at_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    agent: Option<AgentOriginDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    kind: Option<&'static str>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BotReportDto {
    pub place: PlaceId,
    pub bot: u64,
    pub message: MessageDto,
}

pub type PublishBotReport = Arc<dyn Fn(&BotReportDto) + Send + Sync>;

impl From<Action> for ActionDto {
    fn from(action: Action) -> Self {
        match action {
            Action::Agents => Self::Agents,
            Action::Prompt { agent, text } => Self::PromptAgent {
                agent: agent.0,
                text,
            },
            Action::Read { agent, lines } => Self::ReadAgent {
                agent: agent.0,
                lines,
            },
            Action::Wait { agent, seconds } => Self::WaitAgent {
                agent: agent.0,
                seconds,
            },
            Action::Show(artifact) => Self::ShowArtifact {
                title: artifact.title,
                kind: match artifact.kind {
                    ArtifactKind::Markdown => "markdown",
                    ArtifactKind::Html => "html",
                    ArtifactKind::Code => "code",
                },
                language: artifact.language,
                content: artifact.content,
            },
            Action::Remember(text) => Self::Remember { text },
            Action::Forget(number) => Self::Forget { number },
            Action::Browse(url) => Self::BrowserOpen { url },
            Action::Screenshot => Self::Screenshot,
            Action::Computer(computer) => Self::Computer {
                summary: summary(&computer),
            },
            Action::WebSearch { query, max_results } => Self::WebSearch { query, max_results },
            Action::WebFetch { url } => Self::WebFetch { url },
            Action::ToolCall { name, input } => Self::ToolCall { tool: name, input },
            Action::ComposioList => Self::ComposioList,
            Action::ComposioExecute {
                toolkit,
                action,
                params_json,
            } => Self::ComposioExecute {
                toolkit,
                action,
                params_json,
            },
            Action::CreateAgent {
                name,
                program,
                args,
                cwd,
                parent,
                prompt,
                ..
            } => Self::CreateAgent {
                agent_name: name,
                program,
                args,
                cwd,
                parent: parent.map(|id| id.0),
                prompt,
            },
            Action::Bots => Self::ToolCall {
                tool: "bots".to_owned(),
                input: String::new(),
            },
            Action::MessageBot { target, text } => Self::ToolCall {
                tool: format!("message_bot {target}"),
                input: text,
            },
            Action::CloseAgent { agent, tree } => Self::ToolCall {
                tool: format!("close_agent {}", agent.0),
                input: format!(r#"{{"agent":{},"tree":{tree}}}"#, agent.0),
            },
            Action::SendKeys { agent, keys } => Self::ToolCall {
                tool: format!("send_keys {}", agent.0),
                input: format!("{keys:?}"),
            },
            Action::AgentPrompt { agent } => Self::ToolCall {
                tool: "agent_prompt".to_owned(),
                input: agent.0.to_string(),
            },
            Action::RenameAgent { agent, name } => Self::ToolCall {
                tool: format!("rename_agent {}", agent.0),
                input: name,
            },
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredMcpDto {
    name: String,
    source: String,
    path: String,
    transport: String,
    target: String,
    enabled: bool,
    tools: Option<u32>,
    error: Option<String>,
}

impl From<DiscoveredMcp> for DiscoveredMcpDto {
    fn from(item: DiscoveredMcp) -> Self {
        Self {
            name: item.name,
            source: item.source,
            path: item.path,
            transport: item.transport,
            target: item.target,
            enabled: item.enabled,
            tools: item.tools,
            error: item.error,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposioIntegrationDto {
    toolkit: String,
    label: String,
    logo: Option<String>,
    description: Option<String>,
    category: Option<String>,
    state: &'static str,
    connected_account_id: Option<String>,
    auth_config_id: Option<String>,
}

impl From<ComposioIntegration> for ComposioIntegrationDto {
    fn from(item: ComposioIntegration) -> Self {
        Self {
            toolkit: item.toolkit,
            label: item.label,
            logo: item.logo,
            description: item.description,
            category: item.category,
            state: match item.state {
                ComposioConnectionState::Connected => "connected",
                ComposioConnectionState::Pending => "pending",
                ComposioConnectionState::Disconnected => "disconnected",
            },
            connected_account_id: item.connected_account_id,
            auth_config_id: item.auth_config_id,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposioOverviewDto {
    configured: bool,
    vault_entry: String,
    detected_mcps: Vec<DiscoveredMcpDto>,
    integrations: Vec<ComposioIntegrationDto>,
    error: Option<String>,
}

impl From<ComposioOverview> for ComposioOverviewDto {
    fn from(overview: ComposioOverview) -> Self {
        Self {
            configured: overview.configured,
            vault_entry: overview.vault_entry,
            detected_mcps: overview.detected_mcps.into_iter().map(Into::into).collect(),
            integrations: overview.integrations.into_iter().map(Into::into).collect(),
            error: overview.error,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposioAuthLinkDto {
    toolkit: String,
    redirect_url: String,
    connected_account_id: Option<String>,
}

impl From<ComposioAuthLink> for ComposioAuthLinkDto {
    fn from(link: ComposioAuthLink) -> Self {
        Self {
            toolkit: link.toolkit,
            redirect_url: link.redirect_url,
            connected_account_id: link.connected_account_id,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ScheduleDto {
    Manual,
    Every { secs: u64 },
    Cron { expression: String },
}

impl From<ScheduleDto> for Schedule {
    fn from(schedule: ScheduleDto) -> Self {
        match schedule {
            ScheduleDto::Manual => Self::Manual,
            ScheduleDto::Every { secs } => Self::Every { secs },
            ScheduleDto::Cron { expression } => Self::Cron(expression),
        }
    }
}

impl From<Schedule> for ScheduleDto {
    fn from(schedule: Schedule) -> Self {
        match schedule {
            Schedule::Manual => Self::Manual,
            Schedule::Every { secs } => Self::Every { secs },
            Schedule::Cron(expression) => Self::Cron { expression },
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledTaskSpecInput {
    name: String,
    prompt: String,
    schedule: ScheduleDto,
    enabled: bool,
}

impl From<ScheduledTaskSpecInput> for ScheduledTaskSpec {
    fn from(input: ScheduledTaskSpecInput) -> Self {
        Self {
            name: input.name,
            prompt: input.prompt,
            schedule: input.schedule.into(),
            enabled: input.enabled,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledTaskDto {
    id: u64,
    bot_id: u64,
    name: String,
    prompt: String,
    schedule: ScheduleDto,
    enabled: bool,
    last_run_ms: Option<u64>,
    next_run_ms: Option<u64>,
    last_status: &'static str,
    last_output: Option<String>,
}

impl From<ScheduledTask> for ScheduledTaskDto {
    fn from(task: ScheduledTask) -> Self {
        Self {
            id: task.id,
            bot_id: task.bot.0,
            name: task.spec.name,
            prompt: task.spec.prompt,
            schedule: task.spec.schedule.into(),
            enabled: task.spec.enabled,
            last_run_ms: task.last_run_ms,
            next_run_ms: task.next_run_ms,
            last_status: match task.last_status {
                TaskRunStatus::Idle => "idle",
                TaskRunStatus::Running => "running",
                TaskRunStatus::Succeeded => "succeeded",
                TaskRunStatus::Failed => "failed",
                TaskRunStatus::Queued => "queued",
                TaskRunStatus::Skipped => "skipped",
            },
            last_output: task.last_output,
        }
    }
}

fn summary(computer: &Computer) -> String {
    match computer {
        Computer::Click { x, y } => format!("click at {x}, {y}"),
        Computer::Move { x, y } => format!("move to {x}, {y}"),
        Computer::Type(text) => format!("type {text:?}"),
        Computer::Key(combo) => format!("press {combo}"),
        Computer::Scroll { direction, x, y } => {
            let direction = match direction {
                ScrollDirection::Up => "up",
                ScrollDirection::Down => "down",
                ScrollDirection::Left => "left",
                ScrollDirection::Right => "right",
            };
            format!("scroll {direction} at {x}, {y}")
        }
    }
}

impl From<Outcome> for OutcomeDto {
    fn from(outcome: Outcome) -> Self {
        match outcome {
            Outcome::Text(text) => Self::Text { text },
            Outcome::Image { png } => Self::Image {
                data: STANDARD.encode(png),
            },
            Outcome::Failed(reason) => Self::Failed { reason },
        }
    }
}

fn event_chunk(event: BotEvent) -> Option<ChunkDto> {
    Some(match event {
        BotEvent::Text(delta) => ChunkDto::Text { delta },
        BotEvent::Reasoning(delta) => ChunkDto::Reasoning { delta },
        BotEvent::ToolStarted { call, action } => ChunkDto::ToolStarted {
            call,
            action: action.into(),
        },
        BotEvent::ToolEnded { call, outcome } => ChunkDto::ToolEnded {
            call,
            outcome: outcome.into(),
        },
        BotEvent::Finished => ChunkDto::Finished,
        BotEvent::Failed(message) => ChunkDto::Failed { message },
        BotEvent::Report { .. } => return None,
    })
}

#[derive(Debug, Clone, Serialize)]
pub struct HistoryDto {
    messages: Vec<MessageDto>,
    replying: Option<Vec<PartDto>>,
}

impl HistoryDto {
    pub fn is_replying(&self) -> bool {
        self.replying.is_some()
    }
}

impl From<Part> for PartDto {
    fn from(part: Part) -> Self {
        match part {
            Part::Text(text) => Self::Text { text },
            Part::Reasoning(text) => Self::Reasoning { text },
            Part::Tool {
                call,
                action,
                outcome,
            } => Self::Tool {
                call,
                action: action.into(),
                outcome: outcome.map(OutcomeDto::from),
            },
            Part::Image {
                mime_type,
                name,
                data,
            } => Self::Image {
                mime_type,
                name,
                data: STANDARD.encode(data),
            },
            Part::Video {
                mime_type,
                name,
                size,
                attachment_id,
            } => Self::Video {
                mime_type,
                name,
                size,
                attachment_id,
            },
            Part::File {
                mime_type,
                name,
                size,
                attachment_id,
            } => Self::File {
                mime_type,
                name,
                size,
                attachment_id,
            },
        }
    }
}

impl From<ChatMessage> for MessageDto {
    fn from(message: ChatMessage) -> Self {
        let (role, agent, kind) = match message.role {
            Role::User => ("user", None, None),
            Role::Bot => ("assistant", None, None),
            Role::Agent {
                session,
                name,
                program,
            } => (
                "system",
                Some(AgentOriginDto {
                    session: session.0,
                    name,
                    program,
                }),
                Some("agent-report"),
            ),
            Role::Compaction => ("system", None, Some("compaction")),
            Role::Task { task, name } => (
                "system",
                Some(AgentOriginDto {
                    session: task,
                    name,
                    program: None,
                }),
                Some("scheduled-task"),
            ),
            Role::PeerBot { place, bot, name } => {
                let sender = if place.is_empty() {
                    name
                } else {
                    format!("{name} ({place})")
                };
                (
                    "system",
                    Some(AgentOriginDto {
                        session: bot.0,
                        name: sender,
                        program: None,
                    }),
                    Some("agent-report"),
                )
            }
        };
        Self {
            role,
            parts: message.parts.into_iter().map(PartDto::from).collect(),
            sent_at_ms: message.sent_at_ms,
            agent,
            kind,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AggregatedBotDto {
    pub place: PlaceId,
    pub place_label: String,
    pub bot: Bot,
    pub replying: bool,
}

pub async fn list(connector: &Connector) -> Result<Vec<ListedBot>, CommandError> {
    match request(connector, BotsRequest::List).await? {
        BotsResponse::Bots(bots) => Ok(bots),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn send_peer_message(
    connector: &Connector,
    bot: u64,
    from_place: String,
    from_bot: u64,
    from_name: String,
    message: String,
) -> Result<(), CommandError> {
    accepted(
        connector,
        BotsRequest::ReceivePeerMessage {
            bot: BotId(bot),
            from_place,
            from_bot: BotId(from_bot),
            from_name,
            message,
        },
    )
    .await
}

pub async fn providers(connector: &Connector) -> Result<Vec<ProviderDto>, CommandError> {
    provider_list(request(connector, BotsRequest::Providers).await?)
}

pub async fn check_providers(connector: &Connector) -> Result<Vec<ProviderDto>, CommandError> {
    provider_list(request(connector, BotsRequest::CheckProviders).await?)
}

pub async fn set_provider_enabled(
    connector: &Connector,
    provider: String,
    enabled: bool,
) -> Result<Vec<ProviderDto>, CommandError> {
    provider_list(
        request(
            connector,
            BotsRequest::SetProviderEnabled { provider, enabled },
        )
        .await?,
    )
}

fn provider_list(response: BotsResponse) -> Result<Vec<ProviderDto>, CommandError> {
    match response {
        BotsResponse::Providers(providers) => Ok(providers.into_iter().map(Into::into).collect()),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn models(connector: &Connector, provider: String) -> Result<Vec<Model>, CommandError> {
    match request(connector, BotsRequest::Models { provider }).await? {
        BotsResponse::Models(models) => Ok(models),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn create_worker(
    connector: &Connector,
    bot: u64,
    name: String,
    cwd: Option<String>,
    command: Vec<String>,
) -> Result<SessionInfo, CommandError> {
    match request(
        connector,
        BotsRequest::CreateWorker {
            bot: BotId(bot),
            name,
            cwd,
            command,
        },
    )
    .await?
    {
        BotsResponse::Worker(info) => Ok(info),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn save(
    connector: &Connector,
    bot: Option<u64>,
    spec: BotSpec,
) -> Result<Bot, CommandError> {
    let request_body = match bot {
        Some(bot) => BotsRequest::Update {
            bot: BotId(bot),
            spec,
        },
        None => BotsRequest::Create(spec),
    };
    match request(connector, request_body).await? {
        BotsResponse::Bot(bot) => Ok(bot),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn history(connector: &Connector, bot: u64) -> Result<HistoryDto, CommandError> {
    match request(connector, BotsRequest::History(BotId(bot))).await? {
        BotsResponse::History { messages, replying } => Ok(HistoryDto {
            messages: messages.into_iter().map(MessageDto::from).collect(),
            replying: replying.map(|parts| parts.into_iter().map(PartDto::from).collect()),
        }),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn memory(connector: &Connector, bot: u64) -> Result<Vec<String>, CommandError> {
    match request(connector, BotsRequest::Memory(BotId(bot))).await? {
        BotsResponse::Memory(memory) => Ok(memory),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn screen(connector: &Connector, bot: u64) -> Result<String, CommandError> {
    match request(connector, BotsRequest::Screen(BotId(bot))).await? {
        BotsResponse::Acted(Outcome::Image { png }) => Ok(STANDARD.encode(png)),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn composio_status(
    connector: &Connector,
    bot: u64,
) -> Result<ComposioOverviewDto, CommandError> {
    match request(connector, BotsRequest::ComposioStatus(BotId(bot))).await? {
        BotsResponse::ComposioStatus(overview) => Ok(overview.into()),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn local_mcp_set(
    connector: &Connector,
    bot: u64,
    name: String,
    path: String,
    enabled: bool,
) -> Result<ComposioOverviewDto, CommandError> {
    match request(
        connector,
        BotsRequest::LocalMcpSet {
            bot: BotId(bot),
            name,
            path,
            enabled,
        },
    )
    .await?
    {
        BotsResponse::ComposioStatus(overview) => Ok(overview.into()),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn composio_connect(
    connector: &Connector,
    bot: u64,
    toolkit: String,
) -> Result<ComposioAuthLinkDto, CommandError> {
    match request(
        connector,
        BotsRequest::ComposioConnect {
            bot: BotId(bot),
            toolkit,
        },
    )
    .await?
    {
        BotsResponse::ComposioAuthLink(link) => Ok(link.into()),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn composio_disconnect(
    connector: &Connector,
    bot: u64,
    toolkit: String,
) -> Result<(), CommandError> {
    match request(
        connector,
        BotsRequest::ComposioDisconnect {
            bot: BotId(bot),
            toolkit,
        },
    )
    .await?
    {
        BotsResponse::Accepted => Ok(()),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn list_tasks(
    connector: &Connector,
    bot: u64,
) -> Result<Vec<ScheduledTaskDto>, CommandError> {
    match request(connector, BotsRequest::ListTasks(BotId(bot))).await? {
        BotsResponse::Tasks(tasks) => Ok(tasks.into_iter().map(Into::into).collect()),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn create_task(
    connector: &Connector,
    bot: u64,
    spec: ScheduledTaskSpecInput,
) -> Result<ScheduledTaskDto, CommandError> {
    match request(
        connector,
        BotsRequest::CreateTask {
            bot: BotId(bot),
            spec: spec.into(),
        },
    )
    .await?
    {
        BotsResponse::Task(task) => Ok(task.into()),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn update_task(
    connector: &Connector,
    bot: u64,
    task: u64,
    spec: ScheduledTaskSpecInput,
) -> Result<ScheduledTaskDto, CommandError> {
    match request(
        connector,
        BotsRequest::UpdateTask {
            bot: BotId(bot),
            task,
            spec: spec.into(),
        },
    )
    .await?
    {
        BotsResponse::Task(task) => Ok(task.into()),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn run_task(
    connector: &Connector,
    bot: u64,
    task: u64,
) -> Result<ScheduledTaskDto, CommandError> {
    match request(
        connector,
        BotsRequest::RunTask {
            bot: BotId(bot),
            task,
        },
    )
    .await?
    {
        BotsResponse::Task(task) => Ok(task.into()),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn accepted(connector: &Connector, body: BotsRequest) -> Result<(), CommandError> {
    match request(connector, body).await? {
        BotsResponse::Accepted => Ok(()),
        _ => Err(CommandError::Unexpected),
    }
}

fn decode_attachment_bytes(data_base64: &str, kind: &str) -> Result<Vec<u8>, CommandError> {
    STANDARD
        .decode(data_base64)
        .map_err(|_| CommandError::Refused(format!("invalid base64 {kind} data")))
}

pub async fn attachment(
    connector: &Connector,
    bot: u64,
    id: String,
) -> Result<Vec<u8>, CommandError> {
    match request(
        connector,
        BotsRequest::Attachment {
            bot: BotId(bot),
            id,
        },
    )
    .await?
    {
        BotsResponse::Attachment { data, .. } => Ok(data),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn send(
    connector: &Connector,
    bot: u64,
    text: String,
    images: Vec<MediaAttachmentInput>,
    videos: Vec<MediaAttachmentInput>,
    files: Vec<MediaAttachmentInput>,
    chunks: Channel<ChunkDto>,
) -> Result<(), CommandError> {
    let decoded_images = images
        .into_iter()
        .map(|image| {
            let data = decode_attachment_bytes(&image.data_base64, "image")?;
            Ok(BotImage {
                mime_type: image.mime_type,
                name: image.name,
                data,
            })
        })
        .collect::<Result<Vec<_>, CommandError>>()?;
    let decoded_videos = videos
        .into_iter()
        .map(|video| {
            let data = decode_attachment_bytes(&video.data_base64, "video")?;
            Ok(BotVideo {
                mime_type: video.mime_type,
                name: video.name,
                data,
            })
        })
        .collect::<Result<Vec<_>, CommandError>>()?;
    let decoded_files = files
        .into_iter()
        .map(|file| {
            let data = decode_attachment_bytes(&file.data_base64, "file")?;
            Ok(BotFile {
                mime_type: file.mime_type,
                name: file.name,
                data,
            })
        })
        .collect::<Result<Vec<_>, CommandError>>()?;
    let mut client = connector.connect().await?;
    let has_files = !decoded_files.is_empty();
    let retry_bundle = has_files
        .then(|| inline_small_text_files(&text, &decoded_files))
        .flatten()
        .map(|fallback_text| {
            (
                fallback_text,
                decoded_images.clone(),
                decoded_videos.clone(),
            )
        });
    let request = if has_files {
        BotsRequest::SendWithFiles {
            bot: BotId(bot),
            text,
            images: decoded_images,
            videos: decoded_videos,
            files: decoded_files,
        }
    } else if decoded_videos.is_empty() {
        BotsRequest::Send {
            bot: BotId(bot),
            text,
            images: decoded_images,
        }
    } else {
        BotsRequest::SendWithAttachments {
            bot: BotId(bot),
            text,
            images: decoded_images,
            videos: decoded_videos,
        }
    };
    let (response, events) = match client.request_stream::<Bots>(request).await {
        Ok(pair) => pair,
        Err(ClientError::Failure(mango_protocol::RequestError::Malformed)) if has_files => {
            let Some((fallback_text, images, videos)) = retry_bundle else {
                return Err(CommandError::Refused(
                    "this place runs an older Mango that cannot receive files; update it to attach files to bots".to_owned(),
                ));
            };
            let retry = if videos.is_empty() {
                BotsRequest::Send {
                    bot: BotId(bot),
                    text: fallback_text,
                    images,
                }
            } else {
                BotsRequest::SendWithAttachments {
                    bot: BotId(bot),
                    text: fallback_text,
                    images,
                    videos,
                }
            };
            client.request_stream::<Bots>(retry).await?
        }
        Err(error) => return Err(error.into()),
    };
    refuse(response)?;
    forward_chunks(events, chunks).await
}

const MAX_INLINE_FALLBACK_FILE_BYTES: usize = 32 * 1024;
const INLINE_FALLBACK_TEXT_EXTENSIONS: &[&str] = &[
    "txt", "md", "csv", "log", "json", "xml", "html", "htm", "css", "js", "mjs", "ts", "tsx", "rs",
    "py", "go", "java", "c", "h", "cpp", "rb", "sh", "zsh", "sql", "toml", "yaml", "yml", "ini",
    "cfg", "conf", "env", "diff", "patch", "svg",
];

fn inline_small_text_files(text: &str, files: &[BotFile]) -> Option<String> {
    if files.is_empty() {
        return None;
    }
    let mut blocks = Vec::new();
    for file in files {
        let name = file.name.as_deref().unwrap_or("file");
        let mime = file.mime_type.trim().to_lowercase();
        let is_text = mime.starts_with("text/")
            || matches!(
                mime.as_str(),
                "application/json"
                    | "application/xml"
                    | "application/javascript"
                    | "application/toml"
                    | "application/yaml"
                    | "application/x-yaml"
                    | "application/sql"
                    | "application/x-sh"
            )
            || name.rsplit('.').next().is_some_and(|ext| {
                INLINE_FALLBACK_TEXT_EXTENSIONS.contains(&ext.to_lowercase().as_str())
            });
        if !is_text || file.data.is_empty() || file.data.len() > MAX_INLINE_FALLBACK_FILE_BYTES {
            return None;
        }
        let Ok(content) = std::str::from_utf8(&file.data) else {
            return None;
        };
        let content = content.trim_end();
        let mut fence = "```".to_owned();
        while content.contains(&fence) {
            fence.push('`');
        }
        blocks.push(format!(
            "[Attached file: {name} ({} bytes)]\n{fence}\n{content}\n{fence}",
            file.data.len(),
        ));
    }
    let trimmed = text.trim();
    Some(
        [trimmed.to_owned(), blocks.join("\n\n")]
            .into_iter()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join("\n\n"),
    )
}

pub async fn subscribe(
    connector: &Connector,
    bot: u64,
    chunks: Channel<ChunkDto>,
    keep_alive: KeepAlive,
) -> Result<bool, CommandError> {
    let mut client = connector.connect().await?;
    let (ready_tx, ready_rx) = tokio::sync::oneshot::channel();
    tokio::spawn(async move {
        let stream = client
            .request_stream::<Bots>(BotsRequest::Subscribe(BotId(bot)))
            .await;
        let (response, events) = match stream {
            Ok(pair) => pair,
            Err(error) => {
                let _ = ready_tx.send(Err(CommandError::from(error)));
                return;
            }
        };
        match refuse(response) {
            Ok(BotsResponse::Idle) => {
                let _ = ready_tx.send(Ok(false));
            }
            Ok(BotsResponse::Accepted) => {
                let _guard = keep_alive.acquire();
                let _ = ready_tx.send(Ok(true));
                if let Err(error) = forward_chunks(events, chunks.clone()).await {
                    let _ = chunks.send(ChunkDto::Failed {
                        message: error.to_string(),
                    });
                }
            }
            Ok(_) => {
                let _ = ready_tx.send(Err(CommandError::Unexpected));
            }
            Err(error) => {
                let _ = ready_tx.send(Err(error));
            }
        }
    });
    ready_rx.await.map_err(|_| {
        CommandError::Refused("the bot subscription ended before starting".to_owned())
    })?
}

async fn forward_chunks(
    mut events: mango_client::Events<'_, Bots>,
    chunks: Channel<ChunkDto>,
) -> Result<(), CommandError> {
    while let Some(event) = events.next().await {
        let Some(chunk) = event_chunk(event?) else {
            continue;
        };
        let last = matches!(chunk, ChunkDto::Finished | ChunkDto::Failed { .. });
        chunks
            .send(chunk)
            .map_err(|error| CommandError::Refused(format!("the chat view closed: {error}")))?;
        if last {
            return Ok(());
        }
    }
    Err(CommandError::Refused(
        "the daemon closed the reply".to_owned(),
    ))
}

pub fn watch_reports(
    place: PlaceId,
    connector: Connector,
    publish: PublishBotReport,
    report_warning: ReportProtocolWarning,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut last_reason = String::new();
        let mut backoff = Backoff::default();
        let mut foreground = connector.foreground();
        loop {
            if !*foreground.borrow() {
                if foreground.wait_for(|active| *active).await.is_err() {
                    break;
                }
                backoff.reset();
            }
            let reason = follow_reports(
                place.clone(),
                &connector,
                &publish,
                &report_warning,
                &mut backoff,
            )
            .await
            .to_string();
            if reason != last_reason {
                eprintln!("bot reports from {place:?} stopped: {reason}");
                last_reason = reason;
            }
            if !wait_retry(&mut backoff, &mut foreground).await {
                break;
            }
        }
    })
}

async fn follow_reports(
    place: PlaceId,
    connector: &Connector,
    publish: &PublishBotReport,
    report_warning: &ReportProtocolWarning,
    backoff: &mut Backoff,
) -> ClientError {
    let mut client = match connector.connect().await {
        Ok(client) => client,
        Err(error) => return error,
    };
    let mut events = match client.request_stream::<Bots>(BotsRequest::Watch).await {
        Ok((_, events)) => {
            report_warning("bots", None);
            events
        }
        Err(ClientError::Failure(mango_protocol::RequestError::FamilyVersionMismatch(
            mismatch,
        ))) => {
            report_warning("bots", Some(protocol_warning("bots", mismatch)));
            return ClientError::Failure(mango_protocol::RequestError::FamilyVersionMismatch(
                mismatch,
            ));
        }
        Err(error) => return error,
    };
    backoff.reset();
    loop {
        match events.next().await {
            Some(Ok(BotEvent::Report { bot, message })) => publish(&BotReportDto {
                place: place.clone(),
                bot: bot.0,
                message: message.into(),
            }),
            Some(Ok(_)) => return ClientError::UnexpectedFrame,
            Some(Err(error)) => return error,
            None => return ClientError::Closed,
        }
    }
}

async fn request(connector: &Connector, body: BotsRequest) -> Result<BotsResponse, CommandError> {
    let mut client = connector.connect().await?;
    refuse(client.request::<Bots>(body).await?)
}

fn refuse(response: BotsResponse) -> Result<BotsResponse, CommandError> {
    match response {
        BotsResponse::Error(error) => Err(CommandError::Refused(describe(error))),
        response => Ok(response),
    }
}

fn describe(error: BotsError) -> String {
    match error {
        BotsError::NotFound(bot) => format!("bot {} no longer exists", bot.0),
        BotsError::UnknownProvider(provider) => format!("there is no provider {provider}"),
        BotsError::Unusable { provider, reason } => format!("{provider} cannot run: {reason}"),
        BotsError::Busy(_) => "the bot is still replying".to_owned(),
        BotsError::Agent(reason) | BotsError::Refused(reason) | BotsError::Storage(reason) => {
            reason
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inline_small_text_files_builds_a_text_fallback_and_refuses_binaries() {
        let md = BotFile {
            mime_type: "text/markdown".to_owned(),
            name: Some("notes.md".to_owned()),
            data: b"# hi\n".to_vec(),
        };
        let pdf = BotFile {
            mime_type: "application/pdf".to_owned(),
            name: Some("doc.pdf".to_owned()),
            data: vec![37, 80, 68, 70],
        };
        let big = BotFile {
            mime_type: "text/plain".to_owned(),
            name: Some("big.txt".to_owned()),
            data: vec![b'a'; MAX_INLINE_FALLBACK_FILE_BYTES + 1],
        };

        let fallback = inline_small_text_files("read this", std::slice::from_ref(&md)).unwrap();
        assert!(fallback.contains("read this"));
        assert!(fallback.contains("[Attached file: notes.md (5 bytes)]"));
        assert!(fallback.contains("# hi"));

        assert!(inline_small_text_files("hi", &[pdf]).is_none());
        assert!(inline_small_text_files("hi", &[big]).is_none());
        assert!(inline_small_text_files("hi", &[]).is_none());
        assert!(inline_small_text_files("hi", &[md]).is_some());
    }

    #[test]
    fn peer_bot_message_maps_to_system_notice_with_place_and_name() {
        let dto = MessageDto::from(ChatMessage {
            role: Role::PeerBot {
                place: "vps".to_owned(),
                bot: BotId(7),
                name: "Beta".to_owned(),
            },
            parts: vec![Part::Text("deploy finished".to_owned())],
            sent_at_ms: 1234,
        });
        assert_eq!(dto.role, "system");
        assert_eq!(dto.kind, Some("agent-report"));
        let origin = dto.agent.expect("agent origin");
        assert_eq!(origin.session, 7);
        assert_eq!(origin.name, "Beta (vps)");
        assert_eq!(origin.program, None);
    }

    #[test]
    fn scheduled_task_message_maps_to_system_notice_with_task_name() {
        let dto = MessageDto::from(ChatMessage {
            role: Role::Task {
                task: 4,
                name: "Digest".to_owned(),
            },
            parts: vec![Part::Text("summarize the inbox".to_owned())],
            sent_at_ms: 1234,
        });
        assert_eq!(dto.role, "system");
        assert_eq!(dto.kind, Some("scheduled-task"));
        let origin = dto.agent.expect("task origin");
        assert_eq!(origin.session, 4);
        assert_eq!(origin.name, "Digest");
    }

    #[test]
    fn schedule_dto_round_trips_through_the_wire_schedule() {
        for (json, schedule) in [
            (r#"{"kind":"manual"}"#, Schedule::Manual),
            (
                r#"{"kind":"every","secs":3600}"#,
                Schedule::Every { secs: 3600 },
            ),
            (
                r#"{"kind":"cron","expression":"0 9 * * 1-5"}"#,
                Schedule::Cron("0 9 * * 1-5".to_owned()),
            ),
        ] {
            let dto: ScheduleDto = serde_json::from_str(json).unwrap();
            assert_eq!(Schedule::from(dto.clone()), schedule);
            assert_eq!(ScheduleDto::from(schedule), dto);
            assert_eq!(serde_json::to_string(&dto).unwrap(), json);
        }
    }

    #[test]
    fn peer_bot_actions_map_to_tool_call_dto() {
        assert!(matches!(
            ActionDto::from(Action::Bots),
            ActionDto::ToolCall { tool, input } if tool == "bots" && input.is_empty()
        ));
        assert!(matches!(
            ActionDto::from(Action::MessageBot {
                target: "vps:2".to_owned(),
                text: "status?".to_owned(),
            }),
            ActionDto::ToolCall { tool, input } if tool == "message_bot vps:2" && input == "status?"
        ));
        assert!(matches!(
            ActionDto::from(Action::CloseAgent {
                agent: mango_protocol::session::SessionId(9),
                tree: true,
            }),
            ActionDto::ToolCall { tool, input } if tool == "close_agent 9" && input.contains(r#""tree":true"#)
        ));
    }
}
