use std::collections::BTreeMap;
use std::env;
use std::path::{Path, PathBuf};

use mango_protocol::bots::{Effort, Model};
use serde::Deserialize;
use serde_json::Value;
use toml::Table;
use toml_edit::{ArrayOfTables, DocumentMut, Item, value};

const BUNDLED: &str = include_str!("../providers.toml");

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TransportKind {
    #[default]
    Acp,
    Direct,
}

impl std::fmt::Display for TransportKind {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Acp => f.write_str("acp"),
            Self::Direct => f.write_str("direct"),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ProviderSpec {
    pub id: String,
    pub label: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub install: Option<String>,
    #[serde(default)]
    pub transport: TransportKind,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub vault_env: BTreeMap<String, String>,
    #[serde(default)]
    pub optional_vault_env: BTreeMap<String, String>,
    #[serde(default)]
    pub login: Vec<String>,
    #[serde(default)]
    pub meta: Option<Value>,
    #[serde(default)]
    pub restricted_meta: Option<Value>,
    pub restricted: bool,
    #[serde(default = "enabled_by_default")]
    pub enabled: bool,
    #[serde(default)]
    pub compaction: bool,
    #[serde(default)]
    pub models: Vec<Model>,
    #[serde(default)]
    pub efforts: Vec<Effort>,
    #[serde(default)]
    pub model_env: BTreeMap<String, String>,
}

fn enabled_by_default() -> bool {
    true
}

impl ProviderSpec {
    pub(crate) fn program(&self, path: Option<&str>) -> Option<PathBuf> {
        find_program(&self.command, path)
    }

    pub(crate) fn model_env(&self, model: &str) -> impl Iterator<Item = (String, String)> {
        self.model_env
            .iter()
            .map(|(variable, value)| (variable.clone(), value.replace("{model}", model)))
    }

    pub(crate) fn session_meta(&self, restricted: bool) -> Option<Value> {
        let lockdown = self.restricted_meta.as_ref().filter(|_| restricted);
        match (self.meta.clone(), lockdown) {
            (Some(mut meta), Some(lockdown)) => {
                overlay(&mut meta, lockdown);
                Some(meta)
            }
            (meta, lockdown) => meta.or_else(|| lockdown.cloned()),
        }
    }
}

fn overlay(base: &mut Value, over: &Value) {
    match (base, over) {
        (Value::Object(base), Value::Object(over)) => {
            for (key, value) in over {
                overlay(base.entry(key.clone()).or_insert(Value::Null), value);
            }
        }
        (base, over) => *base = over.clone(),
    }
}

const NESTED_KEYS: [&str; 2] = ["meta", "restricted_meta"];

fn extend_nested(base: &mut Table, over: Table) {
    for (key, value) in over {
        match (base.get_mut(&key), value) {
            (Some(toml::Value::Table(base)), toml::Value::Table(over)) => extend_nested(base, over),
            (_, value) => {
                base.insert(key, value);
            }
        }
    }
}

#[derive(Deserialize)]
struct Entries {
    #[serde(default)]
    provider: Vec<Table>,
}

pub(crate) fn load(owner_file: &Path) -> Vec<ProviderSpec> {
    let bundled = parse(BUNDLED).unwrap_or_else(|error| {
        panic!("the bundled providers.toml is malformed: {error}");
    });
    let owner = match std::fs::read_to_string(owner_file) {
        Ok(text) => parse(&text).unwrap_or_else(|error| {
            eprintln!("bots ignore {}: {error}", owner_file.display());
            Vec::new()
        }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(error) => {
            eprintln!("bots cannot read {}: {error}", owner_file.display());
            Vec::new()
        }
    };
    merge(bundled, owner)
        .into_iter()
        .filter_map(|table| {
            let id = table
                .get("id")
                .and_then(|id| id.as_str())
                .map(str::to_owned);
            table
                .try_into()
                .map_err(|error| {
                    eprintln!("bots skip provider {id:?}: {error}");
                })
                .ok()
        })
        .collect()
}

fn parse(text: &str) -> Result<Vec<Table>, toml::de::Error> {
    Ok(toml::from_str::<Entries>(text)?.provider)
}

fn merge(mut providers: Vec<Table>, owner: Vec<Table>) -> Vec<Table> {
    for entry in owner {
        let id = entry.get("id").cloned();
        match providers
            .iter_mut()
            .find(|table| table.get("id") == id.as_ref())
        {
            Some(table) => {
                for (key, value) in entry {
                    match (table.get_mut(&key), value) {
                        (Some(toml::Value::Table(base)), toml::Value::Table(over))
                            if NESTED_KEYS.contains(&key.as_str()) =>
                        {
                            extend_nested(base, over);
                        }
                        (_, value) => {
                            table.insert(key, value);
                        }
                    }
                }
            }
            None => providers.push(entry),
        }
    }
    providers
}

pub(crate) fn set_enabled(owner_file: &Path, id: &str, enabled: bool) -> Result<(), String> {
    let shown = owner_file.display();
    let text = match std::fs::read_to_string(owner_file) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(error) => return Err(format!("cannot read {shown}: {error}")),
    };
    let mut document: DocumentMut = text
        .parse()
        .map_err(|error| format!("{shown} is not valid TOML: {error}"))?;
    let entries = document
        .entry("provider")
        .or_insert_with(|| Item::ArrayOfTables(ArrayOfTables::new()))
        .as_array_of_tables_mut()
        .ok_or_else(|| format!("provider in {shown} is not a list of [[provider]] tables"))?;
    if let Some(entry) = entries
        .iter_mut()
        .find(|entry| entry.get("id").and_then(Item::as_str) == Some(id))
    {
        entry["enabled"] = value(enabled);
    } else {
        let mut entry = toml_edit::Table::new();
        entry["id"] = value(id);
        entry["enabled"] = value(enabled);
        entries.push(entry);
    }
    let write = || {
        let dir = owner_file.parent().unwrap_or(Path::new("."));
        std::fs::create_dir_all(dir)?;
        let staged = owner_file.with_extension("toml.tmp");
        std::fs::write(&staged, document.to_string())?;
        std::fs::rename(&staged, owner_file)
    };
    write().map_err(|error: std::io::Error| format!("cannot write {shown}: {error}"))
}

pub(crate) fn find_program(command: &str, path: Option<&str>) -> Option<PathBuf> {
    let program = Path::new(command);
    if program.components().count() > 1 {
        return program.is_file().then(|| program.to_owned());
    }
    env::split_paths(path?)
        .map(|dir| dir.join(command))
        .find(|candidate| candidate.is_file())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_owner_entry_changes_single_keys_and_adds_new_providers() {
        let bundled = parse(
            r#"
            [[provider]]
            id = "a"
            label = "A"
            command = "a-acp"
            restricted = false
            enabled = false
            "#,
        )
        .unwrap();
        let owner = parse(
            r#"
            [[provider]]
            id = "a"
            enabled = true

            [[provider]]
            id = "b"
            label = "B"
            command = "/opt/b"
            restricted = true
            "#,
        )
        .unwrap();
        let merged: Vec<ProviderSpec> = merge(bundled, owner)
            .into_iter()
            .map(|table| table.try_into().unwrap())
            .collect();
        assert_eq!(merged.len(), 2);
        assert!(merged[0].enabled);
        assert_eq!(merged[0].command, "a-acp");
        assert_eq!(merged[1].id, "b");
        assert!(merged[1].enabled);
    }

    fn covers(whole: &Value, part: &Value) -> bool {
        match (whole, part) {
            (Value::Object(whole), Value::Object(part)) => part
                .iter()
                .all(|(key, value)| whole.get(key).is_some_and(|found| covers(found, value))),
            (whole, part) => whole == part,
        }
    }

    #[test]
    fn the_bundled_providers_keep_native_tools_unless_the_owner_restricts_them() {
        let providers = load(Path::new("/nonexistent/providers.toml"));
        assert!(
            providers
                .iter()
                .any(|provider| provider.enabled && provider.restricted_meta.is_some())
        );
        for provider in &providers {
            assert!(!provider.restricted, "{}", provider.id);
            assert_eq!(
                provider.session_meta(provider.restricted),
                provider.meta,
                "{}",
                provider.id
            );
            if let Some(lockdown) = &provider.restricted_meta {
                let open = provider.meta.clone().unwrap_or(Value::Null);
                assert!(!covers(&open, lockdown), "{}", provider.id);
                let locked = provider.session_meta(true).unwrap();
                assert!(covers(&locked, lockdown), "{}", provider.id);
            }
        }
    }

    #[test]
    fn an_owner_restriction_locks_a_provider_to_the_mango_tools() {
        let bundled = load(Path::new("/nonexistent/providers.toml"));
        let target = bundled
            .iter()
            .find(|provider| provider.meta.is_some() && provider.restricted_meta.is_some())
            .unwrap();
        let dir = std::env::temp_dir().join(format!("mango-providers-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let owner = dir.join("providers.toml");
        std::fs::write(
            &owner,
            format!(
                "[[provider]]\nid = \"{}\"\nrestricted = true\n\n[provider.meta.owner]\nmodel = \"x\"\n",
                target.id
            ),
        )
        .unwrap();
        let providers = load(&owner);
        std::fs::remove_dir_all(&dir).unwrap();
        let provider = providers
            .iter()
            .find(|provider| provider.id == target.id)
            .unwrap();
        assert!(provider.restricted);
        let locked = provider.session_meta(provider.restricted).unwrap();
        assert!(covers(&locked, target.restricted_meta.as_ref().unwrap()));
        assert!(covers(&locked, target.meta.as_ref().unwrap()));
        assert_eq!(locked["owner"]["model"], "x");
        assert!(
            providers
                .iter()
                .filter(|other| other.id != target.id)
                .all(|other| !other.restricted)
        );
    }

    #[test]
    fn the_zai_provider_declares_glm_efforts_and_per_model_capabilities() {
        let bundled = load(Path::new("/nonexistent/providers.toml"));
        let provider = |id: &str| bundled.iter().find(|provider| provider.id == id).unwrap();
        let zai = provider("zai");
        let efforts: Vec<&str> = zai
            .efforts
            .iter()
            .map(|effort| effort.id.as_str())
            .collect();
        assert_eq!(efforts, ["low", "medium", "high", "xhigh", "max"]);
        assert_eq!(
            zai.model_env("glm-5.4").collect::<Vec<_>>(),
            [
                (
                    "ANTHROPIC_CUSTOM_MODEL_OPTION".to_owned(),
                    "glm-5.4".to_owned()
                ),
                (
                    "ANTHROPIC_CUSTOM_MODEL_OPTION_SUPPORTED_CAPABILITIES".to_owned(),
                    "effort,xhigh_effort,max_effort,thinking".to_owned()
                ),
            ]
        );
        assert_eq!(provider("claude").model_env("opus").count(), 0);
    }

    #[test]
    fn optional_vault_env_and_login_parse_from_toml_and_bundled_providers() {
        let parsed: ProviderSpec = parse(
            r#"
            [[provider]]
            id = "a"
            label = "A"
            command = "a-acp"
            login = ["a-cli", "login"]
            restricted = false
            enabled = false

            [provider.optional_vault_env]
            A_API_KEY = "a-api-key"
            "#,
        )
        .unwrap()
        .into_iter()
        .next()
        .unwrap()
        .try_into()
        .unwrap();
        assert_eq!(
            parsed
                .optional_vault_env
                .get("A_API_KEY")
                .map(String::as_str),
            Some("a-api-key")
        );
        assert_eq!(parsed.login, vec!["a-cli".to_owned(), "login".to_owned()]);

        let bundled = load(Path::new("/nonexistent/providers.toml"));
        assert!(
            bundled
                .iter()
                .any(|provider| !provider.optional_vault_env.is_empty()
                    && !provider.login.is_empty())
        );
        assert!(bundled.len() >= 8);
        assert!(
            bundled
                .iter()
                .all(|provider| provider.transport == TransportKind::Acp)
        );
    }

    #[test]
    fn transport_kind_defaults_to_acp_and_accepts_direct() {
        let parsed: Vec<ProviderSpec> = parse(
            r#"
            [[provider]]
            id = "a"
            label = "A"
            command = "a-bin"
            restricted = false
            enabled = false

            [[provider]]
            id = "b"
            label = "B"
            command = "b-bin"
            transport = "direct"
            restricted = false
            enabled = false
            "#,
        )
        .unwrap()
        .into_iter()
        .map(|table| table.try_into().unwrap())
        .collect();
        assert_eq!(parsed[0].transport, TransportKind::Acp);
        assert_eq!(parsed[1].transport, TransportKind::Direct);
    }
}
