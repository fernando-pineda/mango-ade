use clap::{Args, ValueEnum};
use mango_protocol::session::{AgentState, SessionRequest, SessionResponse};

use crate::command::{CommandError, connect, own_session, session_request};

#[derive(Args)]
pub struct StatusArgs {
    state: State,
    text: Vec<String>,
}

#[derive(Clone, Copy, ValueEnum)]
enum State {
    Working,
    Waiting,
    Done,
}

pub async fn run(args: StatusArgs) -> Result<(), CommandError> {
    let request = SessionRequest::Status {
        session: own_session()?,
        state: match args.state {
            State::Working => AgentState::Working,
            State::Waiting => AgentState::Waiting,
            State::Done => AgentState::Done,
        },
        text: (!args.text.is_empty()).then(|| args.text.join(" ")),
    };
    match session_request(&mut connect().await?, request).await? {
        SessionResponse::Accepted => Ok(()),
        _ => Err(CommandError::UnexpectedReply),
    }
}
