use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use mango_computer_use::driver::{AxElement, AxSnapshot, ElementRef, ExecAction};
use mango_computer_use::geometry::{Point, Rect};
use mango_computer_use::mock::MockDriver;
use mango_computer_use::protocol::{MouseButton, TypeMethod};
use mango_computer_use::swooplet::apps::AppCatalog;
use mango_computer_use::swooplet::model::{Generated, LocalModel, ModelError};
use mango_computer_use::swooplet::prompt::{Piece, Prompt};
use mango_computer_use::{
    EngineConfig, LiveCommand, LiveEngine, LiveEvent, LiveHandle, LiveState, Mode, Planner,
    PlannerError, SpeechEvent, StepTelemetry, SwoopletPlanner,
};
use tokio::sync::mpsc;

#[derive(Debug, Clone, PartialEq)]
struct Asked {
    text: String,
    pictures: usize,
}

#[derive(Default)]
struct Scripted {
    answers: Mutex<VecDeque<Result<&'static str, ModelError>>>,
    asked: Mutex<Vec<Asked>>,
}

impl Scripted {
    fn new(answers: Vec<Result<&'static str, ModelError>>) -> Arc<Self> {
        Arc::new(Self {
            answers: Mutex::new(answers.into()),
            asked: Mutex::default(),
        })
    }

    fn asked(&self) -> Vec<Asked> {
        self.asked.lock().unwrap().clone()
    }
}

#[async_trait::async_trait]
impl LocalModel for Scripted {
    async fn complete(&self, prompt: &Prompt, _max_tokens: u32) -> Result<Generated, ModelError> {
        self.asked.lock().unwrap().push(Asked {
            text: prompt.text(),
            pictures: prompt
                .0
                .iter()
                .filter(|piece| matches!(piece, Piece::Media(_)))
                .count(),
        });
        let answer = self
            .answers
            .lock()
            .unwrap()
            .pop_front()
            .expect("the model was asked more often than scripted")?;
        Ok(Generated {
            text: answer.to_owned(),
            tokens: 4,
            tokens_per_sec: Some(40.0),
            server_ms: Some(100.0),
        })
    }
}

struct Apps;

impl AppCatalog for Apps {
    fn names(&self) -> Vec<String> {
        ["Calculator", "Notes", "WhatsApp"]
            .iter()
            .map(|name| (*name).to_owned())
            .collect()
    }
}

struct Harness {
    driver: MockDriver,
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
    }
}

fn harness(planner: Arc<dyn Planner>) -> Harness {
    let driver = MockDriver::default();
    driver.set_snapshot(AxSnapshot {
        token: "s1".into(),
        app: "Safari".into(),
        elements: vec![
            element(2, "AXLink", "Inbox"),
            element(5, "AXTextField", "Message"),
            element(9, "AXButton", "Send"),
        ],
        ..AxSnapshot::default()
    });
    let (sender, events) = mpsc::unbounded_channel();
    let handle = LiveEngine::spawn(
        Arc::new(driver.clone()),
        planner,
        EngineConfig::default(),
        Arc::new(move |event| {
            let _ = sender.send(event);
        }),
    );
    Harness {
        driver,
        handle,
        events,
        log: Vec::new(),
    }
}

fn local(model: &Arc<Scripted>) -> Arc<SwoopletPlanner> {
    Arc::new(SwoopletPlanner::new(model.clone(), Arc::new(Apps)))
}

impl Harness {
    async fn start(&self, goal: &str) {
        assert!(
            self.handle
                .send(LiveCommand::Start {
                    goal: goal.into(),
                    mode: Mode::Act,
                })
                .await
        );
    }

    async fn done(&mut self) -> Option<String> {
        tokio::time::timeout(Duration::from_secs(30), async {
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
async fn each_step_is_grounded_on_a_fresh_list_and_the_request_ends_by_itself() {
    let model = Scripted::new(vec![Ok("click 003")]);
    let mut live = harness(local(&model));
    live.start("open app whatsapp\nclick the Send button\nkey enter")
        .await;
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
    assert_eq!(
        asked.len(),
        1,
        "opening an app and pressing a key need no model"
    );
    assert!(asked[0].text.contains(
        "On screen:\n001 link Inbox\n002 field Message\n003 button Send\n004 app Calculator\n005 app Notes\n006 app WhatsApp\n\nThe person said: click the Send button<|im_end|>"
    ));
    let steps = live.steps();
    assert_eq!(steps.len(), 3);
    assert!(steps.iter().all(|step| step.model == "swooplet-omni-2b"));
    assert_eq!(
        steps[1].reasoning.as_deref(),
        Some("click the Send button -> click 003")
    );
}

#[tokio::test(start_paused = true)]
async fn the_rest_of_a_request_waits_for_the_next_screen() {
    let model = Scripted::new(vec![
        Ok("click 004\nnext write a poem about the moon"),
        Ok("write"),
        Ok("Silver light\nover quiet water"),
    ]);
    let mut live = harness(local(&model));
    live.start("open WhatsApp and write a poem about the moon")
        .await;
    live.done().await;
    assert_eq!(
        live.driver.executed(),
        vec![
            ExecAction::OpenApp {
                name: "WhatsApp".into()
            },
            ExecAction::Type {
                text: "Silver light\nover quiet water".into(),
                method: TypeMethod::Paste,
                element: None,
            },
        ]
    );
    let asked = model.asked();
    assert!(
        asked[1]
            .text
            .contains("The person said: write a poem about the moon")
    );
    assert!(
        asked[2]
            .text
            .starts_with("<|im_start|>system\nYou write text")
    );
}

#[tokio::test(start_paused = true)]
async fn things_missing_from_the_list_are_found_in_the_picture_with_a_close_up() {
    let model = Scripted::new(vec![Ok("look"), Ok("click 500 500"), Ok("click 500 500")]);
    let mut live = harness(local(&model));
    live.start("click the green circle").await;
    live.done().await;
    let executed = live.driver.executed();
    let [ExecAction::Click { at, element, .. }] = &executed[..] else {
        panic!("expected one click, got {executed:?}");
    };
    assert!(
        (at.x - 640.83).abs() < 0.01 && (at.y - 360.47).abs() < 0.01,
        "{at:?}"
    );
    assert_eq!(*element, None);
    let asked = model.asked();
    assert_eq!(
        asked.iter().map(|asked| asked.pictures).collect::<Vec<_>>(),
        [0, 1, 1]
    );
}

#[tokio::test(start_paused = true)]
async fn questions_are_answered_from_the_picture_and_end_the_request() {
    let model = Scripted::new(vec![
        Ok("tell"),
        Ok("It is your inbox with three unread emails."),
    ]);
    let mut live = harness(local(&model));
    live.start("what is this window about?\nkey enter").await;
    assert_eq!(
        live.done().await.as_deref(),
        Some("It is your inbox with three unread emails.")
    );
    assert!(live.driver.executed().is_empty());
    assert_eq!(model.asked()[1].pictures, 1);
}

#[tokio::test(start_paused = true)]
async fn a_step_the_model_cannot_do_is_reported_instead_of_guessed() {
    let model = Scripted::new(vec![Ok("wait")]);
    let mut live = harness(local(&model));
    live.start("do the thing\nkey enter").await;
    assert_eq!(
        live.done().await.as_deref(),
        Some("I could not do: do the thing")
    );
    assert!(live.driver.executed().is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_failed_model_call_is_retried_with_the_same_step() {
    let model = Scripted::new(vec![
        Err(ModelError::Unreachable("connection refused".into())),
        Ok("click 001"),
    ]);
    let mut live = harness(local(&model));
    live.start("click the inbox").await;
    live.done().await;
    assert_eq!(live.driver.executed(), vec![click(2)]);
    assert_eq!(model.asked().len(), 2);
}

#[tokio::test(start_paused = true)]
async fn nothing_runs_while_the_person_is_still_speaking() {
    let model = Scripted::new(vec![Ok("click 001")]);
    let mut live = harness(local(&model));
    assert!(
        live.handle
            .send(LiveCommand::Speech(SpeechEvent::Partial {
                text: "abre el correo".into(),
            }))
            .await
    );
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert!(model.asked().is_empty());
    assert!(live.driver.executed().is_empty());
    assert!(
        live.handle
            .send(LiveCommand::Speech(SpeechEvent::Final {
                text: "click the inbox".into(),
            }))
            .await
    );
    live.done().await;
    assert_eq!(live.driver.executed(), vec![click(2)]);
}
