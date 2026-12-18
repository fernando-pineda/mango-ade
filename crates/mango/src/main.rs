mod apps;
mod bot_host;
mod bots;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod browser;
mod command;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod computer;
mod daemon;
mod directory;
mod displays;
mod doctor;
mod inbox;
mod layout;
mod mcp;
mod peers;
mod ping;
mod read;
mod report;
mod secret;
mod send;
mod session;
mod status;
mod update;
mod updater;

use std::ffi::OsString;
use std::path::PathBuf;
use std::process::ExitCode;

use clap::{Parser, Subcommand};
use tokio::runtime::{Builder, Runtime};

use crate::command::CommandError;

#[derive(Parser)]
#[command(name = "mango", version)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    Daemon(daemon::DaemonArgs),
    #[command(hide = true)]
    Holder {
        dir: PathBuf,
    },
    Ping(ping::PingArgs),
    #[command(subcommand)]
    Session(session::SessionCommand),
    #[command(subcommand)]
    Bots(bots::BotsCommand),
    #[command(subcommand)]
    App(apps::AppCommand),
    SpawnAgent(session::SpawnAgentArgs),
    Providers(session::ProvidersArgs),
    Status(status::StatusArgs),
    Send(send::SendArgs),
    Report(report::ReportArgs),
    Inbox(inbox::InboxArgs),
    Read(read::ReadArgs),
    #[command(subcommand)]
    Layout(layout::LayoutCommand),
    #[command(subcommand)]
    Secret(secret::SecretCommand),
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[command(subcommand)]
    Browser(BrowserCommand),
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[command(subcommand)]
    Computer(computer::ComputerCommand),
    Doctor(doctor::DoctorArgs),
    Update(update::UpdateArgs),
    Mcp,
    #[command(hide = true)]
    BotTools,
    #[command(hide = true)]
    BotAgent {
        program: PathBuf,
        #[arg(trailing_var_arg = true, allow_hyphen_values = true)]
        args: Vec<OsString>,
    },
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[derive(Subcommand)]
enum BrowserCommand {
    Open(browser::OpenArgs),
}

#[derive(Debug, thiserror::Error)]
enum CliError {
    #[error("cannot start the async runtime: {0}")]
    Runtime(std::io::Error),
    #[error(transparent)]
    Daemon(#[from] daemon::DaemonCommandError),
    #[error(transparent)]
    Holder(#[from] mango_session::HolderError),
    #[error(transparent)]
    Ping(#[from] ping::PingError),
    #[error(transparent)]
    Command(#[from] CommandError),
    #[error("cannot start the bot agent {program}: {source}")]
    BotAgent {
        program: PathBuf,
        source: std::io::Error,
    },
    #[error("cannot exec the restarted daemon {program}: {source}")]
    ExecDaemon {
        program: PathBuf,
        source: std::io::Error,
    },
}

impl CliError {
    fn exit_code(&self) -> u8 {
        match self {
            Self::Command(error) => error.exit_code(),
            Self::Runtime(_)
            | Self::Daemon(_)
            | Self::Holder(_)
            | Self::Ping(_)
            | Self::BotAgent { .. }
            | Self::ExecDaemon { .. } => 1,
        }
    }
}

fn main() -> ExitCode {
    let command = Cli::parse().command;
    match run(command) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("mango: {error}");
            ExitCode::from(error.exit_code())
        }
    }
}

fn run(command: Command) -> Result<(), CliError> {
    let runtime = runtime(&command).map_err(CliError::Runtime)?;
    match command {
        Command::Daemon(args) => {
            let outcome = runtime.block_on(daemon::run(args))?;
            runtime.shutdown_timeout(std::time::Duration::from_secs(2));
            match outcome {
                daemon::DaemonOutcome::Done => Ok(()),
                daemon::DaemonOutcome::ExecRestart { program, args } => {
                    use std::os::unix::process::CommandExt;
                    let source = std::process::Command::new(&program).args(&args).exec();
                    Err(CliError::ExecDaemon { program, source })
                }
            }
        }
        command => {
            runtime.block_on(async {
                match command {
                    Command::Daemon(_) => unreachable!("daemon command handled above"),
                    Command::Holder { dir } => mango_session::run_holder(&dir).await?,
                    Command::Ping(args) => ping::run(args).await?,
                    Command::Session(command) => session::run(command).await?,
                    Command::Bots(command) => bots::run(command).await?,
                    Command::App(command) => apps::run(command).await?,
                    Command::SpawnAgent(args) => session::spawn_agent(args).await?,
                    Command::Providers(args) => session::run_providers(args).await?,
                    Command::Status(args) => status::run(args).await?,
                    Command::Send(args) => send::run(args).await?,
                    Command::Report(args) => report::run(args).await?,
                    Command::Inbox(args) => inbox::run(args).await?,
                    Command::Read(args) => read::run(args).await?,
                    Command::Layout(command) => layout::run(command).await?,
                    Command::Secret(command) => secret::run(command).await?,
                    #[cfg(any(target_os = "linux", target_os = "macos"))]
                    Command::Browser(BrowserCommand::Open(args)) => browser::open(args).await?,
                    #[cfg(any(target_os = "linux", target_os = "macos"))]
                    Command::Computer(command) => computer::run(command).await?,
                    Command::Doctor(args) => doctor::run(args).await?,
                    Command::Update(args) => update::run(args).await?,
                    Command::Mcp => mcp::run().await?,
                    Command::BotTools => mcp::run_bot_tools().await?,
                    Command::BotAgent { program, args } => {
                        let source = mango_bots::exec_agent(&program, &args);
                        return Err(CliError::BotAgent { program, source });
                    }
                }
                Ok(())
            })?;
            drop(runtime);
            Ok(())
        }
    }
}

fn runtime(command: &Command) -> std::io::Result<Runtime> {
    let mut builder = match command {
        Command::Daemon(_) => Builder::new_multi_thread(),
        _ => Builder::new_current_thread(),
    };
    builder.enable_all().build()
}
