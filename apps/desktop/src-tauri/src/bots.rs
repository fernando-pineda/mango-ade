use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use mango_protocol::bots::{
    Action, ArtifactKind, Bot, BotEvent, BotId, BotSpec, Bots, BotsError, BotsRequest,
    BotsResponse, ChatMessage, Computer, Effort, ListedBot, Model, Outcome, Part, Provider,
    ProviderStatus, Role, ScrollDirection,
};
use serde::Serialize;
use tauri::ipc::Channel;

use crate::keep_alive::KeepAlive;
use crate::place::{CommandError, Connector};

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
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum OutcomeDto {
    Text { text: String },
    Image { data: String },
    Failed { reason: String },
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
pub struct MessageDto {
    role: &'static str,
    parts: Vec<PartDto>,
    sent_at_ms: u64,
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

impl From<BotEvent> for ChunkDto {
    fn from(event: BotEvent) -> Self {
        match event {
            BotEvent::Text(delta) => Self::Text { delta },
            BotEvent::Reasoning(delta) => Self::Reasoning { delta },
            BotEvent::ToolStarted { call, action } => Self::ToolStarted {
                call,
                action: action.into(),
            },
            BotEvent::ToolEnded { call, outcome } => Self::ToolEnded {
                call,
                outcome: outcome.into(),
            },
            BotEvent::Finished => Self::Finished,
            BotEvent::Failed(message) => Self::Failed { message },
        }
    }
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
        }
    }
}

impl From<ChatMessage> for MessageDto {
    fn from(message: ChatMessage) -> Self {
        Self {
            role: match message.role {
                Role::User => "user",
                Role::Bot => "assistant",
            },
            parts: message.parts.into_iter().map(PartDto::from).collect(),
            sent_at_ms: message.sent_at_ms,
        }
    }
}

pub async fn list(connector: &Connector) -> Result<Vec<ListedBot>, CommandError> {
    match request(connector, BotsRequest::List).await? {
        BotsResponse::Bots(bots) => Ok(bots),
        _ => Err(CommandError::Unexpected),
    }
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

pub async fn accepted(connector: &Connector, body: BotsRequest) -> Result<(), CommandError> {
    match request(connector, body).await? {
        BotsResponse::Accepted => Ok(()),
        _ => Err(CommandError::Unexpected),
    }
}

pub async fn send(
    connector: &Connector,
    bot: u64,
    text: String,
    chunks: Channel<ChunkDto>,
) -> Result<(), CommandError> {
    let mut client = connector.connect().await?;
    let (response, events) = client
        .request_stream::<Bots>(BotsRequest::Send {
            bot: BotId(bot),
            text,
        })
        .await?;
    refuse(response)?;
    forward_chunks(events, chunks).await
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
        let chunk = ChunkDto::from(event?);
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
