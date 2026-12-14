use std::collections::VecDeque;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use mango_computer_use::cerebras::{PlanOutcome, PlanRequest};
use mango_computer_use::driver::{
    AxElement, AxSnapshot, DriverEvent, ElementRef, ExecAction, OverlayCommand,
};
use mango_computer_use::geometry::{Point, Rect};
use mango_computer_use::mock::MockDriver;
use mango_computer_use::protocol::{
    Action, Annotation, AnnotationKind, MouseButton, Target, TypeMethod,
};
use mango_computer_use::{
    ActionSpeed, EngineConfig, LiveCommand, LiveEngine, LiveEvent, LiveHandle, LiveState, Mode,
    ModelReply, Planner, PlannerError, SpeechEvent,
};
use tokio::sync::mpsc;

#[derive(Debug, Clone, PartialEq)]
struct Seen {
    goal: String,
    finalized: bool,
    escalate: bool,
    previous: usize,
    instructions: String,
}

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
                actions,
                rejected: 0,
            },
            server_ms: Some(40.0),
            wall_ms: delay.as_secs_f64() * 1000.0,
            completion_tokens: 20,
            tokens_per_sec: Some(1800.0),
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
        (40, vec![open_gmail(), click(2)]),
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
            ExecAction::OpenUrl {
                url: "https://mail.google.com".into()
            },
            ExecAction::Click {
                at: Point { x: 240.0, y: 220.0 },
                button: MouseButton::Left,
                count: 1,
                element: Some(ElementRef {
                    token: "s1".into(),
                    id: 2
                })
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
    let overlays = live.driver.overlays();
    assert!(overlays.contains(&OverlayCommand::Ripple {
        at: Point { x: 240.0, y: 220.0 }
    }));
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
async fn physical_mouse_movement_pauses_and_resume_continues() {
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
    tokio::time::sleep(Duration::from_secs(5)).await;
    assert_eq!(live.driver.executed().len(), 1);
    assert!(!live.driver.agent_active());
    live.send(LiveCommand::Resume).await;
    live.state(LiveState::Done).await;
    assert_eq!(live.planner.seen().len(), 2);
}

#[tokio::test(start_paused = true)]
async fn password_fields_wait_for_inline_confirmation() {
    let typing = Action::Type {
        text: "hunter2".into(),
        element: Some(5),
        method: TypeMethod::Keys,
    };
    let mut live = harness(vec![(20, vec![typing.clone()]), (20, vec![done()])]);
    live.send(LiveCommand::Start {
        goal: "sign in".into(),
        mode: Mode::Act,
    })
    .await;
    let confirmation = live
        .until("confirmation", |event| {
            matches!(event, LiveEvent::Confirmation { .. })
        })
        .await;
    let LiveEvent::Confirmation { reason, actions } = confirmation else {
        unreachable!();
    };
    assert_eq!(reason, "Typing into a password field");
    assert_eq!(actions, vec![typing]);
    assert!(live.driver.executed().is_empty());
    live.send(LiveCommand::Confirm { approve: true }).await;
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
async fn rejected_confirmation_never_runs_the_action() {
    let mut live = harness(vec![(20, vec![click(9)]), (20, vec![done()])]);
    live.send(LiveCommand::Start {
        goal: "send the mail".into(),
        mode: Mode::Act,
    })
    .await;
    live.state(LiveState::Confirming).await;
    live.send(LiveCommand::Confirm { approve: false }).await;
    live.state(LiveState::Done).await;
    assert!(live.driver.executed().is_empty());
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
                click(2),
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
    live.state(LiveState::Confirming).await;
    assert_eq!(live.driver.executed().len(), 2);
    assert!(live.planner.seen()[1].finalized);
    live.send(LiveCommand::Confirm { approve: true }).await;
    live.state(LiveState::Done).await;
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
    assert!(
        live.driver
            .overlays()
            .iter()
            .any(|command| matches!(command, OverlayCommand::Cursor { glide_ms: 420, .. }))
    );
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

#[test]
fn frames_never_touch_the_disk() {
    let source = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    for entry in std::fs::read_dir(source).unwrap() {
        let path = entry.unwrap().path();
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
        target: Target {
            element: None,
            x: Some(x),
            y: Some(y),
        },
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
async fn a_coordinate_click_on_send_still_asks_for_confirmation() {
    let mut live = harness(vec![(20, vec![click_at(734.4, 305.6)])]);
    start(&live, "send the reply").await;
    live.state(LiveState::Confirming).await;
    assert!(live.driver.executed().is_empty());
}

#[tokio::test(start_paused = true)]
async fn enter_in_a_focused_message_field_asks_for_confirmation() {
    let mut live = harness(vec![(
        20,
        vec![Action::Hotkey {
            keys: vec!["enter".into()],
        }],
    )]);
    live.driver.set_snapshot(AxSnapshot {
        token: "s2".into(),
        window_id: Some(7),
        app: "Slack".into(),
        elements: vec![AxElement {
            focused: true,
            ..element(3, "AXTextArea", "Message #general", false)
        }],
    });
    start(&live, "answer the thread").await;
    live.state(LiveState::Confirming).await;
    assert!(live.driver.executed().is_empty());
}

#[tokio::test(start_paused = true)]
async fn approving_one_action_does_not_approve_the_rest_of_the_batch() {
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
    live.state(LiveState::Confirming).await;
    live.send(LiveCommand::Confirm { approve: true }).await;
    live.executed_len(1).await;
    live.state(LiveState::Confirming).await;
    tokio::time::sleep(Duration::from_secs(5)).await;
    assert_eq!(live.driver.executed().len(), 1);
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
                x: Some(734.4),
                y: Some(305.6),
            },
            button: MouseButton::Left,
            count: 1,
        }],
    )]);
    start(&live, "send the reply").await;
    live.state(LiveState::Confirming).await;
    assert!(live.driver.executed().is_empty());
}

#[tokio::test(start_paused = true)]
async fn typing_after_tab_on_a_login_form_asks_first() {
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
    live.state(LiveState::Confirming).await;
    assert_eq!(live.driver.executed().len(), 2);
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
