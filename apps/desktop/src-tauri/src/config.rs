use std::io::Write;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};

use mango_client::{Client, ClientError};
use mango_host::is_skill_folder;
#[cfg(target_os = "ios")]
use std::net::Ipv4Addr;
#[cfg(target_os = "ios")]
use std::sync::OnceLock;

use mango_transport::{HostCredentialPaths, QUIC_PORT};
#[cfg(target_os = "ios")]
use mango_transport::{IdentityError, IdentitySource, LocalNode, UserId};
#[cfg(not(target_os = "ios"))]
use mango_transport::{TailscaleCli, default_config_path, default_socket_path};
use serde::{Deserialize, Serialize};
use toml::Table;
use toml_edit::{Array, DocumentMut, InlineTable, Item, TableLike};

const DEFAULT_SKILL_FOLDER: &str = "~/.claude/skills/mango";
const USAGE_MOD: &str = "subscription-usage";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PlaceId {
    Host,
    Local,
}

impl PlaceId {
    const fn name(self) -> &'static str {
        match self {
            Self::Host => "host",
            Self::Local => "local",
        }
    }
}

#[derive(Debug, Clone)]
pub enum Target {
    #[cfg(not(target_os = "ios"))]
    Unix(PathBuf),
    Quic {
        address: SocketAddr,
        credential: HostCredentialPaths,
    },
}

#[cfg(target_os = "ios")]
static IOS_CONFIG_DIR: OnceLock<PathBuf> = OnceLock::new();

#[cfg(target_os = "ios")]
pub fn set_config_dir(dir: PathBuf) {
    let _ = IOS_CONFIG_DIR.set(dir);
}

#[cfg(target_os = "ios")]
struct IosTailscaleIdentity;

#[cfg(target_os = "ios")]
impl IdentitySource for IosTailscaleIdentity {
    async fn local(&self) -> Result<LocalNode, IdentityError> {
        Ok(LocalNode {
            user: UserId(1),
            ipv4: Ipv4Addr::UNSPECIFIED,
        })
    }

    async fn whois(&self, peer: SocketAddr) -> Result<Option<UserId>, IdentityError> {
        Ok(is_tailscale_ip(peer.ip()).then_some(UserId(1)))
    }
}

#[cfg(any(target_os = "ios", test))]
pub fn is_tailscale_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [first, second, ..] = v4.octets();
            first == 100 && (64..=127).contains(&second)
        }
        IpAddr::V6(v6) => {
            let [s0, s1, s2, ..] = v6.segments();
            s0 == 0xfd7a && s1 == 0x115c && s2 == 0xa1e0
        }
    }
}

impl Target {
    pub async fn connect(&self) -> Result<Client, ClientError> {
        match self {
            #[cfg(not(target_os = "ios"))]
            Self::Unix(path) => Client::connect_unix(path).await,
            Self::Quic {
                address,
                credential,
            } => {
                #[cfg(target_os = "ios")]
                {
                    Client::connect_quic(&IosTailscaleIdentity, *address, credential).await
                }
                #[cfg(not(target_os = "ios"))]
                {
                    Client::connect_quic(&TailscaleCli, *address, credential).await
                }
            }
        }
    }
}

pub struct PlaceConfig {
    pub id: PlaceId,
    pub label: String,
    pub target: Result<Target, String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub host: Option<HostEntry>,
    pub host_error: Option<String>,
    pub skill_folders: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostEntry {
    pub address: String,
    pub name: Option<String>,
}

#[derive(Default, Deserialize)]
struct ConfigFile {
    host: Option<HostEntry>,
    skill: Option<SkillSection>,
    mods: Option<Table>,
}

#[derive(Deserialize)]
struct SkillSection {
    folders: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UsageCommand {
    pub place: PlaceId,
    pub command: String,
}

#[derive(Debug, thiserror::Error)]
pub enum ConfigError {
    #[error("cannot read {path}: {source}")]
    Read {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error("invalid {path}: {source}")]
    Parse {
        path: PathBuf,
        source: toml::de::Error,
    },
    #[error("invalid {path}: {source}")]
    Edit {
        path: PathBuf,
        source: toml_edit::TomlError,
    },
    #[error("cannot write {path}: {source}")]
    Write {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error("{0} must be a table")]
    NotATable(&'static str),
    #[error("{0} must be a list of strings")]
    NotAList(&'static str),
    #[error("invalid host address {0}, expected an IP address with an optional port")]
    Address(String),
    #[error("invalid skill folder {0}, expected a path that starts with ~/ or / and has no ..")]
    Folder(String),
    #[error("at least one skill folder is needed")]
    NoFolders,
    #[error("a usage command needs a name")]
    NoCommandName,
    #[error("the usage command {0} is empty")]
    EmptyCommand(String),
    #[error(transparent)]
    ConfigPath(#[from] mango_transport::ConfigPathError),
    #[error(transparent)]
    SocketPath(#[from] mango_transport::SocketPathError),
}

pub fn config_path() -> Result<PathBuf, ConfigError> {
    #[cfg(target_os = "ios")]
    {
        IOS_CONFIG_DIR
            .get()
            .map(|dir| dir.join("config.toml"))
            .ok_or(ConfigError::ConfigPath(mango_transport::ConfigPathError))
    }
    #[cfg(not(target_os = "ios"))]
    {
        Ok(default_config_path()?)
    }
}

fn credential_paths() -> Result<HostCredentialPaths, ConfigError> {
    #[cfg(target_os = "ios")]
    {
        Ok(HostCredentialPaths::beside(
            &config_path()?.with_file_name("mango.sock"),
        ))
    }
    #[cfg(not(target_os = "ios"))]
    {
        Ok(HostCredentialPaths::beside(&default_socket_path()?))
    }
}

pub fn load() -> Vec<PlaceConfig> {
    let host = match read() {
        Ok(file) => file.host.map(|host| host_config(&host)),
        Err(error) => Some(invalid_host(&error)),
    };
    #[cfg(target_os = "ios")]
    {
        host.into_iter().collect()
    }
    #[cfg(not(target_os = "ios"))]
    {
        let local = PlaceConfig {
            id: PlaceId::Local,
            label: local_label().to_owned(),
            target: default_socket_path()
                .map(Target::Unix)
                .map_err(|error| error.to_string()),
        };
        host.into_iter().chain([local]).collect()
    }
}

pub fn settings() -> Settings {
    match read() {
        Ok(file) => Settings {
            host: file.host,
            host_error: None,
            skill_folders: folders(file.skill),
        },
        Err(error) => Settings {
            host: None,
            host_error: Some(error.to_string()),
            skill_folders: folders(None),
        },
    }
}

pub fn skill_folders() -> Result<Vec<String>, ConfigError> {
    read().map(|file| folders(file.skill))
}

pub fn mod_configs() -> Result<Table, ConfigError> {
    read().map(|file| file.mods.unwrap_or_default())
}

pub struct SavedHost {
    pub config: PlaceConfig,
    pub moved: bool,
}

pub fn save_host(address: &str, name: &str) -> Result<SavedHost, ConfigError> {
    let (host, moved) = write_host(&config_path()?, address, name)?;
    Ok(SavedHost {
        config: host_config(&host),
        moved,
    })
}

pub fn save_skill_folders(folders: &[String]) -> Result<Vec<String>, ConfigError> {
    write_skill_folders(&config_path()?, folders)
}

pub fn save_usage_shown(id: &str, shown: bool) -> Result<(), ConfigError> {
    write_usage_shown(&config_path()?, id, shown)
}

pub fn save_usage_command(name: &str, command: Option<&UsageCommand>) -> Result<(), ConfigError> {
    write_usage_command(&config_path()?, name, command)
}

#[cfg(not(target_os = "ios"))]
fn local_label() -> &'static str {
    if cfg!(target_os = "macos") {
        "mac"
    } else {
        "local"
    }
}

fn folders(skill: Option<SkillSection>) -> Vec<String> {
    skill.map_or_else(
        || vec![DEFAULT_SKILL_FOLDER.to_owned()],
        |skill| skill.folders,
    )
}

fn host_config(host: &HostEntry) -> PlaceConfig {
    let label = host.name.clone().unwrap_or_else(|| "host".to_owned());
    match quic_target(&host.address) {
        Ok(target) => PlaceConfig {
            id: PlaceId::Host,
            label,
            target: Ok(target),
        },
        Err(error) => PlaceConfig {
            id: PlaceId::Host,
            label,
            target: Err(error.to_string()),
        },
    }
}

fn invalid_host(error: &ConfigError) -> PlaceConfig {
    PlaceConfig {
        id: PlaceId::Host,
        label: "host".to_owned(),
        target: Err(error.to_string()),
    }
}

fn quic_target(address: &str) -> Result<Target, ConfigError> {
    Ok(Target::Quic {
        address: parse_address(address)?,
        credential: credential_paths()?,
    })
}

fn read() -> Result<ConfigFile, ConfigError> {
    read_at(&config_path()?)
}

fn read_at(path: &Path) -> Result<ConfigFile, ConfigError> {
    let Some(text) = read_text(path)? else {
        return Ok(ConfigFile::default());
    };
    toml::from_str(&text).map_err(|source| ConfigError::Parse {
        path: path.to_owned(),
        source,
    })
}

fn read_text(path: &Path) -> Result<Option<String>, ConfigError> {
    match std::fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(source) => Err(ConfigError::Read {
            path: path.to_owned(),
            source,
        }),
    }
}

fn write_host(path: &Path, address: &str, name: &str) -> Result<(HostEntry, bool), ConfigError> {
    let address = address.trim();
    parse_address(address)?;
    let name = Some(name.trim()).filter(|name| !name.is_empty());
    let mut moved = true;
    edit(path, |root| {
        let host = section(root, "host")?;
        moved = host.get("address").and_then(Item::as_str) != Some(address);
        host.insert("address", toml_edit::value(address));
        match name {
            Some(name) => host.insert("name", toml_edit::value(name)),
            None => host.remove("name"),
        };
        Ok(())
    })?;
    let host = HostEntry {
        address: address.to_owned(),
        name: name.map(str::to_owned),
    };
    Ok((host, moved))
}

fn write_skill_folders(path: &Path, folders: &[String]) -> Result<Vec<String>, ConfigError> {
    let mut kept: Vec<String> = Vec::new();
    for folder in folders.iter().map(|folder| folder.trim()) {
        if !folder.is_empty() && !kept.iter().any(|known| known == folder) {
            kept.push(folder.to_owned());
        }
    }
    if kept.is_empty() {
        return Err(ConfigError::NoFolders);
    }
    if let Some(folder) = kept.iter().find(|folder| !is_skill_folder(folder)) {
        return Err(ConfigError::Folder(folder.clone()));
    }
    edit(path, |root| {
        section(root, "skill")?.insert("folders", toml_edit::value(strings(&kept)));
        Ok(())
    })?;
    Ok(kept)
}

fn write_usage_shown(path: &Path, id: &str, shown: bool) -> Result<(), ConfigError> {
    edit(path, |root| {
        let usage = usage_section(root)?;
        let mut hidden = match usage.get("hidden") {
            None => Vec::new(),
            Some(item) => item
                .as_array()
                .and_then(|ids| {
                    ids.iter()
                        .map(|id| id.as_str().map(str::to_owned))
                        .collect::<Option<Vec<_>>>()
                })
                .ok_or(ConfigError::NotAList("hidden"))?,
        };
        hidden.retain(|known| known != id);
        if !shown {
            hidden.push(id.to_owned());
        }
        usage.insert("hidden", toml_edit::value(strings(&hidden)));
        Ok(())
    })
}

fn write_usage_command(
    path: &Path,
    name: &str,
    command: Option<&UsageCommand>,
) -> Result<(), ConfigError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(ConfigError::NoCommandName);
    }
    let entry = command
        .map(|command| {
            let line = command.command.trim();
            if line.is_empty() {
                return Err(ConfigError::EmptyCommand(name.to_owned()));
            }
            let mut entry = InlineTable::new();
            entry.insert("place", command.place.name().into());
            entry.insert("command", line.into());
            Ok(entry)
        })
        .transpose()?;
    edit(path, |root| {
        let commands = section(usage_section(root)?, "commands")?;
        match entry {
            Some(entry) => commands.insert(name, toml_edit::value(entry)),
            None => commands.remove(name),
        };
        Ok(())
    })
}

fn strings(values: &[String]) -> Array {
    values.iter().map(String::as_str).collect()
}

fn usage_section(root: &mut dyn TableLike) -> Result<&mut dyn TableLike, ConfigError> {
    section(section(root, "mods")?, USAGE_MOD)
}

fn edit(
    path: &Path,
    change: impl FnOnce(&mut dyn TableLike) -> Result<(), ConfigError>,
) -> Result<(), ConfigError> {
    let mut document = match read_text(path)? {
        Some(text) => text
            .parse::<DocumentMut>()
            .map_err(|source| ConfigError::Edit {
                path: path.to_owned(),
                source,
            })?,
        None => DocumentMut::new(),
    };
    change(document.as_table_mut())?;
    let write_error = |source| ConfigError::Write {
        path: path.to_owned(),
        source,
    };
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(write_error)?;
    }
    let target = match std::fs::canonicalize(path) {
        Ok(real) => real,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => path.to_owned(),
        Err(source) => return Err(write_error(source)),
    };
    let staged = target.with_extension("toml.new");
    let written = std::fs::File::create(&staged).and_then(|mut file| {
        file.write_all(document.to_string().as_bytes())?;
        file.sync_all()?;
        std::fs::rename(&staged, &target)
    });
    if written.is_err() {
        let _ = std::fs::remove_file(&staged);
    }
    written.map_err(write_error)
}

fn section<'a>(
    table: &'a mut dyn TableLike,
    name: &'static str,
) -> Result<&'a mut dyn TableLike, ConfigError> {
    if !table.contains_key(name) {
        let mut fresh = toml_edit::Table::new();
        fresh.set_implicit(true);
        table.insert(name, Item::Table(fresh));
    }
    table
        .get_mut(name)
        .and_then(Item::as_table_like_mut)
        .ok_or(ConfigError::NotATable(name))
}

fn parse_address(value: &str) -> Result<SocketAddr, ConfigError> {
    value
        .parse::<SocketAddr>()
        .or_else(|_| {
            value
                .parse::<IpAddr>()
                .map(|ip| SocketAddr::new(ip, QUIC_PORT))
        })
        .map_err(|_| ConfigError::Address(value.to_owned()))
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use std::net::IpAddr;

    use super::{
        ConfigError, HostEntry, PlaceId, UsageCommand, is_tailscale_ip, read_at, write_host,
        write_skill_folders, write_usage_command, write_usage_shown,
    };

    struct Dir(PathBuf);

    impl Dir {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "mango-desktop-config-{name}-{}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&path);
            Self(path)
        }

        fn file(&self) -> PathBuf {
            self.0.join("mango").join("config.toml")
        }
    }

    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn tailscale_ip_matches_cgnat_and_ula_ranges_only() {
        assert!(is_tailscale_ip("100.64.0.1".parse::<IpAddr>().unwrap()));
        assert!(is_tailscale_ip(
            "100.127.255.254".parse::<IpAddr>().unwrap()
        ));
        assert!(is_tailscale_ip(
            "fd7a:115c:a1e0::1".parse::<IpAddr>().unwrap()
        ));
        assert!(!is_tailscale_ip(
            "100.63.255.255".parse::<IpAddr>().unwrap()
        ));
        assert!(!is_tailscale_ip("100.128.0.1".parse::<IpAddr>().unwrap()));
        assert!(!is_tailscale_ip("192.168.1.10".parse::<IpAddr>().unwrap()));
        assert!(!is_tailscale_ip("2001:db8::1".parse::<IpAddr>().unwrap()));
    }

    #[test]
    fn saved_host_and_folders_read_back_and_other_tables_survive() {
        let dir = Dir::new("round-trip");
        let path = dir.file();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(
            &path,
            "[theme]\nname = \"dark\"\n\n[host]\naddress = \"10.0.0.1\"\nname = \"old\"\n",
        )
        .unwrap();
        assert!(write_host(&path, " 100.64.0.7:4433 ", "vps").unwrap().1);
        assert!(!write_host(&path, "100.64.0.7:4433", "vps").unwrap().1);
        write_skill_folders(
            &path,
            &[
                "~/.claude/skills/mango".to_owned(),
                " ".to_owned(),
                "~/.agents/mango".to_owned(),
                "~/.agents/mango".to_owned(),
            ],
        )
        .unwrap();
        let file = read_at(&path).unwrap();
        assert_eq!(
            file.host,
            Some(HostEntry {
                address: "100.64.0.7:4433".to_owned(),
                name: Some("vps".to_owned()),
            })
        );
        assert_eq!(
            file.skill.unwrap().folders,
            ["~/.claude/skills/mango", "~/.agents/mango"]
        );
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(
            text.contains("[theme]") && text.contains("name = \"dark\""),
            "{text}"
        );
    }

    #[test]
    fn first_save_creates_the_folder_and_an_empty_name_is_not_written() {
        let dir = Dir::new("first-save");
        let path = dir.file();
        write_host(&path, "100.64.0.7", "  ").unwrap();
        assert_eq!(
            read_at(&path).unwrap().host,
            Some(HostEntry {
                address: "100.64.0.7".to_owned(),
                name: None,
            })
        );
    }

    #[test]
    fn invalid_values_and_unparsable_files_leave_the_file_unchanged() {
        let dir = Dir::new("refused");
        let path = dir.file();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "[host\naddress = ").unwrap();
        assert!(matches!(
            write_host(&path, "100.64.0.7", "vps"),
            Err(ConfigError::Edit { .. })
        ));
        assert!(matches!(
            write_host(&path, "vps.example", "vps"),
            Err(ConfigError::Address(_))
        ));
        assert!(matches!(
            write_skill_folders(&path, &[" ".to_owned()]),
            Err(ConfigError::NoFolders)
        ));
        for folder in ["skills/mango", "~/a/../b", "~"] {
            assert!(
                matches!(
                    write_skill_folders(&path, &["/ok".to_owned(), folder.to_owned()]),
                    Err(ConfigError::Folder(refused)) if refused == folder
                ),
                "{folder}"
            );
        }
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "[host\naddress = ");
    }

    const HAND_WRITTEN: &str = "# my mango config\n[theme]\nname = \"dark\" # keep\n\n[mods.subscription-usage]\n# owner providers\n[[mods.subscription-usage.providers]]\nid = \"claude\" # on the vps\nplace = \"host\"\n\n[[mods.subscription-usage.providers]]\nid = \"mistral\"\nplace = \"host\"\ncommand = [\"python3\", \"mistral-usage.py\"]\n";

    fn host_command(command: &str) -> UsageCommand {
        UsageCommand {
            place: PlaceId::Host,
            command: command.to_owned(),
        }
    }

    #[test]
    fn usage_writes_keep_comments_other_tables_and_hand_written_providers() {
        let dir = Dir::new("usage-keep");
        let path = dir.file();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, HAND_WRITTEN).unwrap();
        write_usage_shown(&path, "antigravity", false).unwrap();
        write_usage_shown(&path, "fal", false).unwrap();
        write_usage_shown(&path, "antigravity", false).unwrap();
        write_usage_shown(&path, "claude", false).unwrap();
        write_usage_shown(&path, "claude", true).unwrap();
        write_usage_command(&path, "My tool", Some(&host_command(" my-usage --json "))).unwrap();
        write_usage_command(&path, "a.b", Some(&host_command("ab"))).unwrap();
        write_usage_command(&path, "a.b", Some(&host_command("ab2"))).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        let providers_start = HAND_WRITTEN.find("# owner providers").unwrap();
        assert!(text.starts_with(&HAND_WRITTEN[..providers_start]), "{text}");
        assert!(text.contains(&HAND_WRITTEN[providers_start..]), "{text}");
        let usage = &read_at(&path).unwrap().mods.unwrap()["subscription-usage"];
        assert_eq!(
            usage["hidden"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(toml::Value::as_str)
                .collect::<Vec<_>>(),
            ["fal", "antigravity"]
        );
        assert_eq!(
            usage["commands"]["My tool"]["command"].as_str(),
            Some("my-usage --json")
        );
        assert_eq!(usage["commands"]["My tool"]["place"].as_str(), Some("host"));
        assert_eq!(usage["commands"]["a.b"]["command"].as_str(), Some("ab2"));
        assert_eq!(
            usage["providers"][1]["command"][1].as_str(),
            Some("mistral-usage.py")
        );
        write_usage_command(&path, "My tool", None).unwrap();
        write_usage_command(&path, "missing", None).unwrap();
        let usage = &read_at(&path).unwrap().mods.unwrap()["subscription-usage"];
        assert!(usage["commands"].get("My tool").is_none());
        assert_eq!(usage["commands"]["a.b"]["place"].as_str(), Some("host"));
    }

    #[test]
    fn first_usage_write_creates_the_file_with_the_mod_table() {
        let dir = Dir::new("usage-first");
        let path = dir.file();
        write_usage_shown(&path, "claude", false).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert_eq!(text, "[mods.subscription-usage]\nhidden = [\"claude\"]\n");
    }

    #[test]
    fn inline_tables_take_writes() {
        let dir = Dir::new("usage-inline");
        let path = dir.file();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(
            &path,
            "host = { address = \"10.0.0.1\" }\nmods = { subscription-usage = { providers = [{ id = \"claude\", place = \"local\" }] } }\n",
        )
        .unwrap();
        write_host(&path, "100.64.0.7", "vps").unwrap();
        write_usage_shown(&path, "fal", false).unwrap();
        write_usage_command(&path, "x", Some(&host_command("x"))).unwrap();
        let file = read_at(&path).unwrap();
        assert_eq!(file.host.unwrap().address, "100.64.0.7");
        let usage = &file.mods.unwrap()["subscription-usage"];
        assert_eq!(usage["providers"][0]["place"].as_str(), Some("local"));
        assert_eq!(usage["hidden"][0].as_str(), Some("fal"));
        assert_eq!(usage["commands"]["x"]["command"].as_str(), Some("x"));
    }

    #[test]
    fn refused_usage_writes_leave_the_file_unchanged() {
        let dir = Dir::new("usage-refused");
        let path = dir.file();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "mods = 1\n").unwrap();
        assert!(matches!(
            write_usage_shown(&path, "fal", false),
            Err(ConfigError::NotATable("mods"))
        ));
        assert!(matches!(
            write_usage_command(&path, " ", Some(&host_command("x"))),
            Err(ConfigError::NoCommandName)
        ));
        assert!(matches!(
            write_usage_command(&path, "x", Some(&host_command("  "))),
            Err(ConfigError::EmptyCommand(name)) if name == "x"
        ));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "mods = 1\n");
        for hidden in ["hidden = \"fal\"", "hidden = [\"fal\", 1]"] {
            let text = format!("[mods.subscription-usage]\n{hidden}\n");
            std::fs::write(&path, &text).unwrap();
            assert!(matches!(
                write_usage_shown(&path, "claude", false),
                Err(ConfigError::NotAList("hidden"))
            ));
            assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
        }
    }

    #[test]
    fn host_and_folder_writes_keep_comments() {
        let dir = Dir::new("comments");
        let path = dir.file();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "# top\n[host]\naddress = \"10.0.0.1\" # vps\n").unwrap();
        write_skill_folders(&path, &["~/.agents/mango".to_owned()]).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(
            text.starts_with("# top\n[host]\naddress = \"10.0.0.1\" # vps\n"),
            "{text}"
        );
    }

    #[test]
    fn mod_tables_are_read_as_they_are() {
        let dir = Dir::new("mods");
        let path = dir.file();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(
            &path,
            "[[mods.usage.providers]]\nid = \"fake\"\ncommand = [\"echo\", \"1\"]\n",
        )
        .unwrap();
        let mods = read_at(&path).unwrap().mods.unwrap();
        let provider = &mods["usage"]["providers"][0];
        assert_eq!(provider["id"].as_str(), Some("fake"));
        assert_eq!(provider["command"][1].as_str(), Some("1"));
    }
}
