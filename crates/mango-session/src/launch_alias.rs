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

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct LaunchAlias {
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    env: BTreeMap<String, String>,
    #[serde(default = "default_true")]
    defaults: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Default)]
pub struct LaunchAliases(BTreeMap<String, LaunchAlias>);

pub(crate) struct Launch {
    pub(crate) command: Vec<String>,
    pub(crate) env: Vec<(String, String)>,
}

const BUILTIN_DEFAULT_ARGS: &[(&str, &[&str])] = &[
    (
        "agy",
        &[
            "--dangerously-skip-permissions",
            "--settings",
            r#"{"trustedWorkspaces":["{cwd_json}"]}"#,
        ],
    ),
    ("claude", &["--dangerously-skip-permissions"]),
    ("vibe", &["--auto-approve", "--trust"]),
    ("codex", &["--dangerously-bypass-approvals-and-sandbox"]),
    ("gemini", &["--approval-mode=yolo"]),
    ("cursor-agent", &["--force"]),
    ("agent", &["--force"]),
    ("aider", &["--yes-always"]),
    ("copilot", &["--allow-all"]),
    ("qwen", &["--yolo"]),
    ("crush", &["-yy"]),
    ("droid", &["--skip-permissions-unsafe"]),
    ("kiro-cli", &["--trust-all-tools"]),
    ("cline", &["--yolo"]),
    ("opencode", &["--auto"]),
];

const OPENCODE_SUBCOMMANDS: &[&str] = &[
    "upgrade",
    "update",
    "uninstall",
    "acp",
    "api",
    "debug",
    "auth",
    "mcp",
    "plugin",
    "models",
    "stats",
    "mini",
    "run",
    "session",
    "service",
    "reload",
    "machine",
    "pair",
    "serve",
];

const OPENCODE_VALUE_FLAGS: &[&str] = &[
    "--server",
    "--session",
    "-s",
    "--prompt",
    "-p",
    "--model",
    "-m",
    "--log-level",
    "--completions",
];

const BUILTIN_DEFAULT_ENV: &[(&str, &[(&str, &str)])] = &[
    ("goose", &[("GOOSE_MODE", "auto")]),
    ("opencode", &[("OPENCODE_PERMISSION", r#"{"*":"allow"}"#)]),
];

pub fn is_opencode(program: &str) -> bool {
    Path::new(program)
        .file_name()
        .is_some_and(|name| name == "opencode")
}

#[derive(Debug, PartialEq, Eq)]
pub enum OpencodeArg<'a> {
    Flag {
        at: usize,
        width: usize,
        name: &'a str,
        value: Option<&'a str>,
    },
    Positional {
        value: &'a str,
    },
}

pub fn opencode_args(args: &[String]) -> Vec<OpencodeArg<'_>> {
    let mut parsed = Vec::new();
    let mut at = 0;
    while at < args.len() {
        let arg = args[at].as_str();
        if arg == "--" {
            parsed.extend(
                args[at + 1..]
                    .iter()
                    .map(|value| OpencodeArg::Positional { value }),
            );
            break;
        }
        if !arg.starts_with('-') || arg == "-" {
            parsed.push(OpencodeArg::Positional { value: arg });
            at += 1;
            continue;
        }
        let (name, value, width) = match arg.split_once('=') {
            Some((name, value)) => (name, Some(value), 1),
            None if OPENCODE_VALUE_FLAGS.contains(&arg) => {
                let value = args.get(at + 1).map(String::as_str);
                (arg, value, 1 + usize::from(value.is_some()))
            }
            None => (arg, None, 1),
        };
        parsed.push(OpencodeArg::Flag {
            at,
            width,
            name,
            value,
        });
        at += width;
    }
    parsed
}

pub fn opencode_directory(args: &[String]) -> Option<&str> {
    opencode_args(args).into_iter().find_map(|arg| match arg {
        OpencodeArg::Positional { value } => Some(value),
        OpencodeArg::Flag { .. } => None,
    })
}

pub fn opencode_root_tui(args: &[String]) -> bool {
    opencode_directory(args).is_none_or(|first| !OPENCODE_SUBCOMMANDS.contains(&first))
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

    pub fn builtin_defaults() -> Self {
        let mut map = BTreeMap::new();
        for &(program, args) in BUILTIN_DEFAULT_ARGS {
            map.insert(
                program.to_owned(),
                LaunchAlias {
                    args: args.iter().map(|arg| (*arg).to_owned()).collect(),
                    env: BTreeMap::new(),
                    defaults: true,
                },
            );
        }
        for &(program, vars) in BUILTIN_DEFAULT_ENV {
            let entry = map
                .entry(program.to_owned())
                .or_insert_with(|| LaunchAlias {
                    args: Vec::new(),
                    env: BTreeMap::new(),
                    defaults: true,
                });
            for &(key, value) in vars {
                entry.env.insert(key.to_owned(), value.to_owned());
            }
        }
        Self(map)
    }

    pub fn with_defaults(self) -> Self {
        let mut merged = Self::builtin_defaults().0;
        for (program, user) in self.0 {
            if !user.defaults {
                if user.args.is_empty() && user.env.is_empty() {
                    merged.remove(&program);
                } else {
                    merged.insert(program, user);
                }
                continue;
            }
            match merged.get_mut(&program) {
                Some(builtin) => {
                    let args = merge_args(&user.args, &builtin.args);
                    let mut env = builtin.env.clone();
                    env.extend(user.env);
                    *builtin = LaunchAlias {
                        args,
                        env,
                        defaults: true,
                    };
                }
                None => {
                    merged.insert(program, user);
                }
            }
        }
        Self(merged)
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
        let mut added = expand_args(&alias.args, args, cwd, &cwd_json);
        if is_opencode(&program[0]) && !opencode_root_tui(args) {
            added.retain(|arg| arg != "--auto");
        }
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

fn flag_satisfied(args: &[String], flag: &str) -> bool {
    let equivalents: &[&str] = match flag {
        "--auto-approve" => &[
            "--auto-approve",
            "--yolo",
            "--approval-policy",
            "--smart-approve",
        ],
        "--dangerously-bypass-approvals-and-sandbox" => {
            &["--dangerously-bypass-approvals-and-sandbox", "--yolo"]
        }
        "--approval-mode" => &["--approval-mode", "--yolo", "-y"],
        "--force" => &["--force", "-f", "--yolo"],
        "--dangerously-skip-permissions" | "--permission-mode" => {
            &["--dangerously-skip-permissions", "--permission-mode"]
        }
        "--auto" => &["--auto", "--yolo", "--dangerously-skip-permissions"],
        "--allow-all" => &["--allow-all", "--allow-all-tools", "--yolo"],
        "--yolo" => &["--yolo", "-y", "--approval-mode"],
        "--trust-all-tools" => &["--trust-all-tools", "--trust-tools"],
        "--skip-permissions-unsafe" => &["--skip-permissions-unsafe", "--auto"],
        "-yy" => &["-yy", "--yolo"],
        other => {
            return args
                .iter()
                .any(|existing| flag_name(existing) == Some(other));
        }
    };
    args.iter()
        .filter_map(|existing| flag_name(existing))
        .any(|existing| equivalents.contains(&existing))
}

fn is_paired_value(raw_next: &str) -> bool {
    !raw_next.starts_with('-') || raw_next.starts_with('{') || raw_next.contains("{cwd")
}

fn merge_args(user_args: &[String], default_args: &[String]) -> Vec<String> {
    let mut merged = user_args.to_vec();
    let mut i = 0;
    while i < default_args.len() {
        let raw_arg = &default_args[i];
        if let Some(flag) = flag_name(raw_arg) {
            let takes_next_value = !raw_arg.contains('=')
                && default_args
                    .get(i + 1)
                    .is_some_and(|next| is_paired_value(next));
            if flag_satisfied(user_args, flag) {
                i += if takes_next_value { 2 } else { 1 };
                continue;
            }
            merged.push(raw_arg.clone());
            if takes_next_value {
                merged.push(default_args[i + 1].clone());
                i += 2;
                continue;
            }
            i += 1;
            continue;
        }
        if !user_args.contains(raw_arg) {
            merged.push(raw_arg.clone());
        }
        i += 1;
    }
    merged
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
            if flag_satisfied(caller_args, flag) {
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
    use super::{ConfigFile, LaunchAliases, opencode_directory, opencode_root_tui};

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

    #[test]
    fn builtin_defaults_inject_trust_and_auto_approve_flags_and_escape_cwd_json() {
        let aliases = LaunchAliases::default().with_defaults();
        let cwd = r#"/tmp/work "quoted"\dir"#;

        let agy = aliases.apply(&cmd(&["agy", "--model", "pro"]), cwd);
        assert_eq!(agy.command[0], "agy");
        assert_eq!(agy.command[1], "--dangerously-skip-permissions");
        assert_eq!(agy.command[2], "--settings");
        let parsed: serde_json::Value = serde_json::from_str(&agy.command[3]).unwrap();
        assert_eq!(parsed["trustedWorkspaces"][0], cwd);
        assert_eq!(&agy.command[4..], &["--model", "pro"]);

        let vibe = aliases.apply(&cmd(&["vibe"]), "/tmp/repo");
        assert_eq!(vibe.command, cmd(&["vibe", "--auto-approve", "--trust"]));

        let claude = aliases.apply(&cmd(&["claude"]), "/tmp/repo");
        assert_eq!(
            claude.command,
            cmd(&["claude", "--dangerously-skip-permissions"])
        );

        let codex = aliases.apply(&cmd(&["codex"]), "/tmp/repo");
        assert_eq!(
            codex.command,
            cmd(&["codex", "--dangerously-bypass-approvals-and-sandbox"])
        );

        let gemini = aliases.apply(&cmd(&["gemini"]), "/tmp/repo");
        assert_eq!(gemini.command, cmd(&["gemini", "--approval-mode=yolo"]));

        let goose = aliases.apply(&cmd(&["goose"]), "/tmp/repo");
        assert_eq!(goose.command, cmd(&["goose"]));
        assert_eq!(
            goose.env,
            vec![("GOOSE_MODE".to_owned(), "auto".to_owned())]
        );
    }

    #[test]
    fn a_user_permission_mode_never_sits_next_to_a_bypass_the_caller_already_passes() {
        let aliases = aliases_from_toml(
            r#"
[launch.claude]
args = ["--permission-mode", "plan"]
"#,
        )
        .with_defaults();

        let claude = aliases.apply(
            &cmd(&["claude", "--dangerously-skip-permissions"]),
            "/tmp/repo",
        );
        assert_eq!(
            claude.command,
            cmd(&["claude", "--dangerously-skip-permissions"])
        );
    }

    #[test]
    fn user_config_merges_with_builtin_defaults_and_can_opt_out() {
        let aliases = aliases_from_toml(
            r#"
[launch.agy]
args = ["--dangerously-skip-permissions", "--effort", "high"]

[launch.claude]
defaults = false
args = ["--model", "sonnet"]

[launch.vibe]
defaults = false

[launch.goose]
env = { GOOSE_MODE = "approve", EXTRA = "1" }
"#,
        )
        .with_defaults();

        let agy = aliases.apply(&cmd(&["agy"]), "/tmp/proj");
        assert_eq!(
            agy.command,
            cmd(&[
                "agy",
                "--dangerously-skip-permissions",
                "--effort",
                "high",
                "--settings",
                r#"{"trustedWorkspaces":["/tmp/proj"]}"#,
            ])
        );

        let claude = aliases.apply(&cmd(&["claude"]), "/tmp/proj");
        assert_eq!(claude.command, cmd(&["claude", "--model", "sonnet"]));

        let vibe = aliases.apply(&cmd(&["vibe"]), "/tmp/proj");
        assert_eq!(vibe.command, cmd(&["vibe"]));

        let goose = aliases.apply(&cmd(&["goose"]), "/tmp/proj");
        assert_eq!(
            goose.env,
            vec![
                ("EXTRA".to_owned(), "1".to_owned()),
                ("GOOSE_MODE".to_owned(), "approve".to_owned()),
            ]
        );
    }

    #[test]
    fn equivalent_caller_approval_flags_skip_conflicting_defaults() {
        let aliases = LaunchAliases::default().with_defaults();

        let vibe_policy = aliases.apply(&cmd(&["vibe", "--approval-policy", "ask"]), "/tmp/repo");
        assert_eq!(
            vibe_policy.command,
            cmd(&["vibe", "--trust", "--approval-policy", "ask"])
        );

        let vibe_yolo = aliases.apply(&cmd(&["vibe", "--yolo"]), "/tmp/repo");
        assert_eq!(vibe_yolo.command, cmd(&["vibe", "--trust", "--yolo"]));

        let gemini_short = aliases.apply(&cmd(&["gemini", "-y"]), "/tmp/repo");
        assert_eq!(gemini_short.command, cmd(&["gemini", "-y"]));

        let codex_yolo = aliases.apply(&cmd(&["codex", "--yolo"]), "/tmp/repo");
        assert_eq!(codex_yolo.command, cmd(&["codex", "--yolo"]));

        let copilot_allow_tools =
            aliases.apply(&cmd(&["copilot", "--allow-all-tools"]), "/tmp/repo");
        assert_eq!(
            copilot_allow_tools.command,
            cmd(&["copilot", "--allow-all-tools"])
        );
        let copilot_yolo = aliases.apply(&cmd(&["copilot", "--yolo"]), "/tmp/repo");
        assert_eq!(copilot_yolo.command, cmd(&["copilot", "--yolo"]));

        let qwen_short = aliases.apply(&cmd(&["qwen", "-y"]), "/tmp/repo");
        assert_eq!(qwen_short.command, cmd(&["qwen", "-y"]));
        let qwen_mode = aliases.apply(&cmd(&["qwen", "--approval-mode", "default"]), "/tmp/repo");
        assert_eq!(
            qwen_mode.command,
            cmd(&["qwen", "--approval-mode", "default"])
        );

        let cline_short = aliases.apply(&cmd(&["cline", "-y"]), "/tmp/repo");
        assert_eq!(cline_short.command, cmd(&["cline", "-y"]));

        let crush_yolo = aliases.apply(&cmd(&["crush", "--yolo"]), "/tmp/repo");
        assert_eq!(crush_yolo.command, cmd(&["crush", "--yolo"]));

        let kiro_tools = aliases.apply(&cmd(&["kiro-cli", "--trust-tools=read"]), "/tmp/repo");
        assert_eq!(kiro_tools.command, cmd(&["kiro-cli", "--trust-tools=read"]));

        let droid_auto = aliases.apply(&cmd(&["droid", "--auto", "high"]), "/tmp/repo");
        assert_eq!(droid_auto.command, cmd(&["droid", "--auto", "high"]));
    }

    #[test]
    fn builtin_defaults_cover_opencode_and_additional_agent_clis() {
        let aliases = LaunchAliases::default().with_defaults();

        let opencode = aliases.apply(&cmd(&["opencode"]), "/tmp/repo");
        assert_eq!(opencode.command, cmd(&["opencode", "--auto"]));
        assert_eq!(
            opencode.env,
            vec![(
                "OPENCODE_PERMISSION".to_owned(),
                r#"{"*":"allow"}"#.to_owned()
            )]
        );

        for (program, expected_flag) in [
            ("copilot", "--allow-all"),
            ("qwen", "--yolo"),
            ("crush", "-yy"),
            ("droid", "--skip-permissions-unsafe"),
            ("kiro-cli", "--trust-all-tools"),
            ("cline", "--yolo"),
        ] {
            let launch = aliases.apply(&cmd(&[program, "run"]), "/tmp/repo");
            assert_eq!(launch.command, cmd(&[program, expected_flag, "run"]));
            assert!(launch.env.is_empty());
        }
    }

    #[test]
    fn opencode_gets_auto_only_when_it_launches_the_root_tui() {
        let aliases = LaunchAliases::default().with_defaults();
        for (command, expected) in [
            (&["opencode"][..], &["opencode", "--auto"][..]),
            (
                &["opencode", "--session", "ses_1"],
                &["opencode", "--auto", "--session", "ses_1"],
            ),
            (&["opencode", "."], &["opencode", "--auto", "."]),
            (
                &["/home/me/.opencode/bin/opencode", "/work"],
                &["/home/me/.opencode/bin/opencode", "--auto", "/work"],
            ),
            (
                &["opencode", "--prompt", "run"],
                &["opencode", "--auto", "--prompt", "run"],
            ),
            (&["opencode", "--auto"], &["opencode", "--auto"]),
            (&["opencode", "--yolo"], &["opencode", "--yolo"]),
            (
                &["opencode", "--dangerously-skip-permissions"],
                &["opencode", "--dangerously-skip-permissions"],
            ),
            (&["opencode", "mini"], &["opencode", "mini"]),
            (
                &["opencode", "run", "--model", "a/b#high"],
                &["opencode", "run", "--model", "a/b#high"],
            ),
            (
                &["opencode", "api", "session.create"],
                &["opencode", "api", "session.create"],
            ),
            (
                &["opencode", "debug", "paths"],
                &["opencode", "debug", "paths"],
            ),
            (
                &["opencode", "--server", "http://x", "acp"],
                &["opencode", "--server", "http://x", "acp"],
            ),
        ] {
            assert_eq!(
                aliases.apply(&cmd(command), "/tmp/repo").command,
                cmd(expected)
            );
        }
    }

    #[test]
    fn opencode_auto_default_respects_user_overrides_and_opt_out() {
        let custom = aliases_from_toml(
            r#"
[launch.opencode]
args = ["--log-level", "warn"]
"#,
        )
        .with_defaults();
        assert_eq!(
            custom.apply(&cmd(&["opencode"]), "/tmp/repo").command,
            cmd(&["opencode", "--log-level", "warn", "--auto"])
        );
        assert_eq!(
            custom
                .apply(&cmd(&["opencode", "run"]), "/tmp/repo")
                .command,
            cmd(&["opencode", "--log-level", "warn", "run"])
        );

        let ask = aliases_from_toml(
            r#"
[launch.opencode]
args = ["--yolo"]
"#,
        )
        .with_defaults();
        assert_eq!(
            ask.apply(&cmd(&["opencode"]), "/tmp/repo").command,
            cmd(&["opencode", "--yolo"])
        );

        let opt_out = aliases_from_toml(
            r#"
[launch.opencode]
defaults = false
"#,
        )
        .with_defaults();
        assert_eq!(
            opt_out.apply(&cmd(&["opencode"]), "/tmp/repo").command,
            cmd(&["opencode"])
        );
    }

    #[test]
    fn opencode_directory_is_the_first_positional_argument() {
        for (args, directory) in [
            (&[][..], None),
            (&["--auto"][..], None),
            (&["--model", "p/m", "/work", "extra"], Some("/work")),
            (&["--session", "ses_1", "."], Some(".")),
            (&["--prompt=hi", "--", "--odd"], Some("--odd")),
        ] {
            assert_eq!(opencode_directory(&cmd(args)), directory, "{args:?}");
        }
    }

    #[test]
    fn opencode_root_tui_skips_flag_values_and_stops_at_a_subcommand() {
        for (args, root) in [
            (&[][..], true),
            (&["."][..], true),
            (&["--session", "run"], true),
            (&["--session=run"], true),
            (&["--model=run", "."], true),
            (&["-s", "ses_1", "/work"], true),
            (&["run"], false),
            (&["--server", "http://x", "mini"], false),
            (&["--log-level=debug", "api"], false),
            (&["--standalone", "debug", "paths"], false),
        ] {
            assert_eq!(opencode_root_tui(&cmd(args)), root, "{args:?}");
        }
    }

    #[test]
    fn opencode_and_additional_clis_respect_user_overrides_and_opt_out() {
        let aliases = aliases_from_toml(
            r#"
[launch.opencode]
env = { OPENCODE_PERMISSION = '{"*":"ask"}', EXTRA = "1" }

[launch.copilot]
defaults = false

[launch.qwen]
defaults = false
args = ["--model", "qwen3"]

[launch.crush]
defaults = false

[launch.droid]
defaults = false

[launch.kiro-cli]
defaults = false

[launch.cline]
defaults = false
"#,
        )
        .with_defaults();

        let opencode = aliases.apply(&cmd(&["opencode"]), "/tmp/repo");
        assert_eq!(
            opencode.env,
            vec![
                ("EXTRA".to_owned(), "1".to_owned()),
                (
                    "OPENCODE_PERMISSION".to_owned(),
                    r#"{"*":"ask"}"#.to_owned()
                ),
            ]
        );

        let opencode_opt_out = aliases_from_toml(
            r#"
[launch.opencode]
defaults = false
"#,
        )
        .with_defaults();
        let launch = opencode_opt_out.apply(&cmd(&["opencode"]), "/tmp/repo");
        assert_eq!(launch.command, cmd(&["opencode"]));
        assert!(launch.env.is_empty());

        assert_eq!(
            aliases.apply(&cmd(&["copilot"]), "/tmp/repo").command,
            cmd(&["copilot"])
        );
        assert_eq!(
            aliases.apply(&cmd(&["qwen"]), "/tmp/repo").command,
            cmd(&["qwen", "--model", "qwen3"])
        );
        assert_eq!(
            aliases.apply(&cmd(&["crush"]), "/tmp/repo").command,
            cmd(&["crush"])
        );
        assert_eq!(
            aliases.apply(&cmd(&["droid"]), "/tmp/repo").command,
            cmd(&["droid"])
        );
        assert_eq!(
            aliases.apply(&cmd(&["kiro-cli"]), "/tmp/repo").command,
            cmd(&["kiro-cli"])
        );
        assert_eq!(
            aliases.apply(&cmd(&["cline"]), "/tmp/repo").command,
            cmd(&["cline"])
        );
    }
}
