use clap::Args;
use mango_protocol::bus::{BusRequest, BusResponse, MessageId};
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
    send(args.session, args.tree, args.text.join(" ")).await?;
    Ok(())
}

pub async fn send(to: SessionId, tree: bool, text: String) -> Result<Vec<MessageId>, CommandError> {
    let request = BusRequest::Send {
        from: current_session()?,
        to,
        tree,
        text,
    };
    match bus_request(&mut connect().await?, request).await? {
        BusResponse::Sent(ids) => Ok(ids),
        _ => Err(CommandError::UnexpectedReply),
    }
}
