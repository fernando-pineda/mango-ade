use std::fs::DirBuilder;
use std::os::unix::fs::DirBuilderExt;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

const MANGO: &str = env!("CARGO_BIN_EXE_mango");
const WAIT_STEP: Duration = Duration::from_millis(20);
const WAIT_STEPS: usize = 500;

struct Host {
    dir: PathBuf,
    daemon: Child,
    roots: Vec<String>,
}

impl Host {
    fn start() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "mango-cli-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        DirBuilder::new().mode(0o700).create(&dir).unwrap();
        let daemon = mango(&dir, None)
            .args(["daemon", "--local"])
            .stdout(Stdio::null())
            .stderr(std::fs::File::create(dir.join("daemon.err")).unwrap())
            .spawn()
            .unwrap();
        let socket = dir.join("mango.sock");
        let host = Self {
            dir,
            daemon,
            roots: Vec::new(),
        };
        for _ in 0..WAIT_STEPS {
            if UnixStream::connect(&socket).is_ok() {
                return host;
            }
            std::thread::sleep(WAIT_STEP);
        }
        panic!("the daemon never listened on {}", socket.display());
    }

    fn run(&self, session: Option<&str>, args: &[&str]) -> Output {
        mango(&self.dir, session).args(args).output().unwrap()
    }

    fn ok(&self, session: Option<&str>, args: &[&str]) -> String {
        let output = self.run(session, args);
        assert!(
            output.status.success(),
            "mango {args:?} failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap()
    }

    fn new_root(&mut self, name: &str) -> String {
        let id = self.ok(None, &["session", "new", "--name", name, "--", "cat"]);
        let id = id.trim().to_owned();
        self.roots.push(id.clone());
        id
    }
}

impl Drop for Host {
    fn drop(&mut self) {
        for root in &self.roots {
            self.run(None, &["session", "close", "--tree", root]);
        }
        self.daemon.kill().unwrap();
        self.daemon.wait().unwrap();
        std::fs::remove_dir_all(&self.dir).unwrap();
    }
}

fn mango(dir: &Path, session: Option<&str>) -> Command {
    let mut command = Command::new(MANGO);
    command
        .env("MANGO_SOCK", dir.join("mango.sock"))
        .env("XDG_STATE_HOME", dir.join("state"))
        .env_remove("MANGO_SESSION")
        .env_remove("INVOCATION_ID");
    if let Some(session) = session {
        command.env("MANGO_SESSION", session);
    }
    command
}

#[test]
fn an_agent_starts_a_worker_and_they_exchange_messages() {
    let mut host = Host::start();
    let agent = host.new_root("agent");
    let worker = host.ok(
        Some(&agent),
        &["session", "new", "--name", "worker", "--", "cat"],
    );
    let worker = worker.trim();

    let listed: serde_json::Value =
        serde_json::from_str(&host.ok(None, &["session", "ls", "--json"])).unwrap();
    let listed_worker = listed
        .as_array()
        .unwrap()
        .iter()
        .find(|session| session["id"].as_u64() == worker.parse().ok())
        .unwrap();
    assert_eq!(listed_worker["parent"].to_string(), agent);
    assert_eq!(listed_worker["name"], "worker");

    host.ok(Some(worker), &["status", "working", "building", "it"]);
    host.ok(Some(worker), &["send", &agent, "half", "done"]);
    let lines = host.ok(None, &["session", "ls"]);
    assert!(
        lines.contains(&format!("{worker}\t{agent}\tworking\tworker")),
        "{lines}"
    );
    assert_eq!(
        host.ok(Some(&agent), &["inbox"]),
        format!("from {worker}: half done\n")
    );
    assert_eq!(host.ok(Some(&agent), &["inbox"]), "");

    let waiting = mango(&host.dir, Some(&agent))
        .args(["inbox", "--wait"])
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    std::thread::sleep(Duration::from_millis(200));
    host.ok(None, &["send", &agent, "from", "the", "owner"]);
    let waited = waiting.wait_with_output().unwrap();
    assert!(waited.status.success());
    assert_eq!(
        String::from_utf8(waited.stdout).unwrap(),
        "from outside: from the owner\n"
    );

    assert_eq!(
        host.ok(None, &["session", "close", "--tree", &agent]),
        format!("{agent}\n{worker}\n")
    );
}

#[test]
fn failures_exit_with_distinct_codes() {
    let mut host = Host::start();
    let agent = host.new_root("agent");

    let outside = host.run(None, &["status", "done"]);
    let refused = host.run(Some(&agent), &["send", "999", "hello"]);
    let unreachable = mango(&host.dir.join("missing"), Some(&agent))
        .args(["send", &agent, "hello"])
        .output()
        .unwrap();

    assert_eq!(outside.status.code(), Some(2));
    assert_eq!(refused.status.code(), Some(1));
    assert!(
        String::from_utf8_lossy(&refused.stderr).contains("no session 999"),
        "{refused:?}"
    );
    assert_eq!(unreachable.status.code(), Some(3));
}
