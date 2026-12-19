use std::fs::DirBuilder;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use mango_bots::{
    BotsConfig, BotsService, DEFAULT_COMPACT_AFTER, DEFAULT_COMPACT_MIN_MESSAGES,
    DEFAULT_MAX_WORKERS, DEFAULT_TURN_IDLE_TIMEOUT, Host, NewWorker, PeerSender,
};
use mango_client::Client;
use mango_daemon::{DaemonConfig, Services, serve_until};
use mango_protocol::bots::{
    Avatar, BotEvent, BotId, BotSpec, Bots, BotsError, BotsRequest, BotsResponse, BrowserStep,
    Computer, ImageFormat, Part, PeerBot, Role,
};
use mango_protocol::session::{OwnedSession, SessionId, SessionInfo};
use mango_transport::{
    HostCredentialPaths, IdentityError, IdentitySource, LocalNode, PeerNode, UserId,
};
use tokio::sync::oneshot;

const OWNER: UserId = UserId(4242);

fn green_circle() -> Avatar {
    Avatar {
        shape: "circle".to_owned(),
        color: "#22c55e".to_owned(),
        eyes: None,
    }
}

#[derive(Clone)]
struct LoopbackIdentity {
    ipv4: Ipv4Addr,
    peers: Arc<Mutex<Vec<PeerNode>>>,
}

impl LoopbackIdentity {
    fn new(ipv4: Ipv4Addr) -> Self {
        Self {
            ipv4,
            peers: Arc::new(Mutex::new(Vec::new())),
        }
    }
}

impl IdentitySource for LoopbackIdentity {
    async fn local(&self) -> Result<LocalNode, IdentityError> {
        Ok(LocalNode {
            user: OWNER,
            ipv4: self.ipv4,
        })
    }

    async fn whois(&self, _peer: SocketAddr) -> Result<Option<UserId>, IdentityError> {
        Ok(Some(OWNER))
    }

    async fn peers(&self) -> Result<Vec<PeerNode>, IdentityError> {
        Ok(self.peers.lock().unwrap().clone())
    }
}

#[derive(Clone)]
struct QuicPeerTarget {
    place: String,
    address: SocketAddr,
    credential: HostCredentialPaths,
}

#[derive(Clone)]
struct QuicBotHost {
    place: String,
    identity: LoopbackIdentity,
    peers: Arc<Mutex<Vec<QuicPeerTarget>>>,
}

impl QuicBotHost {
    fn new(place: &str, identity: LoopbackIdentity) -> Self {
        Self {
            place: place.to_owned(),
            identity,
            peers: Arc::new(Mutex::new(Vec::new())),
        }
    }

    fn add_peer(&self, peer: QuicPeerTarget) {
        self.peers.lock().unwrap().push(peer);
    }
}

impl Host for QuicBotHost {
    async fn agents(&self) -> Result<Vec<OwnedSession>, String> {
        Ok(Vec::new())
    }

    async fn create_agent(&self, _bot: BotId, _worker: NewWorker) -> Result<SessionInfo, String> {
        Err("not implemented".to_owned())
    }

    async fn prompt(&self, _agent: SessionId, _text: &str) -> Result<(), String> {
        Ok(())
    }

    async fn read(&self, _agent: SessionId, _lines: u32) -> Result<String, String> {
        Ok(String::new())
    }

    async fn close_agent(&self, agent: SessionId, _tree: bool) -> Result<Vec<SessionId>, String> {
        Ok(vec![agent])
    }

    async fn browse(&self, _bot: BotId, _url: &str) -> Result<(), String> {
        Ok(())
    }

    async fn browser_snapshot(&self, _bot: BotId, _diff: bool) -> Result<String, String> {
        Ok(String::new())
    }

    async fn browser_act(&self, _bot: BotId, _steps: Vec<BrowserStep>) -> Result<String, String> {
        Ok(String::new())
    }

    async fn capture(&self, _bot: BotId, _format: ImageFormat) -> Result<Vec<u8>, String> {
        Ok(Vec::new())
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

    async fn password(&self, _entry: &str) -> Result<Option<String>, String> {
        Ok(None)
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
        let peers = self.peers.lock().unwrap().clone();
        let mut all = Vec::new();
        for peer in peers {
            let Ok(mut client) =
                Client::connect_quic(&self.identity, peer.address, &peer.credential).await
            else {
                continue;
            };
            if let Ok(BotsResponse::Bots(listed)) = client.request::<Bots>(BotsRequest::List).await
            {
                for item in listed {
                    all.push(PeerBot {
                        place: peer.place.clone(),
                        bot: item.bot.id,
                        name: item.bot.spec.name,
                        provider: item.bot.spec.provider,
                        replying: item.replying,
                        local: false,
                        avatar: Some(item.bot.spec.avatar),
                        folder: None,
                    });
                }
            }
        }
        all
    }

    async fn send_peer_bot_message(
        &self,
        place: &str,
        bot: BotId,
        from: &PeerSender,
        message: &str,
    ) -> Result<(), String> {
        let peer = self
            .peers
            .lock()
            .unwrap()
            .iter()
            .find(|candidate| candidate.place.eq_ignore_ascii_case(place))
            .cloned()
            .ok_or_else(|| format!("unknown peer {place}"))?;
        let mut client = Client::connect_quic(&self.identity, peer.address, &peer.credential)
            .await
            .map_err(|error| error.to_string())?;
        match client
            .request::<Bots>(BotsRequest::ReceivePeerMessage {
                bot,
                from_place: from.place.clone(),
                from_bot: from.bot,
                from_name: from.name.clone(),
                from_avatar: from.avatar.clone(),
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

struct TempDir(PathBuf);

impl TempDir {
    fn new(prefix: &str) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let name = format!(
            "mango-cross-machine-{prefix}-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        );
        let path = std::env::temp_dir().join(name);
        DirBuilder::new().mode(0o700).create(&path).unwrap();
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct MachineNode {
    dir: TempDir,
    socket: PathBuf,
    quic: SocketAddr,
    credential: HostCredentialPaths,
    host: QuicBotHost,
    shutdown: Option<oneshot::Sender<()>>,
    task: Option<tokio::task::JoinHandle<()>>,
}

impl MachineNode {
    async fn start(place: &str) -> Self {
        let dir = TempDir::new(place);
        let socket = dir.path().join("mango.sock");
        let port = free_udp_port(Ipv4Addr::LOCALHOST);
        let quic = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port);
        let credential = HostCredentialPaths::beside(&socket);
        let identity = LoopbackIdentity::new(Ipv4Addr::LOCALHOST);
        let host = QuicBotHost::new(place, identity.clone());
        let bots = BotsService::open(
            BotsConfig {
                state_dir: dir.path().join("bots"),
                providers_file: dir.path().join("providers.toml"),
                mango_program: PathBuf::from("/bin/true"),
                daemon_socket: socket.clone(),
                task_poll_interval: Some(Duration::from_secs(3600)),
                compact_after: DEFAULT_COMPACT_AFTER,
                compact_min_messages: DEFAULT_COMPACT_MIN_MESSAGES,
                turn_idle_timeout: DEFAULT_TURN_IDLE_TIMEOUT,
                max_workers: DEFAULT_MAX_WORKERS,
            },
            host.clone(),
        )
        .unwrap();
        let services = Services::new().with(bots).unwrap();
        let (tx, rx) = oneshot::channel();
        let config = DaemonConfig {
            socket: socket.clone(),
            quic_port: Some(port),
        };
        let task = tokio::spawn(async move {
            let _ = serve_until(config, identity, services, async {
                let _ = rx.await;
            })
            .await;
        });
        wait_until(|| socket.exists() && UdpSocket::bind(quic).is_err()).await;
        Self {
            dir,
            socket,
            quic,
            credential,
            host,
            shutdown: Some(tx),
            task: Some(task),
        }
    }

    async fn client(&self) -> Client {
        Client::connect_unix(&self.socket).await.unwrap()
    }

    async fn create_bot(&self, name: &str) -> BotId {
        let mut client = self.client().await;
        let BotsResponse::Bot(bot) = client
            .request::<Bots>(BotsRequest::Create(BotSpec {
                name: name.to_owned(),
                avatar: Avatar {
                    shape: "circle".to_owned(),
                    color: "#22c55e".to_owned(),
                    eyes: None,
                },
                provider: "nonexistent-test-provider".to_owned(),
                model: None,
                effort: None,
                soul: String::new(),
                instructions: String::new(),
                workspace: None,
                extra_args: String::new(),
                orchestrate: true,
                notifications: true,
            }))
            .await
            .unwrap()
        else {
            panic!("expected Bot response");
        };
        bot.id
    }

    async fn stop(mut self) {
        if let Some(tx) = self.shutdown.take() {
            let _ = tx.send(());
        }
        if let Some(task) = self.task.take() {
            let _ = task.await;
        }
    }
}

fn free_udp_port(ip: Ipv4Addr) -> u16 {
    UdpSocket::bind(SocketAddr::new(IpAddr::V4(ip), 0))
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

async fn wait_until(mut ready: impl FnMut() -> bool) {
    for _ in 0..300 {
        if ready() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("timed out waiting for daemon listener");
}

#[tokio::test]
async fn bidirectional_cross_machine_bot_discovery_and_messaging_over_quic() {
    let mac = MachineNode::start("mac").await;
    let vps = MachineNode::start("vps").await;

    mac.host.add_peer(QuicPeerTarget {
        place: "vps".to_owned(),
        address: vps.quic,
        credential: vps.credential.clone(),
    });
    vps.host.add_peer(QuicPeerTarget {
        place: "mac".to_owned(),
        address: mac.quic,
        credential: mac.credential.clone(),
    });

    let alpha = mac.create_bot("Alpha").await;
    let beta = vps.create_bot("Beta").await;

    let mut mac_client = mac.client().await;
    let BotsResponse::PeerBots(from_mac) = mac_client
        .request::<Bots>(BotsRequest::ListPeers)
        .await
        .unwrap()
    else {
        panic!("expected PeerBots from mac");
    };
    assert_eq!(from_mac.len(), 2);
    assert!(
        from_mac
            .iter()
            .any(|b| b.place == "mac" && b.bot == alpha && b.name == "Alpha" && b.local)
    );
    assert!(
        from_mac
            .iter()
            .any(|b| b.place == "vps" && b.bot == beta && b.name == "Beta" && !b.local)
    );

    let mut vps_client = vps.client().await;
    let BotsResponse::PeerBots(from_vps) = vps_client
        .request::<Bots>(BotsRequest::ListPeers)
        .await
        .unwrap()
    else {
        panic!("expected PeerBots from vps");
    };
    assert_eq!(from_vps.len(), 2);
    assert!(
        from_vps
            .iter()
            .any(|b| b.place == "vps" && b.bot == beta && b.name == "Beta" && b.local)
    );
    assert!(
        from_vps
            .iter()
            .any(|b| b.place == "mac" && b.bot == alpha && b.name == "Alpha" && !b.local)
    );

    let mut vps_watch_client = vps.client().await;
    let (watch_ack, mut vps_watch) = vps_watch_client
        .request_stream::<Bots>(BotsRequest::Watch)
        .await
        .unwrap();
    assert_eq!(watch_ack, BotsResponse::Accepted);

    let delivered_a_to_b = mac_client
        .request::<Bots>(BotsRequest::MessagePeerBot {
            target: format!("vps:{}", beta.0),
            from_place: "mac".to_owned(),
            from_bot: Some(alpha),
            from_name: "Alpha".to_owned(),
            from_avatar: Some(green_circle()),
            message: "deploy check from mac".to_owned(),
        })
        .await
        .unwrap();
    assert_eq!(
        delivered_a_to_b,
        BotsResponse::PeerBotDelivered {
            place: "vps".to_owned(),
            bot: beta,
            name: "Beta".to_owned(),
        }
    );

    let event = tokio::time::timeout(Duration::from_secs(3), vps_watch.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    match event {
        BotEvent::Report { bot, message } => {
            assert_eq!(bot, beta);
            assert_eq!(
                message.role,
                Role::PeerBot {
                    place: "mac".to_owned(),
                    bot: alpha,
                    name: "Alpha".to_owned(),
                    avatar: Some(green_circle()),
                }
            );
            assert_eq!(
                message.parts,
                vec![Part::Text("deploy check from mac".to_owned())]
            );
        }
        other => panic!("expected Report event on vps, got {other:?}"),
    }

    let BotsResponse::History { messages, .. } = vps_client
        .request::<Bots>(BotsRequest::History(beta))
        .await
        .unwrap()
    else {
        panic!("expected History on vps");
    };
    assert!(messages.iter().any(|msg| {
        msg.role
            == Role::PeerBot {
                place: "mac".to_owned(),
                bot: alpha,
                name: "Alpha".to_owned(),
                avatar: Some(green_circle()),
            }
            && msg.parts == vec![Part::Text("deploy check from mac".to_owned())]
    }));

    let mut mac_watch_client = mac.client().await;
    let (mac_watch_ack, mut mac_watch) = mac_watch_client
        .request_stream::<Bots>(BotsRequest::Watch)
        .await
        .unwrap();
    assert_eq!(mac_watch_ack, BotsResponse::Accepted);

    let delivered_b_to_a = vps_client
        .request::<Bots>(BotsRequest::MessagePeerBot {
            target: "mac:Alpha".to_owned(),
            from_place: "vps".to_owned(),
            from_bot: Some(beta),
            from_name: "Beta".to_owned(),
            from_avatar: None,
            message: "deploy green on vps".to_owned(),
        })
        .await
        .unwrap();
    assert_eq!(
        delivered_b_to_a,
        BotsResponse::PeerBotDelivered {
            place: "mac".to_owned(),
            bot: alpha,
            name: "Alpha".to_owned(),
        }
    );

    let reply_event = tokio::time::timeout(Duration::from_secs(3), mac_watch.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    match reply_event {
        BotEvent::Report { bot, message } => {
            assert_eq!(bot, alpha);
            assert_eq!(
                message.role,
                Role::PeerBot {
                    place: "vps".to_owned(),
                    bot: beta,
                    name: "Beta".to_owned(),
                    avatar: None,
                }
            );
            assert_eq!(
                message.parts,
                vec![Part::Text("deploy green on vps".to_owned())]
            );
        }
        other => panic!("expected Report event on mac, got {other:?}"),
    }

    let self_refused = mac_client
        .request::<Bots>(BotsRequest::MessagePeerBot {
            target: format!("mac:{}", alpha.0),
            from_place: "mac".to_owned(),
            from_bot: Some(alpha),
            from_name: "Alpha".to_owned(),
            from_avatar: None,
            message: "loop".to_owned(),
        })
        .await
        .unwrap();
    assert!(matches!(
        self_refused,
        BotsResponse::Error(BotsError::Refused(reason)) if reason.contains("cannot send a message to itself")
    ));

    let vps_twin = vps.create_bot("Alpha").await;
    assert_ne!(vps_twin, beta);
    let ambiguous = mac_client
        .request::<Bots>(BotsRequest::MessagePeerBot {
            target: "Alpha".to_owned(),
            from_place: "mac".to_owned(),
            from_bot: None,
            from_name: "owner".to_owned(),
            from_avatar: None,
            message: "which one?".to_owned(),
        })
        .await
        .unwrap();
    assert!(matches!(
        ambiguous,
        BotsResponse::Error(BotsError::Refused(reason)) if reason.contains("ambiguous")
    ));

    let state_dir = mac.dir.path().join("bots");
    let providers_file = mac.dir.path().join("providers.toml");
    let socket_path = mac.socket.clone();
    let reopened = BotsService::open(
        BotsConfig {
            state_dir,
            providers_file,
            mango_program: PathBuf::from("/bin/true"),
            daemon_socket: socket_path,
            task_poll_interval: Some(Duration::from_secs(3600)),
            compact_after: DEFAULT_COMPACT_AFTER,
            compact_min_messages: DEFAULT_COMPACT_MIN_MESSAGES,
            turn_idle_timeout: DEFAULT_TURN_IDLE_TIMEOUT,
            max_workers: DEFAULT_MAX_WORKERS,
        },
        mac.host.clone(),
    )
    .unwrap();
    let reopened_services = Services::new().with(reopened).unwrap();
    let reopened_dir = TempDir::new("mac-reopened");
    let reopened_socket = reopened_dir.path().join("mango.sock");
    let (reopen_tx, reopen_rx) = oneshot::channel();
    let reopened_config = DaemonConfig {
        socket: reopened_socket.clone(),
        quic_port: None,
    };
    let reopened_identity = LoopbackIdentity::new(Ipv4Addr::LOCALHOST);
    let reopened_task = tokio::spawn(async move {
        let _ = serve_until(
            reopened_config,
            reopened_identity,
            reopened_services,
            async {
                let _ = reopen_rx.await;
            },
        )
        .await;
    });
    wait_until(|| reopened_socket.exists()).await;
    let mut reopened_client = Client::connect_unix(&reopened_socket).await.unwrap();
    let BotsResponse::History { messages, .. } = reopened_client
        .request::<Bots>(BotsRequest::History(alpha))
        .await
        .unwrap()
    else {
        panic!("expected History from reopened store");
    };
    assert!(messages.iter().any(|msg| {
        msg.role
            == Role::PeerBot {
                place: "vps".to_owned(),
                bot: beta,
                name: "Beta".to_owned(),
                avatar: None,
            }
            && msg.parts == vec![Part::Text("deploy green on vps".to_owned())]
    }));

    let _ = reopen_tx.send(());
    let _ = reopened_task.await;
    mac.stop().await;
    vps.stop().await;
}
