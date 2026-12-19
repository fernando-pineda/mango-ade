use std::path::Path;

use mango_protocol::bots::{Folder, PeerBot};
use serde::Deserialize;
use sysinfo::System;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfiguredPeer {
    pub name: String,
    pub aliases: Vec<String>,
    pub address: String,
}

#[derive(Default, Deserialize)]
struct PeersConfigFile {
    host: Option<HostSection>,
    #[serde(default)]
    hosts: Vec<AdditionalHostSection>,
    local: Option<LocalSection>,
    #[serde(default)]
    peers: Vec<PeerSection>,
}

#[derive(Deserialize)]
struct HostSection {
    address: String,
    name: Option<String>,
}

#[derive(Deserialize)]
struct AdditionalHostSection {
    id: Option<String>,
    name: Option<String>,
    address: String,
}

#[derive(Deserialize)]
struct LocalSection {
    name: Option<String>,
}

#[derive(Deserialize)]
struct PeerSection {
    name: String,
    address: String,
}

pub fn read_configured_peers(config_path: &Path) -> Vec<ConfiguredPeer> {
    let Ok(text) = std::fs::read_to_string(config_path) else {
        return Vec::new();
    };
    parse_configured_peers(&text)
}

pub fn read_local_place_name(config_path: &Path) -> Option<String> {
    let text = std::fs::read_to_string(config_path).ok()?;
    let file: PeersConfigFile = toml::from_str(&text).ok()?;
    file.local
        .and_then(|local| local.name)
        .map(|name| name.trim().to_owned())
        .filter(|name| !name.is_empty())
}

pub fn local_hostname() -> Option<String> {
    let raw = System::host_name().ok()?;
    let trimmed = raw.trim();
    let stripped = trimmed
        .strip_suffix(".local")
        .unwrap_or(trimmed)
        .trim()
        .to_ascii_lowercase();
    (!stripped.is_empty()).then_some(stripped)
}

pub(crate) fn parse_configured_peers(text: &str) -> Vec<ConfiguredPeer> {
    let Ok(file) = toml::from_str::<PeersConfigFile>(text) else {
        return Vec::new();
    };
    let mut result = Vec::new();
    if let Some(host) = file.host {
        let address = host.address.trim().to_owned();
        if !address.is_empty() {
            let name = host
                .name
                .map(|value| value.trim().to_owned())
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| "host".to_owned());
            let mut aliases = Vec::new();
            if !name.eq_ignore_ascii_case("host") {
                aliases.push("host".to_owned());
            }
            result.push(ConfiguredPeer {
                name,
                aliases,
                address,
            });
        }
    }
    for host in file.hosts {
        let address = host.address.trim().to_owned();
        if address.is_empty() {
            continue;
        }
        let id = host
            .id
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty());
        let name = host
            .name
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
            .or_else(|| id.clone())
            .unwrap_or_else(|| address.clone());
        let mut aliases = Vec::new();
        if let Some(id) = id
            && !name.eq_ignore_ascii_case(&id)
        {
            aliases.push(id);
        }
        result.push(ConfiguredPeer {
            name,
            aliases,
            address,
        });
    }
    for peer in file.peers {
        let name = peer.name.trim().to_owned();
        let address = peer.address.trim().to_owned();
        if !name.is_empty() && !address.is_empty() {
            result.push(ConfiguredPeer {
                name,
                aliases: Vec::new(),
                address,
            });
        }
    }
    result
}

pub(crate) fn resolve_target<'a>(bots: &'a [PeerBot], target: &str) -> Result<&'a PeerBot, String> {
    let target = target.trim();
    if target.is_empty() {
        return Err("target bot is empty".to_owned());
    }
    if let Some((place_part, bot_part)) = target.split_once(':') {
        let place_part = place_part.trim();
        let bot_part = bot_part.trim();
        if place_part.is_empty() || bot_part.is_empty() {
            return Err(format!(
                "invalid bot address {target:?}; use place:id or place:name"
            ));
        }
        let place_matches: Vec<&PeerBot> = bots
            .iter()
            .filter(|bot| {
                bot.place.eq_ignore_ascii_case(place_part)
                    || (place_part.eq_ignore_ascii_case("local") && bot.local)
            })
            .collect();
        if let Ok(id) = bot_part.parse::<u64>() {
            return place_matches
                .into_iter()
                .find(|bot| bot.bot.0 == id)
                .ok_or_else(|| {
                    format!("no bot matching {target:?}; call bots to list available bots")
                });
        }
        let matched: Vec<&PeerBot> = place_matches
            .into_iter()
            .filter(|bot| bot.name.eq_ignore_ascii_case(bot_part))
            .collect();
        return single_match(target, matched);
    }
    if let Ok(id) = target.parse::<u64>() {
        if let Some(local) = bots.iter().find(|bot| bot.local && bot.bot.0 == id) {
            return Ok(local);
        }
        let matched: Vec<&PeerBot> = bots.iter().filter(|bot| bot.bot.0 == id).collect();
        return single_match(target, matched);
    }
    let matched: Vec<&PeerBot> = bots
        .iter()
        .filter(|bot| bot.name.eq_ignore_ascii_case(target))
        .collect();
    single_match(target, matched)
}

fn single_match<'a>(target: &str, matched: Vec<&'a PeerBot>) -> Result<&'a PeerBot, String> {
    match matched.as_slice() {
        [] => Err(format!(
            "no bot matching {target:?}; call bots to list available bots"
        )),
        [only] => Ok(*only),
        many => {
            let candidates = many
                .iter()
                .map(|bot| format!("{}:{} ({})", bot.place, bot.bot.0, bot.name))
                .collect::<Vec<_>>()
                .join(", ");
            Err(format!(
                "ambiguous bot {target:?}; specify one of: {candidates}"
            ))
        }
    }
}

pub(crate) fn format_peer_bots(bots: &[PeerBot], local_folders: &[Folder]) -> String {
    let folders = if local_folders.is_empty() {
        "folders on this machine: none".to_owned()
    } else {
        let listed = local_folders
            .iter()
            .map(|folder| format!("{} (folder_id={})", folder.name, folder.id.0))
            .collect::<Vec<_>>()
            .join(", ");
        format!("folders on this machine: {listed}")
    };
    if bots.is_empty() {
        return format!("no bots\n{folders}");
    }
    let mut lines: Vec<String> = bots
        .iter()
        .map(|bot| {
            let state = if bot.replying { "replying" } else { "idle" };
            let locality = if bot.local { "local" } else { "remote" };
            let folder = match &bot.folder {
                Some(folder) => format!("folder_id={} folder_name={}", folder.id.0, folder.name),
                None => "folder_id=null folder_name=null".to_owned(),
            };
            format!(
                "{}:{}  {}  provider={}  state={}  {}  ({})",
                bot.place, bot.bot.0, bot.name, bot.provider, state, folder, locality
            )
        })
        .collect();
    lines.push(folders);
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use mango_protocol::bots::BotId;

    use super::*;

    fn sample_bots() -> Vec<PeerBot> {
        vec![
            PeerBot {
                place: "mac".to_owned(),
                bot: BotId(1),
                name: "Alpha".to_owned(),
                provider: "provider-a".to_owned(),
                replying: false,
                local: true,
                avatar: None,
                folder: None,
            },
            PeerBot {
                place: "vps".to_owned(),
                bot: BotId(1),
                name: "Beta".to_owned(),
                provider: "provider-b".to_owned(),
                replying: true,
                local: false,
                avatar: None,
                folder: None,
            },
            PeerBot {
                place: "vps".to_owned(),
                bot: BotId(2),
                name: "Alpha".to_owned(),
                provider: "provider-c".to_owned(),
                replying: false,
                local: false,
                avatar: None,
                folder: None,
            },
        ]
    }

    #[test]
    fn resolves_by_place_id_place_name_local_id_and_unique_name() {
        let bots = sample_bots();
        assert_eq!(resolve_target(&bots, "vps:1").unwrap().name, "Beta");
        assert_eq!(resolve_target(&bots, "VPS:beta").unwrap().bot, BotId(1));
        assert_eq!(resolve_target(&bots, "local:1").unwrap().place, "mac");
        assert_eq!(resolve_target(&bots, "1").unwrap().place, "mac");
        assert_eq!(resolve_target(&bots, "Beta").unwrap().place, "vps");
    }

    #[test]
    fn listed_bots_show_their_folder_and_the_local_folders() {
        let mut bots = sample_bots();
        bots[0].folder = Some(Folder {
            id: mango_protocol::bots::FolderId(3),
            name: "Ops".to_owned(),
        });
        let listed = format_peer_bots(
            &bots,
            &[Folder {
                id: mango_protocol::bots::FolderId(3),
                name: "Ops".to_owned(),
            }],
        );
        let lines: Vec<&str> = listed.lines().collect();
        assert!(lines[0].contains("folder_id=3 folder_name=Ops"), "{listed}");
        assert!(
            lines[1].contains("folder_id=null folder_name=null"),
            "{listed}"
        );
        assert_eq!(lines[3], "folders on this machine: Ops (folder_id=3)");
        assert_eq!(
            format_peer_bots(&[], &[]),
            "no bots\nfolders on this machine: none"
        );
    }

    #[test]
    fn rejects_ambiguous_name_across_places() {
        let bots = sample_bots();
        let error = resolve_target(&bots, "Alpha").unwrap_err();
        assert!(error.contains("mac:1"));
        assert!(error.contains("vps:2"));
    }

    #[test]
    fn parses_host_and_peers_from_config_toml() {
        let peers = parse_configured_peers(
            r#"
            [host]
            address = "100.64.0.2"
            name = "vps"

            [[peers]]
            name = "studio"
            address = "100.64.0.9:62646"
            "#,
        );
        assert_eq!(
            peers,
            vec![
                ConfiguredPeer {
                    name: "vps".to_owned(),
                    aliases: vec!["host".to_owned()],
                    address: "100.64.0.2".to_owned(),
                },
                ConfiguredPeer {
                    name: "studio".to_owned(),
                    aliases: Vec::new(),
                    address: "100.64.0.9:62646".to_owned(),
                },
            ]
        );
    }

    #[test]
    fn parses_additional_hosts_alongside_host_and_peers() {
        let peers = parse_configured_peers(
            r#"
            [host]
            address = "100.64.0.2"
            name = "vps"

            [[hosts]]
            id = "studio"
            address = "100.64.0.3"

            [[hosts]]
            id = "render"
            name = "Render box"
            address = "100.64.0.4:62646"

            [[hosts]]
            id = "vps"
            name = "vps"
            address = "100.64.0.5"

            [[peers]]
            name = "peer"
            address = "100.64.0.9:62646"
            "#,
        );
        assert_eq!(
            peers,
            vec![
                ConfiguredPeer {
                    name: "vps".to_owned(),
                    aliases: vec!["host".to_owned()],
                    address: "100.64.0.2".to_owned(),
                },
                ConfiguredPeer {
                    name: "studio".to_owned(),
                    aliases: Vec::new(),
                    address: "100.64.0.3".to_owned(),
                },
                ConfiguredPeer {
                    name: "Render box".to_owned(),
                    aliases: vec!["render".to_owned()],
                    address: "100.64.0.4:62646".to_owned(),
                },
                ConfiguredPeer {
                    name: "vps".to_owned(),
                    aliases: Vec::new(),
                    address: "100.64.0.5".to_owned(),
                },
                ConfiguredPeer {
                    name: "peer".to_owned(),
                    aliases: Vec::new(),
                    address: "100.64.0.9:62646".to_owned(),
                },
            ]
        );
    }
}
