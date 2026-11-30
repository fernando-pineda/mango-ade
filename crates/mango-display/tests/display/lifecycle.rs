use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::Duration;

use mango_display::family::{
    Action, Display, DisplayError, DisplayRequest, DisplayResponse, Point, Target,
};

use crate::support::{
    Harness, IDLE_NEVER, agent, cgroup_of, instance, is_running, pids_in, wait_until,
};

const IDLE_SHORT: Duration = Duration::from_secs(2);
const LONG_TEXT: usize = 400;
const SETTLE: Duration = Duration::from_millis(300);

#[tokio::test]
async fn close_leaves_no_process() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(false).await {
        return;
    }
    harness.screenshot(agent(1)).await;
    let cgroup = cgroup_of(&harness.display(agent(1)).await.slice);
    let pids = pids_in(&cgroup);
    assert!(!pids.is_empty());

    harness.close(agent(1)).await;

    assert!(pids.iter().all(|pid| !is_running(*pid)));
    assert!(!cgroup.exists());
    assert!(!harness.state.join("displays/s1").exists());
    assert_eq!(
        harness
            .request(DisplayRequest::Close { target: agent(1) })
            .await,
        DisplayResponse::Error(DisplayError::NotOpen(agent(1)))
    );
}

#[tokio::test]
async fn closing_a_busy_display_does_not_block_other_displays() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(false).await {
        return;
    }
    harness.screenshot(agent(1)).await;
    harness.screenshot(agent(2)).await;
    let slice = harness.display(agent(1)).await.slice;
    let cgroup = cgroup_of(&slice);
    let mut lingering_app = Command::new("systemd-run")
        .args(["--user", "--scope", "--quiet", "--collect"])
        .arg(format!("--slice={slice}"))
        .args(["--", "sleep", "600"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    wait_until(|| pids_in(&cgroup).contains(&lingering_app.id())).await;
    let mut typist = harness.another_client().await;
    let mut closer = harness.another_client().await;
    let long_typing = tokio::spawn(async move {
        let typing = DisplayRequest::Act {
            target: agent(1),
            action: Action::Type("a".repeat(LONG_TEXT)),
        };
        typist.request::<Display>(typing).await
    });
    tokio::time::sleep(SETTLE).await;
    let closing = tokio::spawn(async move {
        let close = DisplayRequest::Close { target: agent(1) };
        closer.request::<Display>(close).await
    });
    tokio::time::sleep(SETTLE).await;

    harness.screenshot(agent(2)).await;

    assert!(!closing.is_finished());
    assert_eq!(closing.await.unwrap().unwrap(), DisplayResponse::Closed);
    wait_until(|| lingering_app.try_wait().unwrap().is_some()).await;
    long_typing.await.unwrap().unwrap();
}

#[tokio::test]
async fn restart_adopts_open_displays() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(false).await {
        return;
    }
    harness
        .act(agent(1), Action::MouseMove(Point { x: 321, y: 123 }))
        .await;
    let before = harness.display(agent(1)).await;
    let cgroup = cgroup_of(&before.slice);
    let pids = pids_in(&cgroup);

    harness.restart(IDLE_NEVER).await;

    assert_eq!(harness.displays().await, [before]);
    assert_eq!(pids_in(&cgroup), pids);
    assert_eq!(harness.cursor(agent(1)).await, Point { x: 321, y: 123 });
    harness.close(agent(1)).await;
    assert!(pids.iter().all(|pid| !is_running(*pid)));
}

#[tokio::test]
async fn restart_stops_unrecorded_slices() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(false).await {
        return;
    }
    harness.screenshot(agent(1)).await;
    let cgroup = cgroup_of(&harness.display(agent(1)).await.slice);
    let pids = pids_in(&cgroup);
    let state_file = harness.state.join("state.json");
    let mut state: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&state_file).unwrap()).unwrap();
    state["displays"] = serde_json::json!([]);
    std::fs::write(&state_file, serde_json::to_vec(&state).unwrap()).unwrap();

    harness.restart(IDLE_NEVER).await;

    assert!(harness.displays().await.is_empty());
    assert!(pids.iter().all(|pid| !is_running(*pid)));
    assert!(!cgroup.exists());
}

#[tokio::test]
async fn restart_refuses_a_foreign_server_on_the_recorded_number() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(false).await {
        return;
    }
    harness.screenshot(agent(1)).await;
    let display = harness.display(agent(1)).await;
    let stopped = Command::new("systemctl")
        .args(["--user", "stop", &display.slice])
        .status()
        .unwrap();
    assert!(stopped.success());
    let socket = PathBuf::from(format!("/tmp/.X11-unix/X{}", display.number));
    wait_until(|| !socket.exists()).await;
    let mut foreign = Command::new("systemd-run")
        .args(["--user", "--scope", "--quiet", "--collect"])
        .arg(format!(
            "--slice=mango-{}_foreign.slice",
            instance(&harness.state)
        ))
        .args([
            "--",
            "Xvfb",
            &format!(":{}", display.number),
            "-nolisten",
            "tcp",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    wait_until(|| socket.exists()).await;

    harness.restart(IDLE_NEVER).await;

    assert!(harness.displays().await.is_empty());
    assert!(!harness.state.join("displays/s1").exists());
    wait_until(|| foreign.try_wait().unwrap().is_some()).await;
}

#[tokio::test]
async fn idle_agent_display_closes_but_owner_stays() {
    let mut harness = Harness::start(IDLE_SHORT).await;
    if !harness.has_stack(false).await {
        return;
    }
    harness.screenshot(agent(1)).await;
    let cgroup = cgroup_of(&harness.display(agent(1)).await.slice);
    let pids = pids_in(&cgroup);
    harness.screenshot(Target::Owner).await;

    tokio::time::sleep(IDLE_SHORT * 2).await;
    wait_until(|| pids.iter().all(|pid| !is_running(*pid))).await;

    let displays = harness.displays().await;
    assert_eq!(displays.len(), 1);
    assert_eq!(displays[0].target, Target::Owner);
    assert_eq!(harness.screenshot(Target::Owner).await.width, 1280);
    harness.close(Target::Owner).await;
}
