pub mod apps;
pub mod deeds;
pub mod grammar;
pub mod hands;
pub mod llama;
pub mod model;
pub mod notes;
pub mod pilot;
pub mod prompt;
pub mod screen;
pub mod sequence;
pub mod server;
pub mod sight;
pub mod thread;

use std::sync::Arc;
use std::time::Instant;

use crate::cerebras::{PlanOutcome, PlanRequest, Planner, PlannerError};
use crate::driver::AxSnapshot;
use crate::engine::STEER_MARK;
use crate::narration::Narration;
use crate::protocol::{Action, Mode};

use apps::AppCatalog;
use hands::Hands;
use model::{LocalModel, ModelError, Remembering};
use notes::Notebook;
use pilot::{End, Heard, Pilot};
use screen::Screen;

pub const MODEL_NAME: &str = "mango-live";
const STEP_LIMIT: u32 = 60;

impl From<ModelError> for PlannerError {
    fn from(error: ModelError) -> Self {
        Self::Local(error.to_string())
    }
}

pub fn spoken(goal: &str) -> (Vec<String>, &str) {
    let mut parts: Vec<&str> = goal
        .split(STEER_MARK)
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .collect();
    let said = parts.pop().unwrap_or_default();
    (parts.into_iter().map(str::to_owned).collect(), said)
}

pub struct LocalPlanner {
    pilot: Pilot,
    narration: Narration,
}

impl LocalPlanner {
    pub fn new(
        model: Arc<dyn LocalModel>,
        apps: Arc<dyn AppCatalog>,
        notes: Arc<dyn Notebook>,
        browser: Option<String>,
        narration: Narration,
    ) -> Self {
        Self {
            pilot: Pilot::new(Arc::new(Remembering::new(model)), apps, notes, browser),
            narration,
        }
    }

    pub async fn warm(&self) {
        self.pilot.prepare(&Screen::default()).await;
    }

    fn told(&self, end: End) -> String {
        match end {
            End::Done(summary) => summary,
            End::Lost(step) => self.narration.lost(&step),
            End::Failed(message) => self.narration.failed(&message),
        }
    }
}

#[async_trait::async_trait]
impl Planner for LocalPlanner {
    async fn plan(&self, request: &PlanRequest) -> Result<PlanOutcome, PlannerError> {
        let started = Instant::now();
        let mut outcome = PlanOutcome {
            model: MODEL_NAME.to_owned(),
            ..PlanOutcome::default()
        };
        if request.finalized {
            let (earlier, said) = spoken(&request.goal);
            let screen = sight::screen(&request.snapshot);
            let guide = request.mode == Mode::Guide;
            let past = thread::said_before(&request.history, &request.goal);
            let heard = Heard {
                goal: &request.goal,
                said,
                earlier: &earlier,
                past: &past,
                fresh: request.step <= 1,
                guide,
                failure: request.failure.as_deref(),
                screen: &screen,
                at: started,
            };
            let reply = self.pilot.step(&heard).await?;
            let hands = Hands {
                snapshot: &request.snapshot,
                mapper: &request.mapper,
                guide,
            };
            outcome.reply.actions = reply
                .deeds
                .iter()
                .flat_map(|deed| hands.actions(deed))
                .collect();
            if let Some(end) = reply.end {
                outcome.reply.actions.push(Action::Done {
                    summary: self.told(end),
                });
            }
            outcome.server_ms = Some(reply.usage.server_ms);
            outcome.completion_tokens = reply.usage.tokens;
            outcome.tokens_per_sec = reply.usage.tokens_per_sec;
            outcome.reasoning =
                Some(reply.usage.trace.join("; ")).filter(|trace| !trace.is_empty());
        }
        outcome.wall_ms = started.elapsed().as_secs_f64() * 1000.0;
        Ok(outcome)
    }

    fn speculative(&self) -> bool {
        false
    }

    fn step_limit(&self) -> u32 {
        STEP_LIMIT
    }

    fn reads_ahead(&self) -> bool {
        true
    }

    fn sees_pixels(&self) -> bool {
        false
    }

    async fn prepare(&self, snapshot: &AxSnapshot) {
        self.pilot.prepare(&sight::screen(snapshot)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_correction_is_heard_with_what_came_before() {
        assert_eq!(spoken("pausa la música"), (Vec::new(), "pausa la música"));
        let goal = format!("abre Spotify{STEER_MARK}no, mejor Music{STEER_MARK} y pon jazz ");
        assert_eq!(
            spoken(&goal),
            (
                vec!["abre Spotify".to_owned(), "no, mejor Music".to_owned()],
                "y pon jazz"
            )
        );
        assert_eq!(spoken("  "), (Vec::new(), ""));
    }
}
