use std::collections::HashMap;
use std::env;
use std::path::{Path, PathBuf};

use mango_protocol::session::{AgentProviderInfo, ProviderAuthStatus, ProviderTransport};

use crate::login_env::Env;

enum AuthFile {
    HomeRelative(&'static str),
    EnvDirRelative {
        var: &'static str,
        fallback_home_dir: &'static str,
        file: &'static str,
    },
}

struct ProviderSpec {
    id: &'static str,
    aliases: &'static [&'static str],
    label: &'static str,
    binaries: &'static [&'static str],
    extra_args: &'static [&'static str],
    login_hint: &'static str,
    install_hint: &'static str,
    transports: &'static [ProviderTransport],
    auth_files: &'static [AuthFile],
    auth_env_vars: &'static [&'static str],
    unknown_without_file: bool,
}

const PROVIDERS: &[ProviderSpec] = &[
    ProviderSpec {
        id: "claude-code",
        aliases: &["claude"],
        label: "Claude Code",
        binaries: &["claude"],
        extra_args: &[],
        login_hint: "claude auth login",
        install_hint: "npm install -g @anthropic-ai/claude-code",
        transports: &[ProviderTransport::Acp, ProviderTransport::Direct],
        auth_files: &[
            AuthFile::EnvDirRelative {
                var: "CLAUDE_CONFIG_DIR",
                fallback_home_dir: ".claude",
                file: ".credentials.json",
            },
            AuthFile::HomeRelative(".claude.json"),
        ],
        auth_env_vars: &["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"],
        unknown_without_file: false,
    },
    ProviderSpec {
        id: "codex",
        aliases: &[],
        label: "Codex",
        binaries: &["codex"],
        extra_args: &[],
        login_hint: "codex login",
        install_hint: "npm install -g @openai/codex",
        transports: &[ProviderTransport::Direct, ProviderTransport::Acp],
        auth_files: &[AuthFile::EnvDirRelative {
            var: "CODEX_HOME",
            fallback_home_dir: ".codex",
            file: "auth.json",
        }],
        auth_env_vars: &["OPENAI_API_KEY", "CODEX_API_KEY"],
        unknown_without_file: false,
    },
    ProviderSpec {
        id: "opencode",
        aliases: &[],
        label: "OpenCode",
        binaries: &["opencode"],
        extra_args: &[],
        login_hint: "opencode auth login",
        install_hint: "curl -fsSL https://opencode.ai/v2/install | bash",
        transports: &[ProviderTransport::Acp, ProviderTransport::Direct],
        auth_files: &[
            AuthFile::EnvDirRelative {
                var: "XDG_DATA_HOME",
                fallback_home_dir: ".local/share",
                file: "opencode/auth.json",
            },
            AuthFile::EnvDirRelative {
                var: "XDG_CONFIG_HOME",
                fallback_home_dir: ".config",
                file: "opencode/opencode.json",
            },
        ],
        auth_env_vars: &["OPENCODE_API_KEY"],
        unknown_without_file: false,
    },
    ProviderSpec {
        id: "antigravity",
        aliases: &["agy"],
        label: "Antigravity",
        binaries: &["agy"],
        extra_args: &[],
        login_hint: "agy",
        install_hint: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
        transports: &[ProviderTransport::Acp],
        auth_files: &[
            AuthFile::EnvDirRelative {
                var: "GEMINI_HOME",
                fallback_home_dir: ".gemini",
                file: "antigravity-cli/jetski_state.pbtxt",
            },
            AuthFile::EnvDirRelative {
                var: "GEMINI_HOME",
                fallback_home_dir: ".gemini",
                file: "antigravity/antigravity_state.pbtxt",
            },
            AuthFile::EnvDirRelative {
                var: "GEMINI_HOME",
                fallback_home_dir: ".gemini",
                file: "antigravity/oauth_creds.json",
            },
            AuthFile::EnvDirRelative {
                var: "GEMINI_HOME",
                fallback_home_dir: ".gemini",
                file: "oauth_creds.json",
            },
            AuthFile::EnvDirRelative {
                var: "GEMINI_HOME",
                fallback_home_dir: ".gemini",
                file: "google_accounts.json",
            },
        ],
        auth_env_vars: &["GEMINI_API_KEY"],
        unknown_without_file: false,
    },
    ProviderSpec {
        id: "cursor",
        aliases: &["cursor-agent", "agent"],
        label: "Cursor",
        binaries: &["cursor-agent", "agent"],
        extra_args: &[],
        login_hint: "cursor-agent login",
        install_hint: "curl https://cursor.com/install -fsS | bash",
        transports: &[ProviderTransport::Acp],
        auth_files: &[
            AuthFile::HomeRelative(".cursor/auth.json"),
            AuthFile::EnvDirRelative {
                var: "XDG_CONFIG_HOME",
                fallback_home_dir: ".config",
                file: "cursor/auth.json",
            },
        ],
        auth_env_vars: &["CURSOR_API_KEY", "CURSOR_AUTH_TOKEN"],
        unknown_without_file: true,
    },
    ProviderSpec {
        id: "gemini",
        aliases: &["gemini-cli"],
        label: "Gemini CLI",
        binaries: &["gemini"],
        extra_args: &[],
        login_hint: "gemini",
        install_hint: "npm install -g @google/gemini-cli",
        transports: &[ProviderTransport::Acp],
        auth_files: &[
            AuthFile::EnvDirRelative {
                var: "GEMINI_CLI_HOME",
                fallback_home_dir: ".gemini",
                file: "oauth_creds.json",
            },
            AuthFile::EnvDirRelative {
                var: "GEMINI_CLI_HOME",
                fallback_home_dir: ".gemini",
                file: "google_accounts.json",
            },
        ],
        auth_env_vars: &["GEMINI_API_KEY", "GOOGLE_API_KEY"],
        unknown_without_file: false,
    },
    ProviderSpec {
        id: "vibe",
        aliases: &["mistral", "vibe-acp"],
        label: "Mistral Vibe",
        binaries: &["vibe", "vibe-acp"],
        extra_args: &[],
        login_hint: "vibe",
        install_hint: "curl -LsSf https://mistral.ai/vibe/install.sh | bash",
        transports: &[ProviderTransport::Acp],
        auth_files: &[
            AuthFile::EnvDirRelative {
                var: "VIBE_HOME",
                fallback_home_dir: ".vibe",
                file: "whoami_cache.json",
            },
            AuthFile::EnvDirRelative {
                var: "VIBE_HOME",
                fallback_home_dir: ".vibe",
                file: ".env",
            },
            AuthFile::EnvDirRelative {
                var: "VIBE_HOME",
                fallback_home_dir: ".vibe",
                file: "config.toml",
            },
        ],
        auth_env_vars: &["MISTRAL_API_KEY"],
        unknown_without_file: false,
    },
];

pub fn detect(login_env: &Env) -> Vec<AgentProviderInfo> {
    let mut env_map: HashMap<&str, &str> = HashMap::new();
    for (key, value) in login_env {
        env_map.insert(key.as_str(), value.as_str());
    }
    let fallback_path = env::var("PATH").ok();
    let fallback_home = env::var("HOME").ok();
    let path_value = env_map
        .get("PATH")
        .copied()
        .or(fallback_path.as_deref())
        .unwrap_or("");
    let home = env_map
        .get("HOME")
        .copied()
        .or(fallback_home.as_deref())
        .map(PathBuf::from);
    PROVIDERS
        .iter()
        .map(|spec| inspect(spec, path_value, home.as_deref(), &env_map))
        .collect()
}

pub fn canonical_id(raw: &str) -> Option<&'static str> {
    let normalized = raw.trim().to_ascii_lowercase();
    PROVIDERS.iter().find_map(|spec| {
        if spec.id == normalized || spec.aliases.iter().any(|alias| *alias == normalized) {
            Some(spec.id)
        } else {
            None
        }
    })
}

pub fn known_ids() -> Vec<&'static str> {
    PROVIDERS.iter().map(|spec| spec.id).collect()
}

fn inspect(
    spec: &ProviderSpec,
    path_value: &str,
    home: Option<&Path>,
    env_map: &HashMap<&str, &str>,
) -> AgentProviderInfo {
    let resolved = resolve_binary(spec.binaries, path_value, home);
    let installed = resolved.is_some();
    let program = resolved
        .as_ref()
        .map(|(name, _)| (*name).to_owned())
        .unwrap_or_else(|| spec.binaries[0].to_owned());
    let mut default_command = Vec::with_capacity(1 + spec.extra_args.len());
    default_command.push(program.clone());
    default_command.extend(spec.extra_args.iter().map(|arg| (*arg).to_owned()));
    let auth_status = if !installed {
        ProviderAuthStatus::NotInstalled
    } else if has_auth_env(spec.auth_env_vars, env_map)
        || has_auth_file(spec.auth_files, home, env_map)
    {
        ProviderAuthStatus::SignedIn
    } else if spec.unknown_without_file {
        ProviderAuthStatus::Unknown
    } else {
        ProviderAuthStatus::SignedOut
    };
    AgentProviderInfo {
        id: spec.id.to_owned(),
        label: spec.label.to_owned(),
        program,
        binary_path: resolved.map(|(_, path)| path.display().to_string()),
        installed,
        auth_status,
        default_command,
        login_hint: Some(spec.login_hint.to_owned()),
        install_hint: Some(spec.install_hint.to_owned()),
        transports: spec.transports.to_vec(),
    }
}

fn resolve_binary(
    binaries: &'static [&'static str],
    path_value: &str,
    home: Option<&Path>,
) -> Option<(&'static str, PathBuf)> {
    let mut dirs: Vec<PathBuf> = env::split_paths(path_value).collect();
    if let Some(home) = home {
        for extra in [".local/bin", ".opencode/bin", ".claude/local"] {
            let candidate = home.join(extra);
            if !dirs.contains(&candidate) {
                dirs.push(candidate);
            }
        }
    }
    for binary in binaries {
        for dir in &dirs {
            let candidate = dir.join(binary);
            if is_executable_file(&candidate) {
                return Some((*binary, candidate));
            }
        }
    }
    None
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(metadata) = std::fs::metadata(path) else {
        return false;
    };
    if !metadata.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn has_auth_env(vars: &[&str], env_map: &HashMap<&str, &str>) -> bool {
    vars.iter().any(|name| {
        env_map
            .get(name)
            .is_some_and(|value| !value.trim().is_empty())
    })
}

fn has_auth_file(files: &[AuthFile], home: Option<&Path>, env_map: &HashMap<&str, &str>) -> bool {
    files.iter().any(|entry| {
        let path = match entry {
            AuthFile::HomeRelative(relative) => home.map(|dir| dir.join(relative)),
            AuthFile::EnvDirRelative {
                var,
                fallback_home_dir,
                file,
            } => env_map
                .get(var)
                .filter(|value| !value.trim().is_empty())
                .map(|dir| PathBuf::from(dir).join(file))
                .or_else(|| home.map(|dir| dir.join(fallback_home_dir).join(file))),
        };
        path.is_some_and(|file| {
            std::fs::metadata(file).is_ok_and(|meta| meta.is_file() && meta.len() > 2)
        })
    })
}

#[cfg(test)]
mod tests {
    use std::fs::{self, File};
    use std::os::unix::fs::PermissionsExt;
    use std::sync::atomic::{AtomicU64, Ordering};

    use super::*;

    fn temp_root() -> PathBuf {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let dir = env::temp_dir().join(format!(
            "mango-session-providers-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        fs::create_dir_all(dir.join("bin")).unwrap();
        dir
    }

    fn fake_bin(dir: &Path, name: &str) -> PathBuf {
        let path = dir.join("bin").join(name);
        fs::write(&path, "#!/bin/sh\nexit 0\n").unwrap();
        let mut perms = fs::metadata(&path).unwrap().permissions();
        perms.set_mode(0o755);
        fs::set_permissions(&path, perms).unwrap();
        path
    }

    #[test]
    fn detects_all_seven_providers_with_auth_and_binary_paths() {
        let dir = temp_root();
        let claude_bin = fake_bin(&dir, "claude");
        let codex_bin = fake_bin(&dir, "codex");
        let cursor_bin = fake_bin(&dir, "agent");

        let codex_home = dir.join("codex-home");
        fs::create_dir_all(&codex_home).unwrap();
        fs::write(codex_home.join("auth.json"), "{\"ok\":true}").unwrap();

        let claude_dir = dir.join(".claude");
        fs::create_dir_all(&claude_dir).unwrap();
        File::create(claude_dir.join(".credentials.json")).unwrap();

        let env = vec![
            ("HOME".to_owned(), dir.display().to_string()),
            ("PATH".to_owned(), dir.join("bin").display().to_string()),
            ("CODEX_HOME".to_owned(), codex_home.display().to_string()),
        ];

        let detected = detect(&env);
        assert_eq!(detected.len(), 7);

        let claude = detected.iter().find(|p| p.id == "claude-code").unwrap();
        assert!(claude.installed);
        assert_eq!(
            claude.binary_path.as_deref(),
            Some(claude_bin.to_str().unwrap())
        );
        assert_eq!(claude.auth_status, ProviderAuthStatus::SignedOut);

        let codex = detected.iter().find(|p| p.id == "codex").unwrap();
        assert!(codex.installed);
        assert_eq!(
            codex.binary_path.as_deref(),
            Some(codex_bin.to_str().unwrap())
        );
        assert_eq!(codex.auth_status, ProviderAuthStatus::SignedIn);

        let cursor = detected.iter().find(|p| p.id == "cursor").unwrap();
        assert!(cursor.installed);
        assert_eq!(cursor.program, "agent");
        assert_eq!(cursor.default_command, vec!["agent".to_owned()]);
        assert_eq!(
            cursor.binary_path.as_deref(),
            Some(cursor_bin.to_str().unwrap())
        );
        assert_eq!(cursor.auth_status, ProviderAuthStatus::Unknown);

        let opencode = detected.iter().find(|p| p.id == "opencode").unwrap();
        assert!(!opencode.installed);
        assert_eq!(opencode.auth_status, ProviderAuthStatus::NotInstalled);
        assert_eq!(
            opencode.install_hint.as_deref(),
            Some("curl -fsSL https://opencode.ai/v2/install | bash")
        );

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn canonicalizes_provider_ids_and_aliases() {
        assert_eq!(canonical_id("claude"), Some("claude-code"));
        assert_eq!(canonical_id("claude-code"), Some("claude-code"));
        assert_eq!(canonical_id("agy"), Some("antigravity"));
        assert_eq!(canonical_id("cursor-agent"), Some("cursor"));
        assert_eq!(canonical_id("mistral"), Some("vibe"));
        assert_eq!(canonical_id("unknown"), None);
    }
}
