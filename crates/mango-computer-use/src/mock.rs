use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use tokio::sync::broadcast;

use crate::driver::{
    AxSnapshot, DesktopDriver, DriverError, DriverEvent, ExecAction, OverlayCommand,
    PermissionKind, Permissions,
};
use crate::frame::{Frame, TileHash};
use crate::geometry::DisplayGeometry;
use crate::voice::{VoiceModelStatus, VoiceSettings};

#[derive(Debug, Default)]
struct MockState {
    frame_seq: u64,
    frames: usize,
    executed: Vec<ExecAction>,
    overlays: Vec<OverlayCommand>,
    snapshot: AxSnapshot,
    agent_active: bool,
    listening: bool,
    spoken: Vec<String>,
    fail_next: Option<String>,
    frozen: bool,
}

#[derive(Debug, Clone)]
pub struct MockDriver {
    state: Arc<Mutex<MockState>>,
    events: broadcast::Sender<DriverEvent>,
    display: DisplayGeometry,
    exec_delay: Duration,
}

impl Default for MockDriver {
    fn default() -> Self {
        Self::new(DisplayGeometry::default(), Duration::from_millis(5))
    }
}

impl MockDriver {
    pub fn new(display: DisplayGeometry, exec_delay: Duration) -> Self {
        Self {
            state: Arc::default(),
            events: broadcast::channel(64).0,
            display,
            exec_delay,
        }
    }

    fn with<T>(&self, apply: impl FnOnce(&mut MockState) -> T) -> T {
        apply(&mut self.state.lock().unwrap_or_else(PoisonError::into_inner))
    }

    pub fn set_snapshot(&self, snapshot: AxSnapshot) {
        self.with(|state| state.snapshot = snapshot);
    }

    pub fn frames(&self) -> usize {
        self.with(|state| state.frames)
    }

    pub fn executed(&self) -> Vec<ExecAction> {
        self.with(|state| state.executed.clone())
    }

    pub fn overlays(&self) -> Vec<OverlayCommand> {
        self.with(|state| state.overlays.clone())
    }

    pub fn spoken(&self) -> Vec<String> {
        self.with(|state| state.spoken.clone())
    }

    pub fn agent_active(&self) -> bool {
        self.with(|state| state.agent_active)
    }

    pub fn listening(&self) -> bool {
        self.with(|state| state.listening)
    }

    pub fn fail_next(&self, message: &str) {
        self.with(|state| state.fail_next = Some(message.to_owned()));
    }

    pub fn freeze_screen(&self) {
        self.with(|state| state.frozen = true);
    }

    pub fn emit(&self, event: DriverEvent) {
        let _ = self.events.send(event);
    }

    fn shade(seq: u64) -> [u8; 3] {
        let level = u8::try_from((seq * 37) % 200).unwrap_or(0) + 20;
        [level, 255 - level, level / 2]
    }

    fn picture(seq: u64) -> Frame {
        Frame::solid(seq, 64, 36, Self::shade(seq))
    }
}

#[async_trait::async_trait]
impl DesktopDriver for MockDriver {
    fn name(&self) -> &'static str {
        "mock"
    }

    fn subscribe(&self) -> broadcast::Receiver<DriverEvent> {
        self.events.subscribe()
    }

    async fn frame(&self) -> Result<Frame, DriverError> {
        Ok(self.with(|state| {
            state.frames += 1;
            Self::picture(state.frame_seq)
        }))
    }

    async fn tiles(&self) -> Result<TileHash, DriverError> {
        Ok(self.with(|state| Self::picture(state.frame_seq)).hash())
    }

    async fn display(&self) -> Result<DisplayGeometry, DriverError> {
        Ok(self.display)
    }

    async fn accessibility(&self) -> Result<AxSnapshot, DriverError> {
        Ok(self.with(|state| state.snapshot.clone()))
    }

    async fn execute(&self, action: &ExecAction) -> Result<(), DriverError> {
        tokio::time::sleep(self.exec_delay).await;
        self.with(|state| {
            if let Some(message) = state.fail_next.take() {
                return Err(DriverError::Failed(message));
            }
            state.executed.push(action.clone());
            if !state.frozen {
                state.frame_seq += 1;
            }
            Ok(())
        })
    }

    async fn overlay(&self, command: &OverlayCommand) -> Result<(), DriverError> {
        self.with(|state| state.overlays.push(command.clone()));
        Ok(())
    }

    async fn set_agent_active(&self, active: bool) -> Result<(), DriverError> {
        self.with(|state| state.agent_active = active);
        Ok(())
    }

    async fn permissions(&self) -> Permissions {
        Permissions::not_required()
    }

    async fn request_permission(&self, _kind: PermissionKind) -> Result<(), DriverError> {
        Ok(())
    }

    async fn open_permission_settings(&self, _kind: PermissionKind) -> Result<(), DriverError> {
        Ok(())
    }

    async fn listen(&self, on: bool, _settings: VoiceSettings) -> Result<(), DriverError> {
        self.with(|state| state.listening = on);
        Ok(())
    }

    async fn speak(&self, text: &str) -> Result<(), DriverError> {
        self.with(|state| state.spoken.push(text.to_owned()));
        Ok(())
    }

    async fn voice_models(&self) -> Vec<VoiceModelStatus> {
        crate::voice::unavailable_everywhere("The test driver has no microphone")
    }
}
