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
    dir.ancestors().skip(1).find_map(|ancestor| {
        let mode = ancestor.metadata().ok()?.mode();
        (mode & 0o022 != 0 && mode & 0o1000 == 0)
            .then(|| format!("{} can be replaced by other users", ancestor.display()))
    })
}

pub(crate) fn names(screen: &str, cwd: &Path) -> bool {
    let shown = |dir: &Path| dir.to_str().is_some_and(|dir| screen.contains(dir));
    shown(cwd) || cwd.canonicalize().is_ok_and(|dir| shown(&dir))
}

pub(crate) fn accept_keys(options: &[PromptOption]) -> Option<Vec<Key>> {
    let affirmative: Vec<&PromptOption> = options.iter().filter(affirms).collect();
    let [accept] = affirmative.as_slice() else {
        return None;
    };
    if negates(&label(accept)) {
        return None;
    }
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

fn label(option: &PromptOption) -> String {
    option.label.to_ascii_lowercase()
}

fn negates(label: &str) -> bool {
    NEGATIONS.iter().any(|word| label.contains(word))
}

fn affirms(option: &&PromptOption) -> bool {
    let label = label(option);
    label.starts_with("yes") || label.starts_with("trust")
}

fn declines(option: &PromptOption) -> bool {
    let label = label(option);
    !affirms(&option) && (label.starts_with("no") || negates(&label))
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
    fn a_bypass_mode_warning_is_a_permission_prompt_and_never_accepted() {
        let warning = "\
WARNING: Claude Code running in Bypass Permissions mode
In Bypass Permissions mode, Claude Code will not ask for your approval before running
potentially dangerous commands.
By proceeding, you accept all responsibility for actions taken while running in Bypass
Permissions mode.
❯ 1. No, exit
  2. Yes, I accept

Enter to confirm · Esc to cancel";
        assert_eq!(
            detect(warning).map(|prompt| prompt.kind),
            Some(PromptKind::Permission)
        );
        assert_eq!(
            keys("Do you trust this folder?\n❯ 1. Yes\n  2. Yes, and don't ask again\n  3. Exit"),
            None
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

        let inner = dir.join("inner");
        std::fs::create_dir(&inner).unwrap();
        std::fs::set_permissions(&inner, Permissions::from_mode(0o755)).unwrap();
        assert!(
            refusal(&inner)
                .unwrap()
                .contains("can be replaced by other users")
        );
        std::fs::set_permissions(&dir, Permissions::from_mode(0o755)).unwrap();
        assert_eq!(refusal(&inner), None);
        assert!(names(
            "Accessing workspace:\n /srv/project\n",
            Path::new("/srv/project")
        ));
        assert!(!names(
            "Accessing workspace:\n /srv/other\n",
            Path::new("/srv/project")
        ));
        std::fs::remove_dir_all(&dir).unwrap();
        if rustix::process::geteuid().as_raw() != 0 {
            assert!(refusal(Path::new("/usr")).unwrap().contains("another user"));
        }
    }
}
