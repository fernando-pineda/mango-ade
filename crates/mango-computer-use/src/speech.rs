use std::time::Duration;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SpeechEvent {
    Began,
    Partial { text: String },
    Final { text: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    Start { goal: String },
    Extend { goal: String },
    Interrupt { goal: Option<String> },
    Finalize { goal: String },
    Stop,
}

const VERBS: &[&str] = &[
    "abre",
    "abrir",
    "abra",
    "entra",
    "entrar",
    "entre",
    "ve",
    "ir",
    "vamos",
    "busca",
    "buscar",
    "busque",
    "haz",
    "dale",
    "clic",
    "click",
    "escribe",
    "escribir",
    "pon",
    "cierra",
    "cerrar",
    "muestra",
    "muéstrame",
    "muestrame",
    "enséñame",
    "enseñame",
    "encuentra",
    "revisa",
    "lee",
    "navega",
    "desplaza",
    "baja",
    "sube",
    "selecciona",
    "copia",
    "pega",
    "manda",
    "envía",
    "envia",
    "responde",
    "crea",
    "guarda",
    "borra",
    "elimina",
    "marca",
    "cambia",
    "activa",
    "desactiva",
    "reproduce",
    "toca",
    "pulsa",
    "presiona",
    "llévame",
    "llevame",
    "explícame",
    "explicame",
    "dime",
    "señala",
    "senala",
    "resalta",
    "filtra",
    "ordena",
    "descarga",
    "sube",
    "open",
    "go",
    "search",
    "find",
    "click",
    "type",
    "write",
    "show",
    "close",
    "scroll",
    "navigate",
    "select",
    "copy",
    "paste",
    "send",
    "reply",
    "create",
    "save",
    "delete",
    "mark",
    "play",
    "press",
    "tap",
    "take",
    "check",
    "read",
    "look",
    "explain",
    "guide",
    "highlight",
    "point",
    "launch",
    "switch",
    "move",
    "drag",
    "fill",
    "filter",
    "sort",
    "download",
    "upload",
    "visit",
    "compose",
    "draft",
];

const DEICTIC: &[&str] = &[
    "eso",
    "esto",
    "todo",
    "that",
    "this",
    "it",
    "everything",
    "please",
    "porfa",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Marker {
    Stop,
    Hold,
    Redirect,
    RedirectAfter,
}

fn marker(word: &str) -> Option<(Marker, bool)> {
    Some(match word {
        "cancela" | "cancel" | "cancelar" | "stop" | "alto" | "detente" | "olvídalo"
        | "olvidalo" => (Marker::Stop, false),
        "para" | "basta" => (Marker::Stop, true),
        "espera" | "wait" | "esperate" | "espérate" => (Marker::Hold, false),
        "no" | "nope" => (Marker::Hold, true),
        "mejor" | "actually" | "rather" => (Marker::Redirect, false),
        "instead" => (Marker::RedirectAfter, false),
        _ => return None,
    })
}

#[derive(Debug, Clone)]
struct Token<'a> {
    word: String,
    start: usize,
    end: usize,
    text: &'a str,
}

impl Token<'_> {
    fn preceded_by_break(&self) -> bool {
        self.text[..self.start]
            .trim_end()
            .ends_with([',', '.', '!', ';', '?', '…'])
    }

    fn followed_by_break(&self) -> bool {
        let rest = self.text[self.end..].trim_start();
        rest.is_empty() || rest.starts_with([',', '.', '!', ';', '?', '…'])
    }
}

fn tokens(text: &str) -> Vec<Token<'_>> {
    let mut out = Vec::new();
    let mut start = None;
    for (index, character) in text.char_indices() {
        if character.is_alphanumeric() || character == '\'' {
            start.get_or_insert(index);
        } else if let Some(begin) = start.take() {
            out.push(Token {
                word: text[begin..index].to_lowercase(),
                start: begin,
                end: index,
                text,
            });
        }
    }
    if let Some(begin) = start {
        out.push(Token {
            word: text[begin..].to_lowercase(),
            start: begin,
            end: text.len(),
            text,
        });
    }
    out
}

pub fn actionable(text: &str) -> bool {
    let words = tokens(text);
    words.len() >= 2
        && words
            .iter()
            .any(|token| VERBS.contains(&token.word.as_str()))
}

fn clean(text: &str) -> String {
    text.trim_matches(|character: char| {
        character.is_whitespace() || matches!(character, ',' | '.' | ';' | '!' | '…' | '-')
    })
    .to_owned()
}

#[derive(Debug, Clone)]
pub struct IncrementalDispatcher {
    stability: Duration,
    utterance: String,
    committed: usize,
    goal_start: usize,
    pending_since: Option<Duration>,
    active: bool,
    stopped: bool,
    engaged: bool,
}

impl IncrementalDispatcher {
    pub fn new(stability: Duration) -> Self {
        Self {
            stability,
            utterance: String::new(),
            committed: 0,
            goal_start: 0,
            pending_since: None,
            active: false,
            stopped: false,
            engaged: false,
        }
    }

    pub fn set_engaged(&mut self, engaged: bool) {
        self.engaged = engaged;
    }

    pub fn deadline(&self) -> Option<Duration> {
        self.pending_since.map(|since| since + self.stability)
    }

    pub fn goal(&self) -> String {
        clean(&self.utterance[self.goal_start.min(self.utterance.len())..])
    }

    pub fn on_partial(&mut self, text: &str, now: Duration) -> Option<Decision> {
        self.absorb(text);
        if let Some(decision) = self.correction(false) {
            return Some(decision);
        }
        if self.stopped {
            return None;
        }
        if actionable(&self.utterance[self.committed..]) {
            self.pending_since.get_or_insert(now);
            if self.stability.is_zero() {
                return self.tick(now);
            }
        }
        None
    }

    pub fn tick(&mut self, now: Duration) -> Option<Decision> {
        let deadline = self.deadline()?;
        if now < deadline {
            return None;
        }
        self.pending_since = None;
        self.committed = self.utterance.len();
        let goal = self.goal();
        if goal.is_empty() {
            return None;
        }
        Some(if self.active {
            Decision::Extend { goal }
        } else {
            self.active = true;
            Decision::Start { goal }
        })
    }

    pub fn on_final(&mut self, text: &str) -> Decision {
        self.absorb(text);
        let correction = self.correction(true);
        let goal = self.goal();
        let stopped = self.stopped;
        let engaged = self.engaged;
        *self = Self::new(self.stability);
        self.engaged = engaged;
        match correction {
            Some(Decision::Stop) => Decision::Stop,
            _ if stopped => Decision::Stop,
            Some(Decision::Interrupt { goal: None }) if goal.is_empty() => {
                Decision::Interrupt { goal: None }
            }
            _ if goal.is_empty() => Decision::Interrupt { goal: None },
            _ => Decision::Finalize { goal },
        }
    }

    fn absorb(&mut self, text: &str) {
        let common = self
            .utterance
            .char_indices()
            .zip(text.chars())
            .take_while(|((_, a), b)| a == b)
            .last()
            .map_or(0, |((index, character), _)| index + character.len_utf8());
        if common < self.committed {
            self.committed = common;
            self.pending_since = None;
        }
        self.goal_start = self.goal_start.min(common);
        self.utterance = text.to_owned();
    }

    fn correction(&mut self, finalized: bool) -> Option<Decision> {
        let segment_start = self.committed;
        let words = tokens(&self.utterance);
        let found = words
            .iter()
            .enumerate()
            .filter(|(_, token)| token.start >= segment_start)
            .find_map(|(index, token)| {
                let (kind, needs_break) = marker(&token.word)?;
                let next_is_marker = words
                    .get(index + 1)
                    .is_some_and(|next| marker(&next.word).is_some());
                let next_is_verb = words
                    .get(index + 1)
                    .is_some_and(|next| VERBS.contains(&next.word.as_str()));
                let standalone = token.followed_by_break()
                    && (finalized || !token.text[token.end..].trim().is_empty());
                let next_is_deictic = words.get(index + 1).is_some_and(|next| {
                    DEICTIC.contains(&next.word.as_str())
                        && next.followed_by_break()
                        && (finalized || !next.text[next.end..].trim().is_empty())
                });
                let interrupts_work = kind == Marker::Stop && self.engaged && index == 0;
                let after_break = token.preceded_by_break() && token.followed_by_break();
                let clause = match kind {
                    Marker::Redirect => next_is_verb,
                    Marker::RedirectAfter => true,
                    _ if needs_break => standalone || next_is_marker,
                    _ => {
                        standalone
                            || interrupts_work
                            || after_break
                            || next_is_marker
                            || next_is_deictic
                            || next_is_verb
                    }
                };
                clause.then_some((kind, token.clone()))
            })?;
        let (kind, token) = found;
        let after = clean(&self.utterance[token.end..]);
        let before = clean(&self.utterance[segment_start..token.start]);
        self.committed = self.utterance.len();
        self.pending_since = None;
        match kind {
            Marker::Stop => {
                self.stopped = true;
                self.active = false;
                Some(Decision::Stop)
            }
            Marker::RedirectAfter if actionable(&before) => {
                self.goal_start = segment_start;
                self.retarget(&before)
            }
            _ => {
                let remainder_start = token.end;
                if actionable(&after) && kind != Marker::Hold {
                    self.goal_start = remainder_start;
                    self.retarget(&after)
                } else if actionable(&after) {
                    let next = tokens(&self.utterance[remainder_start..]);
                    let skip = next
                        .iter()
                        .take_while(|token| marker(&token.word).is_some())
                        .last()
                        .map_or(remainder_start, |token| remainder_start + token.end);
                    self.goal_start = skip;
                    self.retarget(&clean(&self.utterance[skip..]))
                } else {
                    self.active = false;
                    self.goal_start = self.utterance.len();
                    Some(Decision::Interrupt { goal: None })
                }
            }
        }
    }

    fn retarget(&mut self, goal: &str) -> Option<Decision> {
        self.active = true;
        self.stopped = false;
        Some(Decision::Interrupt {
            goal: Some(goal.to_owned()),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ms(value: u64) -> Duration {
        Duration::from_millis(value)
    }

    fn dispatcher() -> IncrementalDispatcher {
        IncrementalDispatcher::new(ms(180))
    }

    #[test]
    fn actionable_prefix_starts_after_the_stability_window_while_still_speaking() {
        let mut speech = dispatcher();
        assert_eq!(speech.on_partial("entra", ms(0)), None);
        assert_eq!(speech.on_partial("entra a mi", ms(80)), None);
        assert_eq!(speech.on_partial("entra a mi correo", ms(160)), None);
        assert_eq!(speech.deadline(), Some(ms(260)));
        assert_eq!(speech.tick(ms(259)), None);
        assert_eq!(
            speech.tick(ms(260)),
            Some(Decision::Start {
                goal: "entra a mi correo".into()
            })
        );
    }

    #[test]
    fn continuing_speech_extends_the_live_goal() {
        let mut speech = dispatcher();
        speech.on_partial("entra a mi correo", ms(0));
        assert!(matches!(speech.tick(ms(200)), Some(Decision::Start { .. })));
        assert_eq!(speech.on_partial("entra a mi correo y", ms(300)), None);
        assert_eq!(
            speech.on_partial("entra a mi correo y busca las prioridades de hoy", ms(420)),
            None
        );
        assert_eq!(
            speech.tick(ms(600)),
            Some(Decision::Extend {
                goal: "entra a mi correo y busca las prioridades de hoy".into()
            })
        );
        assert_eq!(
            speech.on_final("entra a mi correo y busca las prioridades de hoy."),
            Decision::Finalize {
                goal: "entra a mi correo y busca las prioridades de hoy".into()
            }
        );
    }

    #[test]
    fn corrections_interrupt_immediately_and_redirect() {
        let mut speech = dispatcher();
        speech.on_partial("abre Gmail", ms(0));
        assert!(matches!(speech.tick(ms(200)), Some(Decision::Start { .. })));
        assert_eq!(
            speech.on_partial("abre Gmail, no, espera", ms(260)),
            Some(Decision::Interrupt { goal: None })
        );
        assert_eq!(
            speech.on_partial("abre Gmail, no, espera, mejor abre Outlook", ms(400)),
            Some(Decision::Interrupt {
                goal: Some("abre Outlook".into())
            })
        );
        assert_eq!(
            speech.on_final("abre Gmail, no, espera, mejor abre Outlook."),
            Decision::Finalize {
                goal: "abre Outlook".into()
            }
        );
    }

    #[test]
    fn stop_words_stop_and_ambiguous_words_do_not() {
        let mut speech = dispatcher();
        speech.on_partial("busca vuelos para", ms(0));
        assert_eq!(speech.on_partial("busca vuelos para Madrid", ms(80)), None);
        assert_eq!(
            speech.on_partial("busca los correos no leídos", ms(100)),
            None
        );
        let mut speech = dispatcher();
        speech.on_partial("abre Gmail", ms(0));
        speech.tick(ms(200));
        assert_eq!(
            speech.on_partial("abre Gmail. Para.", ms(300)),
            Some(Decision::Stop)
        );
        assert_eq!(speech.on_final("abre Gmail. Para."), Decision::Stop);
        let mut speech = dispatcher();
        assert_eq!(speech.on_partial("cancel", ms(0)), None);
        assert_eq!(speech.on_partial("cancel.", ms(40)), Some(Decision::Stop));
        let mut speech = dispatcher();
        assert_eq!(speech.on_partial("cancela eso", ms(0)), None);
        assert_eq!(
            speech.on_partial("cancela eso.", ms(40)),
            Some(Decision::Stop)
        );
        let mut speech = dispatcher();
        assert_eq!(speech.on_partial("cancel that order", ms(0)), None);
        let mut speech = dispatcher();
        speech.set_engaged(true);
        assert_eq!(speech.on_partial("stop", ms(0)), Some(Decision::Stop));
        let mut speech = dispatcher();
        speech.set_engaged(true);
        assert_eq!(speech.on_partial("busca el stop de autobuses", ms(0)), None);
        let mut speech = dispatcher();
        assert_eq!(speech.on_partial("cancel my 3pm meeting", ms(0)), None);
        assert_eq!(
            speech.on_final("cancel my 3pm meeting"),
            Decision::Finalize {
                goal: "cancel my 3pm meeting".into()
            }
        );
        let mut speech = dispatcher();
        assert_eq!(
            speech.on_partial("espera a que cargue la página", ms(0)),
            None
        );
    }

    #[test]
    fn english_redirect_after_and_rewrites() {
        let mut speech = dispatcher();
        speech.on_partial("open Slack", ms(0));
        speech.tick(ms(200));
        assert_eq!(
            speech.on_partial("open Slack, open Teams instead", ms(300)),
            Some(Decision::Interrupt {
                goal: Some("open Teams".into())
            })
        );
        let mut speech = dispatcher();
        speech.on_partial("open the male app", ms(0));
        assert_eq!(speech.on_partial("open the mail app", ms(100)), None);
        assert_eq!(
            speech.tick(ms(300)),
            Some(Decision::Start {
                goal: "open the mail app".into()
            })
        );
    }

    #[test]
    fn final_without_partials_finalizes_and_non_actionable_waits() {
        let mut speech = dispatcher();
        assert_eq!(speech.on_partial("hmm", ms(0)), None);
        assert_eq!(speech.deadline(), None);
        assert_eq!(
            speech.on_final("Show me how to rename a layer."),
            Decision::Finalize {
                goal: "Show me how to rename a layer".into()
            }
        );
    }
}
