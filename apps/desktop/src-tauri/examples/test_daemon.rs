#[path = "../src/test_daemon.rs"]
mod test_daemon;

use std::path::{Path, PathBuf};
use std::time::Duration;

use mango_client::Client;
use mango_daemon::{DaemonConfig, serve_until};
use mango_protocol::session::{AgentState, Session, SessionId, SessionRequest, SessionResponse};
use serde::Deserialize;
use test_daemon::{NoNetwork, serve_mismatch, session_services};
use tokio::runtime::Runtime;
use tokio::sync::mpsc;

const USAGE: &str = "usage: test_daemon holder <dir> | test_daemon --socket <path> --state <dir> [--seed <file>] [--mismatch]";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SeedSession {
    name: String,
    parent: Option<usize>,
    cwd: Option<String>,
    command: Vec<String>,
    state: Option<SeedState>,
    status_text: Option<String>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum SeedState {
    Working,
    Waiting,
    Done,
}

impl From<SeedState> for AgentState {
    fn from(state: SeedState) -> Self {
        match state {
            SeedState::Working => Self::Working,
            SeedState::Waiting => Self::Waiting,
            SeedState::Done => Self::Done,
        }
    }
}

struct Args {
    socket: PathBuf,
    state: PathBuf,
    seed: Option<PathBuf>,
    mismatch: bool,
}

fn parse_args(args: impl Iterator<Item = String>) -> Result<Args, String> {
    let mut socket = None;
    let mut state = None;
    let mut seed = None;
    let mut mismatch = false;
    let mut args = args;
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--socket" => socket = args.next().map(PathBuf::from),
            "--state" => state = args.next().map(PathBuf::from),
            "--seed" => seed = args.next().map(PathBuf::from),
            "--mismatch" => mismatch = true,
            other => return Err(format!("unknown argument {other}\n{USAGE}")),
        }
    }
    Ok(Args {
        socket: socket.ok_or(USAGE)?,
        state: state.ok_or(USAGE)?,
        seed,
        mismatch,
    })
}

async fn request(client: &mut Client, request: SessionRequest) -> Result<SessionResponse, String> {
    match client.request::<Session>(request).await {
        Ok(SessionResponse::Error(error)) => Err(format!("seed request failed: {error:?}")),
        Ok(response) => Ok(response),
        Err(error) => Err(error.to_string()),
    }
}

async fn seed(socket: PathBuf, file: PathBuf) -> Result<(), String> {
    let text = std::fs::read_to_string(&file).map_err(|error| error.to_string())?;
    let entries: Vec<SeedSession> =
        serde_json::from_str(&text).map_err(|error| error.to_string())?;
    let mut client = loop {
        match Client::connect_unix(&socket).await {
            Ok(client) => break client,
            Err(_) => tokio::time::sleep(Duration::from_millis(20)).await,
        }
    };
    let mut created: Vec<SessionId> = Vec::new();
    for entry in entries {
        let parent = match entry.parent {
            Some(index) => Some(*created.get(index).ok_or("seed parent must come earlier")?),
            None => None,
        };
        let create = SessionRequest::Create {
            parent,
            name: entry.name,
            cwd: entry.cwd,
            command: entry.command,
        };
        let SessionResponse::Created(info) = request(&mut client, create).await? else {
            return Err("seed create got an unexpected response".to_owned());
        };
        if let Some(state) = entry.state {
            let status = SessionRequest::Status {
                session: info.id,
                state: state.into(),
                text: entry.status_text,
            };
            request(&mut client, status).await?;
        }
        created.push(info.id);
    }
    println!("seeded");
    Ok(())
}

enum Control {
    Down,
    Up,
}

fn read_control(sender: mpsc::UnboundedSender<Control>) {
    for line in std::io::stdin().lines() {
        let Ok(line) = line else { return };
        let control = match line.trim() {
            "down" => Control::Down,
            "up" => Control::Up,
            _ => continue,
        };
        if sender.send(control).is_err() {
            return;
        }
    }
}

async fn until(
    controls: &mut mpsc::UnboundedReceiver<Control>,
    wanted: fn(&Control) -> bool,
) -> bool {
    while let Some(control) = controls.recv().await {
        if wanted(&control) {
            return true;
        }
    }
    false
}

fn serve(
    runtime: &Runtime,
    args: &Args,
    seed_file: Option<PathBuf>,
    controls: &mut mpsc::UnboundedReceiver<Control>,
) -> Result<(), String> {
    let holder = std::env::current_exe().map_err(|error| error.to_string())?;
    runtime.block_on(async {
        let (timeline, timeline_events) = mpsc::unbounded_channel();
        let (_browser_opened, browser_opened_events) = mpsc::unbounded_channel();
        let services = session_services(
            &args.state,
            &args.socket,
            holder,
            timeline,
            timeline_events,
            browser_opened_events,
        )
        .await?;
        if let Some(file) = seed_file {
            let socket = args.socket.clone();
            tokio::spawn(async move {
                if let Err(error) = seed(socket, file).await {
                    eprintln!("{error}");
                    std::process::exit(1);
                }
            });
        }
        let config = DaemonConfig {
            socket: args.socket.clone(),
            quic_port: None,
        };
        serve_until(config, NoNetwork, services, async {
            if !until(controls, |control| matches!(control, Control::Down)).await {
                std::future::pending::<()>().await;
            }
        })
        .await
        .map_err(|error| error.to_string())
    })
}

fn holder(dir: &Path) -> Result<(), String> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| error.to_string())?
        .block_on(mango_session::run_holder(dir))
        .map_err(|error| error.to_string())
}

fn main() -> Result<(), String> {
    let mut raw = std::env::args().skip(1).peekable();
    if raw.peek().map(String::as_str) == Some("holder") {
        let dir = raw.nth(1).ok_or(USAGE)?;
        return holder(Path::new(&dir));
    }
    let args = parse_args(raw)?;
    if args.mismatch {
        let runtime = Runtime::new().map_err(|error| error.to_string())?;
        return runtime
            .block_on(serve_mismatch(&args.socket))
            .map_err(|error| error.to_string());
    }
    let (sender, mut controls) = mpsc::unbounded_channel();
    std::thread::spawn(move || read_control(sender));
    let mut seed_file = args.seed.clone();
    loop {
        let runtime = Runtime::new().map_err(|error| error.to_string())?;
        serve(&runtime, &args, seed_file.take(), &mut controls)?;
        runtime.shutdown_timeout(Duration::from_secs(1));
        println!("down");
        let waiting = Runtime::new().map_err(|error| error.to_string())?;
        if !waiting.block_on(until(&mut controls, |control| {
            matches!(control, Control::Up)
        })) {
            return Ok(());
        }
    }
}
