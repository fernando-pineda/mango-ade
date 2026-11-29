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
    let request = SessionRequest::Read {
        session: args.session,
        last: args.last,
    };
    let SessionResponse::Text(text) = session_request(&mut connect().await?, request).await? else {
        return Err(CommandError::UnexpectedReply);
    };
    print!("{text}");
    if !text.is_empty() && !text.ends_with('\n') {
        println!();
    }
    Ok(())
}
