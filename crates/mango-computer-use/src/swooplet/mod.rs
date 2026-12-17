pub mod actions;
pub mod answer;
pub mod apps;
pub mod model;
pub mod picture;
pub mod prompt;
pub mod screen;
pub mod server;

use std::collections::VecDeque;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Instant;

use crate::cerebras::{PlanOutcome, PlanRequest, Planner, PlannerError};
use crate::engine::latest_request;
use crate::protocol::{Action, ModelReply};

use actions::{Followup, Translator, written};
use answer::{Place, Step, parse, parse_line};
use apps::{AppCatalog, resolve, shortlist};
use model::{Generated, LocalModel, ModelError};
use picture::{Region, Screenshot};
use screen::ScreenList;

pub const MODEL_NAME: &str = "swooplet-omni-2b";
const ACT_TOKENS: u32 = 220;
const LOOK_TOKENS: u32 = 60;
const WRITE_TOKENS: u32 = 600;
const TELL_TOKENS: u32 = 400;
const APP_ROWS: usize = 24;
const STEP_BREAK: &str = " then ";
const OPENERS: &[&str] = &["open the ", "open ", "launch ", "start ", "switch to "];

impl From<ModelError> for PlannerError {
    fn from(error: ModelError) -> Self {
        Self::Local(error.to_string())
    }
}

fn unreadable(error: image::ImageError) -> PlannerError {
    PlannerError::Local(format!("the screenshot could not be read: {error}"))
}

fn keeps_its_words(line: &str) -> bool {
    let lower = line.trim_start().to_lowercase();
    lower.starts_with("type ") || lower.starts_with("write ")
}

fn split_line(line: &str) -> Vec<String> {
    let lower = line.to_lowercase();
    if keeps_its_words(line) || lower.len() != line.len() {
        return vec![line.to_owned()];
    }
    let mut parts = Vec::new();
    let mut from = 0;
    while let Some(found) = lower[from..].find(STEP_BREAK) {
        let end = from + found;
        parts.push(line[from..end].to_owned());
        from = end + STEP_BREAK.len();
        if keeps_its_words(&line[from..]) {
            break;
        }
    }
    parts.push(line[from..].to_owned());
    parts
}

pub fn steps(command: &str) -> VecDeque<String> {
    command
        .lines()
        .flat_map(split_line)
        .map(|part| {
            let part = part.trim();
            part.strip_suffix(" and")
                .unwrap_or(part)
                .trim_end_matches([',', ';', ' '])
                .to_owned()
        })
        .filter(|part| !part.is_empty())
        .collect()
}

#[derive(Debug, Default)]
struct Progress {
    goal: String,
    pending: VecDeque<String>,
}

#[derive(Debug, Default)]
struct Usage {
    tokens: u32,
    server_ms: f64,
    tokens_per_sec: Option<f64>,
    trace: Vec<String>,
}

impl Usage {
    fn add(&mut self, asked: &str, generated: &Generated) {
        self.tokens += generated.tokens;
        self.server_ms += generated.server_ms.unwrap_or(0.0);
        self.tokens_per_sec = generated.tokens_per_sec.or(self.tokens_per_sec);
        self.trace.push(format!(
            "{asked} -> {}",
            generated.text.replace('\n', " | ")
        ));
    }
}

#[derive(Debug, Default)]
struct Worked {
    actions: Vec<Action>,
    then: Vec<String>,
    answer: Option<String>,
}

pub struct SwoopletPlanner {
    model: Arc<dyn LocalModel>,
    apps: Arc<dyn AppCatalog>,
    progress: Mutex<Progress>,
}

struct Claim<'a> {
    planner: &'a SwoopletPlanner,
    goal: &'a str,
    step: Option<String>,
}

impl Claim<'_> {
    fn settle(mut self, then: Vec<String>, stop: bool) -> bool {
        self.step = None;
        let mut progress = self.planner.progress();
        if progress.goal != self.goal {
            return false;
        }
        if stop {
            progress.pending.clear();
        }
        for words in then.into_iter().rev() {
            progress.pending.push_front(words);
        }
        progress.pending.is_empty()
    }
}

impl Drop for Claim<'_> {
    fn drop(&mut self) {
        if let Some(step) = self.step.take() {
            let mut progress = self.planner.progress();
            if progress.goal == self.goal {
                progress.pending.push_front(step);
            }
        }
    }
}

impl SwoopletPlanner {
    pub fn new(model: Arc<dyn LocalModel>, apps: Arc<dyn AppCatalog>) -> Self {
        Self {
            model,
            apps,
            progress: Mutex::default(),
        }
    }

    fn progress(&self) -> std::sync::MutexGuard<'_, Progress> {
        self.progress.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn claim<'a>(&'a self, request: &'a PlanRequest) -> Claim<'a> {
        let mut progress = self.progress();
        if request.step <= 1 || progress.goal != request.goal {
            *progress = Progress {
                goal: request.goal.clone(),
                pending: steps(latest_request(&request.goal)),
            };
        }
        Claim {
            planner: self,
            goal: &request.goal,
            step: progress.pending.pop_front(),
        }
    }

    fn opened(&self, step: &str) -> Option<Action> {
        let lower = step.to_lowercase();
        if lower.len() != step.len() {
            return None;
        }
        if let Some(url) = lower.strip_prefix("open url ") {
            let url = step[step.len() - url.len()..].trim();
            return Some(Action::OpenUrl {
                url: url.to_owned(),
            });
        }
        let names = self.apps.names();
        if let Some(name) = lower.strip_prefix("open app ") {
            let name = step[step.len() - name.len()..].trim();
            return Some(Action::OpenApp {
                name: resolve(name, &names).unwrap_or_else(|| name.to_owned()),
            });
        }
        let name = OPENERS
            .iter()
            .find_map(|opener| lower.strip_prefix(opener))?;
        let name = name.strip_suffix(" app").unwrap_or(name);
        names
            .iter()
            .find(|known| known.to_lowercase() == name)
            .map(|known| Action::OpenApp {
                name: known.clone(),
            })
    }

    async fn ask(
        &self,
        usage: &mut Usage,
        asked: &str,
        prompt: &prompt::Prompt,
        max_tokens: u32,
    ) -> Result<String, PlannerError> {
        let generated = self.model.complete(prompt, max_tokens).await?;
        usage.add(asked, &generated);
        Ok(generated.text)
    }

    async fn look(
        &self,
        usage: &mut Usage,
        request: &PlanRequest,
        words: &str,
    ) -> Result<Vec<Step>, PlannerError> {
        let shot = Screenshot::decode(&request.frame).map_err(unreadable)?;
        let whole = shot.whole().map_err(unreadable)?;
        let found = parse(
            &self
                .ask(
                    usage,
                    "look",
                    &prompt::from_picture(whole, words),
                    LOOK_TOKENS,
                )
                .await?,
        );
        let Some(Step::Press(press, Place::Fraction(x, y))) = found.first().cloned() else {
            return Ok(found);
        };
        let region = Region::around(x, y);
        let close = shot.close_up(region).map_err(unreadable)?;
        let closer = parse(
            &self
                .ask(
                    usage,
                    "look closer",
                    &prompt::from_picture(close, words),
                    LOOK_TOKENS,
                )
                .await?,
        );
        let (x, y) = match closer.first() {
            Some(Step::Press(_, Place::Fraction(x, y))) => region.outward(*x, *y),
            _ => (x, y),
        };
        Ok(vec![Step::Press(press, Place::Fraction(x, y))])
    }

    async fn tell(
        &self,
        usage: &mut Usage,
        request: &PlanRequest,
        words: &str,
    ) -> Result<String, PlannerError> {
        let whole = Screenshot::decode(&request.frame)
            .and_then(|shot| shot.whole())
            .map_err(unreadable)?;
        self.ask(usage, "tell", &prompt::question(whole, words), TELL_TOKENS)
            .await
    }

    async fn work(
        &self,
        usage: &mut Usage,
        request: &PlanRequest,
        words: &str,
    ) -> Result<Worked, PlannerError> {
        let mut worked = Worked::default();
        if let Some(action) = self.opened(words) {
            worked.actions.push(action);
            return Ok(worked);
        }
        let spoken = parse_line(words);
        let list = if spoken.stands_alone() {
            ScreenList::default()
        } else {
            let names = self.apps.names();
            ScreenList::build(
                &request.snapshot,
                &shortlist(&names, words, &request.snapshot.app, APP_ROWS),
            )
        };
        let translator = Translator {
            list: &list,
            snapshot: &request.snapshot,
            mapper: &request.mapper,
            mode: request.mode,
        };
        let mut queue: VecDeque<Step> = if spoken.stands_alone() {
            VecDeque::from([spoken])
        } else {
            parse(
                &self
                    .ask(
                        usage,
                        words,
                        &prompt::from_list(&list.text, words),
                        ACT_TOKENS,
                    )
                    .await?,
            )
            .into()
        };
        let mut looked = false;
        while let Some(step) = queue.pop_front() {
            let translated = translator.translate(&step);
            worked.actions.extend(translated.actions);
            worked.then.extend(translated.then);
            match translated.followup {
                Some(Followup::Write) => {
                    let text = self
                        .ask(usage, "write", &prompt::writer(words), WRITE_TOKENS)
                        .await?;
                    if !text.is_empty() {
                        worked.actions.push(written(&text));
                    }
                }
                Some(Followup::Tell) => {
                    worked.answer = Some(self.tell(usage, request, words).await?);
                }
                Some(Followup::Look) if !looked => {
                    looked = true;
                    queue.extend(self.look(usage, request, words).await?);
                }
                Some(Followup::Look) | None => {}
            }
        }
        Ok(worked)
    }
}

#[async_trait::async_trait]
impl Planner for SwoopletPlanner {
    async fn plan(&self, request: &PlanRequest) -> Result<PlanOutcome, PlannerError> {
        let started = Instant::now();
        let mut usage = Usage::default();
        let mut reply = ModelReply::default();
        if request.finalized {
            let claim = self.claim(request);
            match claim.step.clone() {
                None => reply.actions.push(Action::Done {
                    summary: String::new(),
                }),
                Some(words) => {
                    let worked = self.work(&mut usage, request, &words).await?;
                    let stuck = worked.actions.is_empty()
                        && worked.then.is_empty()
                        && worked.answer.is_none();
                    let answer = if stuck {
                        Some(format!("I could not do: {words}"))
                    } else {
                        worked.answer
                    };
                    reply.actions = worked.actions;
                    if claim.settle(worked.then, answer.is_some()) {
                        reply.actions.push(Action::Done {
                            summary: answer.unwrap_or_default(),
                        });
                    }
                }
            }
        }
        Ok(PlanOutcome {
            reply,
            model: MODEL_NAME.to_owned(),
            server_ms: Some(usage.server_ms),
            wall_ms: started.elapsed().as_secs_f64() * 1000.0,
            completion_tokens: usage.tokens,
            tokens_per_sec: usage.tokens_per_sec,
            reasoning: Some(usage.trace.join("; ")).filter(|trace| !trace.is_empty()),
        })
    }

    fn speculative(&self) -> bool {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requests_split_into_steps_and_dictation_stays_whole() {
        assert_eq!(
            steps(
                "open app WhatsApp\nclick Birdie\ntype hola, luego nos vemos then bye\nkey enter"
            ),
            [
                "open app WhatsApp",
                "click Birdie",
                "type hola, luego nos vemos then bye",
                "key enter"
            ]
        );
        assert_eq!(
            steps("open the calculator, then press 7, and then press times then type 8 then 9"),
            [
                "open the calculator",
                "press 7",
                "press times",
                "type 8 then 9"
            ]
        );
        assert_eq!(steps("  \n scroll down \n"), ["scroll down"]);
        assert!(steps("").is_empty());
    }
}
