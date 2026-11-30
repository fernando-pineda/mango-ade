use clap::{Subcommand, ValueEnum};
use mango_protocol::session::{SessionId, SessionRequest, SessionResponse, SplitDirection};
use serde::Deserialize;

use crate::command::{CommandError, connect, own_session, parse_session, session_request};

#[derive(Subcommand)]
pub enum LayoutCommand {
    Split {
        direction: Direction,
        #[arg(value_parser = parse_session)]
        session: SessionId,
    },
}

#[derive(Clone, Copy, ValueEnum, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    Right,
    Down,
}

impl From<Direction> for SplitDirection {
    fn from(direction: Direction) -> Self {
        match direction {
            Direction::Right => Self::Right,
            Direction::Down => Self::Down,
        }
    }
}

pub async fn run(command: LayoutCommand) -> Result<(), CommandError> {
    let LayoutCommand::Split { direction, session } = command;
    split(session, direction).await
}

pub async fn split(session: SessionId, direction: Direction) -> Result<(), CommandError> {
    let request = SessionRequest::Layout {
        origin: own_session()?,
        session,
        direction: direction.into(),
    };
    match session_request(&mut connect().await?, request).await? {
        SessionResponse::Accepted => Ok(()),
        _ => Err(CommandError::UnexpectedReply),
    }
}
