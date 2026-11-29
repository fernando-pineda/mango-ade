mod daemon;
mod ping;

use std::process::ExitCode;

use clap::{Parser, Subcommand};

#[derive(Parser)]
#[command(name = "mango", version)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    Daemon,
    Ping(ping::PingArgs),
}

#[derive(Debug, thiserror::Error)]
enum CliError {
    #[error(transparent)]
    Daemon(#[from] daemon::DaemonCommandError),
    #[error(transparent)]
    Ping(#[from] ping::PingError),
}

#[tokio::main]
async fn main() -> ExitCode {
    let result = match Cli::parse().command {
        Command::Daemon => daemon::run().await.map_err(CliError::from),
        Command::Ping(args) => ping::run(args).await.map_err(CliError::from),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("mango: {error}");
            ExitCode::FAILURE
        }
    }
}
