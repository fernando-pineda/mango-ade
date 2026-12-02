const SCAN_LINES: usize = 18;
const EXCERPT_LINES: usize = 10;
const MAX_EXCERPT_CHARS: usize = 600;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PromptKind {
    Trust,
    Permission,
    Auth,
}

impl PromptKind {
    pub fn label(self) -> &'static str {
        match self {
            Self::Trust => "workspace trust",
            Self::Permission => "permission/approval",
            Self::Auth => "login/authentication",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InteractivePrompt {
    pub kind: PromptKind,
    pub excerpt: String,
}

impl InteractivePrompt {
    pub fn status_summary(&self) -> String {
        format!("Waiting for {}:\n{}", self.kind.label(), self.excerpt)
    }
}

pub fn detect(screen_text: &str) -> Option<InteractivePrompt> {
    detect_excluding(screen_text, None)
}

pub fn detect_excluding(
    screen_text: &str,
    pasted_input: Option<&str>,
) -> Option<InteractivePrompt> {
    let input_lower = pasted_input.map(|text| {
        text.split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_ascii_lowercase()
    });
    let raw_lines: Vec<&str> = screen_text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    if raw_lines.is_empty() {
        return None;
    }
    let tail_start = raw_lines.len().saturating_sub(SCAN_LINES);
    let tail = &raw_lines[tail_start..];
    let normalized: Vec<String> = tail.iter().map(|line| normalize_line(line)).collect();
    let eligible: Vec<(usize, &str, &str)> = tail
        .iter()
        .zip(normalized.iter())
        .enumerate()
        .filter(|(_, (raw, norm))| {
            !norm.is_empty()
                && !looks_like_code_or_log(raw, norm)
                && !matches_pasted_input(norm, input_lower.as_deref())
        })
        .map(|(idx, (raw, norm))| (idx, *raw, norm.as_str()))
        .collect();
    if eligible.is_empty() {
        return None;
    }

    let kind = if is_trust_prompt(&eligible, tail.len()) {
        PromptKind::Trust
    } else if is_permission_prompt(&eligible, tail.len()) {
        PromptKind::Permission
    } else if is_auth_prompt(&eligible) {
        PromptKind::Auth
    } else {
        return None;
    };

    Some(InteractivePrompt {
        kind,
        excerpt: excerpt(&raw_lines),
    })
}

fn matches_pasted_input(norm_line: &str, input_lower: Option<&str>) -> bool {
    let Some(input) = input_lower else {
        return false;
    };
    norm_line.len() >= 6 && input.contains(norm_line)
}

pub fn tail_excerpt(screen_text: &str) -> Option<String> {
    let raw_lines: Vec<&str> = screen_text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    (!raw_lines.is_empty()).then(|| excerpt(&raw_lines))
}

fn excerpt(raw_lines: &[&str]) -> String {
    let start = raw_lines.len().saturating_sub(EXCERPT_LINES);
    let joined = raw_lines[start..].join("\n");
    truncate_chars(&joined, MAX_EXCERPT_CHARS)
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    let mut chars = text.chars();
    let prefix: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{prefix}...")
    } else {
        prefix
    }
}

fn normalize_line(line: &str) -> String {
    let cleaned: String = line
        .chars()
        .map(|ch| {
            if is_box_drawing(ch) {
                ' '
            } else {
                ch.to_ascii_lowercase()
            }
        })
        .collect();
    let trimmed = cleaned.trim_start_matches(|ch: char| {
        ch.is_whitespace() || matches!(ch, '❯' | '▸' | '►' | '>' | '•' | '*' | '-')
    });
    trimmed.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn is_box_drawing(ch: char) -> bool {
    matches!(ch, '\u{2500}'..='\u{257F}')
}

fn looks_like_code_or_log(raw: &str, norm: &str) -> bool {
    const CODE_PREFIXES: &[&str] = &[
        "diff --git",
        "@@ ",
        "+++ ",
        "--- ",
        "//",
        "/*",
        "fn ",
        "pub fn ",
        "pub(crate) ",
        "let ",
        "const ",
        "assert",
        "error[",
        "warning:",
        "test ",
        "running ",
        "thread '",
        "#[",
    ];
    if CODE_PREFIXES
        .iter()
        .any(|prefix| raw.starts_with(prefix) || norm.starts_with(prefix))
    {
        return true;
    }
    const CODE_SUBSTRINGS: &[&str] = &["assert_eq!", "assert!", "println!", "eprintln!", "format!"];
    CODE_SUBSTRINGS.iter().any(|token| raw.contains(token))
}

fn is_trust_prompt(lines: &[(usize, &str, &str)], total: usize) -> bool {
    const TRUST_HEADERS: &[&str] = &[
        "do you trust",
        "trust this folder",
        "trust this workspace",
        "trust this directory",
        "trust the files in this",
        "trust the contents of this",
        "trust the authors of the files",
        "is this a project you created or one you trust",
        "untrusted workspace",
        "untrusted folder",
        "workspace trust",
    ];
    const TRUST_CHOICES: &[&str] = &[
        "yes, proceed",
        "yes, i trust",
        "yes, trust",
        "trust folder",
        "trust workspace",
        "trust directory",
        "no, exit",
        "don't trust",
        "do not trust",
        "press enter",
        "enter to confirm",
        "esc to cancel",
        "1. yes",
        "2. no",
        "yes / no",
    ];

    let header = lines.iter().find(|(_, raw, norm)| {
        !is_quoted_literal(raw) && TRUST_HEADERS.iter().any(|p| norm.contains(p))
    });
    let Some(&(header_idx, _, header_norm)) = header else {
        return false;
    };
    if has_unquoted_yn(header_norm) {
        return true;
    }
    let has_choice = lines.iter().any(|(_, raw, norm)| {
        has_unquoted_yn(norm)
            || TRUST_CHOICES.iter().any(|cue| norm.contains(cue))
            || has_cursor_choice(raw, norm, &["yes", "trust", "proceed", "no"])
    });
    has_choice || (header_norm.ends_with('?') && total.saturating_sub(header_idx) <= 4)
}

fn is_permission_prompt(lines: &[(usize, &str, &str)], total: usize) -> bool {
    const PERMISSION_HEADERS: &[&str] = &[
        "permission required",
        "approval required",
        "requires approval",
        "waiting for approval",
        "wants to run",
        "wants to execute",
        "wants to edit",
        "wants to write",
        "wants to call",
        "do you want to proceed",
        "do you want to run",
        "do you want to execute",
        "do you want to allow",
        "do you want to make this edit",
        "allow this tool",
        "allow tool",
        "allow command",
        "allow running",
        "allow execution",
        "approve this",
        "approve command",
        "approve tool",
        "confirm execution",
        "confirm tool",
        "requesting permission",
        "needs your approval",
        "needs permission",
        "grant permission",
    ];
    const PERMISSION_CUES: &[&str] = &[
        "allow once",
        "allow always",
        "yes, allow",
        "yes, proceed",
        "don't ask again",
        "approve",
        "deny",
        "reject",
        "esc to cancel",
        "enter to confirm",
        "press enter",
        "yes / no",
        "allow / deny",
        "1. yes",
        "2. no",
        "1. allow",
        "2. deny",
    ];
    const YN_ACTIONS: &[&str] = &[
        "allow",
        "approve",
        "confirm",
        "proceed",
        "continue",
        "execute",
        "run",
        "permission",
        "delete",
        "overwrite",
        "install",
        "apply",
        "accept",
        "grant",
        "tool",
        "command",
        "sql",
        "query",
        "edit",
        "write",
        "bash",
        "shell",
    ];

    for &(idx, raw, _) in lines {
        if total.saturating_sub(idx) <= 6 && has_unquoted_yn(raw) {
            let nearby_has_action = lines.iter().any(|&(other_idx, _, other_norm)| {
                other_idx <= idx
                    && idx.saturating_sub(other_idx) <= 3
                    && (other_norm.contains('?')
                        || YN_ACTIONS.iter().any(|word| other_norm.contains(word)))
            });
            if nearby_has_action {
                return true;
            }
        }
    }

    let has_header = lines.iter().any(|(_, raw, norm)| {
        !is_quoted_literal(raw) && PERMISSION_HEADERS.iter().any(|p| norm.contains(p))
    });
    let has_cue = lines.iter().any(|(_, raw, norm)| {
        has_unquoted_yn(raw)
            || PERMISSION_CUES.iter().any(|cue| norm.contains(cue))
            || has_cursor_choice(raw, norm, &["yes", "allow", "approve", "deny", "no"])
    });
    if has_header && has_cue {
        return true;
    }

    let bottom_has_allow_once = lines
        .iter()
        .any(|&(idx, _, norm)| total.saturating_sub(idx) <= 8 && norm.contains("allow once"));
    let bottom_has_alt = lines.iter().any(|&(idx, _, norm)| {
        total.saturating_sub(idx) <= 8
            && (norm.contains("allow always") || norm.contains("deny") || norm.contains("reject"))
    });
    bottom_has_allow_once && bottom_has_alt
}

fn is_auth_prompt(lines: &[(usize, &str, &str)]) -> bool {
    const AUTH_PHRASES: &[&str] = &[
        "login required",
        "not logged in",
        "please log in",
        "authentication required",
        "select login method",
        "enter your api key",
        "paste the authorization code",
        "paste the code here",
        "sign in to continue",
        "authenticate to continue",
        "waiting for authentication",
        "waiting for login",
    ];
    lines.iter().any(|(_, raw, norm)| {
        !is_quoted_literal(raw) && AUTH_PHRASES.iter().any(|p| norm.contains(p))
    })
}

fn has_unquoted_yn(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    for token in ["(y/n)", "[y/n]", "(yes/no)", "[yes/no]"] {
        let mut rest = lower.as_str();
        while let Some(pos) = rest.find(token) {
            let before = rest[..pos].chars().last();
            let after = rest[pos + token.len()..].chars().next();
            let quoted = matches!(
                (before, after),
                (Some('"'), Some('"')) | (Some('\''), Some('\'')) | (Some('`'), Some('`'))
            );
            if !quoted {
                return true;
            }
            rest = &rest[pos + token.len()..];
        }
    }
    false
}

fn has_cursor_choice(raw: &str, norm: &str, words: &[&str]) -> bool {
    let trimmed = raw.trim_start_matches(|ch: char| ch.is_whitespace() || is_box_drawing(ch));
    let has_marker = trimmed.starts_with('❯')
        || trimmed.starts_with('▸')
        || trimmed.starts_with('►')
        || trimmed.starts_with("1.")
        || trimmed.starts_with("2.");
    has_marker && words.iter().any(|word| norm.contains(word))
}

fn is_quoted_literal(raw: &str) -> bool {
    (raw.starts_with('"') && raw.ends_with('"')) || (raw.starts_with('\'') && raw.ends_with('\''))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_claude_and_agy_folder_trust_dialogs() {
        let claude = "\
╭──────────────────────────────────────────╮
│ Do you trust the files in this folder?   │
│                                          │
│ /home/user/project                       │
│                                          │
│ ❯ 1. Yes, proceed                        │
│   2. No, exit                            │
╰──────────────────────────────────────────╯";
        let found = detect(claude).expect("claude trust dialog");
        assert_eq!(found.kind, PromptKind::Trust);
        assert!(
            found
                .excerpt
                .contains("Do you trust the files in this folder?")
        );

        let agy = "Quick safety check: Do you trust this workspace?\n  Yes, I trust this folder\n  No, exit";
        assert_eq!(detect(agy).unwrap().kind, PromptKind::Trust);

        let vibe = "Trust this directory? [y/N]";
        assert_eq!(detect(vibe).unwrap().kind, PromptKind::Trust);
    }

    #[test]
    fn detects_permission_and_approval_prompts() {
        let yn = "Tool: psql\nAllow running `SELECT count(*) FROM users`? (y/n)";
        let found = detect(yn).expect("y/n permission prompt");
        assert_eq!(found.kind, PromptKind::Permission);
        assert!(found.excerpt.contains("Allow running"));

        let tui = "\
Permission required
Tool: bash (rm -rf build/)
❯ 1. Allow once
  2. Allow always
  3. Deny";
        assert_eq!(detect(tui).unwrap().kind, PromptKind::Permission);

        let bar_only = "Execute command: cargo publish\nAllow once  |  Allow always  |  Reject";
        assert_eq!(detect(bar_only).unwrap().kind, PromptKind::Permission);
    }

    #[test]
    fn detects_auth_prompts() {
        let login = "Not logged in.\nSelect login method:\n❯ 1. Browser OAuth";
        assert_eq!(detect(login).unwrap().kind, PromptKind::Auth);
    }

    #[test]
    fn ignores_normal_agent_output_and_code_diffs() {
        let normal = "TUI_BOOT_READY\n> ";
        assert_eq!(detect(normal), None);

        let code = "\
diff --git a/src/prompt_gate.rs b/src/prompt_gate.rs
@@ -1,3 +1,3 @@
fn check() {
    assert!(detect(\"Do you trust this folder? (y/n)\").is_some());
    println!(\"Permission required\");
}";
        assert_eq!(detect(code), None);

        let compiler = "\
warning: unused variable `trust`
error[E0308]: mismatched types
test prompt_gate::tests::detects_permission_and_approval_prompts ... ok";
        assert_eq!(detect(compiler), None);
    }

    #[test]
    fn detect_excluding_ignores_echoed_pasted_prompt_text() {
        let prompt = "Fix why the CLI asks: Do you trust this folder? [y/N]";
        let echoed = "> Fix why the CLI asks: Do you trust this folder? [y/N]\nWorking...";
        assert_eq!(detect_excluding(echoed, Some(prompt)), None);

        let real_gate =
            "Fix why the CLI asks\nDo you trust the files in this folder?\n1. Yes, proceed";
        assert_eq!(
            detect_excluding(real_gate, Some("Fix why the CLI asks"))
                .unwrap()
                .kind,
            PromptKind::Trust
        );
    }
}
