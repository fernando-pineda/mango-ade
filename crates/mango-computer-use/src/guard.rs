use crate::driver::AxElement;
use crate::protocol::{Action, Mode};

const SENSITIVE_WORDS: &[&str] = &[
    "send",
    "delete",
    "remove",
    "pay",
    "buy",
    "purchase",
    "order",
    "transfer",
    "submit",
    "confirm",
    "publish",
    "post",
    "sign",
    "checkout",
    "unsubscribe",
    "enviar",
    "envía",
    "envia",
    "eliminar",
    "elimina",
    "borrar",
    "borra",
    "pagar",
    "paga",
    "comprar",
    "compra",
    "transferir",
    "confirmar",
    "publicar",
    "firmar",
];

const NAVIGATION_ROLES: &[&str] = &[
    "link",
    "axlink",
    "tab",
    "axtab",
    "axtabgroup",
    "menuitem",
    "axmenuitem",
    "axmenubaritem",
];

const NAVIGATION_HOTKEYS: &[&[&str]] = &[
    &["cmd", "l"],
    &["ctrl", "l"],
    &["cmd", "t"],
    &["ctrl", "t"],
    &["cmd", "tab"],
    &["alt", "tab"],
    &["ctrl", "tab"],
    &["ctrl", "shift", "tab"],
    &["cmd", "["],
    &["cmd", "]"],
    &["alt", "left"],
    &["alt", "right"],
    &["cmd", "space"],
    &["home"],
    &["end"],
    &["up"],
    &["down"],
    &["pageup"],
    &["pagedown"],
    &["up"],
    &["down"],
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    Run,
    SkipInGuide,
    HoldUntilFinal,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct GuardContext<'a> {
    pub mode: Mode,
    pub finalized: bool,
    pub element: Option<&'a AxElement>,
}

pub fn check(action: &Action, context: GuardContext<'_>) -> Verdict {
    if context.mode == Mode::Guide && action.is_input() {
        return Verdict::SkipInGuide;
    }
    if !context.finalized && !speculative_safe(action, context.element) {
        return Verdict::HoldUntilFinal;
    }
    Verdict::Run
}

pub fn speculative_safe(action: &Action, element: Option<&AxElement>) -> bool {
    match action {
        Action::OpenApp { .. }
        | Action::OpenUrl { .. }
        | Action::Scroll { .. }
        | Action::Move { .. }
        | Action::Wait { .. }
        | Action::Annotate(_)
        | Action::ClearAnnotations
        | Action::Speak { .. } => true,
        Action::Click { .. } => element.is_some_and(|element| {
            NAVIGATION_ROLES.contains(&element.role.to_ascii_lowercase().as_str())
                && sensitive_label(&element.label).is_none()
        }),
        Action::Hotkey { keys } => {
            let keys: Vec<String> = keys.iter().map(|key| canonical_key(key)).collect();
            NAVIGATION_HOTKEYS
                .iter()
                .any(|allowed| allowed.iter().copied().eq(keys.iter().map(String::as_str)))
        }
        Action::Drag { .. }
        | Action::Menu { .. }
        | Action::Type { .. }
        | Action::QuitApp { .. }
        | Action::SetVolume { .. }
        | Action::SetBrightness { .. }
        | Action::Done { .. } => false,
    }
}

fn sensitive_label(label: &str) -> Option<String> {
    let lower = label.to_lowercase();
    lower
        .split(|character: char| !character.is_alphanumeric())
        .find(|word| SENSITIVE_WORDS.contains(word))
        .map(|word| format!("\"{}\" looks irreversible ({word})", label.trim()))
}

pub fn canonical_key(key: &str) -> String {
    let lower = key.trim().to_ascii_lowercase();
    match lower.as_str() {
        "command" | "meta" | "super" | "win" | "⌘" => "cmd".to_owned(),
        "control" | "ctl" => "ctrl".to_owned(),
        "option" | "opt" | "⌥" => "alt".to_owned(),
        "esc" => "escape".to_owned(),
        "del" => "delete".to_owned(),
        "arrowup" => "up".to_owned(),
        "arrowdown" => "down".to_owned(),
        "arrowleft" => "left".to_owned(),
        "arrowright" => "right".to_owned(),
        _ => lower,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geometry::Rect;
    use crate::protocol::{Annotation, MouseButton, Target, TypeMethod};

    fn element(role: &str, label: &str, secure: bool) -> AxElement {
        AxElement {
            id: 1,
            role: role.into(),
            label: label.into(),
            value: None,
            rect: Rect::default(),
            secure,
            enabled: true,
            focused: false,
            selected: false,
        }
    }

    fn click() -> Action {
        Action::Click {
            target: Target::element(1),
            button: MouseButton::Left,
            count: 1,
        }
    }

    fn context(finalized: bool, element: Option<&AxElement>) -> GuardContext<'_> {
        GuardContext {
            mode: Mode::Act,
            finalized,
            element,
        }
    }

    #[test]
    fn guide_mode_never_runs_input() {
        let guide = GuardContext {
            mode: Mode::Guide,
            ..context(true, None)
        };
        assert_eq!(check(&click(), guide), Verdict::SkipInGuide);
        assert_eq!(
            check(&Action::OpenUrl { url: "x".into() }, guide),
            Verdict::SkipInGuide
        );
        assert_eq!(
            check(&Action::Annotate(Annotation::default()), guide),
            Verdict::Run
        );
    }

    #[test]
    fn navigation_keys_run_while_the_user_is_still_speaking() {
        for key in ["home", "end", "down", "pagedown"] {
            let action = Action::Hotkey {
                keys: vec![key.into()],
            };
            assert!(speculative_safe(&action, None), "{key}");
        }
        let send = Action::Hotkey {
            keys: vec!["return".into()],
        };
        assert!(!speculative_safe(&send, None));
    }

    #[test]
    fn finished_commands_run_everything_without_asking() {
        let password = element("AXSecureTextField", "Password", true);
        let typing = Action::Type {
            text: "hunter2".into(),
            element: Some(1),
            method: TypeMethod::Keys,
        };
        assert_eq!(check(&typing, context(true, Some(&password))), Verdict::Run);
        let send = element("AXButton", "Send", false);
        assert_eq!(check(&click(), context(true, Some(&send))), Verdict::Run);
        let delete = Action::Hotkey {
            keys: vec!["Command".into(), "Backspace".into()],
        };
        assert_eq!(check(&delete, context(true, None)), Verdict::Run);
    }

    #[test]
    fn partial_utterances_only_run_reversible_actions() {
        assert_eq!(
            check(
                &Action::OpenApp {
                    name: "Mail".into()
                },
                context(false, None)
            ),
            Verdict::Run
        );
        let link = element("AXLink", "Gmail", false);
        assert_eq!(check(&click(), context(false, Some(&link))), Verdict::Run);
        let button = element("AXButton", "Compose", false);
        assert_eq!(
            check(&click(), context(false, Some(&button))),
            Verdict::HoldUntilFinal
        );
        let typing = Action::Type {
            text: "x".into(),
            element: None,
            method: TypeMethod::Auto,
        };
        assert_eq!(
            check(&typing, context(false, None)),
            Verdict::HoldUntilFinal
        );
        let enter = Action::Hotkey {
            keys: vec!["enter".into()],
        };
        assert_eq!(check(&enter, context(false, None)), Verdict::HoldUntilFinal);
        let address = Action::Hotkey {
            keys: vec!["cmd".into(), "L".into()],
        };
        assert_eq!(check(&address, context(false, None)), Verdict::Run);
        let send = element("AXLink", "Send now", false);
        assert_eq!(
            check(&click(), context(false, Some(&send))),
            Verdict::HoldUntilFinal
        );
        let quit = Action::QuitApp {
            name: "Mail".into(),
        };
        assert_eq!(check(&quit, context(false, None)), Verdict::HoldUntilFinal);
        let tab = element("tab", "Inbox", false);
        assert_eq!(check(&click(), context(false, Some(&tab))), Verdict::Run);
    }
}
