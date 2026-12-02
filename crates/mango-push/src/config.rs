use std::fs;
use std::path::{Path, PathBuf};

use serde::Deserialize;

pub const DEFAULT_TOPIC: &str = "app.mango.ios";
pub const ENV_KEY_PATH: &str = "MANGO_APNS_KEY_PATH";
pub const ENV_KEY_ID: &str = "MANGO_APNS_KEY_ID";
pub const ENV_TEAM_ID: &str = "MANGO_APNS_TEAM_ID";
pub const ENV_TOPIC: &str = "MANGO_APNS_TOPIC";
pub const ENV_ENDPOINT: &str = "MANGO_APNS_ENDPOINT";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApnsConfig {
    pub key_path: PathBuf,
    pub key_id: String,
    pub team_id: String,
    pub topic: String,
    pub endpoint: Option<String>,
}

#[derive(Debug, thiserror::Error)]
pub enum ConfigError {
    #[error("cannot parse {path}: {source}")]
    Parse {
        path: PathBuf,
        source: toml::de::Error,
    },
    #[error("incomplete APNs configuration (missing {missing})")]
    Incomplete { missing: String },
}

#[derive(Default, Deserialize)]
struct ConfigFile {
    push: Option<PushSection>,
}

#[derive(Default, Deserialize)]
struct PushSection {
    apns: Option<ApnsSection>,
}

#[derive(Default, Deserialize)]
struct ApnsSection {
    key_path: Option<String>,
    key_id: Option<String>,
    team_id: Option<String>,
    topic: Option<String>,
    endpoint: Option<String>,
}

pub fn load_apns_config(config_path: &Path) -> Result<Option<ApnsConfig>, ConfigError> {
    let text = match fs::read_to_string(config_path) {
        Ok(text) => Some(text),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => {
            eprintln!(
                "push: cannot read {}: {error}; continuing with env config only",
                config_path.display()
            );
            None
        }
    };
    resolve_apns_config(config_path, text.as_deref(), |name| {
        std::env::var(name).ok()
    })
}

pub(crate) fn resolve_apns_config(
    config_path: &Path,
    toml_text: Option<&str>,
    env: impl Fn(&str) -> Option<String>,
) -> Result<Option<ApnsConfig>, ConfigError> {
    let file_apns = match toml_text {
        Some(text) => {
            let parsed: ConfigFile = toml::from_str(text).map_err(|source| ConfigError::Parse {
                path: config_path.to_owned(),
                source,
            })?;
            parsed.push.and_then(|push| push.apns).unwrap_or_default()
        }
        None => ApnsSection::default(),
    };

    let pick = |env_name: &str, file_value: Option<String>| -> Option<String> {
        env(env_name)
            .and_then(|value| non_empty(&value))
            .or_else(|| file_value.and_then(|value| non_empty(&value)))
    };

    let key_path = pick(ENV_KEY_PATH, file_apns.key_path);
    let key_id = pick(ENV_KEY_ID, file_apns.key_id);
    let team_id = pick(ENV_TEAM_ID, file_apns.team_id);
    let topic = pick(ENV_TOPIC, file_apns.topic).unwrap_or_else(|| DEFAULT_TOPIC.to_owned());
    let endpoint = pick(ENV_ENDPOINT, file_apns.endpoint);

    if key_path.is_none() && key_id.is_none() && team_id.is_none() {
        return Ok(None);
    }

    let mut missing = Vec::new();
    if key_path.is_none() {
        missing.push("key_path");
    }
    if key_id.is_none() {
        missing.push("key_id");
    }
    if team_id.is_none() {
        missing.push("team_id");
    }
    if !missing.is_empty() {
        return Err(ConfigError::Incomplete {
            missing: missing.join(", "),
        });
    }

    let home = env("HOME").and_then(|value| non_empty(&value));
    let key_path = expand_home(key_path.as_deref().unwrap_or_default(), home.as_deref());

    Ok(Some(ApnsConfig {
        key_path,
        key_id: key_id.unwrap_or_default(),
        team_id: team_id.unwrap_or_default(),
        topic,
        endpoint,
    }))
}

fn non_empty(value: &str) -> Option<String> {
    let trimmed = value.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

fn expand_home(path: &str, home: Option<&str>) -> PathBuf {
    if let Some(home) = home {
        if path == "~" {
            return PathBuf::from(home);
        }
        if let Some(rest) = path.strip_prefix("~/") {
            return PathBuf::from(home).join(rest);
        }
    }
    PathBuf::from(path)
}
#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    fn env_from(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let map: HashMap<String, String> = pairs
            .iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect();
        move |name| map.get(name).cloned()
    }

    #[test]
    fn unconfigured_when_file_missing_and_no_env() {
        let result = resolve_apns_config(Path::new("/tmp/config.toml"), None, env_from(&[]));
        assert_eq!(result.unwrap(), None);
    }

    #[test]
    fn parses_toml_with_default_topic_and_tilde_expansion() {
        let toml = r#"
[host]
address = "100.64.0.1"

[push.apns]
key_path = "~/.config/mango/AuthKey_ABC123DEFG.p8"
key_id = "ABC123DEFG"
team_id = "TEAM987654"
"#;
        let config = resolve_apns_config(
            Path::new("/tmp/config.toml"),
            Some(toml),
            env_from(&[("HOME", "/home/alice")]),
        )
        .unwrap()
        .expect("expected configured APNs");

        assert_eq!(
            config.key_path,
            PathBuf::from("/home/alice/.config/mango/AuthKey_ABC123DEFG.p8")
        );
        assert_eq!(config.key_id, "ABC123DEFG");
        assert_eq!(config.team_id, "TEAM987654");
        assert_eq!(config.topic, DEFAULT_TOPIC);
        assert_eq!(config.endpoint, None);
    }

    #[test]
    fn env_vars_override_toml_values() {
        let toml = r#"
[push.apns]
key_path = "/old/key.p8"
key_id = "OLDKEY"
team_id = "OLDTEAM"
topic = "com.old.topic"
"#;
        let config = resolve_apns_config(
            Path::new("/tmp/config.toml"),
            Some(toml),
            env_from(&[
                (ENV_KEY_PATH, "/new/key.p8"),
                (ENV_KEY_ID, "NEWKEY"),
                (ENV_TEAM_ID, "NEWTEAM"),
                (ENV_TOPIC, "app.mango.custom"),
                (ENV_ENDPOINT, "http://127.0.0.1:9999"),
            ]),
        )
        .unwrap()
        .expect("expected configured APNs");

        assert_eq!(config.key_path, PathBuf::from("/new/key.p8"));
        assert_eq!(config.key_id, "NEWKEY");
        assert_eq!(config.team_id, "NEWTEAM");
        assert_eq!(config.topic, "app.mango.custom");
        assert_eq!(config.endpoint.as_deref(), Some("http://127.0.0.1:9999"));
    }

    #[test]
    fn partial_configuration_returns_incomplete_error() {
        let toml = r#"
[push.apns]
key_id = "ONLYKEYID"
"#;
        let err = resolve_apns_config(Path::new("/tmp/config.toml"), Some(toml), env_from(&[]))
            .unwrap_err();
        let message = err.to_string();
        assert!(message.contains("key_path"));
        assert!(message.contains("team_id"));
    }
}
