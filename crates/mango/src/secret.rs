use std::os::unix::process::CommandExt;
use std::process::Command;

use clap::Subcommand;
use mango_client::Client;
use mango_vault::{EntrySummary, Password, VaultRequest, VaultResponse};

use mango_protocol::session::SessionId;

use crate::command::{
    CommandError, connect, current_session, own_session, print_json, vault_request,
};

#[derive(Subcommand)]
pub enum SecretCommand {
    Ls {
        #[arg(long)]
        json: bool,
    },
    Fill {
        name: String,
    },
    #[command(visible_alias = "delete")]
    Rm {
        #[arg(required = true)]
        names: Vec<String>,
    },
    Run {
        #[arg(long = "env", value_name = "VAR=NAME", value_parser = parse_binding, required = true)]
        bindings: Vec<Binding>,
        #[arg(last = true, required = true)]
        command: Vec<String>,
    },
}

#[derive(Clone)]
pub struct Binding {
    variable: String,
    entry: String,
}

pub fn parse_binding(value: &str) -> Result<Binding, String> {
    match value.split_once('=') {
        Some((variable, entry))
            if !variable.is_empty() && !entry.is_empty() && !variable.contains('\0') =>
        {
            Ok(Binding {
                variable: variable.to_owned(),
                entry: entry.to_owned(),
            })
        }
        _ => Err(format!("expected VAR=<entry name>, got {value:?}")),
    }
}

pub async fn run(command: SecretCommand) -> Result<(), CommandError> {
    match command {
        SecretCommand::Ls { json } => print_list(json).await,
        SecretCommand::Fill { name } => fill(name).await,
        SecretCommand::Rm { names } => remove_all(names).await,
        SecretCommand::Run { bindings, command } => run_with(bindings, command).await,
    }
}

pub async fn fill(name: String) -> Result<(), CommandError> {
    let request = VaultRequest::Fill {
        name,
        session: own_session()?,
    };
    match vault_request(&mut connect().await?, request).await? {
        VaultResponse::Filled => Ok(()),
        _ => Err(CommandError::UnexpectedReply),
    }
}

pub async fn list() -> Result<Vec<EntrySummary>, CommandError> {
    match vault_request(&mut connect().await?, VaultRequest::List).await? {
        VaultResponse::Entries(entries) => Ok(entries),
        _ => Err(CommandError::UnexpectedReply),
    }
}

async fn remove_all(names: Vec<String>) -> Result<(), CommandError> {
    let mut client = connect().await?;
    for name in names {
        match vault_request(&mut client, VaultRequest::Delete { name }).await? {
            VaultResponse::Deleted => {}
            _ => return Err(CommandError::UnexpectedReply),
        }
    }
    Ok(())
}

async fn print_list(json: bool) -> Result<(), CommandError> {
    let entries = list().await?;
    if json {
        return print_json(&entries);
    }
    for entry in &entries {
        println!("{}\t{}\t{}", entry.name, entry.user, entry.note);
    }
    Ok(())
}

async fn run_with(bindings: Vec<Binding>, command: Vec<String>) -> Result<(), CommandError> {
    let variables = reveal_all(bindings).await?;
    let (program, args) = command
        .split_first()
        .expect("clap requires at least one command word");
    let source = Command::new(program)
        .args(args)
        .envs(
            variables
                .iter()
                .map(|(variable, password)| (variable, password.expose())),
        )
        .exec();
    Err(CommandError::Exec {
        program: program.clone(),
        source,
    })
}

pub async fn reveal_all(bindings: Vec<Binding>) -> Result<Vec<(String, Password)>, CommandError> {
    let session = current_session()?;
    let mut client = connect().await?;
    let mut variables = Vec::with_capacity(bindings.len());
    for binding in bindings {
        let password = reveal(&mut client, binding.entry, session).await?;
        variables.push((binding.variable, password));
    }
    Ok(variables)
}

async fn reveal(
    client: &mut Client,
    name: String,
    session: Option<SessionId>,
) -> Result<Password, CommandError> {
    match vault_request(client, VaultRequest::Reveal { name, session }).await? {
        VaultResponse::Entry(entry) => Ok(entry.password),
        _ => Err(CommandError::UnexpectedReply),
    }
}
