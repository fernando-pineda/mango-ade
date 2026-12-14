use std::io::Write;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};

use mango_client::ClientError;
use mango_host::is_skill_folder;
#[cfg(target_os = "ios")]
use std::net::Ipv4Addr;
#[cfg(target_os = "ios")]
use std::sync::OnceLock;

use mango_transport::{HostCredentialPaths, QUIC_PORT, QuicConnection, connect_quic};
#[cfg(target_os = "ios")]
use mango_transport::{IdentityError, IdentitySource, LocalNode, UserId};
#[cfg(not(target_os = "ios"))]
use mango_transport::{TailscaleCli, default_config_path, default_socket_path};
use serde::{Deserialize, Serialize};
use toml::Table;
use toml_edit::{Array, DocumentMut, InlineTable, Item, TableLike};

const DEFAULT_SKILL_FOLDER: &str = "~/.claude/skills/mango";
const USAGE_MOD: &str = "subscription-usage";

#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize)]
#[serde(transparent)]
pub struct PlaceId(String);

impl PlaceId {
    pub const LOCAL: &'static str = "local";
    pub const HOST: &'static str = "host";

    pub fn local() -> Self {
        Self(Self::LOCAL.to_owned())
    }

    pub fn host() -> Self {
        Self(Self::HOST.to_owned())
    }

    pub fn is_local(&self) -> bool {
        self.0 == Self::LOCAL
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn parse(raw: &str) -> Result<Self, ConfigError> {
        let valid = !raw.is_empty()
            && raw.len() <= 64
            && raw
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
            && raw
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphanumeric)
            && raw.as_bytes().last().is_some_and(u8::is_ascii_alphanumeric);
        if valid {
            Ok(Self(raw.to_owned()))
        } else {
            Err(ConfigError::InvalidPlaceId(raw.to_owned()))
        }
    }

    pub fn parse_remote(raw: &str) -> Result<Self, ConfigError> {
        let id = Self::parse(raw)?;
        if id.is_local() {
            return Err(ConfigError::InvalidPlaceId(raw.to_owned()));
        }
        Ok(id)
    }

    pub fn slugify_remote(name_or_addr: &str, existing: &[PlaceId]) -> Self {
        let mut slug = String::new();
        let mut separated = false;
        for character in name_or_addr.to_lowercase().chars() {
            if character.is_ascii_lowercase() || character.is_ascii_digit() {
                if separated && !slug.is_empty() {
                    slug.push('-');
                }
                separated = false;
                slug.push(character);
            } else {
                separated = true;
            }
        }
        if slug.len() > 56 {
            slug.truncate(56);
            while slug.ends_with('-') {
                slug.pop();
            }
        }
        if slug.is_empty() || slug == Self::LOCAL {
            slug = "machine".to_owned();
        }
        let mut candidate = slug.clone();
        let mut suffix = 2;
        while candidate == Self::LOCAL || existing.iter().any(|id| id.as_str() == candidate) {
            candidate = format!("{slug}-{suffix}");
            suffix += 1;
        }
        Self(candidate)
    }
}

impl std::fmt::Display for PlaceId {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl AsRef<str> for PlaceId {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

impl<'de> Deserialize<'de> for PlaceId {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let raw = String::deserialize(deserializer)?;
        Self::parse(&raw).map_err(serde::de::Error::custom)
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

pub async fn open_quic(
    address: SocketAddr,
    credential: &HostCredentialPaths,
) -> Result<QuicConnection, ClientError> {
    #[cfg(target_os = "ios")]
    {
        Ok(connect_quic(&IosTailscaleIdentity, address, credential).await?)
    }
    #[cfg(not(target_os = "ios"))]
    {
        Ok(connect_quic(&TailscaleCli, address, credential).await?)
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
    pub hosts: Vec<RemoteHostConfig>,
    pub host_error: Option<String>,
    pub local_remote_access: bool,
    pub skill_folders: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostEntry {
    pub address: String,
    pub name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RemoteHostConfig {
    pub id: PlaceId,
    pub address: String,
    pub name: Option<String>,
}

#[derive(Default, Deserialize)]
struct ConfigFile {
    host: Option<HostEntry>,
    #[serde(default)]
    hosts: Vec<AdditionalHostSection>,
    local: Option<LocalSection>,
    skill: Option<SkillSection>,
    mods: Option<Table>,
    live_control: Option<Table>,
}

#[derive(Debug, Clone, Deserialize)]
struct AdditionalHostSection {
    id: String,
    address: String,
    name: Option<String>,
}

#[derive(Default, Deserialize)]
struct LocalSection {
    #[serde(default)]
    remote_access: bool,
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
    #[error(
        "invalid place id {0:?}, expected 1-64 lowercase letters, digits or hyphens starting and ending with a letter or digit"
    )]
    InvalidPlaceId(String),
    #[error("a remote host with place id {0:?} is already configured")]
    DuplicatePlace(String),
    #[error("no remote host is configured with place id {0:?}")]
    UnknownHost(String),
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
    match config_path() {
        Ok(path) => load_at(&path),
        Err(error) => load_from(Err(error)),
    }
}

fn load_at(path: &Path) -> Vec<PlaceConfig> {
    load_from(read_at(path))
}

fn load_from(file: Result<ConfigFile, ConfigError>) -> Vec<PlaceConfig> {
    let mut places = Vec::new();
    match file {
        Ok(file) => {
            let mut reserved = Vec::new();
            if file.host.is_some() {
                reserved.push(PlaceId::host());
            }
            for section in &file.hosts {
                if let Ok(id) = PlaceId::parse_remote(section.id.trim())
                    && !reserved.contains(&id)
                {
                    reserved.push(id);
                }
            }
            let mut seen = Vec::new();
            if let Some(host) = &file.host {
                let config = host_config(host);
                seen.push(config.id.clone());
                places.push(config);
            }
            for section in &file.hosts {
                places.push(additional_config(section, &mut seen, &reserved));
            }
        }
        Err(error) => places.push(invalid_host(&error)),
    }
    #[cfg(not(target_os = "ios"))]
    places.push(PlaceConfig {
        id: PlaceId::local(),
        label: local_label().to_owned(),
        target: default_socket_path()
            .map(Target::Unix)
            .map_err(|error| error.to_string()),
    });
    places
}

pub fn settings() -> Settings {
    match read() {
        Ok(file) => Settings {
            host: file.host.clone(),
            hosts: configured_hosts(&file),
            host_error: None,
            local_remote_access: file.local.is_some_and(|local| local.remote_access),
            skill_folders: folders(file.skill),
        },
        Err(error) => Settings {
            host: None,
            hosts: Vec::new(),
            host_error: Some(error.to_string()),
            local_remote_access: false,
            skill_folders: folders(None),
        },
    }
}

fn configured_hosts(file: &ConfigFile) -> Vec<RemoteHostConfig> {
    let mut ids = Vec::new();
    let mut hosts = Vec::new();
    if let Some(host) = &file.host {
        ids.push(PlaceId::host());
        hosts.push(RemoteHostConfig {
            id: PlaceId::host(),
            address: host.address.clone(),
            name: host.name.clone(),
        });
    }
    for section in &file.hosts {
        let Ok(id) = PlaceId::parse_remote(section.id.trim()) else {
            continue;
        };
        if ids.contains(&id) {
            continue;
        }
        ids.push(id.clone());
        hosts.push(RemoteHostConfig {
            id,
            address: section.address.clone(),
            name: section.name.clone(),
        });
    }
    hosts
}

pub fn skill_folders() -> Result<Vec<String>, ConfigError> {
    read().map(|file| folders(file.skill))
}

pub fn mod_configs() -> Result<Table, ConfigError> {
    read().map(|file| file.mods.unwrap_or_default())
}

pub fn live_control() -> Result<Table, ConfigError> {
    read().map(|file| file.live_control.unwrap_or_default())
}

pub fn save_live_control(values: &Table) -> Result<(), ConfigError> {
    let path = config_path()?;
    let parsed = values
        .to_string()
        .parse::<DocumentMut>()
        .map_err(|source| ConfigError::Edit {
            path: path.clone(),
            source,
        })?;
    edit(&path, |root| {
        root.insert("live_control", Item::Table(parsed.as_table().clone()));
        Ok(())
    })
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

pub fn add_remote_host(
    address: &str,
    name: &str,
    id: Option<&str>,
) -> Result<SavedHost, ConfigError> {
    add_remote_host_at(&config_path()?, address, name, id)
}

pub(crate) fn add_remote_host_at(
    path: &Path,
    address: &str,
    name: &str,
    id: Option<&str>,
) -> Result<SavedHost, ConfigError> {
    let address = address.trim();
    parse_address(address)?;
    let name = clean_name(name);
    let mut added: Option<PlaceId> = None;
    edit(path, |root| {
        let existing = existing_remote_ids(root)?;
        let host_exists = root.get("host").is_some();
        let hosts_empty = match root.get("hosts") {
            None => true,
            Some(item) => item
                .as_array_of_tables()
                .ok_or(ConfigError::NotATable("hosts"))?
                .is_empty(),
        };
        let host_id_taken = existing.iter().any(|known| known.as_str() == PlaceId::HOST);
        let use_host = match id {
            Some(raw) => raw == PlaceId::HOST && !host_exists && !host_id_taken,
            None => !host_exists && hosts_empty,
        };
        if use_host {
            let host = section(root, "host")?;
            host.insert("address", toml_edit::value(address));
            match &name {
                Some(name) => host.insert("name", toml_edit::value(name)),
                None => host.remove("name"),
            };
            added = Some(PlaceId::host());
            return Ok(());
        }
        let new_id = match id {
            Some(raw) => {
                let parsed = PlaceId::parse_remote(raw)?;
                if existing.contains(&parsed) {
                    return Err(ConfigError::DuplicatePlace(parsed.as_str().to_owned()));
                }
                parsed
            }
            None => PlaceId::slugify_remote(name.as_deref().unwrap_or(address), &existing),
        };
        let mut table = toml_edit::Table::new();
        table.insert("id", toml_edit::value(new_id.as_str()));
        table.insert("address", toml_edit::value(address));
        if let Some(name) = &name {
            table.insert("name", toml_edit::value(name));
        }
        if !root.contains_key("hosts") {
            root.insert(
                "hosts",
                Item::ArrayOfTables(toml_edit::ArrayOfTables::new()),
            );
        }
        root.get_mut("hosts")
            .and_then(Item::as_array_of_tables_mut)
            .ok_or(ConfigError::NotATable("hosts"))?
            .push(table);
        added = Some(new_id);
        Ok(())
    })?;
    let id = added.ok_or_else(|| ConfigError::UnknownHost(String::new()))?;
    let host = HostEntry {
        address: address.to_owned(),
        name,
    };
    Ok(SavedHost {
        config: remote_config(id, &host),
        moved: false,
    })
}

pub fn update_remote_host(
    id: &PlaceId,
    address: &str,
    name: &str,
) -> Result<SavedHost, ConfigError> {
    update_remote_host_at(&config_path()?, id, address, name)
}

pub(crate) fn update_remote_host_at(
    path: &Path,
    id: &PlaceId,
    address: &str,
    name: &str,
) -> Result<SavedHost, ConfigError> {
    if id.is_local() {
        return Err(ConfigError::InvalidPlaceId(id.as_str().to_owned()));
    }
    let address = address.trim();
    parse_address(address)?;
    let name = clean_name(name);
    let mut moved = false;
    edit(path, |root| {
        if id.as_str() == PlaceId::HOST && root.get("host").is_some() {
            let host = section(root, "host")?;
            moved = host.get("address").and_then(Item::as_str) != Some(address);
            host.insert("address", toml_edit::value(address));
            match &name {
                Some(name) => host.insert("name", toml_edit::value(name)),
                None => host.remove("name"),
            };
            return Ok(());
        }
        let hosts = root
            .get_mut("hosts")
            .and_then(Item::as_array_of_tables_mut)
            .ok_or_else(|| ConfigError::UnknownHost(id.to_string()))?;
        let table = hosts
            .iter_mut()
            .find(|table| table.get("id").and_then(Item::as_str) == Some(id.as_str()))
            .ok_or_else(|| ConfigError::UnknownHost(id.to_string()))?;
        moved = table.get("address").and_then(Item::as_str) != Some(address);
        table.insert("address", toml_edit::value(address));
        match &name {
            Some(name) => table.insert("name", toml_edit::value(name)),
            None => table.remove("name"),
        };
        Ok(())
    })?;
    let host = HostEntry {
        address: address.to_owned(),
        name,
    };
    Ok(SavedHost {
        config: remote_config(id.clone(), &host),
        moved,
    })
}

pub fn remove_remote_host(id: &PlaceId) -> Result<(), ConfigError> {
    remove_remote_host_at(&config_path()?, id)
}

pub(crate) fn remove_remote_host_at(path: &Path, id: &PlaceId) -> Result<(), ConfigError> {
    if id.is_local() {
        return Err(ConfigError::InvalidPlaceId(id.as_str().to_owned()));
    }
    edit(path, |root| {
        if id.as_str() == PlaceId::HOST && root.get("host").is_some() {
            root.remove("host");
            return Ok(());
        }
        let empty = {
            let hosts = root
                .get_mut("hosts")
                .and_then(Item::as_array_of_tables_mut)
                .ok_or_else(|| ConfigError::UnknownHost(id.to_string()))?;
            let index = hosts
                .iter()
                .position(|table| table.get("id").and_then(Item::as_str) == Some(id.as_str()))
                .ok_or_else(|| ConfigError::UnknownHost(id.to_string()))?;
            hosts.remove(index);
            hosts.is_empty()
        };
        if empty {
            root.remove("hosts");
        }
        Ok(())
    })
}

#[cfg(not(target_os = "ios"))]
pub fn local_remote_access() -> bool {
    read()
        .ok()
        .and_then(|file| file.local)
        .is_some_and(|local| local.remote_access)
}

pub fn save_local_remote_access(enabled: bool) -> Result<bool, ConfigError> {
    save_local_remote_access_at(&config_path()?, enabled)
}

pub(crate) fn save_local_remote_access_at(path: &Path, enabled: bool) -> Result<bool, ConfigError> {
    let mut changed = false;
    edit(path, |root| {
        let local = section(root, "local")?;
        changed = local.get("remote_access").and_then(Item::as_bool) != Some(enabled);
        local.insert("remote_access", toml_edit::value(enabled));
        Ok(())
    })?;
    Ok(changed)
}

fn clean_name(name: &str) -> Option<String> {
    let trimmed = name.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

fn existing_remote_ids(root: &dyn TableLike) -> Result<Vec<PlaceId>, ConfigError> {
    let mut ids = Vec::new();
    if root.get("host").is_some() {
        ids.push(PlaceId::host());
    }
    if let Some(hosts) = root.get("hosts") {
        for table in hosts
            .as_array_of_tables()
            .ok_or(ConfigError::NotATable("hosts"))?
        {
            if let Some(id) = table
                .get("id")
                .and_then(Item::as_str)
                .and_then(|raw| PlaceId::parse_remote(raw).ok())
                && !ids.contains(&id)
            {
                ids.push(id);
            }
        }
    }
    Ok(ids)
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
            id: PlaceId::host(),
            label,
            target: Ok(target),
        },
        Err(error) => PlaceConfig {
            id: PlaceId::host(),
            label,
            target: Err(error.to_string()),
        },
    }
}

fn additional_config(
    section: &AdditionalHostSection,
    seen: &mut Vec<PlaceId>,
    reserved: &[PlaceId],
) -> PlaceConfig {
    let raw_id = section.id.trim();
    let label = section
        .name
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| {
            if raw_id.is_empty() {
                "host".to_owned()
            } else {
                raw_id.to_owned()
            }
        });
    let fallback_ids = || {
        let mut existing = reserved.to_vec();
        for id in seen.iter() {
            if !existing.contains(id) {
                existing.push(id.clone());
            }
        }
        existing
    };
    let (id, invalid) = match PlaceId::parse_remote(raw_id) {
        Ok(id) if !seen.contains(&id) => (id, None),
        Ok(id) => {
            let unique = PlaceId::slugify_remote(&format!("{id}-duplicate"), &fallback_ids());
            (
                unique,
                Some(ConfigError::DuplicatePlace(id.as_str().to_owned()).to_string()),
            )
        }
        Err(error) => {
            let seed = if raw_id.is_empty() { "machine" } else { raw_id };
            (
                PlaceId::slugify_remote(seed, &fallback_ids()),
                Some(error.to_string()),
            )
        }
    };
    seen.push(id.clone());
    let target = match invalid {
        Some(reason) => Err(reason),
        None => quic_target(section.address.trim()).map_err(|error| error.to_string()),
    };
    PlaceConfig { id, label, target }
}

fn remote_config(id: PlaceId, host: &HostEntry) -> PlaceConfig {
    let label = host.name.clone().unwrap_or_else(|| id.as_str().to_owned());
    match quic_target(&host.address) {
        Ok(target) => PlaceConfig {
            id,
            label,
            target: Ok(target),
        },
        Err(error) => PlaceConfig {
            id,
            label,
            target: Err(error.to_string()),
        },
    }
}

fn invalid_host(error: &ConfigError) -> PlaceConfig {
    PlaceConfig {
        id: PlaceId::host(),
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
            entry.insert("place", command.place.as_str().into());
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
        ConfigError, HostEntry, PlaceId, RemoteHostConfig, UsageCommand, add_remote_host_at,
        configured_hosts, is_tailscale_ip, load_at, read_at, remove_remote_host_at,
        save_local_remote_access_at, update_remote_host_at, write_host, write_skill_folders,
        write_usage_command, write_usage_shown,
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
            place: PlaceId::host(),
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

    #[test]
    fn place_ids_validate_and_slugify() {
        assert_eq!(PlaceId::parse("host").unwrap(), PlaceId::host());
        assert_eq!(PlaceId::parse("local").unwrap(), PlaceId::local());
        assert_eq!(PlaceId::parse("machine-2").unwrap().as_str(), "machine-2");
        assert_eq!(PlaceId::parse("a").unwrap().as_str(), "a");
        for invalid in [
            "",
            "Local",
            "has space",
            "has:colon",
            "has,comma",
            "-lead",
            "trail-",
            "a_b",
            "a.b",
            "é",
        ] {
            assert!(PlaceId::parse(invalid).is_err(), "{invalid}");
        }
        assert!(PlaceId::parse(&"a".repeat(64)).is_ok());
        assert!(PlaceId::parse(&"a".repeat(65)).is_err());
        assert!(PlaceId::parse_remote("local").is_err());
        assert!(PlaceId::parse_remote("host").is_ok());

        let existing = [PlaceId::host(), PlaceId::parse("machine").unwrap()];
        assert_eq!(
            PlaceId::slugify_remote("My VPS!", &existing),
            PlaceId::parse("my-vps").unwrap()
        );
        assert_eq!(
            PlaceId::slugify_remote("local", &existing),
            PlaceId::parse("machine-2").unwrap()
        );
        assert_eq!(
            PlaceId::slugify_remote("", &existing),
            PlaceId::parse("machine-2").unwrap()
        );
        assert_eq!(
            PlaceId::slugify_remote("machine", &existing),
            PlaceId::parse("machine-2").unwrap()
        );
        assert_eq!(
            PlaceId::slugify_remote("MACHINE", &[]),
            PlaceId::parse("machine").unwrap()
        );
        assert_eq!(
            PlaceId::slugify_remote("  --Hello,, world--  ", &[]),
            PlaceId::parse("hello-world").unwrap()
        );
        assert_eq!(
            PlaceId::slugify_remote(&"a".repeat(80), &[]).as_str().len(),
            56
        );
        assert_eq!(
            PlaceId::slugify_remote("host", &[]),
            PlaceId::parse("host").unwrap()
        );
        assert_eq!(
            PlaceId::slugify_remote("host", &[PlaceId::host()]),
            PlaceId::parse("host-2").unwrap()
        );
    }

    #[test]
    fn multi_host_config_loads_in_order_with_invalid_entries() {
        let dir = Dir::new("multi-load");
        let path = dir.file();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(
            &path,
            r#"
[host]
address = "100.64.0.1"
name = "vps"

[[hosts]]
id = "render"
address = "100.64.0.2"

[[hosts]]
id = "BAD ID"
address = "100.64.0.3"

[[hosts]]
id = "render"
address = "100.64.0.4"

[[hosts]]
id = "local"
address = "100.64.0.5"

[[hosts]]
id = "broken"
address = "not an address"
"#,
        )
        .unwrap();
        let file = read_at(&path).unwrap();
        let configured = configured_hosts(&file);
        assert_eq!(
            configured,
            vec![
                RemoteHostConfig {
                    id: PlaceId::host(),
                    address: "100.64.0.1".to_owned(),
                    name: Some("vps".to_owned()),
                },
                RemoteHostConfig {
                    id: PlaceId::parse("render").unwrap(),
                    address: "100.64.0.2".to_owned(),
                    name: None,
                },
                RemoteHostConfig {
                    id: PlaceId::parse("broken").unwrap(),
                    address: "not an address".to_owned(),
                    name: None,
                },
            ]
        );
        let places = load_at(&path);
        let ids: Vec<&str> = places.iter().map(|place| place.id.as_str()).collect();
        assert_eq!(
            ids,
            [
                "host",
                "render",
                "bad-id",
                "render-duplicate",
                "machine",
                "broken",
                "local"
            ]
        );
        assert_eq!(places.last().unwrap().id, PlaceId::local());
        for index in [2, 3, 4, 5] {
            assert!(places[index].target.is_err(), "{index}");
        }
        assert!(places[0].target.is_ok());
        assert!(places[1].target.is_ok());
    }

    #[test]
    fn invalid_remote_ids_never_take_a_later_valid_id() {
        let dir = Dir::new("reserved-ids");
        let path = dir.file();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(
            &path,
            r#"
[[hosts]]
id = "BAD ID"
address = "100.64.0.1"

[[hosts]]
id = "bad-id"
address = "100.64.0.2"
"#,
        )
        .unwrap();
        let places = load_at(&path);
        let ids: Vec<&str> = places.iter().map(|place| place.id.as_str()).collect();
        assert_eq!(ids, ["bad-id-2", "bad-id", "local"]);
        assert!(places[0].target.is_err());
        assert!(places[1].target.is_ok());
    }

    #[test]
    fn multi_host_writes_round_trip_and_preserve_unrelated_tables() {
        let dir = Dir::new("multi-write");
        let path = dir.file();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(
            &path,
            "# top\n[theme]\nname = \"dark\" # keep\n\n[local]\nname = \"studio\"\n",
        )
        .unwrap();

        let first = add_remote_host_at(&path, "100.64.0.1", "vps", None).unwrap();
        assert_eq!(first.config.id, PlaceId::host());
        let second = add_remote_host_at(&path, "100.64.0.2:4433", "Render Box", None).unwrap();
        assert_eq!(second.config.id.as_str(), "render-box");
        let third = add_remote_host_at(&path, "100.64.0.3", "", Some("builder")).unwrap();
        assert_eq!(third.config.id.as_str(), "builder");
        assert!(matches!(
            add_remote_host_at(&path, "100.64.0.4", "other", Some("host")),
            Err(ConfigError::DuplicatePlace(id)) if id == "host"
        ));
        assert!(matches!(
            add_remote_host_at(&path, "100.64.0.4", "other", Some("local")),
            Err(ConfigError::InvalidPlaceId(id)) if id == "local"
        ));
        assert!(matches!(
            add_remote_host_at(&path, "not an address", "other", None),
            Err(ConfigError::Address(_))
        ));

        let moved = update_remote_host_at(
            &path,
            &PlaceId::parse("render-box").unwrap(),
            "100.64.0.20:4433",
            "Render",
        )
        .unwrap();
        assert!(moved.moved);
        assert_eq!(moved.config.id.as_str(), "render-box");
        assert_eq!(moved.config.label, "Render");
        let same = update_remote_host_at(
            &path,
            &PlaceId::parse("render-box").unwrap(),
            "100.64.0.20:4433",
            " ",
        )
        .unwrap();
        assert!(!same.moved);
        assert!(matches!(
            update_remote_host_at(&path, &PlaceId::local(), "100.64.0.1", ""),
            Err(ConfigError::InvalidPlaceId(_))
        ));
        assert!(matches!(
            update_remote_host_at(&path, &PlaceId::parse("missing").unwrap(), "100.64.0.1", ""),
            Err(ConfigError::UnknownHost(_))
        ));

        assert!(save_local_remote_access_at(&path, true).unwrap());
        assert!(!save_local_remote_access_at(&path, true).unwrap());
        assert!(save_local_remote_access_at(&path, false).unwrap());
        assert!(save_local_remote_access_at(&path, true).unwrap());

        remove_remote_host_at(&path, &PlaceId::host()).unwrap();
        remove_remote_host_at(&path, &PlaceId::parse("render-box").unwrap()).unwrap();
        assert!(matches!(
            remove_remote_host_at(&path, &PlaceId::parse("render-box").unwrap()),
            Err(ConfigError::UnknownHost(_))
        ));
        assert!(matches!(
            remove_remote_host_at(&path, &PlaceId::local()),
            Err(ConfigError::InvalidPlaceId(_))
        ));

        let file = read_at(&path).unwrap();
        assert!(file.host.is_none());
        assert_eq!(
            configured_hosts(&file),
            vec![RemoteHostConfig {
                id: PlaceId::parse("builder").unwrap(),
                address: "100.64.0.3".to_owned(),
                name: None,
            }]
        );
        assert!(file.local.unwrap().remote_access);
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("# top"), "{text}");
        assert!(text.contains("name = \"dark\" # keep"), "{text}");
        assert!(text.contains("name = \"studio\""), "{text}");
        assert!(text.contains("remote_access = true"), "{text}");
        assert!(text.contains("[[hosts]]"), "{text}");
        assert!(!text.contains("[host]"), "{text}");
    }

    #[test]
    fn explicit_host_id_writes_host_when_host_is_free() {
        let dir = Dir::new("explicit-host");
        let path = dir.file();
        let saved = add_remote_host_at(&path, "100.64.0.1", "vps", Some("host")).unwrap();
        assert_eq!(saved.config.id, PlaceId::host());
        assert_eq!(
            read_at(&path).unwrap().host,
            Some(HostEntry {
                address: "100.64.0.1".to_owned(),
                name: Some("vps".to_owned()),
            })
        );
    }

    #[test]
    fn explicit_host_id_is_refused_when_a_remote_entry_already_uses_it() {
        let dir = Dir::new("explicit-host-taken");
        let path = dir.file();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let original = "[[hosts]]\nid = \"host\"\naddress = \"100.64.0.1\"\n";
        std::fs::write(&path, original).unwrap();
        assert!(matches!(
            add_remote_host_at(&path, "100.64.0.2", "other", Some("host")),
            Err(ConfigError::DuplicatePlace(id)) if id == "host"
        ));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
    }
}
