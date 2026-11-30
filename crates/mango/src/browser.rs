use clap::Args;
use mango_display::family::{DisplayRequest, DisplayResponse, Target};

use crate::command::{CommandError, connect, display_request, own_session};

#[derive(Args)]
pub struct OpenArgs {
    #[arg(long, conflicts_with = "desktop")]
    profile: Option<String>,
    #[arg(long)]
    desktop: bool,
    url: String,
}

pub async fn open(args: OpenArgs) -> Result<(), CommandError> {
    if args.desktop {
        opened(DisplayRequest::DesktopOpenUrl {
            session: own_session()?,
            url: args.url,
        })
        .await
    } else {
        open_url(args.url, args.profile).await
    }
}

pub async fn open_url(url: String, profile: Option<String>) -> Result<(), CommandError> {
    opened(DisplayRequest::OpenUrl {
        target: Target::Agent(own_session()?),
        url,
        profile,
    })
    .await
}

async fn opened(request: DisplayRequest) -> Result<(), CommandError> {
    match display_request(&mut connect().await?, request).await? {
        DisplayResponse::Opened => Ok(()),
        _ => Err(CommandError::UnexpectedReply),
    }
}
