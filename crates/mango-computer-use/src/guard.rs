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
    &["pageup"],
    &["pagedown"],
    &["up"],
    &["down"],
];

const MESSAGE_ROLES: &[&str] = &["axtextarea", "textarea", "entry"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    Run,
    SkipInGuide,
    HoldUntilFinal,
    Confirm { reason: String },
}

#[derive(Debug, Clone, Copy, Default)]
pub struct GuardContext<'a> {
    pub mode: Mode,
    pub finalized: bool,
    pub confirm_sensitive: bool,
    pub element: Option<&'a AxElement>,
    pub focus_unknown: bool,
    pub secure_on_screen: bool,
}

pub fn check(action: &Action, context: GuardContext<'_>) -> Verdict {
    if context.mode == Mode::Guide && action.is_input() {
        return Verdict::SkipInGuide;
    }
    if let Action::AskConfirmation { reason, .. } = action {
        return if context.finalized {
            Verdict::Confirm {
                reason: reason.clone(),
            }
        } else {
            Verdict::HoldUntilFinal
        };
    }
    if context.confirm_sensitive
        && let Some(reason) =
            sensitive(action, context.element).or_else(|| uncertain(action, context))
    {
        return if context.finalized {
            Verdict::Confirm { reason }
        } else {
            Verdict::HoldUntilFinal
        };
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
        | Action::AskConfirmation { .. }
        | Action::Done { .. } => false,
    }
}

pub fn sensitive(action: &Action, element: Option<&AxElement>) -> Option<String> {
    match action {
        Action::Type { .. } if element.is_some_and(|element| element.secure) => {
            Some("Typing into a password field".to_owned())
        }
        Action::Click { .. } => element.and_then(|element| sensitive_label(&element.label)),
        Action::Menu { path } => path.last().and_then(|item| sensitive_label(item)),
        Action::Hotkey { keys } => {
            let keys: Vec<String> = keys.iter().map(|key| canonical_key(key)).collect();
            let modified = keys.iter().any(|key| key == "cmd" || key == "ctrl");
            let destructive = keys
                .iter()
                .any(|key| key == "delete" || key == "backspace" || key == "forwarddelete");
            let submit = keys.iter().any(|key| key == "enter" || key == "return");
            if modified && destructive {
                Some(format!("Destructive shortcut {}", keys.join("+")))
            } else if submit && modified {
                Some(format!("{} usually sends or submits", keys.join("+")))
            } else if submit {
                element.and_then(|element| {
                    sensitive_label(&element.label).or_else(|| {
                        MESSAGE_ROLES
                            .contains(&element.role.to_ascii_lowercase().as_str())
                            .then(|| "Pressing Enter in a message field may send it".to_owned())
                    })
                })
            } else {
                None
            }
        }
        _ => None,
    }
}

fn uncertain(action: &Action, context: GuardContext<'_>) -> Option<String> {
    if !context.focus_unknown {
        return None;
    }
    match action {
        Action::Type { .. } if context.secure_on_screen => {
            Some("Typing while a password field is on screen".to_owned())
        }
        Action::Hotkey { keys }
            if keys
                .iter()
                .any(|key| matches!(canonical_key(key).as_str(), "enter" | "return")) =>
        {
            Some("Pressing Enter without knowing which field has focus".to_owned())
        }
        _ => None,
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
            confirm_sensitive: true,
            element,
            ..GuardContext::default()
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
    fn password_fields_and_destructive_buttons_need_confirmation() {
        let password = element("AXSecureTextField", "Password", true);
        let typing = Action::Type {
            text: "hunter2".into(),
            element: Some(1),
            method: TypeMethod::Keys,
        };
        assert!(matches!(
            check(&typing, context(true, Some(&password))),
            Verdict::Confirm { .. }
        ));
        let send = element("AXButton", "Send", false);
        assert!(matches!(
            check(&click(), context(true, Some(&send))),
            Verdict::Confirm { .. }
        ));
        let delete = Action::Hotkey {
            keys: vec!["Command".into(), "Backspace".into()],
        };
        assert!(matches!(
            check(&delete, context(true, None)),
            Verdict::Confirm { .. }
        ));
        let plain = element("AXButton", "Inbox", false);
        assert_eq!(check(&click(), context(true, Some(&plain))), Verdict::Run);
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
    }
}
