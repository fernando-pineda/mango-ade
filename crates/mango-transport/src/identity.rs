use std::future::Future;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UserId(pub u64);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LocalNode {
    pub user: UserId,
    pub ipv4: Ipv4Addr,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeerNode {
    pub name: String,
    pub ipv4: Ipv4Addr,
    pub online: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum IdentityError {
    #[error("could not run tailscale: {0}")]
    Spawn(std::io::Error),
    #[error("tailscale {command} failed: {stderr}")]
    Command {
        command: &'static str,
        stderr: String,
    },
    #[error("unexpected tailscale output: {0}")]
    Parse(#[from] serde_json::Error),
    #[error("tailscale is not running (state {0})")]
    NotRunning(String),
    #[error("this node is tagged, so its user id does not identify the owner")]
    TaggedNode,
    #[error("this node has no Tailscale IPv4 address")]
    NoIpv4,
}

pub trait IdentitySource: Send + Sync + 'static {
    fn local(&self) -> impl Future<Output = Result<LocalNode, IdentityError>> + Send;
    fn whois(
        &self,
        peer: SocketAddr,
    ) -> impl Future<Output = Result<Option<UserId>, IdentityError>> + Send;
    fn peers(&self) -> impl Future<Output = Result<Vec<PeerNode>, IdentityError>> + Send {
        async { Ok(Vec::new()) }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Peer {
    OwnDevice,
    ThisHost,
    Stranger,
}

pub(crate) async fn classify<I: IdentitySource>(
    identity: &I,
    peer: SocketAddr,
) -> Result<Peer, IdentityError> {
    let local = identity.local().await?;
    if peer.ip() == IpAddr::V4(local.ipv4) {
        return Ok(Peer::ThisHost);
    }
    Ok(match identity.whois(peer).await? {
        Some(user) if user == local.user => Peer::OwnDevice,
        _ => Peer::Stranger,
    })
}
