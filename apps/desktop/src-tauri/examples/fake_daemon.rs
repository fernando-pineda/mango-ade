#[path = "../src/fake_daemon.rs"]
mod fake_daemon;

use std::path::PathBuf;
use std::time::Duration;

use fake_daemon::{FakeSessions, NoNetwork, serve_mismatch};

use mango_daemon::{DaemonConfig, Services, serve_until};
use mango_protocol::session::{AgentState, SessionId};
use serde::Deserialize;
use tokio::runtime::Runtime;
use tokio::sync::mpsc;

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
    seed: Option<PathBuf>,
    mismatch: bool,
}

fn parse_args() -> Result<Args, String> {
    let mut socket = None;
    let mut seed = None;
    let mut mismatch = false;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--socket" => socket = args.next().map(PathBuf::from),
            "--seed" => seed = args.next().map(PathBuf::from),
            "--mismatch" => mismatch = true,
            other => return Err(format!("unknown argument {other}")),
        }
    }
    let socket = socket.ok_or("usage: fake_daemon --socket <path> [--seed <file>] [--mismatch]")?;
    Ok(Args {
        socket,
        seed,
        mismatch,
    })
}

fn seed(sessions: &FakeSessions, file: &PathBuf) -> Result<(), String> {
    let text = std::fs::read_to_string(file).map_err(|error| error.to_string())?;
    let entries: Vec<SeedSession> =
        serde_json::from_str(&text).map_err(|error| error.to_string())?;
    let mut created: Vec<SessionId> = Vec::new();
    for entry in entries {
        let parent = match entry.parent {
            Some(index) => Some(*created.get(index).ok_or("seed parent must come earlier")?),
            None => None,
        };
        let info = sessions.create(parent, entry.name, entry.cwd, entry.command);
        if let Some(state) = entry.state {
            sessions.set_status(info.id, state.into(), entry.status_text);
        }
        created.push(info.id);
    }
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
    sessions: &FakeSessions,
    controls: &mut mpsc::UnboundedReceiver<Control>,
) -> Result<(), String> {
    let services = Services::new()
        .with(sessions.clone())
        .map_err(|error| error.to_string())?;
    let config = DaemonConfig {
        socket: args.socket.clone(),
        quic_port: 0,
    };
    runtime
        .block_on(serve_until(config, NoNetwork, services, async {
            if !until(controls, |control| matches!(control, Control::Down)).await {
                std::future::pending::<()>().await;
            }
        }))
        .map_err(|error| error.to_string())
}

fn main() -> Result<(), String> {
    let args = parse_args()?;
    if args.mismatch {
        let runtime = Runtime::new().map_err(|error| error.to_string())?;
        return runtime
            .block_on(serve_mismatch(&args.socket))
            .map_err(|error| error.to_string());
    }
    let sessions = FakeSessions::default();
    if let Some(file) = &args.seed {
        seed(&sessions, file)?;
    }
    let (sender, mut controls) = mpsc::unbounded_channel();
    std::thread::spawn(move || read_control(sender));
    loop {
        let runtime = Runtime::new().map_err(|error| error.to_string())?;
        serve(&runtime, &args, &sessions, &mut controls)?;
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
