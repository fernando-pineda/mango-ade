const SCAN_LINES: usize = 18;
const EXCERPT_LINES: usize = 10;
const MAX_EXCERPT_CHARS: usize = 600;
const MAX_EXCERPT_LINE_CHARS: usize = 200;
const OPTION_SCAN_LINES: usize = 25;
const OPTION_BRIDGE_LINES: usize = 3;
const HINT_BAR_LINES: usize = 8;
const HINT_SEGMENT_WORDS: usize = 4;
const MAX_OPTION_CHARS: usize = 120;
const CURSORS: &[char] = &['❯', '▸', '►', '›', '●', '>'];

pub use mango_protocol::bots::{PromptKind, PromptOption};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InteractivePrompt {
    pub kind: PromptKind,
    pub excerpt: String,
    pub options: Vec<PromptOption>,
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

    let options = options(screen_text);
    let trust = is_trust_prompt(&eligible, tail.len());
    let kind = if trust && !has_permission_header(&eligible) {
        PromptKind::Trust
    } else if trust
        || is_permission_prompt(&eligible, tail.len())
        || is_plan_approval(&eligible, &options)
    {
        PromptKind::Permission
    } else if is_auth_prompt(&eligible) {
        PromptKind::Auth
    } else if has_hint_bar(&eligible, tail.len()) && options.len() > 1 {
        PromptKind::Question
    } else {
        return None;
    };

    Some(InteractivePrompt {
        kind,
        excerpt: excerpt(&raw_lines),
        options,
    })
}

struct Choice {
    column: usize,
    label: String,
    selected: bool,
    number: Option<u32>,
}

fn choice(line: &str) -> Option<Choice> {
    let cleaned: String = line
        .chars()
        .map(|ch| if is_box_drawing(ch) { ' ' } else { ch })
        .collect();
    let cleaned = cleaned.trim_end();
    let indent = cleaned.chars().take_while(|ch| ch.is_whitespace()).count();
    let rest = cleaned.trim_start();
    let after_cursor = rest
        .strip_prefix(CURSORS)
        .filter(|after| after.starts_with(char::is_whitespace));
    let (selected, column, rest) = match after_cursor {
        Some(after) => {
            let gap = after.chars().take_while(|ch| ch.is_whitespace()).count();
            (true, indent + 1 + gap, after.trim_start())
        }
        None => (false, indent, rest),
    };
    let digits = rest.chars().take_while(char::is_ascii_digit).count();
    let numbered = rest[digits..]
        .strip_prefix(['.', ')'])
        .filter(|label| digits > 0 && label.starts_with(' '));
    let (number, label) = match numbered {
        Some(label) => (rest[..digits].parse().ok(), label.trim()),
        None => (None, rest),
    };
    (!label.is_empty()).then(|| Choice {
        column,
        label: truncate_chars(label, MAX_OPTION_CHARS),
        selected,
        number,
    })
}

fn options(screen_text: &str) -> Vec<PromptOption> {
    let lines: Vec<&str> = screen_text.lines().collect();
    let start = lines.len().saturating_sub(OPTION_SCAN_LINES);
    let choices: Vec<Option<Choice>> = lines[start..].iter().map(|line| choice(line)).collect();
    let block = |anchor: usize| {
        let column = choices[anchor].as_ref().map(|found| found.column);
        let aligned = |index: usize| {
            choices[index]
                .as_ref()
                .is_some_and(|found| Some(found.column) == column)
        };
        let heading = |index: usize| {
            choices[index]
                .as_ref()
                .is_some_and(|found| found.number.is_none() && found.label.ends_with([':', '?']))
        };
        let continuation = |index: usize| {
            choices[index].as_ref().is_some_and(|found| {
                Some(found.column) > column && !found.selected && found.number.is_none()
            })
        };
        let neighbor = |from: usize, forward: bool| {
            let mut index = from;
            for _ in 0..=OPTION_BRIDGE_LINES {
                index = if forward {
                    index.checked_add(1).filter(|next| *next < choices.len())?
                } else {
                    index.checked_sub(1)?
                };
                if aligned(index) {
                    return (!selected(&choices, index) && !heading(index)).then_some(index);
                }
                if !continuation(index) {
                    return None;
                }
            }
            None
        };
        let mut members = vec![anchor];
        while let Some(previous) = neighbor(members[0], false) {
            members.insert(0, previous);
        }
        let mut last = anchor;
        while let Some(next) = neighbor(last, true) {
            members.push(next);
            last = next;
        }
        let numbered = |index: &usize| {
            choices[*index]
                .as_ref()
                .is_some_and(|found| found.number.is_some())
        };
        if let (Some(first), Some(last)) = (
            members.iter().position(numbered),
            members.iter().rposition(numbered),
        ) {
            members.truncate(last + 1);
            members.drain(..first);
        }
        members
    };
    let anchor = (0..choices.len())
        .rev()
        .filter(|&index| selected(&choices, index))
        .chain((0..choices.len()).rev().filter(|&index| {
            choices[index]
                .as_ref()
                .is_some_and(|found| found.number == Some(1))
        }))
        .find(|&index| block(index).len() > 1);
    let Some(anchor) = anchor else {
        return Vec::new();
    };
    block(anchor)
        .into_iter()
        .filter_map(|index| choices[index].as_ref())
        .zip(1..)
        .map(|(found, index)| PromptOption {
            index,
            label: found.label.clone(),
            selected: found.selected,
        })
        .collect()
}

fn selected(choices: &[Option<Choice>], index: usize) -> bool {
    choices[index].as_ref().is_some_and(|found| found.selected)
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
    let joined = raw_lines[start..]
        .iter()
        .map(|line| tail_chars(line, MAX_EXCERPT_LINE_CHARS))
        .collect::<Vec<_>>()
        .join("\n");
    tail_chars(&joined, MAX_EXCERPT_CHARS)
}

fn tail_chars(text: &str, max_chars: usize) -> String {
    let skip = text.chars().count().saturating_sub(max_chars);
    if skip == 0 {
        text.to_owned()
    } else {
        format!("...{}", text.chars().skip(skip).collect::<String>())
    }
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
    "in bypass permissions mode",
];

fn has_permission_header(lines: &[(usize, &str, &str)]) -> bool {
    lines.iter().any(|(_, raw, norm)| {
        !is_quoted_literal(raw) && PERMISSION_HEADERS.iter().any(|p| norm.contains(p))
    })
}

fn is_permission_prompt(lines: &[(usize, &str, &str)], total: usize) -> bool {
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
        "enter to select",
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

    let has_header = has_permission_header(lines);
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

fn is_plan_approval(lines: &[(usize, &str, &str)], options: &[PromptOption]) -> bool {
    let header = lines.iter().find(|(_, raw, norm)| {
        !is_quoted_literal(raw) && norm.contains("would you like to proceed")
    });
    let Some(&(header_idx, _, _)) = header else {
        return false;
    };
    options.len() > 1
        && lines.iter().any(|&(idx, raw, norm)| {
            idx > header_idx
                && norm.contains("yes")
                && choice(raw).is_some_and(|found| found.selected && found.number.is_some())
        })
}

fn has_hint_bar(lines: &[(usize, &str, &str)], total: usize) -> bool {
    lines.last().is_some_and(|&(idx, raw, norm)| {
        total.saturating_sub(idx) <= HINT_BAR_LINES
            && !is_quoted_literal(raw)
            && !raw.starts_with('|')
            && is_hint_bar(norm)
    })
}

fn is_hint_bar(norm: &str) -> bool {
    const HINTS: &[(&str, &[&str])] = &[
        ("navigate", &["to navigate"]),
        (
            "select",
            &["enter to select", "enter to confirm", "enter to submit"],
        ),
        ("cancel", &["esc to cancel", "esc to exit"]),
        ("toggle", &["space to toggle"]),
    ];
    let segments: Vec<&str> = norm.split(['·', '|', '•']).collect();
    if segments
        .iter()
        .any(|segment| segment.split_whitespace().count() > HINT_SEGMENT_WORDS)
    {
        return false;
    }
    let found = HINTS
        .iter()
        .filter(|(_, cues)| {
            segments
                .iter()
                .any(|segment| cues.iter().any(|cue| segment.contains(cue)))
        })
        .count();
    found >= 2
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
        || trimmed.starts_with("2.")
        || is_numbered_cursor(trimmed);
    has_marker && words.iter().any(|word| norm.contains(word))
}

fn is_numbered_cursor(trimmed: &str) -> bool {
    trimmed
        .strip_prefix(['>', '›'])
        .map(str::trim_start)
        .is_some_and(|rest| {
            let digits = rest.chars().take_while(char::is_ascii_digit).count();
            digits > 0 && rest[digits..].starts_with(['.', ')'])
        })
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

    fn labels(prompt: &InteractivePrompt) -> Vec<(u32, &str, bool)> {
        prompt
            .options
            .iter()
            .map(|option| (option.index, option.label.as_str(), option.selected))
            .collect()
    }

    #[test]
    fn captured_trust_screens_list_their_options_and_the_selected_one() {
        let claude = detect(include_str!("fixtures/prompts/claude-trust.txt")).unwrap();
        assert_eq!(claude.kind, PromptKind::Trust);
        assert_eq!(
            labels(&claude),
            [
                (1, "No, exit", true),
                (2, "Yes, I trust this folder", false)
            ]
        );

        let agy = detect(include_str!("fixtures/prompts/agy-trust.txt")).unwrap();
        assert_eq!(agy.kind, PromptKind::Trust);
        assert_eq!(
            labels(&agy),
            [
                (1, "Yes, I trust this folder", true),
                (2, "No, exit", false)
            ]
        );
    }

    #[test]
    fn captured_claude_login_screen_is_a_login_prompt_and_the_theme_picker_is_not() {
        let login = detect(include_str!("fixtures/prompts/claude-login.txt")).unwrap();
        assert_eq!(login.kind, PromptKind::Auth);
        assert_eq!(
            labels(&login),
            [
                (
                    1,
                    "Claude account with subscription · Individual, Team, or Enterprise",
                    true
                ),
                (2, "Anthropic Console account · API usage billing", false),
                (
                    3,
                    "3rd-party platform · Bedrock, Microsoft Foundry, Google Vertex AI",
                    false
                )
            ]
        );
        assert_eq!(
            detect(include_str!("fixtures/prompts/claude-theme.txt")),
            None
        );
    }

    #[test]
    fn a_command_that_mentions_trust_is_still_a_permission_prompt() {
        let screen = "\
 Bash command

   grep -rn workspace trust docs/
   Search the docs

 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and don't ask again for grep commands in /home/user/project
   3. No, and tell Claude what to do differently (esc)";
        let prompt = detect(screen).unwrap();
        assert_eq!(prompt.kind, PromptKind::Permission);
        assert_eq!(prompt.options.len(), 3);
    }

    #[test]
    fn options_come_from_numbered_boxed_and_unselected_menus() {
        let boxed = "\
│ Do you trust the files in this folder?   │
│ ❯ 1. Yes, proceed                        │
│   2. No, exit                            │
╰──────────────────────────────────────────╯";
        assert_eq!(
            labels(&detect(boxed).unwrap()),
            [(1, "Yes, proceed", true), (2, "No, exit", false)]
        );

        let permission = "\
> fix the build
Permission required
Tool: bash (rm -rf build/)
  1. Allow once
❯ 2. Allow always
  3. Deny

Enter to confirm";
        assert_eq!(
            labels(&detect(permission).unwrap()),
            [
                (1, "Allow once", false),
                (2, "Allow always", true),
                (3, "Deny", false)
            ]
        );

        let unselected = "Not logged in.\nSelect login method:\n 1. Browser OAuth\n 2. API key";
        assert_eq!(
            labels(&detect(unselected).unwrap()),
            [(1, "Browser OAuth", false), (2, "API key", false)]
        );

        let inline = detect("Trust this directory? [y/N]").unwrap();
        assert_eq!(inline.options, Vec::new());
    }

    #[test]
    fn detects_permission_and_approval_prompts() {
        let yn = "Tool: psql\nAllow running `SELECT count(*) FROM users`? (y/n)";
        let found = detect(yn).expect("y/n permission prompt");
        assert_eq!(found.kind, PromptKind::Permission);
        assert!(found.excerpt.contains("Allow running"));

        let long = format!(
            "{}\n{yn}",
            vec!["x".repeat(MAX_EXCERPT_LINE_CHARS); 4].join("\n")
        );
        let found = detect(&long).expect("prompt below a long line");
        assert!(found.excerpt.starts_with("..."), "{}", found.excerpt);
        assert!(found.excerpt.ends_with("(y/n)"), "{}", found.excerpt);

        let trailing = format!("{yn}\n{}", "echoed brief ".repeat(80));
        let found = detect(&trailing).expect("prompt above a long line");
        assert!(found.excerpt.contains("(y/n)"), "{}", found.excerpt);
        assert!(found.excerpt.ends_with("echoed brief"), "{}", found.excerpt);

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
    fn the_captured_ask_question_dialog_is_a_question_with_every_option() {
        let prompt = detect(include_str!("fixtures/prompts/claude-ask-question.txt")).unwrap();
        assert_eq!(prompt.kind, PromptKind::Question);
        assert_eq!(
            labels(&prompt),
            [
                (1, "Push (Recommended)", true),
                (2, "Hold", false),
                (3, "Type something else", false)
            ]
        );
        assert!(prompt.excerpt.contains("Ask · Push branch"));
        assert!(
            prompt
                .status_summary()
                .starts_with("Waiting for question/input:")
        );
    }

    #[test]
    fn a_moved_cursor_keeps_the_same_question_options() {
        let screen = include_str!("fixtures/prompts/claude-ask-question.txt")
            .replace("> 1. Push", "  1. Push")
            .replace("  2. Hold", "> 2. Hold");
        let prompt = detect(&screen).unwrap();
        assert_eq!(prompt.kind, PromptKind::Question);
        assert_eq!(
            labels(&prompt),
            [
                (1, "Push (Recommended)", false),
                (2, "Hold", true),
                (3, "Type something else", false)
            ]
        );
    }

    #[test]
    fn tabbed_and_multi_select_questions_are_questions() {
        let tabbed = "\
 ← ☐ Scope  ☐ Targets  ✔ Submit →

 Which targets should the build cover?

 ❯ 1. [ ] linux-x64
      Builds the Linux binary
   2. [✔] macos-arm64
      Builds the macOS binary
   3. [ ] windows
   4. Type something else

 Enter to select · Tab/Arrow keys to navigate · Esc to cancel";
        let prompt = detect(tabbed).unwrap();
        assert_eq!(prompt.kind, PromptKind::Question);
        assert_eq!(
            labels(&prompt),
            [
                (1, "[ ] linux-x64", true),
                (2, "[✔] macos-arm64", false),
                (3, "[ ] windows", false),
                (4, "Type something else", false)
            ]
        );

        let toggle = "\
 Pick the checks to run

 ❯ 1. [ ] lint
   2. [ ] unit tests

 Space to toggle · Enter to confirm · Esc to cancel";
        assert_eq!(detect(toggle).unwrap().kind, PromptKind::Question);
    }

    #[test]
    fn generic_choice_menus_with_a_hint_bar_are_questions() {
        let navigate = "\
 Select a deployment target

 ❯ staging
   production
   canary

 ↑↓ to navigate · enter to confirm · esc to cancel";
        let prompt = detect(navigate).unwrap();
        assert_eq!(prompt.kind, PromptKind::Question);
        assert_eq!(
            labels(&prompt),
            [
                (1, "staging", true),
                (2, "production", false),
                (3, "canary", false)
            ]
        );

        let select_cancel =
            "Pick a model\n › 1. fast\n   2. deep\n\n enter to select | esc to cancel";
        assert_eq!(detect(select_cancel).unwrap().kind, PromptKind::Question);
    }

    #[test]
    fn plan_approval_is_a_permission_prompt_with_its_options() {
        let plan = "\
 Here is Claude's plan:
 ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 1. Add the Question prompt kind
 2. Teach the gate to read it
 ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌

 Would you like to proceed?

 > 1. Yes, and auto-accept edits
   2. Yes, and manually approve edits
   3. No, keep planning

 Enter to select · ↑/↓ to navigate · Esc to cancel";
        let prompt = detect(plan).unwrap();
        assert_eq!(prompt.kind, PromptKind::Permission);
        assert_eq!(
            labels(&prompt),
            [
                (1, "Yes, and auto-accept edits", true),
                (2, "Yes, and manually approve edits", false),
                (3, "No, keep planning", false)
            ]
        );
    }

    #[test]
    fn trust_permission_and_auth_menus_keep_their_kind_over_a_hint_bar() {
        let trust = "\
 Do you trust the files in this folder?

 ❯ 1. Yes, proceed
   2. No, exit

 ↑/↓ to navigate · enter to select · esc to cancel";
        assert_eq!(detect(trust).unwrap().kind, PromptKind::Trust);

        let permission = "\
 Bash command

   rm -rf build/

 Do you want to proceed?
 ❯ 1. Yes
   2. No

 ↑/↓ to navigate · enter to select · esc to cancel";
        assert_eq!(detect(permission).unwrap().kind, PromptKind::Permission);

        let login = "\
 Select login method:

 ❯ 1. Claude account
   2. Anthropic Console

 ↑/↓ to navigate · enter to select · esc to cancel";
        assert_eq!(detect(login).unwrap().kind, PromptKind::Auth);
    }

    #[test]
    fn question_look_alikes_are_not_prompts() {
        let idle = "Done.\n\n> \n  ? for shortcuts";
        assert_eq!(detect(idle), None);

        let hint_only = "Working on it\n\n↑/↓ to navigate · enter to select · esc to cancel";
        assert_eq!(detect(hint_only), None);

        let prose = "\
The footer reads \"enter to select · esc to cancel\" in the menu.
1. First step
2. Second step";
        assert_eq!(detect(prose), None);

        let list_without_hints =
            "Options:\n❯ 1. staging\n  2. production\n\nesc to cancel the deploy later";
        assert_eq!(detect(list_without_hints), None);

        let idle_with_input =
            "> fix the build\n\n↑/↓ to navigate · enter to select · esc to cancel";
        assert_eq!(detect(idle_with_input), None);

        let code = "\
diff --git a/src/menu.rs b/src/menu.rs
+// ↑/↓ to navigate · enter to select · esc to cancel
+let first = \"1. staging\";";
        assert_eq!(detect(code), None);

        let quoted = "\"↑/↓ to navigate · enter to select · esc to cancel\"\n❯ 1. staging";
        assert_eq!(detect(quoted), None);

        let pasted = "Pick:\n❯ 1. a\n  2. b\n↑/↓ to navigate · enter to select · esc to cancel";
        assert_eq!(detect_excluding(pasted, Some(pasted)), None);
    }

    #[test]
    fn agent_prose_that_resembles_a_menu_is_not_a_prompt() {
        let proceed = "\
I'll make these changes:
1. Update the annotations
2. Add tests

Would you like to proceed?

> 
? for shortcuts";
        assert_eq!(detect(proceed), None);

        let deny = "Plan:\n- Update the config\nI can deny list the old hosts.\nWould you like to proceed?\n\n> yes please";
        assert_eq!(detect(deny), None);

        let footer_in_prose = "\
● Built the picker.
  1. Added the list
  2. Added the footer
  Footer: ↑/↓ to navigate · enter to select · esc to cancel

────────────────────
> 
────────────────────
  ? for shortcuts";
        assert_eq!(detect(footer_in_prose), None);

        let table = "| ↑/↓ to navigate | enter to select |\n> 1. First\n  2. Second";
        assert_eq!(detect(table), None);
    }

    #[test]
    fn options_skip_headings_and_trailing_notes_at_the_option_column() {
        let notes = "> 1. Alpha\n  2. Beta\n  Notes about this";
        assert_eq!(
            options(notes)
                .iter()
                .map(|option| option.label.as_str())
                .collect::<Vec<_>>(),
            ["Alpha", "Beta"]
        );

        let heading = "  Which environment?\n❯ staging\n  production";
        assert_eq!(
            options(heading)
                .iter()
                .map(|option| (option.index, option.label.as_str()))
                .collect::<Vec<_>>(),
            [(1, "staging"), (2, "production")]
        );
    }

    #[test]
    fn a_hint_bar_may_carry_extra_short_segments() {
        let screen = "Pick one\n❯ 1. a\n  2. b\n\nEnter to select · ↑/↓ to navigate · Esc to cancel · Don't ask again: shift+tab";
        assert_eq!(detect(screen).unwrap().kind, PromptKind::Question);

        let exit = "Pick one\n❯ 1. a\n  2. b\n\nEnter to confirm · Esc to exit";
        assert_eq!(detect(exit).unwrap().kind, PromptKind::Question);
    }

    #[test]
    fn options_bridge_indented_descriptions_between_aligned_choices() {
        let described = "\
> 1. First
     Does the first thing
     and keeps going
  2. Second
     Does the second thing
  3. Third";
        let found = options(described);
        assert_eq!(
            found
                .iter()
                .map(|option| (option.index, option.label.as_str(), option.selected))
                .collect::<Vec<_>>(),
            [
                (1, "First", true),
                (2, "Second", false),
                (3, "Third", false)
            ]
        );

        let unrelated_text = "  1. First\n\n  2. Second";
        assert_eq!(options(unrelated_text), Vec::new());

        let too_long = "> 1. First\n     a\n     b\n     c\n     d\n  2. Second";
        assert_eq!(options(too_long), Vec::new());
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
