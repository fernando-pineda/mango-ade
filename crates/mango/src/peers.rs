use std::env;
use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use mango_bots::{PeerSender, local_hostname, read_configured_peers, read_local_place_name};
use mango_client::Client;
use mango_protocol::bots::{BotId, Bots, BotsRequest, BotsResponse, PeerBot};
use mango_transport::{HostCredentialPaths, IdentitySource, QUIC_PORT};
use tokio::task::JoinSet;

const PEER_DISCOVERY_TIMEOUT: Duration = Duration::from_secs(3);
const PEER_SEND_TIMEOUT: Duration = Duration::from_secs(10);
const PLACE_NAME_ENV: &str = "MANGO_PLACE_NAME";
const PEERS_ENV: &str = "MANGO_PEERS";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeerEndpoint {
    pub name: String,
    pub aliases: Vec<String>,
    pub address: SocketAddr,
}

impl PeerEndpoint {
    fn matches(&self, target: &str) -> bool {
        self.name.eq_ignore_ascii_case(target)
            || self
                .aliases
                .iter()
                .any(|alias| alias.eq_ignore_ascii_case(target))
            || self.address.ip().to_string() == target
            || self.address.to_string() == target
    }
}

pub struct PeerDirectory<I> {
    identity: Arc<I>,
    config_file: PathBuf,
    credential: HostCredentialPaths,
}

impl<I: IdentitySource> PeerDirectory<I> {
    pub fn new(identity: Arc<I>, config_file: PathBuf, credential: HostCredentialPaths) -> Self {
        Self {
            identity,
            config_file,
            credential,
        }
    }

    pub fn place_name(&self) -> String {
        if let Ok(value) = env::var(PLACE_NAME_ENV) {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                return trimmed.to_owned();
            }
        }
        read_local_place_name(&self.config_file)
            .or_else(local_hostname)
            .unwrap_or_else(|| "local".to_owned())
    }

    pub async fn discover_peers(&self) -> Vec<PeerEndpoint> {
        let mut peers = Vec::new();
        for configured in read_configured_peers(&self.config_file) {
            if let Some(address) = parse_peer_address(&configured.address) {
                merge_peer(
                    &mut peers,
                    PeerEndpoint {
                        name: configured.name,
                        aliases: configured.aliases,
                        address,
                    },
                );
            }
        }
        if let Ok(raw) = env::var(PEERS_ENV) {
            for peer in parse_env_peers(&raw) {
                merge_peer(&mut peers, peer);
            }
        }
        if let Ok(discovered) = self.identity.peers().await {
            for node in discovered {
                if !node.online {
                    continue;
                }
                merge_peer(
                    &mut peers,
                    PeerEndpoint {
                        name: node.name,
                        aliases: Vec::new(),
                        address: SocketAddr::new(IpAddr::V4(node.ipv4), QUIC_PORT),
                    },
                );
            }
        }
        peers
    }

    pub async fn peer_bots(&self) -> Vec<PeerBot> {
        let peers = self.discover_peers().await;
        let mut tasks = JoinSet::new();
        for peer in peers {
            let identity = self.identity.clone();
            let credential = self.credential.clone();
            tasks.spawn(async move {
                let Ok(Ok(bots)) = tokio::time::timeout(
                    PEER_DISCOVERY_TIMEOUT,
                    fetch_peer_bots(identity.as_ref(), &peer, &credential),
                )
                .await
                else {
                    return Vec::new();
                };
                bots
            });
        }
        let mut results = Vec::new();
        while let Some(joined) = tasks.join_next().await {
            if let Ok(bots) = joined {
                results.extend(bots);
            }
        }
        results.sort_by(|left, right| {
            left.place
                .cmp(&right.place)
                .then(left.bot.0.cmp(&right.bot.0))
        });
        results
    }

    pub async fn send_peer_bot_message(
        &self,
        place: &str,
        bot: BotId,
        from: &PeerSender,
        message: &str,
    ) -> Result<(), String> {
        let peers = self.discover_peers().await;
        let peer = peers
            .into_iter()
            .find(|candidate| candidate.matches(place))
            .ok_or_else(|| format!("no reachable peer place named {place:?}"))?;
        let request = BotsRequest::ReceivePeerMessage {
            bot,
            from_place: from.place.clone(),
            from_bot: from.bot,
            from_name: from.name.clone(),
            from_avatar: from.avatar.clone(),
            message: message.to_owned(),
        };
        let work = async {
            let mut client =
                Client::connect_quic(self.identity.as_ref(), peer.address, &self.credential)
                    .await
                    .map_err(|error| {
                        format!(
                            "cannot connect to peer place {} ({}): {error}",
                            peer.name, peer.address
                        )
                    })?;
            match client
                .request::<Bots>(request)
                .await
                .map_err(|error| format!("peer place {} failed: {error}", peer.name))?
            {
                BotsResponse::Accepted => Ok(()),
                BotsResponse::Error(error) => {
                    Err(format!("peer place {} refused: {error:?}", peer.name))
                }
                other => Err(format!(
                    "unexpected response from peer place {}: {other:?}",
                    peer.name
                )),
            }
        };
        tokio::time::timeout(PEER_SEND_TIMEOUT, work)
            .await
            .map_err(|_| format!("timed out sending message to peer place {}", peer.name))?
    }
}

async fn fetch_peer_bots<I: IdentitySource>(
    identity: &I,
    peer: &PeerEndpoint,
    credential: &HostCredentialPaths,
) -> Result<Vec<PeerBot>, String> {
    let mut client = Client::connect_quic(identity, peer.address, credential)
        .await
        .map_err(|error| error.to_string())?;
    let BotsResponse::Bots(listed) = client
        .request::<Bots>(BotsRequest::List)
        .await
        .map_err(|error| error.to_string())?
    else {
        return Err("unexpected bots response".to_owned());
    };
    let folders = match client.request::<Bots>(BotsRequest::Organization).await {
        Ok(BotsResponse::Organization { folders, .. }) => folders,
        _ => Vec::new(),
    };
    Ok(listed
        .into_iter()
        .map(|item| PeerBot {
            place: peer.name.clone(),
            bot: item.bot.id,
            name: item.bot.spec.name,
            provider: item.bot.spec.provider,
            replying: item.replying,
            local: false,
            avatar: Some(item.bot.spec.avatar),
            folder: item
                .folder
                .and_then(|id| folders.iter().find(|folder| folder.id == id).cloned()),
        })
        .collect())
}

fn merge_peer(peers: &mut Vec<PeerEndpoint>, candidate: PeerEndpoint) {
    if let Some(existing) = peers
        .iter_mut()
        .find(|peer| peer.address == candidate.address)
    {
        if !existing.matches(&candidate.name) {
            existing.aliases.push(candidate.name);
        }
        for alias in candidate.aliases {
            if !existing.matches(&alias) {
                existing.aliases.push(alias);
            }
        }
        return;
    }
    peers.push(candidate);
}

pub fn parse_peer_address(raw: &str) -> Option<SocketAddr> {
    let trimmed = raw.trim();
    trimmed.parse::<SocketAddr>().ok().or_else(|| {
        trimmed
            .parse::<IpAddr>()
            .ok()
            .map(|ip| SocketAddr::new(ip, QUIC_PORT))
    })
}

pub fn parse_env_peers(raw: &str) -> Vec<PeerEndpoint> {
    let mut peers = Vec::new();
    for entry in raw.split(',') {
        let entry = entry.trim();
        if entry.is_empty() {
            continue;
        }
        let (name, addr_str) = match entry.split_once('=') {
            Some((name, addr)) => (name.trim(), addr.trim()),
            None => (entry, entry),
        };
        if name.is_empty() {
            continue;
        }
        if let Some(address) = parse_peer_address(addr_str) {
            merge_peer(
                &mut peers,
                PeerEndpoint {
                    name: name.to_owned(),
                    aliases: Vec::new(),
                    address,
                },
            );
        }
    }
    peers
}

#[cfg(test)]
mod tests {
    use std::net::{IpAddr, Ipv4Addr, SocketAddr};

    use super::*;

    #[test]
    fn parses_peer_addresses_with_default_and_explicit_ports() {
        assert_eq!(
            parse_peer_address("100.64.0.2"),
            Some(SocketAddr::new(
                IpAddr::V4(Ipv4Addr::new(100, 64, 0, 2)),
                QUIC_PORT
            ))
        );
        assert_eq!(
            parse_peer_address("127.0.0.1:45001"),
            Some(SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 45001))
        );
        assert_eq!(parse_peer_address("not-an-ip"), None);
    }

    #[test]
    fn parses_env_peers_and_merges_aliases_for_same_address() {
        let mut peers = parse_env_peers("vps=100.64.0.2, mac=100.64.0.3:62646");
        merge_peer(
            &mut peers,
            PeerEndpoint {
                name: "prod-vps".to_owned(),
                aliases: Vec::new(),
                address: SocketAddr::new(IpAddr::V4(Ipv4Addr::new(100, 64, 0, 2)), QUIC_PORT),
            },
        );
        assert_eq!(peers.len(), 2);
        assert!(peers[0].matches("vps"));
        assert!(peers[0].matches("prod-vps"));
        assert!(peers[1].matches("mac"));
    }
}
