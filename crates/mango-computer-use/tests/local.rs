use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use mango_computer_use::cerebras::PlanRequest;
use mango_computer_use::driver::{AxElement, AxSnapshot, ElementRef, ExecAction, OverlayCommand};
use mango_computer_use::geometry::{CoordinateSpace, DisplayGeometry, Mapper, Point, Rect};
use mango_computer_use::local::apps::{App, AppCatalog};
use mango_computer_use::local::model::{Generated, Lane, LocalModel, ModelError, Question};
use mango_computer_use::local::notes::Notebook;
use mango_computer_use::local::prompt::RULES;
use mango_computer_use::mock::MockDriver;
use mango_computer_use::protocol::{AnnotationKind, MouseButton};
use mango_computer_use::{
    EngineConfig, LiveCommand, LiveEngine, LiveEvent, LiveHandle, LiveState, LocalPlanner, Mode,
    Narration, Planner, SpeechEvent, StepTelemetry,
};
use tokio::sync::mpsc;

#[derive(Default)]
struct Scripted {
    answers: Mutex<VecDeque<Result<&'static str, ModelError>>>,
    asked: Mutex<Vec<Question>>,
    warmed: Mutex<Vec<(Lane, String)>>,
}

impl Scripted {
    fn new(answers: Vec<Result<&'static str, ModelError>>) -> Arc<Self> {
        Arc::new(Self {
            answers: Mutex::new(answers.into()),
            ..Self::default()
        })
    }

    fn asked(&self) -> Vec<Question> {
        self.asked.lock().unwrap().clone()
    }

    fn warmed(&self) -> Vec<(Lane, String)> {
        self.warmed.lock().unwrap().clone()
    }
}

#[async_trait::async_trait]
impl LocalModel for Scripted {
    async fn complete(&self, question: &Question) -> Result<Generated, ModelError> {
        self.asked.lock().unwrap().push(question.clone());
        let answer = self
            .answers
            .lock()
            .unwrap()
            .pop_front()
            .expect("the model was asked more often than scripted")?;
        Ok(Generated {
            text: answer.to_owned(),
            tokens: 4,
            tokens_per_sec: Some(80.0),
            server_ms: Some(100.0),
            ..Generated::default()
        })
    }

    async fn warm(&self, lane: Lane, _system: &str, user: &str) -> Result<(), ModelError> {
        self.warmed.lock().unwrap().push((lane, user.to_owned()));
        Ok(())
    }
}

struct Apps;

impl AppCatalog for Apps {
    fn apps(&self) -> Vec<App> {
        ["Calculator", "Notes", "WhatsApp"]
            .iter()
            .map(|name| App::named(name))
            .collect()
    }
}

#[derive(Default)]
struct Pad(Mutex<Vec<String>>);

impl Notebook for Pad {
    fn notes(&self) -> Vec<String> {
        self.0.lock().unwrap().clone()
    }

    fn keep(&self, notes: Vec<String>) {
        *self.0.lock().unwrap() = notes;
    }
}

const SIGHT: &str = "App: Safari\nScreen:\n1 link Inbox\n2 field Message\n3 button Send";

struct Harness {
    driver: MockDriver,
    pad: Arc<Pad>,
    handle: LiveHandle,
    events: mpsc::UnboundedReceiver<LiveEvent>,
    log: Vec<LiveEvent>,
}

fn element(id: u32, role: &str, label: &str) -> AxElement {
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
        secure: false,
        enabled: true,
        focused: false,
        selected: false,
    }
}

fn harness(model: &Arc<Scripted>) -> Harness {
    let driver = MockDriver::default();
    driver.set_snapshot(AxSnapshot {
        token: "s1".into(),
        app: "Safari".into(),
        elements: vec![
            element(2, "link", "Inbox"),
            element(5, "field", "Message"),
            element(9, "button", "Send"),
        ],
        ..AxSnapshot::default()
    });
    let pad = Arc::new(Pad::default());
    let planner = planner(model, &pad);
    let (sender, events) = mpsc::unbounded_channel();
    let handle = LiveEngine::spawn(
        Arc::new(driver.clone()),
        Arc::new(planner),
        EngineConfig::default(),
        Arc::new(move |event| {
            let _ = sender.send(event);
        }),
    );
    Harness {
        driver,
        pad,
        handle,
        events,
        log: Vec::new(),
    }
}

impl Harness {
    async fn start(&self, goal: &str, mode: Mode) {
        assert!(
            self.handle
                .send(LiveCommand::Start {
                    goal: goal.into(),
                    mode,
                })
                .await
        );
    }

    async fn hear(&self, event: SpeechEvent) {
        assert!(self.handle.send(LiveCommand::Speech(event)).await);
    }

    async fn done(&mut self) -> Option<String> {
        tokio::time::timeout(Duration::from_secs(60), async {
            loop {
                let event = self.events.recv().await.expect("engine stopped");
                self.log.push(event.clone());
                match event {
                    LiveEvent::State {
                        state: LiveState::Done,
                        detail,
                        ..
                    } => return detail,
                    LiveEvent::State {
                        state: LiveState::Error,
                        detail,
                        ..
                    } => panic!("engine failed: {detail:?}"),
                    _ => {}
                }
            }
        })
        .await
        .unwrap_or_else(|_| panic!("timed out; saw {:#?}", self.log))
    }

    fn steps(&self) -> Vec<StepTelemetry> {
        self.log
            .iter()
            .filter_map(|event| match event {
                LiveEvent::Step(step) => Some(step.clone()),
                _ => None,
            })
            .collect()
    }
}

fn click(id: u32) -> ExecAction {
    ExecAction::Click {
        at: Point {
            x: f64::from(id) * 100.0 + 40.0,
            y: 220.0,
        },
        button: MouseButton::Left,
        count: 1,
        element: Some(ElementRef {
            token: "s1".into(),
            id,
        }),
    }
}

#[tokio::test(start_paused = true)]
async fn each_step_is_answered_on_a_fresh_screen_and_the_order_ends_by_itself() {
    let model = Scripted::new(vec![
        Ok("open WhatsApp\ndo dale a enviar\nkey return"),
        Ok("click 3"),
    ]);
    let mut live = harness(&model);
    live.start("abre WhatsApp y envíalo", Mode::Act).await;
    assert_eq!(live.done().await.as_deref(), Some(""));
    assert_eq!(
        live.driver.executed(),
        vec![
            ExecAction::OpenApp {
                name: "WhatsApp".into()
            },
            click(9),
            ExecAction::Hotkey {
                keys: vec!["return".into()]
            },
        ]
    );
    let asked = model.asked();
    assert_eq!(asked.len(), 2, "lines that need no screen need no model");
    assert_eq!(asked[0].lane, Lane::Orders);
    assert_eq!(asked[0].user, "App: Safari\nSaid: abre WhatsApp y envíalo");
    assert!(
        asked[0]
            .system
            .ends_with("Apps: Calculator, Notes, WhatsApp")
    );
    assert_eq!(asked[1].lane, Lane::Screens);
    assert_eq!(asked[1].user, format!("{SIGHT}\nStep: dale a enviar"));
    let steps = live.steps();
    assert_eq!(steps.len(), 3);
    assert!(steps.iter().all(|step| step.model == "mango-live"));
    assert_eq!(
        steps[1].reasoning.as_deref(),
        Some("dale a enviar -> click 3")
    );
}

#[tokio::test(start_paused = true)]
async fn an_action_that_fails_is_tried_again_before_giving_up() {
    let model = Scripted::new(vec![Ok("do dale a enviar"), Ok("click 3")]);
    let mut live = harness(&model);
    live.driver.fail_next("the button went away");
    live.start("envíalo", Mode::Act).await;
    assert_eq!(live.done().await.as_deref(), Some(""));
    assert_eq!(live.driver.executed(), vec![click(9)]);
    assert_eq!(model.asked().len(), 2, "the same screen is not read twice");
    let steps = live.steps();
    assert_eq!(steps.len(), 2);
    assert_eq!(steps[0].actions[0].outcome, "failed");
    assert_eq!(steps[1].actions[0].outcome, "executed");
}

#[tokio::test(start_paused = true)]
async fn a_step_the_model_cannot_place_ends_with_an_explanation() {
    let model = Scripted::new(vec![Ok("do haz la cosa\nkey return"), Ok("look")]);
    let mut live = harness(&model);
    live.start("haz la cosa", Mode::Act).await;
    assert_eq!(
        live.done().await.as_deref(),
        Some("I could not work out how to: haz la cosa")
    );
    assert!(live.driver.executed().is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_failed_model_call_is_retried_from_the_plan() {
    let model = Scripted::new(vec![
        Err(ModelError::Unreachable("connection refused".into())),
        Ok("do abre la bandeja"),
        Ok("click 1"),
    ]);
    let mut live = harness(&model);
    live.start("abre la bandeja", Mode::Act).await;
    live.done().await;
    assert_eq!(live.driver.executed(), vec![click(2)]);
    assert_eq!(model.asked().len(), 3);
}

#[tokio::test(start_paused = true)]
async fn the_screen_is_read_while_the_person_speaks_and_nothing_runs_until_the_end() {
    let model = Scripted::new(vec![Ok("do abre la bandeja"), Ok("click 1")]);
    let mut live = harness(&model);
    for words in ["abre", "abre la", "abre la bandeja"] {
        live.hear(SpeechEvent::Partial { text: words.into() }).await;
    }
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert!(model.asked().is_empty());
    assert!(live.driver.executed().is_empty());
    assert_eq!(model.warmed(), [(Lane::Screens, SIGHT.to_owned())]);
    live.hear(SpeechEvent::Final {
        text: "abre la bandeja".into(),
    })
    .await;
    live.done().await;
    assert_eq!(live.driver.executed(), vec![click(2)]);
}

#[tokio::test(start_paused = true)]
async fn a_guide_points_at_the_first_step_and_touches_nothing() {
    let model = Scripted::new(vec![Ok("do dale a enviar\nkey return"), Ok("click 3")]);
    let mut live = harness(&model);
    live.start("envíalo", Mode::Guide).await;
    assert_eq!(live.done().await.as_deref(), Some(""));
    assert!(live.driver.executed().is_empty());
    let pointed: Vec<OverlayCommand> = live
        .driver
        .overlays()
        .into_iter()
        .filter(|command| matches!(command, OverlayCommand::Annotate { .. }))
        .collect();
    let [
        OverlayCommand::Annotate {
            kind, rect, label, ..
        },
    ] = &pointed[..]
    else {
        panic!("expected one annotation, got {pointed:?}");
    };
    assert_eq!(*kind, AnnotationKind::Circle);
    assert_eq!(label.as_deref(), Some("Send"));
    assert_eq!(
        *rect,
        Rect {
            x: 900.0,
            y: 200.0,
            w: 80.0,
            h: 40.0
        }
    );
}

#[tokio::test(start_paused = true)]
async fn notes_are_kept_and_reach_the_next_order() {
    let model = Scripted::new(vec![
        Ok("remember mi jefe: Laura Ortiz\nsay Anotado"),
        Ok("say Laura Ortiz"),
    ]);
    let mut live = harness(&model);
    live.start("recuerda que mi jefe es Laura Ortiz", Mode::Act)
        .await;
    assert_eq!(live.done().await.as_deref(), Some("Anotado"));
    assert_eq!(live.pad.notes(), ["mi jefe: Laura Ortiz"]);
    live.start("¿quién es mi jefe?", Mode::Act).await;
    assert_eq!(live.done().await.as_deref(), Some("Laura Ortiz"));
    assert!(
        model.asked()[1]
            .system
            .ends_with("Notes:\nmi jefe: Laura Ortiz")
    );
}

#[tokio::test(start_paused = true)]
async fn the_next_order_is_planned_knowing_what_was_asked_before() {
    let model = Scripted::new(vec![
        Ok("open WhatsApp"),
        Ok("do dale a enviar"),
        Ok("click 3"),
    ]);
    let mut live = harness(&model);
    live.start("abre WhatsApp", Mode::Act).await;
    live.done().await;
    live.start("envíalo", Mode::Act).await;
    live.done().await;
    let plans: Vec<String> = model
        .asked()
        .into_iter()
        .filter(|question| question.lane == Lane::Orders)
        .map(|question| question.user)
        .collect();
    assert_eq!(
        plans,
        [
            "App: Safari\nSaid: abre WhatsApp",
            "App: Safari\nEarlier: abre WhatsApp\nSaid: envíalo",
        ]
    );
    assert!(
        model
            .asked()
            .iter()
            .all(|question| question.system.starts_with(RULES))
    );
    assert_eq!(
        model.asked()[2].user,
        format!("{SIGHT}\nStep: dale a enviar")
    );
}

fn request(goal: &str, history: &[&str]) -> PlanRequest {
    PlanRequest {
        goal: goal.into(),
        finalized: true,
        mode: Mode::Act,
        frame: None,
        snapshot: AxSnapshot {
            token: "s1".into(),
            app: "Safari".into(),
            elements: vec![element(2, "link", "Inbox"), element(9, "button", "Send")],
            ..AxSnapshot::default()
        },
        mapper: Mapper {
            display: DisplayGeometry::default(),
            frame_width: 1280,
            frame_height: 720,
            space: CoordinateSpace::Normalized,
        },
        history: history.iter().map(|line| (*line).to_owned()).collect(),
        previous: Vec::new(),
        instructions: String::new(),
        escalate: false,
        images: false,
        step: 1,
        failure: None,
    }
}

fn planner(model: &Arc<Scripted>, pad: &Arc<Pad>) -> LocalPlanner {
    LocalPlanner::new(
        model.clone(),
        Arc::new(Apps),
        pad.clone(),
        Some("Dia".into()),
        Narration::En,
    )
}

#[tokio::test]
async fn the_thread_of_the_session_reaches_the_plan_without_the_engines_own_chatter() {
    let model = Scripted::new(vec![Ok("none")]);
    let history = [
        "user: abre YouTube",
        "you: open_app YouTube",
        "you told the user: Abriendo YouTube",
        "you: replied with no actions; reply done with the answer if the goal is reached, otherwise the next actions",
        "[NO_CHANGE] nothing on screen or in the element list changed after: open_app YouTube. Do not repeat it.",
        "you: done, told the user \"Abriendo YouTube\"",
        "user: sube el volumen",
        "you: set_volume 80",
        "you: done, told the user \"\"",
        "user: busca I want to break free de Queen",
    ];
    planner(&model, &Arc::default())
        .plan(&request("busca I want to break free de Queen", &history))
        .await
        .unwrap();
    assert_eq!(
        model.asked()[0].user,
        "App: Safari\nEarlier: abre YouTube\nEarlier: sube el volumen\nSaid: busca I want to break free de Queen"
    );
}

#[tokio::test]
async fn steering_words_stay_closest_to_the_request_when_the_thread_has_more() {
    let model = Scripted::new(vec![Ok("none")]);
    let steered = format!(
        "abre YouTube{}busca Queen",
        mango_computer_use::engine::STEER_MARK
    );
    planner(&model, &Arc::default())
        .plan(&request(
            &steered,
            &["user: pausa la música", "user: abre YouTube"],
        ))
        .await
        .unwrap();
    assert_eq!(
        model.asked()[0].user,
        "App: Safari\nEarlier: pausa la música\nEarlier: abre YouTube\nSaid: busca Queen"
    );
}
