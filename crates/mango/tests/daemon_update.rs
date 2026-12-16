use std::collections::HashMap;
use std::fs::{self, DirBuilder};
use std::net::TcpListener as StdTcpListener;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use mango_client::{Client, ClientError};
use mango_protocol::RequestError;
use mango_protocol::session::SessionKey;
use mango_protocol::update::{Update, UpdateRequest, UpdateResponse};
use mango_test_support::{Guard, Owner};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

const MANGO: &str = env!("CARGO_BIN_EXE_mango");
const VERSION: &str = env!("CARGO_PKG_VERSION");
const WAIT_STEP: Duration = Duration::from_millis(20);
const WAIT_STEPS: usize = 750;

struct Host {
    dir: PathBuf,
    socket: PathBuf,
    daemon: Child,
    guard: Option<Guard>,
}

impl Host {
    fn new_dir() -> PathBuf {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "mango-update-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::SeqCst)
        ));
        DirBuilder::new().mode(0o700).create(&dir).unwrap();
        dir
    }

    fn start_with_binary(binary: &[u8], api_base: &str) -> Self {
        Self::start_configured(binary, api_base, |_, _| {})
    }

    fn start_configured(
        binary: &[u8],
        api_base: &str,
        configure: impl FnOnce(&Path, &mut Command),
    ) -> Self {
        let dir = Self::new_dir();
        fs::create_dir(dir.join("home")).unwrap();
        let bin = dir.join("mango-bin");
        executable(&bin, binary);
        let socket = dir.join("mango.sock");
        let stdout = fs::File::create(dir.join("daemon.out")).unwrap();
        let stderr = fs::File::create(dir.join("daemon.err")).unwrap();
        let mut command = Command::new(&bin);
        command
            .env("MANGO_SOCK", &socket)
            .env("XDG_STATE_HOME", dir.join("state"))
            .env("XDG_CONFIG_HOME", dir.join("config"))
            .env("MANGO_UPDATE_API_BASE", api_base)
            .env("HOME", dir.join("home"))
            .env_remove("MANGO_SESSION")
            .env_remove("MANGO_BOT")
            .env_remove("MANGO_SESSION_KEY")
            .env_remove("MANGO_PARENT")
            .env_remove("INVOCATION_ID")
            .env_remove("SHELL")
            .env_remove("GPG_TTY")
            .args(["daemon", "--local"])
            .stdout(Stdio::from(stdout))
            .stderr(Stdio::from(stderr));
        configure(&dir, &mut command);
        let mut guard = Guard::start(
            "teardown_guard",
            &Owner::new(&dir, &socket, Path::new(MANGO)),
        );
        let daemon = command.spawn().unwrap();
        guard.adopt(daemon.id());
        let host = Self {
            dir,
            socket,
            daemon,
            guard: Some(guard),
        };
        host.wait_for_listens(1);
        host
    }

    fn wait_for_listens(&self, expected: usize) {
        for _ in 0..WAIT_STEPS {
            if self.listens() >= expected {
                return;
            }
            std::thread::sleep(WAIT_STEP);
        }
        panic!(
            "daemon never reached {expected} listening states; stdout:\n{}\nstderr:\n{}",
            fs::read_to_string(self.dir.join("daemon.out")).unwrap_or_default(),
            fs::read_to_string(self.dir.join("daemon.err")).unwrap_or_default()
        );
    }

    fn listens(&self) -> usize {
        fs::read_to_string(self.dir.join("daemon.out"))
            .unwrap_or_default()
            .lines()
            .filter(|line| line.starts_with("listening on unix "))
            .count()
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

    fn new_session(&self, name: &str, command: &[&str]) -> String {
        let args = [&["session", "new", "--name", name, "--"], command].concat();
        self.ok(None, &args).trim().to_owned()
    }

    fn wait_for_text(&self, session: &str, needle: &str) -> String {
        let mut text = String::new();
        for _ in 0..WAIT_STEPS {
            let output = self.run(None, &["read", session, "--last", "10"]);
            if output.status.success() {
                text = String::from_utf8_lossy(&output.stdout).into_owned();
                if text.contains(needle) {
                    return text;
                }
            }
            std::thread::sleep(WAIT_STEP);
        }
        panic!("session {session} never showed {needle:?}, last read:\n{text}");
    }
}

impl Drop for Host {
    fn drop(&mut self) {
        let _ = self.daemon.kill();
        let _ = self.daemon.wait();
        drop(self.guard.take());
        let _ = fs::remove_dir_all(&self.dir);
    }
}

fn mango(dir: &Path, session: Option<&str>) -> Command {
    let mut command = Command::new(MANGO);
    command
        .env("MANGO_SOCK", dir.join("mango.sock"))
        .env("XDG_STATE_HOME", dir.join("state"))
        .env("XDG_CONFIG_HOME", dir.join("config"))
        .env("HOME", dir.join("home"))
        .env_remove("MANGO_SESSION")
        .env_remove("MANGO_BOT")
        .env_remove("MANGO_SESSION_KEY")
        .env_remove("MANGO_PARENT")
        .env_remove("MANGO_UPDATE_API_BASE")
        .env_remove("INVOCATION_ID");
    if let Some(session) = session {
        command.env("MANGO_SESSION", session);
    }
    command
}

fn executable(path: &Path, contents: &[u8]) {
    fs::write(path, contents).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

#[derive(Clone)]
enum MockReply {
    Ok(Vec<u8>),
    Redirect(String),
}

struct Mock {
    base: String,
    routes: Arc<Mutex<HashMap<String, MockReply>>>,
    requests: Arc<Mutex<Vec<String>>>,
    _thread: std::thread::JoinHandle<()>,
}

impl Mock {
    fn start() -> Self {
        let listener = StdTcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let routes = Arc::new(Mutex::new(HashMap::<String, MockReply>::new()));
        let requests = Arc::new(Mutex::new(Vec::<String>::new()));
        let served_routes = routes.clone();
        let served_requests = requests.clone();
        let thread = std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            runtime.block_on(async move {
                let listener = TcpListener::from_std(listener).unwrap();
                loop {
                    let Ok((mut socket, _)) = listener.accept().await else {
                        return;
                    };
                    let routes = served_routes.clone();
                    let requests = served_requests.clone();
                    tokio::spawn(async move {
                        let mut data = Vec::new();
                        let mut buffer = [0_u8; 4096];
                        loop {
                            let Ok(read) = socket.read(&mut buffer).await else {
                                return;
                            };
                            if read == 0 {
                                return;
                            }
                            data.extend_from_slice(&buffer[..read]);
                            if data.windows(4).any(|window| window == b"\r\n\r\n") {
                                break;
                            }
                        }
                        let request = String::from_utf8_lossy(&data);
                        let path = request
                            .split_whitespace()
                            .nth(1)
                            .unwrap_or("/")
                            .to_owned();
                        requests.lock().unwrap().push(path.clone());
                        let (header, body) = match routes.lock().unwrap().get(&path).cloned() {
                            Some(MockReply::Ok(body)) => (
                                format!(
                                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nContent-Type: application/octet-stream\r\nConnection: close\r\n\r\n",
                                    body.len()
                                ),
                                body,
                            ),
                            Some(MockReply::Redirect(location)) => (
                                format!(
                                    "HTTP/1.1 302 Found\r\nLocation: {location}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                                ),
                                Vec::new(),
                            ),
                            None => {
                                let body = b"not found\n".to_vec();
                                (
                                    format!(
                                        "HTTP/1.1 404 Not Found\r\nContent-Length: {}\r\nContent-Type: application/octet-stream\r\nConnection: close\r\n\r\n",
                                        body.len()
                                    ),
                                    body,
                                )
                            }
                        };
                        if socket.write_all(header.as_bytes()).await.is_err() {
                            return;
                        }
                        let _ = socket.write_all(&body).await;
                        let _ = socket.shutdown().await;
                    });
                }
            });
        });
        Self {
            base: format!("http://{address}"),
            routes,
            requests,
            _thread: thread,
        }
    }

    fn set(&self, path: &str, body: Vec<u8>) {
        self.routes
            .lock()
            .unwrap()
            .insert(path.to_owned(), MockReply::Ok(body));
    }

    fn redirect(&self, path: &str, location: String) {
        self.routes
            .lock()
            .unwrap()
            .insert(path.to_owned(), MockReply::Redirect(location));
    }

    fn release(&self, tag: &str, asset: &str, include_sums: bool, body: Option<&str>) {
        self.release_with(tag, &[asset], include_sums, body);
    }

    fn release_with(&self, tag: &str, names: &[&str], include_sums: bool, body: Option<&str>) {
        let mut assets: Vec<_> = names
            .iter()
            .map(|asset| {
                serde_json::json!({
                    "name": asset,
                    "browser_download_url": format!("{}/assets/{asset}", self.base),
                })
            })
            .collect();
        if include_sums {
            assets.push(serde_json::json!({
                "name": "SHA256SUMS.txt",
                "browser_download_url": format!("{}/SHA256SUMS.txt", self.base),
            }));
        }
        let release = serde_json::json!({ "body": body, "assets": assets });
        self.set(
            &format!("/releases/tags/{tag}"),
            serde_json::to_vec(&release).unwrap(),
        );
    }
}

fn platform_asset() -> &'static str {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("linux", "x86_64") => "mango-linux-x86_64",
        ("macos", "aarch64") => "mango-macos-aarch64",
        (os, arch) => panic!("no test release asset for {os}-{arch}"),
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let digest = ring::digest::digest(&ring::digest::SHA256, bytes);
    let mut encoded = String::new();
    for byte in digest.as_ref() {
        let _ = write!(&mut encoded, "{byte:02x}");
    }
    encoded
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn request(host: &Host, request: UpdateRequest) -> UpdateResponse {
    let socket = host.socket.clone();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    runtime.block_on(async move {
        let mut client = Client::connect_unix(&socket).await.unwrap();
        client.request::<Update>(request).await.unwrap()
    })
}

fn request_with_key(
    host: &Host,
    key: String,
    request: UpdateRequest,
) -> Result<UpdateResponse, ClientError> {
    let socket = host.socket.clone();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    runtime.block_on(async move {
        let mut client = Client::connect_unix_as(&socket, Some(SessionKey(key))).await?;
        client.request::<Update>(request).await
    })
}

fn holder_pids(daemon: u32) -> Vec<u32> {
    let output = Command::new("ps")
        .args(["-axo", "pid=,ppid=,args="])
        .output()
        .unwrap();
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| {
            let mut fields = line.split_whitespace();
            let pid: u32 = fields.next()?.parse().ok()?;
            let parent: u32 = fields.next()?.parse().ok()?;
            let args = fields.collect::<Vec<_>>().join(" ");
            (parent == daemon && args.contains("holder")).then_some(pid)
        })
        .collect()
}

fn wait_holder_pid(daemon: u32) -> u32 {
    for _ in 0..WAIT_STEPS {
        let pids = holder_pids(daemon);
        if let [pid] = pids[..] {
            return pid;
        }
        std::thread::sleep(WAIT_STEP);
    }
    panic!("no holder child of daemon {daemon}");
}

fn wait_for_file(path: &Path) -> String {
    for _ in 0..WAIT_STEPS {
        if let Ok(text) = fs::read_to_string(path)
            && !text.is_empty()
        {
            return text;
        }
        std::thread::sleep(WAIT_STEP);
    }
    panic!("{} never appeared", path.display());
}

fn assert_no_staged_updates(dir: &Path) {
    let leftovers: Vec<_> = fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .filter(|name| name.to_string_lossy().starts_with(".mango-update-"))
        .collect();
    assert!(leftovers.is_empty(), "staged files left: {leftovers:?}");
}

struct ToolsHost {
    host: Host,
    mock: Mock,
    fakebin: PathBuf,
    bun_log: PathBuf,
}

impl ToolsHost {
    fn start() -> Self {
        let mock = Mock::start();
        let real = fs::read(MANGO).unwrap();
        let slot = std::sync::Arc::new(Mutex::new(PathBuf::new()));
        let seen = slot.clone();
        let host = Host::start_configured(&real, &mock.base, move |dir, command| {
            let fakebin = dir.join("fakebin");
            fs::create_dir(&fakebin).unwrap();
            let path = std::env::join_paths(
                std::iter::once(fakebin.clone())
                    .chain(std::env::split_paths(&std::env::var_os("PATH").unwrap())),
            )
            .unwrap();
            command.env("PATH", path);
            *seen.lock().unwrap() = fakebin;
        });
        let fakebin = slot.lock().unwrap().clone();
        let bun_log = host.dir.join("bun.log");
        let tools = Self {
            host,
            mock,
            fakebin,
            bun_log,
        };
        tools.fake_bun("exit 0");
        tools
    }

    fn fake_bun(&self, outcome: &str) {
        executable(
            &self.fakebin.join("bun"),
            format!(
                "#!/bin/sh\necho \"$1\" >> {log}\necho \"$HOME\" >> {log}\necho \"$PATH\" >> {log}\n{outcome}\n",
                log = shell_quote(&self.bun_log.display().to_string())
            )
            .as_bytes(),
        );
    }

    fn home(&self) -> PathBuf {
        self.host.dir.join("home")
    }

    fn install_tools(&self) {
        let config = self.host.dir.join("config/mango-tools");
        fs::create_dir_all(&config).unwrap();
        fs::write(config.join("tools.json"), r#"{"mango-mem":"on"}"#).unwrap();
    }

    fn skill(&self) -> PathBuf {
        self.home().join(".claude/skills/mango/SKILL.md")
    }

    fn install_skill(&self, contents: &str) {
        fs::create_dir_all(self.skill().parent().unwrap()).unwrap();
        fs::write(self.skill(), contents).unwrap();
    }

    fn tools_archive(&self, skill: &str) -> Vec<u8> {
        let stage = self.host.dir.join("tools-stage");
        fs::create_dir_all(stage.join("package/core")).unwrap();
        fs::create_dir_all(stage.join("package/mango-ade")).unwrap();
        fs::write(stage.join("package/core/setup.ts"), "setup").unwrap();
        fs::write(stage.join("package/mango-ade/SKILL.md"), skill).unwrap();
        let tgz = self.host.dir.join("built-tools.tgz");
        let packed = Command::new("tar")
            .arg("-czf")
            .arg(&tgz)
            .arg("-C")
            .arg(&stage)
            .arg("package")
            .status()
            .unwrap();
        assert!(packed.success());
        fs::read(tgz).unwrap()
    }

    fn publish(&self, tools: Option<(Vec<u8>, String)>) -> Vec<u8> {
        let asset = platform_asset();
        let script = format!(
            "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then\n  echo 'mango 9.9.9'\n  exit 0\nfi\nexec {} \"$@\"\n",
            shell_quote(MANGO)
        )
        .into_bytes();
        let mut sums = format!("{}  {asset}\n", sha256_hex(&script));
        let mut names = vec![asset];
        if let Some((archive, listed)) = tools {
            sums.push_str(&format!("{listed}  mango-tools.tgz\n"));
            self.mock.set("/assets/mango-tools.tgz", archive);
            names.push("mango-tools.tgz");
        }
        self.mock.release_with("v9.9.9", &names, true, None);
        self.mock.set("/SHA256SUMS.txt", sums.into_bytes());
        self.mock.set(&format!("/assets/{asset}"), script.clone());
        script
    }

    fn install(&self) -> UpdateResponse {
        request(
            &self.host,
            UpdateRequest::Install {
                tag: "v9.9.9".to_owned(),
            },
        )
    }

    fn bun_runs(&self) -> String {
        fs::read_to_string(&self.bun_log).unwrap_or_default()
    }

    fn daemon_stderr(&self) -> String {
        fs::read_to_string(self.host.dir.join("daemon.err")).unwrap_or_default()
    }

    fn assert_upgraded(&self, response: UpdateResponse, script: &[u8]) {
        assert_eq!(
            response,
            UpdateResponse::Restarting {
                from_version: VERSION.to_owned(),
                to_version: "9.9.9".to_owned(),
            }
        );
        assert_eq!(fs::read(self.host.dir.join("mango-bin")).unwrap(), script);
        self.host.wait_for_listens(2);
    }
}

#[test]
fn an_update_also_updates_the_installed_tools_and_the_skill() {
    let tools = ToolsHost::start();
    tools.install_tools();
    tools.install_skill("old skill");
    let archive = tools.tools_archive("new skill");
    let script = tools.publish(Some((archive.clone(), sha256_hex(&archive))));

    let response = tools.install();

    tools.assert_upgraded(response, &script);
    assert_eq!(fs::read_to_string(tools.skill()).unwrap(), "new skill");
    let runs = tools.bun_runs();
    let mut lines = runs.lines();
    assert!(lines.next().unwrap().ends_with("/package/core/setup.ts"));
    assert_eq!(lines.next().unwrap(), tools.home().display().to_string());
    let path = lines.next().unwrap();
    assert!(
        path.starts_with(&format!("{}:", tools.host.dir.display())),
        "{path}"
    );
    assert!(
        tools
            .daemon_stderr()
            .contains("updated mango-tools and the mango skill")
    );
    assert_no_staged_updates(&tools.host.dir);
}

#[test]
fn an_update_leaves_tools_alone_for_a_user_who_has_none() {
    let tools = ToolsHost::start();
    let archive = tools.tools_archive("new skill");
    let script = tools.publish(Some((archive.clone(), sha256_hex(&archive))));

    let response = tools.install();

    tools.assert_upgraded(response, &script);
    assert!(!tools.skill().exists());
    assert_eq!(tools.bun_runs(), "");
    assert!(
        !tools
            .mock
            .requests
            .lock()
            .unwrap()
            .contains(&"/assets/mango-tools.tgz".to_owned())
    );
}

#[test]
fn a_tools_checksum_mismatch_never_blocks_the_daemon_upgrade() {
    let tools = ToolsHost::start();
    tools.install_tools();
    tools.install_skill("old skill");
    let archive = tools.tools_archive("new skill");
    let script = tools.publish(Some((archive, "0".repeat(64))));

    let response = tools.install();

    tools.assert_upgraded(response, &script);
    assert!(
        tools
            .daemon_stderr()
            .contains("SHA-256 mismatch for mango-tools.tgz")
    );
    assert_eq!(fs::read_to_string(tools.skill()).unwrap(), "old skill");
    assert_eq!(tools.bun_runs(), "");
}

#[test]
fn a_release_without_a_tools_archive_never_blocks_the_daemon_upgrade() {
    let tools = ToolsHost::start();
    tools.install_tools();
    tools.install_skill("old skill");
    let script = tools.publish(None);

    let response = tools.install();

    tools.assert_upgraded(response, &script);
    assert!(
        tools
            .daemon_stderr()
            .contains("the release does not include mango-tools.tgz")
    );
    assert_eq!(fs::read_to_string(tools.skill()).unwrap(), "old skill");
}

#[test]
fn a_corrupt_tools_archive_never_blocks_the_daemon_upgrade() {
    let tools = ToolsHost::start();
    tools.install_tools();
    tools.install_skill("old skill");
    let corrupt = b"not a tarball".to_vec();
    let listed = sha256_hex(&corrupt);
    let script = tools.publish(Some((corrupt, listed)));

    let response = tools.install();

    tools.assert_upgraded(response, &script);
    assert!(
        tools
            .daemon_stderr()
            .contains("cannot unpack mango-tools.tgz")
    );
    assert_eq!(fs::read_to_string(tools.skill()).unwrap(), "old skill");
    assert_eq!(tools.bun_runs(), "");
}

#[test]
fn a_failing_tools_setup_never_blocks_the_daemon_upgrade() {
    let tools = ToolsHost::start();
    tools.install_tools();
    tools.fake_bun("echo 'doctor: launcher missing' >&2\nexit 1");
    let archive = tools.tools_archive("new skill");
    let script = tools.publish(Some((archive.clone(), sha256_hex(&archive))));

    let response = tools.install();

    tools.assert_upgraded(response, &script);
    let stderr = tools.daemon_stderr();
    assert!(stderr.contains("mango-tools setup failed"), "{stderr}");
    assert!(stderr.contains("doctor: launcher missing"), "{stderr}");
}

#[test]
#[ignore = "teardown guard, started by every Host"]
fn teardown_guard() {
    mango_test_support::guard();
}

#[test]
fn a_bad_checksum_is_refused_and_leaves_the_binary_untouched() {
    let mock = Mock::start();
    let asset = platform_asset();
    let real = fs::read(MANGO).unwrap();
    let host = Host::start_with_binary(&real, &mock.base);
    let installed = host.dir.join("mango-bin");
    let before = fs::read(&installed).unwrap();
    mock.release("v9.9.9", asset, true, None);
    mock.set(
        "/SHA256SUMS.txt",
        format!("{}  {asset}\n", "0".repeat(64)).into_bytes(),
    );
    mock.set(
        &format!("/assets/{asset}"),
        b"#!/bin/sh\necho 'mango 9.9.9'\n".to_vec(),
    );

    let response = request(
        &host,
        UpdateRequest::Install {
            tag: "v9.9.9".to_owned(),
        },
    );

    assert!(
        matches!(&response, UpdateResponse::Failed { message } if message.contains("SHA-256 mismatch")),
        "{response:?}"
    );
    assert_eq!(fs::read(&installed).unwrap(), before);
    assert!(
        mock.requests
            .lock()
            .unwrap()
            .contains(&format!("/assets/{asset}"))
    );
    assert_no_staged_updates(&host.dir);
}

#[test]
fn install_and_restart_self_keep_the_daemon_pid_and_live_holder() {
    let mock = Mock::start();
    let asset = platform_asset();
    let real = fs::read(MANGO).unwrap();
    let host = Host::start_with_binary(&real, &mock.base);
    let key_file = host.dir.join("session.key");
    let session_script = format!(
        "echo holder-alive; printf %s \"$MANGO_SESSION_KEY\" > {}; exec sleep 300",
        shell_quote(&key_file.display().to_string())
    );
    let session = host.new_session("holder", &["sh", "-c", &session_script]);
    host.wait_for_text(&session, "holder-alive");
    let daemon_pid = host.daemon.id();
    let daemon_start = mango_test_support::start_time(daemon_pid).unwrap();
    let holder_pid = wait_holder_pid(daemon_pid);
    let key = wait_for_file(&key_file);

    let script = format!(
        "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then\n  echo 'mango 9.9.9'\n  exit 0\nfi\nexec {} \"$@\"\n",
        shell_quote(MANGO)
    );
    let script = script.into_bytes();
    let checksum = sha256_hex(&script);
    mock.release("v9.9.9", asset, true, None);
    mock.set(
        "/SHA256SUMS.txt",
        format!("{checksum}  {asset}\n").into_bytes(),
    );
    mock.set(&format!("/assets/{asset}"), script);

    let response = request(
        &host,
        UpdateRequest::Install {
            tag: "v9.9.9".to_owned(),
        },
    );
    assert_eq!(
        response,
        UpdateResponse::Restarting {
            from_version: VERSION.to_owned(),
            to_version: "9.9.9".to_owned(),
        }
    );
    host.wait_for_listens(2);
    assert_eq!(host.daemon.id(), daemon_pid);
    assert_eq!(
        mango_test_support::start_time(daemon_pid),
        Some(daemon_start)
    );
    assert!(mango_test_support::is_alive(holder_pid));
    assert_eq!(wait_holder_pid(daemon_pid), holder_pid);
    host.wait_for_text(&session, "holder-alive");
    assert_no_staged_updates(&host.dir);

    let response = request(&host, UpdateRequest::RestartSelf);
    assert_eq!(
        response,
        UpdateResponse::Restarting {
            from_version: VERSION.to_owned(),
            to_version: VERSION.to_owned(),
        }
    );
    host.wait_for_listens(3);
    assert_eq!(host.daemon.id(), daemon_pid);
    assert_eq!(
        mango_test_support::start_time(daemon_pid),
        Some(daemon_start)
    );
    assert!(mango_test_support::is_alive(holder_pid));
    assert_eq!(wait_holder_pid(daemon_pid), holder_pid);
    host.wait_for_text(&session, "holder-alive");

    let refused = request_with_key(&host, key.clone(), UpdateRequest::RestartSelf).unwrap_err();
    assert!(
        matches!(&refused, ClientError::Failure(RequestError::Refused(reason)) if reason == "only the owner may update or restart the daemon"),
        "{refused:?}"
    );
    let refused = request_with_key(
        &host,
        key,
        UpdateRequest::Install {
            tag: "v9.9.9".to_owned(),
        },
    )
    .unwrap_err();
    assert!(
        matches!(&refused, ClientError::Failure(RequestError::Refused(reason)) if reason == "only the owner may update or restart the daemon"),
        "{refused:?}"
    );
    assert_eq!(
        mango_test_support::start_time(daemon_pid),
        Some(daemon_start)
    );
    assert!(mango_test_support::is_alive(holder_pid));
}

#[test]
fn a_release_body_checksum_is_used_when_sums_are_absent() {
    let mock = Mock::start();
    let asset = platform_asset();
    let real = fs::read(MANGO).unwrap();
    let host = Host::start_with_binary(&real, &mock.base);
    let script = format!(
        "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then\n  echo 'mango 9.9.9'\n  exit 0\nfi\nexec {} \"$@\"\n",
        shell_quote(MANGO)
    )
    .into_bytes();
    let checksum = sha256_hex(&script);
    let body = format!(
        "## SHA-256 Checksums\n\n| Asset | SHA-256 |\n| --- | --- |\n| `{asset}` | `{checksum}` |\n"
    );
    mock.release("v9.9.9", asset, false, Some(&body));
    mock.set(&format!("/assets/{asset}"), script);

    let response = request(
        &host,
        UpdateRequest::Install {
            tag: "v9.9.9".to_owned(),
        },
    );

    assert_eq!(
        response,
        UpdateResponse::Restarting {
            from_version: VERSION.to_owned(),
            to_version: "9.9.9".to_owned(),
        }
    );
    host.wait_for_listens(2);
}

#[test]
fn missing_checksum_and_untrusted_redirect_fail_closed() {
    let mock = Mock::start();
    let untrusted = Mock::start();
    let asset = platform_asset();
    let real = fs::read(MANGO).unwrap();
    let host = Host::start_with_binary(&real, &mock.base);
    let installed = host.dir.join("mango-bin");
    let before = fs::read(&installed).unwrap();

    mock.release("v9.9.9", asset, false, Some("No checksums here"));
    mock.set(
        &format!("/assets/{asset}"),
        b"#!/bin/sh\necho 'mango 9.9.9'\n".to_vec(),
    );
    let response = request(
        &host,
        UpdateRequest::Install {
            tag: "v9.9.9".to_owned(),
        },
    );
    assert!(
        matches!(&response, UpdateResponse::Failed { message } if message.contains("no SHA-256 checksum")),
        "{response:?}"
    );
    assert_eq!(fs::read(&installed).unwrap(), before);

    let payload = b"#!/bin/sh\necho 'mango 9.9.9'\n".to_vec();
    let checksum = sha256_hex(&payload);
    untrusted.set(&format!("/evil/{asset}"), payload);
    mock.release("v9.9.9", asset, true, None);
    mock.set(
        "/SHA256SUMS.txt",
        format!("{checksum}  {asset}\n").into_bytes(),
    );
    mock.redirect(
        &format!("/assets/{asset}"),
        format!("{}/evil/{asset}", untrusted.base),
    );
    let response = request(
        &host,
        UpdateRequest::Install {
            tag: "v9.9.9".to_owned(),
        },
    );
    assert!(
        matches!(&response, UpdateResponse::Failed { message } if message.contains("cannot download") || message.contains("untrusted")),
        "{response:?}"
    );
    assert!(untrusted.requests.lock().unwrap().is_empty());
    assert_eq!(fs::read(&installed).unwrap(), before);
    assert_no_staged_updates(&host.dir);
}
