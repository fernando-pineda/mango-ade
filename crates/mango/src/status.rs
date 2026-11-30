use clap::{Args, ValueEnum};
use mango_protocol::session::{AgentState, SessionRequest, SessionResponse};
use serde::Deserialize;

use crate::command::{CommandError, connect, own_session, session_request};

#[derive(Args)]
pub struct StatusArgs {
    state: State,
    text: Vec<String>,
}

#[derive(Clone, Copy, ValueEnum, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Working,
    Waiting,
    Done,
}

impl From<State> for AgentState {
    fn from(state: State) -> Self {
        match state {
            State::Working => Self::Working,
            State::Waiting => Self::Waiting,
            State::Done => Self::Done,
        }
    }
}

pub async fn run(args: StatusArgs) -> Result<(), CommandError> {
    report(
        args.state,
        (!args.text.is_empty()).then(|| args.text.join(" ")),
    )
    .await
}

pub async fn report(state: State, text: Option<String>) -> Result<(), CommandError> {
    let request = SessionRequest::Status {
        session: own_session()?,
        state: state.into(),
        text,
    };
    match session_request(&mut connect().await?, request).await? {
        SessionResponse::Accepted => Ok(()),
        _ => Err(CommandError::UnexpectedReply),
    }
}
