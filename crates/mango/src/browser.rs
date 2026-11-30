use clap::Args;
use mango_display::family::{DisplayRequest, DisplayResponse, Target};

use crate::command::{CommandError, connect, display_request, own_session};

#[derive(Args)]
pub struct OpenArgs {
    #[arg(long)]
    profile: Option<String>,
    url: String,
}

pub async fn open(args: OpenArgs) -> Result<(), CommandError> {
    open_url(args.url, args.profile).await
}

pub async fn open_url(url: String, profile: Option<String>) -> Result<(), CommandError> {
    let request = DisplayRequest::OpenUrl {
        target: Target::Agent(own_session()?),
        url,
        profile,
    };
    match display_request(&mut connect().await?, request).await? {
        DisplayResponse::Opened => Ok(()),
        _ => Err(CommandError::UnexpectedReply),
    }
}
