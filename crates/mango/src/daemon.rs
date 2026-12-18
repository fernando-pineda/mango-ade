use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use clap::Args;
use mango_apps::{AppsService, BackendEnv};
use mango_bots::{
    BotsConfig, BotsService, DEFAULT_COMPACT_MIN_MESSAGES, Runners, read_compact_after,
    read_max_workers, read_side_reply_timeout, read_turn_idle_timeout,
};
use mango_bus::BusService;
use mango_daemon::{
    Callers, DaemonConfig, DaemonError, DuplicateFamily, Evidence, RestartSignal, Services,
};
use mango_design::DesignService;
use mango_files::FilesService;
use mango_host::{HostService, RunPath};
use mango_protocol::apps::{Apps, AppsRequest, AppsResponse};
use mango_protocol::session::{AgentState, SessionId, SessionKey, TimelineEvent};
use mango_protocol::widgets::WidgetsEvent;
use mango_push::{AgentNotification, PushService};
use mango_session::{HolderCommand, Lifecycle, SessionConfig, SessionService, SessionServiceError};
use mango_transport::{
    ConfigPathError, HostCredentialPaths, QUIC_PORT, SocketPathError, StateRootError, TailscaleCli,
    UnixError, default_config_path, default_socket_path, default_state_root, prepare_private_dir,
};
use mango_vault::VaultService;
use mango_voice::{DEFAULT_ENDPOINT, DaemonAgents, IDLE_TIMEOUT, VoiceConfig, VoiceService};
use mango_widgets::{Fetched, Resolver, WidgetsService};
use tokio::sync::{broadcast, mpsc};

use crate::bot_host::BotHost;
use crate::directory::SessionTree;
use crate::displays::{Displays, NoDisplay};
use crate::peers::PeerDirectory;
use crate::updater::{self, UpdateService};

#[derive(Args)]
pub struct DaemonArgs {
    #[arg(long)]
    local: bool,
}

#[derive(Debug)]
pub enum DaemonOutcome {
    Done,
    ExecRestart {
        program: PathBuf,
        args: Vec<OsString>,
    },
}

#[derive(Debug, thiserror::Error)]
pub enum DaemonCommandError {
    #[error(transparent)]
    SocketPath(#[from] SocketPathError),
    #[error(transparent)]
    StateRoot(#[from] StateRootError),
    #[error(transparent)]
    ConfigPath(#[from] ConfigPathError),
    #[error("cannot prepare {path}: {source}")]
    StateDir { path: PathBuf, source: io::Error },
    #[error("cannot locate the mango binary: {0}")]
    Executable(io::Error),
    #[error(transparent)]
    PrivateDir(#[from] UnixError),
    #[error(transparent)]
    Sessions(#[from] SessionServiceError),
    #[error(transparent)]
    Bus(#[from] mango_bus::OpenError),
    #[error(transparent)]
    Bots(#[from] mango_bots::OpenError),
    #[error(transparent)]
    Push(#[from] mango_push::OpenError),
    #[error(transparent)]
    Apps(#[from] mango_apps::OpenError),
    #[error(transparent)]
    Widgets(#[from] mango_widgets::OpenError),
    #[error(transparent)]
    Registry(#[from] DuplicateFamily),
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[error("cannot start the display service: {0}")]
    Display(#[from] mango_display::family::DisplayError),
    #[error(transparent)]
    Daemon(#[from] DaemonError),
}

pub async fn run(args: DaemonArgs) -> Result<DaemonOutcome, DaemonCommandError> {
    let original_args: Vec<OsString> = std::env::args_os().skip(1).collect();
    let socket = default_socket_path()?;
    let root = default_state_root()?;
    prepare_private_dir(&root)?;
    let program = updater::current_exe_canonical().map_err(DaemonCommandError::Executable)?;
    let mango_program = program.clone();
    let restart = RestartSignal::default();
    let config_file = default_config_path()?;
    let providers_file = config_file.with_file_name("providers.toml");
    let (lifecycle, lifecycle_events) = mpsc::unbounded_channel();
    let sessions = SessionService::start(SessionConfig {
        state_dir: root.join("session"),
        daemon_socket: socket.clone(),
        bin_dir: program.parent().map(Path::to_owned),
        login_shell: std::env::var_os("SHELL")
            .filter(|shell| !shell.is_empty())
            .map(PathBuf::from),
        holder: HolderCommand {
            program: program.clone(),
            args: vec![OsString::from("holder")],
        },
        config_file: config_file.clone(),
        lifecycle,
    })
    .await?;
    let files_dir = root.join("files");
    let files = FilesService::open(&files_dir).map_err(|source| DaemonCommandError::StateDir {
        path: files_dir,
        source,
    })?;
    let vault_dir = root.join("vault");
    let sessions_for_run = sessions.clone();
    let (timeline, timeline_events) = mpsc::unbounded_channel();
    tokio::spawn(record_timeline(sessions.clone(), timeline_events));
    let (browser_opened, browser_opened_events) = mpsc::unbounded_channel();
    tokio::spawn(notify_browser_opened(
        sessions.clone(),
        browser_opened_events,
    ));
    let push = PushService::open(&root.join("push"), &config_file)?;
    let widgets = WidgetsService::open_with(
        &root.join("widgets"),
        DaemonResolver {
            socket: socket.clone(),
            vault_dir: vault_dir.clone(),
        },
    )?;
    tokio::spawn(reload_widgets(widgets.subscribe(), push.clone()));
    let services = Services::new()
        .with(BusService::open(
            &root.join("bus"),
            SessionTree(sessions.clone()),
        )?)?
        .with(sessions.clone())?
        .with(files.clone())?
        .with(HostService::with_run_path(run_path(sessions_for_run)))?
        .with(push.clone())?
        .with(AppsService::open_with_env(
            &root.join("apps"),
            LoginEnv(sessions.clone()),
        )?)?
        .with(DesignService::open(&root.join("design")))?
        .with(widgets)?
        .with(VoiceService::new(
            VoiceConfig {
                state_dir: root.join("voice"),
                vault_dir: vault_dir.clone(),
                endpoint: DEFAULT_ENDPOINT.to_owned(),
                idle_timeout: IDLE_TIMEOUT,
            },
            Arc::new(DaemonAgents::new(socket.clone())),
        ))?;
    let (services, displays) = if args.local && !cfg!(target_os = "macos") {
        let services = services.with(VaultService::new(vault_dir.clone(), NoDisplay, timeline))?;
        (services, Displays::none())
    } else {
        Displays::start(
            services,
            vault_dir.clone(),
            root.join("display"),
            root.join("bots"),
            run_path(sessions.clone()),
            timeline,
            browser_opened,
        )
        .await?
    };
    let compact_after = std::env::var("MANGO_BOT_COMPACT_AFTER_MS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .map_or_else(|| read_compact_after(&config_file), Duration::from_millis);
    let turn_idle_timeout = std::env::var("MANGO_BOT_TURN_IDLE_TIMEOUT_MS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .map_or_else(
            || read_turn_idle_timeout(&config_file),
            Duration::from_millis,
        );
    let bots = BotsService::open(
        BotsConfig {
            state_dir: root.join("bots"),
            providers_file,
            mango_program,
            daemon_socket: socket.clone(),
            task_poll_interval: None,
            compact_after,
            compact_min_messages: DEFAULT_COMPACT_MIN_MESSAGES,
            turn_idle_timeout,
            side_reply_timeout: read_side_reply_timeout(&config_file),
            max_workers: read_max_workers(&config_file),
        },
        BotHost {
            sessions: sessions.clone(),
            displays: displays.clone(),
            vault_dir,
            peers: Arc::new(PeerDirectory::new(
                Arc::new(TailscaleCli),
                config_file,
                HostCredentialPaths::beside(&socket),
            )),
            push: push.clone(),
        },
    )?;
    let identities = Identities {
        displays: displays.clone(),
        sessions,
        bots: bots.runners(),
    };
    let bots_for_sessions = bots.clone();
    let services = services
        .with(bots)?
        .with(UpdateService::new(restart.clone(), program.clone()))?
        .identify_with(identities);
    tokio::spawn(follow_sessions(
        files,
        displays,
        push,
        bots_for_sessions,
        lifecycle_events,
    ));
    let config = DaemonConfig {
        socket,
        quic_port: (!args.local).then_some(QUIC_PORT),
    };
    let should_restart =
        mango_daemon::run_with_restart(config, TailscaleCli, services, restart).await?;
    if should_restart {
        Ok(DaemonOutcome::ExecRestart {
            program,
            args: original_args,
        })
    } else {
        Ok(DaemonOutcome::Done)
    }
}

struct LoginEnv(SessionService);

impl BackendEnv for LoginEnv {
    fn env(&self) -> std::pin::Pin<Box<dyn Future<Output = Vec<(String, String)>> + Send + '_>> {
        Box::pin(self.0.login_env())
    }
}

struct DaemonResolver {
    socket: PathBuf,
    vault_dir: PathBuf,
}

impl Resolver for DaemonResolver {
    fn app_backend<'a>(&'a self, slug: &'a str, method: &'a str, params: String) -> Fetched<'a> {
        Box::pin(async move {
            let mut client = mango_client::Client::connect_unix(&self.socket)
                .await
                .map_err(|error| error.to_string())?;
            match client
                .request::<Apps>(AppsRequest::BackendCall {
                    slug: slug.to_owned(),
                    method: method.to_owned(),
                    params,
                })
                .await
                .map_err(|error| error.to_string())?
            {
                AppsResponse::BackendResult(result) => Ok(result),
                AppsResponse::Error(error) => Err(error.to_string()),
                other => Err(format!("unexpected answer {other:?}")),
            }
        })
    }

    fn secret<'a>(&'a self, name: &'a str) -> Fetched<'a> {
        Box::pin(async move {
            mango_vault::read_password(&self.vault_dir, name)
                .await
                .map_err(|error| error.to_string())?
                .map(|password| password.expose().to_owned())
                .ok_or_else(|| format!("no vault entry named {name:?}"))
        })
    }
}

async fn reload_widgets(mut events: broadcast::Receiver<WidgetsEvent>, push: PushService) {
    loop {
        let slug = match events.recv().await {
            Ok(
                WidgetsEvent::Created(widget)
                | WidgetsEvent::Updated(widget)
                | WidgetsEvent::DataChanged(widget),
            ) => widget.slug,
            Ok(WidgetsEvent::Deleted { slug }) => slug,
            Ok(WidgetsEvent::Resync) | Err(broadcast::error::RecvError::Lagged(_)) => String::new(),
            Err(broadcast::error::RecvError::Closed) => break,
        };
        push.notify_widget_reload(&slug);
    }
}

fn run_path(sessions: SessionService) -> RunPath {
    Arc::new(move || {
        let sessions = sessions.clone();
        Box::pin(async move { sessions.session_path().await })
    })
}

async fn record_timeline(
    sessions: SessionService,
    mut events: mpsc::UnboundedReceiver<(SessionId, TimelineEvent)>,
) {
    while let Some((session, event)) = events.recv().await {
        sessions.record(session, event);
    }
}

async fn notify_browser_opened(
    sessions: SessionService,
    mut events: mpsc::UnboundedReceiver<SessionId>,
) {
    while let Some(session) = events.recv().await {
        sessions.notify_browser_opened(session);
    }
}

struct Identities {
    displays: Displays,
    sessions: SessionService,
    bots: Runners,
}

impl Callers for Identities {
    fn examine(&self, pid: u32) -> Evidence {
        match self.sessions.examine(pid) {
            Evidence::Session(session) => Evidence::Session(session),
            unproven => self
                .bots
                .examine(pid)
                .or_else(|| self.displays.running(pid))
                .unwrap_or(unproven),
        }
    }

    fn session_with_key(&self, key: &SessionKey) -> Option<SessionId> {
        self.sessions.session_with_key(key)
    }
}

async fn follow_sessions(
    files: FilesService,
    displays: Displays,
    push: PushService,
    bots: BotsService<BotHost>,
    mut lifecycle: mpsc::UnboundedReceiver<Lifecycle>,
) {
    while let Some(event) = lifecycle.recv().await {
        match event {
            Lifecycle::AgentCreated(session) => displays.start_agent(session).await,
            Lifecycle::StatusChanged(change) => {
                if change.status.state == AgentState::Waiting {
                    let bots = bots.clone();
                    let session = change.session;
                    let name = change.name.clone();
                    let cwd = change.cwd.clone();
                    let text = change.status.text.clone();
                    tokio::spawn(async move {
                        bots.notify_agent_waiting(session, &name, &cwd, text.as_deref())
                            .await;
                    });
                }
                push.notify_agent(AgentNotification {
                    session: change.session,
                    parent: change.parent,
                    name: change.name,
                    cwd: change.cwd,
                    status: change.status,
                    mobile_viewing: change.mobile_viewing,
                });
            }
            Lifecycle::Ended(session) => {
                if let Err(error) = files.remove_pastes(session).await {
                    eprintln!("cannot remove the pastes of session {}: {error}", session.0);
                }
                displays.close(session).await;
            }
        }
    }
}
