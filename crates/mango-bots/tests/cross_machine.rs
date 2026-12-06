mod support;

use std::fs::DirBuilder;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use mango_bots::{BotsConfig, BotsService, DEFAULT_MAX_WORKERS};
use mango_protocol::bots::{BotId, BotsError, BotsRequest, BotsResponse};
use mango_protocol::session::SessionId;
use mango_transport::HostCredentialPaths;
use support::{Daemon, FakeHost, QuicPeer, install_provider};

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
    _dir: TempDir,
    place: String,
    quic: SocketAddr,
    credential: HostCredentialPaths,
    host: FakeHost,
    daemon: Daemon,
}

impl MachineNode {
    async fn start(place: &str) -> Self {
        let dir = TempDir::new(place);
        let socket = dir.path().join("mango.sock");
        let port = free_udp_port(Ipv4Addr::LOCALHOST);
        let quic = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port);
        let credential = HostCredentialPaths::beside(&socket);
        let host = FakeHost::new(place);
        let bots = BotsService::open(
            BotsConfig {
                state_dir: dir.path().join("bots"),
                providers_file: install_provider(dir.path()),
                mango_program: PathBuf::from("/bin/true"),
                daemon_socket: socket.clone(),
                composio_base_url: None,
                mcp_home: None,
                task_poll_interval: Some(Duration::from_secs(3600)),
                max_workers: DEFAULT_MAX_WORKERS,
                tool_names: Vec::new(),
            },
            host.clone(),
        )
        .unwrap();
        let daemon = Daemon::start(socket, Some(port), bots).await;
        wait_until(|| UdpSocket::bind(quic).is_err()).await;
        Self {
            _dir: dir,
            place: place.to_owned(),
            quic,
            credential,
            host,
            daemon,
        }
    }

    fn peer(&self, place: &str) -> QuicPeer {
        QuicPeer {
            place: place.to_owned(),
            address: self.quic,
            credential: self.credential.clone(),
        }
    }

    async fn message(
        &self,
        target: String,
        from_bot: Option<BotId>,
        from_name: &str,
        message: &str,
    ) -> BotsResponse {
        self.daemon
            .request(BotsRequest::MessagePeerBot {
                target,
                from_place: self.place.clone(),
                from_bot,
                from_name: from_name.to_owned(),
                message: message.to_owned(),
            })
            .await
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

fn assert_peer_message(
    pasted: &(SessionId, String),
    terminal: SessionId,
    header: &str,
    text: &str,
) {
    assert_eq!(pasted.0, terminal);
    assert!(pasted.1.starts_with(header), "{pasted:?}");
    assert!(
        pasted
            .1
            .contains(&format!("\n{text}\n</mango-bot-message>")),
        "{pasted:?}"
    );
}

#[tokio::test]
async fn bidirectional_cross_machine_bot_discovery_and_messaging_over_quic() {
    let mac = MachineNode::start("mac").await;
    let vps = MachineNode::start("vps").await;
    mac.host.add_peer(vps.peer("vps"));
    vps.host.add_peer(mac.peer("mac"));

    let alpha = mac.daemon.create_bot("Alpha").await;
    let beta = vps.daemon.create_bot("Beta").await;

    let BotsResponse::PeerBots(from_mac) = mac.daemon.request(BotsRequest::ListPeers).await else {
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

    let BotsResponse::PeerBots(from_vps) = vps.daemon.request(BotsRequest::ListPeers).await else {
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

    let delivered_a_to_b = mac
        .message(
            format!("vps:{}", beta.0),
            Some(alpha),
            "Alpha",
            "deploy check from mac",
        )
        .await;
    assert_eq!(
        delivered_a_to_b,
        BotsResponse::PeerBotDelivered {
            place: "vps".to_owned(),
            bot: beta,
            name: "Beta".to_owned(),
        }
    );
    let on_vps = vps.host.wait_pasted(1).await;
    assert_peer_message(
        &on_vps[0],
        vps.daemon.terminal(beta).await,
        &format!(
            "<mango-bot-message from=\"Alpha\" place=\"mac\" bot=\"{}\">",
            alpha.0
        ),
        "deploy check from mac",
    );
    assert_eq!(vps.host.created()[0].0, beta);
    assert!(mac.host.pasted().is_empty());

    let delivered_b_to_a = vps
        .message(
            "mac:Alpha".to_owned(),
            Some(beta),
            "Beta",
            "deploy green on vps",
        )
        .await;
    assert_eq!(
        delivered_b_to_a,
        BotsResponse::PeerBotDelivered {
            place: "mac".to_owned(),
            bot: alpha,
            name: "Alpha".to_owned(),
        }
    );
    let on_mac = mac.host.wait_pasted(1).await;
    assert_peer_message(
        &on_mac[0],
        mac.daemon.terminal(alpha).await,
        &format!(
            "<mango-bot-message from=\"Beta\" place=\"vps\" bot=\"{}\">",
            beta.0
        ),
        "deploy green on vps",
    );

    let self_refused = mac
        .message(format!("mac:{}", alpha.0), Some(alpha), "Alpha", "loop")
        .await;
    assert!(matches!(
        self_refused,
        BotsResponse::Error(BotsError::Refused(reason)) if reason.contains("cannot send a message to itself")
    ));

    let vps_twin = vps.daemon.create_bot("Alpha").await;
    assert_ne!(vps_twin, beta);
    let ambiguous = mac
        .message("Alpha".to_owned(), None, "owner", "which one?")
        .await;
    assert!(matches!(
        ambiguous,
        BotsResponse::Error(BotsError::Refused(reason)) if reason.contains("ambiguous")
    ));
    assert_eq!(mac.host.pasted().len(), 1);
    assert_eq!(vps.host.pasted().len(), 1);

    mac.daemon.stop().await;
    vps.daemon.stop().await;
}
