use std::ffi::OsString;
use std::io::Write;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::process::{ExitCode, Stdio};
use std::time::Duration;

use mango_client::Client;
use mango_daemon::{Callers, DaemonConfig, Evidence, Services};
use mango_protocol::session::{
    Session, SessionEvent, SessionId, SessionKey, SessionRequest, SessionResponse,
};
use mango_session::{HolderCommand, Lifecycle, SessionConfig, SessionService, run_holder};
use mango_transport::{IdentityError, IdentitySource, LocalNode, UserId};
use tokio::io::{AsyncBufReadExt, BufReader};

const GATE_POLL: Duration = Duration::from_millis(20);
const LIFECYCLE_LOG: &str = "lifecycle.log";

struct NoNetwork;

impl IdentitySource for NoNetwork {
    async fn local(&self) -> Result<LocalNode, IdentityError> {
        Err(IdentityError::NotRunning(
            "test daemon has no network".to_owned(),
        ))
    }

    async fn whois(&self, _peer: SocketAddr) -> Result<Option<UserId>, IdentityError> {
        Ok(None)
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let outcome = match args.as_slice() {
        ["holder", dir] => run_holder(Path::new(dir)).await.map_err(|error| error.to_string()),
        ["gated-holder", gate, dir] => gated_holder(Path::new(gate), dir).await,
        ["daemon", state, socket] => daemon(Path::new(state), Path::new(socket), None).await,
        ["daemon", state, socket, display] => match display.parse() {
            Ok(display) => {
                daemon(Path::new(state), Path::new(socket), Some(SessionId(display))).await
            }
            Err(error) => Err(format!("display session: {error}")),
        },
        ["call", socket, request] => call(Path::new(socket), request).await,
        ["attach", socket, session, cols, rows, millis] => {
            attach(Path::new(socket), session, cols, rows, millis).await
        }
        _ => Err("usage: holder <dir> | gated-holder <gate> <dir> | daemon <state> <socket> [<display session>] | call <socket> <json> | attach <socket> <id> <cols> <rows> <ms>".to_owned()),
    };
    match outcome {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

async fn log_lifecycle(path: PathBuf, mut events: tokio::sync::mpsc::UnboundedReceiver<Lifecycle>) {
    while let Some(event) = events.recv().await {
        let line = match event {
            Lifecycle::AgentCreated(session) => format!("created {}\n", session.0),
            Lifecycle::StatusChanged(_) => continue,
            Lifecycle::Ended(session) => format!("ended {}\n", session.0),
        };
        let written = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
            .and_then(|mut log| log.write_all(line.as_bytes()));
        if let Err(error) = written {
            eprintln!("cannot write {}: {error}", path.display());
        }
    }
}

struct Identities {
    sessions: SessionService,
    display: Option<SessionId>,
}

impl Callers for Identities {
    fn examine(&self, pid: u32) -> Evidence {
        match (self.sessions.examine(pid), self.display) {
            (Evidence::Session(session), _) | (_, Some(session)) => Evidence::Session(session),
            (unproven, None) => unproven,
        }
    }

    fn session_with_key(&self, key: &SessionKey) -> Option<SessionId> {
        self.sessions.session_with_key(key)
    }
}

async fn daemon(state: &Path, socket: &Path, display: Option<SessionId>) -> Result<(), String> {
    let program = std::env::current_exe().map_err(|error| error.to_string())?;
    let args = match std::env::var_os("MANGO_TEST_READY_GATE") {
        Some(gate) => vec![OsString::from("gated-holder"), gate],
        None => vec![OsString::from("holder")],
    };
    let (lifecycle, events) = tokio::sync::mpsc::unbounded_channel();
    let service = SessionService::start(SessionConfig {
        state_dir: state.to_owned(),
        daemon_socket: socket.to_owned(),
        holder: HolderCommand { program, args },
        bin_dir: None,
        login_shell: None,
        config_file: state.join("config.toml"),
        lifecycle,
    })
    .await
    .map_err(|error| error.to_string())?;
    tokio::spawn(log_lifecycle(state.join(LIFECYCLE_LOG), events));
    let services = Services::new()
        .with(service.clone())
        .map_err(|error| error.to_string())?
        .identify_with(Identities {
            sessions: service,
            display,
        });
    let config = DaemonConfig {
        socket: PathBuf::from(socket),
        quic_port: None,
    };
    mango_daemon::run(config, NoNetwork, services)
        .await
        .map_err(|error| error.to_string())
}

async fn gated_holder(gate: &Path, dir: &str) -> Result<(), String> {
    let program = std::env::current_exe().map_err(|error| error.to_string())?;
    let mut holder = tokio::process::Command::new(program)
        .args(["holder", dir])
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|error| error.to_string())?;
    let stdout = holder
        .stdout
        .take()
        .ok_or_else(|| "holder stdout is not piped".to_owned())?;
    let mut ready = String::new();
    BufReader::new(stdout)
        .read_line(&mut ready)
        .await
        .map_err(|error| error.to_string())?;
    while !gate.exists() {
        tokio::time::sleep(GATE_POLL).await;
    }
    print!("{ready}");
    Ok(())
}

async fn call(socket: &Path, request: &str) -> Result<(), String> {
    let request: SessionRequest =
        serde_json::from_str(request).map_err(|error| error.to_string())?;
    let key = std::env::var(SessionKey::VARIABLE).ok().map(SessionKey);
    let mut client = Client::connect_unix_as(socket, key)
        .await
        .map_err(|error| error.to_string())?;
    let response = client
        .request::<Session>(request)
        .await
        .map_err(|error| error.to_string())?;
    let json = serde_json::to_string(&response).map_err(|error| error.to_string())?;
    println!("{json}");
    Ok(())
}

async fn attach(
    socket: &Path,
    session: &str,
    cols: &str,
    rows: &str,
    millis: &str,
) -> Result<(), String> {
    let parse_error = |error: std::num::ParseIntError| error.to_string();
    let request = SessionRequest::Attach {
        session: SessionId(session.parse().map_err(parse_error)?),
        cols: cols.parse().map_err(parse_error)?,
        rows: rows.parse().map_err(parse_error)?,
        mobile: false,
    };
    let duration = Duration::from_millis(millis.parse().map_err(parse_error)?);
    let mut client = Client::connect_unix(socket)
        .await
        .map_err(|error| error.to_string())?;
    let (response, mut events) = client
        .request_stream::<Session>(request)
        .await
        .map_err(|error| error.to_string())?;
    let SessionResponse::Attached(snapshot) = response else {
        return Err(format!("attach failed: {response:?}"));
    };
    let mut stdout = std::io::stdout().lock();
    stdout
        .write_all(&snapshot.screen)
        .map_err(|error| error.to_string())?;
    let deadline = tokio::time::sleep(duration);
    tokio::pin!(deadline);
    loop {
        tokio::select! {
            () = &mut deadline => return stdout.flush().map_err(|error| error.to_string()),
            event = events.next() => match event {
                Some(Ok(SessionEvent::Output { bytes, .. })) => {
                    stdout.write_all(&bytes).map_err(|error| error.to_string())?;
                }
                Some(Ok(other)) => {
                    eprintln!("{other:?}");
                    return stdout.flush().map_err(|error| error.to_string());
                }
                Some(Err(error)) => return Err(error.to_string()),
                None => return Err("daemon closed the channel".to_owned()),
            },
        }
    }
}
