use mango_client::ClientError;
use mango_protocol::RequestError;
use mango_protocol::bots::{
    Bot, BotId, BotSpec, Bots, BotsError, BotsRequest, BotsResponse, Effort, ListedBot, Provider,
    ProviderStatus, Schedule, ScheduledTask, ScheduledTaskSpec, TaskRunStatus, WorkTask,
    WorkTaskPatch, WorkTaskPriority, WorkTaskSpec, WorkTaskStatus, present,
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkTaskStatusDto {
    Backlog,
    InProgress,
    Review,
    Done,
}

impl From<WorkTaskStatusDto> for WorkTaskStatus {
    fn from(status: WorkTaskStatusDto) -> Self {
        match status {
            WorkTaskStatusDto::Backlog => Self::Backlog,
            WorkTaskStatusDto::InProgress => Self::InProgress,
            WorkTaskStatusDto::Review => Self::Review,
            WorkTaskStatusDto::Done => Self::Done,
        }
    }
}

impl From<WorkTaskStatus> for WorkTaskStatusDto {
    fn from(status: WorkTaskStatus) -> Self {
        match status {
            WorkTaskStatus::Backlog => Self::Backlog,
            WorkTaskStatus::InProgress => Self::InProgress,
            WorkTaskStatus::Review => Self::Review,
            WorkTaskStatus::Done => Self::Done,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WorkTaskPriorityDto {
    Low,
    Medium,
    High,
}

impl From<WorkTaskPriorityDto> for WorkTaskPriority {
    fn from(priority: WorkTaskPriorityDto) -> Self {
        match priority {
            WorkTaskPriorityDto::Low => Self::Low,
            WorkTaskPriorityDto::Medium => Self::Medium,
            WorkTaskPriorityDto::High => Self::High,
        }
    }
}

impl From<WorkTaskPriority> for WorkTaskPriorityDto {
    fn from(priority: WorkTaskPriority) -> Self {
        match priority {
            WorkTaskPriority::Low => Self::Low,
            WorkTaskPriority::Medium => Self::Medium,
            WorkTaskPriority::High => Self::High,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkTaskSpecInput {
    title: String,
    description: String,
    status: WorkTaskStatusDto,
    priority: WorkTaskPriorityDto,
    bot_id: Option<u64>,
    worker_session_id: Option<u64>,
    worker_name: Option<String>,
}

impl From<WorkTaskSpecInput> for WorkTaskSpec {
    fn from(input: WorkTaskSpecInput) -> Self {
        Self {
            title: input.title,
            description: input.description,
            status: input.status.into(),
            priority: input.priority.into(),
            bot: input.bot_id.map(BotId),
            worker: input.worker_session_id.map(SessionId),
            worker_name: input.worker_name,
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkTaskPatchInput {
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    status: Option<WorkTaskStatusDto>,
    #[serde(default)]
    priority: Option<WorkTaskPriorityDto>,
    #[serde(default, deserialize_with = "present")]
    bot_id: Option<Option<u64>>,
    #[serde(default, deserialize_with = "present")]
    worker_session_id: Option<Option<u64>>,
    #[serde(default, deserialize_with = "present")]
    worker_name: Option<Option<String>>,
}

impl From<WorkTaskPatchInput> for WorkTaskPatch {
    fn from(input: WorkTaskPatchInput) -> Self {
        Self {
            title: input.title,
            description: input.description,
            status: input.status.map(Into::into),
            priority: input.priority.map(Into::into),
            bot: input.bot_id.map(|bot| bot.map(BotId)),
            worker: input.worker_session_id.map(|worker| worker.map(SessionId)),
            worker_name: input.worker_name,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkTaskDto {
    id: u64,
    title: String,
    description: String,
    status: WorkTaskStatusDto,
    priority: WorkTaskPriorityDto,
    bot_id: Option<u64>,
    worker_session_id: Option<u64>,
    worker_name: Option<String>,
    position: i64,
    created_at_ms: u64,
    updated_at_ms: u64,
}

impl From<WorkTask> for WorkTaskDto {
    fn from(task: WorkTask) -> Self {
        Self {
            id: task.id,
            title: task.spec.title,
            description: task.spec.description,
            status: task.spec.status.into(),
            priority: task.spec.priority.into(),
            bot_id: task.spec.bot.map(|bot| bot.0),
            worker_session_id: task.spec.worker.map(|worker| worker.0),
            worker_name: task.spec.worker_name,
            position: task.position,
            created_at_ms: task.created_at_ms,
            updated_at_ms: task.updated_at_ms,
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

pub async fn terminal(
    connector: &Connector,
    body: BotsRequest,
) -> Result<SessionInfo, CommandError> {
    match request(connector, body).await? {
        BotsResponse::Terminal(info) => Ok(info),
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

pub async fn work_tasks(
    connector: &Connector,
    place: &PlaceId,
) -> Result<Vec<WorkTaskDto>, CommandError> {
    match request(connector, BotsRequest::ListWorkTasks)
        .await
        .map_err(needs_update(place, "use the Tasks board"))?
    {
        BotsResponse::WorkTasks(tasks) => Ok(tasks.into_iter().map(Into::into).collect()),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn work_task(
    connector: &Connector,
    place: &PlaceId,
    body: BotsRequest,
) -> Result<WorkTaskDto, CommandError> {
    match request(connector, body)
        .await
        .map_err(needs_update(place, "use the Tasks board"))?
    {
        BotsResponse::WorkTask(task) => Ok(task.into()),
        _ => Err(CommandError::Unexpected),
    }
}

pub fn needs_update(place: &PlaceId, action: &str) -> impl FnOnce(CommandError) -> CommandError {
    let message = format!("Update the daemon on {place} to {action}.");
    move |error| match error {
        CommandError::Client(ClientError::Failure(RequestError::Malformed)) => {
            CommandError::Refused(message)
        }
        error => error,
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
    fn work_task_inputs_and_dtos_use_the_frontend_names() {
        let spec: WorkTaskSpecInput = serde_json::from_str(
            r#"{"title":"Board","description":"","status":"in_progress","priority":"high","botId":2,"workerSessionId":null,"workerName":null}"#,
        )
        .unwrap();
        let spec = WorkTaskSpec::from(spec);
        assert_eq!(spec.status, WorkTaskStatus::InProgress);
        assert_eq!(spec.priority, WorkTaskPriority::High);
        assert_eq!(spec.bot, Some(BotId(2)));

        let patch: WorkTaskPatchInput =
            serde_json::from_str(r#"{"status":"review","workerSessionId":null}"#).unwrap();
        let patch = WorkTaskPatch::from(patch);
        assert_eq!(patch.status, Some(WorkTaskStatus::Review));
        assert_eq!(patch.worker, Some(None));
        assert_eq!(patch.bot, None);
        assert!(serde_json::from_str::<WorkTaskPatchInput>(r#"{"spec":{}}"#).is_err());

        let dto = WorkTaskDto::from(WorkTask {
            id: 4,
            spec: WorkTaskSpec {
                worker: Some(SessionId(9)),
                worker_name: Some("builder".to_owned()),
                ..spec
            },
            position: 1,
            created_at_ms: 5,
            updated_at_ms: 6,
        });
        assert_eq!(
            serde_json::to_value(dto).unwrap(),
            serde_json::json!({
                "id": 4,
                "title": "Board",
                "description": "",
                "status": "in_progress",
                "priority": "high",
                "botId": 2,
                "workerSessionId": 9,
                "workerName": "builder",
                "position": 1,
                "createdAtMs": 5,
                "updatedAtMs": 6,
            })
        );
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
