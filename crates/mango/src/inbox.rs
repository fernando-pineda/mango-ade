use clap::Args;
use mango_client::{Client, ClientError};
use mango_protocol::bus::{Bus, BusEvent, BusRequest, BusResponse, Message};
use mango_protocol::session::SessionId;

use crate::command::{CommandError, bus_request, connect, own_session, print_json};

#[derive(Args)]
pub struct InboxArgs {
    #[arg(long, conflicts_with = "last")]
    wait: bool,
    #[arg(long, value_name = "N")]
    last: Option<u32>,
    #[arg(long)]
    json: bool,
}

pub async fn run(args: InboxArgs) -> Result<(), CommandError> {
    let (session, messages) = messages(args.last, args.wait).await?;
    if args.json {
        return print_json(&messages);
    }
    for message in &messages {
        print_message(session, message);
    }
    Ok(())
}

pub async fn messages(
    last: Option<u32>,
    wait: bool,
) -> Result<(SessionId, Vec<Message>), CommandError> {
    let session = own_session()?;
    let mut client = connect().await?;
    let messages = match last {
        Some(last) => history(&mut client, session, last).await?,
        None => take(&mut client, session, wait).await?,
    };
    Ok((session, messages))
}

async fn history(
    client: &mut Client,
    session: SessionId,
    last: u32,
) -> Result<Vec<Message>, CommandError> {
    match bus_request(client, BusRequest::History { session, last }).await? {
        BusResponse::Messages(messages) => Ok(messages),
        _ => Err(CommandError::UnexpectedReply),
    }
}

async fn take(
    client: &mut Client,
    session: SessionId,
    wait: bool,
) -> Result<Vec<Message>, CommandError> {
    let (response, mut events) = client
        .request_stream::<Bus>(BusRequest::Inbox { session, wait })
        .await?;
    let messages = match response {
        BusResponse::Messages(messages) => messages,
        BusResponse::Error(error) => return Err(error.into()),
        BusResponse::Sent(_) => return Err(CommandError::UnexpectedReply),
    };
    if messages.is_empty() {
        return Ok(messages);
    }
    match events.next().await {
        Some(Ok(BusEvent::Taken(_))) => Ok(messages),
        Some(Err(error)) => Err(error.into()),
        None => Err(ClientError::Closed.into()),
    }
}

fn print_message(session: SessionId, message: &Message) {
    if message.from == Some(session) {
        println!("to {}: {}", message.to.0, message.text);
        return;
    }
    let from = message
        .from
        .map_or_else(|| "outside".to_owned(), |from| from.0.to_string());
    println!("from {from}: {}", message.text);
}
