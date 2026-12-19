use crate::driver::AxSnapshot;
use crate::frame::Frame;
use crate::geometry::Mapper;
use crate::protocol::{Mode, ModelReply};

pub const STEP_LIMIT: u32 = 12;

#[derive(Debug, Clone)]
pub struct PlanRequest {
    pub goal: String,
    pub finalized: bool,
    pub mode: Mode,
    pub frame: Option<Frame>,
    pub snapshot: AxSnapshot,
    pub mapper: Mapper,
    pub history: Vec<String>,
    pub previous: Vec<Frame>,
    pub instructions: String,
    pub escalate: bool,
    pub images: bool,
    pub step: u32,
    pub failure: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct PlanOutcome {
    pub reply: ModelReply,
    pub model: String,
    pub server_ms: Option<f64>,
    pub wall_ms: f64,
    pub completion_tokens: u32,
    pub tokens_per_sec: Option<f64>,
    pub reasoning: Option<String>,
}

#[derive(Debug, Clone, thiserror::Error, PartialEq, Eq)]
pub enum PlannerError {
    #[error("{0}")]
    Local(String),
}

#[async_trait::async_trait]
pub trait Planner: Send + Sync + 'static {
    async fn plan(&self, request: &PlanRequest) -> Result<PlanOutcome, PlannerError>;

    fn speculative(&self) -> bool {
        true
    }

    fn step_limit(&self) -> u32 {
        STEP_LIMIT
    }

    fn reads_ahead(&self) -> bool {
        false
    }

    fn sees_pixels(&self) -> bool {
        true
    }

    async fn prepare(&self, snapshot: &AxSnapshot) {
        let _ = snapshot;
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct EscalationPolicy {
    pub adaptive: bool,
    unchanged: u8,
    escalated: bool,
}

impl EscalationPolicy {
    pub fn new(adaptive: bool) -> Self {
        Self {
            adaptive,
            unchanged: 0,
            escalated: false,
        }
    }

    pub fn next_turn(&mut self, frame_changed: bool, errored: bool) -> bool {
        if !self.adaptive {
            return false;
        }
        if self.escalated {
            self.escalated = false;
            self.unchanged = 0;
            return false;
        }
        self.unchanged = if frame_changed {
            0
        } else {
            self.unchanged.saturating_add(1)
        };
        if errored || self.unchanged >= 2 {
            self.escalated = true;
            self.unchanged = 0;
            return true;
        }
        false
    }

    pub fn reset(&mut self) {
        self.unchanged = 0;
        self.escalated = false;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escalation_lasts_one_turn_after_a_stall_or_error() {
        let mut policy = EscalationPolicy::new(true);
        assert!(!policy.next_turn(true, false));
        assert!(!policy.next_turn(false, false));
        assert!(policy.next_turn(false, false));
        assert!(!policy.next_turn(false, false));
        assert!(!policy.next_turn(true, false));
        assert!(policy.next_turn(true, true));
        assert!(!policy.next_turn(true, false));
        let mut off = EscalationPolicy::new(false);
        assert!(!off.next_turn(false, true));
    }
}
