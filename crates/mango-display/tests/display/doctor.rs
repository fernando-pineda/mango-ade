use std::os::unix::fs::symlink;

use mango_display::family::{Action, Check, DisplayError, DisplayRequest, DisplayResponse};
use mango_protocol::core::{Core, CoreRequest, CoreResponse};

use crate::apps::FixtureApps;
use crate::support::{Harness, IDLE_NEVER, TempDir, agent, check, run_child};

const WITHOUT_XVFB: [&str; 4] = ["systemd-run", "systemctl", "true", "google-chrome"];
const WITHOUT_SYSTEMD: [&str; 3] = ["Xvfb", "true", "google-chrome"];

#[tokio::test]
async fn doctor_reports_a_complete_stack() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(true).await {
        return;
    }
    let report = harness.doctor().await;
    assert_eq!(*check(&report, "user-namespaces"), Check::Ok);
    assert!(harness.displays().await.is_empty());
}

#[test]
fn missing_xvfb_is_reported() {
    if std::env::var_os("CI").is_some() {
        return;
    }
    let bin = tool_dir(&WITHOUT_XVFB);
    run_child("doctor::child_without_xvfb", &[("PATH", bin.path().into())]);
}

#[test]
fn missing_systemd_is_reported() {
    if std::env::var_os("CI").is_some() {
        return;
    }
    let bin = tool_dir(&WITHOUT_SYSTEMD);
    run_child(
        "doctor::child_without_systemd",
        &[("PATH", bin.path().into())],
    );
}

#[test]
fn ambient_display_is_ignored() {
    if std::env::var_os("CI").is_some() {
        return;
    }
    let fixture = FixtureApps::new();
    let mut env = fixture.env();
    env.push(("DISPLAY", ":9999".into()));
    env.push(("WAYLAND_DISPLAY", "wayland-nonexistent".into()));
    run_child("apps::child_launches_with_hostile_environment", &env);
}

#[tokio::test]
#[ignore = "run by doctor::missing_xvfb_is_reported with a PATH without Xvfb"]
async fn child_without_xvfb() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    let act = DisplayRequest::Act {
        target: agent(1),
        action: Action::Screenshot,
    };
    assert_eq!(
        harness.request(act).await,
        DisplayResponse::Error(DisplayError::Unavailable(
            "Xvfb not found in PATH".to_owned()
        ))
    );
    let report = harness.doctor().await;
    assert_eq!(
        *check(&report, "xvfb"),
        Check::Missing("display stack unavailable: Xvfb not found in PATH".to_owned())
    );
    assert_eq!(*check(&report, "systemd-scope"), Check::Ok);
    assert_eq!(
        harness
            .client
            .request::<Core>(CoreRequest::Ping)
            .await
            .unwrap(),
        CoreResponse::Pong
    );
}

#[tokio::test]
#[ignore = "run by doctor::missing_systemd_is_reported with a PATH without systemd"]
async fn child_without_systemd() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    let act = DisplayRequest::Act {
        target: agent(1),
        action: Action::Screenshot,
    };
    assert_eq!(
        harness.request(act).await,
        DisplayResponse::Error(DisplayError::Unavailable(
            "systemd-run not found in PATH".to_owned()
        ))
    );
    let report = harness.doctor().await;
    assert_eq!(*check(&report, "xvfb"), Check::Ok);
    assert_eq!(
        *check(&report, "systemd-scope"),
        Check::Missing("display stack unavailable: systemd-run not found in PATH".to_owned())
    );
    assert_eq!(
        *check(&report, "xtest"),
        Check::Missing("needs Xvfb and a systemd user scope".to_owned())
    );
    assert_eq!(
        harness
            .client
            .request::<Core>(CoreRequest::Ping)
            .await
            .unwrap(),
        CoreResponse::Pong
    );
}

fn tool_dir(tools: &[&str]) -> TempDir {
    let bin = TempDir::new();
    for tool in tools {
        symlink(which(tool), bin.path().join(tool)).unwrap();
    }
    bin
}

fn which(tool: &str) -> std::path::PathBuf {
    let path = std::env::var_os("PATH").unwrap();
    std::env::split_paths(&path)
        .map(|dir| dir.join(tool))
        .find(|candidate| candidate.is_file())
        .unwrap_or_else(|| panic!("{tool} not found"))
}
