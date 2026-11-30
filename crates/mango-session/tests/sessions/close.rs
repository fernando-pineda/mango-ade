use std::path::{Path, PathBuf};

use mango_protocol::session::SessionInfo;
use rustix::process::{Pid, Signal, kill_process};

use crate::support::{
    Host, TempDir, carries_socket, is_alive, proc_strings, stat_field, wait_until,
};

const START_TIME: usize = 19;

struct Member {
    pid: u32,
    start: String,
    socket: PathBuf,
}

impl Member {
    async fn started_by(host: &Host, session: &SessionInfo, pid_file: &Path) -> Self {
        wait_until(|| std::fs::read_to_string(pid_file).is_ok_and(|text| text.ends_with('\n')))
            .await;
        let pid = std::fs::read_to_string(pid_file)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        let member = Self {
            pid,
            start: stat_field(pid, START_TIME).unwrap(),
            socket: host.socket.clone(),
        };
        wait_until(|| proc_strings(pid, "cmdline") == ["sleep", "600"]).await;
        assert!(
            member.is_ours(),
            "{pid} is not a process of session {}",
            session.id.0
        );
        member
    }

    fn is_ours(&self) -> bool {
        is_alive(self.pid)
            && stat_field(self.pid, START_TIME).is_some_and(|start| start == self.start)
            && carries_socket(self.pid, &self.socket)
    }

    fn group(&self) -> u32 {
        stat_field(self.pid, 2).unwrap().parse().unwrap()
    }

    fn session(&self) -> u32 {
        stat_field(self.pid, 3).unwrap().parse().unwrap()
    }
}

impl Drop for Member {
    fn drop(&mut self) {
        if self.is_ours()
            && let Some(pid) = Pid::from_raw(self.pid as i32)
            && let Err(error) = kill_process(pid, Signal::KILL)
        {
            eprintln!("cannot kill leftover member {}: {error}", self.pid);
        }
    }
}

fn pid_file(dir: &TempDir, name: &str) -> PathBuf {
    dir.path().join(name)
}

fn sleeper(pid_file: &Path) -> String {
    format!("sh -c 'echo $$ > {}; exec sleep 600'", pid_file.display())
}

#[tokio::test]
async fn close_ends_a_pipeline_member_that_ignores_the_hangup_after_its_leader_died() {
    let mut host = Host::start().await;
    let dir = TempDir::new();
    let file = pid_file(&dir, "member");
    let script = format!("(trap '' HUP; exec {}) | cat", sleeper(&file));
    let session = host.create(None, "wrapper", &script).await;
    let member = Member::started_by(&host, &session, &file).await;
    assert_eq!(member.session(), session.pid);

    assert_eq!(host.close(session.id, false).await, vec![session.id]);

    assert!(!member.is_ours());
}

#[tokio::test]
async fn close_ends_a_job_that_left_the_session_process_group() {
    let mut host = Host::start().await;
    let dir = TempDir::new();
    let file = pid_file(&dir, "job");
    let script = format!("set -m; {} & wait", sleeper(&file));
    let session = host.create(None, "jobs", &script).await;
    let member = Member::started_by(&host, &session, &file).await;
    assert_eq!(member.session(), session.pid);
    assert_ne!(member.group(), session.pid);

    host.close(session.id, false).await;

    assert!(!member.is_ours());
}

#[tokio::test]
async fn close_kills_a_session_that_ignores_hangup_and_terminate() {
    let mut host = Host::start().await;
    let dir = TempDir::new();
    let file = pid_file(&dir, "stubborn");
    let script = format!("trap '' HUP TERM; {}", sleeper(&file));
    let session = host.create(None, "stubborn", &script).await;
    let member = Member::started_by(&host, &session, &file).await;

    host.close(session.id, false).await;

    assert!(!member.is_ours());
}

#[tokio::test]
async fn close_kills_a_child_that_started_its_own_session_and_ignores_signals() {
    let mut host = Host::start().await;
    let dir = TempDir::new();
    let file = pid_file(&dir, "detached");
    let script = format!(
        "setsid sh -c \"trap '' HUP TERM; echo \\$\\$ > {}; exec sleep 600\" & wait",
        file.display()
    );
    let session = host.create(None, "detached", &script).await;
    let member = Member::started_by(&host, &session, &file).await;
    assert_eq!(member.session(), member.pid);

    host.close(session.id, false).await;

    assert!(!member.is_ours());
}

#[tokio::test]
async fn close_of_a_tree_ends_the_leftover_processes_of_every_session() {
    let mut host = Host::start().await;
    let dir = TempDir::new();
    let parent_file = pid_file(&dir, "parent");
    let child_file = pid_file(&dir, "child");
    let parent_script = format!("(trap '' HUP; exec {}) | cat", sleeper(&parent_file));
    let parent = host.create(None, "parent", &parent_script).await;
    let child_script = format!("(trap '' HUP; exec {}) | cat", sleeper(&child_file));
    let child = host.create(Some(parent.id), "child", &child_script).await;
    let members = [
        Member::started_by(&host, &parent, &parent_file).await,
        Member::started_by(&host, &child, &child_file).await,
    ];

    let mut closed = host.close(parent.id, true).await;
    closed.sort_by_key(|id| id.0);

    assert_eq!(closed, vec![parent.id, child.id]);
    assert!(members.iter().all(|member| !member.is_ours()));
}
