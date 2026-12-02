pub const HOLD_THRESHOLD_MS: u64 = 280;
pub const DOUBLE_TAP_WINDOW_MS: u64 = 320;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GestureState {
    Idle,
    PendingHoldOrTap { started_at_ms: u64 },
    HoldRecording,
    AwaitingSecondTap { released_at_ms: u64 },
    LockedRecording,
    Transcribing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GestureAction {
    StartCapture,
    ConfirmHold,
    EnterLocked,
    StopAndTranscribe,
    CancelCapture,
    Noop,
}

#[derive(Debug, Clone)]
pub struct GestureMachine {
    state: GestureState,
    key_held: bool,
    hold_threshold_ms: u64,
    double_tap_window_ms: u64,
}

impl Default for GestureMachine {
    fn default() -> Self {
        Self::new(HOLD_THRESHOLD_MS, DOUBLE_TAP_WINDOW_MS)
    }
}

impl GestureMachine {
    pub const fn new(hold_threshold_ms: u64, double_tap_window_ms: u64) -> Self {
        Self {
            state: GestureState::Idle,
            key_held: false,
            hold_threshold_ms,
            double_tap_window_ms,
        }
    }

    pub const fn state(&self) -> GestureState {
        self.state
    }

    pub const fn is_capturing(&self) -> bool {
        matches!(
            self.state,
            GestureState::PendingHoldOrTap { .. }
                | GestureState::HoldRecording
                | GestureState::AwaitingSecondTap { .. }
                | GestureState::LockedRecording
        )
    }

    pub fn next_deadline_ms(&self) -> Option<u64> {
        match self.state {
            GestureState::PendingHoldOrTap { started_at_ms } => {
                Some(started_at_ms.saturating_add(self.hold_threshold_ms))
            }
            GestureState::AwaitingSecondTap { released_at_ms } => {
                Some(released_at_ms.saturating_add(self.double_tap_window_ms))
            }
            _ => None,
        }
    }

    pub fn on_key_down(&mut self, now_ms: u64) -> GestureAction {
        if self.key_held {
            return GestureAction::Noop;
        }
        self.key_held = true;

        match self.state {
            GestureState::Idle => {
                self.state = GestureState::PendingHoldOrTap {
                    started_at_ms: now_ms,
                };
                GestureAction::StartCapture
            }
            GestureState::AwaitingSecondTap { released_at_ms } => {
                if now_ms.saturating_sub(released_at_ms) <= self.double_tap_window_ms {
                    self.state = GestureState::LockedRecording;
                    GestureAction::EnterLocked
                } else {
                    self.state = GestureState::PendingHoldOrTap {
                        started_at_ms: now_ms,
                    };
                    GestureAction::StartCapture
                }
            }
            GestureState::LockedRecording => {
                self.state = GestureState::Transcribing;
                GestureAction::StopAndTranscribe
            }
            GestureState::PendingHoldOrTap { .. }
            | GestureState::HoldRecording
            | GestureState::Transcribing => GestureAction::Noop,
        }
    }

    pub fn on_key_up(&mut self, now_ms: u64) -> GestureAction {
        if !self.key_held {
            return GestureAction::Noop;
        }
        self.key_held = false;

        match self.state {
            GestureState::PendingHoldOrTap { started_at_ms } => {
                if now_ms.saturating_sub(started_at_ms) >= self.hold_threshold_ms {
                    self.state = GestureState::Transcribing;
                    GestureAction::StopAndTranscribe
                } else {
                    self.state = GestureState::AwaitingSecondTap {
                        released_at_ms: now_ms,
                    };
                    GestureAction::Noop
                }
            }
            GestureState::HoldRecording => {
                self.state = GestureState::Transcribing;
                GestureAction::StopAndTranscribe
            }
            GestureState::LockedRecording
            | GestureState::AwaitingSecondTap { .. }
            | GestureState::Idle
            | GestureState::Transcribing => GestureAction::Noop,
        }
    }

    pub fn on_escape(&mut self) -> GestureAction {
        match self.state {
            GestureState::PendingHoldOrTap { .. }
            | GestureState::HoldRecording
            | GestureState::AwaitingSecondTap { .. }
            | GestureState::LockedRecording => {
                self.state = GestureState::Idle;
                self.key_held = false;
                GestureAction::CancelCapture
            }
            GestureState::Idle | GestureState::Transcribing => GestureAction::Noop,
        }
    }

    pub fn on_tick(&mut self, now_ms: u64) -> GestureAction {
        match self.state {
            GestureState::PendingHoldOrTap { started_at_ms }
                if now_ms.saturating_sub(started_at_ms) >= self.hold_threshold_ms =>
            {
                self.state = GestureState::HoldRecording;
                GestureAction::ConfirmHold
            }
            GestureState::AwaitingSecondTap { released_at_ms }
                if now_ms.saturating_sub(released_at_ms) >= self.double_tap_window_ms =>
            {
                self.state = GestureState::Idle;
                GestureAction::CancelCapture
            }
            _ => GestureAction::Noop,
        }
    }

    pub fn on_transcription_finished(&mut self) {
        if self.state == GestureState::Transcribing {
            self.state = GestureState::Idle;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hold_to_talk_records_and_transcribes_on_release() {
        let mut gm = GestureMachine::default();
        assert_eq!(gm.on_key_down(1_000), GestureAction::StartCapture);
        assert_eq!(
            gm.state(),
            GestureState::PendingHoldOrTap {
                started_at_ms: 1_000
            }
        );

        assert_eq!(gm.on_tick(1_200), GestureAction::Noop);
        assert_eq!(gm.on_tick(1_280), GestureAction::ConfirmHold);
        assert_eq!(gm.state(), GestureState::HoldRecording);

        assert_eq!(gm.on_key_up(1_400), GestureAction::StopAndTranscribe);
        assert_eq!(gm.state(), GestureState::Transcribing);

        gm.on_transcription_finished();
        assert_eq!(gm.state(), GestureState::Idle);
    }

    #[test]
    fn hold_release_without_tick_still_transcribes() {
        let mut gm = GestureMachine::default();
        assert_eq!(gm.on_key_down(100), GestureAction::StartCapture);
        assert_eq!(gm.on_key_up(500), GestureAction::StopAndTranscribe);
        assert_eq!(gm.state(), GestureState::Transcribing);
    }

    #[test]
    fn double_tap_locks_hands_free_and_third_tap_finishes() {
        let mut gm = GestureMachine::default();
        assert_eq!(gm.on_key_down(1_000), GestureAction::StartCapture);
        assert_eq!(gm.on_key_up(1_100), GestureAction::Noop);
        assert_eq!(
            gm.state(),
            GestureState::AwaitingSecondTap {
                released_at_ms: 1_100
            }
        );

        assert_eq!(gm.on_key_down(1_200), GestureAction::EnterLocked);
        assert_eq!(gm.state(), GestureState::LockedRecording);
        assert_eq!(gm.on_key_up(1_280), GestureAction::Noop);
        assert_eq!(gm.state(), GestureState::LockedRecording);

        assert_eq!(gm.on_key_down(5_000), GestureAction::StopAndTranscribe);
        assert_eq!(gm.state(), GestureState::Transcribing);
        assert_eq!(gm.on_key_up(5_080), GestureAction::Noop);
    }

    #[test]
    fn single_brief_tap_cancels_after_double_tap_window() {
        let mut gm = GestureMachine::default();
        assert_eq!(gm.on_key_down(1_000), GestureAction::StartCapture);
        assert_eq!(gm.on_key_up(1_100), GestureAction::Noop);
        assert_eq!(gm.on_tick(1_300), GestureAction::Noop);
        assert_eq!(gm.on_tick(1_420), GestureAction::CancelCapture);
        assert_eq!(gm.state(), GestureState::Idle);
    }

    #[test]
    fn escape_cancels_hold_and_locked_recording() {
        let mut gm = GestureMachine::default();
        assert_eq!(gm.on_key_down(0), GestureAction::StartCapture);
        assert_eq!(gm.on_tick(300), GestureAction::ConfirmHold);
        assert_eq!(gm.on_escape(), GestureAction::CancelCapture);
        assert_eq!(gm.state(), GestureState::Idle);

        assert_eq!(gm.on_key_down(1_000), GestureAction::StartCapture);
        assert_eq!(gm.on_key_up(1_100), GestureAction::Noop);
        assert_eq!(gm.on_key_down(1_200), GestureAction::EnterLocked);
        assert_eq!(gm.on_key_up(1_250), GestureAction::Noop);
        assert_eq!(gm.on_escape(), GestureAction::CancelCapture);
        assert_eq!(gm.state(), GestureState::Idle);
    }

    #[test]
    fn key_repeat_events_while_held_are_ignored() {
        let mut gm = GestureMachine::default();
        assert_eq!(gm.on_key_down(100), GestureAction::StartCapture);
        assert_eq!(gm.on_key_down(150), GestureAction::Noop);
        assert_eq!(gm.on_key_down(200), GestureAction::Noop);
        assert_eq!(gm.on_tick(400), GestureAction::ConfirmHold);
        assert_eq!(gm.on_key_down(450), GestureAction::Noop);
        assert_eq!(gm.on_key_up(500), GestureAction::StopAndTranscribe);
    }

    #[test]
    fn ignores_keys_while_transcribing() {
        let mut gm = GestureMachine::default();
        gm.on_key_down(0);
        gm.on_key_up(400);
        assert_eq!(gm.state(), GestureState::Transcribing);
        assert_eq!(gm.on_key_down(500), GestureAction::Noop);
        assert_eq!(gm.on_escape(), GestureAction::Noop);
        gm.on_transcription_finished();
        assert_eq!(gm.state(), GestureState::Idle);
    }
}
