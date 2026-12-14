use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use mango_computer_use::cerebras::{CerebrasClient, CerebrasConfig};
use mango_computer_use::driver::{
    AxElement, AxSnapshot, DesktopDriver, DriverError, DriverEvent, ExecAction, OverlayCommand,
    PermissionKind, Permissions,
};
use mango_computer_use::geometry::{DisplayGeometry, Point, Rect};
use mango_computer_use::{
    EngineConfig, Frame, LiveCommand, LiveEngine, LiveEvent, LiveState, Mode,
};
use tokio::sync::{broadcast, mpsc};

const BUTTONS: [(&str, [u8; 3], f64); 3] = [
    ("Cancel", [37, 99, 235], 100.0),
    ("Save", [22, 163, 74], 520.0),
    ("Delete", [220, 38, 38], 940.0),
];

fn synthetic_ui() -> (Frame, AxSnapshot) {
    let (width, height) = (1280u32, 720u32);
    let mut rgb = vec![243u8; (width * height * 3) as usize];
    for (_, color, left) in BUTTONS {
        for y in 300..380u32 {
            for x in left as u32..left as u32 + 240 {
                let offset = ((y * width + x) * 3) as usize;
                rgb[offset..offset + 3].copy_from_slice(&color);
            }
        }
    }
    let frame = Frame::from_rgb(1, width, height, &rgb).unwrap();
    let elements = BUTTONS
        .iter()
        .enumerate()
        .map(|(index, (label, _, left))| AxElement {
            id: u32::try_from(index).unwrap() + 11,
            role: "AXButton".into(),
            label: (*label).into(),
            value: None,
            rect: Rect {
                x: *left,
                y: 300.0,
                w: 240.0,
                h: 80.0,
            },
            secure: false,
            enabled: true,
            focused: false,
        })
        .collect();
    (
        frame,
        AxSnapshot {
            token: "s1".into(),
            window_id: None,
            app: "Document settings".into(),
            elements,
        },
    )
}

struct Static {
    frame: Frame,
    snapshot: AxSnapshot,
    executed: Mutex<Vec<ExecAction>>,
    events: broadcast::Sender<DriverEvent>,
}

#[async_trait::async_trait]
impl DesktopDriver for Static {
    fn name(&self) -> &'static str {
        "static"
    }
    fn subscribe(&self) -> broadcast::Receiver<DriverEvent> {
        self.events.subscribe()
    }
    async fn frame(&self) -> Result<Frame, DriverError> {
        Ok(self.frame.clone())
    }
    async fn display(&self) -> Result<DisplayGeometry, DriverError> {
        Ok(DisplayGeometry::default())
    }
    async fn accessibility(&self) -> Result<AxSnapshot, DriverError> {
        Ok(self.snapshot.clone())
    }
    async fn execute(&self, action: &ExecAction) -> Result<(), DriverError> {
        self.executed.lock().unwrap().push(action.clone());
        Ok(())
    }
    async fn overlay(&self, _command: &OverlayCommand) -> Result<(), DriverError> {
        Ok(())
    }
    async fn set_agent_active(&self, _active: bool) -> Result<(), DriverError> {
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
}

fn client() -> CerebrasClient {
    let key = std::env::var("CEREBRAS_API_KEY").expect("run through mango secret run");
    CerebrasClient::new(CerebrasConfig::default(), key).unwrap()
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "live Cerebras call; run with mango secret run --env CEREBRAS_API_KEY=litellm-cerebras-api-key"]
async fn live_probe_reports_latency_and_models() {
    let probe = client().probe().await;
    println!("probe: {}", serde_json::to_string(&probe).unwrap());
    assert!(probe.ok, "{:?}", probe.error);
    assert!(
        probe
            .available_models
            .iter()
            .any(|model| model == "qwen-3.8-27b")
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "live Cerebras call; run with mango secret run --env CEREBRAS_API_KEY=litellm-cerebras-api-key"]
async fn live_engine_clicks_the_named_button_on_a_720p_frame() {
    let planner = Arc::new(client());
    planner.probe().await;
    for (label, _, left) in BUTTONS {
        let (frame, snapshot) = synthetic_ui();
        let driver = Arc::new(Static {
            frame,
            snapshot,
            executed: Mutex::new(Vec::new()),
            events: broadcast::channel(4).0,
        });
        let (sender, mut events) = mpsc::unbounded_channel();
        let handle = LiveEngine::spawn(
            driver.clone(),
            planner.clone(),
            EngineConfig {
                max_steps: 2,
                ..EngineConfig::default()
            },
            Arc::new(move |event| {
                let _ = sender.send(event);
            }),
        );
        let started = Instant::now();
        handle
            .send(LiveCommand::Start {
                goal: format!("Click the {label} button."),
                mode: Mode::Act,
            })
            .await;
        let mut confirmed = None;
        let step = tokio::time::timeout(Duration::from_secs(30), async {
            loop {
                match events.recv().await.unwrap() {
                    LiveEvent::Step(step)
                        if driver.executed.lock().unwrap().is_empty()
                            && confirmed.is_none()
                            && step
                                .actions
                                .iter()
                                .any(|record| record.outcome == "confirm") => {}
                    LiveEvent::Step(step) => return step,
                    LiveEvent::Confirmation { reason, .. } => {
                        confirmed = Some(reason);
                        handle.send(LiveCommand::Confirm { approve: true }).await;
                    }
                    LiveEvent::State {
                        state: LiveState::Error,
                        detail,
                        ..
                    } => panic!("{detail:?}"),
                    _ => {}
                }
            }
        })
        .await
        .unwrap();
        if label == "Delete" {
            assert!(
                confirmed
                    .as_deref()
                    .is_some_and(|reason| reason.contains("Delete")),
                "{confirmed:?}"
            );
        }
        let clicks: Vec<Point> = driver
            .executed
            .lock()
            .unwrap()
            .iter()
            .filter_map(|action| match action {
                ExecAction::Click { at, .. } => Some(*at),
                _ => None,
            })
            .collect();
        println!(
            "{label}: confirmation {confirmed:?} click {:?} server_ms {:?} inference_ms {:.0} capture_ms {:.1} total_ms {:.0} wall {:.0}",
            clicks.first(),
            step.server_ms,
            step.inference_ms,
            step.capture_ms,
            step.total_ms,
            started.elapsed().as_secs_f64() * 1000.0
        );
        let at = clicks.first().copied().expect("a click");
        assert!(
            (at.x - (left + 120.0)).abs() < 1.0 && (at.y - 340.0).abs() < 1.0,
            "{label} {at:?}"
        );
        handle.shutdown().await;
    }
}
