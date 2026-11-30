use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};

use serde::Deserialize;

#[derive(Debug, thiserror::Error)]
pub enum LaunchAliasError {
    #[error("cannot read {path}: {source}")]
    Read { path: PathBuf, source: io::Error },
    #[error("cannot parse {path} at line {line}: {message}")]
    Parse {
        path: PathBuf,
        line: usize,
        message: String,
    },
}

#[derive(Deserialize)]
struct ConfigFile {
    #[serde(default)]
    launch: BTreeMap<String, LaunchAlias>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LaunchAlias {
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    env: BTreeMap<String, String>,
}

#[derive(Default)]
pub struct LaunchAliases(BTreeMap<String, LaunchAlias>);

pub(crate) struct Launch {
    pub(crate) command: Vec<String>,
    pub(crate) env: Vec<(String, String)>,
}

impl LaunchAliases {
    pub fn load(path: &Path) -> Result<Self, LaunchAliasError> {
        let text = match std::fs::read_to_string(path) {
            Ok(text) => text,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Ok(Self::default());
            }
            Err(source) => {
                return Err(LaunchAliasError::Read {
                    path: path.to_owned(),
                    source,
                });
            }
        };
        let file: ConfigFile = toml::from_str(&text).map_err(|error| LaunchAliasError::Parse {
            path: path.to_owned(),
            line: error
                .span()
                .map_or(1, |span| 1 + text[..span.start].matches('\n').count()),
            message: error.message().to_owned(),
        })?;
        Ok(Self(file.launch))
    }

    pub fn count(&self) -> usize {
        self.0.len()
    }

    pub(crate) fn apply(&self, command: &[String]) -> Launch {
        let alias = command
            .first()
            .and_then(|program| Path::new(program).file_name())
            .and_then(|name| name.to_str())
            .and_then(|name| self.0.get(name));
        let Some(alias) = alias else {
            return Launch {
                command: command.to_vec(),
                env: Vec::new(),
            };
        };
        let (program, args) = command.split_at(1);
        let added = alias.args.iter().filter(|arg| !args.contains(arg));
        Launch {
            command: program.iter().chain(added).chain(args).cloned().collect(),
            env: alias.env.clone().into_iter().collect(),
        }
    }
}
