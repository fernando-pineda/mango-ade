use std::path::{Path, PathBuf};

use mango_test_support::{group_of, session_of, signal_if_started_at, start_time};
use rustix::process::Signal;

use crate::support::{Host, TempDir, cmdline, is_alive, wait_until};

struct Member {
    pid: u32,
    start: u64,
}

impl Member {
    async fn started_by(pid_file: &Path) -> Self {
        wait_until(|| std::fs::read_to_string(pid_file).is_ok_and(|text| text.ends_with('\n')))
            .await;
        let pid = std::fs::read_to_string(pid_file)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        let member = Self {
            pid,
            start: start_time(pid).unwrap(),
        };
        wait_until(|| cmdline(pid) == ["sleep", "600"]).await;
        member
    }

    fn is_running(&self) -> bool {
        is_alive(self.pid) && start_time(self.pid) == Some(self.start)
    }

    fn group(&self) -> u32 {
        group_of(self.pid).unwrap()
    }

    fn session(&self) -> u32 {
        session_of(self.pid).unwrap()
    }
}

impl Drop for Member {
    fn drop(&mut self) {
        signal_if_started_at(self.pid, self.start, Signal::KILL);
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
    let member = Member::started_by(&file).await;
    assert_eq!(member.session(), session.pid);

    assert_eq!(host.close(session.id, false).await, vec![session.id]);

    assert!(!member.is_running());
}

#[tokio::test]
async fn close_ends_a_job_that_left_the_session_process_group() {
    let mut host = Host::start().await;
    let dir = TempDir::new();
    let file = pid_file(&dir, "job");
    let script = format!("set -m; {} & wait", sleeper(&file));
    let session = host.create(None, "jobs", &script).await;
    let member = Member::started_by(&file).await;
    assert_eq!(member.session(), session.pid);
    assert_ne!(member.group(), session.pid);

    host.close(session.id, false).await;

    assert!(!member.is_running());
}

#[tokio::test]
async fn close_kills_a_session_that_ignores_hangup_and_terminate() {
    let mut host = Host::start().await;
    let dir = TempDir::new();
    let file = pid_file(&dir, "stubborn");
    let script = format!("trap '' HUP TERM; {}", sleeper(&file));
    let session = host.create(None, "stubborn", &script).await;
    let member = Member::started_by(&file).await;

    host.close(session.id, false).await;

    assert!(!member.is_running());
}

#[tokio::test]
async fn close_kills_a_child_that_started_its_own_session_and_ignores_signals() {
    let mut host = Host::start().await;
    let dir = TempDir::new();
    let file = pid_file(&dir, "detached");
    let script = format!(
        "perl -MPOSIX -e 'POSIX::setsid() or die; exec @ARGV' sh -c \"trap '' HUP TERM; echo \\$\\$ > {}; exec sleep 600\" & wait",
        file.display()
    );
    let session = host.create(None, "detached", &script).await;
    let member = Member::started_by(&file).await;
    assert_eq!(member.session(), member.pid);

    host.close(session.id, false).await;

    assert!(!member.is_running());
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
        Member::started_by(&parent_file).await,
        Member::started_by(&child_file).await,
    ];

    let mut closed = host.close(parent.id, true).await;
    closed.sort_by_key(|id| id.0);

    assert_eq!(closed, vec![parent.id, child.id]);
    assert!(members.iter().all(|member| !member.is_running()));
}
