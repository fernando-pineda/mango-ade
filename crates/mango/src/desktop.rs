use clap::Subcommand;
use mango_display::family::{DisplayRequest, DisplayResponse};
use mango_protocol::session::SessionId;

use crate::command::{CommandError, connect, display_request};
use crate::session;

#[derive(Subcommand)]
pub enum DesktopCommand {
    Allow { session: u64 },
    Deny { session: u64 },
}

pub async fn run(command: DesktopCommand) -> Result<(), CommandError> {
    let (session, allowed) = match command {
        DesktopCommand::Allow { session } => (SessionId(session), true),
        DesktopCommand::Deny { session } => (SessionId(session), false),
    };
    if allowed && !session::list().await?.iter().any(|info| info.id == session) {
        return Err(CommandError::Refused(format!("no session {}", session.0)));
    }
    let request = DisplayRequest::AllowDesktop { session, allowed };
    match display_request(&mut connect().await?, request).await? {
        DisplayResponse::DesktopAllowed => Ok(()),
        _ => Err(CommandError::UnexpectedReply),
    }
}
