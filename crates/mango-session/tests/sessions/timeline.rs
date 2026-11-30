use std::time::Duration;

use mango_protocol::session::{
    AgentState, ReportedStatus, SessionError, SessionId, SessionResponse, TimelineEntry,
    TimelineEvent,
};

use crate::support::{Host, wait_gone};

const EXIT_STEP: Duration = Duration::from_millis(20);
const EXIT_STEPS: usize = 500;

fn status(state: AgentState, text: Option<&str>) -> TimelineEvent {
    TimelineEvent::Status(ReportedStatus {
        state,
        text: text.map(str::to_owned),
    })
}

fn events(response: SessionResponse) -> Vec<TimelineEvent> {
    match response {
        SessionResponse::Timeline(entries) => {
            entries.into_iter().map(|entry| entry.event).collect()
        }
        other => panic!("unexpected timeline response {other:?}"),
    }
}

fn entries(response: SessionResponse) -> Vec<TimelineEntry> {
    match response {
        SessionResponse::Timeline(entries) => entries,
        other => panic!("unexpected timeline response {other:?}"),
    }
}

#[tokio::test]
async fn status_changes_are_listed_in_order_and_repeated_reports_add_nothing() {
    let mut host = Host::start().await;
    let agent = host.create(None, "agent", "exec cat").await;

    host.report(agent.id, AgentState::Working, None).await;
    host.report(agent.id, AgentState::Working, None).await;
    host.report(agent.id, AgentState::Waiting, Some("approve the plan"))
        .await;
    host.report(agent.id, AgentState::Waiting, Some("approve the plan"))
        .await;
    host.report(agent.id, AgentState::Done, None).await;

    let listed = entries(host.timeline(agent.id, 100).await);
    assert_eq!(
        listed
            .iter()
            .map(|entry| entry.event.clone())
            .collect::<Vec<_>>(),
        vec![
            status(AgentState::Working, None),
            status(AgentState::Waiting, Some("approve the plan")),
            status(AgentState::Done, None),
        ]
    );
    assert!(listed.windows(2).all(|pair| pair[0].at_ms <= pair[1].at_ms));
}

#[tokio::test]
async fn a_new_text_for_the_same_state_is_a_new_entry() {
    let mut host = Host::start().await;
    let agent = host.create(None, "agent", "exec cat").await;

    host.report(agent.id, AgentState::Working, Some("tests"))
        .await;
    host.report(agent.id, AgentState::Working, Some("build"))
        .await;

    assert_eq!(
        events(host.timeline(agent.id, 100).await),
        vec![
            status(AgentState::Working, Some("tests")),
            status(AgentState::Working, Some("build")),
        ]
    );
}

#[tokio::test]
async fn last_keeps_the_newest_entries() {
    let mut host = Host::start().await;
    let agent = host.create(None, "agent", "exec cat").await;
    for state in [AgentState::Working, AgentState::Waiting, AgentState::Done] {
        host.report(agent.id, state, None).await;
    }

    assert_eq!(
        events(host.timeline(agent.id, 2).await),
        vec![
            status(AgentState::Waiting, None),
            status(AgentState::Done, None),
        ]
    );
}

#[tokio::test]
async fn an_exited_reported_session_ends_with_done_and_keeps_its_timeline() {
    let mut host = Host::start().await;
    let agent = host.create(None, "agent", "read line").await;
    host.report(agent.id, AgentState::Working, None).await;

    host.input(agent.id, b"\n").await;
    wait_gone(agent.pid).await;
    for _ in 0..EXIT_STEPS {
        if host
            .list()
            .await
            .iter()
            .any(|info| info.id == agent.id && info.pid == 0)
        {
            break;
        }
        tokio::time::sleep(EXIT_STEP).await;
    }

    assert_eq!(
        events(host.timeline(agent.id, 100).await),
        vec![
            status(AgentState::Working, None),
            status(AgentState::Done, None),
        ]
    );
}

async fn shown_until(host: &Host, session: SessionId, expected: AgentState) {
    for _ in 0..EXIT_STEPS {
        let shown = host
            .list()
            .await
            .into_iter()
            .find(|info| info.id == session)
            .and_then(|info| info.status)
            .map(|status| status.state);
        if shown == Some(expected) {
            return;
        }
        tokio::time::sleep(EXIT_STEP).await;
    }
    panic!("session {} never showed {expected:?}", session.0);
}

#[tokio::test]
async fn a_report_or_exit_after_the_terminal_moved_on_is_a_new_entry() {
    let mut host = Host::start().await;
    let burst = "read step; i=0; while [ $i -lt 20 ]; do echo x$i; sleep 0.1; i=$((i+1)); done";
    let waiting = host
        .create(None, "waiting", &format!("{burst}; exec cat"))
        .await;
    let done = host.create(None, "done", burst).await;

    host.report(waiting.id, AgentState::Waiting, None).await;
    host.report(done.id, AgentState::Done, None).await;
    host.input(waiting.id, b"\n").await;
    host.input(done.id, b"\n").await;
    shown_until(&host, waiting.id, AgentState::Working).await;
    shown_until(&host, done.id, AgentState::Working).await;
    host.report(waiting.id, AgentState::Waiting, None).await;
    wait_gone(done.pid).await;
    for _ in 0..EXIT_STEPS {
        if events(host.timeline(done.id, 100).await).len() == 2 {
            break;
        }
        tokio::time::sleep(EXIT_STEP).await;
    }

    assert_eq!(
        events(host.timeline(waiting.id, 100).await),
        vec![
            status(AgentState::Waiting, None),
            status(AgentState::Waiting, None),
        ]
    );
    let done_rows = vec![
        status(AgentState::Done, None),
        status(AgentState::Done, None),
    ];
    assert_eq!(events(host.timeline(done.id, 100).await), done_rows);

    host.kill_daemon();
    host.start_daemon().await;
    assert_eq!(events(host.timeline(done.id, 100).await), done_rows);
}

#[tokio::test]
async fn a_closed_or_unknown_session_has_no_timeline() {
    let mut host = Host::start().await;
    let agent = host.create(None, "agent", "exec cat").await;
    host.report(agent.id, AgentState::Working, None).await;
    host.close(agent.id, false).await;

    assert_eq!(
        host.timeline(agent.id, 100).await,
        SessionResponse::Error(SessionError::NotFound(agent.id))
    );
}
