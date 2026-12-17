use std::path::PathBuf;
use std::sync::Arc;

use mango_computer_use::cerebras::PlanRequest;
use mango_computer_use::driver::{AxElement, AxSnapshot};
use mango_computer_use::frame::Frame;
use mango_computer_use::geometry::{CoordinateSpace, DisplayGeometry, Mapper, Rect};
use mango_computer_use::protocol::{Action, Target};
use mango_computer_use::swooplet::apps::AppCatalog;
use mango_computer_use::swooplet::server::{LlamaServer, ModelFiles};
use mango_computer_use::{Mode, Planner, SwoopletPlanner};

struct Apps;

impl AppCatalog for Apps {
    fn names(&self) -> Vec<String> {
        ["Calculator", "Firefox", "Notes", "WhatsApp"]
            .iter()
            .map(|name| (*name).to_owned())
            .collect()
    }
}

fn files() -> ModelFiles {
    let path =
        |name: &str| PathBuf::from(std::env::var(name).unwrap_or_else(|_| panic!("set {name}")));
    ModelFiles {
        server: path("SWOOPLET_SERVER"),
        model: path("SWOOPLET_MODEL"),
        projector: path("SWOOPLET_MMPROJ"),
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
                element(11, "AXButton", "New", None),
                element(12, "AXButton", "Open", None),
                element(13, "AXButton", "Save", None),
                element(14, "AXTextField", "Search", None),
                element(15, "AXCheckBox", "Dark mode", Some("0")),
                element(16, "AXSlider", "Volume", Some("30")),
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
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "starts the real Swooplet model; set SWOOPLET_SERVER, SWOOPLET_MODEL and SWOOPLET_MMPROJ"]
async fn live_model_grounds_commands_on_the_element_list() {
    let server = LlamaServer::start(&files()).await.unwrap();
    let planner = SwoopletPlanner::new(server.client(), Arc::new(Apps));
    let first = |actions: &[Action]| actions.first().cloned();
    for (goal, expected) in [
        ("click the Open button", Target::element(12)),
        ("turn on dark mode", Target::element(15)),
    ] {
        let outcome = planner.plan(&request(goal)).await.unwrap();
        println!(
            "{goal}: {:?} in {:.0} ms ({:?})",
            outcome.reply.actions, outcome.wall_ms, outcome.reasoning
        );
        assert!(
            matches!(first(&outcome.reply.actions), Some(Action::Click { target, .. }) if target == expected),
            "{goal}: {:?}",
            outcome.reply.actions
        );
        assert!(matches!(
            outcome.reply.actions.last(),
            Some(Action::Done { .. })
        ));
    }
    let opened = planner.plan(&request("open WhatsApp")).await.unwrap();
    assert_eq!(
        first(&opened.reply.actions),
        Some(Action::OpenApp {
            name: "WhatsApp".into()
        })
    );
    let seen = planner
        .plan(&request("what color is the screen?"))
        .await
        .unwrap();
    println!("tell: {:?} in {:.0} ms", seen.reply.actions, seen.wall_ms);
    assert!(
        matches!(seen.reply.actions.last(), Some(Action::Done { summary }) if !summary.is_empty())
    );
    assert!(server.running().await);
    server.stop().await;
    assert!(!server.running().await);
}
