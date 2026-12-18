use std::process::ExitCode;

use mango_push::{ApnsClient, apns_config_from_env};
use mango_push_relay::{Settings, router, serve};
use tokio::net::TcpListener;
use tokio::signal::unix::{SignalKind, signal};

#[tokio::main]
async fn main() -> ExitCode {
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("mango-push-relay: {error}");
            ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<(), Box<dyn std::error::Error>> {
    let settings = Settings::from_env()?;
    let apns = apns_config_from_env()?.ok_or(
        "APNs is not configured: set MANGO_APNS_KEY_PATH, MANGO_APNS_KEY_ID and MANGO_APNS_TEAM_ID",
    )?;
    let client = ApnsClient::new(&apns)?;
    let listener = TcpListener::bind(settings.listen).await?;
    eprintln!(
        "mango-push-relay: listening on {} for topic {}{}",
        listener.local_addr()?,
        apns.topic,
        if settings.token.is_some() {
            ""
        } else {
            " WITHOUT authentication"
        }
    );
    let mut terminate = signal(SignalKind::terminate())?;
    serve(listener, router(client, &settings), async move {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = terminate.recv() => {}
        }
    })
    .await?;
    Ok(())
}
