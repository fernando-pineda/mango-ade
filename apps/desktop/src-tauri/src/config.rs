use std::io::Write;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};

use mango_client::{Client, ClientError};
use mango_host::is_skill_folder;
use mango_transport::{
    HostCredentialPaths, QUIC_PORT, TailscaleCli, default_config_path, default_socket_path,
};
use serde::{Deserialize, Serialize};
use toml::{Table, Value};

const DEFAULT_SKILL_FOLDER: &str = "~/.claude/skills/mango";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PlaceId {
    Host,
    Local,
}

#[derive(Debug, Clone)]
pub enum Target {
    Unix(PathBuf),
    Quic {
        address: SocketAddr,
        credential: HostCredentialPaths,
    },
}

impl Target {
    pub async fn connect(&self) -> Result<Client, ClientError> {
        match self {
            Self::Unix(path) => Client::connect_unix(path).await,
            Self::Quic {
                address,
                credential,
            } => Client::connect_quic(&TailscaleCli, *address, credential).await,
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
    #[error("cannot write {path}: {source}")]
    Write {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error("{0} must be a table")]
    NotATable(&'static str),
    #[error("invalid host address {0}, expected an IP address with an optional port")]
    Address(String),
    #[error("invalid skill folder {0}, expected a path that starts with ~/ or / and has no ..")]
    Folder(String),
    #[error("at least one skill folder is needed")]
    NoFolders,
    #[error(transparent)]
    ConfigPath(#[from] mango_transport::ConfigPathError),
    #[error(transparent)]
    SocketPath(#[from] mango_transport::SocketPathError),
}

pub fn load() -> Vec<PlaceConfig> {
    let local = PlaceConfig {
        id: PlaceId::Local,
        label: local_label().to_owned(),
        target: default_socket_path()
            .map(Target::Unix)
            .map_err(|error| error.to_string()),
    };
    let host = match read() {
        Ok(file) => file.host.map(|host| host_config(&host)),
        Err(error) => Some(invalid_host(&error)),
    };
    host.into_iter().chain([local]).collect()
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
    let (host, moved) = write_host(&default_config_path()?, address, name)?;
    Ok(SavedHost {
        config: host_config(&host),
        moved,
    })
}

pub fn save_skill_folders(folders: &[String]) -> Result<Vec<String>, ConfigError> {
    write_skill_folders(&default_config_path()?, folders)
}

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
        credential: HostCredentialPaths::beside(&default_socket_path()?),
    })
}

fn read() -> Result<ConfigFile, ConfigError> {
    read_at(&default_config_path()?)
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
    edit(path, |table| {
        let host = section(table, "host")?;
        moved = host.get("address").and_then(Value::as_str) != Some(address);
        host.insert("address".to_owned(), address.into());
        match name {
            Some(name) => host.insert("name".to_owned(), name.into()),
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
    edit(path, |table| {
        let skill = section(table, "skill")?;
        skill.insert(
            "folders".to_owned(),
            Value::Array(kept.iter().map(|folder| folder.as_str().into()).collect()),
        );
        Ok(())
    })?;
    Ok(kept)
}

fn edit(
    path: &Path,
    change: impl FnOnce(&mut Table) -> Result<(), ConfigError>,
) -> Result<(), ConfigError> {
    let mut table = match read_text(path)? {
        Some(text) => text.parse::<Table>().map_err(|source| ConfigError::Parse {
            path: path.to_owned(),
            source,
        })?,
        None => Table::new(),
    };
    change(&mut table)?;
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
        file.write_all(table.to_string().as_bytes())?;
        file.sync_all()?;
        std::fs::rename(&staged, &target)
    });
    if written.is_err() {
        let _ = std::fs::remove_file(&staged);
    }
    written.map_err(write_error)
}

fn section<'a>(table: &'a mut Table, name: &'static str) -> Result<&'a mut Table, ConfigError> {
    table
        .entry(name)
        .or_insert_with(|| Value::Table(Table::new()))
        .as_table_mut()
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

    use super::{ConfigError, HostEntry, read_at, write_host, write_skill_folders};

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
            Err(ConfigError::Parse { .. })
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
