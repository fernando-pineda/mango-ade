use std::time::Duration;

use mango_protocol::session::{AgentState, ReportedStatus, Session, SessionId, SessionRequest};
use tokio::time::Instant;

use crate::support::{Host, attach, output_until, snapshot_containing};

const SAMPLE: Duration = Duration::from_millis(50);
const LIMIT: Duration = Duration::from_secs(15);

async fn state(host: &Host, session: SessionId) -> Option<AgentState> {
    host.list()
        .await
        .into_iter()
        .find(|info| info.id == session)
        .and_then(|info| info.status)
        .map(|status| status.state)
}

async fn state_until(host: &Host, session: SessionId, expected: Option<AgentState>) -> Duration {
    let start = Instant::now();
    while start.elapsed() < LIMIT {
        if state(host, session).await == expected {
            return start.elapsed();
        }
        tokio::time::sleep(SAMPLE).await;
    }
    panic!("session {} never reached {expected:?}", session.0);
}

async fn report(host: &Host, session: SessionId, state: AgentState, text: &str) {
    let mut client = host.client().await;
    client
        .request::<Session>(SessionRequest::Status {
            session,
            state,
            text: Some(text.to_owned()),
        })
        .await
        .unwrap();
}

#[tokio::test]
async fn output_reads_working_and_quiet_reads_idle() {
    let mut host = Host::start().await;
    let info = host
        .create(
            None,
            "agent",
            "i=0; while [ $i -lt 30 ]; do echo tick$i; sleep 0.1; i=$((i+1)); done; exec cat",
        )
        .await;
    state_until(&host, info.id, Some(AgentState::Working)).await;
    let quiet = state_until(&host, info.id, None).await;
    assert!(quiet > Duration::from_secs(4), "{quiet:?}");
}

#[tokio::test]
async fn a_spinner_stays_working_and_a_clock_never_does() {
    let mut host = Host::start().await;
    let spinner = host
        .create(
            None,
            "spinner",
            "while true; do printf '-\\b'; sleep 0.1; done",
        )
        .await;
    let clock = host
        .create(None, "clock", "while true; do date +%T; sleep 1; done")
        .await;
    state_until(&host, spinner.id, Some(AgentState::Working)).await;
    let end = Instant::now() + Duration::from_secs(6);
    while Instant::now() < end {
        assert_eq!(state(&host, spinner.id).await, Some(AgentState::Working));
        assert_eq!(state(&host, clock.id).await, None);
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}

#[tokio::test]
async fn the_holder_answers_the_query_and_follows_program_reports() {
    let mut host = Host::start().await;
    let script = "stty -icanon -echo min 0 time 20; printf '\\033]7501;?\\033\\\\'; \
        reply=$(dd bs=256 count=1 2>/dev/null); printf 'got %s\\n' \"$reply\" | tr '\\033' E; \
        stty icanon; \
        for report in 'state=working\\033\\\\' 'state=blocked:kind=permission\\007' \
            'state=done\\033\\\\' 'state=clear\\007'; do \
            read step; printf \"\\033]7501;$report\"; echo reported; \
        done; exec cat";
    let info = host.create(None, "agent", script).await;
    let mut client = host.client().await;
    let (_, mut events) = attach(&mut client, info.id, 80, 24).await;
    output_until(
        &mut events,
        b"got E]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth",
    )
    .await;
    for expected in [
        Some(AgentState::Working),
        Some(AgentState::Waiting),
        Some(AgentState::Done),
        None,
    ] {
        host.input(info.id, b"\n").await;
        state_until(&host, info.id, expected).await;
    }
}

#[tokio::test]
async fn a_short_lived_reporter_stops_counting_when_the_shell_returns() {
    let mut host = Host::start().await;
    let info = host.create(None, "shell", "exec sh -i").await;
    host.input(
        info.id,
        b"sh -c 'printf \"\\033]7501;state=working\\007\"; sleep 0.2'\n",
    )
    .await;
    state_until(&host, info.id, Some(AgentState::Working)).await;
    let idle = state_until(&host, info.id, None).await;
    assert!(idle < Duration::from_secs(3), "{idle:?}");
}

#[tokio::test]
async fn repaints_after_resizing_do_not_read_working() {
    let mut host = Host::start().await;
    let info = host
        .create(
            None,
            "agent",
            "trap 'echo repainted' WINCH; echo trapped; while true; do sleep 0.02; done",
        )
        .await;
    snapshot_containing(&host, info.id, 80, 24, b"trapped").await;
    let mut watcher = host.client().await;
    let (_, mut events) = attach(&mut watcher, info.id, 80, 24).await;
    let mut client = host.client().await;
    for cols in 60..72 {
        client
            .request::<Session>(SessionRequest::Resize {
                session: info.id,
                cols,
                rows: 24,
            })
            .await
            .unwrap();
        output_until(&mut events, b"repainted").await;
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(state(&host, info.id).await, None);
    }
}

#[tokio::test]
async fn a_report_holds_until_the_terminal_moves_on() {
    let mut host = Host::start().await;
    let script = "while true; do i=0; while [ $i -lt 20 ]; do echo x$i; sleep 0.1; i=$((i+1)); done; read step; done";
    let info = host.create(None, "agent", script).await;
    state_until(&host, info.id, Some(AgentState::Working)).await;
    report(&host, info.id, AgentState::Waiting, "approve?").await;
    assert_eq!(
        host.list().await[0].status,
        Some(ReportedStatus {
            state: AgentState::Waiting,
            text: Some("approve?".to_owned()),
        })
    );
    tokio::time::sleep(Duration::from_secs(7)).await;
    assert_eq!(state(&host, info.id).await, Some(AgentState::Waiting));
    host.input(info.id, b"\n").await;
    state_until(&host, info.id, Some(AgentState::Working)).await;
    state_until(&host, info.id, None).await;
}

#[tokio::test]
async fn a_program_report_survives_a_daemon_restart() {
    let mut host = Host::start().await;
    let info = host
        .create(
            None,
            "agent",
            "printf '\\033]7501;state=done\\033\\\\'; exec cat",
        )
        .await;
    state_until(&host, info.id, Some(AgentState::Done)).await;
    host.kill_daemon();
    host.start_daemon().await;
    assert_eq!(state(&host, info.id).await, Some(AgentState::Done));
}

#[tokio::test]
async fn an_exited_session_that_reported_stays_done() {
    let mut host = Host::start().await;
    let script =
        "read step; i=0; while [ $i -lt 20 ]; do echo x$i; sleep 0.1; i=$((i+1)); done; read step";
    let info = host.create(None, "agent", script).await;
    report(&host, info.id, AgentState::Done, "first part").await;
    host.input(info.id, b"\n").await;
    state_until(&host, info.id, Some(AgentState::Working)).await;
    host.input(info.id, b"\n").await;
    let start = Instant::now();
    while host.list().await[0].pid != 0 {
        assert!(start.elapsed() < LIMIT, "session never exited");
        tokio::time::sleep(SAMPLE).await;
    }
    assert_eq!(state(&host, info.id).await, Some(AgentState::Done));
}
