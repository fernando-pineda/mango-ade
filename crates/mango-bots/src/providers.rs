use std::collections::BTreeMap;
use std::env;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use toml::Table;
use toml_edit::{ArrayOfTables, DocumentMut, Item, value};

use crate::profiles::Profile;

const BUNDLED: &str = include_str!("../providers.toml");

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ProviderSpec {
    pub id: String,
    pub label: String,
    pub command: String,
    pub profile: Profile,
    #[serde(default)]
    pub install: Option<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub vault_env: BTreeMap<String, String>,
    #[serde(default)]
    pub optional_vault_env: BTreeMap<String, String>,
    #[serde(default = "enabled_by_default")]
    pub enabled: bool,
}

fn enabled_by_default() -> bool {
    true
}

impl ProviderSpec {
    pub(crate) fn program(&self, path: Option<&str>) -> Option<PathBuf> {
        find_program(&self.command, path)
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
            Some(table) => table.extend(entry),
            None if entry.contains_key("command") => providers.push(entry),
            None => {}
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
    fn an_owner_entry_changes_single_keys_adds_new_providers_and_skips_bare_unknown_ids() {
        let bundled = parse(
            r#"
            [[provider]]
            id = "a"
            label = "A"
            command = "a-cli"
            profile = "claude"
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
            id = "gone"
            enabled = true

            [[provider]]
            id = "b"
            label = "B"
            command = "/opt/b"
            profile = "vibe"
            "#,
        )
        .unwrap();
        let merged: Vec<ProviderSpec> = merge(bundled, owner)
            .into_iter()
            .map(|table| table.try_into().unwrap())
            .collect();
        assert_eq!(merged.len(), 2);
        assert!(merged[0].enabled);
        assert_eq!(merged[0].command, "a-cli");
        assert_eq!(merged[1].id, "b");
        assert_eq!(merged[1].profile, Profile::Vibe);
        assert!(merged[1].enabled);
    }

    #[test]
    fn the_bundled_providers_each_name_a_cli_and_its_profile() {
        let bundled = load(Path::new("/nonexistent/providers.toml"));
        let ids: Vec<&str> = bundled
            .iter()
            .map(|provider| provider.id.as_str())
            .collect();
        assert_eq!(ids, ["claude", "zai", "vibe", "codex"]);
        for provider in &bundled {
            assert_eq!(
                provider.command,
                provider.profile.command(),
                "{}",
                provider.id
            );
        }
        let zai = bundled
            .iter()
            .find(|provider| provider.id == "zai")
            .unwrap();
        assert_eq!(zai.profile, Profile::Claude);
        assert_eq!(
            zai.vault_env
                .get("ANTHROPIC_AUTH_TOKEN")
                .map(String::as_str),
            Some("zai-api-key")
        );
        let vibe = bundled
            .iter()
            .find(|provider| provider.id == "vibe")
            .unwrap();
        assert!(vibe.optional_vault_env.contains_key("MISTRAL_API_KEY"));
        assert!(
            !bundled
                .iter()
                .find(|provider| provider.id == "codex")
                .unwrap()
                .enabled
        );
    }
}
