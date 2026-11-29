use clap::{Subcommand, ValueEnum};
use mango_protocol::session::{SessionId, SessionRequest, SessionResponse, SplitDirection};

use crate::command::{CommandError, connect, own_session, parse_session, session_request};

#[derive(Subcommand)]
pub enum LayoutCommand {
    Split {
        direction: Direction,
        #[arg(value_parser = parse_session)]
        session: SessionId,
    },
}

#[derive(Clone, Copy, ValueEnum)]
pub enum Direction {
    Right,
    Down,
}

pub async fn run(command: LayoutCommand) -> Result<(), CommandError> {
    let LayoutCommand::Split { direction, session } = command;
    let request = SessionRequest::Layout {
        origin: own_session()?,
        session,
        direction: match direction {
            Direction::Right => SplitDirection::Right,
            Direction::Down => SplitDirection::Down,
        },
    };
    match session_request(&mut connect().await?, request).await? {
        SessionResponse::Accepted => Ok(()),
        _ => Err(CommandError::UnexpectedReply),
    }
}
