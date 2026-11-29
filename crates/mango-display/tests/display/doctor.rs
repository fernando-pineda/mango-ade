use std::os::unix::fs::symlink;
use std::process::Command;

use mango_display::family::{Action, Check, DisplayError, DisplayRequest, DisplayResponse};
use mango_protocol::core::{Core, CoreRequest, CoreResponse};

use crate::support::{Harness, IDLE_NEVER, TempDir, agent};

const WITHOUT_XVFB: [&str; 4] = ["systemd-run", "systemctl", "true", "google-chrome"];
const WITHOUT_SYSTEMD: [&str; 3] = ["Xvfb", "true", "google-chrome"];

#[tokio::test]
async fn doctor_reports_a_complete_stack() {
    let mut harness = Harness::start(IDLE_NEVER).await;
    if !harness.has_stack(true).await {
        return;
    }
    let report = harness.doctor().await;
    assert_eq!(report.user_namespaces, Check::Ok);
    assert!(harness.displays().await.is_empty());
}

#[test]
fn missing_xvfb_is_reported() {
    if std::env::var_os("CI").is_some() {
        return;
    }
    let bin = tool_dir(&WITHOUT_XVFB);
    run_child(
        "doctor::child_without_xvfb",
        &[("PATH", bin.path().as_os_str())],
    );
}

#[test]
fn missing_systemd_is_reported() {
    if std::env::var_os("CI").is_some() {
        return;
    }
    let bin = tool_dir(&WITHOUT_SYSTEMD);
    run_child(
        "doctor::child_without_systemd",
        &[("PATH", bin.path().as_os_str())],
    );
}

#[test]
fn ambient_display_is_ignored() {
    if std::env::var_os("CI").is_some() {
        return;
    }
    run_child(
        "apps::child_launches_with_hostile_environment",
        &[
            ("DISPLAY", ":9999".as_ref()),
            ("WAYLAND_DISPLAY", "wayland-nonexistent".as_ref()),
        ],
    );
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
        report.xvfb,
        Check::Missing("display stack unavailable: Xvfb not found in PATH".to_owned())
    );
    assert_eq!(report.systemd_scope, Check::Ok);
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
    assert_eq!(report.xvfb, Check::Ok);
    assert_eq!(
        report.systemd_scope,
        Check::Missing("display stack unavailable: systemd-run not found in PATH".to_owned())
    );
    assert_eq!(
        report.xtest,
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

fn run_child(test: &str, env: &[(&str, &std::ffi::OsStr)]) {
    let output = Command::new(std::env::current_exe().unwrap())
        .args(["--ignored", "--exact", test, "--nocapture"])
        .envs(env.iter().copied())
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{test} failed:\n{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(String::from_utf8_lossy(&output.stdout).contains("1 passed"));
}
