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

    pub(crate) fn apply(&self, command: &[String], cwd: &str) -> Launch {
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
        let cwd_json = json_escape_body(cwd);
        let (program, args) = command.split_at(1);
        let added = expand_args(&alias.args, args, cwd, &cwd_json);
        let env = alias
            .env
            .iter()
            .map(|(key, value)| (key.clone(), expand_template(value, cwd, &cwd_json)))
            .collect();
        Launch {
            command: program
                .iter()
                .cloned()
                .chain(added)
                .chain(args.iter().cloned())
                .collect(),
            env,
        }
    }
}

fn json_escape_body(value: &str) -> String {
    let quoted = serde_json::to_string(value).expect("string serializes to JSON");
    quoted
        .strip_prefix('"')
        .and_then(|rest| rest.strip_suffix('"'))
        .expect("serialized JSON string is quoted")
        .to_owned()
}

fn expand_template(template: &str, cwd: &str, cwd_json: &str) -> String {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(pos) = rest.find('{') {
        out.push_str(&rest[..pos]);
        rest = &rest[pos..];
        if let Some(after) = rest.strip_prefix("{cwd_json}") {
            out.push_str(cwd_json);
            rest = after;
        } else if let Some(after) = rest.strip_prefix("{cwd}") {
            out.push_str(cwd);
            rest = after;
        } else {
            out.push('{');
            rest = &rest[1..];
        }
    }
    out.push_str(rest);
    out
}

fn flag_name(arg: &str) -> Option<&str> {
    if !arg.starts_with('-') || arg == "-" || arg == "--" {
        return None;
    }
    Some(arg.split_once('=').map_or(arg, |(name, _)| name))
}

fn args_have_flag(args: &[String], flag: &str) -> bool {
    args.iter()
        .any(|existing| flag_name(existing) == Some(flag))
}

fn is_paired_value(raw_next: &str) -> bool {
    !raw_next.starts_with('-') || raw_next.starts_with('{') || raw_next.contains("{cwd")
}

fn expand_args(
    alias_args: &[String],
    caller_args: &[String],
    cwd: &str,
    cwd_json: &str,
) -> Vec<String> {
    let mut added = Vec::with_capacity(alias_args.len());
    let mut i = 0;
    while i < alias_args.len() {
        let raw_arg = &alias_args[i];
        let expanded = expand_template(raw_arg, cwd, cwd_json);
        if let Some(flag) = flag_name(&expanded) {
            let takes_next_value = !raw_arg.contains('=')
                && alias_args
                    .get(i + 1)
                    .is_some_and(|next| is_paired_value(next));
            if args_have_flag(caller_args, flag) {
                i += if takes_next_value { 2 } else { 1 };
                continue;
            }
            added.push(expanded);
            if takes_next_value {
                added.push(expand_template(&alias_args[i + 1], cwd, cwd_json));
                i += 2;
                continue;
            }
            i += 1;
            continue;
        }
        if !caller_args.contains(&expanded) {
            added.push(expanded);
        }
        i += 1;
    }
    added
}

#[cfg(test)]
mod tests {
    use super::{ConfigFile, LaunchAliases};

    fn aliases_from_toml(source: &str) -> LaunchAliases {
        let file: ConfigFile = toml::from_str(source).unwrap();
        LaunchAliases(file.launch)
    }

    fn cmd(parts: &[&str]) -> Vec<String> {
        parts.iter().map(|part| (*part).to_owned()).collect()
    }

    #[test]
    fn expands_cwd_in_args_and_env() {
        let aliases = aliases_from_toml(
            r#"
[launch.agy]
args = ["--workspace", "{cwd}"]
env = { WORKSPACE_DIR = "{cwd}", PREFIXED = "dir={cwd}" }
"#,
        );
        let launch = aliases.apply(&cmd(&["/usr/local/bin/agy", "open"]), "/tmp/my project");
        assert_eq!(
            launch.command,
            cmd(&[
                "/usr/local/bin/agy",
                "--workspace",
                "/tmp/my project",
                "open"
            ])
        );
        assert_eq!(
            launch.env,
            vec![
                ("PREFIXED".to_owned(), "dir=/tmp/my project".to_owned()),
                ("WORKSPACE_DIR".to_owned(), "/tmp/my project".to_owned()),
            ]
        );
    }

    #[test]
    fn expands_cwd_json_with_spaces_quotes_and_backslashes_into_valid_json() {
        let aliases = aliases_from_toml(
            r#"
[launch.agy]
args = ["--settings", '{"trustedWorkspaces":["{cwd_json}"]}']
env = { SETTINGS_JSON = '{"cwd":"{cwd_json}"}' }
"#,
        );
        let cwd = r#"/tmp/dir with spaces/"quoted"\back\slash"#;
        let launch = aliases.apply(&cmd(&["agy", "chat"]), cwd);
        assert_eq!(launch.command[0], "agy");
        assert_eq!(launch.command[1], "--settings");
        assert_eq!(launch.command[3], "chat");

        let parsed_arg: serde_json::Value = serde_json::from_str(&launch.command[2]).unwrap();
        assert_eq!(parsed_arg["trustedWorkspaces"][0], cwd);

        let parsed_env: serde_json::Value = serde_json::from_str(&launch.env[0].1).unwrap();
        assert_eq!(parsed_env["cwd"], cwd);
    }

    #[test]
    fn does_not_double_expand_literal_placeholders_inside_cwd() {
        let aliases = aliases_from_toml(
            r#"
[launch.agy]
args = ["--settings", '{"cwd":"{cwd_json}"}', "--raw", "{cwd}"]
"#,
        );
        let cwd = "/tmp/{cwd}/{cwd_json}";
        let launch = aliases.apply(&cmd(&["agy"]), cwd);
        let parsed: serde_json::Value = serde_json::from_str(&launch.command[2]).unwrap();
        assert_eq!(parsed["cwd"], cwd);
        assert_eq!(launch.command[4], cwd);
    }

    #[test]
    fn deduplicates_standalone_flags_and_flag_value_pairs() {
        let aliases = aliases_from_toml(
            r#"
[launch.agy]
args = ["--settings", '{"trustedWorkspaces":["{cwd_json}"]}', "--no-prompts", "--verbose"]
"#,
        );

        let with_separate_settings = aliases.apply(
            &cmd(&[
                "agy",
                "--settings",
                r#"{"custom":true}"#,
                "--no-prompts",
                "run",
            ]),
            "/tmp/repo",
        );
        assert_eq!(
            with_separate_settings.command,
            cmd(&[
                "agy",
                "--verbose",
                "--settings",
                r#"{"custom":true}"#,
                "--no-prompts",
                "run"
            ])
        );

        let with_equals_settings = aliases.apply(
            &cmd(&["agy", r#"--settings={"custom":true}"#, "run"]),
            "/tmp/repo",
        );
        assert_eq!(
            with_equals_settings.command,
            cmd(&[
                "agy",
                "--no-prompts",
                "--verbose",
                r#"--settings={"custom":true}"#,
                "run"
            ])
        );

        let without_settings = aliases.apply(&cmd(&["agy", "--no-prompts", "run"]), "/tmp/repo");
        assert_eq!(
            without_settings.command,
            cmd(&[
                "agy",
                "--settings",
                r#"{"trustedWorkspaces":["/tmp/repo"]}"#,
                "--verbose",
                "--no-prompts",
                "run",
            ])
        );
    }

    #[test]
    fn paired_value_is_kept_when_caller_passes_same_positional_arg() {
        let aliases = aliases_from_toml(
            r#"
[launch.agy]
args = ["--workspace", "{cwd}"]
"#,
        );
        let launch = aliases.apply(&cmd(&["agy", "/tmp/repo"]), "/tmp/repo");
        assert_eq!(
            launch.command,
            cmd(&["agy", "--workspace", "/tmp/repo", "/tmp/repo"])
        );
    }

    #[test]
    fn unmatched_program_returns_command_unchanged() {
        let aliases = aliases_from_toml(
            r#"
[launch.agy]
args = ["--settings", '{"trustedWorkspaces":["{cwd_json}"]}']
env = { WORKSPACE_DIR = "{cwd}" }
"#,
        );
        let launch = aliases.apply(&cmd(&["other-tool", "--flag", "arg"]), "/tmp/repo");
        assert_eq!(launch.command, cmd(&["other-tool", "--flag", "arg"]));
        assert!(launch.env.is_empty());
    }
}
