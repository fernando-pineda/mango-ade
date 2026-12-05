#![allow(dead_code)]

use std::collections::{HashMap, VecDeque};
use std::net::{Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use mango_bots::{BotsService, Host, NewWorker};
use mango_client::Client;
use mango_daemon::{Callers, DaemonConfig, Evidence, Services, serve_until};
use mango_protocol::bots::{
    Action, Avatar, BotId, BotSpec, Bots, BotsRequest, BotsResponse, Computer, Outcome, PeerBot,
};
use mango_protocol::session::{OwnedSession, SessionId, SessionInfo, SessionKey};
use mango_transport::{
    HostCredentialPaths, IdentityError, IdentitySource, LocalNode, PeerNode, UserId,
};
use tokio::sync::oneshot;

pub const OWNER: UserId = UserId(4242);
pub const NOT_READY: &str = "the agent is not reading its input; nothing was typed";

#[derive(Clone)]
pub struct LoopbackIdentity;

impl IdentitySource for LoopbackIdentity {
    async fn local(&self) -> Result<LocalNode, IdentityError> {
        Ok(LocalNode {
            user: OWNER,
            ipv4: Ipv4Addr::LOCALHOST,
        })
    }

    async fn whois(&self, _peer: SocketAddr) -> Result<Option<UserId>, IdentityError> {
        Ok(Some(OWNER))
    }

    async fn peers(&self) -> Result<Vec<PeerNode>, IdentityError> {
        Ok(Vec::new())
    }
}

struct KeyNamesSession;

impl Callers for KeyNamesSession {
    fn examine(&self, _pid: u32) -> Evidence {
        Evidence::None
    }

    fn session_with_key(&self, key: &SessionKey) -> Option<SessionId> {
        key.0.parse().ok().map(SessionId)
    }
}

#[derive(Clone)]
pub struct QuicPeer {
    pub place: String,
    pub address: SocketAddr,
    pub credential: HostCredentialPaths,
}

#[derive(Default)]
struct Terminals {
    next: u64,
    sessions: Vec<OwnedSession>,
    created: Vec<(BotId, NewWorker)>,
    pasted: Vec<(SessionId, String)>,
    prompt_errors: VecDeque<String>,
    secrets: HashMap<String, String>,
    peers: Vec<QuicPeer>,
}

#[derive(Clone)]
pub struct FakeHost {
    place: String,
    terminals: Arc<Mutex<Terminals>>,
}

impl FakeHost {
    pub fn new(place: &str) -> Self {
        Self {
            place: place.to_owned(),
            terminals: Arc::default(),
        }
    }

    pub fn set_secret(&self, entry: &str, value: &str) {
        self.terminals
            .lock()
            .unwrap()
            .secrets
            .insert(entry.to_owned(), value.to_owned());
    }

    pub fn add_peer(&self, peer: QuicPeer) {
        self.terminals.lock().unwrap().peers.push(peer);
    }

    pub fn fail_next_prompt(&self, error: &str) {
        self.terminals
            .lock()
            .unwrap()
            .prompt_errors
            .push_back(error.to_owned());
    }

    pub fn created(&self) -> Vec<(BotId, NewWorker)> {
        self.terminals.lock().unwrap().created.clone()
    }

    pub fn pasted(&self) -> Vec<(SessionId, String)> {
        self.terminals.lock().unwrap().pasted.clone()
    }

    pub async fn wait_pasted(&self, count: usize) -> Vec<(SessionId, String)> {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        loop {
            let pasted = self.pasted();
            if pasted.len() >= count {
                return pasted;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "only {pasted:?} reached a terminal"
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }
}

impl Host for FakeHost {
    async fn agents(&self) -> Result<Vec<OwnedSession>, String> {
        Ok(self.terminals.lock().unwrap().sessions.clone())
    }

    async fn create_agent(&self, bot: BotId, worker: NewWorker) -> Result<SessionInfo, String> {
        let mut terminals = self.terminals.lock().unwrap();
        terminals.next += 1;
        let info = SessionInfo {
            id: SessionId(terminals.next),
            parent: None,
            name: worker.name.clone(),
            cwd: worker.cwd.clone().unwrap_or_default(),
            command: worker.command.clone(),
            status: None,
            last_activity_ms: 0,
            pid: 4000 + u32::try_from(terminals.next).unwrap(),
            program: None,
            mobile_viewing: false,
        };
        terminals.sessions.push(OwnedSession {
            info: info.clone(),
            owner_bot: Some(bot),
        });
        terminals.created.push((bot, worker));
        Ok(info)
    }

    async fn prompt(&self, agent: SessionId, text: &str) -> Result<(), String> {
        let mut terminals = self.terminals.lock().unwrap();
        if let Some(error) = terminals.prompt_errors.pop_front() {
            return Err(error);
        }
        terminals.pasted.push((agent, text.to_owned()));
        Ok(())
    }

    async fn read(&self, _agent: SessionId, _lines: u32) -> Result<String, String> {
        Ok(String::new())
    }

    async fn close_agent(&self, agent: SessionId, _tree: bool) -> Result<Vec<SessionId>, String> {
        self.terminals
            .lock()
            .unwrap()
            .sessions
            .retain(|owned| owned.info.id != agent);
        Ok(vec![agent])
    }

    async fn browse(&self, _bot: BotId, _url: &str) -> Result<(), String> {
        Ok(())
    }

    async fn screenshot(&self, _bot: BotId) -> Result<Vec<u8>, String> {
        Ok(Vec::new())
    }

    async fn open_screen(&self, _bot: BotId) -> Result<Option<Vec<u8>>, String> {
        Ok(None)
    }

    async fn computer(&self, _bot: BotId, _action: Computer) -> Result<(), String> {
        Ok(())
    }

    async fn close_display(&self, _bot: BotId) {}

    async fn password(&self, entry: &str) -> Result<Option<String>, String> {
        Ok(self.terminals.lock().unwrap().secrets.get(entry).cloned())
    }

    async fn login_env(&self) -> Vec<(String, String)> {
        Vec::new()
    }

    async fn read_login_env_again(&self) -> Vec<(String, String)> {
        Vec::new()
    }

    async fn place_name(&self) -> String {
        self.place.clone()
    }

    async fn peer_bots(&self) -> Vec<PeerBot> {
        let peers = self.terminals.lock().unwrap().peers.clone();
        let mut all = Vec::new();
        for peer in peers {
            let Ok(mut client) =
                Client::connect_quic(&LoopbackIdentity, peer.address, &peer.credential).await
            else {
                continue;
            };
            if let Ok(BotsResponse::Bots(listed)) = client.request::<Bots>(BotsRequest::List).await
            {
                all.extend(listed.into_iter().map(|item| PeerBot {
                    place: peer.place.clone(),
                    bot: item.bot.id,
                    name: item.bot.spec.name,
                    provider: item.bot.spec.provider,
                    local: false,
                }));
            }
        }
        all
    }

    async fn send_peer_bot_message(
        &self,
        place: &str,
        bot: BotId,
        from_place: &str,
        from_bot: BotId,
        from_name: &str,
        message: &str,
    ) -> Result<(), String> {
        let peer = self
            .terminals
            .lock()
            .unwrap()
            .peers
            .iter()
            .find(|candidate| candidate.place.eq_ignore_ascii_case(place))
            .cloned()
            .ok_or_else(|| format!("unknown peer {place}"))?;
        let mut client = Client::connect_quic(&LoopbackIdentity, peer.address, &peer.credential)
            .await
            .map_err(|error| error.to_string())?;
        match client
            .request::<Bots>(BotsRequest::ReceivePeerMessage {
                bot,
                from_place: from_place.to_owned(),
                from_bot,
                from_name: from_name.to_owned(),
                message: message.to_owned(),
            })
            .await
            .map_err(|error| error.to_string())?
        {
            BotsResponse::Accepted => Ok(()),
            BotsResponse::Error(error) => Err(format!("{error:?}")),
            other => Err(format!("unexpected response {other:?}")),
        }
    }
}

pub fn install_provider(dir: &Path) -> PathBuf {
    let cli = dir.join("fake-cli");
    std::fs::write(&cli, "").unwrap();
    let providers = dir.join("providers.toml");
    std::fs::write(
        &providers,
        format!(
            "[[provider]]\nid = \"fake\"\nlabel = \"Fake\"\ncommand = \"{}\"\nprofile = \"claude\"\n",
            cli.display()
        ),
    )
    .unwrap();
    providers
}

pub fn bot_spec(name: &str) -> BotSpec {
    BotSpec {
        name: name.to_owned(),
        avatar: Avatar {
            shape: "circle".to_owned(),
            color: "#22c55e".to_owned(),
        },
        provider: "fake".to_owned(),
        effort: None,
        soul: String::new(),
        instructions: String::new(),
        workspace: None,
        answer_prompts: Vec::new(),
        trust_worker_dirs: false,
    }
}

pub struct Daemon {
    pub socket: PathBuf,
    shutdown: oneshot::Sender<()>,
    task: tokio::task::JoinHandle<()>,
}

impl Daemon {
    pub async fn start(
        socket: PathBuf,
        quic_port: Option<u16>,
        bots: BotsService<FakeHost>,
    ) -> Self {
        let services = Services::new()
            .with(bots)
            .unwrap()
            .identify_with(KeyNamesSession);
        let (shutdown, stopped) = oneshot::channel();
        let config = DaemonConfig {
            socket: socket.clone(),
            quic_port,
        };
        let task = tokio::spawn(async move {
            serve_until(config, LoopbackIdentity, services, async {
                let _ = stopped.await;
            })
            .await
            .unwrap();
        });
        let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        while !socket.exists() {
            assert!(
                tokio::time::Instant::now() < deadline,
                "daemon socket did not appear"
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        Self {
            socket,
            shutdown,
            task,
        }
    }

    pub async fn stop(self) {
        let _ = self.shutdown.send(());
        let _ = self.task.await;
        let _ = std::fs::remove_file(&self.socket);
    }

    pub async fn request(&self, request: BotsRequest) -> BotsResponse {
        Client::connect_unix(&self.socket)
            .await
            .unwrap()
            .request::<Bots>(request)
            .await
            .unwrap()
    }

    pub async fn create_bot(&self, name: &str) -> BotId {
        match self.request(BotsRequest::Create(bot_spec(name))).await {
            BotsResponse::Bot(bot) => bot.id,
            other => panic!("expected Bot, got {other:?}"),
        }
    }

    pub async fn terminal(&self, bot: BotId) -> SessionId {
        match self.request(BotsRequest::Terminal(bot)).await {
            BotsResponse::Terminal(info) => info.id,
            other => panic!("expected Terminal, got {other:?}"),
        }
    }

    pub async fn act(&self, bot: BotId, action: Action) -> Outcome {
        let terminal = self.terminal(bot).await;
        let key = SessionKey(terminal.0.to_string());
        let mut client = Client::connect_unix_as(&self.socket, Some(key))
            .await
            .unwrap();
        match client
            .request::<Bots>(BotsRequest::Act(action))
            .await
            .unwrap()
        {
            BotsResponse::Acted(outcome) => outcome,
            other => panic!("expected Acted, got {other:?}"),
        }
    }
}
