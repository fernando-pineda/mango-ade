use clap::{Args, Subcommand};
use mango_protocol::bots::{BotId, Bots, BotsRequest, BotsResponse, PeerBot};
use serde::Serialize;

use crate::command::{CommandError, connect};

#[derive(Subcommand)]
pub enum BotsCommand {
    List(ListArgs),
    Send(SendBotArgs),
    Clear(ClearArgs),
}

#[derive(Args)]
pub struct ListArgs {
    #[arg(long)]
    json: bool,
}

#[derive(Args)]
pub struct SendBotArgs {
    target: String,
    #[arg(required = true)]
    text: Vec<String>,
    #[arg(long)]
    from: Option<String>,
    #[arg(long)]
    json: bool,
}

#[derive(Args)]
pub struct ClearArgs {
    id: u64,
}

#[derive(Serialize)]
struct BotRow<'a> {
    place: &'a str,
    id: u64,
    name: &'a str,
    provider: &'a str,
    replying: bool,
    local: bool,
}

#[derive(Serialize)]
struct DeliveryReport<'a> {
    place: &'a str,
    bot: u64,
    name: &'a str,
}

pub async fn run(command: BotsCommand) -> Result<(), CommandError> {
    match command {
        BotsCommand::List(args) => list(args).await,
        BotsCommand::Send(args) => send(args).await,
        BotsCommand::Clear(args) => clear(args).await,
    }
}

async fn list(args: ListArgs) -> Result<(), CommandError> {
    let mut client = connect().await?;
    let bots = match client.request::<Bots>(BotsRequest::ListPeers).await? {
        BotsResponse::PeerBots(bots) => bots,
        BotsResponse::Error(error) => return Err(CommandError::from(error)),
        _ => return Err(CommandError::UnexpectedReply),
    };
    if args.json {
        let rows: Vec<BotRow<'_>> = bots
            .iter()
            .map(|bot| BotRow {
                place: &bot.place,
                id: bot.bot.0,
                name: &bot.name,
                provider: &bot.provider,
                replying: bot.replying,
                local: bot.local,
            })
            .collect();
        println!("{}", serde_json::to_string(&rows)?);
        return Ok(());
    }
    print_bots(&bots);
    Ok(())
}

async fn send(args: SendBotArgs) -> Result<(), CommandError> {
    let mut client = connect().await?;
    let request = BotsRequest::MessagePeerBot {
        target: args.target,
        from_place: String::new(),
        from_bot: None,
        from_name: args.from.unwrap_or_else(|| "owner".to_owned()),
        from_avatar: None,
        message: args.text.join(" "),
    };
    match client.request::<Bots>(request).await? {
        BotsResponse::PeerBotDelivered { place, bot, name } => {
            if args.json {
                let report = DeliveryReport {
                    place: &place,
                    bot: bot.0,
                    name: &name,
                };
                println!("{}", serde_json::to_string(&report)?);
            } else {
                println!("delivered to {name} ({place}:{})", bot.0);
            }
            Ok(())
        }
        BotsResponse::Error(error) => Err(CommandError::from(error)),
        _ => Err(CommandError::UnexpectedReply),
    }
}

async fn clear(args: ClearArgs) -> Result<(), CommandError> {
    let mut client = connect().await?;
    match client
        .request::<Bots>(BotsRequest::Clear(BotId(args.id)))
        .await?
    {
        BotsResponse::Accepted => {
            println!(
                "agent {} starts a clean session without the earlier chat",
                args.id
            );
            Ok(())
        }
        BotsResponse::Error(error) => Err(CommandError::from(error)),
        _ => Err(CommandError::UnexpectedReply),
    }
}

fn print_bots(bots: &[PeerBot]) {
    if bots.is_empty() {
        println!("no bots");
        return;
    }
    for bot in bots {
        let state = if bot.replying { "replying" } else { "idle" };
        let locality = if bot.local { "local" } else { "remote" };
        println!(
            "{}:{}\t{}\t{}\t{}\t{}",
            bot.place, bot.bot.0, bot.name, bot.provider, state, locality
        );
    }
}
