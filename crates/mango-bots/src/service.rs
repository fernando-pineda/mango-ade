use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{DirBuilder, OpenOptions, Permissions};
use std::future::Future;
use std::io::{self, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use chrono::Local;
use mango_daemon::{BOT_TOOLS_ONLY, Caller, EventSink, Service, random_hex};
use mango_protocol::bots::{
    Action, BlockingPrompt, Bot, BotId, BotSpec, Bots, BotsError, BotsRequest, BotsResponse,
    ComposioConnectionState, Computer, DiscoveredMcp, Key, KeysSent, ListedBot, MAX_SENT_KEYS,
    Outcome, PeerBot, PromptKind, Provider, ProviderStatus, Schedule, ScheduledTask,
    ScheduledTaskSpec, TaskRunStatus,
};
use mango_protocol::session::{OwnedSession, SessionId, SessionInfo};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::time::Instant;

use crate::address::public_web_address;
use crate::composio::{self, COMPOSIO_VAULT_ENTRY, ComposioClient};
use crate::context;
use crate::knowledge;
use crate::local_mcp::{self, LocalServer};
use crate::peers::{format_peer_bots, resolve_target};
use crate::profiles::Spawn;
use crate::providers::{self, ProviderSpec};
use crate::schedule::{self, Due};
use crate::store::{BotComposioBinding, Store};
use crate::web_search;

const DATABASE: &str = "bots.sqlite3";
pub const DEFAULT_MAX_WORKERS: usize = 8;
const LOCAL_MCP_PROBE_TTL: Duration = Duration::from_secs(60);
const HISTORY: u32 = 100;
const MAX_TEXT_BYTES: usize = 256 * 1024;
const MAX_READ_LINES: u32 = 500;
const WAIT_LINES: u32 = 80;
const MAX_WAIT_SECONDS: u32 = 300;
const WAIT_QUIET: Duration = Duration::from_secs(5);
const WAIT_POLL: Duration = Duration::from_secs(1);
const DEFAULT_TASK_POLL: Duration = Duration::from_secs(15);
const INITIAL_PROMPT_WINDOW: Duration = Duration::from_secs(12);
const INITIAL_PROMPT_DELAYS_MS: &[u64] = &[100, 150, 250, 400, 500];
const DELIVERY_RETRY: Duration = Duration::from_secs(3);
const DELIVERY_WINDOW: Duration = Duration::from_secs(15 * 60);
const MAX_TASK_PROMPT_BYTES: usize = 64 * 1024;
const MAX_TASK_OUTPUT_BYTES: usize = 4096;
const MAX_TASKS_PER_BOT: usize = 50;
const TASK_GRACE: Duration = Duration::from_secs(60);
const WAITING_ALERT_DEDUP: Duration = Duration::from_secs(30);
const WAITING_ALERT_READ_LINES: u32 = 25;
const INHERITED_ENV: [&str; 11] = [
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TMPDIR",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_CACHE_HOME",
];

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NewWorker {
    pub name: String,
    pub cwd: Option<String>,
    pub command: Vec<String>,
    pub gh_user: Option<String>,
    pub vars: Vec<(String, String)>,
    pub vault: Vec<(String, String)>,
}

fn prompt_report(agent: SessionId, prompt: Option<&BlockingPrompt>) -> String {
    json!({
        "agent": agent.0,
        "blocked": prompt.is_some(),
        "prompt": prompt,
    })
    .to_string()
}

pub trait Host: Send + Sync + 'static {
    fn agents(&self) -> impl Future<Output = Result<Vec<OwnedSession>, String>> + Send;
    fn create_agent(
        &self,
        bot: BotId,
        worker: NewWorker,
    ) -> impl Future<Output = Result<SessionInfo, String>> + Send;
    fn prompt(
        &self,
        agent: SessionId,
        text: &str,
    ) -> impl Future<Output = Result<(), String>> + Send;
    fn read(
        &self,
        agent: SessionId,
        lines: u32,
    ) -> impl Future<Output = Result<String, String>> + Send;
    fn close_agent(
        &self,
        agent: SessionId,
        tree: bool,
    ) -> impl Future<Output = Result<Vec<SessionId>, String>> + Send;
    fn rename_agent(
        &self,
        agent: SessionId,
        name: &str,
    ) -> impl Future<Output = Result<(), String>> + Send {
        let _ = (agent, name);
        async { Err("renaming workers is not supported by this host".to_owned()) }
    }
    fn agent_prompt(
        &self,
        agent: SessionId,
    ) -> impl Future<Output = Result<Option<BlockingPrompt>, String>> + Send {
        let _ = agent;
        async { Err("reading worker prompts is not supported by this host".to_owned()) }
    }
    fn send_keys(
        &self,
        agent: SessionId,
        keys: &[Key],
        may_answer: &[PromptKind],
    ) -> impl Future<Output = Result<KeysSent, String>> + Send {
        let _ = (agent, keys, may_answer);
        async { Err("sending keys to workers is not supported by this host".to_owned()) }
    }
    fn accept_trust(
        &self,
        agent: SessionId,
    ) -> impl Future<Output = Result<Option<BlockingPrompt>, String>> + Send {
        let _ = agent;
        async { Ok(None) }
    }
    fn default_agent_cwd(&self) -> impl Future<Output = Option<PathBuf>> + Send {
        async { None }
    }
    fn browse(&self, bot: BotId, url: &str) -> impl Future<Output = Result<(), String>> + Send;
    fn screenshot(&self, bot: BotId) -> impl Future<Output = Result<Vec<u8>, String>> + Send;
    fn open_screen(
        &self,
        bot: BotId,
    ) -> impl Future<Output = Result<Option<Vec<u8>>, String>> + Send;
    fn computer(
        &self,
        bot: BotId,
        action: Computer,
    ) -> impl Future<Output = Result<(), String>> + Send;
    fn close_display(&self, bot: BotId) -> impl Future<Output = ()> + Send;
    fn password(&self, entry: &str) -> impl Future<Output = Result<Option<String>, String>> + Send;
    fn login_env(&self) -> impl Future<Output = Vec<(String, String)>> + Send;
    fn read_login_env_again(&self) -> impl Future<Output = Vec<(String, String)>> + Send;
    fn place_name(&self) -> impl Future<Output = String> + Send {
        async { "local".to_owned() }
    }
    fn peer_bots(&self) -> impl Future<Output = Vec<PeerBot>> + Send {
        async { Vec::new() }
    }
    fn send_peer_bot_message(
        &self,
        place: &str,
        bot: BotId,
        from_place: &str,
        from_bot: BotId,
        from_name: &str,
        message: &str,
    ) -> impl Future<Output = Result<(), String>> + Send {
        let _ = (place, bot, from_place, from_bot, from_name, message);
        async { Err("cross-machine bot messaging is not configured".to_owned()) }
    }
}

pub struct BotsConfig {
    pub state_dir: PathBuf,
    pub providers_file: PathBuf,
    pub mango_program: PathBuf,
    pub daemon_socket: PathBuf,
    pub composio_base_url: Option<String>,
    pub mcp_home: Option<PathBuf>,
    pub task_poll_interval: Option<Duration>,
    pub max_workers: usize,
    pub tool_names: Vec<String>,
}

#[derive(Default, Deserialize)]
struct BotsFile {
    bots: Option<BotsSection>,
}

#[derive(Default, Deserialize)]
struct BotsSection {
    max_workers: Option<usize>,
}

pub fn read_max_workers(config_path: &Path) -> usize {
    std::fs::read_to_string(config_path)
        .ok()
        .and_then(|text| toml::from_str::<BotsFile>(&text).ok())
        .and_then(|file| file.bots)
        .and_then(|section| section.max_workers)
        .unwrap_or(DEFAULT_MAX_WORKERS)
}

#[derive(Debug, thiserror::Error)]
pub enum OpenError {
    #[error("cannot create the bots state directory {path}: {source}")]
    Io { path: PathBuf, source: io::Error },
    #[error("cannot open the bots database: {0}")]
    Storage(#[from] rusqlite::Error),
}

pub struct BotsService<H> {
    shared: Arc<Shared<H>>,
}

impl<H> Clone for BotsService<H> {
    fn clone(&self) -> Self {
        Self {
            shared: self.shared.clone(),
        }
    }
}

struct Shared<H> {
    config: BotsConfig,
    host: H,
    store: Store,
    composio: ComposioClient,
    live: Mutex<Live>,
    spawning: Mutex<HashMap<BotId, Arc<tokio::sync::Mutex<()>>>>,
    local_probes: Mutex<HashMap<LocalMcpKey, LocalMcpProbe>>,
    task_poll: Duration,
}

type LocalMcpKey = (BotId, String, String);
type LocalMcpProbe = (Instant, Result<u32, String>);

#[derive(Default)]
struct Live {
    deliveries: HashMap<BotId, VecDeque<Delivery>>,
    delivering: HashSet<BotId>,
    in_flight: HashMap<BotId, u64>,
    waiting_alerts: HashMap<(BotId, SessionId), (String, Instant)>,
}

struct Delivery {
    text: String,
    task: Option<ScheduledTask>,
}

enum Enqueued {
    Queued,
    Already,
}

impl<H: Host> BotsService<H> {
    pub fn open(config: BotsConfig, host: H) -> Result<Self, OpenError> {
        private_dir(&config.state_dir).map_err(|source| OpenError::Io {
            path: config.state_dir.clone(),
            source,
        })?;
        let store = Store::open(&config.state_dir.join(DATABASE))?;
        store.fail_unfinished_tasks()?;
        let composio = ComposioClient::new(config.composio_base_url.clone());
        let poll_interval = config.task_poll_interval.unwrap_or(DEFAULT_TASK_POLL);
        let shared = Arc::new(Shared {
            config,
            host,
            store,
            composio,
            live: Mutex::new(Live::default()),
            spawning: Mutex::new(HashMap::new()),
            local_probes: Mutex::new(HashMap::new()),
            task_poll: poll_interval,
        });
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(run_task_scheduler(Arc::downgrade(&shared), poll_interval));
        }
        Ok(Self { shared })
    }

    pub async fn notify_agent_waiting(
        &self,
        session: SessionId,
        name: &str,
        cwd: &str,
        text: Option<&str>,
    ) {
        self.shared
            .clone()
            .notify_agent_waiting(session, name, cwd, text)
            .await;
    }

    pub fn bot_with_terminal(&self, session: SessionId) -> Option<BotId> {
        self.shared.store.bot_with_terminal(session).ok().flatten()
    }
}

impl<H: Host> Service for BotsService<H> {
    type Family = Bots;

    fn authorize(&self, caller: Caller, request: &BotsRequest) -> Result<(), String> {
        match (caller, request) {
            (Caller::Owner, _) => Ok(()),
            (Caller::Bot(_), _) => Err(BOT_TOOLS_ONLY.to_owned()),
            (Caller::Session(session), BotsRequest::Act(_)) => {
                match self.shared.store.bot_with_terminal(session) {
                    Ok(Some(_)) => Ok(()),
                    Ok(None) => Err(BOT_TOOLS_ONLY.to_owned()),
                    Err(error) => Err(describe(&error)),
                }
            }
            (Caller::Session(caller_session), BotsRequest::Report { session, .. })
                if *session == caller_session =>
            {
                Ok(())
            }
            (Caller::Session(caller_session), BotsRequest::Report { .. }) => Err(format!(
                "session {} may report only as itself",
                caller_session.0
            )),
            (Caller::Session(_), _) => Err("only the owner may manage or talk to bots".to_owned()),
        }
    }

    async fn handle(&self, request: BotsRequest, events: EventSink<Bots>) -> BotsResponse {
        self.handle_as(Caller::Owner, request, events).await
    }

    async fn handle_as(
        &self,
        caller: Caller,
        request: BotsRequest,
        _events: EventSink<Bots>,
    ) -> BotsResponse {
        let shared = &self.shared;
        let outcome = match request {
            BotsRequest::List => shared.store.bots().map(|bots| shared.listed(bots)),
            BotsRequest::Providers => Ok(BotsResponse::Providers(shared.providers().await)),
            BotsRequest::Create(spec) => shared.create(spec),
            BotsRequest::Update { bot, spec } => shared.update(bot, spec).await,
            BotsRequest::Delete(bot) => shared.delete(bot).await,
            BotsRequest::Terminal(bot) => shared.terminal(bot).await.map(BotsResponse::Terminal),
            BotsRequest::Refresh(bot) => shared.restart(bot).await.map(BotsResponse::Terminal),
            BotsRequest::CreateWorker {
                bot,
                name,
                cwd,
                command,
            } => {
                shared
                    .create_worker(
                        bot,
                        NewWorker {
                            name,
                            cwd,
                            command,
                            ..NewWorker::default()
                        },
                    )
                    .await
            }
            BotsRequest::History(bot) => shared.history(bot),
            BotsRequest::Memory(bot) => shared.memory(bot),
            BotsRequest::SetMemory { bot, memory } => shared.set_memory(bot, &memory),
            BotsRequest::Screen(bot) => shared.screen(bot).await,
            BotsRequest::Act(action) => shared.clone().act(caller, action).await,
            BotsRequest::SetProviderEnabled { provider, enabled } => {
                shared.set_provider_enabled(&provider, enabled).await
            }
            BotsRequest::CheckProviders => Ok(shared.check_providers().await),
            BotsRequest::ComposioStatus(bot) => shared.composio_status(bot).await,
            BotsRequest::ComposioConnect { bot, toolkit } => {
                shared.composio_connect(bot, &toolkit).await
            }
            BotsRequest::ComposioActions { bot, toolkit } => {
                shared.composio_actions(bot, &toolkit).await
            }
            BotsRequest::ListTasks(bot) => shared.list_tasks(bot),
            BotsRequest::CreateTask { bot, spec } => {
                shared.create_task(bot, spec).map(BotsResponse::Task)
            }
            BotsRequest::UpdateTask { bot, task, spec } => {
                shared.update_task(bot, task, spec).map(BotsResponse::Task)
            }
            BotsRequest::DeleteTask { bot, task } => shared.delete_task(bot, task),
            BotsRequest::RunTask { bot, task } => {
                shared.clone().run_task(bot, task).map(BotsResponse::Task)
            }
            BotsRequest::Report {
                bot,
                session,
                message,
            } => shared.clone().report(bot, session, &message).await,
            BotsRequest::ComposioDisconnect { bot, toolkit } => {
                shared.composio_disconnect(bot, &toolkit).await
            }
            BotsRequest::LocalMcpSet {
                bot,
                name,
                path,
                enabled,
            } => shared.local_mcp_set(bot, &name, &path, enabled).await,
            BotsRequest::ListPeers => shared.list_peers().await,
            BotsRequest::ReceivePeerMessage {
                bot,
                from_place,
                from_bot,
                from_name,
                message,
            } => shared
                .clone()
                .receive_peer_message(bot, from_place, from_bot, from_name, &message),
            BotsRequest::MessagePeerBot {
                target,
                from_place,
                from_bot,
                from_name,
                message,
            } => {
                shared
                    .clone()
                    .message_peer_bot(&target, from_place, from_bot, from_name, &message)
                    .await
            }
        };
        outcome.unwrap_or_else(BotsResponse::Error)
    }
}

impl<H: Host> Shared<H> {
    fn live(&self) -> MutexGuard<'_, Live> {
        lock(&self.live)
    }

    async fn providers(&self) -> Vec<Provider> {
        let env = self.inherited_env().await;
        let listed = providers::load(&self.config.providers_file)
            .into_iter()
            .map(|spec| async {
                let status = self.status(&spec, &env).await;
                let efforts = if status == ProviderStatus::Ready {
                    spec.profile.efforts()
                } else {
                    Vec::new()
                };
                Provider {
                    status,
                    id: spec.id,
                    label: spec.label,
                    efforts,
                }
            });
        futures_util::future::join_all(listed).await
    }

    async fn check_providers(&self) -> BotsResponse {
        self.host.read_login_env_again().await;
        BotsResponse::Providers(self.providers().await)
    }

    async fn set_provider_enabled(
        &self,
        provider: &str,
        enabled: bool,
    ) -> Result<BotsResponse, BotsError> {
        if !providers::load(&self.config.providers_file)
            .iter()
            .any(|spec| spec.id == provider)
        {
            return Err(BotsError::UnknownProvider(provider.to_owned()));
        }
        providers::set_enabled(&self.config.providers_file, provider, enabled)
            .map_err(BotsError::Storage)?;
        if !enabled {
            for bot in self.store.bots()? {
                if bot.spec.provider == provider {
                    self.close_terminal(bot.id).await?;
                }
            }
        }
        Ok(BotsResponse::Providers(self.providers().await))
    }

    async fn inherited_env(&self) -> Vec<(String, String)> {
        let login = self.host.login_env().await;
        INHERITED_ENV
            .iter()
            .filter_map(|name| {
                let value = login
                    .iter()
                    .find_map(|(key, value)| (key == name).then(|| value.clone()))
                    .or_else(|| std::env::var(name).ok())?;
                Some(((*name).to_owned(), value))
            })
            .collect()
    }

    async fn status(&self, spec: &ProviderSpec, env: &[(String, String)]) -> ProviderStatus {
        if !spec.enabled {
            return ProviderStatus::TurnedOff;
        }
        if spec.program(path_of(env)).is_none() {
            return ProviderStatus::NotFound {
                command: spec.command.clone(),
                install: spec.install.clone(),
            };
        }
        for entry in spec.vault_env.values() {
            match self.host.password(entry).await {
                Ok(Some(_)) => {}
                Ok(None) => {
                    return ProviderStatus::NeedsVaultEntry {
                        entry: entry.clone(),
                    };
                }
                Err(error) => return ProviderStatus::VaultUnreadable(error),
            }
        }
        ProviderStatus::Ready
    }

    async fn usable_provider(&self, id: &str) -> Result<ProviderSpec, BotsError> {
        let spec = providers::load(&self.config.providers_file)
            .into_iter()
            .find(|spec| spec.id == id)
            .ok_or_else(|| BotsError::UnknownProvider(id.to_owned()))?;
        let env = self.inherited_env().await;
        let status = self.status(&spec, &env).await;
        if status != ProviderStatus::Ready {
            return Err(BotsError::Unusable {
                provider: id.to_owned(),
                reason: unusable_reason(&status),
            });
        }
        Ok(spec)
    }

    fn bot_lock(&self, bot: BotId) -> Arc<tokio::sync::Mutex<()>> {
        lock(&self.spawning).entry(bot).or_default().clone()
    }

    async fn terminal(&self, bot: BotId) -> Result<SessionInfo, BotsError> {
        let bot_lock = self.bot_lock(bot);
        let _held = bot_lock.lock().await;
        self.terminal_locked(bot).await
    }

    async fn terminal_locked(&self, bot: BotId) -> Result<SessionInfo, BotsError> {
        let record = self.store.bot(bot)?;
        match self.live_terminal(bot).await? {
            Some(info) => Ok(info),
            None => self.spawn_terminal(&record).await,
        }
    }

    async fn live_terminal(&self, bot: BotId) -> Result<Option<SessionInfo>, BotsError> {
        let Some(session) = self.store.terminal(bot)? else {
            return Ok(None);
        };
        let agents = self.host.agents().await.map_err(BotsError::Agent)?;
        match agents.into_iter().find(|owned| owned.info.id == session) {
            Some(owned) if owned.owner_bot == Some(bot) && owned.info.pid != 0 => {
                return Ok(Some(owned.info));
            }
            Some(_) => {
                self.host
                    .close_agent(session, false)
                    .await
                    .map_err(BotsError::Agent)?;
            }
            None => {}
        }
        self.store.set_terminal(bot, None)?;
        Ok(None)
    }

    async fn spawn_terminal(&self, bot: &Bot) -> Result<SessionInfo, BotsError> {
        let spec = self.usable_provider(&bot.spec.provider).await?;
        let dir = self.spawn_dir(bot.id);
        remove_dir(&dir).map_err(storage)?;
        private_dir(&dir).map_err(storage)?;
        let instructions = context::system_prompt(bot, &self.store.memory(bot.id)?);
        let launch = spec.profile.launch(&Spawn {
            bot: bot.id,
            name: &bot.spec.name,
            dir: &dir,
            mango: &self.config.mango_program,
            socket: &self.config.daemon_socket,
            effort: bot.spec.effort.as_deref(),
            instructions: &instructions,
            tools: &self.config.tool_names,
        });
        for (path, content) in &launch.files {
            write_private(path, content).map_err(storage)?;
        }
        let mut command = vec![spec.command];
        command.extend(launch.args);
        let mut vars: Vec<_> = spec.env.into_iter().collect();
        vars.extend(launch.env);
        let mut vault: Vec<_> = spec.vault_env.into_iter().collect();
        for (variable, entry) in spec.optional_vault_env {
            if self
                .host
                .password(&entry)
                .await
                .map_err(BotsError::Agent)?
                .is_some()
            {
                vault.push((variable, entry));
            }
        }
        let cwd = match &bot.spec.workspace {
            Some(dir) => dir.clone(),
            None => {
                let workspace = self.workspace(bot.id);
                private_dir(&workspace).map_err(storage)?;
                workspace.display().to_string()
            }
        };
        let created = self
            .host
            .create_agent(
                bot.id,
                NewWorker {
                    name: bot.spec.name.clone(),
                    cwd: Some(cwd),
                    command,
                    gh_user: None,
                    vars,
                    vault,
                },
            )
            .await
            .map_err(BotsError::Agent)?;
        self.store.set_terminal(bot.id, Some(created.id))?;
        if let Err(reason) = self.host.accept_trust(created.id).await {
            eprintln!(
                "bot {} terminal {} kept its trust prompt: {reason}",
                bot.id.0, created.id.0
            );
        }
        Ok(created)
    }

    async fn close_terminal(&self, bot: BotId) -> Result<(), BotsError> {
        let bot_lock = self.bot_lock(bot);
        let _held = bot_lock.lock().await;
        self.close_terminal_locked(bot).await
    }

    async fn close_terminal_locked(&self, bot: BotId) -> Result<(), BotsError> {
        if let Some(session) = self.store.terminal(bot)? {
            let open = self
                .host
                .agents()
                .await
                .map_err(BotsError::Agent)?
                .iter()
                .any(|owned| owned.info.id == session);
            if open {
                self.host
                    .close_agent(session, true)
                    .await
                    .map_err(BotsError::Agent)?;
            }
            self.store.set_terminal(bot, None)?;
        }
        Ok(())
    }

    async fn restart(&self, bot: BotId) -> Result<SessionInfo, BotsError> {
        let bot_lock = self.bot_lock(bot);
        let _held = bot_lock.lock().await;
        self.close_terminal_locked(bot).await?;
        self.terminal_locked(bot).await
    }

    fn create(&self, mut spec: BotSpec) -> Result<BotsResponse, BotsError> {
        prepare_spec(&mut spec)?;
        Ok(BotsResponse::Bot(self.store.create(spec)?))
    }

    async fn update(&self, bot: BotId, mut spec: BotSpec) -> Result<BotsResponse, BotsError> {
        prepare_spec(&mut spec)?;
        let before = self.store.bot(bot)?;
        let updated = self.store.update(bot, spec)?;
        let memory = self.store.memory(bot)?;
        if launch_inputs(&before, &memory) != launch_inputs(&updated, &memory) {
            let bot_lock = self.bot_lock(bot);
            let _held = bot_lock.lock().await;
            if self.live_terminal(bot).await?.is_some() {
                self.close_terminal_locked(bot).await?;
                if let Err(error) = self.terminal_locked(bot).await {
                    eprintln!(
                        "bot {} saved but its terminal did not restart: {}",
                        bot.0,
                        describe(&error)
                    );
                }
            }
        }
        Ok(BotsResponse::Bot(updated))
    }

    async fn delete(&self, bot: BotId) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        self.live().deliveries.remove(&bot);
        self.close_workers(bot).await.map_err(BotsError::Agent)?;
        {
            let bot_lock = self.bot_lock(bot);
            let _held = bot_lock.lock().await;
            self.close_terminal_locked(bot).await?;
            self.store.delete(bot)?;
        }
        lock(&self.spawning).remove(&bot);
        self.host.close_display(bot).await;
        for dir in [self.workspace(bot), self.spawn_dir(bot)] {
            if let Err(error) = remove_dir(&dir) {
                eprintln!("bots cannot remove {}: {error}", dir.display());
            }
        }
        Ok(BotsResponse::Accepted)
    }

    fn history(&self, bot: BotId) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        Ok(BotsResponse::History(self.store.history(bot, HISTORY)?))
    }

    fn memory(&self, bot: BotId) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        Ok(BotsResponse::Memory(self.store.memory(bot)?))
    }

    fn set_memory(&self, bot: BotId, memory: &[String]) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        self.store.set_memory(bot, memory)?;
        Ok(BotsResponse::Accepted)
    }

    async fn screen(&self, bot: BotId) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        let png = self
            .host
            .open_screen(bot)
            .await
            .map_err(BotsError::Agent)?
            .ok_or_else(|| BotsError::Refused("this bot has no screen open".to_owned()))?;
        Ok(BotsResponse::Acted(Outcome::Image { png }))
    }

    async fn report(
        self: Arc<Self>,
        bot: BotId,
        session: SessionId,
        message: &str,
    ) -> Result<BotsResponse, BotsError> {
        let trimmed = message.trim();
        if trimmed.is_empty() {
            return Err(BotsError::Refused("the report message is empty".to_owned()));
        }
        if message.len() > MAX_TEXT_BYTES {
            return Err(BotsError::Refused(
                "the report message is too long".to_owned(),
            ));
        }
        let bot_record = self.store.bot(bot)?;
        let agents = self.host.agents().await.map_err(BotsError::Agent)?;
        let caller = agents
            .iter()
            .find(|owned| owned.info.id == session)
            .ok_or_else(|| BotsError::Refused(format!("unknown session {}", session.0)))?;
        if caller.owner_bot != Some(bot) {
            return Err(BotsError::Refused(format!(
                "session {} is not a worker of bot {}",
                session.0, bot.0
            )));
        }
        if self.store.terminal(bot)? == Some(session) {
            return Err(BotsError::Refused(
                "a bot terminal does not report to itself".to_owned(),
            ));
        }
        self.deliver(
            bot_record.id,
            Delivery {
                text: context::report(&caller.info.name, session, trimmed),
                task: None,
            },
        );
        Ok(BotsResponse::Accepted)
    }

    async fn notify_agent_waiting(
        self: Arc<Self>,
        session: SessionId,
        name: &str,
        cwd: &str,
        text: Option<&str>,
    ) {
        let agents = match self.host.agents().await {
            Ok(agents) => agents,
            Err(error) => {
                eprintln!(
                    "bots cannot list agents for waiting session {}: {error}",
                    session.0
                );
                return;
            }
        };
        let Some(waiting) = agents.iter().find(|owned| owned.info.id == session) else {
            return;
        };
        let Some(bot) = waiting.owner_bot else {
            return;
        };
        if self.store.terminal(bot).ok().flatten() == Some(session) {
            return;
        }
        let detail = match text.map(str::trim).filter(|value| !value.is_empty()) {
            Some(detail) => detail.to_owned(),
            None => self
                .host
                .read(session, WAITING_ALERT_READ_LINES)
                .await
                .ok()
                .map(|raw| raw.trim().to_owned())
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| "The agent is waiting for interactive input.".to_owned()),
        };
        let alert_text = format!(
            "Agent is waiting for interactive approval/input in {cwd}.\n{detail}\n\
             Read it with agent_prompt and answer it with send_keys if your settings allow that kind of prompt; otherwise ask the owner right away, before the CLI times out."
        );
        let now = Instant::now();
        if self.store.bot(bot).is_err() {
            return;
        }
        {
            let mut live = self.live();
            let key = (bot, session);
            if live.waiting_alerts.get(&key).is_some_and(|(last, at)| {
                last == &detail && now.duration_since(*at) < WAITING_ALERT_DEDUP
            }) {
                return;
            }
            live.waiting_alerts.insert(key, (detail.clone(), now));
        }
        self.deliver(
            bot,
            Delivery {
                text: context::report(name, session, &alert_text),
                task: None,
            },
        );
    }

    fn deliver(self: Arc<Self>, bot: BotId, delivery: Delivery) {
        let start = {
            let mut live = self.live();
            live.deliveries.entry(bot).or_default().push_back(delivery);
            live.delivering.insert(bot)
        };
        if start {
            tokio::spawn(self.drain(bot));
        }
    }

    async fn drain(self: Arc<Self>, bot: BotId) {
        loop {
            let next = {
                let mut live = self.live();
                let next = live.deliveries.get_mut(&bot).and_then(VecDeque::pop_front);
                match next.as_ref().map(|delivery| delivery.task.as_ref()) {
                    None => {
                        live.deliveries.remove(&bot);
                        live.delivering.remove(&bot);
                    }
                    Some(Some(task)) => {
                        live.in_flight.insert(bot, task.id);
                    }
                    Some(None) => {}
                }
                next
            };
            let Some(delivery) = next else {
                return;
            };
            if let Some(task) = &delivery.task {
                self.record_task(task, TaskRunStatus::Running, None, None);
            }
            let outcome = self.paste(bot, &delivery.text).await;
            self.live().in_flight.remove(&bot);
            match (&delivery.task, outcome) {
                (Some(task), Ok(())) => self.record_task(
                    task,
                    TaskRunStatus::Succeeded,
                    None,
                    Some("delivered to the bot terminal"),
                ),
                (Some(task), Err(error)) => {
                    let output = composio::truncate_output(&error, MAX_TASK_OUTPUT_BYTES);
                    self.record_task(task, TaskRunStatus::Failed, None, Some(&output));
                }
                (None, Ok(())) => {}
                (None, Err(error)) => {
                    eprintln!("bots cannot deliver a message to bot {}: {error}", bot.0);
                }
            }
        }
    }

    async fn paste(&self, bot: BotId, text: &str) -> Result<(), String> {
        let text = paste_text(text);
        let deadline = Instant::now() + DELIVERY_WINDOW;
        loop {
            let terminal = self.terminal(bot).await.map_err(|error| describe(&error))?;
            match self.host.prompt(terminal.id, &text).await {
                Ok(()) => return Ok(()),
                Err(error) if is_agent_not_ready(&error) && Instant::now() < deadline => {
                    tokio::time::sleep(DELIVERY_RETRY).await;
                }
                Err(error) => return Err(error),
            }
        }
    }

    async fn all_peer_bots(&self) -> Result<Vec<PeerBot>, BotsError> {
        let local_place = self.host.place_name().await;
        let mut all: Vec<PeerBot> = self
            .store
            .bots()?
            .into_iter()
            .map(|bot| PeerBot {
                place: local_place.clone(),
                bot: bot.id,
                name: bot.spec.name,
                provider: bot.spec.provider,
                local: true,
            })
            .collect();
        all.extend(self.host.peer_bots().await);
        Ok(all)
    }

    async fn list_peers(&self) -> Result<BotsResponse, BotsError> {
        Ok(BotsResponse::PeerBots(self.all_peer_bots().await?))
    }

    fn receive_peer_message(
        self: Arc<Self>,
        bot: BotId,
        from_place: String,
        from_bot: BotId,
        from_name: String,
        message: &str,
    ) -> Result<BotsResponse, BotsError> {
        let trimmed = message.trim();
        if trimmed.is_empty() {
            return Err(BotsError::Refused("the message is empty".to_owned()));
        }
        if message.len() > MAX_TEXT_BYTES {
            return Err(BotsError::Refused("the message is too long".to_owned()));
        }
        let bot_record = self.store.bot(bot)?;
        let sender_name = from_name.trim();
        let name = if sender_name.is_empty() {
            format!("Bot #{}", from_bot.0)
        } else {
            sender_name.to_owned()
        };
        self.deliver(
            bot_record.id,
            Delivery {
                text: context::peer_message(&name, from_place.trim(), from_bot, trimmed),
                task: None,
            },
        );
        Ok(BotsResponse::Accepted)
    }

    async fn message_peer_bot(
        self: Arc<Self>,
        target: &str,
        from_place: String,
        from_bot: Option<BotId>,
        from_name: String,
        message: &str,
    ) -> Result<BotsResponse, BotsError> {
        let trimmed = message.trim();
        if trimmed.is_empty() {
            return Err(BotsError::Refused("the message is empty".to_owned()));
        }
        if message.len() > MAX_TEXT_BYTES {
            return Err(BotsError::Refused("the message is too long".to_owned()));
        }
        let bots = self.all_peer_bots().await?;
        let destination = resolve_target(&bots, target)
            .map_err(BotsError::Refused)?
            .clone();
        if destination.local && from_bot == Some(destination.bot) {
            return Err(BotsError::Refused(
                "a bot cannot send a message to itself".to_owned(),
            ));
        }
        let origin_place = if from_place.trim().is_empty() {
            self.host.place_name().await
        } else {
            from_place.trim().to_owned()
        };
        let origin_bot = from_bot.unwrap_or(BotId(0));
        let origin_name = if from_name.trim().is_empty() {
            "owner".to_owned()
        } else {
            from_name.trim().to_owned()
        };
        if destination.local {
            self.receive_peer_message(
                destination.bot,
                origin_place,
                origin_bot,
                origin_name,
                trimmed,
            )?;
        } else {
            self.host
                .send_peer_bot_message(
                    &destination.place,
                    destination.bot,
                    &origin_place,
                    origin_bot,
                    &origin_name,
                    trimmed,
                )
                .await
                .map_err(BotsError::Agent)?;
        }
        Ok(BotsResponse::PeerBotDelivered {
            place: destination.place,
            bot: destination.bot,
            name: destination.name,
        })
    }

    fn listed(&self, bots: Vec<Bot>) -> BotsResponse {
        BotsResponse::Bots(
            bots.into_iter()
                .map(|bot| ListedBot {
                    terminal: self.store.terminal(bot.id).ok().flatten(),
                    bot,
                })
                .collect(),
        )
    }

    fn record_task(
        &self,
        task: &ScheduledTask,
        status: TaskRunStatus,
        ran_at_ms: Option<u64>,
        output: Option<&str>,
    ) {
        if let Err(error) = self
            .store
            .record_task(task.bot, task.id, status, ran_at_ms, output)
        {
            eprintln!(
                "bots cannot record scheduled task {} of bot {}: {error:?}",
                task.id, task.bot.0
            );
        }
    }

    fn enqueue_task(self: Arc<Self>, task: &ScheduledTask) -> Result<Enqueued, BotsError> {
        self.store.bot(task.bot)?;
        let queued = {
            let live = self.live();
            live.in_flight.get(&task.bot) == Some(&task.id)
                || live.deliveries.get(&task.bot).is_some_and(|queue| {
                    queue.iter().any(|delivery| {
                        delivery
                            .task
                            .as_ref()
                            .is_some_and(|queued| queued.id == task.id)
                    })
                })
        };
        if queued {
            return Ok(Enqueued::Already);
        }
        self.record_task(task, TaskRunStatus::Queued, Some(now_ms()), None);
        self.deliver(
            task.bot,
            Delivery {
                text: context::task(&task.spec.name, &task.spec.prompt),
                task: Some(task.clone()),
            },
        );
        Ok(Enqueued::Queued)
    }

    fn run_due_tasks(self: Arc<Self>) {
        let tasks = match self.store.scheduled_tasks() {
            Ok(tasks) => tasks,
            Err(error) => {
                eprintln!("bots cannot query scheduled tasks: {error:?}");
                return;
            }
        };
        let now = now_ms();
        let grace = u64::try_from((self.task_poll + TASK_GRACE).as_millis()).unwrap_or(u64::MAX);
        for (task, anchor) in tasks {
            let (slot, missed) =
                match schedule::due(&Local, &task.spec.schedule, anchor, now, grace) {
                    Due::Waiting => continue,
                    Due::Run(slot) => (slot, false),
                    Due::Missed(slot) => (slot, true),
                };
            if let Err(error) = self.store.advance_task(task.id, slot) {
                eprintln!("bots cannot advance scheduled task {}: {error:?}", task.id);
                continue;
            }
            if missed {
                self.record_task(
                    &task,
                    TaskRunStatus::Skipped,
                    None,
                    Some("skipped: missed while the daemon was not running"),
                );
                continue;
            }
            match self.clone().enqueue_task(&task) {
                Ok(_) => {}
                Err(error) => eprintln!("bots cannot start scheduled task {}: {error:?}", task.id),
            }
        }
    }

    async fn act(
        self: Arc<Self>,
        caller: Caller,
        action: Action,
    ) -> Result<BotsResponse, BotsError> {
        let Caller::Session(session) = caller else {
            return Err(BotsError::Refused(
                "bot tools run only inside a bot terminal".to_owned(),
            ));
        };
        let bot = self.store.bot_with_terminal(session)?.ok_or_else(|| {
            BotsError::Refused(format!("session {} is not a bot terminal", session.0))
        })?;
        let outcome = self
            .perform(bot, action)
            .await
            .unwrap_or_else(Outcome::Failed);
        Ok(BotsResponse::Acted(outcome))
    }

    async fn perform(self: Arc<Self>, bot: BotId, action: Action) -> Result<Outcome, String> {
        let done = |text: &str| Ok(Outcome::Text(text.to_owned()));
        match action {
            Action::Agents => Ok(Outcome::Text(context::agents(&self.workers(bot).await?))),
            Action::Prompt { agent, text } => {
                self.worker(bot, agent).await?;
                let record = self.store.bot(bot).map_err(|error| describe(&error))?;
                let delivered = context::delegation_prompt(&record, &text);
                self.host.prompt(agent, &delivered).await?;
                done(&format!(
                    "delegated to worker {}; you are free now and it will report back via `mango report {} \"<message>\"` only on critical events (failure, PR opened, blocker)",
                    agent.0, bot.0
                ))
            }
            Action::Read { agent, lines } => {
                self.worker(bot, agent).await?;
                Ok(Outcome::Text(
                    self.host
                        .read(agent, lines.clamp(1, MAX_READ_LINES))
                        .await?,
                ))
            }
            Action::Wait { agent, seconds } => {
                self.worker(bot, agent).await?;
                self.wait(agent, seconds).await.map(Outcome::Text)
            }
            Action::Remember(text) => {
                let mut memory = self.store.memory(bot).map_err(|error| describe(&error))?;
                memory.push(text);
                self.store
                    .set_memory(bot, &memory)
                    .map_err(|error| describe(&error))?;
                Ok(Outcome::Text(format!("remembered as {}", memory.len())))
            }
            Action::Forget(number) => {
                let mut memory = self.store.memory(bot).map_err(|error| describe(&error))?;
                let index = usize::try_from(number)
                    .ok()
                    .and_then(|number| number.checked_sub(1))
                    .filter(|index| *index < memory.len())
                    .ok_or_else(|| format!("there is no memory {number}"))?;
                memory.remove(index);
                self.store
                    .set_memory(bot, &memory)
                    .map_err(|error| describe(&error))?;
                done("forgotten")
            }
            Action::Browse(url) => {
                let url = public_web_address(&url).await?;
                self.host.browse(bot, url.as_str()).await?;
                done("opened")
            }
            Action::Screenshot => Ok(Outcome::Image {
                png: self.host.screenshot(bot).await?,
            }),
            Action::Computer(action) => {
                self.host.computer(bot, action).await?;
                done("done")
            }
            Action::WebSearch { query, max_results } => {
                let keys = self.search_keys().await;
                web_search::search(&query, max_results, &keys)
                    .await
                    .map(Outcome::Text)
            }
            Action::WebFetch { url } => web_search::fetch(&url).await.map(Outcome::Text),
            Action::ToolCall { name, input } => {
                if knowledge::KNOWLEDGE_TOOLS.contains(&name.as_str()) {
                    let input = knowledge::with_default_path(&input, self.project(bot).as_deref())?;
                    self.knowledge(&name, &input).await.map(Outcome::Text)
                } else if local_mcp::LOCAL_MCP_TOOLS.contains(&name.as_str()) {
                    self.local_mcp_tool(bot, &name, &input)
                        .await
                        .map(Outcome::Text)
                } else if schedule::SCHEDULE_TOOLS.contains(&name.as_str()) {
                    self.clone()
                        .schedule_tool(bot, &name, &input)
                        .await
                        .map(Outcome::Text)
                } else {
                    Err("external tool calls cannot be invoked through mango".to_owned())
                }
            }
            Action::ComposioList => {
                let summary = self.composio_tool_list(bot).await?;
                Ok(Outcome::Text(summary))
            }
            Action::ComposioExecute {
                toolkit,
                action,
                params_json,
            } => {
                let output = self
                    .execute_composio_action(bot, &toolkit, &action, &params_json)
                    .await?;
                Ok(Outcome::Text(output))
            }
            Action::CreateAgent {
                name,
                program,
                args,
                cwd,
                parent: _,
                prompt,
                gh_user,
                trust,
            } => self
                .create_agent(
                    bot,
                    NewAgent {
                        name: &name,
                        program: &program,
                        args,
                        cwd: cwd.as_deref(),
                        prompt: prompt.as_deref(),
                        gh_user: gh_user.as_deref(),
                        trust,
                    },
                )
                .await
                .map(Outcome::Text),
            Action::Bots => {
                let bots = self
                    .all_peer_bots()
                    .await
                    .map_err(|error| describe(&error))?;
                Ok(Outcome::Text(format_peer_bots(&bots)))
            }
            Action::MessageBot { target, text } => {
                let sender = self.store.bot(bot).map_err(|error| describe(&error))?;
                let local_place = self.host.place_name().await;
                match self
                    .message_peer_bot(
                        &target,
                        local_place,
                        Some(sender.id),
                        sender.spec.name,
                        &text,
                    )
                    .await
                {
                    Ok(BotsResponse::PeerBotDelivered { place, bot, name }) => Ok(Outcome::Text(
                        format!("sent message to {name} ({place}:{})", bot.0),
                    )),
                    Ok(_) => Err("unexpected bot delivery response".to_owned()),
                    Err(error) => Err(describe(&error)),
                }
            }
            Action::CloseAgent { agent, tree } => {
                self.worker(bot, agent).await?;
                let closed = self.host.close_agent(agent, tree).await?;
                let message = match closed.as_slice() {
                    [] => format!("closed agent {}", agent.0),
                    [only] => format!("closed agent {}", only.0),
                    many => {
                        let ids = many
                            .iter()
                            .map(|id| id.0.to_string())
                            .collect::<Vec<_>>()
                            .join(", ");
                        format!("closed agents {ids}")
                    }
                };
                Ok(Outcome::Text(message))
            }
            Action::RenameAgent { agent, name } => {
                self.worker(bot, agent).await?;
                self.host.rename_agent(agent, &name).await?;
                Ok(Outcome::Text(format!(
                    "renamed agent {} to \"{}\"",
                    agent.0,
                    name.trim()
                )))
            }
            Action::SendKeys { agent, keys } => {
                self.worker(bot, agent).await?;
                if keys.is_empty() || keys.len() > MAX_SENT_KEYS {
                    return Err(format!("send between 1 and {MAX_SENT_KEYS} keys at a time"));
                }
                let record = self.store.bot(bot).map_err(|error| describe(&error))?;
                let sent = self
                    .host
                    .send_keys(agent, &keys, &record.spec.answer_prompts)
                    .await?;
                if let Some(kind) = sent.answered {
                    eprintln!(
                        "bot {} answered the {} prompt of session {} with {} of {keys:?}",
                        bot.0,
                        kind.label(),
                        agent.0,
                        sent.sent
                    );
                }
                Ok(Outcome::Text(
                    json!({
                        "agent": agent.0,
                        "requested": keys.len(),
                        "sent": sent.sent,
                        "answered": sent.answered,
                        "prompt": sent.prompt,
                    })
                    .to_string(),
                ))
            }
            Action::AgentPrompt { agent } => {
                self.worker(bot, agent).await?;
                let prompt = self.host.agent_prompt(agent).await?;
                Ok(Outcome::Text(prompt_report(agent, prompt.as_ref())))
            }
        }
    }

    async fn knowledge(&self, tool: &str, input: &str) -> Result<String, String> {
        let env = self.host.login_env().await;
        let clis = knowledge::resolve_clis(&env);
        match tool {
            "knowledge_for" => {
                let args = knowledge::parse_args::<knowledge::ForArgs>(tool, input)?;
                knowledge::knowledge_for(&clis, &env, &args).await
            }
            "knowledge_search" => {
                let args = knowledge::parse_args::<knowledge::SearchArgs>(tool, input)?;
                knowledge::knowledge_search(&clis, &env, &args).await
            }
            "knowledge_get" => {
                let args = knowledge::parse_args::<knowledge::GetArgs>(tool, input)?;
                knowledge::knowledge_get(&clis, &env, &args).await
            }
            "knowledge_save" => {
                let args = knowledge::parse_args::<knowledge::SaveArgs>(tool, input)?;
                knowledge::knowledge_save(&clis, &env, &args).await
            }
            other => Err(format!("unknown knowledge tool {other}")),
        }
    }

    async fn composio_api_key(&self) -> Result<Option<String>, BotsError> {
        self.host
            .password(COMPOSIO_VAULT_ENTRY)
            .await
            .map_err(BotsError::Storage)
    }

    async fn require_composio_key(&self) -> Result<String, BotsError> {
        self.composio_api_key().await?.ok_or_else(|| {
            BotsError::Refused(format!(
                "add the Composio API key to Vault under \"{COMPOSIO_VAULT_ENTRY}\" first"
            ))
        })
    }

    async fn local_servers(&self, bot: BotId) -> Result<Vec<LocalServer>, BotsError> {
        let enabled = self.store.local_mcps(bot)?;
        let env = self.host.login_env().await;
        let mut servers = local_mcp::servers(self.config.mcp_home.as_deref(), &env);
        for server in &mut servers {
            server.found.enabled = enabled
                .iter()
                .any(|(name, path)| *name == server.found.name && *path == server.found.path);
        }
        Ok(servers)
    }

    async fn local_mcp_overview(&self, bot: BotId) -> Result<Vec<DiscoveredMcp>, BotsError> {
        let servers = self.local_servers(bot).await?;
        let env = self.host.login_env().await;
        let probes = servers.iter().map(|server| async {
            let mut found = server.found.clone();
            if !found.enabled {
                return found;
            }
            let key = (bot, found.name.clone(), found.path.clone());
            let cached = self
                .local_probes
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .get(&key)
                .filter(|(at, _)| at.elapsed() < LOCAL_MCP_PROBE_TTL)
                .map(|(_, probe)| probe.clone());
            let probe = match cached {
                Some(probe) => probe,
                None => {
                    let probe = local_mcp::list_tools(server, &env)
                        .await
                        .map(|tools| u32::try_from(tools.len()).unwrap_or(u32::MAX));
                    self.local_probes
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner)
                        .insert(key, (Instant::now(), probe.clone()));
                    probe
                }
            };
            match probe {
                Ok(tools) => found.tools = Some(tools),
                Err(error) => found.error = Some(error),
            }
            found
        });
        Ok(futures_util::future::join_all(probes).await)
    }

    async fn local_mcp_set(
        &self,
        bot: BotId,
        name: &str,
        path: &str,
        enabled: bool,
    ) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        if enabled
            && !composio::discover_mcps(self.config.mcp_home.as_deref())
                .iter()
                .any(|found| found.name == name && found.path == path)
        {
            return Err(BotsError::Refused(format!(
                "no local MCP server {name} in {path}"
            )));
        }
        self.store.set_local_mcp(bot, name, path, enabled)?;
        self.local_probes
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&(bot, name.to_owned(), path.to_owned()));
        self.composio_status(bot).await
    }

    async fn local_mcp_tool(&self, bot: BotId, tool: &str, input: &str) -> Result<String, String> {
        let servers: Vec<LocalServer> = self
            .local_servers(bot)
            .await
            .map_err(|error| describe(&error))?
            .into_iter()
            .filter(|server| server.found.enabled)
            .collect();
        let env = self.host.login_env().await;
        if tool == "local_mcp_list" {
            let bindings = self
                .store
                .local_mcps(bot)
                .map_err(|error| describe(&error))?;
            return Ok(local_mcp::list_all(&bindings, &servers, &env).await);
        }
        let args: local_mcp::CallArgs = serde_json::from_str(input)
            .map_err(|error| format!("invalid local_mcp_call arguments: {error}"))?;
        let matching: Vec<&LocalServer> = servers
            .iter()
            .filter(|server| {
                server.found.name == args.server
                    && args
                        .path
                        .as_ref()
                        .is_none_or(|path| *path == server.found.path)
            })
            .collect();
        let server = match matching.as_slice() {
            [server] => *server,
            [] => {
                return Err(format!(
                    "the local MCP server {} is not enabled for this bot",
                    args.server
                ));
            }
            _ => {
                return Err(format!(
                    "{} is enabled from several config files; pass path as one of: {}",
                    args.server,
                    matching
                        .iter()
                        .map(|server| server.found.path.as_str())
                        .collect::<Vec<_>>()
                        .join(", ")
                ));
            }
        };
        local_mcp::call_tool(
            server,
            &env,
            &args.tool,
            Value::Object(args.arguments.unwrap_or_default()),
        )
        .await
        .map_err(|error| format!("local MCP {}: {error}", server.found.name))
    }

    async fn composio_status(&self, bot: BotId) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        let detected = self.local_mcp_overview(bot).await?;
        let api_key = match self.composio_api_key().await {
            Ok(key) => key,
            Err(error) => {
                let overview =
                    composio::build_overview(false, detected, &[], &[], vec![describe(&error)]);
                return Ok(BotsResponse::ComposioStatus(overview));
            }
        };
        let Some(api_key) = api_key
            .as_deref()
            .map(str::trim)
            .filter(|key| !key.is_empty())
        else {
            let overview = composio::build_overview(false, detected, &[], &[], Vec::new());
            return Ok(BotsResponse::ComposioStatus(overview));
        };
        let bound_toolkits: Vec<String> = self
            .store
            .composio_bindings(bot)?
            .into_iter()
            .map(|binding| binding.toolkit)
            .collect();
        let slugs = composio::connect_catalog_slugs(&bound_toolkits);
        let (accounts_result, toolkits_result) = tokio::join!(
            self.resolve_bot_accounts(api_key, bot, &slugs),
            self.composio.list_toolkits(api_key)
        );
        let mut errors = Vec::new();
        let accounts = match accounts_result {
            Ok(items) => items,
            Err(error) => {
                errors.push(error);
                Vec::new()
            }
        };
        let toolkits = match toolkits_result {
            Ok(items) => items,
            Err(error) => {
                errors.push(error);
                Vec::new()
            }
        };
        let overview = composio::build_overview(true, detected, &accounts, &toolkits, errors);
        Ok(BotsResponse::ComposioStatus(overview))
    }

    async fn composio_connect(&self, bot: BotId, toolkit: &str) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        let slug = composio::validate_slug(toolkit, "toolkit").map_err(BotsError::Refused)?;
        let api_key = self.require_composio_key().await?;
        let alias = if composio::is_connect_key(&api_key) {
            let scope_id = self.store.composio_scope_id()?;
            let nonce = random_hex::<4>().map_err(|error| BotsError::Storage(error.to_string()))?;
            Some(format!("mango-{scope_id}-bot-{}-{nonce}", bot.0))
        } else {
            None
        };
        let link = self
            .composio
            .initiate_connection(&api_key, bot, &slug, alias.as_deref())
            .await
            .map_err(BotsError::Agent)?;
        self.store.mark_legacy_toolkit_migrated(&slug)?;
        self.store.record_composio_binding(
            bot,
            &slug,
            link.connected_account_id.as_deref(),
            alias.as_deref(),
            now_ms(),
        )?;
        Ok(BotsResponse::ComposioAuthLink(link))
    }

    async fn composio_disconnect(
        &self,
        bot: BotId,
        toolkit: &str,
    ) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        let slug = composio::validate_slug(toolkit, "toolkit").map_err(BotsError::Refused)?;
        let api_key = self.require_composio_key().await?;
        self.store.mark_legacy_toolkit_migrated(&slug)?;
        let bindings = self.store.composio_bindings_for_toolkit(bot, &slug)?;
        let mut account_ids = Vec::new();
        if composio::is_connect_key(&api_key) {
            let needs_remote_lookup = bindings.iter().any(|binding| binding.account_id.is_none());
            let remote = if needs_remote_lookup {
                self.composio
                    .list_remote_accounts(&api_key, bot, std::slice::from_ref(&slug))
                    .await
                    .map_err(BotsError::Agent)?
            } else {
                Vec::new()
            };
            for binding in &bindings {
                let resolved_id = binding.account_id.clone().or_else(|| {
                    binding.alias.as_deref().and_then(|alias| {
                        remote
                            .iter()
                            .find(|acc| acc.toolkit == slug && acc.alias.as_deref() == Some(alias))
                            .map(|acc| acc.id.clone())
                    })
                });
                if let Some(id) = resolved_id
                    && !account_ids.contains(&id)
                {
                    account_ids.push(id);
                }
            }
        } else {
            let remote = self
                .composio
                .list_remote_accounts(&api_key, bot, &[])
                .await
                .map_err(BotsError::Agent)?;
            for account in remote {
                if account.toolkit == slug && !account_ids.contains(&account.id) {
                    account_ids.push(account.id);
                }
            }
            for binding in &bindings {
                if let Some(ref id) = binding.account_id
                    && !account_ids.contains(id)
                {
                    account_ids.push(id.clone());
                }
            }
        }
        for account_id in &account_ids {
            if !self.store.other_bots_using_account(bot, account_id)? {
                self.composio
                    .disconnect_account(&api_key, &slug, account_id)
                    .await
                    .map_err(BotsError::Agent)?;
            }
        }
        let _ = self.store.delete_composio_bindings(bot, &slug)?;
        Ok(BotsResponse::Accepted)
    }

    async fn composio_actions(&self, bot: BotId, toolkit: &str) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        let api_key = self.require_composio_key().await?;
        let actions = self
            .composio
            .list_actions(&api_key, toolkit)
            .await
            .map_err(BotsError::Agent)?;
        Ok(BotsResponse::ComposioActions(actions))
    }

    async fn resolve_bot_accounts(
        &self,
        api_key: &str,
        bot: BotId,
        connect_slugs: &[String],
    ) -> Result<Vec<composio::ConnectedAccount>, String> {
        let remote = self
            .composio
            .list_remote_accounts(api_key, bot, connect_slugs)
            .await?;
        let now = now_ms();
        if composio::is_connect_key(api_key) {
            let mut seen_toolkits = HashSet::new();
            for account in &remote {
                if account.state != ComposioConnectionState::Connected
                    || account.alias.is_some()
                    || !seen_toolkits.insert(account.toolkit.clone())
                {
                    continue;
                }
                let unaliased_count = remote
                    .iter()
                    .filter(|candidate| {
                        candidate.toolkit == account.toolkit
                            && candidate.state == ComposioConnectionState::Connected
                            && candidate.alias.is_none()
                    })
                    .count();
                if unaliased_count == 1 {
                    let _ =
                        self.store
                            .maybe_adopt_legacy_toolkit(&account.toolkit, &account.id, now);
                }
            }
            let bindings = self
                .store
                .composio_bindings(bot)
                .map_err(|error| describe(&error))?;
            return Ok(self.select_bound_accounts(bot, &bindings, &remote, now));
        }
        let bindings = self
            .store
            .composio_bindings(bot)
            .map_err(|error| describe(&error))?;
        let mut resolved = self.select_bound_accounts(bot, &bindings, &remote, now);
        let mut by_toolkit: HashMap<String, usize> = resolved
            .iter()
            .enumerate()
            .map(|(index, account)| (account.toolkit.clone(), index))
            .collect();
        for account in &remote {
            match by_toolkit.get(&account.toolkit).copied() {
                Some(index) => {
                    if resolved[index].state != ComposioConnectionState::Connected
                        && account.state == ComposioConnectionState::Connected
                    {
                        resolved[index] = account.clone();
                    }
                }
                None => {
                    by_toolkit.insert(account.toolkit.clone(), resolved.len());
                    resolved.push(account.clone());
                }
            }
        }
        Ok(resolved)
    }

    fn select_bound_accounts(
        &self,
        bot: BotId,
        bindings: &[BotComposioBinding],
        remote: &[composio::ConnectedAccount],
        now: u64,
    ) -> Vec<composio::ConnectedAccount> {
        let mut by_toolkit: HashMap<String, Vec<&BotComposioBinding>> = HashMap::new();
        for binding in bindings {
            by_toolkit
                .entry(binding.toolkit.clone())
                .or_default()
                .push(binding);
        }
        let mut selected = Vec::new();
        for (toolkit, toolkit_bindings) in by_toolkit {
            let mut best_connected: Option<(i64, composio::ConnectedAccount)> = None;
            let mut best_pending: Option<composio::ConnectedAccount> = None;
            for binding in toolkit_bindings {
                let matched = match_binding_account(binding, remote);
                let Some(account) = matched else {
                    continue;
                };
                if binding.account_id.as_deref() != Some(account.id.as_str()) {
                    let _ = self
                        .store
                        .backfill_composio_account_id(binding.id, &account.id, now);
                }
                match account.state {
                    ComposioConnectionState::Connected => {
                        best_connected = Some((binding.id, account.clone()));
                        break;
                    }
                    ComposioConnectionState::Pending => {
                        if best_pending.is_none() {
                            best_pending = Some(account.clone());
                        }
                    }
                    ComposioConnectionState::Disconnected => {}
                }
            }
            if let Some((winner_id, account)) = best_connected {
                let _ = self
                    .store
                    .promote_composio_binding(bot, &toolkit, winner_id);
                selected.push(account);
            } else if let Some(account) = best_pending {
                selected.push(account);
            }
        }
        selected
    }

    fn list_tasks(&self, bot: BotId) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        Ok(BotsResponse::Tasks(self.store.tasks(bot)?))
    }

    fn create_task(&self, bot: BotId, spec: ScheduledTaskSpec) -> Result<ScheduledTask, BotsError> {
        self.store.bot(bot)?;
        let spec = normalize_task_spec(spec)?;
        if self.store.task_count(bot)? >= MAX_TASKS_PER_BOT {
            return Err(BotsError::Refused(format!(
                "a bot can have at most {MAX_TASKS_PER_BOT} scheduled tasks"
            )));
        }
        self.store.create_task(bot, &spec, now_ms())
    }

    fn update_task(
        &self,
        bot: BotId,
        task_id: u64,
        spec: ScheduledTaskSpec,
    ) -> Result<ScheduledTask, BotsError> {
        self.store.bot(bot)?;
        let spec = normalize_task_spec(spec)?;
        self.store.update_task(bot, task_id, &spec, now_ms())
    }

    fn delete_task(&self, bot: BotId, task_id: u64) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        self.store.delete_task(bot, task_id)?;
        Ok(BotsResponse::Accepted)
    }

    fn run_task(self: Arc<Self>, bot: BotId, task_id: u64) -> Result<ScheduledTask, BotsError> {
        self.store.bot(bot)?;
        let task = self.store.task(bot, task_id)?;
        if let Enqueued::Already = self.clone().enqueue_task(&task)? {
            return Err(BotsError::Refused(format!(
                "scheduled task \"{}\" is already running or queued",
                task.spec.name
            )));
        }
        self.store.task(bot, task_id)
    }

    async fn schedule_tool(
        self: Arc<Self>,
        bot: BotId,
        name: &str,
        input: &str,
    ) -> Result<String, String> {
        let input: ScheduleInput =
            serde_json::from_str(if input.trim().is_empty() { "{}" } else { input })
                .map_err(|error| format!("invalid {name} input: {error}"))?;
        let task = match name {
            "schedule_list" => {
                let tasks = self.store.tasks(bot).map_err(|error| describe(&error))?;
                return Ok(Value::Array(tasks.iter().map(task_json).collect()).to_string());
            }
            "schedule_create" => {
                let spec = ScheduledTaskSpec {
                    name: input.name.clone().unwrap_or_default(),
                    prompt: input.prompt.clone().unwrap_or_default(),
                    schedule: input.schedule()?.unwrap_or(Schedule::Manual),
                    enabled: input.enabled.unwrap_or(true),
                };
                self.create_task(bot, spec)
            }
            "schedule_update" => {
                let id = input.id()?;
                let current = self.store.task(bot, id).map_err(|error| describe(&error))?;
                let spec = ScheduledTaskSpec {
                    name: input.name.clone().unwrap_or(current.spec.name),
                    prompt: input.prompt.clone().unwrap_or(current.spec.prompt),
                    schedule: input.schedule()?.unwrap_or(current.spec.schedule),
                    enabled: input.enabled.unwrap_or(current.spec.enabled),
                };
                self.update_task(bot, id, spec)
            }
            "schedule_delete" => {
                let id = input.id()?;
                self.store
                    .delete_task(bot, id)
                    .map_err(|error| describe(&error))?;
                return Ok(format!("deleted scheduled task {id}"));
            }
            "schedule_run" => self.clone().run_task(bot, input.id()?),
            _ => return Err(format!("unknown scheduled task tool {name}")),
        };
        task.map(|task| task_json(&task).to_string())
            .map_err(|error| describe(&error))
    }

    async fn composio_tool_list(&self, bot: BotId) -> Result<String, String> {
        let Some(api_key) = self
            .composio_api_key()
            .await
            .map_err(|error| describe(&error))?
        else {
            return Ok(
                "Composio is not configured yet. Ask the owner to click \"Connect MCPs\" to add the Composio Vault key and authorize MCP integrations."
                    .to_owned(),
            );
        };
        let bound_toolkits: Vec<String> = self
            .store
            .composio_bindings(bot)
            .map_err(|error| describe(&error))?
            .into_iter()
            .map(|binding| binding.toolkit)
            .collect();
        let slugs = composio::connect_catalog_slugs(&bound_toolkits);
        let accounts = self.resolve_bot_accounts(&api_key, bot, &slugs).await?;
        let connected: Vec<_> = accounts
            .into_iter()
            .filter(|account| account.state == ComposioConnectionState::Connected)
            .collect();
        if connected.is_empty() {
            return Ok(
                "No Composio MCP accounts are connected for this bot yet. Ask the owner to authorize one in \"Connect MCPs\"."
                    .to_owned(),
            );
        }
        let mut entries = Vec::new();
        for account in connected {
            let actions = self
                .composio
                .list_actions(&api_key, &account.toolkit)
                .await
                .unwrap_or_default();
            let action_slugs: Vec<String> =
                actions.into_iter().take(20).map(|item| item.slug).collect();
            entries.push(json!({
                "toolkit": account.toolkit,
                "connectedAccountId": account.id,
                "actions": action_slugs,
            }));
        }
        Ok(Value::Array(entries).to_string())
    }

    async fn execute_composio_action(
        &self,
        bot: BotId,
        toolkit: &str,
        action: &str,
        params_json: &str,
    ) -> Result<String, String> {
        let toolkit_slug = composio::validate_slug(toolkit, "toolkit")?;
        let api_key = self
            .require_composio_key()
            .await
            .map_err(|error| describe(&error))?;
        let arguments = parse_params_json(params_json)?;
        let accounts = self
            .resolve_bot_accounts(&api_key, bot, std::slice::from_ref(&toolkit_slug))
            .await?;
        let connected = accounts
            .into_iter()
            .find(|account| {
                account.toolkit == toolkit_slug
                    && account.state == ComposioConnectionState::Connected
            })
            .ok_or_else(|| {
                format!(
                    "No connected Composio account for toolkit \"{toolkit_slug}\" on this bot. Ask the owner to authorize it in \"Connect MCPs\"."
                )
            })?;
        self.composio
            .execute_action(
                &api_key,
                bot,
                &toolkit_slug,
                action,
                arguments,
                &connected.id,
            )
            .await
    }

    async fn search_keys(&self) -> web_search::SearchKeys {
        web_search::SearchKeys {
            tavily: self.optional_vault_key(web_search::TAVILY_VAULT_KEY).await,
            brave: self.optional_vault_key(web_search::BRAVE_VAULT_KEY).await,
            exa: self.optional_vault_key(web_search::EXA_VAULT_KEY).await,
        }
    }

    async fn optional_vault_key(&self, entry: &str) -> Option<String> {
        self.host.password(entry).await.ok().flatten()
    }

    async fn create_agent(&self, bot: BotId, spec: NewAgent<'_>) -> Result<String, String> {
        let name = spec.name.trim();
        if name.is_empty() {
            return Err("agent name cannot be empty".to_owned());
        }
        if spec.program.chars().any(char::is_control) {
            return Err("program cannot contain control characters".to_owned());
        }
        let program = spec.program.trim();
        if program.is_empty() {
            return Err("program cannot be empty".to_owned());
        }
        if spec.args.iter().any(|arg| arg.contains('\0')) {
            return Err("program arguments cannot contain null bytes".to_owned());
        }
        let default_cwd = match self.project(bot) {
            Some(dir) => Some(PathBuf::from(dir)),
            None => self.host.default_agent_cwd().await,
        };
        let home = match std::env::var_os("HOME").filter(|value| !value.is_empty()) {
            Some(value) => Some(PathBuf::from(value)),
            None => self
                .host
                .login_env()
                .await
                .into_iter()
                .find(|(key, value)| key == "HOME" && !value.is_empty())
                .map(|(_, value)| PathBuf::from(value)),
        };
        let cwd = resolve_agent_cwd(spec.cwd, default_cwd.as_deref(), home.as_deref())?;
        let mut command = Vec::with_capacity(1 + spec.args.len());
        command.push(program.to_owned());
        command.extend(spec.args);
        let allowed = self
            .store
            .bot(bot)
            .map_err(|error| describe(&error))?
            .spec
            .trust_worker_dirs;
        if spec.trust == Some(true) && !allowed {
            return Err("the owner has not allowed you to pre-accept folder trust for your workers; launch without trust, or ask the owner to enable it in your bot settings".to_owned());
        }
        let trust = spec.trust.unwrap_or(allowed);
        let gh_user = spec
            .gh_user
            .map(str::trim)
            .filter(|user| !user.is_empty())
            .map(str::to_owned);
        let account = gh_user
            .as_deref()
            .map(|user| format!(", GitHub account: {user}"))
            .unwrap_or_default();
        let created = self
            .spawn_worker(
                bot,
                NewWorker {
                    name: name.to_owned(),
                    cwd: Some(cwd),
                    command,
                    gh_user,
                    ..NewWorker::default()
                },
            )
            .await?;
        let trusted = if trust {
            match self.host.accept_trust(created.id).await {
                Ok(Some(prompt)) => {
                    eprintln!(
                        "bot {} had the workspace trust prompt of session {} accepted in {}",
                        bot.0, created.id.0, created.cwd
                    );
                    format!(
                        "; its {} workspace trust prompt was accepted for you",
                        prompt.harness.as_deref().unwrap_or(program)
                    )
                }
                Ok(None) => String::new(),
                Err(reason) => format!("; folder trust was not pre-accepted: {reason}"),
            }
        } else {
            String::new()
        };
        let prompt_status = match spec.prompt.map(str::trim).filter(|text| !text.is_empty()) {
            Some(prompt_text) => {
                let record = self.store.bot(bot).map_err(|error| describe(&error))?;
                let delivered = context::delegation_prompt(&record, prompt_text);
                match self.prompt_created_agent(created.id, &delivered).await {
                    Ok(()) => format!(
                        "initial prompt delivered; it will report back via `mango report {} \"<message>\"` only on critical events (failure, PR opened, blocker)",
                        bot.0
                    ),
                    Err(reason) => format!(
                        "initial prompt was not delivered yet ({reason}); call prompt_agent once ready"
                    ),
                }
            }
            None => format!(
                "no initial prompt was sent; use prompt_agent to delegate work and it can report back via `mango report {} \"<message>\"`",
                bot.0
            ),
        };
        Ok(format!(
            "created worker {} (name: \"{}\", program: {}, cwd: {}{account}){trusted}; {prompt_status}",
            created.id.0, created.name, program, created.cwd
        ))
    }

    async fn create_worker(
        &self,
        bot: BotId,
        worker: NewWorker,
    ) -> Result<BotsResponse, BotsError> {
        self.store.bot(bot)?;
        self.spawn_worker(bot, worker)
            .await
            .map(BotsResponse::Worker)
            .map_err(BotsError::Refused)
    }

    async fn spawn_worker(&self, bot: BotId, worker: NewWorker) -> Result<SessionInfo, String> {
        let live = self
            .workers(bot)
            .await?
            .iter()
            .filter(|info| info.pid != 0)
            .count();
        if live >= self.config.max_workers {
            return Err(format!(
                "bot {} already runs {live} live workers (limit {}); close one with close_agent first",
                bot.0, self.config.max_workers
            ));
        }
        self.host.create_agent(bot, worker).await
    }

    async fn workers(&self, bot: BotId) -> Result<Vec<SessionInfo>, String> {
        let terminal = self.store.terminal(bot).map_err(|error| describe(&error))?;
        Ok(self
            .host
            .agents()
            .await?
            .into_iter()
            .filter(|owned| owned.owner_bot == Some(bot) && Some(owned.info.id) != terminal)
            .map(|owned| owned.info)
            .collect())
    }

    async fn worker(&self, bot: BotId, session: SessionId) -> Result<SessionInfo, String> {
        self.workers(bot)
            .await?
            .into_iter()
            .find(|info| info.id == session)
            .ok_or_else(|| {
                format!(
                    "session {} is not one of your workers; you act only on workers you created with create_agent",
                    session.0
                )
            })
    }

    async fn close_workers(&self, bot: BotId) -> Result<(), String> {
        for worker in self.workers(bot).await? {
            self.host.close_agent(worker.id, true).await?;
        }
        Ok(())
    }

    async fn prompt_created_agent(&self, agent: SessionId, text: &str) -> Result<(), String> {
        let deadline = Instant::now() + INITIAL_PROMPT_WINDOW;
        let mut attempt = 0usize;
        loop {
            match self.host.prompt(agent, text).await {
                Ok(()) => return Ok(()),
                Err(error) if is_agent_not_ready(&error) => {
                    let now = Instant::now();
                    if now >= deadline {
                        return Err(error);
                    }
                    let delay_ms = INITIAL_PROMPT_DELAYS_MS
                        .get(attempt)
                        .copied()
                        .unwrap_or(500);
                    let delay = Duration::from_millis(delay_ms).min(deadline - now);
                    tokio::time::sleep(delay).await;
                    attempt = attempt.saturating_add(1);
                }
                Err(error) => return Err(error),
            }
        }
    }

    async fn wait(&self, agent: SessionId, seconds: u32) -> Result<String, String> {
        let deadline = Instant::now() + Duration::from_secs(seconds.min(MAX_WAIT_SECONDS).into());
        let mut screen = self.host.read(agent, WAIT_LINES).await?;
        let mut changed = Instant::now();
        loop {
            if changed.elapsed() >= WAIT_QUIET {
                return Ok(format!("The agent's terminal is quiet:\n{screen}"));
            }
            if Instant::now() >= deadline {
                return Ok(format!("The agent's terminal is still changing:\n{screen}"));
            }
            tokio::time::sleep(WAIT_POLL).await;
            let next = self.host.read(agent, WAIT_LINES).await?;
            if next != screen {
                screen = next;
                changed = Instant::now();
            }
        }
    }

    fn project(&self, bot: BotId) -> Option<String> {
        self.store
            .bot(bot)
            .ok()
            .and_then(|found| found.spec.workspace)
    }

    fn workspace(&self, bot: BotId) -> PathBuf {
        self.config
            .state_dir
            .join("workspace")
            .join(bot.0.to_string())
    }

    fn spawn_dir(&self, bot: BotId) -> PathBuf {
        self.config.state_dir.join("spawn").join(bot.0.to_string())
    }
}

async fn run_task_scheduler<H: Host>(shared: Weak<Shared<H>>, interval: Duration) {
    let mut ticker = tokio::time::interval(interval);
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    ticker.tick().await;
    loop {
        ticker.tick().await;
        let Some(service) = shared.upgrade() else {
            break;
        };
        service.run_due_tasks();
    }
}

struct NewAgent<'a> {
    name: &'a str,
    program: &'a str,
    args: Vec<String>,
    cwd: Option<&'a str>,
    prompt: Option<&'a str>,
    gh_user: Option<&'a str>,
    trust: Option<bool>,
}

fn is_agent_not_ready(error: &str) -> bool {
    error.contains("not reading its input")
        || error.contains("has not reported a status")
        || error.contains("is blocked on an interactive")
}

fn launch_inputs(bot: &Bot, memory: &[String]) -> (String, Option<String>, Option<String>, String) {
    (
        bot.spec.provider.clone(),
        bot.spec.effort.clone(),
        bot.spec.workspace.clone(),
        context::system_prompt(bot, memory),
    )
}

fn resolve_agent_cwd(
    requested: Option<&str>,
    default_cwd: Option<&Path>,
    home: Option<&Path>,
) -> Result<String, String> {
    if let Some(dir) = requested {
        let trimmed = dir.trim();
        if trimmed.is_empty() {
            return Err("working directory cannot be empty".to_owned());
        }
        let expanded = expand_tilde(trimmed, home)?;
        if expanded.is_absolute() {
            return Ok(expanded.display().to_string());
        }
        if let Some(base) = default_cwd.filter(|dir| !is_home_or_root(dir, home)) {
            return Ok(base.join(expanded).display().to_string());
        }
        return Err(
            "working directory must be an absolute project path when no project workspace directory is available"
                .to_owned(),
        );
    }
    if let Some(default_dir) = default_cwd {
        if !is_home_or_root(default_dir, home) {
            return Ok(default_dir.display().to_string());
        }
        return Err(format!(
            "working directory (`dir`) is required when creating a top-level agent: refusing to default to `{}`; pass an explicit project directory in `dir`",
            default_dir.display()
        ));
    }
    Err(
        "working directory (`dir`) is required when creating a top-level agent; pass an explicit project directory in `dir`"
            .to_owned(),
    )
}

fn expand_tilde(path: &str, home: Option<&Path>) -> Result<PathBuf, String> {
    if path == "~" {
        return home
            .map(Path::to_path_buf)
            .ok_or_else(|| "cannot expand `~`: HOME is not set".to_owned());
    }
    if let Some(rest) = path.strip_prefix("~/") {
        return home
            .map(|dir| dir.join(rest))
            .ok_or_else(|| "cannot expand `~/`: HOME is not set".to_owned());
    }
    Ok(PathBuf::from(path))
}

fn is_home_or_root(dir: &Path, home: Option<&Path>) -> bool {
    if paths_equivalent(dir, Path::new("/")) {
        return true;
    }
    home.is_some_and(|home| paths_equivalent(dir, home))
}

fn paths_equivalent(left: &Path, right: &Path) -> bool {
    if normalized_path(left) == normalized_path(right) {
        return true;
    }
    match (std::fs::canonicalize(left), std::fs::canonicalize(right)) {
        (Ok(left), Ok(right)) => left == right,
        _ => false,
    }
}

fn normalized_path(path: &Path) -> PathBuf {
    path.components().collect()
}

fn match_binding_account<'a>(
    binding: &BotComposioBinding,
    remote: &'a [composio::ConnectedAccount],
) -> Option<&'a composio::ConnectedAccount> {
    if let Some(ref account_id) = binding.account_id
        && let Some(found) = remote
            .iter()
            .find(|account| account.toolkit == binding.toolkit && account.id == *account_id)
    {
        return Some(found);
    }
    if let Some(ref alias) = binding.alias
        && let Some(found) = remote.iter().find(|account| {
            account.toolkit == binding.toolkit && account.alias.as_deref() == Some(alias.as_str())
        })
    {
        return Some(found);
    }
    None
}

fn normalize_task_spec(mut spec: ScheduledTaskSpec) -> Result<ScheduledTaskSpec, BotsError> {
    spec.name = spec.name.trim().to_owned();
    spec.prompt = spec.prompt.trim().to_owned();
    if spec.name.is_empty() {
        return Err(BotsError::Refused("a task needs a name".to_owned()));
    }
    if spec.prompt.is_empty() {
        return Err(BotsError::Refused("a task needs a prompt".to_owned()));
    }
    if spec.name.len() > 256 || spec.prompt.len() > MAX_TASK_PROMPT_BYTES {
        return Err(BotsError::Refused("a task field is too long".to_owned()));
    }
    spec.schedule = schedule::validate(spec.schedule).map_err(BotsError::Refused)?;
    Ok(spec)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ScheduleInput {
    id: Option<u64>,
    name: Option<String>,
    prompt: Option<String>,
    cron: Option<String>,
    every_seconds: Option<u64>,
    manual: Option<bool>,
    enabled: Option<bool>,
}

impl ScheduleInput {
    fn id(&self) -> Result<u64, String> {
        self.id.ok_or_else(|| "id is required".to_owned())
    }

    fn schedule(&self) -> Result<Option<Schedule>, String> {
        let manual = self.manual.unwrap_or(false).then_some(Schedule::Manual);
        let every = self.every_seconds.map(|secs| Schedule::Every { secs });
        let cron = self.cron.clone().map(Schedule::Cron);
        let mut given = [manual, every, cron].into_iter().flatten();
        let schedule = given.next();
        if given.next().is_some() {
            return Err("give only one of cron, every_seconds or manual".to_owned());
        }
        Ok(schedule)
    }
}

fn task_json(task: &ScheduledTask) -> Value {
    let schedule = match &task.spec.schedule {
        Schedule::Manual => json!({ "manual": true }),
        Schedule::Every { secs } => json!({ "every_seconds": secs }),
        Schedule::Cron(expression) => json!({ "cron": expression }),
    };
    json!({
        "id": task.id,
        "name": task.spec.name,
        "prompt": task.spec.prompt,
        "schedule": schedule,
        "enabled": task.spec.enabled,
        "last_run_ms": task.last_run_ms,
        "next_run_ms": task.next_run_ms,
        "last_status": format!("{:?}", task.last_status).to_lowercase(),
        "last_output": task.last_output,
    })
}

fn parse_params_json(raw: &str) -> Result<Value, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(json!({}));
    }
    let parsed: Value =
        serde_json::from_str(trimmed).map_err(|error| format!("invalid JSON params: {error}"))?;
    if !parsed.is_object() {
        return Err("task params must be a JSON object".to_owned());
    }
    Ok(parsed)
}

fn paste_text(text: &str) -> String {
    let mut clean: String = text
        .chars()
        .filter(|character| matches!(character, '\n' | '\t') || !character.is_control())
        .collect();
    if clean.len() > MAX_TEXT_BYTES {
        let mut end = MAX_TEXT_BYTES;
        while !clean.is_char_boundary(end) {
            end -= 1;
        }
        clean.truncate(end);
    }
    clean
}

fn write_private(path: &Path, content: &str) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        private_dir(parent)?;
    }
    let mut file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(path)?;
    file.set_permissions(Permissions::from_mode(0o600))?;
    file.write_all(content.as_bytes())
}

fn remove_dir(path: &Path) -> io::Result<()> {
    match std::fs::remove_dir_all(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

fn prepare_spec(spec: &mut BotSpec) -> Result<(), BotsError> {
    crate::store::normalize_legacy_defaults(spec);
    spec.workspace = spec
        .workspace
        .take()
        .map(|dir| dir.trim().to_owned())
        .filter(|dir| !dir.is_empty());
    check_spec(spec)
}

fn check_spec(spec: &BotSpec) -> Result<(), BotsError> {
    if spec.name.trim().is_empty() {
        return Err(BotsError::Refused("a bot needs a name".to_owned()));
    }
    let long = [&spec.name, &spec.soul, &spec.instructions]
        .iter()
        .any(|text| text.len() > MAX_TEXT_BYTES);
    if long {
        return Err(BotsError::Refused("a bot field is too long".to_owned()));
    }
    if let Some(dir) = &spec.workspace {
        check_workspace(dir).map_err(BotsError::Refused)?;
    }
    Ok(())
}

fn check_workspace(dir: &str) -> Result<(), String> {
    let path = Path::new(dir);
    if !path.is_absolute() {
        return Err(format!(
            "the project folder must be an absolute path: {dir}"
        ));
    }
    if !path.is_dir() {
        return Err(format!("the project folder is not a directory: {dir}"));
    }
    Ok(())
}

fn private_dir(path: &std::path::Path) -> io::Result<()> {
    DirBuilder::new().recursive(true).mode(0o700).create(path)?;
    std::fs::set_permissions(path, Permissions::from_mode(0o700))
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn path_of(env: &[(String, String)]) -> Option<&str> {
    env.iter()
        .find_map(|(key, value)| (key == "PATH").then_some(value.as_str()))
}

fn unusable_reason(status: &ProviderStatus) -> String {
    match status {
        ProviderStatus::Ready => "ready".to_owned(),
        ProviderStatus::TurnedOff => {
            "turned off in Settings, because it keeps its own shell and file tools".to_owned()
        }
        ProviderStatus::NotFound { command, .. } => {
            format!("{command} is not on the login shell PATH")
        }
        ProviderStatus::NeedsVaultEntry { entry } => format!("add the vault entry {entry}"),
        ProviderStatus::VaultUnreadable(error) => error.clone(),
    }
}

fn storage(error: io::Error) -> BotsError {
    BotsError::Storage(error.to_string())
}

fn describe(error: &BotsError) -> String {
    match error {
        BotsError::NotFound(bot) => format!("there is no bot {}", bot.0),
        BotsError::UnknownProvider(provider) => format!("there is no provider {provider}"),
        BotsError::Unusable { provider, reason } => format!("{provider} cannot run: {reason}"),
        BotsError::Agent(reason) | BotsError::Refused(reason) | BotsError::Storage(reason) => {
            reason.clone()
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|elapsed| u64::try_from(elapsed.as_millis()).ok())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prepare_spec_trims_the_project_folder_and_refuses_bad_ones() {
        let mut spec = BotSpec {
            name: "Pip".to_owned(),
            avatar: mango_protocol::bots::Avatar {
                shape: "mug".to_owned(),
                color: "#ff6a1a".to_owned(),
            },
            provider: "demo".to_owned(),
            effort: None,
            soul: String::new(),
            instructions: String::new(),
            workspace: Some("  ".to_owned()),
            answer_prompts: Vec::new(),
            trust_worker_dirs: false,
        };
        prepare_spec(&mut spec).unwrap();
        assert_eq!(spec.workspace, None);

        let dir = std::env::temp_dir();
        spec.workspace = Some(format!(" {} ", dir.display()));
        prepare_spec(&mut spec).unwrap();
        assert_eq!(spec.workspace.as_deref(), Some(dir.to_str().unwrap()));

        spec.workspace = Some("relative/dir".to_owned());
        assert!(
            matches!(prepare_spec(&mut spec), Err(BotsError::Refused(reason)) if reason.contains("absolute"))
        );

        spec.workspace = Some(dir.join("mango-no-such-folder").display().to_string());
        assert!(
            matches!(prepare_spec(&mut spec), Err(BotsError::Refused(reason)) if reason.contains("not a directory"))
        );
    }

    #[test]
    fn resolve_agent_cwd_refuses_home_or_root_default_and_uses_project() {
        let home = Path::new("/home/alice");
        let project = Path::new("/home/alice/worktrees/app");

        let home_err = resolve_agent_cwd(None, Some(home), Some(home)).unwrap_err();
        assert!(home_err.contains("refusing to default"), "{home_err}");

        let root_err = resolve_agent_cwd(None, Some(Path::new("/")), Some(home)).unwrap_err();
        assert!(root_err.contains("refusing to default"), "{root_err}");

        let missing_err = resolve_agent_cwd(None, None, Some(home)).unwrap_err();
        assert!(missing_err.contains("is required"), "{missing_err}");

        assert_eq!(
            resolve_agent_cwd(None, Some(project), Some(home)).unwrap(),
            "/home/alice/worktrees/app"
        );
        assert_eq!(
            resolve_agent_cwd(Some("~/repos/demo"), Some(home), Some(home)).unwrap(),
            "/home/alice/repos/demo"
        );
        assert_eq!(
            resolve_agent_cwd(Some("sub"), Some(project), Some(home)).unwrap(),
            "/home/alice/worktrees/app/sub"
        );
        assert!(resolve_agent_cwd(Some("sub"), Some(home), Some(home)).is_err());
        assert!(resolve_agent_cwd(Some("   "), Some(project), Some(home)).is_err());
    }
}
