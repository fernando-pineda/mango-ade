use clap::Args;
use mango_protocol::session::{SessionId, SessionRequest, SessionResponse};

use crate::command::{CommandError, connect, parse_session, session_request};

#[derive(Args)]
pub struct ReadArgs {
    #[arg(value_parser = parse_session)]
    session: SessionId,
    #[arg(long, value_name = "N")]
    last: u32,
}

pub async fn run(args: ReadArgs) -> Result<(), CommandError> {
    let text = read(args.session, args.last).await?;
    print!("{text}");
    if !text.is_empty() && !text.ends_with('\n') {
        println!();
    }
    Ok(())
}

pub async fn read(session: SessionId, last: u32) -> Result<String, CommandError> {
    match session_request(
        &mut connect().await?,
        SessionRequest::Read { session, last },
    )
    .await?
    {
        SessionResponse::Text(text) => Ok(text),
        _ => Err(CommandError::UnexpectedReply),
    }
}
