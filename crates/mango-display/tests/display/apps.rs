use mango_display::family::{DisplayError, DisplayRequest, DisplayResponse};

use crate::support::{Harness, IDLE_NEVER, agent, cgroup_of, is_running, pids_in, wait_until};

const XTERM: &str = "debian-xterm.desktop";

#[tokio::test]
async fn lists_and_launches_desktop_apps() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(false).await {
        return;
    }
    let DisplayResponse::Apps(apps) = harness.request(DisplayRequest::Apps).await else {
        panic!("apps failed");
    };
    let xterm = apps
        .iter()
        .find(|app| app.id == XTERM)
        .expect("xterm is installed");
    assert_eq!(
        (xterm.name.as_str(), xterm.exec.as_str()),
        ("XTerm", "xterm")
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
            app: XTERM.to_owned(),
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
    assert!(lit > 0, "xterm never drew on the agent display");
    let cgroup = cgroup_of(&harness.display(agent(1)).await.slice);
    let pids = pids_in(&cgroup);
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
