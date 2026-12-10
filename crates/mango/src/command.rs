use std::env;
use std::io;

use mango_client::{Client, ClientError};
#[cfg(any(target_os = "linux", target_os = "macos"))]
use mango_display::family::{Display, DisplayError, DisplayRequest, DisplayResponse};
use mango_protocol::bots::{BotId, Bots, BotsError, BotsRequest, BotsResponse};
use mango_protocol::bus::{Bus, BusError, BusRequest, BusResponse};
use mango_protocol::session::{
    Session, SessionError, SessionId, SessionKey, SessionRequest, SessionResponse,
};
use mango_transport::{SocketPathError, default_socket_path};
use mango_vault::{Vault, VaultError, VaultRequest, VaultResponse};
use serde::Serialize;

const SESSION_VARIABLE: &str = "MANGO_SESSION";

#[derive(Debug, thiserror::Error)]
pub enum CommandError {
    #[error(transparent)]
    SocketPath(#[from] SocketPathError),
    #[error(transparent)]
    Client(#[from] ClientError),
    #[error("not inside a mango session: {SESSION_VARIABLE} is not set")]
    OutsideSession,
    #[error("{SESSION_VARIABLE} is not a session id: {0}")]
    InvalidSessionVariable(String),
    #[error("cannot resolve the directory: {0}")]
    Directory(io::Error),
    #[error("{0}")]
    Refused(String),
    #[error("unexpected reply from the daemon")]
    UnexpectedReply,
    #[error("cannot print JSON: {0}")]
    Json(#[from] serde_json::Error),
    #[error("cannot run {program}: {source}")]
    Exec { program: String, source: io::Error },
    #[error("cannot {action}: {source}")]
    Io {
        action: &'static str,
        source: io::Error,
    },
    #[error("{program} failed: {stderr}")]
    Failed { program: String, stderr: String },
    #[error("{0}")]
    Update(String),
    #[error("{0} required check(s) missing")]
    Unhealthy(usize),
    #[error("cannot write {}: {source}", path.display())]
    Write {
        path: std::path::PathBuf,
        source: io::Error,
    },
}

impl CommandError {
    pub fn exit_code(&self) -> u8 {
        match self {
            Self::Refused(_)
            | Self::UnexpectedReply
            | Self::Json(_)
            | Self::Io { .. }
            | Self::Failed { .. }
            | Self::Update(_)
            | Self::Unhealthy(_)
            | Self::Write { .. } => 1,
            Self::SocketPath(_)
            | Self::OutsideSession
            | Self::InvalidSessionVariable(_)
            | Self::Directory(_) => 2,
            Self::Client(error) => client_exit_code(error),
            Self::Exec { source, .. } if source.kind() == io::ErrorKind::NotFound => 127,
            Self::Exec { .. } => 126,
        }
    }
}

fn client_exit_code(error: &ClientError) -> u8 {
    match error {
        ClientError::Unreachable { .. } | ClientError::Closed | ClientError::Io(_) => 3,
        ClientError::Quic(_)
        | ClientError::Handshake(_)
        | ClientError::Failure(_)
        | ClientError::Codec(_)
        | ClientError::UnexpectedFrame => 1,
    }
}

impl From<SessionError> for CommandError {
    fn from(error: SessionError) -> Self {
        Self::Refused(match error {
            SessionError::NotFound(session) => format!("no session {}", session.0),
            SessionError::EmptyCommand => "the command is empty".to_owned(),
            SessionError::InvalidName => {
                "the name needs visible text, at most 128 characters and no control or direction characters".to_owned()
            }
            SessionError::InvalidSize { cols, rows } => {
                format!("invalid terminal size {cols}x{rows}")
            }
            SessionError::Launch(reason) => format!("cannot start the session: {reason}"),
            SessionError::Storage(reason) => format!("session storage failed: {reason}"),
            SessionError::Interrupted(session) => {
                format!("session {} stopped answering", session.0)
            }
        })
    }
}

impl From<BotsError> for CommandError {
    fn from(error: BotsError) -> Self {
        Self::Refused(match error {
            BotsError::NotFound(bot) => format!("no bot {}", bot.0),
            BotsError::UnknownProvider(provider) => format!("unknown provider {provider}"),
            BotsError::Unusable { provider, reason } => format!("{provider} cannot run: {reason}"),
            BotsError::Busy(bot) => format!("bot {} is busy", bot.0),
            BotsError::Agent(reason) | BotsError::Refused(reason) | BotsError::Storage(reason) => {
                reason
            }
        })
    }
}

impl From<BusError> for CommandError {
    fn from(error: BusError) -> Self {
        Self::Refused(match error {
            BusError::UnknownSession(session) => format!("no session {}", session.0),
            BusError::TooLarge => "the message is too large".to_owned(),
            BusError::Storage => "message storage failed".to_owned(),
        })
    }
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
impl From<DisplayError> for CommandError {
    fn from(error: DisplayError) -> Self {
        Self::Refused(error.to_string())
    }
}

impl From<VaultError> for CommandError {
    fn from(error: VaultError) -> Self {
        Self::Refused(error.to_string())
    }
}

pub async fn connect() -> Result<Client, CommandError> {
    let key = env::var(SessionKey::VARIABLE).ok().map(SessionKey);
    Ok(Client::connect_unix_as(&default_socket_path()?, key).await?)
}

pub fn parse_session(value: &str) -> Result<SessionId, String> {
    value
        .parse()
        .map(SessionId)
        .map_err(|_| format!("expected a numeric session id, got {value:?}"))
}

pub fn parse_bot(value: &str) -> Result<BotId, String> {
    value
        .parse()
        .map(BotId)
        .map_err(|_| format!("expected a numeric bot id, got {value:?}"))
}

pub fn current_session() -> Result<Option<SessionId>, CommandError> {
    env::var(SESSION_VARIABLE)
        .ok()
        .map(|value| parse_session(&value).map_err(CommandError::InvalidSessionVariable))
        .transpose()
}

pub fn own_session() -> Result<SessionId, CommandError> {
    current_session()?.ok_or(CommandError::OutsideSession)
}

pub async fn session_request(
    client: &mut Client,
    request: SessionRequest,
) -> Result<SessionResponse, CommandError> {
    match client.request::<Session>(request).await? {
        SessionResponse::Error(error) => Err(error.into()),
        response => Ok(response),
    }
}

pub async fn bots_request(
    client: &mut Client,
    request: BotsRequest,
) -> Result<BotsResponse, CommandError> {
    match client.request::<Bots>(request).await? {
        BotsResponse::Error(error) => Err(error.into()),
        response => Ok(response),
    }
}

pub async fn bus_request(
    client: &mut Client,
    request: BusRequest,
) -> Result<BusResponse, CommandError> {
    match client.request::<Bus>(request).await? {
        BusResponse::Error(error) => Err(error.into()),
        response => Ok(response),
    }
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub async fn display_request(
    client: &mut Client,
    request: DisplayRequest,
) -> Result<DisplayResponse, CommandError> {
    match client.request::<Display>(request).await? {
        DisplayResponse::Error(error) => Err(error.into()),
        response => Ok(response),
    }
}

pub async fn vault_request(
    client: &mut Client,
    request: VaultRequest,
) -> Result<VaultResponse, CommandError> {
    match client.request::<Vault>(request).await? {
        VaultResponse::Error(error) => Err(error.into()),
        response => Ok(response),
    }
}

pub async fn capture(command: &mut tokio::process::Command) -> Result<String, CommandError> {
    let program = command
        .as_std()
        .get_program()
        .to_string_lossy()
        .into_owned();
    let output = command
        .output()
        .await
        .map_err(|source| CommandError::Exec {
            program: program.clone(),
            source,
        })?;
    if !output.status.success() {
        return Err(CommandError::Failed {
            program,
            stderr: String::from_utf8_lossy(&output.stderr).trim().to_owned(),
        });
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

pub fn print_json(value: &impl Serialize) -> Result<(), CommandError> {
    println!("{}", serde_json::to_string(value)?);
    Ok(())
}
