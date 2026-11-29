use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;

use mango_client::{Client, ClientError};
use mango_transport::{HostCredentialPaths, QUIC_PORT, TailscaleCli, default_socket_path};
use serde::{Deserialize, Serialize};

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

#[derive(Deserialize)]
struct ConfigFile {
    host: Option<HostSection>,
}

#[derive(Deserialize)]
struct HostSection {
    address: String,
    name: Option<String>,
}

#[derive(Debug, thiserror::Error)]
enum ConfigError {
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
    #[error("invalid host address {0}, expected an IP address with an optional port")]
    Address(String),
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
    match host() {
        Ok(None) => vec![local],
        Ok(Some((label, target))) => vec![
            PlaceConfig {
                id: PlaceId::Host,
                label,
                target: Ok(target),
            },
            local,
        ],
        Err(error) => vec![
            PlaceConfig {
                id: PlaceId::Host,
                label: "host".to_owned(),
                target: Err(error.to_string()),
            },
            local,
        ],
    }
}

fn local_label() -> &'static str {
    if cfg!(target_os = "macos") {
        "mac"
    } else {
        "local"
    }
}

fn host() -> Result<Option<(String, Target)>, ConfigError> {
    let Some(path) = config_path() else {
        return Ok(None);
    };
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(source) => return Err(ConfigError::Read { path, source }),
    };
    let file: ConfigFile =
        toml::from_str(&text).map_err(|source| ConfigError::Parse { path, source })?;
    let Some(host) = file.host else {
        return Ok(None);
    };
    let address = parse_address(&host.address)?;
    let credential = HostCredentialPaths::beside(&default_socket_path()?);
    let label = host.name.unwrap_or_else(|| "host".to_owned());
    Ok(Some((
        label,
        Target::Quic {
            address,
            credential,
        },
    )))
}

fn config_path() -> Option<PathBuf> {
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".config")))?;
    Some(base.join("mango").join("config.toml"))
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
