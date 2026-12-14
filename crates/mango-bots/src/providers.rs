use std::collections::BTreeMap;
use std::env;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use serde_json::Value;
use toml::Table;
use toml_edit::{ArrayOfTables, DocumentMut, Item, value};

use crate::flag_meta::FlagMeta;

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
    pub cli: Option<String>,
    #[serde(default)]
    pub aliases: Vec<String>,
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
    #[serde(default)]
    pub extra_args_meta: Option<FlagMeta>,
    pub restricted: bool,
    #[serde(default = "enabled_by_default")]
    pub enabled: bool,
    #[serde(default)]
    #[allow(dead_code)]
    pub compaction: bool,
    #[serde(default)]
    pub image_generation: bool,
}

fn enabled_by_default() -> bool {
    true
}

impl ProviderSpec {
    pub(crate) fn program(&self, path: Option<&str>) -> Option<PathBuf> {
        find_program(&self.command, path)
    }

    fn cli(&self) -> &str {
        self.cli.as_deref().unwrap_or(&self.command)
    }

    fn answers_to(&self, name: &str) -> bool {
        self.id == name || self.cli() == name || self.aliases.iter().any(|alias| alias == name)
    }

    pub(crate) fn launch_args(&self, extra: &[String]) -> Vec<String> {
        let mut args = self.args.clone();
        if self.extra_args_meta.is_none() {
            args.extend_from_slice(extra);
        }
        args
    }

    pub(crate) fn session_meta(
        &self,
        restricted: bool,
        extra: &[String],
    ) -> Result<Option<Value>, String> {
        let lockdown = self.restricted_meta.as_ref().filter(|_| restricted);
        let mut meta = self.meta.clone();
        if let Some(flags) = &self.extra_args_meta
            && let Some(flagged) = flags.meta(extra, lockdown.is_some())?
        {
            match &mut meta {
                Some(meta) => overlay(meta, &flagged),
                None => meta = Some(flagged),
            }
        }
        Ok(match (meta, lockdown) {
            (Some(mut meta), Some(lockdown)) => {
                overlay(&mut meta, lockdown);
                Some(meta)
            }
            (meta, lockdown) => meta.or_else(|| lockdown.cloned()),
        })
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

pub(crate) fn resolve_program(
    providers: &[ProviderSpec],
    requested: &str,
    path: Option<&str>,
) -> Result<String, String> {
    let provider = providers
        .iter()
        .find(|spec| spec.vault_env.is_empty() && spec.answers_to(requested));
    let command = provider.map_or(requested, ProviderSpec::cli);
    let relative = Path::new(command);
    if provider.is_none() && relative.is_relative() && relative.components().count() > 1 {
        return Ok(command.to_owned());
    }
    find_program(command, path)
        .map(|_| command.to_owned())
        .ok_or_else(|| format!("{command} is not on the login shell PATH"))
}

pub(crate) fn split_args(text: &str) -> Result<Vec<String>, String> {
    shlex::split(text).ok_or_else(|| "additional parameters have an unclosed quote".to_owned())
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
    fn split_args_respects_quotes_and_refuses_an_unclosed_one() {
        assert_eq!(
            split_args(r#"--model glm-5 --append "two words" 'it''s' a\ b"#).unwrap(),
            ["--model", "glm-5", "--append", "two words", "its", "a b"]
        );
        assert_eq!(split_args("  ").unwrap(), Vec::<String>::new());
        assert!(split_args(r#"--append "open"#).is_err());
        assert_eq!(
            split_args("$(touch /tmp/x) `id` ; rm").unwrap(),
            ["$(touch", "/tmp/x)", "`id`", ";", "rm"]
        );
    }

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
                provider.session_meta(provider.restricted, &[]).unwrap(),
                provider.meta,
                "{}",
                provider.id
            );
            if let Some(lockdown) = &provider.restricted_meta {
                let open = provider.meta.clone().unwrap_or(Value::Null);
                assert!(!covers(&open, lockdown), "{}", provider.id);
                let locked = provider.session_meta(true, &[]).unwrap().unwrap();
                assert!(covers(&locked, lockdown), "{}", provider.id);
            }
        }
    }

    #[test]
    fn the_bundled_claude_flags_become_session_options_and_stay_out_of_argv() {
        let providers = load(Path::new("/nonexistent/providers.toml"));
        let provider = providers
            .iter()
            .find(|provider| provider.extra_args_meta.is_some())
            .unwrap();
        let extra = split_args(
            "--settings /home/o/zai.json --model glm-5.3-flash --effort max --add-dir /a --agent reviewer --verbose --allowed-tools Bash",
        )
        .unwrap();
        assert_eq!(provider.launch_args(&extra), provider.args);
        let open = provider.session_meta(false, &extra).unwrap().unwrap();
        assert_eq!(
            open["claudeCode"]["options"],
            serde_json::json!({
                "settings": "/home/o/zai.json",
                "model": "glm-5.3-flash",
                "effort": "max",
                "additionalDirectories": ["/a"],
                "agent": "reviewer",
                "extraArgs": { "verbose": null, "allowed-tools": "Bash" },
            })
        );
        let locked = provider.session_meta(true, &extra).unwrap().unwrap();
        assert!(covers(&locked, provider.restricted_meta.as_ref().unwrap()));
        assert_eq!(locked["claudeCode"]["options"]["model"], "glm-5.3-flash");
        assert_eq!(locked["claudeCode"]["options"]["extraArgs"], Value::Null);
    }

    #[test]
    fn a_provider_without_a_flag_mapping_forwards_the_flags_as_argv() {
        let plain = spec("plain", "plain", &[]);
        let extra = split_args("--model x --verbose").unwrap();
        assert_eq!(plain.launch_args(&extra), ["--model", "x", "--verbose"]);
        assert_eq!(plain.session_meta(false, &extra).unwrap(), None);
    }

    #[test]
    fn an_owner_restriction_locks_a_provider_to_the_mango_tools() {
        let bundled = load(Path::new("/nonexistent/providers.toml"));
        let target = bundled
            .iter()
            .find(|provider| provider.restricted_meta.is_some())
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
        let locked = provider
            .session_meta(provider.restricted, &[])
            .unwrap()
            .unwrap();
        assert!(covers(&locked, target.restricted_meta.as_ref().unwrap()));
        assert_eq!(locked["owner"]["model"], "x");
        assert!(
            providers
                .iter()
                .filter(|other| other.id != target.id)
                .all(|other| !other.restricted)
        );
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
        assert!(bundled.iter().any(|provider| !provider.login.is_empty()));
        assert!(
            bundled
                .iter()
                .all(|provider| provider.transport == TransportKind::Acp)
        );
    }

    fn spec(id: &str, command: &str, aliases: &[&str]) -> ProviderSpec {
        ProviderSpec {
            id: id.to_owned(),
            label: id.to_owned(),
            command: format!("{command}-acp"),
            args: Vec::new(),
            cli: Some(command.to_owned()),
            aliases: aliases.iter().map(|alias| (*alias).to_owned()).collect(),
            install: None,
            transport: TransportKind::Acp,
            env: BTreeMap::new(),
            vault_env: BTreeMap::new(),
            optional_vault_env: BTreeMap::new(),
            login: Vec::new(),
            meta: None,
            restricted_meta: None,
            extra_args_meta: None,
            restricted: false,
            enabled: true,
            compaction: false,
            image_generation: false,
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
            resolve_program(&bundled, "opencode", path),
            Err("opencode is not on the login shell PATH".to_owned())
        );
        assert_eq!(
            resolve_program(&[], "claude", None),
            Err("claude is not on the login shell PATH".to_owned())
        );
    }

    #[test]
    fn exactly_the_four_acp_providers_ship_enabled() {
        let bundled = load(Path::new("/nonexistent/providers.toml"));
        let ids: Vec<&str> = bundled
            .iter()
            .map(|provider| provider.id.as_str())
            .collect();
        assert_eq!(ids, ["claude", "codex", "antigravity", "opencode"]);
        for provider in &bundled {
            assert!(provider.enabled, "{}", provider.id);
            assert_eq!(provider.transport, TransportKind::Acp, "{}", provider.id);
            assert!(provider.install.is_some(), "{}", provider.id);
        }
        let claude = &bundled[0];
        assert_eq!(claude.command, "claude-agent-acp");
        assert!(claude.compaction);
        assert!(claude.meta.is_none());
        let commands: Vec<(&str, &[String])> = bundled
            .iter()
            .map(|provider| (provider.command.as_str(), provider.args.as_slice()))
            .collect();
        assert_eq!(commands[1], ("codex-acp", &[][..]));
        assert_eq!(commands[2], ("agy", &["acp".to_owned()][..]));
        assert_eq!(commands[3], ("opencode", &["acp".to_owned()][..]));
        assert_eq!(bundled[1].login, ["codex", "login"]);
        assert_eq!(bundled[3].login, ["opencode", "auth", "login"]);
        assert_eq!(
            bundled[3].install.as_deref(),
            Some("curl -fsSL https://opencode.ai/v2/install | bash")
        );
        let images: Vec<bool> = bundled
            .iter()
            .map(|provider| provider.image_generation)
            .collect();
        assert_eq!(images, [false, true, true, true]);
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
