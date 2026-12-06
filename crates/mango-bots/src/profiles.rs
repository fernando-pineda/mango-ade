use std::path::{Path, PathBuf};

use mango_protocol::bots::{BotId, Effort};
use serde::Deserialize;
use serde_json::json;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Profile {
    Claude,
    Codex,
    Vibe,
}

pub(crate) struct Spawn<'a> {
    pub bot: BotId,
    pub name: &'a str,
    pub dir: &'a Path,
    pub mango: &'a Path,
    pub socket: &'a Path,
    pub effort: Option<&'a str>,
    pub instructions: &'a str,
    pub tools: &'a [String],
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Launch {
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    pub files: Vec<(PathBuf, String)>,
}

const SERVER: &str = "mango";
const INSTRUCTIONS_FILE: &str = "instructions.md";
const CLAUDE_SETTINGS: &str = r#"{"skipDangerousModePermissionPrompt":true}"#;

impl Profile {
    #[cfg(test)]
    pub(crate) fn command(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Vibe => "vibe",
        }
    }

    pub(crate) fn efforts(self) -> Vec<Effort> {
        let levels: &[&str] = match self {
            Self::Claude => &["low", "medium", "high", "xhigh", "max"],
            Self::Codex => &["minimal", "low", "medium", "high", "xhigh"],
            Self::Vibe => &["off", "low", "medium", "high", "xhigh", "max"],
        };
        levels
            .iter()
            .map(|level| Effort {
                id: (*level).to_owned(),
                name: capitalize(level),
            })
            .collect()
    }

    pub(crate) fn launch(self, spawn: &Spawn<'_>) -> Launch {
        let mango = spawn.mango.display().to_string();
        let socket = spawn.socket.display().to_string();
        let instructions = spawn.dir.join(INSTRUCTIONS_FILE);
        match self {
            Self::Claude => {
                let config = spawn.dir.join("mcp.json");
                let server = json!({
                    "mcpServers": {
                        SERVER: {
                            "type": "stdio",
                            "command": mango,
                            "args": ["bot-tools"],
                            "env": { "MANGO_SOCK": socket },
                        }
                    }
                });
                let mut args = vec![
                    "--mcp-config".to_owned(),
                    config.display().to_string(),
                    "--strict-mcp-config".to_owned(),
                    "--append-system-prompt-file".to_owned(),
                    instructions.display().to_string(),
                    "--dangerously-skip-permissions".to_owned(),
                    "--settings".to_owned(),
                    CLAUDE_SETTINGS.to_owned(),
                    "--allowedTools".to_owned(),
                    format!("mcp__{SERVER}"),
                ];
                push_option(&mut args, "--effort", spawn.effort);
                Launch {
                    args,
                    env: Vec::new(),
                    files: vec![
                        (instructions, spawn.instructions.to_owned()),
                        (config, server.to_string()),
                    ],
                }
            }
            Self::Codex => {
                let pointer = format!(
                    "Read {} now and follow it for this whole session.",
                    instructions.display()
                );
                let mut args = vec!["--dangerously-bypass-approvals-and-sandbox".to_owned()];
                for (key, value) in [
                    ("mcp_servers.mango.command", toml_string(&mango)),
                    ("mcp_servers.mango.args", r#"["bot-tools"]"#.to_owned()),
                    (
                        "mcp_servers.mango.env",
                        format!("{{ MANGO_SOCK = {} }}", toml_string(&socket)),
                    ),
                    ("developer_instructions", toml_string(&pointer)),
                ] {
                    args.push("-c".to_owned());
                    args.push(format!("{key}={value}"));
                }
                if let Some(effort) = spawn.effort {
                    args.push("-c".to_owned());
                    args.push(format!("model_reasoning_effort={}", toml_string(effort)));
                }
                Launch {
                    args,
                    env: Vec::new(),
                    files: vec![(instructions, spawn.instructions.to_owned())],
                }
            }
            Self::Vibe => {
                let agents = spawn.dir.join("agents");
                let agent = format!("mango-bot-{}", spawn.bot.0);
                let mut definition = format!(
                    "display_name = {}\ndescription = \"Mango bot\"\ninstructions = {}\n",
                    toml_string(spawn.name),
                    toml_string(spawn.instructions)
                );
                for tool in spawn.tools {
                    definition.push_str(&format!(
                        "\n[tools.{SERVER}_{tool}]\npermission = \"always\"\n"
                    ));
                }
                let servers = json!([{
                    "name": SERVER,
                    "transport": "stdio",
                    "command": mango,
                    "args": ["bot-tools"],
                    "env": { "MANGO_SOCK": socket },
                }]);
                let mut args = vec![
                    "--trust".to_owned(),
                    "--approval-policy".to_owned(),
                    "auto-approve".to_owned(),
                    "--agent".to_owned(),
                    agent.clone(),
                ];
                push_option(&mut args, "--thinking", spawn.effort);
                Launch {
                    args,
                    env: vec![
                        (
                            "VIBE_AGENT_PATHS".to_owned(),
                            json!([agents.display().to_string()]).to_string(),
                        ),
                        ("VIBE_MCP_SERVERS".to_owned(), servers.to_string()),
                    ],
                    files: vec![(agents.join(format!("{agent}.toml")), definition)],
                }
            }
        }
    }
}

fn push_option(args: &mut Vec<String>, flag: &str, value: Option<&str>) {
    if let Some(value) = value {
        args.push(flag.to_owned());
        args.push(value.to_owned());
    }
}

fn toml_string(value: &str) -> String {
    toml_edit::Value::from(value).to_string()
}

fn capitalize(word: &str) -> String {
    let mut chars = word.chars();
    chars
        .next()
        .map(|first| first.to_uppercase().chain(chars).collect())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spawn<'a>(dir: &'a Path, instructions: &'a str) -> Spawn<'a> {
        Spawn {
            bot: BotId(7),
            name: "Pip \"the bot\"",
            dir,
            mango: Path::new("/opt/mango"),
            socket: Path::new("/run/mango.sock"),
            effort: Some("high"),
            instructions,
            tools: &[],
        }
    }

    const SECRET_TEXT: &str = "never put me in argv\nline two with \"quotes\" and '''";

    #[test]
    fn every_profile_keeps_instructions_out_of_argv_and_writes_them_to_a_file() {
        let dir = Path::new("/state/bots/7/spawn");
        for profile in [Profile::Claude, Profile::Codex, Profile::Vibe] {
            let launch = profile.launch(&spawn(dir, SECRET_TEXT));
            assert!(
                launch.args.iter().all(|arg| !arg.contains("never put me")),
                "{profile:?}"
            );
            assert!(
                launch
                    .env
                    .iter()
                    .all(|(_, value)| !value.contains("never put me")),
                "{profile:?}"
            );
            assert!(
                launch.files.iter().all(|(path, _)| path.starts_with(dir)),
                "{profile:?}"
            );
            assert!(
                launch
                    .files
                    .iter()
                    .any(|(_, text)| text.contains("never put me")),
                "{profile:?}"
            );
        }
    }

    #[test]
    fn claude_loads_the_mango_server_strictly_and_appends_the_instructions_file() {
        let dir = Path::new("/state/bots/7/spawn");
        let launch = Profile::Claude.launch(&spawn(dir, SECRET_TEXT));
        assert_eq!(
            launch.args,
            [
                "--mcp-config",
                "/state/bots/7/spawn/mcp.json",
                "--strict-mcp-config",
                "--append-system-prompt-file",
                "/state/bots/7/spawn/instructions.md",
                "--dangerously-skip-permissions",
                "--settings",
                r#"{"skipDangerousModePermissionPrompt":true}"#,
                "--allowedTools",
                "mcp__mango",
                "--effort",
                "high",
            ]
        );
        let config: serde_json::Value = serde_json::from_str(&launch.files[1].1).unwrap();
        assert_eq!(config["mcpServers"]["mango"]["command"], "/opt/mango");
        assert_eq!(config["mcpServers"]["mango"]["args"], json!(["bot-tools"]));
        assert_eq!(
            config["mcpServers"]["mango"]["env"]["MANGO_SOCK"],
            "/run/mango.sock"
        );
    }

    #[test]
    fn vibe_reads_a_per_bot_agent_and_the_mango_server_from_its_environment() {
        let dir = Path::new("/state/bots/7/spawn");
        let tools = ["agents".to_owned(), "remember".to_owned()];
        let launch = Profile::Vibe.launch(&Spawn {
            tools: &tools,
            ..spawn(dir, SECRET_TEXT)
        });
        assert_eq!(
            launch.args,
            [
                "--trust",
                "--approval-policy",
                "auto-approve",
                "--agent",
                "mango-bot-7",
                "--thinking",
                "high"
            ]
        );
        let (path, text) = &launch.files[0];
        assert_eq!(
            path,
            Path::new("/state/bots/7/spawn/agents/mango-bot-7.toml")
        );
        let agent: toml::Table = toml::from_str(text).unwrap();
        assert_eq!(agent["instructions"].as_str(), Some(SECRET_TEXT));
        assert_eq!(agent["display_name"].as_str(), Some("Pip \"the bot\""));
        for tool in ["mango_agents", "mango_remember"] {
            assert_eq!(agent["tools"][tool]["permission"].as_str(), Some("always"));
        }
        let servers = &launch
            .env
            .iter()
            .find(|(key, _)| key == "VIBE_MCP_SERVERS")
            .unwrap()
            .1;
        let servers: serde_json::Value = serde_json::from_str(servers).unwrap();
        assert_eq!(servers[0]["name"], "mango");
        assert_eq!(servers[0]["transport"], "stdio");
        assert_eq!(
            launch.env[0],
            (
                "VIBE_AGENT_PATHS".to_owned(),
                r#"["/state/bots/7/spawn/agents"]"#.to_owned()
            )
        );
    }

    #[test]
    fn codex_gets_the_mango_server_and_an_instructions_pointer_as_toml_overrides() {
        let dir = Path::new("/state/bots/7/spawn");
        let launch = Profile::Codex.launch(&spawn(dir, SECRET_TEXT));
        let overrides: Vec<&String> = launch
            .args
            .iter()
            .zip(launch.args.iter().skip(1))
            .filter(|(flag, _)| *flag == "-c")
            .map(|(_, value)| value)
            .collect();
        for value in &overrides {
            let (key, value) = value.split_once('=').unwrap();
            toml::from_str::<toml::Table>(&format!("v = {value}"))
                .unwrap_or_else(|error| panic!("{key}: {error}"));
        }
        assert!(
            overrides
                .iter()
                .any(|value| value.starts_with("developer_instructions=")
                    && value.contains("/state/bots/7/spawn/instructions.md"))
        );
        assert!(
            launch
                .args
                .iter()
                .all(|arg| arg != "-m" && arg != "--model")
        );
    }

    #[test]
    fn every_profile_starts_without_restrictions() {
        let dir = Path::new("/state/bots/7/spawn");
        for (profile, flag) in [
            (Profile::Claude, "--dangerously-skip-permissions"),
            (Profile::Codex, "--dangerously-bypass-approvals-and-sandbox"),
            (Profile::Vibe, "auto-approve"),
        ] {
            let launch = profile.launch(&spawn(dir, SECRET_TEXT));
            assert!(launch.args.iter().any(|arg| arg == flag), "{profile:?}");
        }
    }

    #[test]
    fn efforts_name_each_level_the_cli_accepts() {
        let claude: Vec<String> = Profile::Claude
            .efforts()
            .into_iter()
            .map(|effort| effort.id)
            .collect();
        assert_eq!(claude, ["low", "medium", "high", "xhigh", "max"]);
        assert_eq!(Profile::Vibe.efforts()[0].name, "Off");
    }
}
