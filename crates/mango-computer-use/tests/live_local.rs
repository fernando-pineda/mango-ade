use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use mango_computer_use::cerebras::PlanRequest;
use mango_computer_use::driver::{AxElement, AxSnapshot};
use mango_computer_use::frame::Frame;
use mango_computer_use::geometry::{CoordinateSpace, DisplayGeometry, Mapper, Rect};
use mango_computer_use::local::apps::{App, AppCatalog};
use mango_computer_use::local::notes::Notebook;
use mango_computer_use::local::server::{LlamaServer, ModelFiles};
use mango_computer_use::protocol::{Action, Target};
use mango_computer_use::{LocalPlanner, Mode, Narration, Planner};

struct Apps;

impl AppCatalog for Apps {
    fn apps(&self) -> Vec<App> {
        ["Calculator", "Music", "Notes", "WhatsApp"]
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

fn files() -> ModelFiles {
    let path =
        |name: &str| PathBuf::from(std::env::var(name).unwrap_or_else(|_| panic!("set {name}")));
    ModelFiles {
        server: path("MANGO_LIVE_SERVER"),
        model: path("MANGO_LIVE_MODEL"),
    }
}

fn element(id: u32, role: &str, label: &str, value: Option<&str>) -> AxElement {
    AxElement {
        id,
        role: role.into(),
        label: label.into(),
        value: value.map(str::to_owned),
        rect: Rect {
            x: f64::from(id) * 10.0,
            y: 100.0,
            w: 80.0,
            h: 24.0,
        },
        secure: false,
        enabled: true,
        focused: false,
        selected: false,
    }
}

fn request(goal: &str) -> PlanRequest {
    PlanRequest {
        goal: goal.into(),
        finalized: true,
        mode: Mode::Act,
        frame: Frame::solid(1, 1280, 720, [240, 240, 240]),
        snapshot: AxSnapshot {
            token: "s1".into(),
            app: "TextEdit".into(),
            elements: vec![
                element(11, "button", "New", None),
                element(12, "button", "Open", None),
                element(13, "button", "Save", None),
                element(14, "search", "Search", None),
                element(15, "checkbox", "Dark mode", Some("off")),
                element(16, "slider", "Volume", Some("30")),
            ],
            ..AxSnapshot::default()
        },
        mapper: Mapper {
            display: DisplayGeometry::default(),
            frame_width: 1280,
            frame_height: 720,
            space: CoordinateSpace::Normalized,
        },
        history: Vec::new(),
        previous: Vec::new(),
        instructions: String::new(),
        escalate: false,
        images: false,
        step: 1,
        failure: None,
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "starts the real local model; set MANGO_LIVE_SERVER and MANGO_LIVE_MODEL"]
async fn live_model_plans_orders_and_grounds_steps_on_the_element_list() {
    let server = LlamaServer::start(&files()).await.unwrap();
    let planner = LocalPlanner::new(
        server.client(),
        Arc::new(Apps),
        Arc::new(Pad::default()),
        Some("Safari".into()),
        Narration::En,
    );
    planner.warm().await;
    for (goal, expected) in [
        ("dale al botón de abrir", Target::element(12)),
        ("turn on dark mode", Target::element(15)),
    ] {
        let outcome = planner.plan(&request(goal)).await.unwrap();
        println!(
            "{goal}: {:?} in {:.0} ms ({:?})",
            outcome.reply.actions, outcome.wall_ms, outcome.reasoning
        );
        assert!(
            matches!(outcome.reply.actions.first(), Some(Action::Click { target, .. }) if *target == expected),
            "{goal}: {:?}",
            outcome.reply.actions
        );
        assert!(matches!(
            outcome.reply.actions.last(),
            Some(Action::Done { .. })
        ));
    }
    let opened = planner.plan(&request("abre WhatsApp")).await.unwrap();
    assert_eq!(
        opened.reply.actions.first(),
        Some(&Action::OpenApp {
            name: "WhatsApp".into()
        })
    );
    let paused = planner.plan(&request("pausa la música")).await.unwrap();
    println!(
        "pausa: {:?} in {:.0} ms",
        paused.reply.actions, paused.wall_ms
    );
    assert_eq!(
        paused.reply.actions.first(),
        Some(&Action::Hotkey {
            keys: vec!["playpause".into()]
        })
    );
    assert!(server.running().await);
    server.stop().await;
    assert!(!server.running().await);
}
