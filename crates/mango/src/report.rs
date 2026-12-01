use clap::Args;
use mango_protocol::bots::{BotId, BotsRequest, BotsResponse};

use crate::command::{CommandError, bots_request, connect, own_session, parse_bot};

#[derive(Args)]
pub struct ReportArgs {
    #[arg(value_parser = parse_bot)]
    bot: BotId,
    #[arg(required = true)]
    message: Vec<String>,
}

pub async fn run(args: ReportArgs) -> Result<(), CommandError> {
    report(args.bot, args.message.join(" ")).await
}

pub async fn report(bot: BotId, message: String) -> Result<(), CommandError> {
    let request = BotsRequest::Report {
        bot,
        session: own_session()?,
        message,
    };
    match bots_request(&mut connect().await?, request).await? {
        BotsResponse::Accepted => Ok(()),
        _ => Err(CommandError::UnexpectedReply),
    }
}
