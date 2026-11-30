use std::ffi::OsString;

use mango_display::family::{App, DisplayError, DisplayRequest, DisplayResponse};
use mango_protocol::session::SessionId;

use crate::support::{
    Harness, IDLE_NEVER, TempDir, agent, cgroup_of, is_running, pids_in, run_child, wait_until,
};

const FIXTURE_ID: &str = "mango-test-terminal.desktop";
const FIXTURE_NAME: &str = "Mango Test Terminal";
const FIXTURE_EXEC: &str = r#"xterm -T "Mango test" %u"#;

pub struct FixtureApps {
    dir: TempDir,
}

impl FixtureApps {
    pub fn new() -> Self {
        let dir = TempDir::new();
        let applications = dir.path().join("home/applications");
        std::fs::create_dir_all(&applications).unwrap();
        std::fs::create_dir_all(dir.path().join("system")).unwrap();
        std::fs::write(
            applications.join(FIXTURE_ID),
            format!(
                "[Desktop Entry]\nType=Application\nName={FIXTURE_NAME}\nExec={FIXTURE_EXEC}\n"
            ),
        )
        .unwrap();
        Self { dir }
    }

    pub fn env(&self) -> Vec<(&'static str, OsString)> {
        vec![
            ("XDG_DATA_HOME", self.dir.path().join("home").into()),
            ("XDG_DATA_DIRS", self.dir.path().join("system").into()),
        ]
    }
}

#[test]
fn lists_and_launches_desktop_apps() {
    let fixture = FixtureApps::new();
    run_child(
        "apps::child_lists_and_launches_desktop_apps",
        &fixture.env(),
    );
}

#[tokio::test]
#[ignore = "run by apps::lists_and_launches_desktop_apps with a fixture XDG data dir"]
async fn child_lists_and_launches_desktop_apps() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(false).await {
        return;
    }
    assert_eq!(
        harness.request(DisplayRequest::Apps).await,
        DisplayResponse::Apps(vec![App {
            id: FIXTURE_ID.to_owned(),
            name: FIXTURE_NAME.to_owned(),
            icon: None,
            exec: FIXTURE_EXEC.to_owned(),
        }])
    );

    launch_and_see(&mut harness).await;
    assert_eq!(
        harness
            .request(DisplayRequest::LaunchApp {
                target: agent(1),
                app: "missing.desktop".to_owned(),
            })
            .await,
        DisplayResponse::Error(DisplayError::UnknownApp("missing.desktop".to_owned()))
    );
}

pub async fn launch_and_see(harness: &mut Harness) {
    let launched = harness
        .request(DisplayRequest::LaunchApp {
            target: agent(1),
            app: FIXTURE_ID.to_owned(),
        })
        .await;
    assert_eq!(launched, DisplayResponse::Launched);
    let mut lit = 0;
    for _ in 0..100 {
        lit = harness.screenshot(agent(1)).await.lit_pixels();
        if lit > 0 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    assert!(lit > 0, "the fixture app never drew on the agent display");
    let cgroup = cgroup_of(&harness.display(agent(1)).await.slice);
    let pids = pids_in(&cgroup);
    assert!(!pids.is_empty());
    let attributed: Vec<_> = pids
        .iter()
        .map(|pid| (*pid, harness.service.agent_running(*pid)))
        .collect();
    assert!(
        attributed
            .iter()
            .any(|(_, session)| *session == Some(SessionId(1)))
    );
    for (pid, session) in attributed {
        assert!(
            session == Some(SessionId(1)) || !is_running(pid),
            "pid {pid} is {session:?}"
        );
    }
    assert_eq!(harness.service.agent_running(std::process::id()), None);
    harness.close(agent(1)).await;
    wait_until(|| pids.iter().all(|pid| !is_running(*pid))).await;
}

#[tokio::test]
#[ignore = "run by doctor::ambient_display_is_ignored with a hostile environment"]
async fn child_launches_with_hostile_environment() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    assert_eq!(std::env::var("DISPLAY").unwrap(), ":9999");
    launch_and_see(&mut harness).await;
}
