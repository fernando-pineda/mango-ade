use std::net::{IpAddr, SocketAddr};
use std::process::Output;

use serde::Deserialize;
use tokio::process::Command;

use crate::identity::{IdentityError, IdentitySource, LocalNode, UserId};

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
}

#[derive(Deserialize)]
struct Status {
    #[serde(rename = "BackendState")]
    backend_state: String,
    #[serde(rename = "Self")]
    node: StatusNode,
}

#[derive(Deserialize)]
struct StatusNode {
    #[serde(rename = "UserID")]
    user_id: u64,
    #[serde(rename = "TailscaleIPs")]
    tailscale_ips: Vec<IpAddr>,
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

    use super::{read_status, read_whois};
    use crate::identity::{IdentityError, LocalNode, UserId};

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
}
