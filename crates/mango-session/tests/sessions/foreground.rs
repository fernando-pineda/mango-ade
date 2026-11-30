use std::os::unix::fs::PermissionsExt;
use std::time::Duration;

use mango_protocol::session::SessionId;

use crate::support::{Host, TempDir};

const WAIT_STEPS: usize = 100;
const WAIT_STEP: Duration = Duration::from_millis(100);

async fn program_becomes(host: &Host, session: SessionId, expected: &str) {
    let mut last = None;
    for _ in 0..WAIT_STEPS {
        last = host
            .list()
            .await
            .into_iter()
            .find(|info| info.id == session)
            .and_then(|info| info.program);
        if last.as_deref() == Some(expected) {
            return;
        }
        tokio::time::sleep(WAIT_STEP).await;
    }
    panic!("foreground program stayed {last:?}, expected {expected}");
}

#[tokio::test]
async fn foreground_program_follows_a_program_started_and_exited_in_the_session() {
    let mut host = Host::start().await;
    let info = host.create(None, "agent", "exec sh -i").await;
    program_becomes(&host, info.id, "sh").await;
    host.input(info.id, b"sleep 30\n").await;
    program_becomes(&host, info.id, "sleep").await;
    host.input(info.id, b"\x03").await;
    program_becomes(&host, info.id, "sh").await;
}

#[tokio::test]
async fn a_script_run_by_its_interpreter_is_named_after_the_script() {
    let dir = TempDir::new();
    let script = dir.path().join("long-task.sh");
    std::fs::write(&script, "#!/bin/sh\nsleep 30\n").unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    let mut host = Host::start().await;
    let info = host.create(None, "agent", "exec sh -i").await;
    program_becomes(&host, info.id, "sh").await;
    host.input(info.id, format!("{}\n", script.display()).as_bytes())
        .await;
    program_becomes(&host, info.id, "long-task").await;
}

#[tokio::test]
async fn a_file_argument_that_is_not_a_script_for_the_program_keeps_the_program_name() {
    let dir = TempDir::new();
    let script = dir.path().join("deploy.sh");
    std::fs::write(&script, "#!/bin/sh\necho deploy\n").unwrap();
    let mut host = Host::start().await;
    let info = host.create(None, "agent", "exec sh -i").await;
    program_becomes(&host, info.id, "sh").await;
    host.input(
        info.id,
        format!("tail -f {}\n", script.display()).as_bytes(),
    )
    .await;
    program_becomes(&host, info.id, "tail").await;
}

#[tokio::test]
async fn a_fifo_argument_does_not_block_the_holder() {
    let dir = TempDir::new();
    let fifo = dir.path().join("pipe");
    let made = std::process::Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap();
    assert!(made.success());
    let mut host = Host::start().await;
    let info = host.create(None, "agent", "exec sh -i").await;
    program_becomes(&host, info.id, "sh").await;
    host.input(info.id, format!("cat {}\n", fifo.display()).as_bytes())
        .await;
    program_becomes(&host, info.id, "cat").await;
    host.input(info.id, b"\x03").await;
    program_becomes(&host, info.id, "sh").await;
}

#[tokio::test]
async fn exec_of_another_program_in_the_same_process_changes_the_name() {
    let mut host = Host::start().await;
    let info = host.create(None, "agent", "exec sh -i").await;
    program_becomes(&host, info.id, "sh").await;
    host.input(info.id, b"exec sleep 30\n").await;
    program_becomes(&host, info.id, "sleep").await;
}
