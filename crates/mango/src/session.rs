use std::path::PathBuf;
use std::time::{Duration, Instant};

use clap::{Args, Subcommand};
use mango_protocol::session::{
    AgentState, SessionId, SessionInfo, SessionRequest, SessionResponse,
};

use crate::command::{
    CommandError, connect, current_session, parse_session, print_json, session_request,
};

#[derive(Subcommand)]
pub enum SessionCommand {
    New {
        #[arg(long, value_parser = parse_session)]
        parent: Option<SessionId>,
        #[arg(long)]
        name: String,
        #[arg(long)]
        cwd: Option<PathBuf>,
        #[arg(last = true, required = true)]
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
    let deadline = Instant::now() + Duration::from_millis(1500);
    while Instant::now() < deadline {
        match session_request(&mut client, SessionRequest::Read { session, last: 20 }).await? {
            SessionResponse::Text(text) if !text.trim().is_empty() => break,
            SessionResponse::Text(_) => tokio::time::sleep(Duration::from_millis(50)).await,
            _ => return Err(CommandError::UnexpectedReply),
        }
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
        SessionResponse::Accepted => Ok(()),
        _ => Err(CommandError::UnexpectedReply),
    }
}

pub async fn run(command: SessionCommand) -> Result<(), CommandError> {
    match command {
        SessionCommand::New {
            parent,
            name,
            cwd,
            command,
        } => {
            println!("{}", create(parent, name, cwd, command).await?.id.0);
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
