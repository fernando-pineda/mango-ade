use std::os::unix::fs::MetadataExt;
use std::path::Path;

use mango_protocol::bots::{Key, PromptOption};

const NEGATIONS: &[&str] = &["don't", "do not", "not ", "never", "exit", "cancel"];

pub(crate) fn refusal(cwd: &Path) -> Option<String> {
    let dir = match cwd.canonicalize() {
        Ok(dir) => dir,
        Err(error) => return Some(format!("cannot resolve {}: {error}", cwd.display())),
    };
    if dir.parent().is_none() {
        return Some("the filesystem root is never trusted automatically".to_owned());
    }
    let metadata = match dir.metadata() {
        Ok(metadata) => metadata,
        Err(error) => return Some(format!("cannot inspect {}: {error}", dir.display())),
    };
    if metadata.uid() != rustix::process::geteuid().as_raw() {
        return Some(format!("{} belongs to another user", dir.display()));
    }
    if metadata.mode() & 0o022 != 0 {
        return Some(format!("{} is writable by other users", dir.display()));
    }
    None
}

pub(crate) fn accept_keys(options: &[PromptOption]) -> Option<Vec<Key>> {
    let affirmative: Vec<&PromptOption> = options.iter().filter(|option| accepts(option)).collect();
    let [accept] = affirmative.as_slice() else {
        return None;
    };
    let selected: Vec<&PromptOption> = options.iter().filter(|option| option.selected).collect();
    let [selected] = selected.as_slice() else {
        return None;
    };
    if !options.iter().any(declines) {
        return None;
    }
    let step = if accept.index > selected.index {
        Key::Down
    } else {
        Key::Up
    };
    let mut keys = vec![step; accept.index.abs_diff(selected.index) as usize];
    keys.push(Key::Enter);
    Some(keys)
}

fn accepts(option: &&PromptOption) -> bool {
    let label = option.label.to_ascii_lowercase();
    (label.starts_with("yes") || label.starts_with("trust"))
        && !NEGATIONS.iter().any(|word| label.contains(word))
}

fn declines(option: &PromptOption) -> bool {
    let label = option.label.to_ascii_lowercase();
    label.starts_with("no") || NEGATIONS.iter().any(|word| label.contains(word))
}

#[cfg(test)]
mod tests {
    use std::fs::Permissions;
    use std::os::unix::fs::PermissionsExt;

    use super::*;
    use crate::prompt_gate::{PromptKind, detect};

    fn keys(screen: &str) -> Option<Vec<Key>> {
        accept_keys(&detect(screen)?.options)
    }

    #[test]
    fn captured_trust_menus_are_accepted_from_whichever_option_is_selected() {
        assert_eq!(
            keys(include_str!("fixtures/prompts/claude-trust.txt")),
            Some(vec![Key::Down, Key::Enter])
        );
        assert_eq!(
            keys(include_str!("fixtures/prompts/agy-trust.txt")),
            Some(vec![Key::Enter])
        );
        assert_eq!(
            keys(
                "Do you trust the files in this folder?\n  1. Yes, proceed\n  2. Maybe\n❯ 3. No, exit"
            ),
            Some(vec![Key::Up, Key::Up, Key::Enter])
        );
    }

    #[test]
    fn menus_without_one_clear_yes_and_a_no_are_left_alone() {
        assert_eq!(
            keys(include_str!("fixtures/prompts/claude-login.txt")),
            None
        );
        assert_eq!(keys("Trust this directory? [y/N]"), None);
        assert_eq!(
            keys(
                "Do you trust this folder?\n❯ Yes, I trust this folder\n  Yes, and all parent folders\n  No, exit"
            ),
            None
        );
        assert_eq!(
            keys("Do you trust this folder?\n  1. Yes, proceed\n  2. No, exit"),
            None
        );
    }

    #[test]
    fn a_bypass_mode_warning_is_not_a_trust_prompt() {
        let warning = "\
WARNING: Claude Code running in Bypass Permissions mode
In Bypass Permissions mode, Claude Code will not ask for your approval before running
potentially dangerous commands.
By proceeding, you accept all responsibility for actions taken while running in Bypass
Permissions mode.
❯ 1. No, exit
  2. Yes, I accept

Enter to confirm · Esc to cancel";
        assert_ne!(
            detect(warning).map(|prompt| prompt.kind),
            Some(PromptKind::Trust)
        );
    }

    #[test]
    fn only_the_users_own_private_directories_are_trusted() {
        let dir = std::env::temp_dir().join(format!("mango-trust-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::set_permissions(&dir, Permissions::from_mode(0o755)).unwrap();
        assert_eq!(refusal(&dir), None);

        std::fs::set_permissions(&dir, Permissions::from_mode(0o777)).unwrap();
        assert!(refusal(&dir).unwrap().contains("writable by other users"));
        std::fs::set_permissions(&dir, Permissions::from_mode(0o775)).unwrap();
        assert!(refusal(&dir).is_some());

        assert!(refusal(Path::new("/")).unwrap().contains("root"));
        assert!(refusal(&dir.join("missing")).is_some());
        std::fs::remove_dir_all(&dir).unwrap();
        if rustix::process::geteuid().as_raw() != 0 {
            assert!(refusal(Path::new("/usr")).unwrap().contains("another user"));
        }
    }
}
