use std::os::unix::process::CommandExt;
use std::process::Command;
use std::time::Duration;

use mango_protocol::session::{SessionInfo, SessionResponse};

use crate::support::{
    Host, Rendered, attach, contains, is_alive, output_until, snapshot_containing, wait_until,
};

const LINES: usize = 3000;

fn tree(sessions: &[SessionInfo]) -> Vec<SessionInfo> {
    sessions
        .iter()
        .map(|info| SessionInfo {
            pid: 0,
            last_activity_ms: 0,
            program: None,
            status: None,
            ..info.clone()
        })
        .collect()
}

fn numbered_lines(log: &[u8]) -> Vec<usize> {
    String::from_utf8_lossy(log)
        .split('\n')
        .filter_map(|line| line.trim_end_matches('\r').strip_prefix("line"))
        .map(|number| number.parse().unwrap())
        .collect()
}

#[tokio::test]
async fn sessions_survive_a_daemon_killed_mid_output_without_losing_a_byte() {
    let mut host = Host::start().await;
    let script = format!(
        "echo pid=$$; i=0; while [ $i -lt {LINES} ]; do echo line$i; i=$((i+1)); [ $((i % 50)) -eq 0 ] && sleep 0.05; done; echo finished; exec cat"
    );
    let agent = host.create(None, "agent", &script).await;
    let child = host.create(Some(agent.id), "child", "exec cat").await;
    let before = host.list().await;
    {
        let mut client = host.client().await;
        let (_, mut events) = attach(&mut client, agent.id, 80, 24).await;
        output_until(&mut events, b"line200\r\n").await;
    }

    host.kill_daemon();
    tokio::time::sleep(Duration::from_millis(800)).await;
    host.start_daemon().await;

    let after = host.list().await;
    assert_eq!(tree(&after), tree(&before));
    assert_eq!(after[0].pid, agent.pid);
    assert_eq!(after[1].pid, child.pid);
    assert!(is_alive(agent.pid));
    assert!(is_alive(child.pid));

    let log = host
        .wait_scrollback(agent.id, |log| contains(log, b"finished\r\n"))
        .await;
    assert!(log.starts_with(format!("pid={}\r\n", agent.pid).as_bytes()));
    assert_eq!(numbered_lines(&log), (0..LINES).collect::<Vec<_>>());
    assert!(contains(&log, b"finished\r\n"));

    let mut client = host.client().await;
    let (_, mut events) = attach(&mut client, agent.id, 80, 24).await;
    host.input(agent.id, b"still here\n").await;
    output_until(&mut events, b"still here\r\nstill here\r\n").await;
}

#[tokio::test]
async fn after_a_reboot_the_tree_is_restored_and_every_command_runs_again() {
    let mut host = Host::start().await;
    let script = "echo boot-$MANGO_SESSION-${MANGO_PARENT:-top}; exec cat";
    let agent = host.create(None, "agent", script).await;
    let child = host.create(Some(agent.id), "child", script).await;
    snapshot_containing(&host, child.id, 80, 24, b"boot-").await;
    let before = host.list().await;

    host.kill_daemon();
    for info in [&agent, &child] {
        let holder = host.holder_of(info.pid).unwrap();
        host.kill_session_processes(info.pid);
        wait_until(|| !is_alive(info.pid) && !is_alive(holder)).await;
    }
    host.start_daemon().await;

    let after = host.list().await;
    assert_eq!(tree(&after), tree(&before));
    for (old, new) in before.iter().zip(&after) {
        assert_ne!(new.pid, old.pid);
        assert!(is_alive(new.pid));
    }
    let marker = format!("boot-{}-{}", child.id.0, agent.id.0);
    snapshot_containing(&host, child.id, 80, 24, marker.as_bytes()).await;
    let log = String::from_utf8(host.scrollback(child.id).await).unwrap();
    assert_eq!(log.matches(&marker).count(), 2);
}

#[tokio::test]
async fn scrollback_is_readable_in_ranges_after_a_restart() {
    let mut host = Host::start().await;
    let agent = host
        .create(
            None,
            "agent",
            "i=0; while [ $i -lt 500 ]; do echo line$i; i=$((i+1)); done; exec cat",
        )
        .await;
    snapshot_containing(&host, agent.id, 80, 24, b"line499").await;
    let before = host.scrollback(agent.id).await;

    host.kill_daemon();
    host.start_daemon().await;

    let after = host.scrollback(agent.id).await;
    assert_eq!(after, before);
    assert_eq!(numbered_lines(&after), (0..500).collect::<Vec<_>>());
    let mut client = host.client().await;
    let response = client
        .request::<mango_protocol::session::Session>(
            mango_protocol::session::SessionRequest::Scrollback {
                session: agent.id,
                start: 7,
                len: 5,
            },
        )
        .await
        .unwrap();
    assert_eq!(
        response,
        mango_protocol::session::SessionResponse::Scrollback {
            start: 7,
            bytes: before[7..12].to_vec(),
            total: before.len() as u64,
        }
    );
}

#[tokio::test]
async fn a_holder_killed_alone_is_replaced_and_the_old_process_ended() {
    let mut host = Host::start().await;
    let agent = host
        .create(
            None,
            "agent",
            "trap '' HUP; echo started-$MANGO_SESSION; exec cat",
        )
        .await;
    let holder = host.holder_of(agent.pid).unwrap();
    kill_session_processes_holder_only(holder);
    wait_until(|| !is_alive(agent.pid)).await;

    let replaced = loop {
        let sessions = host.list().await;
        if sessions[0].pid != agent.pid {
            break sessions[0].clone();
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    };
    assert!(is_alive(replaced.pid));
    let snapshot = snapshot_containing(&host, agent.id, 80, 24, b"started-").await;
    assert_eq!(
        Rendered::new(&snapshot).row(0),
        format!("started-{}", agent.id.0)
    );
}

#[tokio::test]
async fn teardown_spares_a_process_whose_parent_is_not_a_holder() {
    let host = Host::start().await;
    let mut stray = Command::new("sleep")
        .arg("600")
        .process_group(0)
        .spawn()
        .unwrap();

    let owned = host.owns(stray.id());
    host.end_owned();

    tokio::time::sleep(Duration::from_millis(100)).await;
    let alive = matches!(stray.try_wait(), Ok(None));
    stray.kill().unwrap();
    stray.wait().unwrap();
    assert!(!owned);
    assert!(alive);
}

#[tokio::test]
async fn teardown_proves_the_holder_and_group_of_its_own_session() {
    let mut host = Host::start().await;
    let agent = host.create(None, "agent", "exec cat").await;

    wait_until(|| host.holder_of(agent.pid).is_some()).await;
    let holder = host.holder_of(agent.pid).unwrap();
    assert!(host.owns(holder));
    assert!(host.owns(agent.pid));

    host.end_owned();
    assert!(!is_alive(holder));
    assert!(!is_alive(agent.pid));
}

fn kill_session_processes_holder_only(holder: u32) {
    let pid = rustix::process::Pid::from_raw(holder as i32).unwrap();
    rustix::process::kill_process(pid, rustix::process::Signal::KILL).unwrap();
}

#[tokio::test]
async fn a_rename_survives_a_daemon_restart() {
    let mut host = Host::start().await;
    let agent = host.create(None, "agent", "exec cat").await;
    assert_eq!(
        host.rename(agent.id, "renamed").await,
        SessionResponse::Accepted
    );

    host.kill_daemon();
    host.start_daemon().await;

    let after = host.list().await;
    assert_eq!(after.len(), 1);
    assert_eq!(after[0].id, agent.id);
    assert_eq!(after[0].name, "renamed");
}
