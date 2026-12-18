use std::fs;
use std::net::IpAddr;
use std::path::{Path, PathBuf};

use reqwest::Url;
use serde::Deserialize;

pub const DEFAULT_TOPIC: &str = "app.mango.ios";
pub const ENV_KEY_PATH: &str = "MANGO_APNS_KEY_PATH";
pub const ENV_KEY_ID: &str = "MANGO_APNS_KEY_ID";
pub const ENV_TEAM_ID: &str = "MANGO_APNS_TEAM_ID";
pub const ENV_TOPIC: &str = "MANGO_APNS_TOPIC";
pub const ENV_ENDPOINT: &str = "MANGO_APNS_ENDPOINT";
pub const ENV_RELAY_URL: &str = "MANGO_PUSH_RELAY_URL";
pub const ENV_RELAY_TOKEN: &str = "MANGO_PUSH_RELAY_TOKEN";

const BUILT_IN_RELAY: RelayDefaults = RelayDefaults {
    url: option_env!("MANGO_DEFAULT_PUSH_RELAY_URL"),
    token: option_env!("MANGO_DEFAULT_PUSH_RELAY_TOKEN"),
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApnsConfig {
    pub key_path: PathBuf,
    pub key_id: String,
    pub team_id: String,
    pub topic: String,
    pub endpoint: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RelayConfig {
    pub url: String,
    pub token: Option<String>,
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct PushConfig {
    pub apns: Option<ApnsConfig>,
    pub relay: Option<RelayConfig>,
}

#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct RelayDefaults {
    pub(crate) url: Option<&'static str>,
    pub(crate) token: Option<&'static str>,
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
    #[error("push relay URL {url:?} must be an https URL (http only for loopback)")]
    InsecureRelay { url: String },
}

#[derive(Default, Deserialize)]
struct ConfigFile {
    push: Option<PushSection>,
}

#[derive(Default, Deserialize)]
struct PushSection {
    apns: Option<ApnsSection>,
    relay: Option<RelaySection>,
}

#[derive(Default, Deserialize)]
struct ApnsSection {
    key_path: Option<String>,
    key_id: Option<String>,
    team_id: Option<String>,
    topic: Option<String>,
    endpoint: Option<String>,
}

#[derive(Default, Deserialize)]
struct RelaySection {
    url: Option<String>,
    token: Option<String>,
}

pub fn load_push_config(config_path: &Path) -> PushConfig {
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
    resolve_push_config(config_path, text.as_deref(), process_env, BUILT_IN_RELAY)
}

pub fn apns_config_from_env() -> Result<Option<ApnsConfig>, ConfigError> {
    apns_config(ApnsSection::default(), process_env)
}

fn process_env(name: &str) -> Option<String> {
    std::env::var(name).ok()
}

pub(crate) fn resolve_push_config(
    config_path: &Path,
    toml_text: Option<&str>,
    env: impl Fn(&str) -> Option<String>,
    defaults: RelayDefaults,
) -> PushConfig {
    let section = parse_push_section(config_path, toml_text).unwrap_or_else(|error| {
        eprintln!("push: {error}; using env config only");
        PushSection::default()
    });
    let apns = apns_config(section.apns.unwrap_or_default(), &env).unwrap_or_else(|error| {
        eprintln!("push: {error}; direct APNs delivery disabled");
        None
    });
    let relay =
        relay_config(section.relay.unwrap_or_default(), &env, defaults).unwrap_or_else(|error| {
            eprintln!("push: {error}; push relay disabled");
            None
        });
    PushConfig { apns, relay }
}

#[cfg(test)]
fn resolve_apns_config(
    config_path: &Path,
    toml_text: Option<&str>,
    env: impl Fn(&str) -> Option<String>,
) -> Result<Option<ApnsConfig>, ConfigError> {
    let section = parse_push_section(config_path, toml_text)?;
    apns_config(section.apns.unwrap_or_default(), env)
}

fn parse_push_section(
    config_path: &Path,
    toml_text: Option<&str>,
) -> Result<PushSection, ConfigError> {
    let Some(text) = toml_text else {
        return Ok(PushSection::default());
    };
    let parsed: ConfigFile = toml::from_str(text).map_err(|source| ConfigError::Parse {
        path: config_path.to_owned(),
        source,
    })?;
    Ok(parsed.push.unwrap_or_default())
}

fn pick(
    env: &impl Fn(&str) -> Option<String>,
    env_name: &str,
    file_value: Option<String>,
) -> Option<String> {
    env(env_name)
        .and_then(|value| non_empty(&value))
        .or_else(|| file_value.and_then(|value| non_empty(&value)))
}

fn relay_config(
    file_relay: RelaySection,
    env: impl Fn(&str) -> Option<String>,
    defaults: RelayDefaults,
) -> Result<Option<RelayConfig>, ConfigError> {
    let token = pick(&env, ENV_RELAY_TOKEN, file_relay.token);
    let (url, token) = match pick(&env, ENV_RELAY_URL, file_relay.url) {
        Some(url) => (url, token),
        None => match defaults.url.and_then(non_empty) {
            Some(url) => (url, token.or_else(|| defaults.token.and_then(non_empty))),
            None => return Ok(None),
        },
    };
    let url = url.trim_end_matches('/').to_owned();
    if !is_secure_relay(&url) {
        return Err(ConfigError::InsecureRelay { url });
    }
    Ok(Some(RelayConfig { url, token }))
}

fn is_secure_relay(url: &str) -> bool {
    let Ok(parsed) = Url::parse(url) else {
        return false;
    };
    match parsed.scheme() {
        "https" => parsed.host().is_some(),
        "http" => parsed.host_str().is_some_and(|host| {
            host == "localhost"
                || host
                    .trim_start_matches('[')
                    .trim_end_matches(']')
                    .parse::<IpAddr>()
                    .is_ok_and(|ip| ip.is_loopback())
        }),
        _ => false,
    }
}

fn apns_config(
    file_apns: ApnsSection,
    env: impl Fn(&str) -> Option<String>,
) -> Result<Option<ApnsConfig>, ConfigError> {
    let key_path = pick(&env, ENV_KEY_PATH, file_apns.key_path);
    let key_id = pick(&env, ENV_KEY_ID, file_apns.key_id);
    let team_id = pick(&env, ENV_TEAM_ID, file_apns.team_id);
    let topic = pick(&env, ENV_TOPIC, file_apns.topic).unwrap_or_else(|| DEFAULT_TOPIC.to_owned());
    let endpoint = pick(&env, ENV_ENDPOINT, file_apns.endpoint);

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

    const NO_DEFAULTS: RelayDefaults = RelayDefaults {
        url: None,
        token: None,
    };

    const BUILT_IN: RelayDefaults = RelayDefaults {
        url: Some("https://push.mango.example/"),
        token: Some("built-in-token"),
    };

    fn resolve(toml: Option<&str>, pairs: &[(&str, &str)], defaults: RelayDefaults) -> PushConfig {
        resolve_push_config(
            Path::new("/tmp/config.toml"),
            toml,
            env_from(pairs),
            defaults,
        )
    }

    #[test]
    fn relay_is_off_without_url_and_reads_the_push_relay_section() {
        assert_eq!(resolve(None, &[], NO_DEFAULTS), PushConfig::default());
        let config = resolve(
            Some(
                r#"
[push.relay]
url = "https://relay.example.com/"
token = "file-token"
"#,
            ),
            &[],
            NO_DEFAULTS,
        );
        assert_eq!(config.apns, None);
        assert_eq!(
            config.relay,
            Some(RelayConfig {
                url: "https://relay.example.com".to_owned(),
                token: Some("file-token".to_owned()),
            })
        );
    }

    #[test]
    fn relay_env_overrides_the_file_and_the_built_in_default() {
        let config = resolve(
            Some("[push.relay]\nurl = \"https://file.example.com\"\ntoken = \"file\"\n"),
            &[
                (ENV_RELAY_URL, "https://env.example.com"),
                (ENV_RELAY_TOKEN, "env"),
            ],
            BUILT_IN,
        );
        assert_eq!(
            config.relay,
            Some(RelayConfig {
                url: "https://env.example.com".to_owned(),
                token: Some("env".to_owned()),
            })
        );
    }

    #[test]
    fn built_in_relay_is_used_with_zero_config_and_its_token_never_leaves_for_another_url() {
        assert_eq!(
            resolve(None, &[], BUILT_IN).relay,
            Some(RelayConfig {
                url: "https://push.mango.example".to_owned(),
                token: Some("built-in-token".to_owned()),
            })
        );
        assert_eq!(
            resolve(
                None,
                &[(ENV_RELAY_URL, "https://own.example.com")],
                BUILT_IN
            )
            .relay,
            Some(RelayConfig {
                url: "https://own.example.com".to_owned(),
                token: None,
            })
        );
    }

    #[test]
    fn empty_built_in_defaults_are_ignored() {
        let empty = RelayDefaults {
            url: Some(""),
            token: Some(""),
        };
        assert_eq!(resolve(None, &[], empty).relay, None);
        let url_only = RelayDefaults {
            url: BUILT_IN.url,
            token: Some(" "),
        };
        assert_eq!(
            resolve(None, &[], url_only).relay,
            Some(RelayConfig {
                url: "https://push.mango.example".to_owned(),
                token: None,
            })
        );
    }

    #[test]
    fn relay_url_keeps_its_path_prefix() {
        assert_eq!(
            resolve(
                None,
                &[(ENV_RELAY_URL, "https://relay.example.com/mango-push/")],
                NO_DEFAULTS
            )
            .relay
            .map(|relay| relay.url)
            .as_deref(),
            Some("https://relay.example.com/mango-push")
        );
    }

    #[test]
    fn plain_http_relay_is_refused_except_on_loopback() {
        assert_eq!(
            resolve(
                None,
                &[(ENV_RELAY_URL, "http://relay.example.com")],
                NO_DEFAULTS
            )
            .relay,
            None
        );
        for url in [
            "http://127.0.0.1:8080",
            "http://localhost:9",
            "http://[::1]:7",
        ] {
            assert_eq!(
                resolve(None, &[(ENV_RELAY_URL, url)], NO_DEFAULTS)
                    .relay
                    .map(|relay| relay.url),
                Some(url.to_owned())
            );
        }
        assert_eq!(
            resolve(
                None,
                &[(ENV_RELAY_URL, "ftp://relay.example.com")],
                NO_DEFAULTS
            )
            .relay,
            None
        );
    }

    #[test]
    fn apns_and_relay_resolve_together_and_a_broken_apns_section_keeps_the_relay() {
        let config = resolve(
            Some(
                r#"
[push.apns]
key_id = "ONLYKEYID"

[push.relay]
url = "https://relay.example.com"
"#,
            ),
            &[],
            NO_DEFAULTS,
        );
        assert_eq!(config.apns, None);
        assert_eq!(
            config.relay.map(|relay| relay.url).as_deref(),
            Some("https://relay.example.com")
        );
    }
}
