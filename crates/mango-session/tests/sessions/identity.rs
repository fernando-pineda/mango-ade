use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use mango_client::{Client, ClientError};
use mango_protocol::RequestError;
use mango_protocol::session::{
    AgentState, Session, SessionId, SessionKey, SessionRequest, SplitDirection,
};
use serde::{Deserialize, Serialize};

use crate::support::{Host, TEST_BIN, wait_until};

#[derive(Serialize, Deserialize)]
struct SpecBeforeCallerIdentity {
    command: Vec<String>,
    cwd: PathBuf,
    env: Vec<(String, String)>,
    cols: u16,
    rows: u16,
}

fn status(session: SessionId) -> SessionRequest {
    SessionRequest::Status {
        session,
        state: AgentState::Working,
        text: None,
    }
}

fn script_sending_on_trigger(
    dir: &Path,
    name: &str,
    requests: &[SessionRequest],
    prelude: &str,
) -> String {
    let mut script = format!(
        "{prelude}\nwhile [ ! -e {dir}/{name}.go ]; do sleep 0.05; done\n",
        dir = dir.display()
    );
    for (index, request) in requests.iter().enumerate() {
        let request_file = dir.join(format!("{name}.{index}.json"));
        std::fs::write(&request_file, serde_json::to_string(request).unwrap()).unwrap();
        script.push_str(&format!(
            "{TEST_BIN} call \"$MANGO_SOCK\" \"$(cat {request})\" > {out} 2>&1\n",
            request = request_file.display(),
            out = dir.join(format!("{name}.{index}")).display(),
        ));
    }
    script.push_str(&format!("touch {}/{name}.done\nexec cat\n", dir.display()));
    script
}

async fn run_caller(dir: &Path, name: &str, count: usize) -> Vec<String> {
    std::fs::write(dir.join(format!("{name}.go")), "").unwrap();
    let done = dir.join(format!("{name}.done"));
    wait_until(|| done.exists()).await;
    (0..count)
        .map(|index| std::fs::read_to_string(dir.join(format!("{name}.{index}"))).unwrap())
        .collect()
}

fn refused(output: &str, reason: &str) {
    assert_eq!(output.trim_end(), reason, "expected a refusal");
}

fn accepted(output: &str) {
    assert_eq!(output.trim_end(), "\"Accepted\"");
}

async fn refusal_for_key(host: &Host, key: SessionKey, request: SessionRequest) -> String {
    let mut client = Client::connect_unix_as(&host.socket, Some(key))
        .await
        .unwrap();
    match client.request::<Session>(request).await {
        Err(ClientError::Failure(RequestError::Refused(reason))) => reason,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

fn strip_key(spec_path: &Path) -> SessionKey {
    let mut spec: SpecBeforeCallerIdentity =
        postcard::from_bytes(&std::fs::read(spec_path).unwrap()).unwrap();
    let position = spec
        .env
        .iter()
        .position(|(name, _)| name == SessionKey::VARIABLE)
        .unwrap();
    let (_, key) = spec.env.remove(position);
    std::fs::write(spec_path, postcard::to_allocvec(&spec).unwrap()).unwrap();
    SessionKey(key)
}

#[tokio::test]
async fn session_from_before_the_upgrade_is_identified_by_its_process_tree() {
    let mut host = Host::start().await;
    let target = host.create(None, "target", "exec cat").await;
    let caller_id = SessionId(target.id.0 + 1);
    let script = script_sending_on_trigger(
        host.dir(),
        "old",
        &[
            status(caller_id),
            SessionRequest::Close {
                session: target.id,
                tree: false,
            },
        ],
        "unset MANGO_SESSION_KEY",
    );
    let caller = host.create(None, "old", &script).await;
    assert_eq!(caller.id, caller_id);

    host.kill_daemon();
    let key = strip_key(&host.spec_of(caller.id));
    host.start_daemon().await;

    let outputs = run_caller(host.dir(), "old", 2).await;
    accepted(&outputs[0]);
    refused(
        &outputs[1],
        &format!(
            "session {} may act only on itself and its descendants; session {} is not one of them",
            caller.id.0, target.id.0
        ),
    );
    assert!(host.list().await.iter().any(|info| info.id == target.id));
    assert_eq!(
        refusal_for_key(&host, key, status(caller.id)).await,
        "the session key matches no listed session"
    );
}

#[tokio::test]
async fn process_tree_outranks_the_display_a_process_runs_on() {
    let display = SessionId(2);
    let mut host = Host::start().await;
    let script = script_sending_on_trigger(
        host.dir(),
        "tree",
        &[status(SessionId(1)), status(display)],
        "",
    );
    let caller = host.create(None, "tree", &script).await;
    let shown = host.create(None, "shown", "exec cat").await;
    assert_eq!((caller.id, shown.id), (SessionId(1), display));
    host.kill_daemon();
    host.display_for_every_caller = Some(display);
    host.start_daemon().await;

    let outputs = run_caller(host.dir(), "tree", 2).await;
    accepted(&outputs[0]);
    refused(&outputs[1], "session 1 may report status only for itself");

    let mut owner_shell = host.client().await;
    let error = owner_shell
        .request::<Session>(SessionRequest::Close {
            session: caller.id,
            tree: false,
        })
        .await
        .unwrap_err();
    assert!(matches!(
        error,
        ClientError::Failure(RequestError::Refused(reason))
            if reason == "session 2 may act only on itself and its descendants; session 1 is not one of them"
    ));
}

fn not_in_tree(caller: SessionId, target: SessionId) -> String {
    format!(
        "session {} may act only on itself and its descendants; session {} is not one of them",
        caller.0, target.0
    )
}

#[tokio::test]
async fn session_acts_only_on_itself_and_its_descendants() {
    let mut host = Host::start().await;
    let other = host.create(None, "other", "exec cat").await;
    let caller_id = SessionId(other.id.0 + 1);
    let requests = [
        SessionRequest::Input {
            session: other.id,
            bytes: b"x".to_vec(),
        },
        SessionRequest::Resize {
            session: other.id,
            cols: 40,
            rows: 10,
        },
        SessionRequest::Attach {
            session: other.id,
            cols: 40,
            rows: 10,
            mobile: false,
        },
        SessionRequest::Takeover {
            session: other.id,
            cols: 40,
            rows: 10,
        },
        SessionRequest::Rename {
            session: other.id,
            name: "taken".to_owned(),
        },
        SessionRequest::Layout {
            origin: caller_id,
            session: other.id,
            direction: SplitDirection::Right,
        },
        SessionRequest::Layout {
            origin: other.id,
            session: caller_id,
            direction: SplitDirection::Right,
        },
        SessionRequest::Create {
            parent: None,
            name: "top".to_owned(),
            cwd: None,
            command: vec!["cat".to_owned()],
        },
        SessionRequest::Resize {
            session: caller_id,
            cols: 40,
            rows: 10,
        },
        SessionRequest::Rename {
            session: caller_id,
            name: "renamed".to_owned(),
        },
        SessionRequest::Timeline {
            session: other.id,
            last: 5,
        },
    ];
    let script = script_sending_on_trigger(host.dir(), "tree", &requests, "");
    let caller = host.create(None, "tree", &script).await;
    assert_eq!(caller.id, caller_id);

    let outputs = run_caller(host.dir(), "tree", requests.len()).await;
    for output in &outputs[..6] {
        refused(output, &not_in_tree(caller.id, other.id));
    }
    refused(
        &outputs[6],
        &format!(
            "session {} may arrange the view only from itself",
            caller.id.0
        ),
    );
    refused(
        &outputs[7],
        &format!(
            "session {} may create sessions only under itself or its descendants",
            caller.id.0
        ),
    );
    accepted(&outputs[8]);
    accepted(&outputs[9]);
    assert!(outputs[10].starts_with("{\"Timeline\":"), "{}", outputs[10]);
    let names: Vec<String> = host
        .list()
        .await
        .into_iter()
        .map(|info| info.name)
        .collect();
    assert!(names.contains(&"renamed".to_owned()), "{names:?}");
    assert!(names.contains(&"other".to_owned()), "{names:?}");
}

#[tokio::test]
async fn process_under_a_holder_the_daemon_has_not_registered_is_that_session() {
    let mut host = Host::start().await;
    let target = host.create(None, "target", "exec cat").await;
    let held_id = SessionId(target.id.0 + 1);
    let dir = host.dir().to_owned();
    let close = dir.join("close.json");
    std::fs::write(
        &close,
        serde_json::to_string(&SessionRequest::Close {
            session: target.id,
            tree: false,
        })
        .unwrap(),
    )
    .unwrap();
    let report_done = dir.join("done.json");
    std::fs::write(
        &report_done,
        serde_json::to_string(&SessionRequest::Status {
            session: held_id,
            state: AgentState::Done,
            text: None,
        })
        .unwrap(),
    )
    .unwrap();
    let script = format!(
        "if [ -e {go} ]; then unset MANGO_SESSION_KEY; {TEST_BIN} call \"$MANGO_SOCK\" \"$(cat {close})\" > {out} 2>&1; touch {done}; exec cat; fi\n\
         {TEST_BIN} call \"$MANGO_SOCK\" \"$(cat {report_done})\"\n",
        go = dir.join("held.go").display(),
        close = close.display(),
        out = dir.join("held.out").display(),
        done = dir.join("held.done").display(),
        report_done = report_done.display(),
    );
    let held = host.create(None, "held", &script).await;
    assert_eq!(held.id, held_id);
    let session_dir = host.spec_of(held.id).parent().unwrap().to_owned();
    let exited = session_dir.join("exited");
    let socket = session_dir.join("holder.sock");
    wait_until(|| exited.exists() && UnixStream::connect(&socket).is_err()).await;

    std::fs::write(dir.join("held.go"), "").unwrap();
    let mut holder = Command::new(TEST_BIN)
        .arg("holder")
        .arg(&session_dir)
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    let done = dir.join("held.done");
    wait_until(|| done.exists()).await;
    let output = std::fs::read_to_string(dir.join("held.out")).unwrap();
    holder.kill().unwrap();
    holder.wait().unwrap();

    refused(&output, &not_in_tree(held.id, target.id));
    assert!(host.list().await.iter().any(|info| info.id == target.id));
}
