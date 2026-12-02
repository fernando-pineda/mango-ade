use std::fs;
use std::io;
use std::time::Duration;

use mango_protocol::session::{AgentState, ReportedStatus};
use rustix::process::Pid;
use serde::{Deserialize, Serialize};
use tokio::time::Instant;

use crate::activity::Activity;
use crate::dir::{SessionDir, replace_file};
use crate::program_status::ProgramState;

const REPORTER_CHECK: Duration = Duration::from_secs(1);
const PROMPT_IDLE: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) enum DetectedState {
    Working,
    Waiting,
    Done,
    Idle,
}

impl DetectedState {
    fn name(self) -> &'static str {
        match self {
            Self::Working => "working",
            Self::Waiting => "waiting",
            Self::Done => "done",
            Self::Idle => "idle",
        }
    }

    fn parse(word: &str) -> Option<Self> {
        match word {
            "working" => Some(Self::Working),
            "waiting" => Some(Self::Waiting),
            "done" => Some(Self::Done),
            "idle" => Some(Self::Idle),
            _ => None,
        }
    }

    fn agent_state(self) -> Option<AgentState> {
        match self {
            Self::Working => Some(AgentState::Working),
            Self::Waiting => Some(AgentState::Waiting),
            Self::Done => Some(AgentState::Done),
            Self::Idle => None,
        }
    }
}

impl From<ProgramState> for DetectedState {
    fn from(state: ProgramState) -> Self {
        match state {
            ProgramState::Working => Self::Working,
            ProgramState::Blocked | ProgramState::Error => Self::Waiting,
            ProgramState::Done => Self::Done,
            ProgramState::Idle => Self::Idle,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Detected {
    pub state: DetectedState,
    pub active_since_ms: u64,
    pub rest_since_ms: u64,
}

impl Detected {
    fn started(now_ms: u64) -> Self {
        Self {
            state: DetectedState::Idle,
            active_since_ms: now_ms,
            rest_since_ms: now_ms,
        }
    }

    fn moved_to(self, state: DetectedState, now_ms: u64) -> Self {
        let was_active = self.state == DetectedState::Working;
        let is_active = state == DetectedState::Working;
        Self {
            state,
            active_since_ms: if is_active && !was_active {
                now_ms
            } else {
                self.active_since_ms
            },
            rest_since_ms: if (was_active && !is_active)
                || (state == DetectedState::Waiting && self.state != DetectedState::Waiting)
            {
                now_ms
            } else {
                self.rest_since_ms
            },
        }
    }
}

pub(crate) struct Detector {
    activity: Activity,
    record: Option<ProgramState>,
    reporter: Option<Option<Pid>>,
    reporter_checked: Instant,
    prompt_check_at: Option<Instant>,
    prompt_blocked: bool,
    detected: Detected,
}

impl Detector {
    pub(crate) fn start(now: Instant, now_ms: u64) -> Self {
        Self {
            activity: Activity::default(),
            record: None,
            reporter: None,
            reporter_checked: now,
            prompt_check_at: None,
            prompt_blocked: false,
            detected: Detected::started(now_ms),
        }
    }

    pub(crate) fn detected(&self) -> Detected {
        self.detected
    }

    pub(crate) fn client(&mut self, now: Instant) {
        self.activity.client(now);
        self.prompt_blocked = false;
        self.prompt_check_at = None;
    }

    pub(crate) fn output(&mut self, now: Instant) {
        self.activity.output(now);
        if self.activity.is_working() {
            self.prompt_blocked = false;
        }
        if !self.prompt_blocked {
            self.prompt_check_at = Some(now + PROMPT_IDLE);
        }
    }

    pub(crate) fn report(
        &mut self,
        record: Option<ProgramState>,
        now: Instant,
        foreground: Option<Pid>,
    ) {
        self.record = record;
        self.reporter = Some(foreground);
        self.reporter_checked = now;
    }

    pub(crate) fn prompt(&mut self) {
        self.prompt_blocked = false;
        if matches!(
            self.record,
            Some(ProgramState::Working | ProgramState::Blocked)
        ) {
            self.record = None;
        }
    }

    pub(crate) fn deadline(&self) -> Option<Instant> {
        let check = self
            .reporter
            .map(|_| self.reporter_checked + REPORTER_CHECK);
        [self.activity.deadline(), check, self.prompt_check_at]
            .into_iter()
            .flatten()
            .min()
    }

    pub(crate) fn tick(
        &mut self,
        now: Instant,
        foreground: impl FnOnce() -> Option<Pid>,
        screen_tail: impl FnOnce() -> String,
    ) {
        self.activity.expire(now);
        if self.reporter.is_some() && now >= self.reporter_checked + REPORTER_CHECK {
            self.reporter_checked = now;
            if self.reporter != Some(foreground()) {
                self.reporter = None;
                self.record = None;
            }
        }
        if self.prompt_check_at.is_some_and(|at| now >= at) {
            self.prompt_check_at = None;
            self.prompt_blocked = crate::prompt_gate::detect(&screen_tail()).is_some();
        }
    }

    pub(crate) fn refresh(&mut self, now_ms: u64) -> Option<Detected> {
        let state = match (self.reporter, self.record) {
            (Some(_), Some(ProgramState::Blocked | ProgramState::Error)) => DetectedState::Waiting,
            (Some(_), Some(ProgramState::Done)) => DetectedState::Done,
            (Some(_), _) if self.prompt_blocked => DetectedState::Waiting,
            (Some(_), Some(record)) => record.into(),
            (Some(_), None) => DetectedState::Idle,
            (None, _) if self.prompt_blocked => DetectedState::Waiting,
            (None, _) if self.activity.is_working() => DetectedState::Working,
            (None, _) => DetectedState::Idle,
        };
        if state == self.detected.state {
            return None;
        }
        self.detected = self.detected.moved_to(state, now_ms);
        Some(self.detected)
    }
}

pub(crate) fn write_detected(dir: &SessionDir, detected: Detected) -> io::Result<()> {
    let line = format!(
        "{} {} {}\n",
        detected.state.name(),
        detected.active_since_ms,
        detected.rest_since_ms
    );
    replace_file(&dir.state(), line.as_bytes())
}

pub(crate) fn read_detected(dir: &SessionDir) -> Option<Detected> {
    let path = dir.state();
    let line = match fs::read_to_string(&path) {
        Ok(line) => line,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return None,
        Err(error) => {
            eprintln!("cannot read {}: {error}", path.display());
            return None;
        }
    };
    let detected = parse_detected(&line);
    if detected.is_none() {
        eprintln!("{} is malformed: {line:?}", path.display());
    }
    detected
}

fn parse_detected(line: &str) -> Option<Detected> {
    let mut words = line.split_whitespace();
    let detected = Detected {
        state: DetectedState::parse(words.next()?)?,
        active_since_ms: words.next()?.parse().ok()?,
        rest_since_ms: words.next()?.parse().ok()?,
    };
    words.next().is_none().then_some(detected)
}

pub(crate) fn combined(
    status: Option<&ReportedStatus>,
    status_at_ms: u64,
    detected: Option<Detected>,
) -> Option<ReportedStatus> {
    let Some(detected) = detected else {
        return status.cloned();
    };
    let fresh = status.filter(|status| {
        let next_period = if status.state == AgentState::Working {
            detected.rest_since_ms
        } else {
            detected.active_since_ms
        };
        next_period <= status_at_ms
    });
    match fresh {
        Some(status) => Some(status.clone()),
        None => detected
            .state
            .agent_state()
            .map(|state| ReportedStatus { state, text: None }),
    }
}

#[cfg(test)]
mod tests {
    use mango_protocol::session::{AgentState, ReportedStatus};

    use super::{Detected, DetectedState, combined};

    fn status(state: AgentState) -> ReportedStatus {
        ReportedStatus {
            state,
            text: Some("note".to_owned()),
        }
    }

    fn detected(
        state: DetectedState,
        active_since_ms: u64,
        rest_since_ms: u64,
    ) -> Option<Detected> {
        Some(Detected {
            state,
            active_since_ms,
            rest_since_ms,
        })
    }

    #[test]
    fn a_report_holds_until_a_period_of_the_other_class_starts() {
        let waiting = status(AgentState::Waiting);
        let working = status(AgentState::Working);
        let quiet_after_report = detected(DetectedState::Idle, 50, 90);
        assert_eq!(
            combined(Some(&waiting), 100, quiet_after_report),
            Some(waiting.clone())
        );
        let active_again = detected(DetectedState::Working, 120, 90);
        assert_eq!(
            combined(Some(&waiting), 100, active_again),
            Some(ReportedStatus {
                state: AgentState::Working,
                text: None
            })
        );
        let quiet_again = detected(DetectedState::Idle, 120, 150);
        assert_eq!(combined(Some(&waiting), 100, quiet_again), None);
        assert_eq!(
            combined(Some(&working), 100, active_again),
            Some(working.clone())
        );
        assert_eq!(combined(Some(&working), 100, quiet_again), None);
    }

    #[test]
    fn a_relaunched_holder_expires_every_earlier_report() {
        let relaunched = Some(Detected::started(200));
        assert_eq!(
            combined(Some(&status(AgentState::Done)), 100, relaunched),
            None
        );
        assert_eq!(
            combined(Some(&status(AgentState::Working)), 100, relaunched),
            None
        );
    }

    #[test]
    fn without_a_state_file_the_report_stands() {
        let done = status(AgentState::Done);
        assert_eq!(combined(Some(&done), 100, None), Some(done.clone()));
    }

    #[test]
    fn detector_enters_waiting_on_idle_permission_prompt_and_clears_on_client_input() {
        use std::time::Duration;
        use tokio::time::Instant;

        use super::{Detector, PROMPT_IDLE};

        let start = Instant::now();
        let mut detector = Detector::start(start, 1000);
        detector.output(start + Duration::from_millis(100));
        assert_eq!(detector.refresh(1100), None);

        let check_at = detector.deadline().expect("prompt check deadline");
        assert_eq!(check_at, start + Duration::from_millis(100) + PROMPT_IDLE);

        detector.tick(
            check_at,
            || None,
            || "Tool: bash\nAllow running `rm -rf build`? (y/n)".to_owned(),
        );
        let waiting = detector
            .refresh(4100)
            .expect("should transition to waiting on idle permission prompt");
        assert_eq!(waiting.state, DetectedState::Waiting);
        assert_eq!(waiting.rest_since_ms, 4100);

        let working_report = status(AgentState::Working);
        assert_eq!(
            combined(Some(&working_report), 2000, Some(waiting)),
            Some(ReportedStatus {
                state: AgentState::Waiting,
                text: None,
            })
        );

        detector.client(check_at + Duration::from_millis(200));
        let cleared = detector
            .refresh(4300)
            .expect("client input should clear prompt waiting");
        assert_eq!(cleared.state, DetectedState::Idle);
    }
}
