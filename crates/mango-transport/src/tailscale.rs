use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::process::Output;

use serde::{Deserialize, Deserializer};
use tokio::process::Command;

use crate::identity::{IdentityError, IdentitySource, LocalNode, PeerNode, UserId};

#[cfg(target_os = "macos")]
const PROGRAM: &str = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
#[cfg(not(target_os = "macos"))]
const PROGRAM: &str = "tailscale";
const RUNNING: &str = "Running";
const PEER_NOT_FOUND: &str = "peer not found";

pub struct TailscaleCli;

impl IdentitySource for TailscaleCli {
    async fn local(&self) -> Result<LocalNode, IdentityError> {
        let output = tailscale(&["status", "--json", "--peers=false"]).await?;
        read_status(&output)
    }

    async fn whois(&self, peer: SocketAddr) -> Result<Option<UserId>, IdentityError> {
        let output = tailscale(&["whois", "--json", &peer.to_string()]).await?;
        read_whois(&output)
    }

    async fn peers(&self) -> Result<Vec<PeerNode>, IdentityError> {
        let output = tailscale(&["status", "--json"]).await?;
        read_peers(&output)
    }
}

fn null_to_default<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    T: Default + Deserialize<'de>,
    D: Deserializer<'de>,
{
    Option::<T>::deserialize(deserializer).map(Option::unwrap_or_default)
}

#[derive(Deserialize)]
struct Status {
    #[serde(rename = "BackendState")]
    backend_state: String,
    #[serde(rename = "Self")]
    node: StatusNode,
    #[serde(rename = "Peer", default, deserialize_with = "null_to_default")]
    peers: HashMap<String, PeerStatus>,
}

#[derive(Deserialize)]
struct StatusNode {
    #[serde(rename = "UserID")]
    user_id: u64,
    #[serde(rename = "TailscaleIPs", default, deserialize_with = "null_to_default")]
    tailscale_ips: Vec<IpAddr>,
    #[serde(rename = "Tags")]
    tags: Option<Vec<String>>,
}

#[derive(Deserialize)]
struct PeerStatus {
    #[serde(rename = "UserID")]
    user_id: u64,
    #[serde(rename = "HostName", default, deserialize_with = "null_to_default")]
    host_name: String,
    #[serde(rename = "DNSName", default, deserialize_with = "null_to_default")]
    dns_name: String,
    #[serde(rename = "TailscaleIPs", default, deserialize_with = "null_to_default")]
    tailscale_ips: Vec<IpAddr>,
    #[serde(rename = "Online", default, deserialize_with = "null_to_default")]
    online: bool,
    #[serde(rename = "Tags")]
    tags: Option<Vec<String>>,
}

#[derive(Deserialize)]
struct WhoIs {
    #[serde(rename = "Node")]
    node: WhoIsNode,
    #[serde(rename = "UserProfile")]
    user_profile: UserProfile,
}

#[derive(Deserialize)]
struct WhoIsNode {
    #[serde(rename = "Tags")]
    tags: Option<Vec<String>>,
}

#[derive(Deserialize)]
struct UserProfile {
    #[serde(rename = "ID")]
    id: u64,
}

async fn tailscale(args: &[&str]) -> Result<Output, IdentityError> {
    Command::new(PROGRAM)
        .env("TAILSCALE_BE_CLI", "1")
        .args(args)
        .output()
        .await
        .map_err(IdentityError::Spawn)
}

fn command_error(command: &'static str, output: &Output) -> IdentityError {
    IdentityError::Command {
        command,
        stderr: String::from_utf8_lossy(&output.stderr).trim().to_owned(),
    }
}

fn is_tagged(tags: Option<&[String]>) -> bool {
    tags.is_some_and(|tags| !tags.is_empty())
}

fn read_status(output: &Output) -> Result<LocalNode, IdentityError> {
    if !output.status.success() {
        return Err(command_error("status", output));
    }
    let status: Status = serde_json::from_slice(&output.stdout)?;
    if status.backend_state != RUNNING {
        return Err(IdentityError::NotRunning(status.backend_state));
    }
    if is_tagged(status.node.tags.as_deref()) {
        return Err(IdentityError::TaggedNode);
    }
    let ipv4 = status
        .node
        .tailscale_ips
        .iter()
        .find_map(|ip| match ip {
            IpAddr::V4(ipv4) => Some(*ipv4),
            IpAddr::V6(_) => None,
        })
        .ok_or(IdentityError::NoIpv4)?;
    Ok(LocalNode {
        user: UserId(status.node.user_id),
        ipv4,
    })
}

fn first_ipv4(ips: &[IpAddr]) -> Option<Ipv4Addr> {
    ips.iter().find_map(|ip| match ip {
        IpAddr::V4(ipv4) => Some(*ipv4),
        IpAddr::V6(_) => None,
    })
}

fn peer_label(dns_name: &str, host_name: &str, ipv4: Ipv4Addr) -> String {
    let from_dns = dns_name
        .trim_end_matches('.')
        .split('.')
        .next()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let from_host = Some(host_name.trim()).filter(|value| !value.is_empty());
    from_dns
        .or(from_host)
        .map(str::to_ascii_lowercase)
        .unwrap_or_else(|| ipv4.to_string())
}

fn read_peers(output: &Output) -> Result<Vec<PeerNode>, IdentityError> {
    if !output.status.success() {
        return Err(command_error("status", output));
    }
    let status: Status = serde_json::from_slice(&output.stdout)?;
    if status.backend_state != RUNNING {
        return Err(IdentityError::NotRunning(status.backend_state));
    }
    if is_tagged(status.node.tags.as_deref()) {
        return Err(IdentityError::TaggedNode);
    }
    let owner = status.node.user_id;
    let mut peers: Vec<PeerNode> = status
        .peers
        .into_values()
        .filter(|peer| peer.user_id == owner && !is_tagged(peer.tags.as_deref()) && peer.online)
        .filter_map(|peer| {
            let ipv4 = first_ipv4(&peer.tailscale_ips)?;
            Some(PeerNode {
                name: peer_label(&peer.dns_name, &peer.host_name, ipv4),
                ipv4,
                online: peer.online,
            })
        })
        .collect();
    peers.sort_by(|left, right| left.name.cmp(&right.name).then(left.ipv4.cmp(&right.ipv4)));
    Ok(peers)
}

fn read_whois(output: &Output) -> Result<Option<UserId>, IdentityError> {
    if !output.status.success() {
        if String::from_utf8_lossy(&output.stderr).trim() == PEER_NOT_FOUND {
            return Ok(None);
        }
        return Err(command_error("whois", output));
    }
    let whois: WhoIs = serde_json::from_slice(&output.stdout)?;
    if is_tagged(whois.node.tags.as_deref()) {
        return Ok(None);
    }
    Ok(Some(UserId(whois.user_profile.id)))
}

#[cfg(test)]
mod tests {
    use std::net::Ipv4Addr;
    use std::os::unix::process::ExitStatusExt;
    use std::process::{ExitStatus, Output};

    use super::{read_peers, read_status, read_whois};
    use crate::identity::{IdentityError, LocalNode, PeerNode, UserId};

    const OWNER: u64 = 1001;
    const EXIT_ONE: i32 = 1 << 8;

    fn output(code: i32, stdout: &str, stderr: &str) -> Output {
        Output {
            status: ExitStatus::from_raw(code),
            stdout: stdout.as_bytes().to_vec(),
            stderr: stderr.as_bytes().to_vec(),
        }
    }

    fn status_json(state: &str, tags: &str) -> String {
        format!(
            r#"{{"BackendState":"{state}","Self":{{"UserID":{OWNER},"TailscaleIPs":["fd7a:115c:a1e0::1","100.64.0.1"]{tags}}}}}"#
        )
    }

    fn whois_json(user: u64, tags: &str) -> String {
        format!(r#"{{"Node":{{"ID":7{tags}}},"UserProfile":{{"ID":{user},"LoginName":"x"}}}}"#)
    }

    #[test]
    fn status_of_untagged_running_node_gives_user_and_ipv4() {
        let local = read_status(&output(0, &status_json("Running", ""), "")).unwrap();
        assert_eq!(
            local,
            LocalNode {
                user: UserId(OWNER),
                ipv4: Ipv4Addr::new(100, 64, 0, 1)
            }
        );
    }

    #[test]
    fn status_of_tagged_node_is_refused() {
        let json = status_json("Running", r#","Tags":["tag:server"]"#);
        let error = read_status(&output(0, &json, "")).unwrap_err();
        assert!(matches!(error, IdentityError::TaggedNode));
    }

    #[test]
    fn status_of_stopped_backend_is_refused() {
        let error = read_status(&output(0, &status_json("Stopped", ""), "")).unwrap_err();
        assert!(matches!(error, IdentityError::NotRunning(state) if state == "Stopped"));
    }

    #[test]
    fn whois_of_user_device_gives_its_user() {
        let user = read_whois(&output(0, &whois_json(OWNER, ""), "")).unwrap();
        assert_eq!(user, Some(UserId(OWNER)));
    }

    #[test]
    fn whois_of_tagged_device_gives_no_user() {
        let json = whois_json(OWNER, r#","Tags":["tag:mullvad-exit-node"]"#);
        assert_eq!(read_whois(&output(0, &json, "")).unwrap(), None);
    }

    #[test]
    fn whois_of_unknown_peer_gives_no_user() {
        let unknown = output(EXIT_ONE, "", "peer not found\n");
        assert_eq!(read_whois(&unknown).unwrap(), None);
    }

    #[test]
    fn whois_failure_is_an_error() {
        let failed = output(EXIT_ONE, "", "failed to connect to local tailscaled\n");
        assert!(matches!(
            read_whois(&failed).unwrap_err(),
            IdentityError::Command {
                command: "whois",
                ..
            }
        ));
    }

    #[test]
    fn peers_include_only_online_untagged_owner_devices() {
        let json = format!(
            r#"{{"BackendState":"Running","Self":{{"UserID":{OWNER},"TailscaleIPs":["100.64.0.1"]}},"Peer":{{
                "p1":{{"UserID":{OWNER},"HostName":"VPS","DNSName":"vps.tail123.ts.net.","TailscaleIPs":["fd7a::2","100.64.0.2"],"Online":true}},
                "p2":{{"UserID":{OWNER},"HostName":"OfflineMac","DNSName":"","TailscaleIPs":["100.64.0.3"],"Online":false}},
                "p3":{{"UserID":9999,"HostName":"Other","DNSName":"other.ts.net.","TailscaleIPs":["100.64.0.4"],"Online":true}},
                "p4":{{"UserID":{OWNER},"HostName":"Tagged","DNSName":"tagged.ts.net.","TailscaleIPs":["100.64.0.5"],"Online":true,"Tags":["tag:ci"]}},
                "p5":{{"UserID":{OWNER},"HostName":"BackupBox","DNSName":"","TailscaleIPs":["100.64.0.6"],"Online":true}}
            }}}}"#
        );
        let peers = read_peers(&output(0, &json, "")).unwrap();
        assert_eq!(
            peers,
            vec![
                PeerNode {
                    name: "backupbox".to_owned(),
                    ipv4: Ipv4Addr::new(100, 64, 0, 6),
                    online: true,
                },
                PeerNode {
                    name: "vps".to_owned(),
                    ipv4: Ipv4Addr::new(100, 64, 0, 2),
                    online: true,
                },
            ]
        );
    }

    #[test]
    fn status_with_null_peer_map_gives_local_node() {
        let json = format!(
            r#"{{"BackendState":"Running","Self":{{"UserID":{OWNER},"TailscaleIPs":["100.64.0.1"],"Tags":null}},"Peer":null}}"#
        );
        let local = read_status(&output(0, &json, "")).unwrap();
        assert_eq!(
            local,
            LocalNode {
                user: UserId(OWNER),
                ipv4: Ipv4Addr::new(100, 64, 0, 1),
            }
        );
    }

    #[test]
    fn status_with_null_self_ips_returns_no_ipv4() {
        let json = format!(
            r#"{{"BackendState":"Running","Self":{{"UserID":{OWNER},"TailscaleIPs":null}},"Peer":null}}"#
        );
        let error = read_status(&output(0, &json, "")).unwrap_err();
        assert!(matches!(error, IdentityError::NoIpv4));
    }

    #[test]
    fn peers_with_null_peer_map_returns_empty_vec() {
        let json = format!(
            r#"{{"BackendState":"Running","Self":{{"UserID":{OWNER},"TailscaleIPs":["100.64.0.1"]}},"Peer":null}}"#
        );
        let peers = read_peers(&output(0, &json, "")).unwrap();
        assert!(peers.is_empty());
    }

    #[test]
    fn peers_handle_null_optional_fields_gracefully() {
        let json = format!(
            r#"{{"BackendState":"Running","Self":{{"UserID":{OWNER},"TailscaleIPs":["100.64.0.1"]}},"Peer":{{
                "p1":{{"UserID":{OWNER},"HostName":null,"DNSName":null,"TailscaleIPs":null,"Online":true,"Tags":null}},
                "p2":{{"UserID":{OWNER},"HostName":null,"DNSName":null,"TailscaleIPs":["100.64.0.2"],"Online":null,"Tags":null}},
                "p3":{{"UserID":{OWNER},"HostName":null,"DNSName":null,"TailscaleIPs":["100.64.0.3"],"Online":true,"Tags":null}}
            }}}}"#
        );
        let peers = read_peers(&output(0, &json, "")).unwrap();
        assert_eq!(
            peers,
            vec![PeerNode {
                name: "100.64.0.3".to_owned(),
                ipv4: Ipv4Addr::new(100, 64, 0, 3),
                online: true,
            }]
        );
    }
}
