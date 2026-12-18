use std::fs::DirBuilder;
use std::os::unix::fs::DirBuilderExt;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use mango_test_support::{Guard, Owner};

const MANGO: &str = env!("CARGO_BIN_EXE_mango");
const WAIT_STEP: Duration = Duration::from_millis(20);
const WAIT_STEPS: usize = 500;

struct Host {
    dir: PathBuf,
    daemon: Child,
    roots: Vec<String>,
    guard: Option<Guard>,
}

impl Host {
    fn start() -> Self {
        Self::start_in(Self::new_dir(), None, |_| {})
    }

    fn new_dir() -> PathBuf {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "mango-cli-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        DirBuilder::new().mode(0o700).create(&dir).unwrap();
        std::fs::create_dir(dir.join("bin")).unwrap();
        std::fs::create_dir(dir.join("home")).unwrap();
        dir
    }

    fn start_in(
        dir: PathBuf,
        login_shell: Option<&Path>,
        configure: impl FnOnce(&mut Command),
    ) -> Self {
        let path = std::env::join_paths(
            std::iter::once(dir.join("bin"))
                .chain(std::env::split_paths(&std::env::var_os("PATH").unwrap())),
        )
        .unwrap();
        let mut daemon = mango(&dir, None);
        daemon
            .env("PATH", path)
            .env_remove("SHELL")
            .env_remove("GPG_TTY");
        if let Some(shell) = login_shell {
            daemon.env("SHELL", shell).env("HOME", dir.join("home"));
        }
        daemon
            .args(["daemon", "--local"])
            .stdout(Stdio::null())
            .stderr(std::fs::File::create(dir.join("daemon.err")).unwrap());
        configure(&mut daemon);
        let socket = dir.join("mango.sock");
        let mut guard = Guard::start(
            "teardown_guard",
            &Owner::new(&dir, &socket, Path::new(MANGO)),
        );
        let daemon = daemon.spawn().unwrap();
        guard.adopt(daemon.id());
        let host = Self {
            daemon,
            dir,
            roots: Vec::new(),
            guard: Some(guard),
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
        self.new_session(name, &["cat"])
    }

    fn new_session(&mut self, name: &str, command: &[&str]) -> String {
        let args = [&["session", "new", "--name", name, "--"], command].concat();
        let id = self.ok(None, &args).trim().to_owned();
        self.roots.push(id.clone());
        id
    }

    fn wait_for_lines(&self, session: &str, expected: &[&str]) {
        let mut text = String::new();
        for _ in 0..WAIT_STEPS {
            text = self.ok(None, &["read", session, "--last", "10"]);
            let lines: Vec<&str> = text.lines().map(str::trim_end).collect();
            if expected.iter().all(|line| lines.contains(line)) {
                return;
            }
            std::thread::sleep(WAIT_STEP);
        }
        panic!("session {session} never showed {expected:?}, last read:\n{text}");
    }

    fn write_config(&self, text: &str) {
        let dir = self.dir.join("config/mango");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("config.toml"), text).unwrap();
    }

    fn fake_program(&self, name: &str) -> PathBuf {
        let path = self.dir.join("bin").join(name);
        executable(
            &path,
            b"#!/bin/sh\nprintf 'args=%s|\\nmode=%s|\\n' \"$*\" \"$FAKE_MODE\"\nexec cat\n",
        );
        path
    }
}

impl Drop for Host {
    fn drop(&mut self) {
        for root in &self.roots {
            self.run(None, &["session", "close", "--tree", root]);
        }
        let displays = self.dir.join("state/mango/display/displays");
        for _ in 0..WAIT_STEPS {
            if std::fs::read_dir(&displays).map_or(true, |mut entries| entries.next().is_none()) {
                break;
            }
            std::thread::sleep(WAIT_STEP);
        }
        self.daemon.kill().unwrap();
        self.daemon.wait().unwrap();
        drop(self.guard.take());
        std::fs::remove_dir_all(&self.dir).unwrap();
    }
}

#[test]
#[ignore = "teardown guard, started by every Host"]
fn teardown_guard() {
    mango_test_support::guard();
}

const ORPHAN_AFTER_LAUNCHER_EXITS: &str = r#"#!/bin/sh
launcher=$$
wait='launcher=$1 out=$2
shift 2
while ps -p "$launcher" > /dev/null; do sleep 0.02; done
"$@" > "$out.tmp" 2>&1
echo "exit=$?" >> "$out.tmp"
mv "$out.tmp" "$out"'
if [ -n "$ORPHAN_SETSID" ]; then
    perl -MPOSIX -e '$p = $$; fork and exit; POSIX::setsid(); select(undef, undef, undef, 0.02) while getppid() == $p; exec @ARGV' sh -c "$wait" sh "$launcher" "$@"
else
    sh -c "$wait" sh "$launcher" "$@" &
fi
"#;

impl Host {
    fn run_steps_in_new_session(
        &mut self,
        name: &str,
        steps: &[(&str, &str)],
    ) -> (String, Vec<(String, String)>) {
        executable(
            &self.dir.join("bin/orphan"),
            ORPHAN_AFTER_LAUNCHER_EXITS.as_bytes(),
        );
        let dir = self.dir.clone();
        let record = |label: &str| dir.join(format!("{name}.{label}"));
        let mut script = String::from(
            "run() { out=$1; shift; \"$@\" > \"$out\" 2>&1; echo \"exit=$?\" >> \"$out\"; }\n",
        );
        for (label, command) in steps {
            script.push_str(&format!("run {} {command}\n", record(label).display()));
        }
        let done = record("done");
        script.push_str(&format!("touch {}\nexec cat\n", done.display()));
        let id = self.new_session(name, &["sh", "-c", &script]);
        wait_for_file(&done);
        let recorded = steps
            .iter()
            .map(|(label, _)| {
                (
                    (*label).to_owned(),
                    std::fs::read_to_string(record(label)).unwrap(),
                )
            })
            .collect();
        (id, recorded)
    }
}

fn wait_for_file(path: &Path) -> String {
    for _ in 0..WAIT_STEPS {
        if let Ok(text) = std::fs::read_to_string(path) {
            return text;
        }
        std::thread::sleep(WAIT_STEP);
    }
    panic!("{} never appeared", path.display());
}

fn mango(dir: &Path, session: Option<&str>) -> Command {
    let mut command = Command::new(MANGO);
    command
        .env("MANGO_SOCK", dir.join("mango.sock"))
        .env("XDG_STATE_HOME", dir.join("state"))
        .env("XDG_CONFIG_HOME", dir.join("config"))
        .env_remove("MANGO_SESSION")
        .env_remove("MANGO_BOT")
        .env_remove("MANGO_SESSION_KEY")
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

#[test]
fn a_session_is_renamed_from_the_command_line() {
    let mut host = Host::start();
    let agent = host.new_root("agent");
    let worker = host.ok(
        Some(&agent),
        &["session", "new", "--name", "worker", "--", "cat"],
    );
    let worker = worker.trim();

    assert_eq!(
        host.ok(Some(worker), &["session", "rename", worker, "reviewer"]),
        ""
    );
    let lines = host.ok(None, &["session", "ls"]);
    assert!(
        lines.contains(&format!("{worker}\t{agent}\t-\treviewer")),
        "{lines}"
    );

    let empty = host.run(None, &["session", "rename", &agent, "  "]);
    assert_eq!(empty.status.code(), Some(1));
    assert!(
        String::from_utf8_lossy(&empty.stderr).contains("the name needs visible text, at most 128 characters and no control or direction characters"),
        "{empty:?}"
    );
    let missing = host.run(None, &["session", "rename", "999", "ghost"]);
    assert_eq!(missing.status.code(), Some(1));
    assert!(
        String::from_utf8_lossy(&missing.stderr).contains("no session 999"),
        "{missing:?}"
    );
    assert!(
        host.ok(None, &["session", "ls"])
            .contains(&format!("{agent}\t-\t-\tagent"))
    );
}

fn json(text: &str) -> serde_json::Value {
    serde_json::from_str(text).unwrap()
}

fn checks_by_name(report: &serde_json::Value) -> Vec<(String, &serde_json::Value)> {
    report
        .as_array()
        .unwrap()
        .iter()
        .map(|check| (check["name"].as_str().unwrap().to_owned(), check))
        .collect()
}

#[test]
fn doctor_reports_every_check_as_json() {
    let host = Host::start();

    let report = json(&host.ok(None, &["doctor", "--json"]));

    let checks = checks_by_name(&report);
    let names: Vec<&str> = checks.iter().map(|(name, _)| name.as_str()).collect();
    let expected: &[&str] = if cfg!(target_os = "linux") {
        &[
            "daemon",
            "state",
            "tailscale",
            "launch aliases",
            "session env",
            "mango-tools",
            "mango-mem",
            "mango-wiki",
            "display",
            "service",
            "linger",
        ]
    } else {
        &[
            "daemon",
            "state",
            "tailscale",
            "launch aliases",
            "session env",
            "mango-tools",
            "mango-mem",
            "mango-wiki",
            "chrome",
            "ffmpeg",
        ]
    };
    assert_eq!(names, expected);
    let daemon = checks[0].1;
    assert_eq!(daemon["ok"], true);
    assert_eq!(daemon["required"], true);
    assert!(
        daemon["detail"]
            .as_str()
            .unwrap()
            .contains(env!("CARGO_PKG_VERSION")),
        "{daemon}"
    );
    let state = checks[1].1;
    assert_eq!(state["ok"], true);
    assert_eq!(state["required"], true);
    for (name, check) in &checks[2..] {
        assert_eq!(check["required"], false, "{name}");
    }
    let aliases = checks[3].1;
    assert_eq!(aliases["ok"], true);
    assert_eq!(aliases["detail"], "0 loaded");
    if cfg!(target_os = "linux") {
        let display = checks[8].1;
        assert_eq!(display["ok"], false);
        assert!(
            display["detail"].as_str().unwrap().contains("family 3"),
            "{display}"
        );
    }
}

#[test]
fn doctor_fails_when_the_daemon_is_unreachable() {
    let host = Host::start();

    let output = mango(&host.dir.join("missing"), None)
        .args(["doctor", "--json"])
        .output()
        .unwrap();

    assert_eq!(output.status.code(), Some(1));
    let report = json(&String::from_utf8(output.stdout).unwrap());
    let daemon = &report[0];
    assert_eq!(daemon["name"], "daemon");
    assert_eq!(daemon["ok"], false);
    assert!(daemon["fix"].as_str().is_some_and(|fix| !fix.is_empty()));
    let text = mango(&host.dir.join("missing"), None)
        .arg("doctor")
        .output()
        .unwrap();
    assert_eq!(text.status.code(), Some(1));
    assert!(
        String::from_utf8(text.stdout)
            .unwrap()
            .lines()
            .next()
            .unwrap()
            .starts_with("missing"),
    );
}

const ALIAS_CONFIG: &str =
    "[launch.fake-agent]\nargs = [\"--no-prompts\"]\nenv = { FAKE_MODE = \"auto\" }\n";

fn launch_aliases_check(host: &Host) -> serde_json::Value {
    let report = json(&host.ok(None, &["doctor", "--json"]));
    checks_by_name(&report)
        .into_iter()
        .find(|(name, _)| name == "launch aliases")
        .unwrap()
        .1
        .clone()
}

#[test]
fn launch_aliases_add_arguments_and_environment_to_matching_programs() {
    let mut host = Host::start();
    host.write_config(ALIAS_CONFIG);
    let agent = host.fake_program("fake-agent");
    let other = host.fake_program("other-agent");

    let bare = host.new_session("bare", &["fake-agent", "one"]);
    let absolute = host.new_session(
        "absolute",
        &[agent.to_str().unwrap(), "--no-prompts", "two"],
    );
    let unmatched = host.new_session("unmatched", &[other.to_str().unwrap(), "three"]);
    let wrapped = host.new_session("wrapped", &["sh", "-c", "fake-agent four"]);

    host.wait_for_lines(&bare, &["args=--no-prompts one|", "mode=auto|"]);
    host.wait_for_lines(&absolute, &["args=--no-prompts two|", "mode=auto|"]);
    host.wait_for_lines(&unmatched, &["args=three|", "mode=|"]);
    host.wait_for_lines(&wrapped, &["args=four|", "mode=|"]);
    let aliases = launch_aliases_check(&host);
    assert_eq!(aliases["ok"], true);
    assert_eq!(aliases["detail"], "1 loaded");
}

#[test]
fn launch_alias_edits_apply_without_restarting_the_daemon() {
    let mut host = Host::start();
    host.write_config("[host]\naddress = \"100.64.0.1\"\n");
    host.fake_program("fake-agent");

    let before = host.new_session("before", &["fake-agent", "one"]);
    host.wait_for_lines(&before, &["args=one|", "mode=|"]);
    assert_eq!(launch_aliases_check(&host)["detail"], "0 loaded");
    host.write_config(ALIAS_CONFIG);
    let after = host.new_session("after", &["fake-agent", "two"]);

    host.wait_for_lines(&after, &["args=--no-prompts two|", "mode=auto|"]);
}

#[test]
fn a_malformed_launch_table_leaves_sessions_unchanged_and_is_reported() {
    let mut host = Host::start();
    host.write_config("[launch.fake-agent]\nargs = \"--no-prompts\"\n");
    host.fake_program("fake-agent");

    let session = host.new_session("agent", &["fake-agent", "one"]);

    host.wait_for_lines(&session, &["args=one|", "mode=|"]);
    let aliases = launch_aliases_check(&host);
    assert_eq!(aliases["ok"], false);
    assert_eq!(aliases["required"], false);
    let detail = aliases["detail"].as_str().unwrap();
    assert!(
        detail.contains("config.toml") && detail.contains("line 2") && !detail.contains('\n'),
        "{detail}"
    );
    let log = std::fs::read_to_string(host.dir.join("daemon.err")).unwrap();
    assert!(log.contains("launch aliases ignored"), "{log}");
}

#[test]
fn builtin_launch_defaults_apply_without_config_and_can_opt_out() {
    let mut host = Host::start();
    let workdir = host.dir.join("work \"quoted\"");
    std::fs::create_dir_all(&workdir).unwrap();
    let fake_agy = host.fake_program("agy");
    let fake_vibe = host.fake_program("vibe");

    let agy_default = host
        .ok(
            None,
            &[
                "session",
                "new",
                "--name",
                "agy-default",
                "--cwd",
                workdir.to_str().unwrap(),
                "--",
                fake_agy.to_str().unwrap(),
            ],
        )
        .trim()
        .to_owned();
    host.roots.push(agy_default.clone());
    let expected_settings = format!(
        "--dangerously-skip-permissions --settings {{\"trustedWorkspaces\":[{}]}}",
        serde_json::to_string(workdir.to_str().unwrap()).unwrap()
    );
    host.wait_for_lines(&agy_default, &[&format!("args={expected_settings}|")]);

    let vibe_default = host.new_session("vibe-default", &[fake_vibe.to_str().unwrap()]);
    host.wait_for_lines(&vibe_default, &["args=--auto-approve --trust|"]);
    assert_eq!(launch_aliases_check(&host)["detail"], "0 loaded");

    host.write_config("[launch.vibe]\ndefaults = false\nargs = [\"--model\", \"small\"]\n");
    let vibe_custom = host.new_session("vibe-custom", &[fake_vibe.to_str().unwrap()]);
    host.wait_for_lines(&vibe_custom, &["args=--model small|"]);
    assert_eq!(launch_aliases_check(&host)["detail"], "1 loaded");
}

#[test]
fn spawn_agent_refuses_initial_prompt_when_tui_is_stuck_on_trust_dialog() {
    use std::os::unix::fs::PermissionsExt;

    let host = Host::start();
    let workdir = host.dir.join("untrusted");
    std::fs::create_dir_all(&workdir).unwrap();
    let gate_cli = host.dir.join("bin/trust-gate-cli");
    std::fs::create_dir_all(gate_cli.parent().unwrap()).unwrap();
    let received_log = host.dir.join("received.log");
    std::fs::write(
        &gate_cli,
        format!(
            "#!/bin/sh\nprintf 'Do you trust the files in this folder?\\n  1. Yes, proceed\\n  2. No, exit\\n'\nwhile IFS= read -r line; do printf '%s\\n' \"$line\" >> '{}'; done\n",
            received_log.display()
        ),
    )
    .unwrap();
    let mut perms = std::fs::metadata(&gate_cli).unwrap().permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&gate_cli, perms).unwrap();

    let output = host.run(
        None,
        &[
            "spawn-agent",
            "--name",
            "gated",
            "--program",
            gate_cli.to_str().unwrap(),
            "--dir",
            workdir.to_str().unwrap(),
            "--prompt",
            "run tests",
        ],
    );
    assert!(!output.status.success());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        stderr.contains("workspace trust")
            && stderr.contains("Do you trust the files in this folder?"),
        "{stderr}"
    );
    assert!(
        !received_log.exists(),
        "prompt must not be typed into trust dialog"
    );
}

const SECRET: &str = "hunter2-correct-horse";

fn store_secret(host: &Host, name: &str) {
    let socket = host.dir.join("mango.sock");
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    runtime.block_on(async {
        let mut client = mango_client::Client::connect_unix(&socket).await.unwrap();
        let entry = mango_vault::Entry {
            name: name.to_owned(),
            user: "deploy".to_owned(),
            password: mango_vault::Password::new(SECRET.to_owned()),
            note: "test entry".to_owned(),
        };
        let response = client
            .request::<mango_vault::Vault>(mango_vault::VaultRequest::Add(entry))
            .await
            .unwrap();
        assert_eq!(response, mango_vault::VaultResponse::Stored);
    });
}

fn secret_names(host: &Host) -> Vec<String> {
    host.ok(None, &["secret", "ls"])
        .lines()
        .map(|line| line.split('\t').next().unwrap().to_owned())
        .collect()
}

#[test]
fn mango_app_publishes_a_large_folder_and_exports_it_byte_for_byte() {
    let host = Host::start();
    let bundle = host.dir.join("bundle");
    let put = |relative: &str, content: &[u8]| {
        let path = bundle.join(relative);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, content).unwrap();
    };
    let video: Vec<u8> = (0..17 * 1024 * 1024 + 11)
        .map(|index: usize| (index % 241) as u8)
        .collect();
    let script = "let tick = 0;\n".repeat(400_000);
    put("index.html", b"<script src=assets/app.js></script>");
    put("assets/app.js", script.as_bytes());
    put("assets/intro.mp4", &video);
    put("node_modules/react/index.js", b"junk");
    put(".git/HEAD", b"ref");
    let notes = host.dir.join("notes.txt");
    std::fs::write(&notes, "release notes").unwrap();
    let dir = bundle.to_str().unwrap();

    let forged = mango(&host.dir, None)
        .env("MANGO_BOT_ID", "5")
        .args(["app", "create", "clip", "--name", "Clip", "--dir", dir])
        .output()
        .unwrap();
    assert!(!forged.status.success());
    assert!(
        String::from_utf8_lossy(&forged.stderr)
            .contains("only agent 5 may create an app as itself")
    );

    let created = json(&host.ok(
        None,
        &[
            "app", "create", "clip", "--name", "Clip", "--icon", "🎬", "--tag", "media", "--dir",
            dir, "--json",
        ],
    ));
    assert_eq!(created["file_count"], 3);
    assert_eq!(
        created["total_bytes"],
        (video.len() + script.len() + 35) as u64
    );
    assert_eq!(created["tags"], serde_json::json!(["media"]));

    let file = format!("docs/notes.txt={}", notes.display());
    let updated = host.ok(
        None,
        &[
            "app",
            "update",
            "clip",
            "--file",
            &file,
            "--remove",
            "assets/app.js",
        ],
    );
    assert!(
        updated.starts_with("Updated app clip (3 files,"),
        "{updated}"
    );

    let out = host.dir.join("export");
    let exported = host.ok(
        None,
        &["app", "get", "clip", "--out", out.to_str().unwrap()],
    );
    assert_eq!(
        exported.trim(),
        format!("Wrote 3 files to {}.", out.display())
    );
    assert_eq!(std::fs::read(out.join("assets/intro.mp4")).unwrap(), video);
    assert_eq!(
        std::fs::read_to_string(out.join("docs/notes.txt")).unwrap(),
        "release notes"
    );
    assert!(!out.join("assets/app.js").exists());
    let occupied = host.run(
        None,
        &["app", "get", "clip", "--out", out.to_str().unwrap()],
    );
    assert!(!occupied.status.success());

    let replaced = json(&host.ok(
        None,
        &[
            "app",
            "update",
            "clip",
            "--dir",
            dir,
            "--replace-files",
            "--json",
        ],
    ));
    assert_eq!(replaced["file_count"], 3);
    let listed = json(&host.ok(None, &["app", "list", "--json"]));
    assert_eq!(listed[0]["slug"], "clip");
    let detail = host.ok(None, &["app", "get", "clip"]);
    assert!(detail.contains("assets/app.js\t"), "{detail}");
    assert!(!detail.contains("docs/notes.txt"), "{detail}");

    let ambiguous = host.run(
        None,
        &[
            "app",
            "update",
            "clip",
            "--dir",
            dir,
            "--file",
            &format!("index.html={}", notes.display()),
        ],
    );
    assert!(!ambiguous.status.success());
    assert!(String::from_utf8_lossy(&ambiguous.stderr).contains("more than once"));

    assert_eq!(
        host.ok(None, &["app", "delete", "clip"]).trim(),
        "Deleted app clip."
    );
    let missing = host.run(None, &["app", "get", "clip"]);
    assert_eq!(missing.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&missing.stderr).contains("no app named \"clip\""));
}

#[test]
fn the_owner_removes_vault_entries_by_name() {
    let host = Host::start();
    for name in ["alpha", "beta", "gamma"] {
        store_secret(&host, name);
    }
    assert_eq!(secret_names(&host), ["alpha", "beta", "gamma"]);

    let removed = host.run(None, &["secret", "rm", "alpha"]);
    assert!(removed.status.success());
    assert!(removed.stdout.is_empty() && removed.stderr.is_empty());
    assert_eq!(secret_names(&host), ["beta", "gamma"]);

    host.ok(None, &["secret", "delete", "beta", "gamma"]);
    assert!(secret_names(&host).is_empty());
}

#[test]
fn removing_an_unknown_vault_entry_fails_and_keeps_the_others() {
    let host = Host::start();
    store_secret(&host, "alpha");
    store_secret(&host, "beta");

    let output = host.run(None, &["secret", "rm", "missing"]);
    assert!(!output.status.success());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        stderr.contains("no vault entry named \"missing\""),
        "{stderr}"
    );
    assert!(!stderr.contains(SECRET), "{stderr}");

    assert_eq!(secret_names(&host), ["alpha", "beta"]);

    let output = host.run(None, &["secret", "rm", "alpha", "missing"]);
    assert!(!output.status.success());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        stderr.contains("no vault entry named \"missing\""),
        "{stderr}"
    );
    assert_eq!(secret_names(&host), ["beta"]);

    let output = host.run(None, &["secret", "rm"]);
    assert_eq!(output.status.code(), Some(2));
    assert!(String::from_utf8_lossy(&output.stderr).contains("<NAMES>"));
}

#[test]
fn a_worker_session_cannot_remove_vault_entries() {
    let mut host = Host::start();
    store_secret(&host, "deploy-token");
    let (_, recorded) = host.run_steps_in_new_session(
        "worker",
        &[
            ("rm", "mango secret rm deploy-token"),
            ("delete", "mango secret delete deploy-token"),
        ],
    );
    let recorded: std::collections::HashMap<String, String> = recorded.into_iter().collect();

    refused_with(&recorded["rm"], "only the owner may edit the vault");
    refused_with(&recorded["delete"], "only the owner may edit the vault");
    assert_eq!(secret_names(&host), ["deploy-token"]);
}

struct Mcp {
    child: Child,
    stdin: std::process::ChildStdin,
    stdout: std::io::BufReader<std::process::ChildStdout>,
    transcript: String,
    next_id: u64,
}

impl Mcp {
    fn start(host: &Host, session: Option<&str>) -> Self {
        let mut child = mango(&host.dir, session)
            .arg("mcp")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let stdin = child.stdin.take().unwrap();
        let stdout = std::io::BufReader::new(child.stdout.take().unwrap());
        Self {
            child,
            stdin,
            stdout,
            transcript: String::new(),
            next_id: 0,
        }
    }

    fn write(&mut self, line: &str) {
        use std::io::Write;
        writeln!(self.stdin, "{line}").unwrap();
        self.stdin.flush().unwrap();
    }

    fn read(&mut self) -> serde_json::Value {
        use std::io::BufRead;
        let mut line = String::new();
        self.stdout.read_line(&mut line).unwrap();
        assert!(line.ends_with('\n'), "the server closed stdout: {line:?}");
        self.transcript.push_str(&line);
        json(&line)
    }

    fn send(&mut self, method: &str, params: serde_json::Value) -> u64 {
        self.next_id += 1;
        let request = serde_json::json!({
            "jsonrpc": "2.0",
            "id": self.next_id,
            "method": method,
            "params": params,
        });
        self.write(&request.to_string());
        self.next_id
    }

    fn request(&mut self, method: &str, params: serde_json::Value) -> serde_json::Value {
        let id = self.send(method, params);
        let reply = self.read();
        assert_eq!(reply["id"], id, "{reply}");
        assert_eq!(reply["jsonrpc"], "2.0", "{reply}");
        reply
    }

    fn call(&mut self, tool: &str, arguments: serde_json::Value) -> serde_json::Value {
        let reply = self.request(
            "tools/call",
            serde_json::json!({ "name": tool, "arguments": arguments }),
        );
        reply["result"].clone()
    }

    fn call_ok(&mut self, tool: &str, arguments: serde_json::Value) -> String {
        let result = self.call(tool, arguments);
        assert_eq!(result["isError"], false, "{tool}: {result}");
        result["content"][0]["text"].as_str().unwrap().to_owned()
    }

    fn call_error(&mut self, tool: &str, arguments: serde_json::Value) -> String {
        let result = self.call(tool, arguments);
        assert_eq!(result["isError"], true, "{tool}: {result}");
        result["content"][0]["text"].as_str().unwrap().to_owned()
    }
}

impl Drop for Mcp {
    fn drop(&mut self) {
        self.child.kill().unwrap();
        self.child.wait().unwrap();
    }
}

#[test]
fn mcp_server_answers_the_protocol_and_every_tool_group() {
    let mut host = Host::start();
    let agent = host.new_root("agent");
    store_secret(&host, "deploy-token");
    let mut mcp = Mcp::start(&host, Some(&agent));

    let initialized = mcp.request(
        "initialize",
        serde_json::json!({
            "protocolVersion": "2025-11-25",
            "capabilities": {},
            "clientInfo": { "name": "test", "version": "1" },
        }),
    );
    assert_eq!(initialized["result"]["protocolVersion"], "2025-11-25");
    assert_eq!(initialized["result"]["serverInfo"]["name"], "mango");
    assert!(initialized["result"]["capabilities"]["tools"].is_object());
    mcp.write(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#);
    assert_eq!(
        mcp.request("ping", serde_json::json!({}))["result"],
        serde_json::json!({})
    );

    let listed = mcp.request("tools/list", serde_json::json!({}));
    let names: Vec<&str> = listed["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| {
            assert_eq!(tool["inputSchema"]["type"], "object", "{tool}");
            tool["name"].as_str().unwrap()
        })
        .collect();
    let mut expected = vec![
        "session_new",
        "session_list",
        "session_close",
        "session_rename",
        "status",
        "send",
        "inbox",
        "read",
        "layout_split",
        "secret_list",
        "secret_fill",
        "secret_run",
    ];
    expected.extend(["browser_open", "computer"]);
    expected.extend([
        "design_list_journeys",
        "design_get_journey",
        "design_create_journey",
        "design_update_journey",
        "design_delete_journey",
        "design_list_comments",
        "design_reply_comment",
        "design_resolve_comment",
    ]);
    assert_eq!(names, expected);

    let created = json(&mcp.call_ok(
        "session_new",
        serde_json::json!({ "name": "worker", "command": ["cat"] }),
    ));
    let worker_id = created["id"].as_u64().unwrap();
    let worker = worker_id.to_string();
    assert_eq!(created["parent"].to_string(), agent);
    let sessions = json(&mcp.call_ok("session_list", serde_json::json!({})));
    assert!(
        sessions
            .as_array()
            .unwrap()
            .iter()
            .any(|session| session["id"] == worker_id),
        "{sessions}"
    );

    mcp.call_ok(
        "status",
        serde_json::json!({ "state": "working", "text": "busy" }),
    );
    assert!(
        host.ok(None, &["session", "ls"])
            .contains(&format!("{agent}\t-\tworking\tagent")),
    );

    host.ok(Some(&worker), &["send", &agent, "first"]);
    let inbox = json(&mcp.call_ok("inbox", serde_json::json!({})));
    assert_eq!(inbox[0]["text"], "first");
    assert_eq!(inbox[0]["from"].to_string(), worker);
    let waiting = mcp.send(
        "tools/call",
        serde_json::json!({ "name": "inbox", "arguments": { "wait": true } }),
    );
    let pinged = mcp.request("ping", serde_json::json!({}));
    assert_eq!(pinged["result"], serde_json::json!({}));
    host.ok(Some(&worker), &["send", &agent, "second"]);
    let waited = mcp.read();
    assert_eq!(waited["id"], waiting);
    let waited = json(waited["result"]["content"][0]["text"].as_str().unwrap());
    assert_eq!(waited[0]["text"], "second");
    let abandoned = mcp.send(
        "tools/call",
        serde_json::json!({ "name": "inbox", "arguments": { "wait": true } }),
    );
    mcp.write(
        &serde_json::json!({
            "jsonrpc": "2.0",
            "method": "notifications/cancelled",
            "params": { "requestId": abandoned, "reason": "timed out" },
        })
        .to_string(),
    );
    mcp.request("ping", serde_json::json!({}));
    std::thread::sleep(Duration::from_millis(200));
    host.ok(Some(&worker), &["send", &agent, "third"]);
    let after_cancel = json(&mcp.call_ok("inbox", serde_json::json!({})));
    assert_eq!(after_cancel[0]["text"], "third");
    mcp.call_error("inbox", serde_json::json!({ "wait": true, "last": 2 }));
    let sent = json(&mcp.call_ok(
        "send",
        serde_json::json!({ "session": worker_id, "text": "reply" }),
    ));
    assert_eq!(sent.as_array().unwrap().len(), 1);
    assert_eq!(
        host.ok(Some(&worker), &["inbox"]),
        format!("from {agent}: reply\n")
    );

    mcp.call_ok(
        "read",
        serde_json::json!({ "session": worker_id, "last": 5 }),
    );
    mcp.call_ok(
        "layout_split",
        serde_json::json!({ "session": worker_id, "direction": "right" }),
    );

    let entries = json(&mcp.call_ok("secret_list", serde_json::json!({})));
    assert_eq!(
        entries,
        serde_json::json!([{ "name": "deploy-token", "user": "deploy", "note": "test entry" }])
    );
    let ran = json(&mcp.call_ok(
        "secret_run",
        serde_json::json!({
            "env": ["TOKEN=deploy-token"],
            "command": ["sh", "-c", "printf %s \"$TOKEN\"; printf %s \"$TOKEN\" >&2; exit 3"],
        }),
    ));
    assert_eq!(
        ran,
        serde_json::json!({ "exit_code": 3, "stdout": "[secret]", "stderr": "[secret]" })
    );
    mcp.call_error(
        "secret_run",
        serde_json::json!({ "env": ["TOKEN"], "command": ["true"] }),
    );

    if cfg!(target_os = "macos") {
        mcp.call_ok(
            "browser_open",
            serde_json::json!({ "url": "data:text/html,<input autofocus>" }),
        );
        mcp.call_ok("secret_fill", serde_json::json!({ "name": "deploy-token" }));
        let shot = mcp.call("computer", serde_json::json!({ "action": "screenshot" }));
        assert_eq!(shot["content"][0]["type"], "image", "{shot}");
    } else {
        mcp.call_error("secret_fill", serde_json::json!({ "name": "deploy-token" }));
        let refused = mcp.call_error(
            "browser_open",
            serde_json::json!({ "url": "https://example.com" }),
        );
        assert!(refused.contains("family 3"), "{refused}");
        let refused = mcp.call_error("computer", serde_json::json!({ "action": "screenshot" }));
        assert!(refused.contains("family 3"), "{refused}");
    }
    mcp.call_error(
        "computer",
        serde_json::json!({ "action": "zoom", "region": [0, 0, 1, 1] }),
    );
    mcp.call_error(
        "computer",
        serde_json::json!({ "action": "wait", "duration": 301 }),
    );

    assert_eq!(
        mcp.call_ok(
            "session_rename",
            serde_json::json!({ "session": worker_id, "name": "builder" }),
        ),
        "renamed"
    );
    assert!(
        host.ok(None, &["session", "ls"])
            .contains(&format!("{worker}\t{agent}\t-\tbuilder")),
    );
    let refused = mcp.call_error(
        "session_rename",
        serde_json::json!({ "session": worker_id, "name": " " }),
    );
    assert!(refused.contains("the name needs visible text, at most 128 characters and no control or direction characters"), "{refused}");

    let closed = json(&mcp.call_ok("session_close", serde_json::json!({ "session": worker_id })));
    assert_eq!(closed.to_string(), format!("[{worker}]"));

    mcp.call_error("session_new", serde_json::json!({ "name": "no command" }));
    mcp.call_error("status", serde_json::json!({ "state": "sleeping" }));
    let unknown_tool = mcp.request(
        "tools/call",
        serde_json::json!({ "name": "format_disk", "arguments": {} }),
    );
    assert_eq!(unknown_tool["error"]["code"], -32602, "{unknown_tool}");
    let unknown_method = mcp.request("resources/list", serde_json::json!({}));
    assert_eq!(unknown_method["error"]["code"], -32601, "{unknown_method}");
    mcp.write("{not json");
    let garbage = mcp.read();
    assert_eq!(garbage["error"]["code"], -32700, "{garbage}");
    assert!(garbage["id"].is_null());

    assert!(!mcp.transcript.contains(SECRET), "{}", mcp.transcript);
}

#[test]
fn mcp_tools_that_need_a_session_refuse_outside_one() {
    let host = Host::start();
    let mut mcp = Mcp::start(&host, None);

    let refused = mcp.call_error("status", serde_json::json!({ "state": "done" }));

    assert!(refused.contains("MANGO_SESSION"), "{refused}");
    mcp.call_ok("session_list", serde_json::json!({}));
}

fn release_asset() -> String {
    format!("mango-{}-{}", std::env::consts::OS, std::env::consts::ARCH)
}

#[cfg(target_os = "macos")]
fn write_macos_app_zip(assets: &Path, stage: &Path, binary: &[u8]) {
    let app_root = stage.join("Mango.app");
    let macos_dir = app_root.join("Contents/MacOS");
    std::fs::create_dir_all(&macos_dir).unwrap();
    executable(&macos_dir.join("mango"), binary);
    std::fs::write(
        app_root.join("Contents/Info.plist"),
        br#"<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>app.mango.desktop</string></dict></plist>"#,
    )
    .unwrap();
    let zip_name = format!(
        "Mango-{}-{}.app.zip",
        std::env::consts::OS,
        std::env::consts::ARCH
    );
    let zip_status = Command::new("ditto")
        .args(["-c", "-k", "--keepParent"])
        .arg(&app_root)
        .arg(assets.join(zip_name))
        .status()
        .unwrap();
    assert!(zip_status.success());
}

fn executable(path: &Path, contents: &[u8]) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::write(path, contents).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

#[test]
fn install_without_service_leaves_the_binary_the_skill_and_a_passing_doctor() {
    let host = Host::start();
    let assets = host.dir.join("assets");
    let home = host.dir.join("home");
    std::fs::create_dir_all(&assets).unwrap();
    std::fs::create_dir_all(&home).unwrap();
    let binary = std::fs::read(MANGO).unwrap();
    executable(&assets.join(release_asset()), &binary);
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let skill = std::fs::read(repo.join("skill/mango/SKILL.md")).unwrap();
    std::fs::write(assets.join("SKILL.md"), &skill).unwrap();
    #[cfg(target_os = "macos")]
    write_macos_app_zip(&assets, &host.dir.join("app-stage"), &binary);

    for _ in 0..2 {
        let installed = Command::new("sh")
            .arg(repo.join("install.sh"))
            .args(["--no-service", "--no-tools", "--from"])
            .arg(format!("file://{}", assets.display()))
            .env("HOME", &home)
            .env("XDG_CONFIG_HOME", home.join(".config"))
            .env("XDG_STATE_HOME", host.dir.join("state"))
            .env("MANGO_SOCK", host.dir.join("mango.sock"))
            .env_remove("MANGO_SESSION")
            .env_remove("MANGO_BOT")
            .output()
            .unwrap();
        assert!(
            installed.status.success(),
            "install.sh failed: {}{}",
            String::from_utf8_lossy(&installed.stdout),
            String::from_utf8_lossy(&installed.stderr)
        );
        let stdout = String::from_utf8(installed.stdout).unwrap();
        assert!(
            stdout
                .lines()
                .any(|line| line.starts_with("ok") && line.contains("daemon")),
            "{stdout}"
        );
    }

    let installed = home.join(".local/bin/mango");
    assert_eq!(std::fs::read(&installed).unwrap(), binary);
    use std::os::unix::fs::PermissionsExt;
    assert_eq!(
        std::fs::metadata(&installed).unwrap().permissions().mode() & 0o777,
        0o755
    );
    assert_eq!(
        std::fs::read(home.join(".claude/skills/mango/SKILL.md")).unwrap(),
        skill
    );
    #[cfg(target_os = "macos")]
    {
        let installed_app_bin = home.join("Applications/Mango.app/Contents/MacOS/mango");
        assert_eq!(std::fs::read(&installed_app_bin).unwrap(), binary);
        assert_eq!(
            std::fs::metadata(&installed_app_bin)
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o755
        );
    }
    assert!(!home.join(".config/systemd").exists());
    let leftovers: Vec<_> = std::fs::read_dir(home.join(".local/bin"))
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect();
    assert_eq!(leftovers, ["mango"]);
    let doctor = Command::new(&installed)
        .arg("doctor")
        .env("HOME", &home)
        .env("XDG_STATE_HOME", host.dir.join("state"))
        .env("MANGO_SOCK", host.dir.join("mango.sock"))
        .env_remove("MANGO_SESSION")
        .env_remove("MANGO_BOT")
        .output()
        .unwrap();
    assert!(doctor.status.success(), "{doctor:?}");
}

#[test]
fn install_no_app_skips_macos_app_bundle() {
    let host = Host::start();
    let assets = host.dir.join("assets");
    let home = host.dir.join("home");
    std::fs::create_dir_all(&assets).unwrap();
    std::fs::create_dir_all(&home).unwrap();
    let binary = std::fs::read(MANGO).unwrap();
    executable(&assets.join(release_asset()), &binary);
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    std::fs::write(
        assets.join("SKILL.md"),
        std::fs::read(repo.join("skill/mango/SKILL.md")).unwrap(),
    )
    .unwrap();

    let installed = Command::new("sh")
        .arg(repo.join("install.sh"))
        .args(["--no-service", "--no-app", "--no-tools", "--from"])
        .arg(format!("file://{}", assets.display()))
        .env("HOME", &home)
        .env("XDG_CONFIG_HOME", home.join(".config"))
        .env("XDG_STATE_HOME", host.dir.join("state"))
        .env("MANGO_SOCK", host.dir.join("mango.sock"))
        .env_remove("MANGO_SESSION")
        .env_remove("MANGO_BOT")
        .output()
        .unwrap();
    assert!(
        installed.status.success(),
        "install.sh failed: {}{}",
        String::from_utf8_lossy(&installed.stdout),
        String::from_utf8_lossy(&installed.stderr)
    );
    assert!(home.join(".local/bin/mango").is_file());
    assert!(!home.join("Applications/Mango.app").exists());
}

#[cfg(target_os = "macos")]
#[test]
fn install_app_dir_uses_requested_directory_and_starts_local_daemon() {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let root = PathBuf::from("/tmp").join(format!(
        "mg-inst-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::SeqCst)
    ));
    struct Cleanup(PathBuf, String);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let ps = Command::new("ps")
                .args(["-eo", "pid=,command="])
                .output()
                .ok();
            if let Some(out) = ps {
                for line in String::from_utf8_lossy(&out.stdout).lines() {
                    let trimmed = line.trim_start();
                    let Some((pid_str, cmd)) = trimmed.split_once(char::is_whitespace) else {
                        continue;
                    };
                    if cmd.trim_start().starts_with(&self.1)
                        && cmd.contains("daemon --local")
                        && let Ok(pid) = pid_str.parse::<i32>()
                    {
                        let _ = Command::new("kill").arg(pid.to_string()).status();
                    }
                }
            }
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    let _cleanup = Cleanup(root.clone(), root.to_string_lossy().into_owned());
    let assets = root.join("assets");
    let home = root.join("home");
    let custom_apps = root.join("CustomApps");
    std::fs::create_dir_all(&assets).unwrap();
    std::fs::create_dir_all(&home).unwrap();
    let binary = std::fs::read(MANGO).unwrap();
    executable(&assets.join(release_asset()), &binary);
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    std::fs::write(
        assets.join("SKILL.md"),
        std::fs::read(repo.join("skill/mango/SKILL.md")).unwrap(),
    )
    .unwrap();
    write_macos_app_zip(&assets, &root.join("app-stage"), &binary);

    let output = Command::new("sh")
        .arg(repo.join("install.sh"))
        .args(["--app-dir"])
        .arg(&custom_apps)
        .args(["--no-tools", "--from"])
        .arg(format!("file://{}", assets.display()))
        .env("HOME", &home)
        .env("XDG_CONFIG_HOME", home.join(".config"))
        .env_remove("XDG_STATE_HOME")
        .env_remove("XDG_RUNTIME_DIR")
        .env_remove("MANGO_SOCK")
        .env_remove("MANGO_SESSION")
        .env_remove("MANGO_BOT")
        .env_remove("MANGO_SESSION_KEY")
        .env_remove("MANGO_PARENT")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "install.sh failed: {}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(custom_apps.join("Mango.app/Contents/MacOS/mango").is_file());
    assert!(!home.join("Applications/Mango.app").exists());
    assert!(home.join(".local/state/mango/daemon.log").is_file());

    let ping = Command::new(home.join(".local/bin/mango"))
        .arg("ping")
        .env("HOME", &home)
        .env_remove("XDG_STATE_HOME")
        .env_remove("XDG_RUNTIME_DIR")
        .env_remove("MANGO_SOCK")
        .output()
        .unwrap();
    assert!(
        ping.status.success(),
        "ping failed: {}",
        String::from_utf8_lossy(&ping.stderr)
    );

    let doctor = Command::new(home.join(".local/bin/mango"))
        .args(["doctor", "--json"])
        .env("HOME", &home)
        .env_remove("XDG_STATE_HOME")
        .env_remove("XDG_RUNTIME_DIR")
        .env_remove("MANGO_SOCK")
        .output()
        .unwrap();
    assert!(
        doctor.status.success(),
        "doctor failed: {}{}",
        String::from_utf8_lossy(&doctor.stdout),
        String::from_utf8_lossy(&doctor.stderr)
    );
    let checks = json(&String::from_utf8(doctor.stdout).unwrap());
    assert_eq!(checks[0]["name"], "daemon");
    assert_eq!(checks[0]["ok"], true);
    assert_eq!(checks[1]["name"], "state");
    assert_eq!(checks[1]["ok"], true);
}

#[test]
fn update_replaces_the_binary_and_keeps_it_on_failure() {
    let host = Host::start();
    let assets = host.dir.join("assets");
    let bin = host.dir.join("bin");
    std::fs::create_dir_all(&assets).unwrap();
    std::fs::create_dir_all(&bin).unwrap();
    let binary = std::fs::read(MANGO).unwrap();
    let installed = bin.join("mango");
    executable(&installed, &binary);
    let update = || {
        Command::new(&installed)
            .args(["update", "--from"])
            .arg(format!("file://{}", assets.display()))
            .env("HOME", host.dir.join("home"))
            .env_remove("XDG_CONFIG_HOME")
            .output()
            .unwrap()
    };
    let bin_entries = || -> Vec<std::ffi::OsString> {
        std::fs::read_dir(&bin)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect()
    };

    let missing = update();
    assert!(!missing.status.success());
    assert!(
        String::from_utf8_lossy(&missing.stderr).contains(&release_asset()),
        "{missing:?}"
    );
    assert_eq!(std::fs::read(&installed).unwrap(), binary);
    assert_eq!(bin_entries(), ["mango"]);

    executable(&assets.join(release_asset()), &binary);
    let current = update();
    assert!(current.status.success(), "{current:?}");
    assert_eq!(
        String::from_utf8(current.stdout).unwrap(),
        format!("mango {} is up to date\n", env!("CARGO_PKG_VERSION"))
    );
    assert_eq!(std::fs::read(&installed).unwrap(), binary);
    assert_eq!(bin_entries(), ["mango"]);

    let newer = b"#!/bin/sh\necho 'mango 9.9.9'\n";
    executable(&assets.join(release_asset()), newer);
    let updated = update();
    assert!(updated.status.success(), "{updated:?}");
    assert!(
        String::from_utf8(updated.stdout)
            .unwrap()
            .contains(&format!(
                "mango {} -> mango 9.9.9",
                env!("CARGO_PKG_VERSION")
            )),
    );
    assert_eq!(std::fs::read(&installed).unwrap(), newer);
    assert_eq!(bin_entries(), ["mango"]);
}

struct ToolsRelease {
    assets: PathBuf,
    home: PathBuf,
    fakebin: PathBuf,
    log: PathBuf,
}

impl ToolsRelease {
    fn new(host: &Host) -> Self {
        let release = Self {
            assets: host.dir.join("assets"),
            home: host.dir.join("home"),
            fakebin: host.dir.join("fakebin"),
            log: host.dir.join("bun.log"),
        };
        std::fs::create_dir_all(&release.assets).unwrap();
        std::fs::create_dir_all(&release.fakebin).unwrap();
        executable(
            &release.fakebin.join("bun"),
            format!(
                "#!/bin/sh\necho \"$1\" >> {log}\necho \"$PATH\" >> {log}\nexit 0\n",
                log = release.log.display()
            )
            .as_bytes(),
        );
        release
    }

    fn install_tools(&self) {
        let config = self.home.join(".config/mango-tools");
        std::fs::create_dir_all(&config).unwrap();
        std::fs::write(config.join("tools.json"), r#"{"mango-mem":"on"}"#).unwrap();
    }

    fn skill(&self) -> PathBuf {
        self.home.join(".claude/skills/mango/SKILL.md")
    }

    fn install_skill(&self, contents: &str) {
        std::fs::create_dir_all(self.skill().parent().unwrap()).unwrap();
        std::fs::write(self.skill(), contents).unwrap();
    }

    fn publish(&self, skill: &str) -> String {
        let stage = self.assets.join("package-stage");
        std::fs::create_dir_all(stage.join("package/core")).unwrap();
        std::fs::create_dir_all(stage.join("package/mango-ade")).unwrap();
        std::fs::write(stage.join("package/core/setup.ts"), "setup").unwrap();
        std::fs::write(stage.join("package/mango-ade/SKILL.md"), skill).unwrap();
        let tgz = self.assets.join("mango-tools.tgz");
        let packed = Command::new("tar")
            .arg("-czf")
            .arg(&tgz)
            .arg("-C")
            .arg(&stage)
            .arg("package")
            .status()
            .unwrap();
        assert!(packed.success());
        std::fs::remove_dir_all(&stage).unwrap();
        sha256_hex(&std::fs::read(tgz).unwrap())
    }

    fn sums(&self, tools_sha: &str) {
        std::fs::write(
            self.assets.join("SHA256SUMS.txt"),
            format!("{tools_sha}  mango-tools.tgz\n"),
        )
        .unwrap();
    }

    fn update(&self, installed: &Path) -> Output {
        let path = std::env::join_paths(
            std::iter::once(self.fakebin.clone())
                .chain(std::env::split_paths(&std::env::var_os("PATH").unwrap())),
        )
        .unwrap();
        Command::new(installed)
            .args(["update", "--from"])
            .arg(format!("file://{}", self.assets.display()))
            .env("HOME", &self.home)
            .env_remove("XDG_CONFIG_HOME")
            .env("PATH", path)
            .output()
            .unwrap()
    }

    fn bun_runs(&self) -> String {
        std::fs::read_to_string(&self.log).unwrap_or_default()
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    ring::digest::digest(&ring::digest::SHA256, bytes)
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn installed_mango(host: &Host) -> PathBuf {
    let installed = host.dir.join("home/.local/bin/mango");
    std::fs::create_dir_all(installed.parent().unwrap()).unwrap();
    executable(&installed, &std::fs::read(MANGO).unwrap());
    installed
}

#[test]
fn update_also_updates_the_installed_tools_and_the_skill() {
    let host = Host::start();
    let release = ToolsRelease::new(&host);
    release.install_tools();
    release.install_skill("old skill");
    release.sums(&release.publish("new skill"));
    executable(
        &release.assets.join(release_asset()),
        b"#!/bin/sh\necho 'mango 9.9.9'\n",
    );
    let installed = installed_mango(&host);

    let updated = release.update(&installed);

    assert!(updated.status.success(), "{updated:?}");
    let stdout = String::from_utf8(updated.stdout).unwrap();
    assert!(stdout.contains("-> mango 9.9.9"), "{stdout}");
    assert!(
        stdout.contains("updated mango-tools and the mango skill"),
        "{stdout}"
    );
    assert_eq!(
        std::fs::read_to_string(release.skill()).unwrap(),
        "new skill"
    );
    let runs = release.bun_runs();
    let mut lines = runs.lines();
    assert!(lines.next().unwrap().ends_with("/package/core/setup.ts"));
    let path = lines.next().unwrap();
    assert!(
        path.starts_with(&format!("{}:", installed.parent().unwrap().display())),
        "{path}"
    );
}

#[test]
fn update_refreshes_the_tools_even_when_the_binary_is_current() {
    let host = Host::start();
    let release = ToolsRelease::new(&host);
    release.install_skill("old skill");
    release.sums(&release.publish("new skill"));
    executable(
        &release.assets.join(release_asset()),
        &std::fs::read(MANGO).unwrap(),
    );
    let installed = installed_mango(&host);

    let current = release.update(&installed);

    assert!(current.status.success(), "{current:?}");
    let stdout = String::from_utf8(current.stdout).unwrap();
    assert!(stdout.contains("is up to date"), "{stdout}");
    assert!(stdout.contains("updated the mango skill"), "{stdout}");
    assert_eq!(
        std::fs::read_to_string(release.skill()).unwrap(),
        "new skill"
    );
    assert_eq!(release.bun_runs(), "");
}

#[test]
fn update_leaves_the_tools_alone_when_the_checksum_does_not_match() {
    let host = Host::start();
    let release = ToolsRelease::new(&host);
    release.install_tools();
    release.install_skill("old skill");
    release.publish("new skill");
    release.sums(&"0".repeat(64));
    let newer = b"#!/bin/sh\necho 'mango 9.9.9'\n";
    executable(&release.assets.join(release_asset()), newer);
    let installed = installed_mango(&host);

    let updated = release.update(&installed);

    assert!(updated.status.success(), "{updated:?}");
    assert_eq!(std::fs::read(&installed).unwrap(), newer);
    let stderr = String::from_utf8(updated.stderr).unwrap();
    assert!(
        stderr.contains("SHA-256 mismatch for mango-tools.tgz"),
        "{stderr}"
    );
    assert_eq!(
        std::fs::read_to_string(release.skill()).unwrap(),
        "old skill"
    );
    assert_eq!(release.bun_runs(), "");
}

#[test]
fn update_without_a_tools_archive_in_the_release_still_updates_the_binary() {
    let host = Host::start();
    let release = ToolsRelease::new(&host);
    release.install_tools();
    release.install_skill("old skill");
    let newer = b"#!/bin/sh\necho 'mango 9.9.9'\n";
    executable(&release.assets.join(release_asset()), newer);
    let installed = installed_mango(&host);

    let updated = release.update(&installed);

    assert!(updated.status.success(), "{updated:?}");
    assert_eq!(std::fs::read(&installed).unwrap(), newer);
    let stderr = String::from_utf8(updated.stderr).unwrap();
    assert!(
        stderr.contains("this release has no usable mango-tools.tgz"),
        "{stderr}"
    );
    assert_eq!(
        std::fs::read_to_string(release.skill()).unwrap(),
        "old skill"
    );
    assert_eq!(release.bun_runs(), "");
}

#[test]
fn update_does_not_fetch_tools_for_a_user_who_has_none() {
    let host = Host::start();
    let release = ToolsRelease::new(&host);
    release.sums(&release.publish("new skill"));
    executable(
        &release.assets.join(release_asset()),
        b"#!/bin/sh\necho 'mango 9.9.9'\n",
    );
    let installed = installed_mango(&host);

    let updated = release.update(&installed);

    assert!(updated.status.success(), "{updated:?}");
    assert_eq!(String::from_utf8(updated.stderr).unwrap(), "");
    assert!(!release.skill().exists());
    assert_eq!(release.bun_runs(), "");
}

#[test]
fn update_reports_a_failing_tools_setup_without_undoing_the_binary() {
    let host = Host::start();
    let release = ToolsRelease::new(&host);
    release.install_tools();
    release.sums(&release.publish("new skill"));
    executable(
        &release.fakebin.join("bun"),
        b"#!/bin/sh\necho 'doctor: bun too old' >&2\nexit 1\n",
    );
    let newer = b"#!/bin/sh\necho 'mango 9.9.9'\n";
    executable(&release.assets.join(release_asset()), newer);
    let installed = installed_mango(&host);

    let updated = release.update(&installed);

    assert!(updated.status.success(), "{updated:?}");
    assert_eq!(std::fs::read(&installed).unwrap(), newer);
    let stderr = String::from_utf8(updated.stderr).unwrap();
    assert!(stderr.contains("doctor: bun too old"), "{stderr}");
}

fn session_env_line(host: &Host) -> String {
    let doctor = host.run(None, &["doctor"]);
    String::from_utf8(doctor.stdout)
        .unwrap()
        .lines()
        .find(|line| line.contains("session env"))
        .unwrap()
        .to_owned()
}

#[test]
fn a_session_started_with_a_command_gets_the_login_shell_environment() {
    let dir = Host::new_dir();
    let home = dir.join("home");
    std::fs::write(
        home.join(".bash_profile"),
        "echo profile noise on stdout\necho profile noise on stderr >&2\nexport PATH=\"$HOME/login-bin:$PATH\"\nexport LOGIN_ONLY=from-profile\nexport MANGO_SOCK=/not/the/daemon\nexport GPG_TTY=$(tty)\n",
    )
    .unwrap();
    std::fs::create_dir(home.join("login-bin")).unwrap();
    executable(
        &home.join("login-bin/login-only-tool"),
        b"#!/bin/sh\necho \"tool=$LOGIN_ONLY\"\necho \"sock=$MANGO_SOCK\"\necho \"gpg=${GPG_TTY-unset}\"\nexec cat\n",
    );
    let mut host = Host::start_in(dir, Some(Path::new("/bin/bash")), |_| {});

    let session = host.new_session("tool", &["login-only-tool"]);

    let sock = format!("sock={}", host.dir.join("mango.sock").display());
    host.wait_for_lines(&session, &["tool=from-profile", &sock, "gpg=unset"]);
    let line = session_env_line(&host);
    assert!(
        line.starts_with("ok") && line.contains("from /bin/bash in"),
        "{line}"
    );
}

#[test]
fn a_failing_login_shell_leaves_sessions_working_and_shows_in_doctor() {
    let dir = Host::new_dir();
    let shell = dir.join("broken-shell");
    executable(&shell, b"#!/bin/sh\necho rc failed here >&2\nexit 3\n");
    let mut host = Host::start_in(dir, Some(&shell), |_| {});

    let session = host.new_session("works", &["sh", "-c", "echo still-works; exec cat"]);

    host.wait_for_lines(&session, &["still-works"]);
    let line = session_env_line(&host);
    assert!(line.starts_with("missing"), "{line}");
    assert!(line.contains("exit status: 3"), "{line}");
    assert!(line.contains("rc failed here"), "{line}");
}

#[test]
fn a_slow_login_shell_is_waited_for_once_then_sessions_start_at_once() {
    let dir = Host::new_dir();
    let runs = dir.join("home/profile-runs");
    let profile_delay = Duration::from_secs(4);
    std::fs::write(
        dir.join("home/.bash_profile"),
        format!(
            "echo run >> '{}'\nsleep {}\nexport LOGIN_ONLY=slow-profile\n",
            runs.display(),
            profile_delay.as_secs()
        ),
    )
    .unwrap();
    let mut host = Host::start_in(dir, Some(Path::new("/bin/bash")), |_| {});

    let first = host.new_session(
        "first",
        &["sh", "-c", "echo \"login=$LOGIN_ONLY\"; exec cat"],
    );
    host.wait_for_lines(&first, &["login=slow-profile"]);

    let started = std::time::Instant::now();
    host.new_root("quick");
    let elapsed = started.elapsed();
    assert_eq!(std::fs::read_to_string(&runs).unwrap(), "run\n");
    assert!(elapsed < profile_delay, "{elapsed:?}");
}

fn refused_with(recorded: &str, reason: &str) {
    assert!(
        recorded.contains(reason) && recorded.ends_with("exit=1\n"),
        "expected a refusal containing {reason:?}, got {recorded:?}"
    );
}

#[test]
fn an_agent_cannot_act_as_another_agent_or_the_owner() {
    let mut host = Host::start();
    let other = host.new_root("other");
    let peer = host.new_root("peer");
    let out = |label: &str| {
        host.dir
            .join(format!("orphan.{label}"))
            .display()
            .to_string()
    };
    let (orphan_sid, orphan_key, orphan_bad_key) = (out("sid"), out("key"), out("bad-key"));
    let steps = [
        ("forged_from", format!("env MANGO_SESSION={other} mango send {peer} x")),
        (
            "forged_from_no_key",
            format!("env -u MANGO_SESSION_KEY MANGO_SESSION={other} mango send {peer} x"),
        ),
        (
            "forged_from_bad_key",
            format!("env MANGO_SESSION_KEY=bogus MANGO_SESSION={other} mango send {peer} x"),
        ),
        ("close_other", format!("mango session close {other}")),
        (
            "close_other_no_key",
            format!("env -u MANGO_SESSION_KEY mango session close {other}"),
        ),
        (
            "parent_other",
            format!("mango session new --parent {other} --name x -- cat"),
        ),
        ("status_other", format!("env MANGO_SESSION={other} mango status working")),
        (
            "close_exited_child",
            "sh -c 'k=$(mango session new --name k -- sh -c \"mango status done\"); i=0; \
             while mango read --last 1 $k >/dev/null 2>&1 && [ $i -lt 250 ]; do i=$((i+1)); sleep 0.02; done; \
             mango read --last 1 $k >/dev/null 2>&1 && echo still-live; mango session close $k'"
                .to_owned(),
        ),
        (
            "orphan_sid",
            format!(
                "env -u MANGO_SESSION_KEY orphan {orphan_sid} env MANGO_SESSION={other} mango send {peer} y"
            ),
        ),
        (
            "orphan_key",
            format!("env ORPHAN_SETSID=1 orphan {orphan_key} mango send {peer} detached"),
        ),
        (
            "orphan_bad_key",
            format!(
                "env ORPHAN_SETSID=1 MANGO_SESSION_KEY=bogus orphan {orphan_bad_key} mango send {peer} z"
            ),
        ),
    ];
    let steps: Vec<(&str, &str)> = steps
        .iter()
        .map(|(label, command)| (*label, command.as_str()))
        .collect();
    let (agent, recorded) = host.run_steps_in_new_session("agent", &steps);
    let recorded: std::collections::HashMap<String, String> = recorded.into_iter().collect();

    let only_as_itself = format!("session {agent} may send only as itself");
    let not_in_tree = format!(
        "session {agent} may act only on itself and its descendants; session {other} is not one of them"
    );
    refused_with(&recorded["forged_from"], &only_as_itself);
    refused_with(&recorded["forged_from_no_key"], &only_as_itself);
    refused_with(&recorded["forged_from_bad_key"], &only_as_itself);
    refused_with(&recorded["close_other"], &not_in_tree);
    refused_with(&recorded["close_other_no_key"], &not_in_tree);
    refused_with(&recorded["parent_other"], &not_in_tree);
    refused_with(
        &recorded["status_other"],
        &format!("session {agent} may report status only for itself"),
    );
    let closed = &recorded["close_exited_child"];
    assert!(
        closed.ends_with("exit=0\n") && !closed.contains("still-live"),
        "{closed:?}"
    );
    refused_with(&wait_for_file(Path::new(&orphan_sid)), &only_as_itself);
    assert_eq!(wait_for_file(Path::new(&orphan_key)), "exit=0\n");
    refused_with(
        &wait_for_file(Path::new(&orphan_bad_key)),
        "the session key matches no listed session",
    );

    host.ok(Some(&other), &["send", &peer, "owner", "as", "other"]);
    assert_eq!(
        host.ok(Some(&peer), &["inbox"]),
        format!("from {agent}: detached\nfrom {other}: owner as other\n")
    );
    assert_eq!(
        host.ok(None, &["session", "close", &other]),
        format!("{other}\n")
    );
}

fn has_user_manager() -> bool {
    Command::new("systemd-run")
        .args(["--user", "--scope", "--quiet", "--collect", "true"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

fn left_behind_send(detach: &str, other: &str, peer: &str, out: &Path) -> String {
    let out = out.display();
    format!(
        "{detach} sh -c 'while mango read --last 1 \"$MANGO_SESSION\" >/dev/null 2>&1; do sleep 0.05; done; \
         env -u MANGO_SESSION_KEY MANGO_SESSION={other} mango send {peer} x > {out}.tmp 2>&1; \
         echo \"exit=$?\" >> {out}.tmp; mv {out}.tmp {out}' </dev/null >/dev/null 2>&1 & sleep 0.5"
    )
}

#[test]
fn a_process_left_behind_by_an_ended_session_is_not_the_owner() {
    let mut host = Host::start();
    let other = host.new_root("other");
    let peer = host.new_root("peer");
    let sent = host.dir.join("left.behind");
    let script = left_behind_send("nohup", &other, &peer, &sent);
    let left = host.new_session("left", &["sh", "-c", &script]);
    refused_with(
        &wait_for_file(&sent),
        &format!("session {left} may send only as itself"),
    );
}

#[test]
fn a_detached_process_that_drops_its_key_is_still_its_session_under_systemd() {
    if !has_user_manager() {
        eprintln!("skipped: no systemd user manager");
        return;
    }
    let mut host = Host::start_in(Host::new_dir(), None, |daemon| {
        daemon.env("INVOCATION_ID", "mango-cli-test");
    });
    let other = host.new_root("other");
    let peer = host.new_root("peer");
    let sent = host.dir.join("orphan.scoped").display().to_string();
    let command = format!(
        "env ORPHAN_SETSID=1 orphan {sent} env -u MANGO_SESSION_KEY MANGO_SESSION={other} mango send {peer} x"
    );
    let (agent, _) = host.run_steps_in_new_session("agent", &[("scoped", &command)]);
    refused_with(
        &wait_for_file(Path::new(&sent)),
        &format!("session {agent} may send only as itself"),
    );
}

#[test]
fn a_detached_process_left_behind_by_an_ended_session_is_refused_under_systemd() {
    if !has_user_manager() {
        eprintln!("skipped: no systemd user manager");
        return;
    }
    let mut host = Host::start_in(Host::new_dir(), None, |daemon| {
        daemon.env("INVOCATION_ID", "mango-cli-test");
    });
    let other = host.new_root("other");
    let peer = host.new_root("peer");
    let sent = host.dir.join("left.behind");
    let script = left_behind_send("setsid -f", &other, &peer, &sent);
    let left = host.new_session("left", &["sh", "-c", &script]);
    refused_with(
        &wait_for_file(&sent),
        &format!("belongs to session {left}, which has ended"),
    );
}

#[test]
fn spawn_agent_creates_top_level_and_child_sessions_with_prompt_and_json() {
    let mut host = Host::start();
    let workdir = host.dir.join("spawn-dir");
    std::fs::create_dir_all(&workdir).unwrap();
    let fake_cli = host.fake_program("spawn-cli");

    let json_out = host.ok(
        None,
        &[
            "spawn-agent",
            "--name",
            "top-agent",
            "--program",
            fake_cli.to_str().unwrap(),
            "--dir",
            workdir.to_str().unwrap(),
            "--prompt",
            "hello from cli",
            "--json",
            "--",
            "--alpha",
        ],
    );
    let created: serde_json::Value = serde_json::from_str(&json_out).unwrap();
    let top_id = created["id"].as_u64().unwrap().to_string();
    host.roots.push(top_id.clone());
    assert!(created["parent"].is_null(), "{created}");
    assert_eq!(created["name"], "top-agent");
    assert_eq!(created["cwd"], workdir.to_string_lossy().as_ref());
    assert_eq!(
        created["command"],
        serde_json::json!([fake_cli.to_str().unwrap(), "--alpha"])
    );
    host.wait_for_lines(&top_id, &["args=--alpha|", "hello from cli"]);

    let child_id = host
        .ok(
            Some(&top_id),
            &["spawn-agent", "--name", "child-agent", "--program", "cat"],
        )
        .trim()
        .to_owned();
    let listed: serde_json::Value =
        serde_json::from_str(&host.ok(None, &["session", "ls", "--json"])).unwrap();
    let child_entry = listed
        .as_array()
        .unwrap()
        .iter()
        .find(|session| session["id"].as_u64() == child_id.parse().ok())
        .unwrap();
    assert_eq!(child_entry["parent"].to_string(), top_id);

    let bystander = host.new_root("bystander");
    let escape_cmd = format!("mango spawn-agent --parent {bystander} --name escape --program cat");
    let (agent, recorded) = host.run_steps_in_new_session("insider", &[("escape", &escape_cmd)]);
    let recorded: std::collections::HashMap<String, String> = recorded.into_iter().collect();
    refused_with(
        &recorded["escape"],
        &format!(
            "session {agent} may act only on itself and its descendants; session {bystander} is not one of them"
        ),
    );
}

#[test]
fn providers_command_lists_detected_cli_providers_and_launches_with_provider_flag() {
    use std::os::unix::fs::PermissionsExt;

    let dir = Host::new_dir();
    let fake_cli = dir.join("bin").join("codex");
    std::fs::write(
        &fake_cli,
        "#!/bin/sh\necho provider-started\nwhile IFS= read -r _; do :; done\n",
    )
    .unwrap();
    let mut perms = std::fs::metadata(&fake_cli).unwrap().permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&fake_cli, perms).unwrap();

    let codex_home = dir.join("home").join(".codex");
    std::fs::create_dir_all(&codex_home).unwrap();
    std::fs::write(codex_home.join("auth.json"), "{\"ok\":true}").unwrap();

    let mut host = Host::start_in(dir.clone(), None, |daemon| {
        daemon
            .env("HOME", dir.join("home"))
            .env("PATH", dir.join("bin"))
            .env("CODEX_HOME", &codex_home);
    });

    let raw = host.ok(None, &["providers", "--json"]);
    let parsed: serde_json::Value = serde_json::from_str(&raw).unwrap();
    let list = parsed.as_array().unwrap();
    assert_eq!(list.len(), 7);
    let codex = list.iter().find(|entry| entry["id"] == "codex").unwrap();
    assert_eq!(codex["installed"], true);
    assert_eq!(codex["auth_status"], "signed_in");
    assert_eq!(codex["binary_path"], fake_cli.display().to_string());

    let table = host.ok(None, &["providers"]);
    assert!(table.contains("codex\tCodex\tinstalled\tsigned_in\t"));

    let session_id = host
        .ok(
            None,
            &[
                "session",
                "new",
                "--provider",
                "codex",
                "--name",
                "via-provider",
            ],
        )
        .trim()
        .to_owned();
    host.roots.push(session_id);

    let missing = host.run(
        None,
        &[
            "session",
            "new",
            "--provider",
            "gemini",
            "--name",
            "no-gemini",
        ],
    );
    assert!(!missing.status.success());
    let stderr = String::from_utf8_lossy(&missing.stderr);
    assert!(stderr.contains("is not installed"), "{stderr}");
}
