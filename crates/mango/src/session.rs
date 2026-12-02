use std::path::PathBuf;
use std::time::{Duration, Instant};

use clap::{Args, Subcommand};
use mango_protocol::session::{
    AgentProviderInfo, AgentState, ProviderAuthStatus, SessionId, SessionInfo, SessionRequest,
    SessionResponse,
};

use crate::command::{
    CommandError, connect, current_session, parse_session, print_json, session_request,
};

#[derive(Args)]
pub struct ProvidersArgs {
    #[arg(long)]
    pub json: bool,
}

#[derive(Subcommand)]
pub enum SessionCommand {
    New {
        #[arg(long, value_parser = parse_session)]
        parent: Option<SessionId>,
        #[arg(long)]
        name: String,
        #[arg(long)]
        cwd: Option<PathBuf>,
        #[arg(long)]
        provider: Option<String>,
        #[arg(last = true)]
        command: Vec<String>,
    },
    Ls {
        #[arg(long)]
        json: bool,
    },
    Close {
        #[arg(long)]
        tree: bool,
        #[arg(value_parser = parse_session)]
        session: SessionId,
    },
    Rename {
        #[arg(value_parser = parse_session)]
        session: SessionId,
        name: String,
    },
}

#[derive(Args)]
pub struct SpawnAgentArgs {
    #[arg(long)]
    name: String,
    #[arg(long)]
    program: String,
    #[arg(long, visible_alias = "cwd")]
    dir: Option<PathBuf>,
    #[arg(long, value_parser = parse_session)]
    parent: Option<SessionId>,
    #[arg(long)]
    prompt: Option<String>,
    #[arg(long)]
    json: bool,
    #[arg(last = true)]
    args: Vec<String>,
}

pub async fn spawn_agent(args: SpawnAgentArgs) -> Result<(), CommandError> {
    if args.program.chars().any(char::is_control) {
        return Err(CommandError::Refused(
            "the program cannot contain control characters".to_owned(),
        ));
    }
    let program = args.program.trim();
    if program.is_empty() {
        return Err(CommandError::Refused("the program is empty".to_owned()));
    }
    let mut command = Vec::with_capacity(1 + args.args.len());
    command.push(program.to_owned());
    command.extend(args.args);
    let info = create(args.parent, args.name, args.dir, command).await?;
    if let Some(prompt) = args
        .prompt
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
    {
        deliver_initial_prompt(info.id, prompt).await?;
    }
    if args.json {
        return print_json(&info);
    }
    println!("{}", info.id.0);
    Ok(())
}

async fn deliver_initial_prompt(session: SessionId, prompt: &str) -> Result<(), CommandError> {
    let mut client = connect().await?;
    let mut last_screen = String::new();
    let mut stable_since: Option<Instant> = None;
    let first_output_deadline = Instant::now() + Duration::from_millis(1500);
    let ready_deadline = Instant::now() + Duration::from_millis(4000);
    let quiet = Duration::from_millis(400);
    loop {
        let text =
            match session_request(&mut client, SessionRequest::Read { session, last: 25 }).await? {
                SessionResponse::Text(text) => text,
                _ => return Err(CommandError::UnexpectedReply),
            };
        let now = Instant::now();
        if text.trim().is_empty() {
            if now >= first_output_deadline {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
            continue;
        }
        if text != last_screen {
            last_screen = text;
            stable_since = Some(now);
        }
        if stable_since.is_some_and(|since| now.duration_since(since) >= quiet)
            || now >= ready_deadline
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    if let Some(blocked) = mango_session::detect_interactive_prompt(&last_screen) {
        return Err(CommandError::Refused(format!(
            "session {} is blocked on an interactive {} prompt; initial prompt was not delivered.\nTerminal screen:\n{}",
            session.0,
            blocked.kind.label(),
            blocked.excerpt
        )));
    }
    let normalized = prompt.replace("\r\n", "\r").replace('\n', "\r");
    match session_request(
        &mut client,
        SessionRequest::Input {
            session,
            bytes: normalized.into_bytes(),
        },
    )
    .await?
    {
        SessionResponse::Accepted => {}
        _ => return Err(CommandError::UnexpectedReply),
    }
    tokio::time::sleep(Duration::from_millis(300)).await;
    match session_request(
        &mut client,
        SessionRequest::Input {
            session,
            bytes: b"\r".to_vec(),
        },
    )
    .await?
    {
        SessionResponse::Accepted => {}
        _ => return Err(CommandError::UnexpectedReply),
    }
    tokio::time::sleep(Duration::from_millis(250)).await;
    if let SessionResponse::Text(after) =
        session_request(&mut client, SessionRequest::Read { session, last: 25 }).await?
        && let Some(blocked) =
            mango_session::detect_interactive_prompt_excluding(&after, Some(prompt))
    {
        return Err(CommandError::Refused(format!(
            "session {} is blocked on an interactive {} prompt; initial prompt was intercepted.\nTerminal screen:\n{}",
            session.0,
            blocked.kind.label(),
            blocked.excerpt
        )));
    }
    Ok(())
}

pub async fn run_providers(args: ProvidersArgs) -> Result<(), CommandError> {
    let list = providers().await?;
    if args.json {
        return print_json(&list);
    }
    for provider in &list {
        println!("{}", provider_line(provider));
    }
    Ok(())
}

pub async fn run(command: SessionCommand) -> Result<(), CommandError> {
    match command {
        SessionCommand::New {
            parent,
            name,
            cwd,
            provider,
            command,
        } => {
            let resolved = resolve_new_command(provider.as_deref(), command).await?;
            println!("{}", create(parent, name, cwd, resolved).await?.id.0);
            Ok(())
        }
        SessionCommand::Ls { json } => print_list(json).await,
        SessionCommand::Close { tree, session } => {
            for session in close(session, tree).await? {
                println!("{}", session.0);
            }
            Ok(())
        }
        SessionCommand::Rename { session, name } => rename(session, name).await,
    }
}

async fn resolve_new_command(
    provider: Option<&str>,
    extra: Vec<String>,
) -> Result<Vec<String>, CommandError> {
    let Some(requested) = provider else {
        if extra.is_empty() {
            return Err(CommandError::Refused(
                "pass either --provider <id> or -- <command>...".to_owned(),
            ));
        }
        return Ok(extra);
    };
    let Some(canonical) = mango_session::providers::canonical_id(requested) else {
        let known = mango_session::providers::known_ids().join(", ");
        return Err(CommandError::Refused(format!(
            "unknown provider `{requested}`; available providers: {known}"
        )));
    };
    let detected = providers().await?;
    let Some(info) = detected.into_iter().find(|entry| entry.id == canonical) else {
        return Err(CommandError::Refused(format!(
            "provider `{canonical}` is not available"
        )));
    };
    if !info.installed {
        let hint = info
            .install_hint
            .map(|cmd| format!("; install with: {cmd}"))
            .unwrap_or_default();
        return Err(CommandError::Refused(format!(
            "provider `{}` ({}) is not installed{hint}",
            info.id, info.program
        )));
    }
    let mut command = info.default_command;
    command.extend(extra);
    Ok(command)
}

pub async fn providers() -> Result<Vec<AgentProviderInfo>, CommandError> {
    match session_request(&mut connect().await?, SessionRequest::Providers).await? {
        SessionResponse::Providers(list) => Ok(list),
        _ => Err(CommandError::UnexpectedReply),
    }
}

fn provider_line(provider: &AgentProviderInfo) -> String {
    let status = if provider.installed {
        "installed"
    } else {
        "missing"
    };
    let auth = match provider.auth_status {
        ProviderAuthStatus::SignedIn => "signed_in",
        ProviderAuthStatus::SignedOut => "signed_out",
        ProviderAuthStatus::Unknown => "unknown",
        ProviderAuthStatus::NotInstalled => "not_installed",
    };
    let path = provider.binary_path.as_deref().unwrap_or("-");
    format!(
        "{}\t{}\t{status}\t{auth}\t{path}",
        provider.id, provider.label
    )
}

pub async fn create(
    parent: Option<SessionId>,
    name: String,
    cwd: Option<PathBuf>,
    command: Vec<String>,
) -> Result<SessionInfo, CommandError> {
    let parent = match parent {
        Some(parent) => Some(parent),
        None => current_session()?,
    };
    let cwd = std::path::absolute(cwd.unwrap_or_else(|| PathBuf::from(".")))
        .map_err(CommandError::Directory)?;
    let request = SessionRequest::Create {
        parent,
        name,
        cwd: Some(cwd.display().to_string()),
        command,
    };
    let SessionResponse::Created(info) = session_request(&mut connect().await?, request).await?
    else {
        return Err(CommandError::UnexpectedReply);
    };
    Ok(info)
}

pub async fn list() -> Result<Vec<SessionInfo>, CommandError> {
    match session_request(&mut connect().await?, SessionRequest::List).await? {
        SessionResponse::Sessions(sessions) => Ok(sessions),
        _ => Err(CommandError::UnexpectedReply),
    }
}

async fn print_list(json: bool) -> Result<(), CommandError> {
    let sessions = list().await?;
    if json {
        return print_json(&sessions);
    }
    for session in &sessions {
        println!("{}", list_line(session));
    }
    Ok(())
}

fn list_line(session: &SessionInfo) -> String {
    let parent = session
        .parent
        .map_or_else(|| "-".to_owned(), |parent| parent.0.to_string());
    let state = session
        .status
        .as_ref()
        .map_or("-", |status| match status.state {
            AgentState::Working => "working",
            AgentState::Waiting => "waiting",
            AgentState::Done => "done",
        });
    format!("{}\t{parent}\t{state}\t{}", session.id.0, session.name)
}

pub async fn close(session: SessionId, tree: bool) -> Result<Vec<SessionId>, CommandError> {
    let request = SessionRequest::Close { session, tree };
    match session_request(&mut connect().await?, request).await? {
        SessionResponse::Closed(closed) => Ok(closed),
        _ => Err(CommandError::UnexpectedReply),
    }
}

pub async fn rename(session: SessionId, name: String) -> Result<(), CommandError> {
    let request = SessionRequest::Rename { session, name };
    match session_request(&mut connect().await?, request).await? {
        SessionResponse::Accepted => Ok(()),
        _ => Err(CommandError::UnexpectedReply),
    }
}
