use std::collections::VecDeque;
use std::time::Duration;

use tokio::time::Instant;

const DENSE_GAP: Duration = Duration::from_millis(700);
const WORKING_WINDOW: Duration = Duration::from_secs(2);
const WORKING_CHUNKS: usize = 5;
const QUIET_AFTER: Duration = Duration::from_secs(5);
const ECHO_WINDOW: Duration = Duration::from_millis(200);
const CLIENT_ECHO_MS: u64 = 1_000;

pub(crate) fn is_client_echo(client_ms: u64, now_ms: u64) -> bool {
    client_ms != 0 && now_ms.saturating_sub(client_ms) < CLIENT_ECHO_MS
}

#[derive(Default)]
pub(crate) struct Activity {
    last_client: Option<Instant>,
    last_output: Option<Instant>,
    dense: VecDeque<Instant>,
    working: bool,
}

impl Activity {
    pub(crate) fn is_working(&self) -> bool {
        self.working
    }

    pub(crate) fn client(&mut self, now: Instant) {
        self.last_client = Some(now);
    }

    pub(crate) fn output(&mut self, now: Instant) {
        if self
            .last_client
            .is_some_and(|client| now.duration_since(client) < ECHO_WINDOW)
        {
            return;
        }
        let dense = self
            .last_output
            .is_some_and(|last| now.duration_since(last) < DENSE_GAP);
        self.last_output = Some(now);
        if !dense {
            return;
        }
        if self.dense.len() == WORKING_CHUNKS {
            self.dense.pop_front();
        }
        self.dense.push_back(now);
        self.working |= self.dense.len() == WORKING_CHUNKS
            && self
                .dense
                .front()
                .is_some_and(|&first| now.duration_since(first) <= WORKING_WINDOW);
    }

    pub(crate) fn deadline(&self) -> Option<Instant> {
        self.working
            .then(|| self.dense.back().map(|&last| last + QUIET_AFTER))
            .flatten()
    }

    pub(crate) fn expire(&mut self, now: Instant) {
        if self.deadline().is_some_and(|deadline| now >= deadline) {
            self.working = false;
            self.dense.clear();
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use tokio::time::Instant;

    use super::{Activity, CLIENT_ECHO_MS, QUIET_AFTER, is_client_echo};

    const CAPTURED_STARTUP_MS: &[u64] = &[
        1474, 2922, 2933, 3282, 4206, 4206, 6687, 6872, 7240, 7651, 8439, 8556, 10028, 10221,
    ];
    const CAPTURED_INPUT_MS: &[u64] = &[10022, 11026];
    const CAPTURED_TURN_MS: &[u64] = &[
        11745, 11765, 12050, 12843, 13014, 13080, 13153, 13211, 13374, 13783, 13843, 13933, 14012,
        14565, 14612, 14686, 14807, 14888, 14953, 15016, 15127, 15361, 15474, 15534, 15590, 15690,
        15767, 15828, 15946, 15962, 16032, 16118, 16124,
    ];

    struct Feed {
        start: Instant,
        activity: Activity,
    }

    impl Feed {
        fn new() -> Self {
            Self {
                start: Instant::now(),
                activity: Activity::default(),
            }
        }

        fn at(&self, ms: u64) -> Instant {
            self.start + Duration::from_millis(ms)
        }

        fn output(&mut self, ms: u64) -> bool {
            let now = self.at(ms);
            self.activity.expire(now);
            self.activity.output(now);
            self.activity.is_working()
        }

        fn client(&mut self, ms: u64) {
            let now = self.at(ms);
            self.activity.client(now);
        }

        fn every(&mut self, from: u64, to: u64, step: u64) -> Vec<bool> {
            (from..to)
                .step_by(usize::try_from(step).unwrap())
                .map(|ms| self.output(ms))
                .collect()
        }

        fn working_at(&mut self, ms: u64) -> bool {
            self.activity.expire(self.at(ms));
            self.activity.is_working()
        }
    }

    #[test]
    fn dense_output_enters_working_and_quiet_leaves_it() {
        let mut feed = Feed::new();
        let working = feed.every(0, 1000, 100);
        assert_eq!(working.iter().position(|&working| working), Some(5));
        let deadline = feed.activity.deadline().unwrap();
        assert_eq!(deadline, feed.at(900) + QUIET_AFTER);
        assert!(feed.working_at(5899));
        assert!(!feed.working_at(5900));
        assert_eq!(feed.activity.deadline(), None);
    }

    #[test]
    fn a_spinner_stays_working_without_flapping() {
        let mut feed = Feed::new();
        let working = feed.every(0, 60_000, 100);
        assert!(working[5..].iter().all(|&working| working));
    }

    #[test]
    fn a_clock_never_enters_working() {
        let mut feed = Feed::new();
        assert!(feed.every(0, 60_000, 1000).iter().all(|&working| !working));
    }

    #[test]
    fn a_clock_after_a_burst_does_not_hold_working() {
        let mut feed = Feed::new();
        feed.every(0, 3000, 100);
        let clock = feed.every(3500, 20_500, 1000);
        let first_idle = clock.iter().position(|&working| !working).unwrap();
        assert!(clock[first_idle..].iter().all(|&working| !working));
        assert!(3500 + 1000 * u64::try_from(first_idle).unwrap() <= 2900 + 6000);
    }

    #[test]
    fn echo_after_typing_and_repaint_after_resize_do_not_count() {
        let mut feed = Feed::new();
        for step in 0..20 {
            feed.client(step * 100);
            feed.output(step * 100 + 50);
        }
        assert!(!feed.activity.is_working());
    }

    #[test]
    fn output_right_after_a_client_request_is_an_echo_and_later_output_is_not() {
        assert!(is_client_echo(10_000, 10_000));
        assert!(is_client_echo(10_000, 10_000 + CLIENT_ECHO_MS - 1));
        assert!(!is_client_echo(10_000, 10_000 + CLIENT_ECHO_MS));
        assert!(!is_client_echo(0, 1));
    }

    #[test]
    fn a_captured_agent_startup_stays_idle_and_its_turn_reads_working() {
        let mut feed = Feed::new();
        let mut moments: Vec<(u64, bool)> = CAPTURED_STARTUP_MS
            .iter()
            .chain(CAPTURED_TURN_MS)
            .map(|&ms| (ms, false))
            .chain(CAPTURED_INPUT_MS.iter().map(|&ms| (ms, true)))
            .collect();
        moments.sort_unstable();
        let mut entered = None;
        for (ms, client) in moments {
            if client {
                feed.client(ms);
            } else if feed.output(ms) && entered.is_none() {
                entered = Some(ms);
            }
        }
        assert!(
            entered.is_some_and(|ms| ms > CAPTURED_INPUT_MS[1]),
            "{entered:?}"
        );
    }
}
