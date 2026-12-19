use std::sync::Arc;

use crate::driver::{DesktopDriver, OverlayCommand};
use crate::engine::{EventSink, LiveEvent, LiveState};
use crate::narration::Narration;
use crate::protocol::Mode;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoadStage {
    LocalModel,
    Voice,
}

#[derive(Clone)]
pub struct Startup {
    driver: Arc<dyn DesktopDriver>,
    sink: EventSink,
    language: Narration,
    overlay: bool,
}

impl Startup {
    pub fn new(
        driver: Arc<dyn DesktopDriver>,
        sink: EventSink,
        language: Narration,
        overlay: bool,
    ) -> Self {
        Self {
            driver,
            sink,
            language,
            overlay,
        }
    }

    pub async fn loading(&self, stage: LoadStage) {
        let text = self.language.loading(stage);
        if self.overlay {
            let _ = self
                .driver
                .overlay(&OverlayCommand::Hud {
                    state: text.clone(),
                    detail: None,
                })
                .await;
        }
        self.emit(LiveState::Loading, text);
    }

    pub fn failed(&self, message: &str) {
        self.emit(LiveState::Error, self.language.failed(message));
    }

    fn emit(&self, state: LiveState, detail: String) {
        (self.sink)(LiveEvent::State {
            state,
            goal: None,
            mode: Mode::default(),
            finalized: false,
            detail: Some(detail),
        });
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;
    use crate::mock::MockDriver;

    fn startup(overlay: bool) -> (Startup, MockDriver, Arc<Mutex<Vec<LiveEvent>>>) {
        let driver = MockDriver::default();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let sink: EventSink = {
            let seen = seen.clone();
            Arc::new(move |event| seen.lock().unwrap().push(event))
        };
        (
            Startup::new(Arc::new(driver.clone()), sink, Narration::Es, overlay),
            driver,
            seen,
        )
    }

    fn details(seen: &Mutex<Vec<LiveEvent>>) -> Vec<(LiveState, Option<String>)> {
        seen.lock()
            .unwrap()
            .iter()
            .filter_map(|event| match event {
                LiveEvent::State { state, detail, .. } => Some((*state, detail.clone())),
                _ => None,
            })
            .collect()
    }

    #[tokio::test]
    async fn each_stage_is_shown_on_the_pill_and_reported_in_order() {
        let (startup, driver, seen) = startup(true);
        startup.loading(LoadStage::LocalModel).await;
        startup.loading(LoadStage::Voice).await;
        assert_eq!(
            details(&seen),
            [
                (
                    LiveState::Loading,
                    Some("Cargando el modelo local…".to_owned())
                ),
                (
                    LiveState::Loading,
                    Some("Cargando el modelo de voz…".to_owned())
                ),
            ]
        );
        let pill: Vec<String> = driver
            .overlays()
            .into_iter()
            .filter_map(|command| match command {
                OverlayCommand::Hud { state, .. } => Some(state),
                _ => None,
            })
            .collect();
        assert_eq!(
            pill,
            ["Cargando el modelo local…", "Cargando el modelo de voz…"]
        );
    }

    #[tokio::test]
    async fn the_pill_stays_untouched_when_the_overlay_is_off() {
        let (startup, driver, seen) = startup(false);
        startup.loading(LoadStage::Voice).await;
        assert!(driver.overlays().is_empty());
        assert_eq!(details(&seen).len(), 1);
    }

    #[tokio::test]
    async fn a_failure_is_reported_with_its_reason() {
        let (startup, _, seen) = startup(true);
        startup.failed("the local model took too long to load");
        assert_eq!(
            details(&seen),
            [(
                LiveState::Error,
                Some("Algo falló: the local model took too long to load".to_owned())
            )]
        );
    }
}
