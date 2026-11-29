use clap::Args;
use mango_protocol::bus::{BusRequest, BusResponse};
use mango_protocol::session::SessionId;

use crate::command::{CommandError, bus_request, connect, current_session, parse_session};

#[derive(Args)]
pub struct SendArgs {
    #[arg(long)]
    tree: bool,
    #[arg(value_parser = parse_session)]
    session: SessionId,
    #[arg(required = true)]
    text: Vec<String>,
}

pub async fn run(args: SendArgs) -> Result<(), CommandError> {
    let request = BusRequest::Send {
        from: current_session()?,
        to: args.session,
        tree: args.tree,
        text: args.text.join(" "),
    };
    match bus_request(&mut connect().await?, request).await? {
        BusResponse::Sent(_) => Ok(()),
        _ => Err(CommandError::UnexpectedReply),
    }
}
