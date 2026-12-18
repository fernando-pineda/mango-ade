use std::sync::Arc;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use mango_client::ClientError;
use mango_protocol::RequestError;
use mango_protocol::bots::{
    Action, AttachmentKind, Avatar, Bot, BotEvent, BotFile, BotId, BotImage, BotNotificationKind,
    BotSettings, BotSpec, BotVideo, Bots, BotsError, BotsRequest, BotsResponse, BrowserStep,
    ChatMessage, ComponentProp, Computer, CustomComponent, CustomComponentSpec, Feedback, Folder,
    GenerationStatus, Group, GroupId, GroupSpec, ImageGeneration, ListedBot, ListedGroup,
    MediaKind, MediaSource, Metric, Outcome, Part, PeerBot, PropKind, Provider, ProviderStatus,
    QueuedMessage, Role, Schedule, ScheduledTask, ScheduledTaskSpec, SessionOptions, TaskRunStatus,
    Tone, UiChartKind, UiComponent, UiDesignOption, UiMedia, UiOptionPreview, UiPlace, UiQuestion,
    UiSelect, UiSky, UiWeather, UiWeatherCondition, WorkTask, WorkTaskPatch, WorkTaskPriority,
    WorkTaskSpec, WorkTaskStatus, present,
};
use mango_protocol::session::{SessionId, SessionInfo};
use mango_protocol::widgets::WidgetSize;
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tokio::task::JoinHandle;

use crate::config::PlaceId;
use crate::keep_alive::KeepAlive;
use crate::place::{
    Backoff, CommandError, Connector, ReportProtocolWarning, connection_lost, protocol_warning,
    wait_retry,
};

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum ChunkDto {
    Text { delta: String },
    Reasoning { delta: String },
    ToolStarted { call: u64, action: ActionDto },
    ToolEnded { call: u64, outcome: OutcomeDto },
    Ui { component: UiComponentDto },
    Generation { generation: GenerationDto },
    Finished,
    Failed { message: String },
    Disconnected,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneratedImageDto {
    attachment_id: String,
    mime_type: String,
    size: u64,
    width: u32,
    height: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationDto {
    id: u64,
    prompt: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    revised_prompt: Option<String>,
    tool: String,
    status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    image: Option<GeneratedImageDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    feedback: Option<FeedbackInput>,
    started_at_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    finished_at_ms: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FeedbackInput {
    Good,
    Bad,
}

impl From<FeedbackInput> for Feedback {
    fn from(feedback: FeedbackInput) -> Self {
        match feedback {
            FeedbackInput::Good => Self::Good,
            FeedbackInput::Bad => Self::Bad,
        }
    }
}

impl From<ImageGeneration> for GenerationDto {
    fn from(generation: ImageGeneration) -> Self {
        let (status, error) = match generation.status {
            GenerationStatus::Generating => ("generating", None),
            GenerationStatus::Done => ("done", None),
            GenerationStatus::Failed(reason) => ("failed", Some(reason)),
        };
        Self {
            id: generation.id,
            prompt: generation.prompt,
            revised_prompt: generation.revised_prompt,
            tool: generation.tool,
            status,
            error,
            image: generation.image.map(|image| GeneratedImageDto {
                attachment_id: image.attachment_id,
                mime_type: image.mime_type,
                size: image.size,
                width: image.width,
                height: image.height,
            }),
            feedback: generation.feedback.map(|feedback| match feedback {
                Feedback::Good => FeedbackInput::Good,
                Feedback::Bad => FeedbackInput::Bad,
            }),
            started_at_ms: generation.started_at_ms,
            finished_at_ms: generation.finished_at_ms,
        }
    }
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
    Remember {
        text: String,
    },
    Forget {
        number: u32,
    },
    BrowserOpen {
        url: String,
    },
    BrowserSnapshot {
        diff: bool,
    },
    BrowserAct {
        summary: String,
    },
    BrowserFlow {
        summary: String,
    },
    BrowserFetch {
        method: String,
        url: String,
    },
    BrowserNetwork {
        filter: Option<String>,
    },
    BrowserPageTools {
        tool: Option<String>,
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
    CreateAgent {
        agent_name: String,
        program: String,
        args: Vec<String>,
        cwd: Option<String>,
        parent: Option<u64>,
        prompt: Option<String>,
    },
    MessageBot {
        target: String,
        text: String,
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
    #[serde(default)]
    pub data_base64: Option<String>,
    #[serde(default)]
    pub upload: Option<String>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum UploadKindDto {
    Image,
    Video,
    File,
}

impl From<UploadKindDto> for AttachmentKind {
    fn from(kind: UploadKindDto) -> Self {
        match kind {
            UploadKindDto::Image => Self::Image,
            UploadKindDto::Video => Self::Video,
            UploadKindDto::File => Self::File,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "type",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub enum MediaSourceDto {
    Url {
        url: String,
    },
    Attachment {
        id: String,
        mime_type: String,
        size: u64,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiMediaDto {
    kind: &'static str,
    source: MediaSourceDto,
    alt: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    caption: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricDto {
    label: String,
    value: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    delta: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tone: Option<&'static str>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct WeatherDayDto {
    day: String,
    name: String,
    condition: &'static str,
    high: f64,
    low: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct WeatherHourDto {
    hour: u8,
    temperature: f64,
    precipitation: u8,
    wind: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct WeatherDto {
    sky: &'static str,
    place: String,
    time: String,
    temperature: f64,
    summary: String,
    high: f64,
    low: f64,
    precipitation: u8,
    humidity: u8,
    wind: f64,
    days: Vec<WeatherDayDto>,
    hours: Vec<WeatherHourDto>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PlaceDto {
    name: String,
    lat: f64,
    lng: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    address: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    category: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rating: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    photo: Option<MediaSourceDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct QuestionOptionDto {
    value: String,
    label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct QuestionDto {
    id: String,
    question: String,
    select: &'static str,
    options: Vec<QuestionOptionDto>,
    other: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SeriesDto {
    label: String,
    values: Vec<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum UiComponentDto {
    Image {
        media: UiMediaDto,
    },
    Carousel {
        #[serde(skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        items: Vec<UiMediaDto>,
    },
    Video {
        media: UiMediaDto,
        #[serde(skip_serializing_if = "Option::is_none")]
        poster: Option<MediaSourceDto>,
    },
    Metrics {
        #[serde(skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        items: Vec<MetricDto>,
    },
    Table {
        #[serde(skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        columns: Vec<String>,
        rows: Vec<Vec<String>>,
    },
    Callout {
        tone: &'static str,
        title: String,
        body: String,
    },
    Weather {
        forecast: WeatherDto,
    },
    #[serde(rename = "places_map")]
    PlacesMap {
        #[serde(skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        places: Vec<PlaceDto>,
    },
    Questionnaire {
        #[serde(skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        questions: Vec<QuestionDto>,
    },
    Chart {
        chart: &'static str,
        #[serde(skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        labels: Vec<String>,
        series: Vec<SeriesDto>,
    },
    Progress {
        #[serde(skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        steps: Vec<String>,
        completed: u32,
    },
    Custom {
        slug: String,
        name: String,
        format: u16,
        template: String,
        data: String,
    },
    Widget {
        slug: String,
        title: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        size: Option<&'static str>,
    },
    #[serde(rename = "ui_options")]
    UiOptions {
        #[serde(skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        prompt: Option<String>,
        options: Vec<DesignOptionDto>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DesignOptionDto {
    id: String,
    title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    preview: OptionPreviewDto,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum OptionPreviewDto {
    Html {
        html: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        height: Option<u32>,
    },
    Image {
        media: UiMediaDto,
    },
}

impl From<UiDesignOption> for DesignOptionDto {
    fn from(option: UiDesignOption) -> Self {
        Self {
            id: option.id,
            title: option.title,
            description: option.description,
            preview: match option.preview {
                UiOptionPreview::Html { html, height } => OptionPreviewDto::Html { html, height },
                UiOptionPreview::Image { media } => OptionPreviewDto::Image {
                    media: media.into(),
                },
            },
        }
    }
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
        #[serde(rename = "attachmentId", skip_serializing_if = "Option::is_none")]
        attachment_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        size: Option<u64>,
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
    Ui {
        component: UiComponentDto,
    },
    Generation {
        generation: GenerationDto,
    },
    Reply {
        #[serde(rename = "messageId")]
        message_id: u64,
        author: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        bot: Option<u64>,
        excerpt: String,
    },
}

#[derive(Debug, Clone, Serialize)]
pub struct ProviderDto {
    id: String,
    label: String,
    status: ProviderStatusDto,
    #[serde(rename = "imageGeneration")]
    image_generation: bool,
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
            status,
            image_generation: provider.image_generation,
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
pub struct AgentOriginDto {
    session: u64,
    name: String,
    program: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerOriginDto {
    place: String,
    bot_id: u64,
    name: String,
    avatar: Option<Avatar>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberOriginDto {
    bot_id: u64,
    name: String,
    avatar: Option<Avatar>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageDto {
    id: u64,
    role: &'static str,
    parts: Vec<PartDto>,
    sent_at_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    agent: Option<AgentOriginDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    peer: Option<PeerOriginDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    member: Option<MemberOriginDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    kind: Option<&'static str>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    side: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueuedMessageDto {
    id: u64,
    text: String,
    attachments: Vec<String>,
    queued_at_ms: u64,
}

impl From<QueuedMessage> for QueuedMessageDto {
    fn from(queued: QueuedMessage) -> Self {
        Self {
            id: queued.id,
            text: queued.text,
            attachments: queued.attachments,
            queued_at_ms: queued.queued_at_ms,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum BotReportDto {
    Report {
        place: PlaceId,
        bot: u64,
        message: MessageDto,
    },
    Message {
        place: PlaceId,
        bot: u64,
        message: MessageDto,
    },
    Turn {
        place: PlaceId,
        bot: u64,
        replying: bool,
    },
    Queue {
        place: PlaceId,
        bot: u64,
        queue: Vec<QueuedMessageDto>,
    },
    Rewound {
        place: PlaceId,
        bot: u64,
        #[serde(rename = "fromId")]
        from_id: u64,
    },
    CustomComponents {
        place: PlaceId,
    },
    Generation {
        place: PlaceId,
        bot: u64,
        generation: GenerationDto,
    },
    GenerationRemoved {
        place: PlaceId,
        bot: u64,
        id: u64,
    },
    Side {
        place: PlaceId,
        bot: u64,
        pending: Vec<QueuedMessageDto>,
    },
    Notified {
        place: PlaceId,
        bot: u64,
        outcome: NotifiedOutcomeDto,
        detail: Option<String>,
    },
    Organization {
        place: PlaceId,
    },
    GroupMessage {
        place: PlaceId,
        group: u64,
        message: MessageDto,
    },
    GroupTurn {
        place: PlaceId,
        group: u64,
        bot: u64,
        replying: bool,
    },
    GroupCleared {
        place: PlaceId,
        group: u64,
    },
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NotifiedOutcomeDto {
    Finished,
    Failed,
}

impl BotReportDto {
    fn from_event(place: PlaceId, event: BotEvent) -> Option<Self> {
        Some(match event {
            BotEvent::Report { bot, message } => Self::Report {
                place,
                bot: bot.0,
                message: message.into(),
            },
            BotEvent::Message { bot, message } => Self::Message {
                place,
                bot: bot.0,
                message: message.into(),
            },
            BotEvent::Turn { bot, replying } => Self::Turn {
                place,
                bot: bot.0,
                replying,
            },
            BotEvent::Queue { bot, queue } => Self::Queue {
                place,
                bot: bot.0,
                queue: queue.into_iter().map(QueuedMessageDto::from).collect(),
            },
            BotEvent::Rewound { bot, from_id } => Self::Rewound {
                place,
                bot: bot.0,
                from_id,
            },
            BotEvent::CustomComponentsChanged => Self::CustomComponents { place },
            BotEvent::Generated { bot, generation } => Self::Generation {
                place,
                bot: bot.0,
                generation: generation.into(),
            },
            BotEvent::GenerationRemoved { bot, id } => Self::GenerationRemoved {
                place,
                bot: bot.0,
                id,
            },
            BotEvent::Side { bot, pending } => Self::Side {
                place,
                bot: bot.0,
                pending: pending.into_iter().map(QueuedMessageDto::from).collect(),
            },
            BotEvent::Notified { bot, kind } => {
                let (outcome, detail) = match kind {
                    BotNotificationKind::Finished { snippet } => {
                        (NotifiedOutcomeDto::Finished, snippet)
                    }
                    BotNotificationKind::Failed { error } => {
                        (NotifiedOutcomeDto::Failed, Some(error))
                    }
                };
                Self::Notified {
                    place,
                    bot: bot.0,
                    outcome,
                    detail,
                }
            }
            BotEvent::OrganizationChanged => Self::Organization { place },
            BotEvent::GroupMessage { group, message } => Self::GroupMessage {
                place,
                group: group.0,
                message: message.into(),
            },
            BotEvent::GroupTurn {
                group,
                bot,
                replying,
            } => Self::GroupTurn {
                place,
                group: group.0,
                bot: bot.0,
                replying,
            },
            BotEvent::GroupCleared(group) => Self::GroupCleared {
                place,
                group: group.0,
            },
            _ => return None,
        })
    }
}

pub type PublishBotReport = Arc<dyn Fn(&BotReportDto) + Send + Sync>;

#[derive(Debug, Clone, Serialize)]
pub struct HistoryDto {
    messages: Vec<MessageDto>,
    replying: Option<Vec<PartDto>>,
    queue: Vec<QueuedMessageDto>,
    side: Vec<QueuedMessageDto>,
}

impl HistoryDto {
    pub fn is_replying(&self) -> bool {
        self.replying.is_some()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotSettingsDto {
    generative_ui_enabled: bool,
}

impl From<BotSettings> for BotSettingsDto {
    fn from(settings: BotSettings) -> Self {
        Self {
            generative_ui_enabled: settings.generative_ui,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ComponentPropDto {
    name: String,
    kind: String,
    required: bool,
    description: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CustomComponentSpecDto {
    slug: String,
    name: String,
    description: String,
    props: Vec<ComponentPropDto>,
    template: String,
    sample_data: String,
    enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomComponentDto {
    #[serde(flatten)]
    spec: CustomComponentSpecDto,
    created_by_bot: Option<u64>,
    created_at_ms: u64,
    updated_at_ms: u64,
}

impl From<CustomComponent> for CustomComponentDto {
    fn from(component: CustomComponent) -> Self {
        let spec = component.spec;
        Self {
            spec: CustomComponentSpecDto {
                slug: spec.slug,
                name: spec.name,
                description: spec.description,
                props: spec
                    .props
                    .into_iter()
                    .map(|prop| ComponentPropDto {
                        name: prop.name,
                        kind: prop.kind.as_str().to_owned(),
                        required: prop.required,
                        description: prop.description,
                    })
                    .collect(),
                template: spec.template,
                sample_data: spec.sample_data,
                enabled: spec.enabled,
            },
            created_by_bot: component.created_by_bot.map(|bot| bot.0),
            created_at_ms: component.created_at_ms,
            updated_at_ms: component.updated_at_ms,
        }
    }
}

impl TryFrom<CustomComponentSpecDto> for CustomComponentSpec {
    type Error = CommandError;

    fn try_from(spec: CustomComponentSpecDto) -> Result<Self, CommandError> {
        Ok(Self {
            slug: spec.slug,
            name: spec.name,
            description: spec.description,
            props: spec
                .props
                .into_iter()
                .map(|prop| {
                    Ok(ComponentProp {
                        kind: PropKind::parse(&prop.kind).ok_or_else(|| {
                            CommandError::Refused(format!("unknown prop kind {}", prop.kind))
                        })?,
                        name: prop.name,
                        required: prop.required,
                        description: prop.description,
                    })
                })
                .collect::<Result<_, CommandError>>()?,
            template: spec.template,
            sample_data: spec.sample_data,
            enabled: spec.enabled,
        })
    }
}

const CUSTOM_COMPONENTS: &str = "manage custom components";

pub async fn custom_components(
    connector: &Connector,
    place: &PlaceId,
) -> Result<Vec<CustomComponentDto>, CommandError> {
    match request(connector, BotsRequest::ListCustomComponents)
        .await
        .map_err(needs_update(place, CUSTOM_COMPONENTS))?
    {
        BotsResponse::CustomComponents(components) => {
            Ok(components.into_iter().map(Into::into).collect())
        }
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn save_custom_component(
    connector: &Connector,
    place: &PlaceId,
    spec: CustomComponentSpecDto,
    base_updated_at_ms: Option<u64>,
) -> Result<CustomComponentDto, CommandError> {
    let body = BotsRequest::SaveCustomComponent {
        spec: spec.try_into()?,
        base_updated_at_ms,
    };
    custom_component(connector, place, body).await
}

pub async fn set_custom_component_enabled(
    connector: &Connector,
    place: &PlaceId,
    slug: String,
    enabled: bool,
) -> Result<CustomComponentDto, CommandError> {
    let body = BotsRequest::SetCustomComponentEnabled { slug, enabled };
    custom_component(connector, place, body).await
}

async fn custom_component(
    connector: &Connector,
    place: &PlaceId,
    body: BotsRequest,
) -> Result<CustomComponentDto, CommandError> {
    match request(connector, body)
        .await
        .map_err(needs_update(place, CUSTOM_COMPONENTS))?
    {
        BotsResponse::CustomComponent(component) => Ok(component.into()),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn delete_custom_component(
    connector: &Connector,
    place: &PlaceId,
    slug: String,
) -> Result<(), CommandError> {
    accepted(connector, BotsRequest::DeleteCustomComponent(slug))
        .await
        .map_err(needs_update(place, CUSTOM_COMPONENTS))
}

impl From<BotSettingsDto> for BotSettings {
    fn from(settings: BotSettingsDto) -> Self {
        Self {
            generative_ui: settings.generative_ui_enabled,
        }
    }
}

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
            Action::Remember(text) => Self::Remember { text },
            Action::Forget(number) => Self::Forget { number },
            Action::Browse(url) => Self::BrowserOpen { url },
            Action::BrowserSnapshot { diff } => Self::BrowserSnapshot { diff },
            Action::BrowserAct(steps) => Self::BrowserAct {
                summary: steps
                    .iter()
                    .map(BrowserStep::label)
                    .collect::<Vec<_>>()
                    .join(", "),
            },
            Action::BrowserFlow(command) => Self::BrowserFlow {
                summary: command.label(),
            },
            Action::BrowserFetch(request) => Self::BrowserFetch {
                method: request.method,
                url: request.url,
            },
            Action::BrowserNetwork { filter, .. } => Self::BrowserNetwork { filter },
            Action::PageTools(call) => Self::BrowserPageTools {
                tool: call.map(|call| call.name),
            },
            Action::Screenshot | Action::Capture(_) => Self::Screenshot,
            Action::Computer(computer) => Self::Computer {
                summary: summary(&computer),
            },
            Action::WebSearch { query, max_results } => Self::WebSearch { query, max_results },
            Action::WebFetch { url } => Self::WebFetch { url },
            Action::ToolCall { name, input } => Self::ToolCall { tool: name, input },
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
            Action::MessageBot { target, text } => Self::MessageBot { target, text },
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
            Action::RenderUi(component) => Self::ToolCall {
                tool: "render_ui".to_owned(),
                input: serde_json::to_string(&UiComponentDto::from(component)).unwrap_or_default(),
            },
            Action::PublishImage { path, .. } => Self::ToolCall {
                tool: "publish_image".to_owned(),
                input: path,
            },
        }
    }
}

fn summary(computer: &Computer) -> String {
    match computer {
        Computer::Click { x, y } => format!("click at {x}, {y}"),
        Computer::DoubleClick { x, y } => format!("double click at {x}, {y}"),
        Computer::RightClick { x, y } => format!("right click at {x}, {y}"),
        Computer::Move { x, y } => format!("move to {x}, {y}"),
        Computer::Drag {
            start_x,
            start_y,
            x,
            y,
        } => format!("drag from {start_x}, {start_y} to {x}, {y}"),
        Computer::Type(text) => format!("type {text:?}"),
        Computer::Key(combo) => format!("press {combo}"),
        Computer::Scroll {
            direction, x, y, ..
        } => format!("scroll {} at {x}, {y}", direction.name()),
        Computer::Wait { ms } => format!("wait {ms} ms"),
    }
}

impl From<Outcome> for OutcomeDto {
    fn from(outcome: Outcome) -> Self {
        match outcome {
            Outcome::Text(text) => Self::Text { text },
            Outcome::Image { png: data } | Outcome::Picture { data, .. } => Self::Image {
                data: STANDARD.encode(data),
            },
            Outcome::Failed(reason) => Self::Failed { reason },
        }
    }
}

impl From<MediaSource> for MediaSourceDto {
    fn from(source: MediaSource) -> Self {
        match source {
            MediaSource::Url(url) | MediaSource::Path(url) => Self::Url { url },
            MediaSource::Attachment {
                id,
                mime_type,
                size,
            } => Self::Attachment {
                id,
                mime_type,
                size,
            },
        }
    }
}

impl From<UiMedia> for UiMediaDto {
    fn from(media: UiMedia) -> Self {
        Self {
            kind: match media.kind {
                MediaKind::Image => "image",
                MediaKind::Video => "video",
            },
            source: media.source.into(),
            alt: media.alt,
            title: media.title,
            caption: media.caption,
        }
    }
}

fn tone(tone: Tone) -> &'static str {
    match tone {
        Tone::Neutral => "neutral",
        Tone::Info => "info",
        Tone::Success => "success",
        Tone::Warning => "warning",
        Tone::Danger => "danger",
    }
}

impl From<Metric> for MetricDto {
    fn from(metric: Metric) -> Self {
        Self {
            label: metric.label,
            value: metric.value,
            delta: metric.delta,
            tone: metric.tone.map(tone),
        }
    }
}

impl From<UiWeather> for WeatherDto {
    fn from(forecast: UiWeather) -> Self {
        Self {
            sky: match forecast.sky {
                UiSky::Sunny => "sunny",
                UiSky::Cloudy => "cloudy",
                UiSky::Rain => "rain",
                UiSky::Snow => "snow",
                UiSky::Storm => "storm",
                UiSky::Fog => "fog",
            },
            place: forecast.place,
            time: forecast.time,
            temperature: forecast.temperature.0,
            summary: forecast.summary,
            high: forecast.high.0,
            low: forecast.low.0,
            precipitation: forecast.precipitation,
            humidity: forecast.humidity,
            wind: forecast.wind.0,
            days: forecast
                .days
                .into_iter()
                .map(|day| WeatherDayDto {
                    day: day.day,
                    name: day.name,
                    condition: match day.condition {
                        UiWeatherCondition::Sunny => "sunny",
                        UiWeatherCondition::PartlyCloudy => "partly-cloudy",
                        UiWeatherCondition::Cloudy => "cloudy",
                        UiWeatherCondition::Rain => "rain",
                        UiWeatherCondition::Storm => "storm",
                        UiWeatherCondition::Snow => "snow",
                        UiWeatherCondition::Fog => "fog",
                    },
                    high: day.high.0,
                    low: day.low.0,
                })
                .collect(),
            hours: forecast
                .hours
                .into_iter()
                .map(|hour| WeatherHourDto {
                    hour: hour.hour,
                    temperature: hour.temperature.0,
                    precipitation: hour.precipitation,
                    wind: hour.wind.0,
                })
                .collect(),
        }
    }
}

impl From<UiPlace> for PlaceDto {
    fn from(place: UiPlace) -> Self {
        Self {
            name: place.name,
            lat: place.lat.0,
            lng: place.lng.0,
            address: place.address,
            category: place.category,
            rating: place.rating.map(|rating| rating.0),
            description: place.description,
            url: place.url,
            photo: place.photo.map(Into::into),
        }
    }
}

impl From<UiQuestion> for QuestionDto {
    fn from(question: UiQuestion) -> Self {
        Self {
            id: question.id,
            question: question.question,
            select: match question.select {
                UiSelect::Single => "single",
                UiSelect::Multiple => "multiple",
            },
            options: question
                .options
                .into_iter()
                .map(|option| QuestionOptionDto {
                    value: option.value,
                    label: option.label,
                    description: option.description,
                })
                .collect(),
            other: question.other,
        }
    }
}

impl From<UiComponent> for UiComponentDto {
    fn from(component: UiComponent) -> Self {
        match component {
            UiComponent::Image { media } => Self::Image {
                media: media.into(),
            },
            UiComponent::Carousel { title, items } => Self::Carousel {
                title,
                items: items.into_iter().map(Into::into).collect(),
            },
            UiComponent::Video { media, poster } => Self::Video {
                media: media.into(),
                poster: poster.map(Into::into),
            },
            UiComponent::Metrics { title, items } => Self::Metrics {
                title,
                items: items.into_iter().map(Into::into).collect(),
            },
            UiComponent::Table {
                title,
                columns,
                rows,
            } => Self::Table {
                title,
                columns,
                rows,
            },
            UiComponent::Callout {
                tone: level,
                title,
                body,
            } => Self::Callout {
                tone: tone(level),
                title,
                body,
            },
            UiComponent::Weather { forecast } => Self::Weather {
                forecast: forecast.into(),
            },
            UiComponent::PlacesMap { title, places } => Self::PlacesMap {
                title,
                places: places.into_iter().map(Into::into).collect(),
            },
            UiComponent::Questionnaire { title, questions } => Self::Questionnaire {
                title,
                questions: questions.into_iter().map(Into::into).collect(),
            },
            UiComponent::Chart {
                chart,
                title,
                labels,
                series,
            } => Self::Chart {
                chart: match chart {
                    UiChartKind::Area => "area",
                    UiChartKind::Bar => "bar",
                    UiChartKind::Ranked => "ranked",
                },
                title,
                labels,
                series: series
                    .into_iter()
                    .map(|item| SeriesDto {
                        label: item.label,
                        values: item.values.into_iter().map(|value| value.0).collect(),
                    })
                    .collect(),
            },
            UiComponent::Progress {
                title,
                steps,
                completed,
            } => Self::Progress {
                title,
                steps,
                completed,
            },
            UiComponent::Custom {
                slug,
                name,
                format,
                template,
                data,
            } => Self::Custom {
                slug,
                name,
                format,
                template,
                data,
            },
            UiComponent::Widget { slug, title, size } => Self::Widget {
                slug,
                title,
                size: size.map(WidgetSize::as_str),
            },
            UiComponent::UiOptions {
                title,
                prompt,
                options,
            } => Self::UiOptions {
                title,
                prompt,
                options: options.into_iter().map(Into::into).collect(),
            },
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
        BotEvent::Ui(component) => ChunkDto::Ui {
            component: component.into(),
        },
        BotEvent::Generation(generation) => ChunkDto::Generation {
            generation: generation.into(),
        },
        BotEvent::Finished => ChunkDto::Finished,
        BotEvent::Failed(message) => ChunkDto::Failed { message },
        BotEvent::Report { .. }
        | BotEvent::Message { .. }
        | BotEvent::Turn { .. }
        | BotEvent::Queue { .. }
        | BotEvent::Rewound { .. }
        | BotEvent::CustomComponentsChanged
        | BotEvent::Generated { .. }
        | BotEvent::GenerationRemoved { .. }
        | BotEvent::Side { .. }
        | BotEvent::Notified { .. }
        | BotEvent::OrganizationChanged
        | BotEvent::GroupMessage { .. }
        | BotEvent::GroupTurn { .. }
        | BotEvent::GroupCleared(_) => return None,
    })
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
                attachment_id: None,
                size: None,
            },
            Part::StoredImage {
                mime_type,
                name,
                size,
                attachment_id,
            } => Self::Image {
                mime_type,
                name,
                data: String::new(),
                attachment_id: Some(attachment_id),
                size: Some(size),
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
            Part::Ui(component) => Self::Ui {
                component: component.into(),
            },
            Part::Generation(generation) => Self::Generation {
                generation: generation.into(),
            },
            Part::Reply {
                message_id,
                author,
                bot,
                excerpt,
            } => Self::Reply {
                message_id,
                author,
                bot: bot.map(|bot| bot.0),
                excerpt,
            },
        }
    }
}

impl From<ChatMessage> for MessageDto {
    fn from(message: ChatMessage) -> Self {
        let side = matches!(message.role, Role::SideAsk | Role::SideReply);
        let member = match &message.role {
            Role::Member { bot, name, avatar } => Some(MemberOriginDto {
                bot_id: bot.0,
                name: name.clone(),
                avatar: avatar.clone(),
            }),
            _ => None,
        };
        let (role, agent, peer, kind) = match message.role {
            Role::User | Role::SideAsk => ("user", None, None, None),
            Role::Bot | Role::SideReply | Role::Member { .. } => ("assistant", None, None, None),
            Role::Notice => ("system", None, None, Some("notice")),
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
                None,
                Some("agent-report"),
            ),
            Role::Compaction => ("system", None, None, Some("compaction")),
            Role::Clear => ("system", None, None, Some("clear")),
            Role::Task { task, name } => (
                "system",
                Some(AgentOriginDto {
                    session: task,
                    name,
                    program: None,
                }),
                None,
                Some("scheduled-task"),
            ),
            Role::PeerBot {
                place,
                bot,
                name,
                avatar,
            } => (
                "system",
                None,
                Some(PeerOriginDto {
                    place,
                    bot_id: bot.0,
                    name,
                    avatar,
                }),
                Some("bot-message"),
            ),
        };
        Self {
            id: message.id,
            role,
            parts: message.parts.into_iter().map(PartDto::from).collect(),
            sent_at_ms: message.sent_at_ms,
            agent,
            peer,
            member,
            kind,
            side,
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

pub async fn peers(connector: &Connector) -> Result<Vec<PeerBot>, CommandError> {
    match request(connector, BotsRequest::ListPeers).await? {
        BotsResponse::PeerBots(bots) => Ok(bots),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn send_peer_message(
    connector: &Connector,
    bot: u64,
    from_place: String,
    from_bot: u64,
    from_name: String,
    from_avatar: Option<Avatar>,
    message: String,
) -> Result<(), CommandError> {
    accepted(
        connector,
        BotsRequest::ReceivePeerMessage {
            bot: BotId(bot),
            from_place,
            from_bot: BotId(from_bot),
            from_name,
            from_avatar,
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

pub async fn history(connector: &Connector, bot: u64) -> Result<HistoryDto, CommandError> {
    match request(connector, BotsRequest::History(BotId(bot))).await? {
        BotsResponse::History {
            messages,
            replying,
            queue,
            side,
        } => Ok(HistoryDto {
            messages: messages.into_iter().map(MessageDto::from).collect(),
            replying: replying.map(|parts| parts.into_iter().map(PartDto::from).collect()),
            queue: queue.into_iter().map(QueuedMessageDto::from).collect(),
            side: side.into_iter().map(QueuedMessageDto::from).collect(),
        }),
        _ => Err(CommandError::Unexpected),
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct OrganizationDto {
    folders: Vec<Folder>,
    groups: Vec<ListedGroup>,
}

#[derive(Debug, Clone, Serialize)]
pub struct GroupHistoryDto {
    messages: Vec<MessageDto>,
    replying: Vec<u64>,
}

pub async fn organization(connector: &Connector) -> Result<OrganizationDto, CommandError> {
    match request(connector, BotsRequest::Organization).await? {
        BotsResponse::Organization { folders, groups } => Ok(OrganizationDto { folders, groups }),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn folder(connector: &Connector, body: BotsRequest) -> Result<Folder, CommandError> {
    match request(connector, body).await? {
        BotsResponse::Folder(folder) => Ok(folder),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn save_group(
    connector: &Connector,
    group: Option<u64>,
    spec: GroupSpec,
) -> Result<Group, CommandError> {
    let body = match group {
        Some(group) => BotsRequest::UpdateGroup {
            group: GroupId(group),
            spec,
        },
        None => BotsRequest::CreateGroup(spec),
    };
    match request(connector, body).await? {
        BotsResponse::Group(group) => Ok(group),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn group_history(
    connector: &Connector,
    group: u64,
) -> Result<GroupHistoryDto, CommandError> {
    match request(connector, BotsRequest::GroupHistory(GroupId(group))).await? {
        BotsResponse::GroupHistory { messages, replying } => Ok(GroupHistoryDto {
            messages: messages.into_iter().map(MessageDto::from).collect(),
            replying: replying.into_iter().map(|bot| bot.0).collect(),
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

pub async fn session_options(
    connector: &Connector,
    place: &PlaceId,
    body: BotsRequest,
) -> Result<SessionOptions, CommandError> {
    match request(connector, body)
        .await
        .map_err(needs_update(place, "choose the agent model"))?
    {
        BotsResponse::SessionOptions(options) => Ok(options),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn settings(
    connector: &Connector,
    place: &PlaceId,
    body: BotsRequest,
) -> Result<BotSettingsDto, CommandError> {
    match request(connector, body)
        .await
        .map_err(needs_update(place, "change agent settings"))?
    {
        BotsResponse::Settings(settings) => Ok(settings.into()),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn gallery(
    connector: &Connector,
    place: &PlaceId,
    bot: u64,
) -> Result<Vec<GenerationDto>, CommandError> {
    match request(connector, BotsRequest::Gallery(BotId(bot)))
        .await
        .map_err(needs_update(place, "show generated images"))?
    {
        BotsResponse::Gallery(items) => Ok(items.into_iter().map(GenerationDto::from).collect()),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn attachment_range(
    connector: &Connector,
    bot: u64,
    id: String,
    offset: u64,
    length: u64,
) -> Result<Vec<u8>, CommandError> {
    match request(
        connector,
        BotsRequest::AttachmentRange {
            bot: BotId(bot),
            id,
            offset,
            length,
        },
    )
    .await?
    {
        BotsResponse::AttachmentRange {
            mime_type,
            size,
            data,
        } => crate::media::frame(&AttachmentRangeDto { mime_type, size }, &data),
        _ => Err(CommandError::Unexpected),
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AttachmentRangeDto {
    mime_type: String,
    size: u64,
}

pub async fn begin_upload(
    connector: &Connector,
    bot: u64,
    kind: UploadKindDto,
    size: u64,
) -> Result<String, CommandError> {
    match request(
        connector,
        BotsRequest::BeginUpload {
            bot: BotId(bot),
            kind: kind.into(),
            size,
        },
    )
    .await?
    {
        BotsResponse::Upload(id) => Ok(id),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn discard_uploads(
    connector: &Connector,
    bot: u64,
    uploads: Vec<String>,
) -> Result<(), CommandError> {
    accepted(
        connector,
        BotsRequest::DiscardUploads {
            bot: BotId(bot),
            uploads,
        },
    )
    .await
}

pub async fn upload_chunk(
    connector: &Connector,
    bot: u64,
    upload: String,
    offset: u64,
    data: Vec<u8>,
) -> Result<(), CommandError> {
    accepted(
        connector,
        BotsRequest::UploadChunk {
            bot: BotId(bot),
            upload,
            offset,
            data,
        },
    )
    .await
}

fn decode_attachments<T>(
    inputs: Vec<MediaAttachmentInput>,
    kind: &str,
    build: impl Fn(String, Option<String>, Vec<u8>, Option<String>) -> T,
) -> Result<Vec<T>, CommandError> {
    inputs
        .into_iter()
        .map(|input| {
            let data = match (&input.upload, input.data_base64) {
                (Some(_), None) => Vec::new(),
                (None, Some(encoded)) => STANDARD
                    .decode(encoded)
                    .map_err(|_| CommandError::Refused(format!("invalid base64 {kind} data")))?,
                _ => {
                    return Err(CommandError::Refused(format!(
                        "an attached {kind} needs either inline data or an upload"
                    )));
                }
            };
            Ok(build(input.mime_type, input.name, data, input.upload))
        })
        .collect()
}

pub struct Outgoing {
    pub text: String,
    pub images: Vec<MediaAttachmentInput>,
    pub videos: Vec<MediaAttachmentInput>,
    pub files: Vec<MediaAttachmentInput>,
    pub reply_to: Option<u64>,
}

struct Decoded {
    text: String,
    images: Vec<BotImage>,
    videos: Vec<BotVideo>,
    files: Vec<BotFile>,
    reply_to: Option<u64>,
}

impl Outgoing {
    fn decode(self) -> Result<Decoded, CommandError> {
        Ok(Decoded {
            text: self.text,
            reply_to: self.reply_to,
            images: decode_attachments(self.images, "image", |mime_type, name, data, upload| {
                BotImage {
                    mime_type,
                    name,
                    data,
                    upload,
                }
            })?,
            videos: decode_attachments(self.videos, "video", |mime_type, name, data, upload| {
                BotVideo {
                    mime_type,
                    name,
                    data,
                    upload,
                }
            })?,
            files: decode_attachments(self.files, "file", |mime_type, name, data, upload| {
                BotFile {
                    mime_type,
                    name,
                    data,
                    upload,
                }
            })?,
        })
    }
}

pub async fn send(
    connector: &Connector,
    bot: u64,
    outgoing: Outgoing,
    chunks: Channel<ChunkDto>,
) -> Result<(), CommandError> {
    let Decoded {
        text,
        images,
        videos,
        files,
        reply_to,
    } = outgoing.decode()?;
    let mut client = connector.connect().await?;
    let (response, events) = client
        .request_stream::<Bots>(BotsRequest::Send {
            bot: BotId(bot),
            text,
            images,
            videos,
            files,
            reply_to,
        })
        .await?;
    refuse(response)?;
    forward_chunks(events, chunks).await
}

pub async fn edit(
    connector: &Connector,
    bot: u64,
    message_id: u64,
    text: String,
    chunks: Channel<ChunkDto>,
) -> Result<(), CommandError> {
    let mut client = connector.connect().await?;
    let (response, events) = client
        .request_stream::<Bots>(BotsRequest::EditMessage {
            bot: BotId(bot),
            message_id,
            text,
        })
        .await?;
    refuse(response)?;
    forward_chunks(events, chunks).await
}

pub async fn enqueue(
    connector: &Connector,
    bot: u64,
    outgoing: Outgoing,
    steer: bool,
) -> Result<(), CommandError> {
    let Decoded {
        text,
        images,
        videos,
        files,
        reply_to,
    } = outgoing.decode()?;
    let bot = BotId(bot);
    let body = if steer {
        BotsRequest::Steer {
            bot,
            text,
            images,
            videos,
            files,
            reply_to,
        }
    } else {
        BotsRequest::Queue {
            bot,
            text,
            images,
            videos,
            files,
            reply_to,
        }
    };
    accepted(connector, body).await
}

pub async fn subscribe(
    connector: &Connector,
    body: BotsRequest,
    chunks: Channel<ChunkDto>,
    keep_alive: KeepAlive,
) -> Result<bool, CommandError> {
    let mut client = connector.connect().await?;
    let (ready_tx, ready_rx) = tokio::sync::oneshot::channel();
    tokio::spawn(async move {
        let stream = client.request_stream::<Bots>(body).await;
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
        CommandError::Refused("the agent subscription ended before starting".to_owned())
    })?
}

fn next_chunk(next: Option<Result<BotEvent, ClientError>>) -> Option<ChunkDto> {
    match next {
        Some(Ok(event)) => event_chunk(event),
        Some(Err(error)) if connection_lost(&error) => Some(ChunkDto::Disconnected),
        Some(Err(error)) => Some(ChunkDto::Failed {
            message: error.to_string(),
        }),
        None => Some(ChunkDto::Disconnected),
    }
}

async fn forward_chunks(
    mut events: mango_client::Events<'_, Bots>,
    chunks: Channel<ChunkDto>,
) -> Result<(), CommandError> {
    loop {
        let Some(chunk) = next_chunk(events.next().await) else {
            continue;
        };
        let last = matches!(
            chunk,
            ChunkDto::Finished | ChunkDto::Failed { .. } | ChunkDto::Disconnected
        );
        chunks
            .send(chunk)
            .map_err(|error| CommandError::Refused(format!("the chat view closed: {error}")))?;
        if last {
            return Ok(());
        }
    }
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
        let mut reconnect = connector.reconnects();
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
            if !wait_retry(&mut backoff, &mut foreground, &mut reconnect).await {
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
        Err(ClientError::Failure(RequestError::FamilyVersionMismatch(mismatch))) => {
            report_warning("bots", Some(protocol_warning("bots", mismatch)));
            return ClientError::Failure(RequestError::FamilyVersionMismatch(mismatch));
        }
        Err(error) => return error,
    };
    backoff.reset();
    loop {
        match events.next().await {
            Some(Ok(event)) => match BotReportDto::from_event(place.clone(), event) {
                Some(report) => publish(&report),
                None => return ClientError::UnexpectedFrame,
            },
            Some(Err(error)) => return error,
            None => return ClientError::Closed,
        }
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
        BotsError::Busy(_) => "the agent is still replying".to_owned(),
        BotsError::Agent(reason) | BotsError::Refused(reason) | BotsError::Storage(reason) => {
            reason
        }
    }
}

#[cfg(test)]
mod tests {
    use mango_protocol::bots::{
        FlowCommand, ImageFormat, PageRequest, PageToolCall, UiNumber, UiOption, UiSeries,
        UiWeatherDay, UiWeatherHour,
    };

    use super::*;

    #[test]
    fn browser_tool_calls_reach_the_chat_with_short_summaries() {
        let action = |action: Action| serde_json::to_value(ActionDto::from(action)).unwrap();
        assert_eq!(
            action(Action::BrowserAct(vec![
                BrowserStep::Fill {
                    element: "e2".to_owned(),
                    value: "secret".to_owned(),
                },
                BrowserStep::Click {
                    element: "e6".to_owned(),
                },
                BrowserStep::Navigate {
                    url: "https://example.com/".to_owned(),
                },
            ])),
            serde_json::json!({"name": "browser_act", "summary": "fill e2, click e6, navigate https://example.com/"})
        );
        assert_eq!(
            action(Action::BrowserSnapshot { diff: true }),
            serde_json::json!({"name": "browser_snapshot", "diff": true})
        );
        assert_eq!(
            action(Action::Capture(ImageFormat::Jpeg)),
            serde_json::json!({"name": "screenshot"})
        );
        assert_eq!(
            action(Action::BrowserFlow(FlowCommand::Run {
                name: "search".to_owned(),
                params: [("query".to_owned(), "secret".to_owned())].into(),
            })),
            serde_json::json!({"name": "browser_flow", "summary": "run flow \"search\""})
        );
        assert_eq!(
            action(Action::BrowserFetch(PageRequest {
                method: "POST".to_owned(),
                url: "https://shop.example/api/cart".to_owned(),
                headers: Vec::new(),
                body: Some("secret".to_owned()),
                timeout_ms: None,
            })),
            serde_json::json!({"name": "browser_fetch", "method": "POST", "url": "https://shop.example/api/cart"})
        );
        assert_eq!(
            action(Action::BrowserNetwork {
                filter: None,
                id: Some(3),
            }),
            serde_json::json!({"name": "browser_network", "filter": null})
        );
        assert_eq!(
            action(Action::PageTools(Some(PageToolCall {
                name: "search_flights".to_owned(),
                input: "{}".to_owned(),
            }))),
            serde_json::json!({"name": "browser_page_tools", "tool": "search_flights"})
        );
        assert_eq!(
            action(Action::Computer(Computer::Drag {
                start_x: 1,
                start_y: 2,
                x: 3,
                y: 4,
            })),
            serde_json::json!({"name": "computer", "summary": "drag from 1, 2 to 3, 4"})
        );
        assert_eq!(
            serde_json::to_value(OutcomeDto::from(Outcome::Picture {
                format: ImageFormat::Jpeg,
                data: vec![1, 2, 3],
            }))
            .unwrap(),
            serde_json::json!({"type": "image", "data": "AQID"})
        );
    }

    fn kind(chunk: Option<ChunkDto>) -> serde_json::Value {
        serde_json::to_value(chunk.expect("a chunk")).unwrap()
    }

    #[test]
    fn a_dropped_connection_after_acceptance_reaches_the_frontend_as_a_disconnect() {
        let lost = ClientError::Io(std::io::Error::from(std::io::ErrorKind::ConnectionReset));
        assert_eq!(
            kind(next_chunk(Some(Err(lost)))),
            serde_json::json!({"type": "disconnected"})
        );
        assert_eq!(
            kind(next_chunk(Some(Err(ClientError::Closed)))),
            serde_json::json!({"type": "disconnected"})
        );
        assert_eq!(
            kind(next_chunk(None)),
            serde_json::json!({"type": "disconnected"})
        );
    }

    #[test]
    fn a_reply_that_goes_wrong_after_acceptance_keeps_its_message_and_says_why() {
        assert_eq!(
            kind(next_chunk(Some(Err(ClientError::UnexpectedFrame)))),
            serde_json::json!({"type": "failed", "message": "unexpected frame from the daemon"})
        );
        assert_eq!(
            kind(next_chunk(Some(Ok(BotEvent::Failed(
                "it crashed".to_owned()
            ))))),
            serde_json::json!({"type": "failed", "message": "it crashed"})
        );
        assert_eq!(
            kind(next_chunk(Some(Ok(BotEvent::Finished)))),
            serde_json::json!({"type": "finished"})
        );
    }

    #[test]
    fn generative_ui_components_reach_the_frontend_in_its_names() {
        let json =
            |component: UiComponent| serde_json::to_value(UiComponentDto::from(component)).unwrap();
        assert_eq!(
            json(UiComponent::Weather {
                forecast: UiWeather {
                    sky: UiSky::Storm,
                    place: "Oslo".to_owned(),
                    time: "Mon 9:00".to_owned(),
                    temperature: UiNumber(3.5),
                    summary: "Storm".to_owned(),
                    high: UiNumber(5.0),
                    low: UiNumber(1.0),
                    precipitation: 90,
                    humidity: 80,
                    wind: UiNumber(30.0),
                    days: vec![UiWeatherDay {
                        day: "Mon".to_owned(),
                        name: "Monday".to_owned(),
                        condition: UiWeatherCondition::PartlyCloudy,
                        high: UiNumber(5.0),
                        low: UiNumber(1.0),
                    }],
                    hours: vec![UiWeatherHour {
                        hour: 3,
                        temperature: UiNumber(2.5),
                        precipitation: 40,
                        wind: UiNumber(20.0),
                    }],
                },
            }),
            serde_json::json!({"kind": "weather", "forecast": {
                "sky": "storm", "place": "Oslo", "time": "Mon 9:00", "temperature": 3.5, "summary": "Storm",
                "high": 5.0, "low": 1.0, "precipitation": 90, "humidity": 80, "wind": 30.0,
                "days": [{"day": "Mon", "name": "Monday", "condition": "partly-cloudy", "high": 5.0, "low": 1.0}],
                "hours": [{"hour": 3, "temperature": 2.5, "precipitation": 40, "wind": 20.0}],
            }})
        );
        assert_eq!(
            json(UiComponent::PlacesMap {
                title: None,
                places: vec![UiPlace {
                    name: "Cafe".to_owned(),
                    lat: UiNumber(59.9),
                    lng: UiNumber(10.7),
                    address: None,
                    category: Some("Cafe".to_owned()),
                    rating: Some(UiNumber(4.5)),
                    description: None,
                    url: None,
                    photo: Some(MediaSource::Attachment {
                        id: "1-0-cafe.jpg".to_owned(),
                        mime_type: "image/jpeg".to_owned(),
                        size: 4,
                    }),
                }],
            }),
            serde_json::json!({"kind": "places_map", "places": [{
                "name": "Cafe", "lat": 59.9, "lng": 10.7, "category": "Cafe", "rating": 4.5,
                "photo": {"type": "attachment", "id": "1-0-cafe.jpg", "mimeType": "image/jpeg", "size": 4},
            }]})
        );
        assert_eq!(
            json(UiComponent::Questionnaire {
                title: Some("Plan".to_owned()),
                questions: vec![UiQuestion {
                    id: "q1".to_owned(),
                    question: "Which?".to_owned(),
                    select: UiSelect::Multiple,
                    options: vec![UiOption {
                        value: "api".to_owned(),
                        label: "API".to_owned(),
                        description: None,
                    }],
                    other: true,
                }],
            }),
            serde_json::json!({"kind": "questionnaire", "title": "Plan", "questions": [{
                "id": "q1", "question": "Which?", "select": "multiple",
                "options": [{"value": "api", "label": "API"}], "other": true,
            }]})
        );
        assert_eq!(
            json(UiComponent::Chart {
                chart: UiChartKind::Bar,
                title: None,
                labels: vec!["Mon".to_owned()],
                series: vec![UiSeries {
                    label: "Builds".to_owned(),
                    values: vec![UiNumber(2.0)],
                }],
            }),
            serde_json::json!({"kind": "chart", "chart": "bar", "labels": ["Mon"], "series": [{"label": "Builds", "values": [2.0]}]})
        );
        assert_eq!(
            json(UiComponent::Progress {
                title: None,
                steps: vec!["Build".to_owned()],
                completed: 1,
            }),
            serde_json::json!({"kind": "progress", "steps": ["Build"], "completed": 1})
        );
        assert_eq!(
            serde_json::to_value(BotSettingsDto::from(BotSettings::default())).unwrap(),
            serde_json::json!({"generativeUiEnabled": true})
        );
    }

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
    fn live_chat_events_reach_the_frontend_tagged_by_type() {
        let place = PlaceId::local();
        let turn = BotReportDto::from_event(
            place.clone(),
            BotEvent::Turn {
                bot: BotId(2),
                replying: true,
            },
        );
        assert_eq!(
            serde_json::to_value(turn).unwrap(),
            serde_json::json!({"type": "turn", "place": "local", "bot": 2, "replying": true})
        );
        let queue = BotReportDto::from_event(
            place.clone(),
            BotEvent::Queue {
                bot: BotId(2),
                queue: vec![QueuedMessage {
                    id: 7,
                    text: "next".to_owned(),
                    attachments: vec!["a.png".to_owned()],
                    queued_at_ms: 9,
                }],
            },
        );
        assert_eq!(
            serde_json::to_value(queue).unwrap(),
            serde_json::json!({"type": "queue", "place": "local", "bot": 2, "queue": [{"id": 7, "text": "next", "attachments": ["a.png"], "queuedAtMs": 9}]})
        );
        let message = BotReportDto::from_event(
            place.clone(),
            BotEvent::Message {
                bot: BotId(2),
                message: ChatMessage {
                    id: 0,
                    role: Role::User,
                    parts: vec![Part::Text("hi".to_owned())],
                    sent_at_ms: 3,
                },
            },
        );
        assert_eq!(
            serde_json::to_value(message).unwrap(),
            serde_json::json!({"type": "message", "place": "local", "bot": 2, "message": {"id": 0, "role": "user", "parts": [{"type": "text", "text": "hi"}], "sentAtMs": 3}})
        );
        let rewound = BotReportDto::from_event(
            place.clone(),
            BotEvent::Rewound {
                bot: BotId(2),
                from_id: 11,
            },
        );
        assert_eq!(
            serde_json::to_value(rewound).unwrap(),
            serde_json::json!({"type": "rewound", "place": "local", "bot": 2, "fromId": 11})
        );
        let side = BotReportDto::from_event(
            place.clone(),
            BotEvent::Side {
                bot: BotId(2),
                pending: vec![QueuedMessage {
                    id: 8,
                    text: "how is it going?".to_owned(),
                    attachments: Vec::new(),
                    queued_at_ms: 4,
                }],
            },
        );
        assert_eq!(
            serde_json::to_value(side).unwrap(),
            serde_json::json!({"type": "side", "place": "local", "bot": 2, "pending": [{"id": 8, "text": "how is it going?", "attachments": [], "queuedAtMs": 4}]})
        );
        for (role, shown) in [(Role::SideAsk, "user"), (Role::SideReply, "assistant")] {
            let message = BotReportDto::from_event(
                place.clone(),
                BotEvent::Message {
                    bot: BotId(2),
                    message: ChatMessage {
                        id: 5,
                        role,
                        parts: vec![Part::Text("hi".to_owned())],
                        sent_at_ms: 3,
                    },
                },
            );
            assert_eq!(
                serde_json::to_value(message).unwrap(),
                serde_json::json!({"type": "message", "place": "local", "bot": 2, "message": {"id": 5, "role": shown, "parts": [{"type": "text", "text": "hi"}], "sentAtMs": 3, "side": true}})
            );
        }
        let generation = ImageGeneration {
            id: 4,
            prompt: "a red apple".to_owned(),
            revised_prompt: Some("a glossy red apple".to_owned()),
            tool: "image tool".to_owned(),
            status: GenerationStatus::Done,
            image: Some(mango_protocol::bots::GeneratedImage {
                attachment_id: "1-0-image.png".to_owned(),
                mime_type: "image/png".to_owned(),
                size: 68,
                width: 1,
                height: 2,
            }),
            feedback: Some(Feedback::Good),
            started_at_ms: 5,
            finished_at_ms: Some(6),
        };
        let wire = serde_json::json!({"id": 4, "prompt": "a red apple", "revisedPrompt": "a glossy red apple", "tool": "image tool", "status": "done", "image": {"attachmentId": "1-0-image.png", "mimeType": "image/png", "size": 68, "width": 1, "height": 2}, "feedback": "good", "startedAtMs": 5, "finishedAtMs": 6});
        let generated = BotReportDto::from_event(
            place.clone(),
            BotEvent::Generated {
                bot: BotId(2),
                generation: generation.clone(),
            },
        );
        assert_eq!(
            serde_json::to_value(generated).unwrap(),
            serde_json::json!({"type": "generation", "place": "local", "bot": 2, "generation": wire.clone()})
        );
        let removed = BotReportDto::from_event(
            place.clone(),
            BotEvent::GenerationRemoved {
                bot: BotId(2),
                id: 4,
            },
        );
        assert_eq!(
            serde_json::to_value(removed).unwrap(),
            serde_json::json!({"type": "generation-removed", "place": "local", "bot": 2, "id": 4})
        );
        assert_eq!(
            serde_json::to_value(event_chunk(BotEvent::Generation(generation.clone()))).unwrap(),
            serde_json::json!({"type": "generation", "generation": wire.clone()})
        );
        assert_eq!(
            serde_json::to_value(PartDto::from(Part::Generation(ImageGeneration {
                status: GenerationStatus::Failed("lost".to_owned()),
                image: None,
                feedback: None,
                revised_prompt: None,
                finished_at_ms: None,
                ..generation
            })))
            .unwrap(),
            serde_json::json!({"type": "generation", "generation": {"id": 4, "prompt": "a red apple", "tool": "image tool", "status": "failed", "error": "lost", "startedAtMs": 5}})
        );
        assert!(BotReportDto::from_event(place, BotEvent::Finished).is_none());
    }

    #[test]
    fn owner_notifications_reach_the_frontend_with_their_outcome() {
        let place = PlaceId::local();
        let finished = BotReportDto::from_event(
            place.clone(),
            BotEvent::Notified {
                bot: BotId(2),
                kind: BotNotificationKind::Finished {
                    snippet: Some("PR opened".to_owned()),
                },
            },
        );
        assert_eq!(
            serde_json::to_value(finished).unwrap(),
            serde_json::json!({"type": "notified", "place": "local", "bot": 2, "outcome": "finished", "detail": "PR opened"})
        );
        let failed = BotReportDto::from_event(
            place,
            BotEvent::Notified {
                bot: BotId(2),
                kind: BotNotificationKind::Failed {
                    error: "provider timeout".to_owned(),
                },
            },
        );
        assert_eq!(
            serde_json::to_value(failed).unwrap(),
            serde_json::json!({"type": "notified", "place": "local", "bot": 2, "outcome": "failed", "detail": "provider timeout"})
        );
    }

    #[test]
    fn custom_components_and_cards_keep_their_json_shape() {
        let card = serde_json::to_value(UiComponentDto::from(UiComponent::Custom {
            slug: "deploy-status".to_owned(),
            name: "Deploy status".to_owned(),
            format: 1,
            template: r#"{"type":"divider"}"#.to_owned(),
            data: "{}".to_owned(),
        }))
        .unwrap();
        assert_eq!(
            card,
            serde_json::json!({"kind": "custom", "slug": "deploy-status", "name": "Deploy status", "format": 1, "template": "{\"type\":\"divider\"}", "data": "{}"})
        );
        let widget = serde_json::to_value(UiComponentDto::from(UiComponent::Widget {
            slug: "pickleball".to_owned(),
            title: "Pickleball".to_owned(),
            size: Some(WidgetSize::Small),
        }))
        .unwrap();
        assert_eq!(
            widget,
            serde_json::json!({"kind": "widget", "slug": "pickleball", "title": "Pickleball", "size": "small"})
        );
        let options = serde_json::to_value(UiComponentDto::from(UiComponent::UiOptions {
            title: Some("Sidebar".to_owned()),
            prompt: None,
            options: vec![
                UiDesignOption {
                    id: "a".to_owned(),
                    title: "Compact".to_owned(),
                    description: Some("Dense".to_owned()),
                    preview: UiOptionPreview::Html {
                        html: "<p class=\"p-4\">A</p>".to_owned(),
                        height: Some(240),
                    },
                },
                UiDesignOption {
                    id: "b".to_owned(),
                    title: "Photo".to_owned(),
                    description: None,
                    preview: UiOptionPreview::Image {
                        media: UiMedia {
                            kind: MediaKind::Image,
                            source: MediaSource::Url("https://example.com/b.png".to_owned()),
                            alt: "B".to_owned(),
                            title: None,
                            caption: None,
                        },
                    },
                },
            ],
        }))
        .unwrap();
        assert_eq!(
            options,
            serde_json::json!({"kind": "ui_options", "title": "Sidebar", "options": [
                {"id": "a", "title": "Compact", "description": "Dense", "preview": {"type": "html", "html": "<p class=\"p-4\">A</p>", "height": 240}},
                {"id": "b", "title": "Photo", "preview": {"type": "image", "media": {"kind": "image", "source": {"type": "url", "url": "https://example.com/b.png"}, "alt": "B"}}}
            ]})
        );
        let spec = CustomComponentSpec {
            slug: "deploy-status".to_owned(),
            name: "Deploy status".to_owned(),
            description: String::new(),
            props: vec![ComponentProp {
                name: "service".to_owned(),
                kind: PropKind::List,
                required: true,
                description: String::new(),
            }],
            template: "{}".to_owned(),
            sample_data: "{}".to_owned(),
            enabled: false,
        };
        let dto = CustomComponentDto::from(CustomComponent {
            spec: spec.clone(),
            created_by_bot: Some(BotId(3)),
            created_at_ms: 1,
            updated_at_ms: 2,
        });
        let json = serde_json::to_value(&dto).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"slug": "deploy-status", "name": "Deploy status", "description": "", "props": [{"name": "service", "kind": "list", "required": true, "description": ""}], "template": "{}", "sampleData": "{}", "enabled": false, "createdByBot": 3, "createdAtMs": 1, "updatedAtMs": 2})
        );
        let input: CustomComponentSpecDto = serde_json::from_value(serde_json::json!({"slug": "deploy-status", "name": "Deploy status", "description": "", "props": [{"name": "service", "kind": "list", "required": true, "description": ""}], "template": "{}", "sampleData": "{}", "enabled": false})).unwrap();
        assert_eq!(CustomComponentSpec::try_from(input).unwrap(), spec);
        assert!(
            BotReportDto::from_event(PlaceId::local(), BotEvent::CustomComponentsChanged)
                .is_some_and(|report| serde_json::to_value(report).unwrap()
                    == serde_json::json!({"type": "custom-components", "place": "local"}))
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
