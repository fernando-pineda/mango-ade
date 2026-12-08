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
    #[serde(default)]
    pub aliases: Vec<String>,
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

    fn answers_to(&self, name: &str) -> bool {
        self.id == name || self.command == name || self.aliases.iter().any(|alias| alias == name)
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

pub(crate) fn resolve_program(
    providers: &[ProviderSpec],
    requested: &str,
    path: Option<&str>,
) -> Result<String, String> {
    let provider = providers
        .iter()
        .find(|spec| spec.vault_env.is_empty() && spec.answers_to(requested));
    let command = provider.map_or(requested, |spec| spec.command.as_str());
    let relative = Path::new(command);
    if provider.is_none() && relative.is_relative() && relative.components().count() > 1 {
        return Ok(command.to_owned());
    }
    find_program(command, path)
        .map(|_| command.to_owned())
        .ok_or_else(|| format!("{command} is not on the login shell PATH"))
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

    fn spec(id: &str, command: &str, aliases: &[&str]) -> ProviderSpec {
        ProviderSpec {
            id: id.to_owned(),
            label: id.to_owned(),
            command: command.to_owned(),
            aliases: aliases.iter().map(|alias| (*alias).to_owned()).collect(),
            profile: Profile::Claude,
            install: None,
            env: BTreeMap::new(),
            vault_env: BTreeMap::new(),
            optional_vault_env: BTreeMap::new(),
            enabled: true,
        }
    }

    struct BinDir(PathBuf);

    impl BinDir {
        fn new(tag: &str, binaries: &[&str]) -> Self {
            let dir = env::temp_dir().join(format!("mango-bin-{tag}-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            for binary in binaries {
                std::fs::write(dir.join(binary), "").unwrap();
            }
            Self(dir)
        }

        fn path(&self) -> Option<&str> {
            self.0.to_str()
        }
    }

    impl Drop for BinDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn the_provider_id_of_claude_code_resolves_to_the_claude_binary() {
        let bin = BinDir::new("alias", &["claude"]);
        let path = bin.path();
        let bundled = load(Path::new("/nonexistent/providers.toml"));
        assert_eq!(
            resolve_program(&bundled, "claude-code", path).as_deref(),
            Ok("claude")
        );
        assert_eq!(
            resolve_program(&bundled, "claude", path).as_deref(),
            Ok("claude")
        );
    }

    #[test]
    fn a_provider_id_alias_or_command_resolves_to_its_command() {
        let bin = BinDir::new("command", &["real-cli"]);
        let path = bin.path();
        let specs = [spec("friendly", "real-cli", &["nick"])];
        for requested in ["friendly", "nick", "real-cli"] {
            assert_eq!(
                resolve_program(&specs, requested, path).as_deref(),
                Ok("real-cli"),
                "{requested}"
            );
        }
    }

    #[test]
    fn a_raw_program_found_on_the_path_passes_through_unchanged() {
        let bin = BinDir::new("raw", &["my-tool"]);
        assert_eq!(
            resolve_program(&[], "my-tool", bin.path()).as_deref(),
            Ok("my-tool")
        );
    }

    #[test]
    fn a_relative_program_path_is_left_for_the_worker_folder_to_resolve() {
        assert_eq!(
            resolve_program(&[], "./scripts/agent.sh", None).as_deref(),
            Ok("./scripts/agent.sh")
        );
    }

    #[test]
    fn a_provider_that_needs_vault_credentials_is_never_launched_as_its_bare_command() {
        let bin = BinDir::new("vault", &["claude"]);
        let bundled = load(Path::new("/nonexistent/providers.toml"));
        assert_eq!(
            resolve_program(&bundled, "zai", bin.path()),
            Err("zai is not on the login shell PATH".to_owned())
        );
    }

    #[test]
    fn an_unknown_program_missing_from_the_path_is_a_clear_error() {
        let bin = BinDir::new("missing", &["claude"]);
        let path = bin.path();
        let bundled = load(Path::new("/nonexistent/providers.toml"));
        assert_eq!(
            resolve_program(&bundled, "no-such-cli", path),
            Err("no-such-cli is not on the login shell PATH".to_owned())
        );
        assert_eq!(
            resolve_program(&bundled, "codex", path),
            Err("codex is not on the login shell PATH".to_owned())
        );
        assert_eq!(
            resolve_program(&[], "claude", None),
            Err("claude is not on the login shell PATH".to_owned())
        );
    }

    #[test]
    fn the_bundled_providers_each_name_a_cli_and_its_profile() {
        let bundled = load(Path::new("/nonexistent/providers.toml"));
        let ids: Vec<&str> = bundled
            .iter()
            .map(|provider| provider.id.as_str())
            .collect();
        assert_eq!(ids, ["claude", "zai", "vibe", "antigravity", "codex"]);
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
