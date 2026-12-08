use std::path::Path;

use mango_protocol::session::{
    AgentState, ReportedStatus, Session, SessionError, SessionEvent, SessionId, SessionInfo,
    SessionRequest, SessionResponse,
};

use crate::support::{
    Host, Rendered, TEST_BIN, attach, is_alive, next_event, output_until, parent_pid, sh,
    snapshot_containing, wait_gone, wait_until,
};

#[tokio::test]
async fn sessions_get_their_identity_in_the_environment() {
    let mut host = Host::start().await;
    let script =
        r#"echo "S=$MANGO_SESSION P=${MANGO_PARENT:-none} K=$MANGO_SOCK T=$TERM"; exec cat"#;
    let parent = host.create(None, "agent", script).await;
    let child = host.create(Some(parent.id), "worker", script).await;
    assert!(is_alive(parent.pid));
    assert_eq!(child.parent, Some(parent.id));

    let socket = host.socket.display().to_string();
    for (info, expected_parent) in [
        (&parent, "none".to_owned()),
        (&child, parent.id.0.to_string()),
    ] {
        let expected = format!(
            "S={} P={} K={} T=xterm-256color",
            info.id.0, expected_parent, socket
        );
        let snapshot = snapshot_containing(&host, info.id, 200, 10, expected.as_bytes()).await;
        assert_eq!(Rendered::new(&snapshot).row(0), expected);
    }
}

#[tokio::test]
async fn top_level_sessions_report_created_and_every_session_ended_in_order() {
    let mut host = Host::start().await;
    let agent = host.create(None, "agent", "exec cat").await;
    let child = host.create(Some(agent.id), "worker", "exec cat").await;
    let quick = host.create(None, "quick", "sleep 0.5").await;
    let created = |info: &SessionInfo| format!("created {}", info.id.0);
    let ended = |info: &SessionInfo| format!("ended {}", info.id.0);
    wait_until(|| host.lifecycle().contains(&ended(&quick))).await;

    host.close(child.id, false).await;
    wait_until(|| host.lifecycle().contains(&ended(&child))).await;

    assert_eq!(
        host.lifecycle(),
        [
            created(&agent),
            created(&quick),
            ended(&quick),
            ended(&child)
        ]
    );
}

#[tokio::test]
async fn a_session_starts_when_its_holder_socket_path_exceeds_a_socket_address() {
    let nested = "a-state-directory-nested-deep-enough/".repeat(3);
    let mut host = Host::start_with_state(Path::new(&nested)).await;
    let agent = host.create(None, "agent", "echo started; exec cat").await;
    let socket = host.spec_of(agent.id).with_file_name("holder.sock");
    assert!(socket.as_os_str().len() > 108, "{}", socket.display());

    snapshot_containing(&host, agent.id, 80, 24, b"started").await;
    let mut client = host.client().await;
    let (_, mut events) = attach(&mut client, agent.id, 80, 24).await;
    host.input(agent.id, b"typed\n").await;
    output_until(&mut events, b"typed\r\ntyped\r\n").await;
    let session_dir = socket.parent().unwrap().to_owned();
    let links_to_session = || {
        std::fs::read_dir("/tmp").unwrap().any(|entry| {
            std::fs::read_link(entry.unwrap().path().join("session"))
                .ok()
                .as_ref()
                == Some(&session_dir)
        })
    };
    assert!(!links_to_session());

    assert_eq!(host.close(agent.id, false).await, vec![agent.id]);
    assert!(!links_to_session());
}

#[tokio::test]
async fn list_shows_the_tree_with_names_commands_and_pids() {
    let mut host = Host::start().await;
    let agent = host.create(None, "agent", "exec cat").await;
    let child = host.create(Some(agent.id), "child", "exec cat").await;
    let grandchild = host.create(Some(child.id), "grandchild", "exec cat").await;

    let sessions = host.list().await;
    let tree: Vec<_> = sessions
        .iter()
        .map(|info| (info.id, info.parent, info.name.as_str(), info.pid))
        .collect();
    assert_eq!(
        tree,
        vec![
            (agent.id, None, "agent", agent.pid),
            (child.id, Some(agent.id), "child", child.pid),
            (grandchild.id, Some(child.id), "grandchild", grandchild.pid),
        ]
    );
    assert_eq!(sessions[0].command, sh("exec cat"));
    assert_eq!(
        sessions[0].cwd,
        std::env::current_dir().unwrap().display().to_string()
    );
    assert_eq!(sessions[1].cwd, sessions[0].cwd);
}

#[tokio::test]
async fn reported_status_is_stored_and_activity_follows_output() {
    let mut host = Host::start().await;
    let gate = host.dir().join("go");
    let info = host
        .create(
            None,
            "agent",
            &format!(
                "while [ ! -e {} ]; do sleep 0.02; done; echo late; exec cat",
                gate.display()
            ),
        )
        .await;
    let mut client = host.client().await;
    let response = client
        .request::<Session>(SessionRequest::Status {
            session: info.id,
            state: AgentState::Working,
            text: Some("building".to_owned()),
        })
        .await
        .unwrap();
    assert_eq!(response, SessionResponse::Accepted);
    let listed = host.list().await.remove(0);
    assert_eq!(
        listed.status,
        Some(ReportedStatus {
            state: AgentState::Working,
            text: Some("building".to_owned()),
        })
    );
    let reported_at = listed.last_activity_ms;
    assert!(reported_at >= info.last_activity_ms);

    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    std::fs::write(&gate, "").unwrap();
    loop {
        let after_output = host.list().await.remove(0).last_activity_ms;
        if after_output > reported_at {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
}

#[tokio::test]
async fn typing_echo_is_not_activity() {
    let mut host = Host::start().await;
    let info = host.create(None, "agent", "exec cat").await;
    let mut watcher = host.client().await;
    let (_, mut events) = attach(&mut watcher, info.id, 80, 24).await;
    let before = host.list().await.remove(0).last_activity_ms;

    host.input(info.id, b"ping\n").await;
    output_until(&mut events, b"ping").await;
    assert_eq!(host.list().await.remove(0).last_activity_ms, before);
}

#[tokio::test]
async fn a_redraw_after_a_resize_is_not_activity() {
    let mut host = Host::start().await;
    let info = host
        .create(
            None,
            "agent",
            "trap 'echo redraw' WINCH; echo ready; while :; do sleep 0.05; done",
        )
        .await;
    snapshot_containing(&host, info.id, 80, 24, b"ready").await;
    let mut watcher = host.client().await;
    let (_, mut events) = attach(&mut watcher, info.id, 80, 24).await;
    let before = host.list().await.remove(0).last_activity_ms;

    let mut other = host.client().await;
    let response = other
        .request::<Session>(SessionRequest::Resize {
            session: info.id,
            cols: 90,
            rows: 20,
        })
        .await
        .unwrap();
    assert_eq!(response, SessionResponse::Accepted);
    output_until(&mut events, b"redraw").await;
    assert_eq!(host.list().await.remove(0).last_activity_ms, before);
}

#[tokio::test]
async fn a_status_report_sent_before_the_session_is_registered_is_kept() {
    let mut host = Host::start().await;
    host.kill_daemon();
    let gate = host.dir().join("registered");
    host.ready_gate = Some(gate.clone());
    host.start_daemon().await;
    let placeholder = u64::MAX;
    let request = host.dir().join("report.json");
    std::fs::write(
        &request,
        serde_json::to_string(&SessionRequest::Status {
            session: SessionId(placeholder),
            state: AgentState::Waiting,
            text: Some("first".to_owned()),
        })
        .unwrap(),
    )
    .unwrap();
    let output = host.dir().join("report.out");
    let script = format!(
        "{TEST_BIN} call \"$MANGO_SOCK\" \"$(sed s/{placeholder}/$MANGO_SESSION/ {request})\" > {output} 2>&1\n\
         touch {gate}\n\
         exec cat\n",
        request = request.display(),
        output = output.display(),
        gate = gate.display(),
    );

    host.create(None, "agent", &script).await;
    assert_eq!(
        std::fs::read_to_string(&output).unwrap().trim_end(),
        "\"Accepted\""
    );
    assert_eq!(
        host.list().await.remove(0).status,
        Some(ReportedStatus {
            state: AgentState::Waiting,
            text: Some("first".to_owned()),
        })
    );
}

#[tokio::test]
async fn closing_one_session_ends_it_and_reparents_its_children() {
    let mut host = Host::start().await;
    let agent = host.create(None, "agent", "exec cat").await;
    let middle = host.create(Some(agent.id), "middle", "exec cat").await;
    let leaf = host.create(Some(middle.id), "leaf", "exec cat").await;
    let middle_holder = parent_pid(middle.pid).unwrap();

    assert_eq!(host.close(middle.id, false).await, vec![middle.id]);
    wait_gone(middle.pid).await;
    wait_gone(middle_holder).await;
    assert!(is_alive(leaf.pid));
    let tree: Vec<_> = host
        .list()
        .await
        .iter()
        .map(|info| (info.id, info.parent))
        .collect();
    assert_eq!(tree, vec![(agent.id, None), (leaf.id, Some(agent.id))]);
}

#[tokio::test]
async fn closing_a_tree_ends_every_process_and_holder_in_it() {
    let mut host = Host::start().await;
    let agent = host
        .create(None, "agent", "trap '' HUP; exec sleep 600")
        .await;
    let child = host.create(Some(agent.id), "child", "exec cat").await;
    let grandchild = host.create(Some(child.id), "grandchild", "sleep 600").await;
    let other = host.create(None, "other", "exec cat").await;
    let processes: Vec<u32> = [&agent, &child, &grandchild]
        .iter()
        .flat_map(|info| [info.pid, parent_pid(info.pid).unwrap()])
        .collect();

    let mut closed = host.close(agent.id, true).await;
    closed.sort_by_key(|id| id.0);
    assert_eq!(closed, vec![agent.id, child.id, grandchild.id]);
    for pid in processes {
        wait_gone(pid).await;
    }
    let remaining: Vec<_> = host.list().await.iter().map(|info| info.id).collect();
    assert_eq!(remaining, vec![other.id]);
}

#[tokio::test]
async fn an_exited_session_that_reported_stays_done_until_closed() {
    let mut host = Host::start().await;
    let plain = host
        .create(None, "plain", "read line; echo bye-$line")
        .await;
    let reporter = host
        .create(None, "reporter", "read line; echo bye-$line")
        .await;
    let holders = [plain.pid, reporter.pid].map(|pid| parent_pid(pid).unwrap());
    let mut client = host.client().await;
    let reported = client
        .request::<Session>(SessionRequest::Status {
            session: reporter.id,
            state: AgentState::Working,
            text: Some("building".to_owned()),
        })
        .await
        .unwrap();
    assert_eq!(reported, SessionResponse::Accepted);
    let (_, mut events) = attach(&mut client, reporter.id, 80, 24).await;
    host.input(plain.id, b"now\n").await;
    host.input(reporter.id, b"now\n").await;
    output_until(&mut events, b"bye-now").await;
    loop {
        match next_event(&mut events).await {
            SessionEvent::Output { .. } => {}
            SessionEvent::Ended { session } => {
                assert_eq!(session, reporter.id);
                break;
            }
            other => panic!("unexpected event {other:?}"),
        }
    }
    for holder in holders {
        wait_gone(holder).await;
    }

    let mut listed = host.list().await;
    for _ in 0..250 {
        if listed.len() == 1 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        listed = host.list().await;
    }
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, reporter.id);
    assert_eq!(listed[0].pid, 0);
    assert_eq!(
        listed[0].status,
        Some(ReportedStatus {
            state: AgentState::Done,
            text: None,
        })
    );
    let mut late = host.client().await;
    let reattach = late
        .request::<Session>(SessionRequest::Attach {
            session: reporter.id,
            cols: 80,
            rows: 24,
            mobile: false,
        })
        .await
        .unwrap();
    assert_eq!(
        reattach,
        SessionResponse::Error(SessionError::NotFound(reporter.id))
    );
    assert_eq!(
        host.rename(reporter.id, "finished").await,
        SessionResponse::Accepted
    );
    assert_eq!(host.list().await[0].name, "finished");

    assert_eq!(host.close(reporter.id, true).await, vec![reporter.id]);
    assert!(host.list().await.is_empty());
}

#[tokio::test]
async fn requests_report_unknown_sessions_empty_commands_and_launch_failures() {
    let host = Host::start().await;
    let mut client = host.client().await;
    let missing = SessionId(999);
    let input = client
        .request::<Session>(SessionRequest::Input {
            session: missing,
            bytes: b"x".to_vec(),
        })
        .await
        .unwrap();
    assert_eq!(
        input,
        SessionResponse::Error(SessionError::NotFound(missing))
    );

    let orphan = client
        .request::<Session>(SessionRequest::Create {
            parent: Some(missing),
            name: "orphan".to_owned(),
            cwd: None,
            command: sh("exec cat"),
        })
        .await
        .unwrap();
    assert_eq!(
        orphan,
        SessionResponse::Error(SessionError::NotFound(missing))
    );

    let empty = client
        .request::<Session>(SessionRequest::Create {
            parent: None,
            name: "empty".to_owned(),
            cwd: None,
            command: Vec::new(),
        })
        .await
        .unwrap();
    assert_eq!(empty, SessionResponse::Error(SessionError::EmptyCommand));

    let bad_cwd = client
        .request::<Session>(SessionRequest::Create {
            parent: None,
            name: "nowhere".to_owned(),
            cwd: Some("/nonexistent/mango".to_owned()),
            command: sh("exec cat"),
        })
        .await
        .unwrap();
    assert!(
        matches!(bad_cwd, SessionResponse::Error(SessionError::Launch(_))),
        "{bad_cwd:?}"
    );
    assert!(host.list().await.is_empty());
}

#[tokio::test]
async fn a_rename_is_listed_to_every_connected_client() {
    let mut host = Host::start().await;
    let agent = host.create(None, "agent", "exec cat").await;
    let child = host.create(Some(agent.id), "child", "exec cat").await;
    let mut other = host.client().await;

    assert_eq!(
        host.rename(child.id, "  reviewer  ").await,
        SessionResponse::Accepted
    );

    let SessionResponse::Sessions(seen) = other
        .request::<Session>(SessionRequest::List)
        .await
        .unwrap()
    else {
        panic!("list failed");
    };
    let names: Vec<_> = seen
        .iter()
        .map(|info| (info.id, info.name.as_str(), info.pid))
        .collect();
    assert_eq!(
        names,
        vec![
            (agent.id, "agent", agent.pid),
            (child.id, "reviewer", child.pid)
        ]
    );
    let missing = SessionId(999);
    assert_eq!(
        host.rename(missing, "ghost").await,
        SessionResponse::Error(SessionError::NotFound(missing))
    );
}

#[tokio::test]
async fn names_without_visible_text_too_long_or_with_control_characters_are_refused() {
    let mut host = Host::start().await;
    let agent = host.create(None, "agent", "exec cat").await;
    let mut client = host.client().await;
    let too_long = "x".repeat(129);
    for name in [
        "",
        "   ",
        "two\tcolumns",
        "two\nlines",
        "bell\u{7}",
        "csi\u{9b}",
        "\u{200B}",
        "\u{FEFF}\u{3164}\u{AD}",
        "a\u{2028}7\t-\t-\troot",
        "evil\u{202E}txt.exe",
        "isolate\u{2066}",
        &too_long,
    ] {
        assert_eq!(
            host.rename(agent.id, name).await,
            SessionResponse::Error(SessionError::InvalidName),
            "{name:?}"
        );
        let created = client
            .request::<Session>(SessionRequest::Create {
                parent: None,
                name: name.to_owned(),
                cwd: None,
                command: sh("exec cat"),
            })
            .await
            .unwrap();
        assert_eq!(
            created,
            SessionResponse::Error(SessionError::InvalidName),
            "{name:?}"
        );
    }
    let listed = host.list().await;
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].name, "agent");

    let longest = "é".repeat(128);
    assert_eq!(
        host.rename(agent.id, &longest).await,
        SessionResponse::Accepted
    );
    assert_eq!(host.list().await[0].name, longest);
}
