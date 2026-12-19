use serde::{Deserialize, Serialize};

use crate::driver::AxSnapshot;
use crate::engine::LiveState;
use crate::protocol::{Action, Target};
use crate::startup::LoadStage;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Narration {
    Es,
    #[default]
    En,
}

impl Narration {
    pub fn for_language(code: Option<&str>) -> Self {
        match code {
            Some(code) if code.to_ascii_lowercase().starts_with("es") => Self::Es,
            _ => Self::En,
        }
    }

    pub fn stuck(self) -> String {
        self.pick(
            "No avanzo: la pantalla no cambia",
            "Stuck: the screen is not changing",
        )
    }

    pub fn lost(self, step: &str) -> String {
        match self {
            Self::Es => format!("No supe cómo: {step}"),
            Self::En => format!("I could not work out how to: {step}"),
        }
    }

    pub fn failed(self, message: &str) -> String {
        match self {
            Self::Es => format!("Algo falló: {message}"),
            Self::En => format!("Something failed: {message}"),
        }
    }

    pub fn loading(self, stage: LoadStage) -> String {
        match stage {
            LoadStage::LocalModel => {
                self.pick("Cargando el modelo local…", "Loading the local model…")
            }
            LoadStage::Voice => self.pick("Cargando el modelo de voz…", "Loading the voice model…"),
        }
    }

    fn pick(self, es: &str, en: &str) -> String {
        match self {
            Self::Es => es.to_owned(),
            Self::En => en.to_owned(),
        }
    }

    pub fn state(self, state: LiveState, detail: Option<&str>) -> Option<String> {
        let detail = detail.map(str::trim).filter(|detail| !detail.is_empty());
        Some(match state {
            LiveState::Idle | LiveState::Listening => self.pick("Escuchando…", "Listening…"),
            LiveState::Loading => {
                detail.map_or_else(|| self.pick("Cargando…", "Loading…"), str::to_owned)
            }
            LiveState::Holding => self.pick("Te escucho, sigue…", "Listening, go on…"),
            LiveState::Seeing => self.pick("Mirando la pantalla…", "Looking at the screen…"),
            LiveState::Thinking => {
                self.pick("Pensando el siguiente paso…", "Planning the next step…")
            }
            LiveState::Paused => self.pick("En pausa", "Paused"),
            LiveState::PausedByUser => self.pick("Tienes el control", "You have control"),
            LiveState::Done => detail.map_or_else(|| self.pick("Listo", "Done"), str::to_owned),
            LiveState::Error => match detail {
                Some(message) => self.failed(message),
                None => self.pick("Algo falló", "Something failed"),
            },
            LiveState::Acting | LiveState::Settling => return None,
        })
    }

    pub fn action(self, action: &Action, snapshot: &AxSnapshot) -> Option<String> {
        let es = self == Self::Es;
        let quoted = |target: &Target| name(target, snapshot).map(|name| format!(" «{name}»"));
        Some(match action {
            Action::Click { target, count, .. } => {
                let verb = match (es, *count > 1) {
                    (true, true) => "Voy a hacer doble clic",
                    (true, false) => "Voy a hacer clic",
                    (false, true) => "Double-clicking",
                    (false, false) => "Clicking",
                };
                match quoted(target) {
                    Some(on) if es => format!("{verb} en{on}"),
                    Some(on) => format!("{verb} on{on}"),
                    None => verb.to_owned(),
                }
            }
            Action::Move { target } => {
                let on = quoted(target).unwrap_or_default();
                if es {
                    format!("Voy hacia{on}")
                } else {
                    format!("Moving to{on}")
                }
            }
            Action::Drag { .. } => self.pick("Arrastrando…", "Dragging…"),
            Action::Scroll { .. } => self.pick("Desplazándome…", "Scrolling…"),
            Action::Type { text, element, .. } => {
                let field = element
                    .and_then(|id| snapshot.element(id))
                    .or_else(|| snapshot.focused());
                if field.is_some_and(|field| field.secure) {
                    self.pick("Estoy escribiendo…", "Typing…")
                } else {
                    let preview = clip(text, 32);
                    if es {
                        format!("Estoy escribiendo «{preview}»")
                    } else {
                        format!("Typing «{preview}»")
                    }
                }
            }
            Action::Hotkey { keys } => {
                let keys = keys.join("+");
                if es {
                    format!("Pulsando {keys}")
                } else {
                    format!("Pressing {keys}")
                }
            }
            Action::OpenApp { name } => {
                if es {
                    format!("Abriendo {name}")
                } else {
                    format!("Opening {name}")
                }
            }
            Action::QuitApp { name } => {
                if es {
                    format!("Cerrando {name}")
                } else {
                    format!("Quitting {name}")
                }
            }
            Action::OpenUrl { url } => {
                let host = host(url);
                if es {
                    format!("Abriendo {host}")
                } else {
                    format!("Opening {host}")
                }
            }
            Action::SetVolume { percent } => {
                if es {
                    format!("Volumen al {percent} %")
                } else {
                    format!("Volume to {percent}%")
                }
            }
            Action::SetBrightness { percent } => {
                if es {
                    format!("Brillo al {percent} %")
                } else {
                    format!("Brightness to {percent}%")
                }
            }
            Action::Menu { path } => {
                let path = path.join(" › ");
                if es {
                    format!("Menú {path}")
                } else {
                    format!("Menu {path}")
                }
            }
            Action::Wait { .. } => self.pick("Esperando…", "Waiting…"),
            Action::Annotate(annotation) => {
                let label = annotation
                    .label
                    .clone()
                    .or_else(|| name(&annotation.target, snapshot))
                    .map(|label| format!(" «{}»", clip(&label, 32)))
                    .unwrap_or_default();
                if es {
                    format!("Señalando{label}")
                } else {
                    format!("Pointing at{label}")
                }
            }
            Action::Speak { text } => clip(text, 80),
            Action::ClearAnnotations | Action::Done { .. } => {
                return None;
            }
        })
    }
}

fn name(target: &Target, snapshot: &AxSnapshot) -> Option<String> {
    let element = snapshot.element(target.element?)?;
    std::iter::once(element.label.as_str())
        .chain(element.value.as_deref())
        .map(str::trim)
        .find(|text| !text.is_empty())
        .map(|text| clip(text, 32))
}

fn clip(text: &str, max: usize) -> String {
    let text = text.trim();
    if text.chars().count() <= max {
        return text.to_owned();
    }
    let mut clipped: String = text.chars().take(max - 1).collect();
    clipped.push('…');
    clipped
}

fn host(url: &str) -> String {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    let host = rest.split(['/', '?', '#']).next().unwrap_or(rest);
    host.strip_prefix("www.").unwrap_or(host).to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_answer_is_shown_as_is_and_busy_states_stay_quiet() {
        assert_eq!(
            Narration::Es.state(LiveState::Done, Some("Son las 3:40")),
            Some("Son las 3:40".to_owned())
        );
        assert_eq!(
            Narration::Es.state(LiveState::Done, None),
            Some("Listo".to_owned())
        );
        assert_eq!(Narration::Es.state(LiveState::Acting, None), None);
        assert_eq!(Narration::Es.state(LiveState::Settling, None), None);
        assert_eq!(
            Narration::Es.state(LiveState::Idle, None),
            Some("Escuchando…".to_owned())
        );
    }

    #[test]
    fn every_loading_stage_names_the_model_and_never_claims_to_listen() {
        let stages = [LoadStage::LocalModel, LoadStage::Voice];
        let listening = [
            Narration::Es.state(LiveState::Listening, None),
            Narration::En.state(LiveState::Listening, None),
        ];
        for language in [Narration::Es, Narration::En] {
            for stage in stages {
                let text = language.loading(stage);
                assert!(!listening.contains(&Some(text.clone())), "{text}");
                assert_eq!(language.state(LiveState::Loading, Some(&text)), Some(text));
            }
        }
        assert_eq!(
            Narration::Es.loading(LoadStage::LocalModel),
            "Cargando el modelo local…"
        );
        assert_eq!(
            Narration::En.loading(LoadStage::LocalModel),
            "Loading the local model…"
        );
        assert_eq!(
            Narration::Es.loading(LoadStage::Voice),
            "Cargando el modelo de voz…"
        );
        assert_eq!(
            Narration::En.loading(LoadStage::Voice),
            "Loading the voice model…"
        );
        assert_eq!(
            Narration::Es.state(LiveState::Loading, None),
            Some("Cargando…".to_owned())
        );
        assert_eq!(
            Narration::En.state(LiveState::Loading, None),
            Some("Loading…".to_owned())
        );
    }

    #[test]
    fn passwords_are_never_echoed() {
        let snapshot = AxSnapshot {
            elements: vec![crate::driver::AxElement {
                id: 4,
                role: "AXSecureTextField".into(),
                label: "Password".into(),
                value: None,
                rect: crate::geometry::Rect::default(),
                secure: true,
                enabled: true,
                focused: true,
                selected: false,
            }],
            ..AxSnapshot::default()
        };
        let typing = Action::Type {
            text: "hunter2".into(),
            element: Some(4),
            method: crate::protocol::TypeMethod::Auto,
        };
        assert_eq!(
            Narration::Es.action(&typing, &snapshot),
            Some("Estoy escribiendo…".to_owned())
        );
        assert_eq!(Narration::for_language(Some("es-MX")), Narration::Es);
        assert_eq!(Narration::for_language(None), Narration::En);
    }

    #[test]
    fn endings_without_success_say_why() {
        assert_eq!(
            Narration::Es.lost("dale a enviar"),
            "No supe cómo: dale a enviar"
        );
        assert_eq!(
            Narration::En.failed("Photoshop is not installed"),
            "Something failed: Photoshop is not installed"
        );
        assert_eq!(
            Narration::Es.state(LiveState::Error, Some("sin red")),
            Some("Algo falló: sin red".to_owned())
        );
        assert_eq!(
            Narration::Es.action(&Action::SetVolume { percent: 30 }, &AxSnapshot::default()),
            Some("Volumen al 30 %".to_owned())
        );
    }
}
