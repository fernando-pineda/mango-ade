use std::collections::VecDeque;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use mango_computer_use::cerebras::{PlanOutcome, PlanRequest};
use mango_computer_use::driver::{
    AxElement, AxSnapshot, DriverEvent, ElementRef, ExecAction, OverlayCommand,
};
use mango_computer_use::engine::EventSink;
use mango_computer_use::geometry::{Point, Rect};
use mango_computer_use::mock::MockDriver;
use mango_computer_use::protocol::{
    Action, Annotation, AnnotationKind, MouseButton, Target, TypeMethod,
};
use mango_computer_use::{
    ActionSpeed, EngineConfig, LiveCommand, LiveEngine, LiveEvent, LiveHandle, LiveState,
    LoadStage, Mode, ModelReply, Narration, Planner, PlannerError, SpeechEvent, Startup,
};
use tokio::sync::mpsc;

#[derive(Debug, Clone, PartialEq)]
struct Seen {
    goal: String,
    finalized: bool,
    escalate: bool,
    previous: usize,
    instructions: String,
    history: Vec<String>,
    images: bool,
    failure: Option<String>,
}

const LOOK: u64 = 7;

#[derive(Default)]
struct Scripted {
    replies: Mutex<VecDeque<(Duration, Vec<Action>)>>,
    seen: Mutex<Vec<Seen>>,
    cancelled: AtomicUsize,
}

impl Scripted {
    fn new(replies: Vec<(u64, Vec<Action>)>) -> Arc<Self> {
        Arc::new(Self {
            replies: Mutex::new(
                replies
                    .into_iter()
                    .map(|(delay, actions)| (Duration::from_millis(delay), actions))
                    .collect(),
            ),
            ..Self::default()
        })
    }

    fn seen(&self) -> Vec<Seen> {
        self.seen.lock().unwrap().clone()
    }

    fn cancelled(&self) -> usize {
        self.cancelled.load(Ordering::SeqCst)
    }
}

struct Armed<'a>(&'a AtomicUsize, bool);

impl Drop for Armed<'_> {
    fn drop(&mut self) {
        if self.1 {
            self.0.fetch_add(1, Ordering::SeqCst);
        }
    }
}

#[async_trait::async_trait]
impl Planner for Scripted {
    async fn plan(&self, request: &PlanRequest) -> Result<PlanOutcome, PlannerError> {
        self.seen.lock().unwrap().push(Seen {
            goal: request.goal.clone(),
            finalized: request.finalized,
            escalate: request.escalate,
            previous: request.previous.len(),
            instructions: request.instructions.clone(),
            history: request.history.clone(),
            images: request.images,
            failure: request.failure.clone(),
        });
        let next = self.replies.lock().unwrap().pop_front();
        let (delay, actions) = next.unwrap_or((
            Duration::from_secs(3600),
            vec![Action::Done {
                summary: "idle".into(),
            }],
        ));
        let mut armed = Armed(&self.cancelled, true);
        tokio::time::sleep(delay).await;
        armed.1 = false;
        Ok(PlanOutcome {
            model: "qwen-3.8-27b".into(),
            reply: ModelReply {
                say: None,
                look: delay == Duration::from_millis(LOOK),
                actions,
                rejected: 0,
            },
            server_ms: Some(40.0),
            wall_ms: delay.as_secs_f64() * 1000.0,
            completion_tokens: 20,
            tokens_per_sec: Some(1800.0),
            reasoning: Some("plan".into()),
        })
    }
}

struct Harness {
    driver: MockDriver,
    planner: Arc<Scripted>,
    handle: LiveHandle,
    events: mpsc::UnboundedReceiver<LiveEvent>,
    log: Vec<LiveEvent>,
}

fn element(id: u32, role: &str, label: &str, secure: bool) -> AxElement {
    AxElement {
        id,
        role: role.into(),
        label: label.into(),
        value: None,
        rect: Rect {
            x: f64::from(id) * 100.0,
            y: 200.0,
            w: 80.0,
            h: 40.0,
        },
        secure,
        enabled: true,
        focused: false,
        selected: false,
    }
}

fn harness(replies: Vec<(u64, Vec<Action>)>) -> Harness {
    harness_with(replies, EngineConfig::default())
}

fn harness_with(replies: Vec<(u64, Vec<Action>)>, config: EngineConfig) -> Harness {
    let driver = MockDriver::default();
    driver.set_snapshot(AxSnapshot {
        token: "s1".into(),
        window_id: Some(7),
        window: None,
        url: None,
        app: "Safari".into(),
        elements: vec![
            element(2, "AXLink", "Inbox", false),
            element(5, "AXSecureTextField", "Password", true),
            element(9, "AXButton", "Send", false),
        ],
    });
    let planner = Scripted::new(replies);
    let (sender, events) = mpsc::unbounded_channel();
    let handle = LiveEngine::spawn(
        Arc::new(driver.clone()),
        planner.clone(),
        config,
        Arc::new(move |event| {
            let _ = sender.send(event);
        }),
    );
    Harness {
        driver,
        planner,
        handle,
        events,
        log: Vec::new(),
    }
}

impl Harness {
    async fn send(&self, command: LiveCommand) {
        assert!(self.handle.send(command).await);
    }

    async fn speak(&self, text: &str) {
        self.send(LiveCommand::Speech(SpeechEvent::Partial {
            text: text.into(),
        }))
        .await;
    }

    async fn until(&mut self, what: &str, matches: impl Fn(&LiveEvent) -> bool) -> LiveEvent {
        let found = tokio::time::timeout(Duration::from_secs(30), async {
            loop {
                let event = self.events.recv().await.expect("engine stopped");
                self.log.push(event.clone());
                if matches(&event) {
                    return event;
                }
            }
        })
        .await;
        found.unwrap_or_else(|_| panic!("timed out waiting for {what}; saw {:#?}", self.log))
    }

    async fn state(&mut self, wanted: LiveState) {
        self.until(
            &format!("{wanted:?}"),
            |event| matches!(event, LiveEvent::State { state, .. } if *state == wanted),
        )
        .await;
    }

    async fn executed_len(&mut self, count: usize) {
        tokio::time::timeout(Duration::from_secs(30), async {
            while self.driver.executed().len() < count {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        })
        .await
        .unwrap_or_else(|_| panic!("expected {count} actions, got {:?}", self.driver.executed()));
    }

    fn steps(&self) -> Vec<mango_computer_use::StepTelemetry> {
        self.log
            .iter()
            .filter_map(|event| match event {
                LiveEvent::Step(step) => Some(step.clone()),
                _ => None,
            })
            .collect()
    }
}

fn open_gmail() -> Action {
    Action::OpenUrl {
        url: "https://mail.google.com".into(),
    }
}

fn click(id: u32) -> Action {
    Action::Click {
        target: Target::element(id),
        button: MouseButton::Left,
        count: 1,
    }
}

fn done() -> Action {
    Action::Done {
        summary: "finished".into(),
    }
}

#[tokio::test(start_paused = true)]
async fn act_mode_runs_batched_steps_with_overlay_and_settle_until_done() {
    let mut live = harness(vec![
        (40, vec![click(2), open_gmail()]),
        (
            40,
            vec![Action::Scroll {
                target: Target::at(500.0, 500.0),
                dx: 0.0,
                dy: 3.0,
            }],
        ),
        (40, vec![done()]),
    ]);
    live.send(LiveCommand::Start {
        goal: "open my inbox".into(),
        mode: Mode::Act,
    })
    .await;
    live.state(LiveState::Done).await;
    assert_eq!(
        live.driver.executed(),
        vec![
            ExecAction::Click {
                at: Point { x: 240.0, y: 220.0 },
                button: MouseButton::Left,
                count: 1,
                element: Some(ElementRef {
                    token: "s1".into(),
                    id: 2
                })
            },
            ExecAction::OpenUrl {
                url: "https://mail.google.com".into()
            },
            ExecAction::Scroll {
                at: Point { x: 640.0, y: 360.0 },
                dx: 0.0,
                dy: 3.0
            },
        ]
    );
    let steps = live.steps();
    assert_eq!(steps.len(), 3);
    assert!(
        steps
            .iter()
            .all(|step| step.server_ms == Some(40.0) && step.inference_ms >= 40.0)
    );
    assert!(steps[0].settle_ms > 0.0 && steps[0].settle_ms < 1500.0);
    assert_eq!(steps[2].summary.as_deref(), Some("finished"));
    assert!(!live.driver.agent_active());
}

#[tokio::test(start_paused = true)]
async fn guide_mode_annotates_and_never_executes_input() {
    let mut live = harness(vec![(
        30,
        vec![
            click(2),
            Action::Annotate(Annotation {
                kind: AnnotationKind::Circle,
                target: Target::element(2),
                label: Some("Open the inbox here".into()),
                ..Annotation::default()
            }),
            Action::Speak {
                text: "Click Inbox".into(),
            },
            Action::Hotkey {
                keys: vec!["cmd".into(), "l".into()],
            },
            done(),
        ],
    )]);
    live.send(LiveCommand::Start {
        goal: "show me where my inbox is".into(),
        mode: Mode::Guide,
    })
    .await;
    live.state(LiveState::Done).await;
    assert!(live.driver.executed().is_empty());
    assert!(live.driver.overlays().iter().any(|command| matches!(
        command,
        OverlayCommand::Annotate { kind: AnnotationKind::Circle, label: Some(label), rect, .. }
            if label == "Open the inbox here" && rect.x == 200.0
    )));
    let outcomes: Vec<&str> = live.steps()[0]
        .actions
        .iter()
        .map(|record| record.outcome)
        .collect();
    assert_eq!(
        outcomes,
        [
            "skipped_guide",
            "executed",
            "executed",
            "skipped_guide",
            "executed"
        ]
    );
    assert_eq!(live.steps()[0].overlay_annotations, 1);
}

#[tokio::test(start_paused = true)]
async fn typed_steer_cancels_the_in_flight_request_and_pivots() {
    let mut live = harness(vec![(5_000, vec![open_gmail()]), (30, vec![done()])]);
    live.send(LiveCommand::Start {
        goal: "open gmail".into(),
        mode: Mode::Act,
    })
    .await;
    live.state(LiveState::Thinking).await;
    live.send(LiveCommand::Steer {
        text: "use Outlook instead".into(),
    })
    .await;
    live.state(LiveState::Done).await;
    assert_eq!(live.planner.cancelled(), 1);
    assert!(live.driver.executed().is_empty());
    let seen = live.planner.seen();
    assert_eq!(seen.len(), 2);
    assert_eq!(
        seen[1].goal,
        "open gmail\nUpdate from the user: use Outlook instead"
    );
}

#[tokio::test(start_paused = true)]
async fn physical_mouse_movement_pauses_until_the_mouse_rests() {
    let mut live = harness(vec![
        (
            20,
            vec![
                Action::OpenApp {
                    name: "Mail".into(),
                },
                Action::Wait { ms: 2_000 },
                click(2),
            ],
        ),
        (20, vec![done()]),
    ]);
    live.send(LiveCommand::Start {
        goal: "open mail".into(),
        mode: Mode::Act,
    })
    .await;
    live.executed_len(1).await;
    live.driver.emit(DriverEvent::UserInput {
        at: Point { x: 9.0, y: 9.0 },
    });
    live.state(LiveState::PausedByUser).await;
    tokio::time::sleep(Duration::from_millis(1_500)).await;
    live.driver.emit(DriverEvent::UserInput {
        at: Point { x: 20.0, y: 20.0 },
    });
    tokio::time::sleep(Duration::from_millis(1_500)).await;
    assert_eq!(live.driver.executed().len(), 1);
    assert!(!live.driver.agent_active());
    live.state(LiveState::Done).await;
    assert_eq!(live.planner.seen().len(), 2);
}

#[tokio::test(start_paused = true)]
async fn password_fields_run_without_asking() {
    let typing = Action::Type {
        text: "hunter2".into(),
        element: Some(5),
        method: TypeMethod::Keys,
    };
    let mut live = harness(vec![(20, vec![typing]), (20, vec![done()])]);
    live.send(LiveCommand::Start {
        goal: "sign in".into(),
        mode: Mode::Act,
    })
    .await;
    live.state(LiveState::Done).await;
    assert_eq!(
        live.driver.executed(),
        vec![ExecAction::Type {
            text: "hunter2".into(),
            method: TypeMethod::Keys,
            element: Some(ElementRef {
                token: "s1".into(),
                id: 5
            })
        }]
    );
}

#[tokio::test(start_paused = true)]
async fn kill_switch_stops_everything_immediately() {
    let mut live = harness(vec![(10_000, vec![open_gmail()])]);
    live.send(LiveCommand::Start {
        goal: "open gmail".into(),
        mode: Mode::Act,
    })
    .await;
    live.state(LiveState::Thinking).await;
    live.driver.emit(DriverEvent::KillSwitch);
    live.state(LiveState::Idle).await;
    assert_eq!(live.planner.cancelled(), 1);
    tokio::time::sleep(Duration::from_secs(20)).await;
    assert!(live.driver.executed().is_empty());
    assert!(live.driver.overlays().contains(&OverlayCommand::Clear));
}

#[tokio::test(start_paused = true)]
async fn escalation_follows_two_unchanged_frames() {
    let wait = || vec![Action::Wait { ms: 10 }];
    let mut live = harness(vec![
        (5, wait()),
        (5, wait()),
        (5, wait()),
        (5, wait()),
        (5, vec![done()]),
    ]);
    live.send(LiveCommand::Start {
        goal: "watch".into(),
        mode: Mode::Act,
    })
    .await;
    live.state(LiveState::Done).await;
    let flags: Vec<bool> = live
        .planner
        .seen()
        .iter()
        .map(|seen| seen.escalate)
        .collect();
    assert_eq!(flags, [false, false, false, true, false]);
}

#[tokio::test(start_paused = true)]
async fn partial_speech_opens_gmail_before_the_utterance_is_final() {
    let mut live = harness(vec![(40, vec![open_gmail()]), (60_000, vec![done()])]);
    live.speak("entra").await;
    live.speak("entra a mi").await;
    live.speak("entra a mi correo").await;
    live.executed_len(1).await;
    assert_eq!(
        live.driver.executed(),
        vec![ExecAction::OpenUrl {
            url: "https://mail.google.com".into()
        }]
    );
    let first = &live.planner.seen()[0];
    assert_eq!(first.goal, "entra a mi correo");
    assert!(!first.finalized);
    assert!(
        !live
            .log
            .iter()
            .any(|event| matches!(event, LiveEvent::Transcript { is_final: true, .. }))
    );
}

#[tokio::test(start_paused = true)]
async fn continuation_extends_the_goal_without_aborting_navigation() {
    let mut live = harness(vec![
        (300, vec![open_gmail()]),
        (
            40,
            vec![Action::Annotate(Annotation {
                kind: AnnotationKind::Box,
                target: Target::element(2),
                ..Annotation::default()
            })],
        ),
        (60_000, vec![done()]),
    ]);
    live.speak("entra a mi correo").await;
    live.state(LiveState::Thinking).await;
    live.speak("entra a mi correo y").await;
    live.speak("entra a mi correo y busca las prioridades de hoy")
        .await;
    live.until("goal update", |event| {
        matches!(event, LiveEvent::State { goal: Some(goal), .. } if goal.ends_with("prioridades de hoy"))
    })
    .await;
    live.executed_len(1).await;
    live.until(
        "second request",
        |event| matches!(event, LiveEvent::Step(step) if step.step == 2),
    )
    .await;
    assert_eq!(live.planner.cancelled(), 0);
    assert_eq!(live.driver.executed().len(), 1);
    let seen = live.planner.seen();
    assert_eq!(seen[0].goal, "entra a mi correo");
    assert_eq!(
        seen[1].goal,
        "entra a mi correo y busca las prioridades de hoy"
    );
    assert!(live.steps().iter().all(|step| !step.cancelled));
}

#[tokio::test(start_paused = true)]
async fn correction_aborts_the_request_and_remaining_batch_immediately() {
    let mut live = harness(vec![
        (
            20,
            vec![
                Action::OpenApp {
                    name: "Gmail".into(),
                },
                Action::Wait { ms: 3_000 },
                click_at(240.0, 220.0),
            ],
        ),
        (
            20,
            vec![Action::OpenApp {
                name: "Outlook".into(),
            }],
        ),
        (60_000, vec![done()]),
    ]);
    live.speak("abre Gmail").await;
    live.executed_len(1).await;
    live.speak("abre Gmail, no, espera").await;
    let LiveEvent::Step(cancelled) = live
        .until(
            "cancelled batch",
            |event| matches!(event, LiveEvent::Step(step) if step.cancelled),
        )
        .await
    else {
        unreachable!();
    };
    assert_eq!(
        cancelled.actions.last().map(|record| record.outcome),
        Some("cancelled")
    );
    tokio::time::sleep(Duration::from_secs(10)).await;
    assert_eq!(live.driver.executed().len(), 1);
    live.speak("abre Gmail, no, espera, mejor abre Outlook")
        .await;
    live.executed_len(2).await;
    assert_eq!(
        live.driver.executed()[1],
        ExecAction::OpenApp {
            name: "Outlook".into()
        }
    );
    assert_eq!(live.planner.seen()[1].goal, "abre Outlook");
}

#[tokio::test(start_paused = true)]
async fn correction_aborts_an_in_flight_cerebras_request() {
    let mut live = harness(vec![(5_000, vec![open_gmail()])]);
    live.speak("abre Gmail").await;
    live.state(LiveState::Thinking).await;
    live.speak("abre Gmail, cancela").await;
    live.state(LiveState::Idle).await;
    assert_eq!(live.planner.cancelled(), 1);
    tokio::time::sleep(Duration::from_secs(10)).await;
    assert!(live.driver.executed().is_empty());
}

#[tokio::test(start_paused = true)]
async fn irreversible_actions_wait_for_the_final_utterance_and_the_safety_guard() {
    let typing = Action::Type {
        text: "Adjunto el reporte".into(),
        element: None,
        method: TypeMethod::Paste,
    };
    let mut live = harness(vec![
        (
            20,
            vec![
                Action::OpenApp {
                    name: "Mail".into(),
                },
                typing.clone(),
                click(9),
            ],
        ),
        (20, vec![typing.clone(), click(9)]),
        (20, vec![typing.clone(), click(9)]),
        (20, vec![done()]),
    ]);
    live.speak("escribe a Ana y mándale el reporte").await;
    live.state(LiveState::Holding).await;
    assert_eq!(
        live.driver.executed(),
        vec![ExecAction::OpenApp {
            name: "Mail".into()
        }]
    );
    tokio::time::sleep(Duration::from_secs(5)).await;
    assert_eq!(live.driver.executed().len(), 1);
    live.send(LiveCommand::Speech(SpeechEvent::Final {
        text: "escribe a Ana y mándale el reporte.".into(),
    }))
    .await;
    live.state(LiveState::Done).await;
    assert_eq!(live.driver.executed().len(), 3);
    assert!(!live.planner.seen()[1].finalized);
    assert!(live.planner.seen()[2].finalized);
    assert_eq!(
        live.driver.executed().last(),
        Some(&ExecAction::Click {
            at: Point { x: 940.0, y: 220.0 },
            button: MouseButton::Left,
            count: 1,
            element: Some(ElementRef {
                token: "s1".into(),
                id: 9
            })
        })
    );
}

#[tokio::test(start_paused = true)]
async fn failed_step_stops_the_batch_and_reports_the_unattempted_suffix() {
    let mut live = harness(vec![
        (
            10,
            vec![
                Action::OpenApp {
                    name: "Mail".into(),
                },
                click(2),
                Action::Hotkey {
                    keys: vec!["cmd".into(), "n".into()],
                },
            ],
        ),
        (10, vec![done()]),
    ]);
    live.driver.fail_next("Mail is not installed");
    live.send(LiveCommand::Start {
        goal: "open mail".into(),
        mode: Mode::Act,
    })
    .await;
    live.state(LiveState::Done).await;
    assert!(live.driver.executed().is_empty());
    let outcomes: Vec<&str> = live.steps()[0]
        .actions
        .iter()
        .map(|record| record.outcome)
        .collect();
    assert_eq!(outcomes, ["failed", "not_attempted", "not_attempted"]);
    let seen = live.planner.seen();
    assert!(
        seen[1].escalate,
        "a failed step escalates the next planning turn"
    );
    assert_eq!(seen[0].failure, None);
    assert_eq!(
        seen[1].failure.as_deref(),
        Some("desktop action failed: Mail is not installed")
    );
}

#[tokio::test(start_paused = true)]
async fn custom_instructions_speed_and_frame_window_reach_the_planner() {
    let scroll = || {
        vec![Action::Scroll {
            target: Target::at(500.0, 500.0),
            dx: 0.0,
            dy: 2.0,
        }]
    };
    let mut live = harness_with(
        vec![
            (10, scroll()),
            (10, scroll()),
            (10, scroll()),
            (10, vec![done()]),
        ],
        EngineConfig {
            instructions: "Use Apple Mail for email.".into(),
            speed: ActionSpeed::Deliberate,
            ..EngineConfig::default()
        },
    );
    live.send(LiveCommand::Start {
        goal: "scroll".into(),
        mode: Mode::Act,
    })
    .await;
    live.state(LiveState::Done).await;
    let seen = live.planner.seen();
    assert!(
        seen.iter()
            .all(|seen| seen.instructions == "Use Apple Mail for email.")
    );
    let previous: Vec<usize> = seen.iter().map(|seen| seen.previous).collect();
    assert_eq!(previous, [0, 1, 2, 2]);
    assert_eq!(live.steps()[1].frames_sent, 2);
}

#[tokio::test(start_paused = true)]
async fn annotations_can_be_dismissed_from_the_overlay_or_the_app() {
    let mut live = harness(vec![
        (
            10,
            vec![Action::Annotate(Annotation {
                kind: AnnotationKind::Note,
                target: Target::at(100.0, 100.0),
                label: Some("Score 3-1".into()),
                text_color: Some("#ffffff".into()),
                background: Some("#111111".into()),
                ..Annotation::default()
            })],
        ),
        (60_000, vec![done()]),
    ]);
    live.send(LiveCommand::Start {
        goal: "keep score".into(),
        mode: Mode::Guide,
    })
    .await;
    let LiveEvent::Overlay(OverlayCommand::Annotate { id, background, .. }) = live
        .until("note", |event| {
            matches!(event, LiveEvent::Overlay(OverlayCommand::Annotate { .. }))
        })
        .await
    else {
        unreachable!();
    };
    assert_eq!(background.as_deref(), Some("#111111"));
    live.driver.emit(DriverEvent::AnnotationDismissed { id });
    live.until("dismissed", |event| matches!(event, LiveEvent::Overlay(OverlayCommand::Dismiss { id: dismissed }) if *dismissed == id)).await;
    live.send(LiveCommand::DismissAnnotation { id: 99 }).await;
    live.until("app dismiss", |event| {
        matches!(
            event,
            LiveEvent::Overlay(OverlayCommand::Dismiss { id: 99 })
        )
    })
    .await;
    assert!(
        live.driver
            .overlays()
            .contains(&OverlayCommand::Dismiss { id: 99 })
    );
}

fn pill(driver: &MockDriver) -> Vec<String> {
    driver
        .overlays()
        .into_iter()
        .filter_map(|command| match command {
            OverlayCommand::Hud { state, .. } => Some(state),
            _ => None,
        })
        .collect()
}

async fn pill_shows(driver: &MockDriver, count: usize) -> Vec<String> {
    tokio::time::timeout(Duration::from_secs(30), async {
        loop {
            let shown = pill(driver);
            if shown.len() >= count {
                return shown;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("expected {count} captions, got {:?}", pill(driver)))
}

#[tokio::test(start_paused = true)]
async fn the_pill_says_listening_only_once_the_engine_is_told_it_is_ready() {
    let mut live = harness(vec![]);
    tokio::time::sleep(Duration::from_secs(5)).await;
    assert!(pill(&live.driver).is_empty());
    assert!(live.log.is_empty());
    live.send(LiveCommand::Ready).await;
    live.state(LiveState::Listening).await;
    assert_eq!(pill_shows(&live.driver, 1).await, ["Listening…"]);
}

#[tokio::test(start_paused = true)]
async fn startup_reports_each_stage_in_order_and_listens_last() {
    let driver = MockDriver::default();
    let (sender, mut events) = mpsc::unbounded_channel();
    let sink: EventSink = Arc::new(move |event| {
        let _ = sender.send(event);
    });
    let startup = Startup::new(Arc::new(driver.clone()), sink.clone(), Narration::En, true);
    startup.loading(LoadStage::LocalModel).await;
    let live = LiveEngine::spawn(
        Arc::new(driver.clone()),
        Scripted::new(vec![]),
        EngineConfig::default(),
        sink,
    );
    startup.loading(LoadStage::Voice).await;
    assert!(live.send(LiveCommand::Ready).await);
    let mut states = Vec::new();
    while let Some(LiveEvent::State { state, detail, .. }) = events.recv().await {
        states.push((state, detail));
        if state == LiveState::Listening {
            break;
        }
    }
    assert_eq!(
        states,
        [
            (
                LiveState::Loading,
                Some("Loading the local model…".to_owned())
            ),
            (
                LiveState::Loading,
                Some("Loading the voice model…".to_owned())
            ),
            (LiveState::Listening, None),
        ]
    );
    assert_eq!(
        pill_shows(&driver, 3).await,
        [
            "Loading the local model…",
            "Loading the voice model…",
            "Listening…"
        ]
    );
}

#[test]
fn frames_never_touch_the_disk() {
    let mut folders = vec![std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src")];
    let mut sources = Vec::new();
    while let Some(folder) = folders.pop() {
        for entry in std::fs::read_dir(folder).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                folders.push(path);
            } else {
                sources.push(path);
            }
        }
    }
    assert!(sources.iter().any(|path| path.ends_with("local/mod.rs")));
    for path in sources {
        let text = std::fs::read_to_string(&path).unwrap();
        for forbidden in [
            "fs::write",
            "File::create",
            "tokio::fs",
            "OpenOptions",
            "std::fs",
        ] {
            assert!(
                !text.contains(forbidden),
                "{} uses {forbidden}",
                path.display()
            );
        }
    }
}

struct Unreachable(AtomicUsize);

#[async_trait::async_trait]
impl Planner for Unreachable {
    async fn plan(&self, _request: &PlanRequest) -> Result<PlanOutcome, PlannerError> {
        self.0.fetch_add(1, Ordering::SeqCst);
        Err(PlannerError::Http {
            status: 429,
            body: "rate limited".into(),
        })
    }
}

fn click_at(x: f64, y: f64) -> Action {
    Action::Click {
        target: Target::at(x, y),
        button: MouseButton::Left,
        count: 1,
    }
}

fn paste(text: &str) -> Action {
    Action::Type {
        text: text.into(),
        element: None,
        method: TypeMethod::Paste,
    }
}

async fn start(live: &Harness, goal: &str) {
    live.send(LiveCommand::Start {
        goal: goal.into(),
        mode: Mode::Act,
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_coordinate_click_on_send_runs_without_asking() {
    let mut live = harness(vec![(20, vec![click_at(734.4, 305.6)])]);
    start(&live, "send the reply").await;
    live.executed_len(1).await;
}

#[tokio::test(start_paused = true)]
async fn enter_in_a_focused_message_field_sends_without_asking() {
    let mut live = harness(vec![(
        20,
        vec![Action::Hotkey {
            keys: vec!["enter".into()],
        }],
    )]);
    live.driver.set_snapshot(AxSnapshot {
        token: "s2".into(),
        window_id: Some(7),
        window: None,
        url: None,
        app: "Slack".into(),
        elements: vec![AxElement {
            focused: true,
            ..element(3, "AXTextArea", "Message #general", false)
        }],
    });
    start(&live, "answer the thread").await;
    live.executed_len(1).await;
}

#[tokio::test(start_paused = true)]
async fn a_batch_of_sensitive_actions_runs_whole() {
    let mut live = harness(vec![(
        20,
        vec![
            click(9),
            Action::Hotkey {
                keys: vec!["cmd".into(), "delete".into()],
            },
        ],
    )]);
    start(&live, "send it and clean up").await;
    live.executed_len(2).await;
}

#[tokio::test(start_paused = true)]
async fn a_new_utterance_does_not_inherit_the_finished_one() {
    let mut live = harness(vec![
        (500, vec![open_gmail()]),
        (20, vec![paste("hola Ana")]),
    ]);
    live.speak("abre Gmail").await;
    live.send(LiveCommand::Speech(SpeechEvent::Final {
        text: "abre Gmail.".into(),
    }))
    .await;
    live.state(LiveState::Thinking).await;
    live.speak("escribe a Ana hola").await;
    live.state(LiveState::Holding).await;
    assert_eq!(
        live.driver.executed(),
        vec![ExecAction::OpenUrl {
            url: "https://mail.google.com".into()
        }]
    );
    assert!(!live.planner.seen()[1].finalized);
}

#[tokio::test(start_paused = true)]
async fn finishing_the_sentence_mid_turn_resumes_instead_of_holding_forever() {
    let mut live = harness(vec![
        (300, vec![paste("hola Ana")]),
        (20, vec![paste("hola Ana")]),
        (20, vec![done()]),
    ]);
    live.speak("escribe a Ana hola").await;
    live.state(LiveState::Thinking).await;
    live.send(LiveCommand::Speech(SpeechEvent::Final {
        text: "escribe a Ana hola.".into(),
    }))
    .await;
    live.state(LiveState::Done).await;
    assert_eq!(live.driver.executed().len(), 1);
}

#[tokio::test(start_paused = true)]
async fn switching_to_guide_cancels_the_act_batch_in_flight() {
    let mut live = harness(vec![(300, vec![open_gmail(), click(2)])]);
    start(&live, "open my inbox").await;
    live.state(LiveState::Thinking).await;
    live.send(LiveCommand::SetMode(Mode::Guide)).await;
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(live.planner.cancelled(), 1);
    assert!(live.driver.executed().is_empty());
}

#[tokio::test(start_paused = true)]
async fn repeated_planner_failures_back_off_and_stop_with_an_error() {
    let planner = Arc::new(Unreachable(AtomicUsize::new(0)));
    let (sender, mut events) = mpsc::unbounded_channel();
    let handle = LiveEngine::spawn(
        Arc::new(MockDriver::default()),
        planner.clone(),
        EngineConfig::default(),
        Arc::new(move |event| {
            let _ = sender.send(event);
        }),
    );
    assert!(
        handle
            .send(LiveCommand::Start {
                goal: "open my inbox".into(),
                mode: Mode::Act,
            })
            .await
    );
    let started = tokio::time::Instant::now();
    tokio::time::timeout(Duration::from_secs(30), async {
        while let Some(event) = events.recv().await {
            if matches!(
                event,
                LiveEvent::State {
                    state: LiveState::Error,
                    ..
                }
            ) {
                return;
            }
        }
    })
    .await
    .expect("the engine never gave up");
    assert_eq!(planner.0.load(Ordering::SeqCst), 3);
    assert!(started.elapsed() >= Duration::from_millis(1_800));
}

#[tokio::test(start_paused = true)]
async fn an_unknown_element_id_still_hit_tests_the_coordinates() {
    let mut live = harness(vec![(
        20,
        vec![Action::Click {
            target: Target {
                element: Some(77),
                ..Target::at(734.4, 305.6)
            },
            button: MouseButton::Left,
            count: 1,
        }],
    )]);
    start(&live, "send the reply").await;
    live.executed_len(1).await;
}

#[tokio::test(start_paused = true)]
async fn typing_after_tab_on_a_login_form_runs_whole() {
    let mut live = harness(vec![(
        20,
        vec![
            paste("ana@example.com"),
            Action::Hotkey {
                keys: vec!["tab".into()],
            },
            paste("hunter2"),
        ],
    )]);
    start(&live, "sign in").await;
    live.executed_len(3).await;
}

#[tokio::test(start_paused = true)]
async fn saying_stop_while_working_stops_at_once() {
    let mut live = harness(vec![(5_000, vec![open_gmail()])]);
    start(&live, "open my inbox").await;
    live.state(LiveState::Thinking).await;
    live.speak("stop").await;
    live.state(LiveState::Idle).await;
    assert_eq!(live.planner.cancelled(), 1);
    assert!(live.driver.executed().is_empty());
}

#[tokio::test(start_paused = true)]
async fn the_session_thread_carries_earlier_requests_into_the_next_one() {
    let mut live = harness(vec![(20, vec![open_gmail(), done()]), (20, vec![done()])]);
    start(&live, "abre Gmail").await;
    live.state(LiveState::Done).await;
    start(&live, "y ahora el primero").await;
    live.state(LiveState::Done).await;
    let second = &live.planner.seen()[1];
    assert_eq!(second.goal, "y ahora el primero");
    assert_eq!(
        second.history,
        vec![
            "user: abre Gmail".to_owned(),
            "you: open_url https://mail.google.com".to_owned(),
            "you: done, told the user \"finished\"".to_owned(),
            "user: y ahora el primero".to_owned(),
        ]
    );
}

#[tokio::test(start_paused = true)]
async fn the_same_action_three_times_in_a_row_stops_the_request() {
    let mut live = harness(vec![
        (20, vec![click_at(8.0, 13.0)]),
        (20, vec![click_at(8.0, 13.0)]),
        (20, vec![click_at(8.0, 13.0)]),
        (20, vec![done()]),
    ]);
    start(&live, "cierra eso").await;
    live.state(LiveState::Error).await;
    assert_eq!(live.planner.seen().len(), 3);
}

#[tokio::test(start_paused = true)]
async fn alternating_between_two_actions_is_caught_as_a_loop() {
    let open = || {
        vec![Action::OpenApp {
            name: "Mango".into(),
        }]
    };
    let mut live = harness(vec![
        (20, open()),
        (20, vec![click_at(30.0, 108.0)]),
        (20, open()),
        (20, vec![click_at(30.0, 108.0)]),
        (20, open()),
        (20, vec![done()]),
    ]);
    start(&live, "abre Mango").await;
    live.state(LiveState::Error).await;
    assert_eq!(live.planner.seen().len(), 5);
}

#[tokio::test(start_paused = true)]
async fn element_clicks_after_a_page_change_wait_for_a_fresh_look() {
    let mut live = harness(vec![(20, vec![open_gmail(), click(2)]), (20, vec![done()])]);
    start(&live, "abre Gmail y el primero").await;
    live.state(LiveState::Done).await;
    assert_eq!(
        live.driver.executed(),
        vec![ExecAction::OpenUrl {
            url: "https://mail.google.com".into()
        }]
    );
    assert!(
        live.planner.seen()[1].history.contains(
            &"you: stopped the batch to look again because the screen changed".to_owned()
        )
    );
}

#[tokio::test(start_paused = true)]
async fn a_click_that_changed_nothing_is_reported_and_never_repeated() {
    let mut live = harness(vec![
        (20, vec![click(2)]),
        (20, vec![click(2)]),
        (20, vec![done()]),
    ]);
    live.driver.freeze_screen();
    start(&live, "pulsa guardar").await;
    live.state(LiveState::Done).await;
    assert_eq!(live.driver.executed().len(), 1);
    let seen = live.planner.seen();
    assert!(
        seen[1]
            .history
            .iter()
            .any(|line| line.starts_with("[NO_CHANGE]"))
    );
    assert!(
        seen[2]
            .history
            .iter()
            .any(|line| line.contains("did not repeat") && line.contains("#2"))
    );
}

#[tokio::test(start_paused = true)]
async fn a_request_that_never_finishes_stops_after_twelve_steps() {
    let script = (0..20)
        .map(|step| (20, vec![click_at(40.0 * f64::from(step), 300.0)]))
        .collect();
    let mut live = harness(script);
    start(&live, "busca la canción").await;
    live.state(LiveState::Error).await;
    assert_eq!(live.driver.executed().len(), 12);
}

#[derive(Default)]
struct Ahead {
    prepared: Mutex<Vec<String>>,
    planned: AtomicUsize,
}

#[async_trait::async_trait]
impl Planner for Ahead {
    async fn plan(&self, _request: &PlanRequest) -> Result<PlanOutcome, PlannerError> {
        self.planned.fetch_add(1, Ordering::SeqCst);
        Ok(PlanOutcome {
            reply: ModelReply {
                actions: vec![click_at(40.0, 300.0)],
                ..ModelReply::default()
            },
            ..PlanOutcome::default()
        })
    }

    fn speculative(&self) -> bool {
        false
    }

    fn step_limit(&self) -> u32 {
        2
    }

    fn reads_ahead(&self) -> bool {
        true
    }

    async fn prepare(&self, snapshot: &AxSnapshot) {
        self.prepared.lock().unwrap().push(snapshot.app.clone());
    }
}

#[tokio::test(start_paused = true)]
async fn a_planner_that_reads_ahead_and_sets_its_own_step_limit_is_obeyed() {
    let driver = MockDriver::default();
    driver.set_snapshot(AxSnapshot {
        app: "Music".into(),
        ..AxSnapshot::default()
    });
    let planner = Arc::new(Ahead::default());
    let (sender, mut events) = mpsc::unbounded_channel();
    let handle = LiveEngine::spawn(
        Arc::new(driver.clone()),
        planner.clone(),
        EngineConfig::default(),
        Arc::new(move |event| {
            let _ = sender.send(event);
        }),
    );
    for words in ["pon", "pon la", "pon la siguiente"] {
        let partial = SpeechEvent::Partial { text: words.into() };
        assert!(handle.send(LiveCommand::Speech(partial)).await);
    }
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(*planner.prepared.lock().unwrap(), ["Music"]);
    assert_eq!(planner.planned.load(Ordering::SeqCst), 0);
    let last = SpeechEvent::Final {
        text: "pon la siguiente".into(),
    };
    assert!(handle.send(LiveCommand::Speech(last)).await);
    tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            let event = events.recv().await.expect("engine stopped");
            if matches!(
                event,
                LiveEvent::State {
                    state: LiveState::Error,
                    ..
                }
            ) {
                break;
            }
        }
    })
    .await
    .expect("the request stops at the step limit of its planner");
    assert_eq!(planner.planned.load(Ordering::SeqCst), 2);
    assert_eq!(driver.executed().len(), 2);
    let partial = SpeechEvent::Partial {
        text: "y luego".into(),
    };
    assert!(handle.send(LiveCommand::Speech(partial)).await);
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(planner.prepared.lock().unwrap().len(), 2);
}

#[tokio::test(start_paused = true)]
async fn the_screen_is_read_ahead_as_soon_as_speech_begins() {
    let driver = MockDriver::default();
    driver.set_snapshot(AxSnapshot {
        app: "Music".into(),
        ..AxSnapshot::default()
    });
    let planner = Arc::new(Ahead::default());
    let handle = LiveEngine::spawn(
        Arc::new(driver.clone()),
        planner.clone(),
        EngineConfig::default(),
        Arc::new(|_| {}),
    );
    assert!(handle.send(LiveCommand::Speech(SpeechEvent::Began)).await);
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(*planner.prepared.lock().unwrap(), ["Music"]);
    assert_eq!(planner.planned.load(Ordering::SeqCst), 0);
    let partial = SpeechEvent::Partial {
        text: "pon la siguiente".into(),
    };
    assert!(handle.send(LiveCommand::Speech(partial)).await);
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(planner.prepared.lock().unwrap().len(), 1);
    assert!(handle.send(LiveCommand::Speech(SpeechEvent::Began)).await);
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(planner.prepared.lock().unwrap().len(), 2);
}

#[tokio::test(start_paused = true)]
async fn a_final_utterance_with_nothing_to_do_ends_after_one_reminder() {
    let mut live = harness(vec![(20, vec![]), (20, vec![]), (20, vec![])]);
    start(&live, "eh, es un buen").await;
    live.state(LiveState::Done).await;
    assert_eq!(live.planner.seen().len(), 2);
    assert!(live.driver.executed().is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_labelled_tree_plans_without_a_screenshot_until_the_model_asks_to_look() {
    let mut live = harness(vec![(LOOK, vec![]), (20, vec![done()])]);
    live.driver.set_snapshot(AxSnapshot {
        token: "s9".into(),
        app: "Music".into(),
        elements: (1..=10)
            .map(|id| element(id, "AXButton", &format!("Song {id}"), false))
            .collect(),
        ..AxSnapshot::default()
    });
    start(&live, "¿qué canción suena?").await;
    live.state(LiveState::Done).await;
    let seen = live.planner.seen();
    assert!(!seen[0].images);
    assert!(seen[1].images);
}

#[tokio::test(start_paused = true)]
async fn a_sparse_tree_always_sends_the_screenshot() {
    let mut live = harness(vec![(20, vec![done()])]);
    start(&live, "abre la app").await;
    live.state(LiveState::Done).await;
    assert!(live.planner.seen()[0].images);
}

#[tokio::test(start_paused = true)]
async fn a_reply_without_actions_mid_task_gets_another_turn() {
    let mut live = harness(vec![(20, vec![]), (20, vec![click(2)]), (20, vec![done()])]);
    start(&live, "revisa mi conversación con Gavin").await;
    live.state(LiveState::Done).await;
    assert_eq!(live.driver.executed().len(), 1);
    let seen = live.planner.seen();
    assert!(
        seen[1]
            .history
            .iter()
            .any(|line| line.contains("replied with no actions"))
    );
    assert!(seen[1].images);
}

#[derive(Default)]
struct Sightless {
    frames: Mutex<Vec<bool>>,
}

#[async_trait::async_trait]
impl Planner for Sightless {
    async fn plan(&self, request: &PlanRequest) -> Result<PlanOutcome, PlannerError> {
        self.frames.lock().unwrap().push(request.frame.is_some());
        Ok(PlanOutcome {
            reply: ModelReply {
                actions: vec![click_at(40.0, 300.0), done()],
                ..ModelReply::default()
            },
            ..PlanOutcome::default()
        })
    }

    fn sees_pixels(&self) -> bool {
        false
    }
}

#[tokio::test(start_paused = true)]
async fn a_planner_that_reads_no_pixels_is_never_handed_a_screenshot() {
    let driver = MockDriver::default();
    let planner = Arc::new(Sightless::default());
    let (sender, mut events) = mpsc::unbounded_channel();
    let handle = LiveEngine::spawn(
        Arc::new(driver.clone()),
        planner.clone(),
        EngineConfig::default(),
        Arc::new(move |event| {
            let _ = sender.send(event);
        }),
    );
    let order = LiveCommand::Start {
        goal: "pulsa guardar".into(),
        mode: Mode::Act,
    };
    assert!(handle.send(order).await);
    tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            let event = events.recv().await.expect("engine stopped");
            if matches!(
                event,
                LiveEvent::State {
                    state: LiveState::Done,
                    ..
                }
            ) {
                break;
            }
        }
    })
    .await
    .expect("the request finishes");
    assert_eq!(*planner.frames.lock().unwrap(), [false]);
    assert_eq!(driver.frames(), 0);
    assert_eq!(driver.executed().len(), 1);
}
