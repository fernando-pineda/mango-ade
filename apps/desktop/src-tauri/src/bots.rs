use mango_protocol::bots::{
    Bot, BotId, BotSpec, Bots, BotsError, BotsRequest, BotsResponse, ChatMessage, ComposioAuthLink,
    ComposioConnectionState, ComposioIntegration, ComposioOverview, DiscoveredMcp, Effort,
    ListedBot, Part, Provider, ProviderStatus, Role, Schedule, ScheduledTask, ScheduledTaskSpec,
    TaskRunStatus,
};
use mango_protocol::session::{SessionId, SessionInfo};
use serde::{Deserialize, Serialize};

use crate::config::PlaceId;
use crate::place::{CommandError, Connector};

#[derive(Debug, Clone, Serialize)]
pub struct ProviderDto {
    id: String,
    label: String,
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
        };
        Self {
            id: provider.id,
            label: provider.label,
            status,
            efforts: provider.efforts,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageDto {
    role: &'static str,
    from: Option<String>,
    text: String,
    sent_at_ms: u64,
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

impl From<ChatMessage> for MessageDto {
    fn from(message: ChatMessage) -> Self {
        let (role, from) = match message.role {
            Role::User => ("user", None),
            Role::Bot => ("assistant", None),
            Role::Agent { name, .. } | Role::Task { name, .. } => ("system", Some(name)),
            Role::Compaction => ("system", None),
            Role::PeerBot { place, name, .. } if place.is_empty() => ("system", Some(name)),
            Role::PeerBot { place, name, .. } => ("system", Some(format!("{name} ({place})"))),
        };
        let text = message
            .parts
            .into_iter()
            .filter_map(|part| match part {
                Part::Text(text) => Some(text),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n\n");
        Self {
            role,
            from,
            text,
            sent_at_ms: message.sent_at_ms,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AggregatedBotDto {
    pub place: PlaceId,
    pub place_label: String,
    pub bot: Bot,
    pub terminal: Option<SessionId>,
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

pub async fn history(connector: &Connector, bot: u64) -> Result<Vec<MessageDto>, CommandError> {
    match request(connector, BotsRequest::History(BotId(bot))).await? {
        BotsResponse::History(messages) => Ok(messages.into_iter().map(MessageDto::from).collect()),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn terminal(
    connector: &Connector,
    body: BotsRequest,
) -> Result<SessionInfo, CommandError> {
    match request(connector, body).await? {
        BotsResponse::Terminal(info) => Ok(info),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn memory(connector: &Connector, bot: u64) -> Result<Vec<String>, CommandError> {
    match request(connector, BotsRequest::Memory(BotId(bot))).await? {
        BotsResponse::Memory(memory) => Ok(memory),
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
        BotsError::Agent(reason) | BotsError::Refused(reason) | BotsError::Storage(reason) => {
            reason
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
        assert_eq!(dto.from.as_deref(), Some("Beta (vps)"));
        assert_eq!(dto.text, "deploy finished");
    }

    #[test]
    fn message_text_joins_only_the_text_parts() {
        let dto = MessageDto::from(ChatMessage {
            role: Role::Task {
                task: 4,
                name: "Digest".to_owned(),
            },
            parts: vec![
                Part::Text("first".to_owned()),
                Part::Reasoning("hidden".to_owned()),
                Part::Text("second".to_owned()),
            ],
            sent_at_ms: 1234,
        });
        assert_eq!(dto.role, "system");
        assert_eq!(dto.from.as_deref(), Some("Digest"));
        assert_eq!(dto.text, "first\n\nsecond");
        assert_eq!(dto.sent_at_ms, 1234);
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
}
