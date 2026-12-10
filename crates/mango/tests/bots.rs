use std::collections::HashMap;
use std::fs::DirBuilder;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use mango_client::Client;
use mango_protocol::bots::{
    Avatar, BotId, BotSpec, Bots, BotsError, BotsRequest, BotsResponse, Provider, ProviderStatus,
    Schedule, WorkTaskPriority, WorkTaskStatus,
};
use mango_protocol::session::{
    Session, SessionId, SessionKey, SessionRequest, SessionResponse, SplitDirection,
};
use mango_test_support::{Guard, Owner};
use serde_json::{Value, json};

const MANGO: &str = env!("CARGO_BIN_EXE_mango");
const WAIT_STEP: Duration = Duration::from_millis(20);
const WAIT_STEPS: usize = 500;
const CLI_STEPS: usize = 1500;
const CANARY: &str = "MANGO_BOTS_TEST_CANARY";

struct Host {
    dir: PathBuf,
    daemon: Child,
    guard: Option<Guard>,
    extra_env: Vec<(String, String)>,
    daemon_cwd: Option<PathBuf>,
}

impl Host {
    fn start() -> Self {
        Self::with_providers(&fake_provider())
    }

    fn start_in_home() -> Self {
        Self::with_options_and_cwd(&fake_provider(), "", &[], |dir| Some(dir.join("home")))
    }

    fn with_env(extra_env: &[(&str, &str)]) -> Self {
        Self::with_options(&fake_provider(), "", extra_env)
    }

    fn with_providers(providers: &str) -> Self {
        Self::with_options(providers, "", &[])
    }

    fn with_login(providers: &str, login_profile: &str) -> Self {
        Self::with_options(providers, login_profile, &[])
    }

    fn with_options(providers: &str, login_profile: &str, extra_env: &[(&str, &str)]) -> Self {
        Self::with_options_and_cwd(providers, login_profile, extra_env, |_| None)
    }

    fn with_options_and_cwd(
        providers: &str,
        login_profile: &str,
        extra_env: &[(&str, &str)],
        cwd_fn: impl FnOnce(&Path) -> Option<PathBuf>,
    ) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "mango-bots-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        DirBuilder::new().mode(0o700).create(&dir).unwrap();
        std::fs::create_dir(dir.join("home")).unwrap();
        std::fs::write(dir.join("home/.bash_profile"), login_profile).unwrap();
        let config = dir.join("config/mango");
        std::fs::create_dir_all(&config).unwrap();
        std::fs::write(
            config.join("providers.toml"),
            providers.replace("{dir}", &dir.display().to_string()),
        )
        .unwrap();
        std::fs::create_dir(dir.join("cli")).unwrap();
        let mut guard = Guard::start(
            "teardown_guard",
            &Owner::new(&dir, &dir.join("mango.sock"), Path::new(MANGO)),
        );
        let extra_env: Vec<(String, String)> = extra_env
            .iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect();
        let daemon_cwd = cwd_fn(&dir);
        let daemon = daemon(&dir, &mut guard, &extra_env, daemon_cwd.as_deref());
        Self {
            dir,
            daemon,
            guard: Some(guard),
            extra_env,
            daemon_cwd,
        }
    }

    fn restart(&mut self) {
        self.daemon.kill().unwrap();
        self.daemon.wait().unwrap();
        self.daemon = daemon(
            &self.dir,
            self.guard.as_mut().unwrap(),
            &self.extra_env,
            self.daemon_cwd.as_deref(),
        );
    }

    async fn client(&self) -> Client {
        Client::connect_unix(&self.dir.join("mango.sock"))
            .await
            .unwrap()
    }

    async fn request(&self, request: BotsRequest) -> BotsResponse {
        self.client().await.request::<Bots>(request).await.unwrap()
    }

    async fn terminal(&self, bot: BotId) -> SessionId {
        match self.request(BotsRequest::Terminal(bot)).await {
            BotsResponse::Terminal(info) => info.id,
            other => panic!("terminal answered {other:?}"),
        }
    }

    fn cli_log(&self, terminal: SessionId) -> Vec<Value> {
        std::fs::read_to_string(self.dir.join(format!("cli/{}.log", terminal.0)))
            .unwrap_or_default()
            .lines()
            .map_while(|line| serde_json::from_str(line).ok())
            .collect()
    }

    fn wait_log(&self, terminal: SessionId, done: impl Fn(&[Value]) -> bool) -> Vec<Value> {
        let mut log = Vec::new();
        for _ in 0..CLI_STEPS {
            log = self.cli_log(terminal);
            if done(&log) {
                return log;
            }
            std::thread::sleep(WAIT_STEP);
        }
        panic!(
            "the bot terminal {} never logged the expected entry: {log:#?}",
            terminal.0
        );
    }

    async fn spawned(&self, bot: BotId) -> (SessionId, Value) {
        let terminal = self.terminal(bot).await;
        let log = self.wait_log(terminal, |log| !log.is_empty());
        (terminal, log[0].clone())
    }

    fn pasted(&self, terminal: SessionId, expected: &str) -> Vec<String> {
        lines(&self.wait_log(terminal, |log| {
            lines(log).iter().any(|line| line.contains(expected))
        }))
    }

    async fn input(&self, session: SessionId, text: &str) {
        let response = self
            .client()
            .await
            .request::<Session>(SessionRequest::Input {
                session,
                bytes: text.as_bytes().to_vec(),
            })
            .await
            .unwrap();
        assert_eq!(response, SessionResponse::Accepted);
    }

    async fn say(&self, bot: BotId, line: &str) -> String {
        let (terminal, _) = self.spawned(bot).await;
        let replies = |log: &[Value]| {
            log.iter()
                .filter(|entry| entry.get("reply").is_some())
                .count()
        };
        let before = replies(&self.cli_log(terminal));
        self.input(terminal, &format!("{line}\r")).await;
        let log = self.wait_log(terminal, |log| replies(log) > before);
        log.iter()
            .rfind(|entry| entry.get("reply").is_some())
            .and_then(|entry| entry["reply"].as_str())
            .unwrap()
            .to_owned()
    }

    fn mango(&self, args: &[&str]) -> String {
        let output = mango(&self.dir).args(args).output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap()
    }

    fn session(&self, args: &[&str]) -> SessionId {
        let mut command = vec!["session", "new"];
        command.extend_from_slice(args);
        SessionId(self.mango(&command).trim().parse().unwrap())
    }

    fn reporting_agent(&self) -> SessionId {
        let agent = self.session(&["--name", "worker", "--", "sh", "-c", &reporting_script()]);
        self.wait_for_line(agent, "ready");
        agent
    }

    async fn worker(&self, bot: BotId, name: &str, command: &[&str]) -> SessionId {
        let request = BotsRequest::CreateWorker {
            bot,
            name: name.to_owned(),
            cwd: Some(self.dir.display().to_string()),
            command: command.iter().map(|arg| (*arg).to_owned()).collect(),
        };
        match self.request(request).await {
            BotsResponse::Worker(info) => info.id,
            other => panic!("create worker answered {other:?}"),
        }
    }

    async fn owners(&self) -> HashMap<SessionId, Option<BotId>> {
        let response = self
            .client()
            .await
            .request::<Session>(SessionRequest::ListOwned)
            .await
            .unwrap();
        let SessionResponse::OwnedSessions(owned) = response else {
            panic!("list owned answered {response:?}");
        };
        owned
            .into_iter()
            .map(|owned| (owned.info.id, owned.owner_bot))
            .collect()
    }

    async fn reporting_worker(&self, bot: BotId) -> SessionId {
        let worker = self
            .worker(bot, "worker", &["sh", "-c", &reporting_script()])
            .await;
        self.wait_for_line(worker, "ready");
        worker
    }

    fn line_starting(&self, session: SessionId, prefix: &str) -> String {
        let session = session.0.to_string();
        for _ in 0..WAIT_STEPS {
            let text = self.mango(&["read", &session, "--last", "20"]);
            if let Some(rest) = text
                .lines()
                .find_map(|line| line.trim_end().strip_prefix(prefix))
            {
                return rest.to_owned();
            }
            std::thread::sleep(WAIT_STEP);
        }
        panic!("session {session} never showed a line starting with {prefix:?}");
    }

    fn wait_for_text(&self, session: SessionId, expected: &str) {
        let session = session.0.to_string();
        let mut text = String::new();
        for _ in 0..WAIT_STEPS {
            text = self.mango(&["read", &session, "--last", "20"]);
            if text.contains(expected) {
                return;
            }
            std::thread::sleep(WAIT_STEP);
        }
        panic!("session {session} never contained {expected:?}:\n{text}");
    }

    fn wait_for_line(&self, session: SessionId, expected: &str) {
        let session = session.0.to_string();
        let mut text = String::new();
        for _ in 0..WAIT_STEPS {
            text = self.mango(&["read", &session, "--last", "20"]);
            if text.lines().any(|line| line.trim_end() == expected) {
                return;
            }
            std::thread::sleep(WAIT_STEP);
        }
        panic!("session {session} never showed {expected:?}:\n{text}");
    }
}

impl Drop for Host {
    fn drop(&mut self) {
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

fn daemon(
    dir: &Path,
    guard: &mut Guard,
    extra_env: &[(String, String)],
    daemon_cwd: Option<&Path>,
) -> Child {
    let mut command = with_mango_env(Command::new("sh"), dir);
    command
        .args(["-c", "umask 0002 && exec \"$0\" \"$@\"", MANGO])
        .env(CANARY, "visible")
        .env("SHELL", "/bin/bash")
        .env("HOME", dir.join("home"));
    if let Some(cwd) = daemon_cwd {
        command.current_dir(cwd);
    }
    for (key, value) in extra_env {
        command.env(key, value);
    }
    let mut daemon = command
        .args(["daemon", "--local"])
        .stdout(Stdio::null())
        .stderr(
            std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(dir.join("daemon.err"))
                .unwrap(),
        )
        .spawn()
        .unwrap();
    guard.adopt(daemon.id());
    let socket = dir.join("mango.sock");
    for _ in 0..WAIT_STEPS {
        if UnixStream::connect(&socket).is_ok() {
            return daemon;
        }
        std::thread::sleep(WAIT_STEP);
    }
    daemon.kill().unwrap();
    daemon.wait().unwrap();
    panic!("the daemon never listened on {}", socket.display());
}

fn mango(dir: &Path) -> Command {
    with_mango_env(Command::new(MANGO), dir)
}

fn with_mango_env(mut command: Command, dir: &Path) -> Command {
    command
        .env("MANGO_SOCK", dir.join("mango.sock"))
        .env("XDG_STATE_HOME", dir.join("state"))
        .env("XDG_CONFIG_HOME", dir.join("config"))
        .env_remove("MANGO_SESSION")
        .env_remove("MANGO_BOT")
        .env_remove(SessionKey::VARIABLE)
        .env_remove("INVOCATION_ID");
    command
}

fn reporting_script() -> String {
    format!(
        "until {MANGO} status working; do sleep 0.05; done; echo ready; printf '\\033[?2004h'; exec cat -v"
    )
}

fn fake_provider() -> String {
    format!(
        "[[provider]]\nid = \"fake\"\nlabel = \"Fake\"\ncommand = \"{}\"\nprofile = \"claude\"\n\n[provider.env]\nFAKE_CLI_DIR = \"{{dir}}/cli\"\nFAKE_CLI_MANGO = \"{MANGO}\"\n",
        fake_cli().display()
    )
}

fn fake_cli() -> PathBuf {
    let deps = std::env::current_exe().unwrap();
    deps.parent()
        .and_then(Path::parent)
        .unwrap()
        .join("examples/fake_bot_cli")
}

fn lines(log: &[Value]) -> Vec<String> {
    log.iter()
        .filter_map(|entry| entry["line"].as_str().map(str::to_owned))
        .collect()
}

const TRUST_MENU: &str = r#"#!/bin/sh
stty -icanon -echo min 1 time 0
selected=0
draw() {
  printf '\033[H\033[J Accessing workspace:\n\n %s\n\n Quick safety check: Is this a project you created or one you trust?\n\n' "$PWD"
  if [ "$selected" = 0 ]; then
    printf ' ❯ No, exit\n   Yes, I trust this folder\n'
  else
    printf '   No, exit\n ❯ Yes, I trust this folder\n'
  fi
  printf '\n Enter to confirm · Esc to cancel\n'
}
key() {
  dd bs=1 count="$1" 2>/dev/null | od -An -tx1 | tr -d ' \n'
}
draw
while :; do
  case "$(key 1)" in
    1b)
      case "$(key 2)" in
        5b42) selected=1 ;;
        5b41) selected=0 ;;
      esac
      draw
      ;;
    0a | 0d) break ;;
  esac
done
printf '\033[H\033[J'
if [ "$selected" = 1 ]; then echo FOLDER_TRUSTED; else echo FOLDER_REFUSED; fi
exec cat
"#;

fn trust_menu(dir: &Path, harness: &str) -> PathBuf {
    let bin = dir.join("harness-bin");
    std::fs::create_dir_all(&bin).unwrap();
    let path = bin.join(harness);
    executable(&path, TRUST_MENU);
    path
}

fn executable(path: &Path, text: &str) {
    std::fs::write(path, text).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

fn spec() -> BotSpec {
    spec_with_effort(None)
}

fn spec_with_effort(effort: Option<&str>) -> BotSpec {
    BotSpec {
        name: "Pip".to_owned(),
        avatar: Avatar {
            shape: "mug".to_owned(),
            color: "#ff6a1a".to_owned(),
        },
        provider: "fake".to_owned(),
        effort: effort.map(str::to_owned),
        soul: "cheerful".to_owned(),
        instructions: "be brief".to_owned(),
        workspace: None,
        extra_args: String::new(),
    }
}

async fn create(host: &Host) -> BotId {
    match host.request(BotsRequest::Create(spec())).await {
        BotsResponse::Bot(bot) => bot.id,
        other => panic!("create answered {other:?}"),
    }
}

fn tool_text(reply: &str) -> String {
    let result: Value = serde_json::from_str(reply.strip_prefix("tool: ").unwrap()).unwrap();
    result["content"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|content| content["text"].as_str())
        .collect()
}

fn failed_tool(reply: &str) -> Option<&str> {
    reply.contains("\"isError\":true").then_some(reply)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bot_spawns_as_a_terminal_with_its_instructions_and_mango_tools() {
    let host = Host::start();

    let BotsResponse::Providers(providers) = host.request(BotsRequest::Providers).await else {
        panic!("no providers");
    };
    let fake = providers
        .iter()
        .find(|provider| provider.id == "fake")
        .unwrap();
    assert_eq!(fake.status, ProviderStatus::Ready);
    let efforts: Vec<&str> = fake
        .efforts
        .iter()
        .map(|effort| effort.id.as_str())
        .collect();
    assert_eq!(efforts, ["low", "medium", "high", "xhigh", "max"]);

    let BotsResponse::Bot(created) = host
        .request(BotsRequest::Create(spec_with_effort(Some("high"))))
        .await
    else {
        panic!("create failed");
    };
    let bot = created.id;
    let (terminal, spawned) = host.spawned(bot).await;
    let args: Vec<&str> = spawned["args"]
        .as_array()
        .unwrap()
        .iter()
        .map(|arg| arg.as_str().unwrap())
        .collect();
    assert!(
        args.windows(2).any(|pair| pair == ["--effort", "high"]),
        "{args:?}"
    );
    assert!(args.contains(&"--mcp-config"), "{args:?}");
    assert!(args.contains(&"--dangerously-skip-permissions"), "{args:?}");
    assert!(
        args.windows(2).any(|pair| pair[0] == "--settings"
            && pair[1] == r#"{"skipDangerousModePermissionPrompt":true}"#),
        "{args:?}"
    );
    assert!(
        args.iter().all(|arg| *arg != "--model" && *arg != "-m"),
        "{args:?}"
    );
    let instructions = spawned["instructions"].as_str().unwrap();
    for expected in ["cheerful", "be brief", "Taildrop", "mango"] {
        assert!(
            instructions.contains(expected),
            "{expected}: {instructions}"
        );
    }
    assert!(!instructions.contains("show_artifact"), "{instructions}");
    assert!(
        spawned["cwd"]
            .as_str()
            .unwrap()
            .ends_with(&format!("workspace/{}", bot.0)),
        "{spawned}"
    );
    assert_eq!(host.owners().await.get(&terminal), Some(&Some(bot)));
    assert_eq!(host.terminal(bot).await, terminal);
    let BotsResponse::Bots(listed) = host.request(BotsRequest::List).await else {
        panic!("no bots");
    };
    assert_eq!(listed[0].terminal, Some(terminal));

    let remembered = host.say(bot, r#"tool remember {"text":"likes tea"}"#).await;
    assert!(remembered.contains("remembered as 1"), "{remembered}");
    assert_eq!(
        host.request(BotsRequest::Memory(bot)).await,
        BotsResponse::Memory(vec!["likes tea".to_owned()])
    );

    let agent = host.reporting_worker(bot).await;
    let agents = host.say(bot, "tool agents {}").await;
    assert!(!agents.contains("isError\":true"), "{agents}");
    assert!(agents.contains(&format!("{}", agent.0)), "{agents}");
    let prompted = host
        .say(
            bot,
            &format!(
                "tool prompt_agent {}",
                json!({ "agent": agent.0, "text": "hello agent" })
            ),
        )
        .await;
    assert!(!prompted.contains("isError\":true"), "{prompted}");
    host.wait_for_line(agent, "^[[200~hello agent");
    let own = host
        .say(
            bot,
            &format!(
                "tool prompt_agent {}",
                json!({ "agent": terminal.0, "text": "hi" })
            ),
        )
        .await;
    assert!(own.contains("isError\":true"), "{own}");

    let owner = host
        .request(BotsRequest::Act(mango_protocol::bots::Action::Agents))
        .await;
    assert!(
        matches!(&owner, BotsResponse::Error(BotsError::Refused(reason)) if reason.contains("bot terminal")),
        "{owner:?}"
    );

    host.mango(&["session", "close", &agent.0.to_string()]);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_spawn_command_adds_the_mango_server_without_blocking_native_mcp_config() {
    let host = Host::start();
    let bot = create(&host).await;
    let (_, spawned) = host.spawned(bot).await;
    let args: Vec<&str> = spawned["args"]
        .as_array()
        .unwrap()
        .iter()
        .map(|arg| arg.as_str().unwrap())
        .collect();
    assert!(
        args.iter().all(|arg| !arg.contains("strict-mcp")),
        "{args:?}"
    );
    let flag = args.iter().position(|arg| *arg == "--mcp-config").unwrap();
    let config: Value =
        serde_json::from_str(&std::fs::read_to_string(args[flag + 1]).unwrap()).unwrap();
    let servers = config["mcpServers"].as_object().unwrap();
    assert_eq!(servers.len(), 1, "{config}");
    assert_eq!(servers["mango"]["args"], json!(["bot-tools"]), "{config}");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_antigravity_bot_runs_in_its_own_home_with_the_owner_mcp_servers_and_shared_login() {
    let host = Host::with_providers(
        &fake_provider().replace("profile = \"claude\"", "profile = \"antigravity\""),
    );
    let owner = host.dir.join("home");
    let shared = [
        ".gemini/antigravity-cli/antigravity-oauth-token",
        ".gemini/antigravity-cli/mcp_oauth_tokens.json",
        ".gemini/antigravity-cli/cache/onboarding.json",
        ".config/antigravity/credential-user-scope",
    ];
    for file in &shared[..3] {
        std::fs::create_dir_all(owner.join(file).parent().unwrap()).unwrap();
        std::fs::write(owner.join(file), format!("owner {file}")).unwrap();
    }
    std::fs::create_dir_all(owner.join(".gemini/config")).unwrap();
    std::fs::write(
        owner.join(".gemini/config/mcp_config.json"),
        r#"{"mcpServers":{"native":{"command":"native-server","args":["--stdio"]}}}"#,
    )
    .unwrap();
    let bot = match host
        .request(BotsRequest::Create(spec_with_effort(Some("high"))))
        .await
    {
        BotsResponse::Bot(bot) => bot.id,
        other => panic!("create answered {other:?}"),
    };
    let (_, spawned) = host.spawned(bot).await;
    let spawn_dir = host.dir.join(format!("state/mango/bots/spawn/{}", bot.0));
    let home = spawn_dir.join("home");
    let instructions = spawn_dir.join("instructions.md");
    assert_eq!(
        spawned["args"],
        json!([
            "--dangerously-skip-permissions",
            "--effort",
            "high",
            "-i",
            format!(
                "Read {} now and follow it for this whole session.",
                instructions.display()
            )
        ])
    );
    assert_eq!(spawned["home"], home.display().to_string());
    assert_eq!(
        spawned["xdg_config"],
        home.join(".config").display().to_string()
    );
    assert!(
        std::fs::read_to_string(&instructions)
            .unwrap()
            .contains("be brief")
    );

    let config: Value = serde_json::from_str(
        &std::fs::read_to_string(home.join(".gemini/config/mcp_config.json")).unwrap(),
    )
    .unwrap();
    let servers = config["mcpServers"].as_object().unwrap();
    assert_eq!(servers.len(), 2, "{config}");
    assert_eq!(servers["native"]["command"], "native-server");
    assert_eq!(servers["mango"]["command"], MANGO);
    assert_eq!(servers["mango"]["args"], json!(["bot-tools"]));
    assert_eq!(
        servers["mango"]["env"]["MANGO_SOCK"],
        host.dir.join("mango.sock").display().to_string()
    );
    assert_eq!(
        std::fs::read_to_string(owner.join(".gemini/config/mcp_config.json")).unwrap(),
        r#"{"mcpServers":{"native":{"command":"native-server","args":["--stdio"]}}}"#
    );

    for file in &shared[..3] {
        let link = home.join(file);
        assert_eq!(std::fs::read_link(&link).unwrap(), owner.join(file));
        assert_eq!(
            std::fs::read_to_string(&link).unwrap(),
            format!("owner {file}")
        );
    }
    assert!(std::fs::symlink_metadata(home.join(shared[3])).is_err());
    assert!(
        !home
            .join(".gemini/antigravity-cli/conversations")
            .is_symlink()
    );

    let agents = host.say(bot, "tool agents {}").await;
    assert!(!agents.contains("isError\":true"), "{agents}");
}

#[tokio::test(flavor = "multi_thread")]
async fn additional_parameters_reach_the_spawn_command_as_separate_arguments() {
    let host = Host::start();
    let mut with_args = spec();
    with_args.extra_args =
        r#"--model glm-5 --settings '{"env":{"A":"1"}}' --append "two words" '$(touch pwned)'"#
            .to_owned();
    let BotsResponse::Bot(created) = host.request(BotsRequest::Create(with_args.clone())).await
    else {
        panic!("create failed");
    };
    let bot = created.id;
    let spawned_args = |spawned: &serde_json::Value| -> Vec<String> {
        spawned["args"]
            .as_array()
            .unwrap()
            .iter()
            .map(|arg| arg.as_str().unwrap().to_owned())
            .collect()
    };
    let (_, spawned) = host.spawned(bot).await;
    let args = spawned_args(&spawned);
    assert!(args.contains(&"--mcp-config".to_owned()), "{args:?}");
    assert_eq!(
        args[args.len() - 5..],
        [
            "--model",
            "glm-5",
            "--append",
            "two words",
            "$(touch pwned)"
        ][..],
        "{args:?}"
    );
    assert!(
        args.contains(&"--dangerously-skip-permissions".to_owned()),
        "{args:?}"
    );
    let settings: Vec<_> = args
        .iter()
        .zip(args.iter().skip(1))
        .filter(|(flag, _)| *flag == "--settings")
        .map(|(_, value)| value)
        .collect();
    assert_eq!(settings.len(), 1, "{args:?}");
    assert!(!settings[0].contains("env"), "{args:?}");
    let merged: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(settings[0]).unwrap()).unwrap();
    assert_eq!(
        merged,
        json!({"env": {"A": "1"}, "skipDangerousModePermissionPrompt": true})
    );

    with_args.extra_args = "--model other".to_owned();
    let updated = host
        .request(BotsRequest::Update {
            bot,
            spec: with_args.clone(),
        })
        .await;
    assert!(matches!(updated, BotsResponse::Bot(_)), "{updated:?}");
    let (_, respawned) = host.spawned(bot).await;
    let args = spawned_args(&respawned);
    assert_eq!(args[args.len() - 2..], ["--model", "other"], "{args:?}");
    assert!(!args.contains(&"glm-5".to_owned()), "{args:?}");

    with_args.extra_args = r#"--append "unclosed"#.to_owned();
    let refused = host
        .request(BotsRequest::Update {
            bot,
            spec: with_args.clone(),
        })
        .await;
    assert!(
        matches!(&refused, BotsResponse::Error(BotsError::Refused(reason)) if reason.contains("unclosed quote")),
        "{refused:?}"
    );
    let refused = host.request(BotsRequest::Create(with_args)).await;
    assert!(matches!(refused, BotsResponse::Error(_)), "{refused:?}");
    assert!(!host.dir.join("pwned").exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn scheduled_tasks_peer_messages_and_reports_are_pasted_into_the_bot_terminal() {
    let host = Host::start();
    let bot = create(&host).await;
    let (terminal, _) = host.spawned(bot).await;

    let BotsResponse::Task(task) = host
        .request(BotsRequest::CreateTask {
            bot,
            spec: mango_protocol::bots::ScheduledTaskSpec {
                name: "Digest".to_owned(),
                prompt: "say digest".to_owned(),
                schedule: Schedule::Manual,
                enabled: true,
            },
        })
        .await
    else {
        panic!("no task");
    };
    host.request(BotsRequest::RunTask { bot, task: task.id })
        .await;
    let pasted = host.pasted(terminal, "say digest");
    assert!(
        pasted
            .iter()
            .any(|line| line.contains("<mango-scheduled-task name=\"Digest\">")),
        "{pasted:?}"
    );
    let mut tasks = Vec::new();
    for _ in 0..CLI_STEPS {
        let BotsResponse::Tasks(listed) = host.request(BotsRequest::ListTasks(bot)).await else {
            panic!("no tasks");
        };
        tasks = listed;
        if tasks[0].last_output.is_some() {
            break;
        }
        tokio::time::sleep(WAIT_STEP).await;
    }
    assert_eq!(
        tasks[0].last_output.as_deref(),
        Some("delivered to the bot terminal")
    );

    let delivered = host.mango(&["bots", "send", "Pip", "hello", "from", "the", "owner"]);
    assert!(delivered.contains("delivered to Pip"), "{delivered}");
    let pasted = host.pasted(terminal, "hello from the owner");
    assert!(
        pasted
            .iter()
            .any(|line| line.contains("<mango-bot-message")),
        "{pasted:?}"
    );

    let worker = host.reporting_worker(bot).await;
    let reported = host
        .request(BotsRequest::Report {
            bot,
            session: worker,
            message: "tests pass".to_owned(),
        })
        .await;
    assert_eq!(reported, BotsResponse::Accepted);
    let pasted = host.pasted(terminal, "tests pass");
    assert!(
        pasted.iter().any(|line| line.contains("<mango-report")),
        "{pasted:?}"
    );
    let own = host
        .request(BotsRequest::Report {
            bot,
            session: terminal,
            message: "loop".to_owned(),
        })
        .await;
    assert!(
        matches!(own, BotsResponse::Error(BotsError::Refused(_))),
        "{own:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn refresh_and_update_restart_the_terminal_and_delete_closes_it() {
    let mut host = Host::start();
    let bot = create(&host).await;
    let (first, _) = host.spawned(bot).await;
    host.say(bot, r#"tool remember {"text":"likes tea"}"#).await;

    let BotsResponse::Terminal(refreshed) = host.request(BotsRequest::Refresh(bot)).await else {
        panic!("refresh did not answer a terminal");
    };
    assert_ne!(refreshed.id, first);
    assert!(!host.owners().await.contains_key(&first));
    let (_, spawned) = host.spawned(bot).await;
    assert!(
        spawned["instructions"]
            .as_str()
            .unwrap()
            .contains("likes tea"),
        "{spawned}"
    );

    let updated = host
        .request(BotsRequest::Update {
            bot,
            spec: BotSpec {
                instructions: "answer in haiku".to_owned(),
                ..spec()
            },
        })
        .await;
    assert!(matches!(updated, BotsResponse::Bot(_)), "{updated:?}");
    let (second, spawned) = host.spawned(bot).await;
    assert_ne!(second, refreshed.id);
    assert!(
        spawned["instructions"]
            .as_str()
            .unwrap()
            .contains("answer in haiku"),
        "{spawned}"
    );

    host.restart();
    assert_eq!(
        host.request(BotsRequest::Memory(bot)).await,
        BotsResponse::Memory(vec!["likes tea".to_owned()])
    );
    let (after_restart, _) = host.spawned(bot).await;

    let worker = host.worker(bot, "worker", &["cat"]).await;
    assert_eq!(
        host.request(BotsRequest::Delete(bot)).await,
        BotsResponse::Accepted
    );
    let owners = host.owners().await;
    assert!(!owners.contains_key(&after_restart), "{owners:?}");
    assert!(!owners.contains_key(&worker), "{owners:?}");
    assert!(matches!(
        host.request(BotsRequest::Terminal(bot)).await,
        BotsResponse::Error(BotsError::NotFound(_))
    ));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_owner_splits_a_worker_but_not_the_bot_terminal() {
    let host = Host::start();
    let bot = create(&host).await;
    let terminal = host.terminal(bot).await;
    let worker = host.worker(bot, "worker", &["cat"]).await;
    let plain = host.session(&["--name", "plain", "--", "cat"]);

    let create_under = |parent: SessionId| {
        mango(&host.dir)
            .args([
                "session",
                "new",
                "--parent",
                &parent.0.to_string(),
                "--name",
                "child",
                "--",
                "cat",
            ])
            .output()
            .unwrap()
    };
    let host = &host;
    let layout = |origin: SessionId, session: SessionId| async move {
        host.client()
            .await
            .request::<Session>(SessionRequest::Layout {
                origin,
                session,
                direction: SplitDirection::Right,
            })
            .await
    };

    for parent in [worker, plain] {
        let created = create_under(parent);
        assert!(created.status.success(), "{created:?}");
        assert_eq!(
            layout(parent, plain).await.unwrap(),
            SessionResponse::Accepted
        );
    }
    let refused = create_under(terminal);
    assert!(!refused.status.success());
    assert!(
        String::from_utf8_lossy(&refused.stderr).contains("terminal of bot"),
        "{refused:?}"
    );
    let refused = layout(terminal, plain).await.unwrap_err();
    assert!(refused.to_string().contains("terminal of bot"), "{refused}");
    let owners = host.owners().await;
    assert_eq!(owners.len(), 5, "{owners:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_worker_cannot_start_sessions_under_itself() {
    let host = Host::start();
    let bot = create(&host).await;
    let split = host.dir.join("split");
    let script = format!(
        "{MANGO} session new --parent \"$MANGO_SESSION\" --name child -- cat 2>&1; echo nested=$?; until [ -s {split} ]; do :; done; {MANGO} session new --parent $(cat {split}) --name grandchild -- cat 2>&1; echo split=$?; exec cat",
        split = split.display()
    );
    let worker = host.worker(bot, "worker", &["sh", "-c", &script]).await;
    assert_eq!(host.line_starting(worker, "nested="), "1");
    let owned = host.mango(&[
        "session",
        "new",
        "--parent",
        &worker.0.to_string(),
        "--name",
        "split",
        "--",
        "cat",
    ]);
    std::fs::write(&split, owned.trim()).unwrap();
    assert_eq!(host.line_starting(worker, "split="), "1");
    let text = host.mango(&["read", &worker.0.to_string(), "--last", "20"]);
    assert_eq!(
        text.matches("bot workers cannot start sessions").count(),
        2,
        "{text}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn bot_workers_get_their_bot_in_the_environment() {
    let host = Host::start();
    let bot = create(&host).await;
    let script = "echo bot=${MANGO_BOT:-none}; exec cat";
    let worker = host.worker(bot, "worker", &["sh", "-c", script]).await;
    let plain = host.session(&["--name", "plain", "--", "sh", "-c", script]);
    assert_eq!(host.line_starting(worker, "bot="), bot.0.to_string());
    assert_eq!(host.line_starting(plain, "bot="), "none");
}

#[tokio::test(flavor = "multi_thread")]
async fn bot_workers_cannot_create_files_others_can_write() {
    let host = Host::start();
    let bot = create(&host).await;
    let script = "echo umask=$(umask); exec cat";
    let worker = host.worker(bot, "worker", &["sh", "-c", script]).await;
    let plain = host.session(&["--name", "plain", "--", "sh", "-c", script]);
    assert_eq!(host.line_starting(worker, "umask="), "0022");
    assert_eq!(host.line_starting(plain, "umask="), "0002");
}

#[tokio::test(flavor = "multi_thread")]
async fn bot_tools_are_a_closed_set_and_act_only_on_own_reporting_workers() {
    let host = Host::start();
    let bot = create(&host).await;
    assert_eq!(
        host.say(bot, "list-tools").await,
        "agents,create_agent,prompt_agent,read_agent,wait_agent,close_agent,rename_agent,agent_prompt,send_keys,remember,forget,browser_open,screenshot,web_search,web_fetch,computer,bots,message_bot,knowledge_for,knowledge_search,knowledge_get,knowledge_save,schedule_list,schedule_create,schedule_update,schedule_delete,schedule_run,task_list,task_create,task_update,task_delete"
    );

    let agent = host.reporting_worker(bot).await;
    let plain = host.worker(bot, "plain", &["cat"]).await;
    let claims = host
        .worker(
            bot,
            "claims",
            &[
                "sh",
                "-c",
                "printf '\\033]7501;state=working\\033\\\\'; exec cat",
            ],
        )
        .await;
    let owned_by_owner = host.reporting_agent();
    for (target, reason) in [
        (plain, "has not reported a status"),
        (claims, "has not reported a status"),
        (owned_by_owner, "not one of your workers"),
        (SessionId(999_999), "not one of your workers"),
    ] {
        let refused = host
            .say(
                bot,
                &format!(
                    "tool prompt_agent {{\"agent\":{},\"text\":\"echo owned\"}}",
                    target.0
                ),
            )
            .await;
        assert!(
            failed_tool(&refused).is_some_and(|failure| failure.contains(reason)),
            "{refused:?}"
        );
    }
    for tool in ["read_agent", "wait_agent", "close_agent"] {
        let refused = host
            .say(
                bot,
                &format!("tool {tool} {{\"agent\":{}}}", owned_by_owner.0),
            )
            .await;
        assert!(
            failed_tool(&refused)
                .is_some_and(|failure| failure.contains("not one of your workers")),
            "{tool}: {refused:?}"
        );
    }
    let listed = host.say(bot, "tool agents {}").await;
    let listed_id = |id: SessionId| listed.contains(&format!("\\\"id\\\":{},", id.0));
    assert!(listed_id(agent), "{listed}");
    assert!(!listed_id(owned_by_owner), "{listed}");

    let bin = host.dir.join("agent-bin");
    std::fs::create_dir_all(&bin).unwrap();
    let fake_cli = bin.join("agy");
    executable(
        &fake_cli,
        "#!/bin/sh\necho ready\nwhile IFS= read -r line; do printf 'got:%s\\n' \"$line\"; done\n",
    );
    let recognized = host
        .worker(bot, "unreported-agent", &[fake_cli.to_str().unwrap()])
        .await;
    host.wait_for_line(recognized, "ready");
    let prompted = host
        .say(
            bot,
            &format!(
                "tool prompt_agent {{\"agent\":{},\"text\":\"hello recognized\"}}",
                recognized.0
            ),
        )
        .await;
    assert_eq!(failed_tool(&prompted), None, "{prompted:?}");
    host.wait_for_text(recognized, "got:hello recognized");

    let prompted = host
        .say(
            bot,
            &format!(
                "tool prompt_agent {{\"agent\":{},\"text\":\"Run the test suite and report what fails.\"}}",
                agent.0
            ),
        )
        .await;
    assert_eq!(failed_tool(&prompted), None, "{prompted:?}");
    host.wait_for_line(agent, "^[[200~Run the test suite and report what fails.");
    host.wait_for_line(agent, "^[[200~Run the test suite and report what fails.");

    let read = host
        .say(
            bot,
            &format!("tool read_agent {{\"agent\":{},\"lines\":5}}", agent.0),
        )
        .await;
    assert!(read.contains("Run the test suite"), "{read}");
    let waited = host
        .say(
            bot,
            &format!("tool wait_agent {{\"agent\":{},\"seconds\":30}}", agent.0),
        )
        .await;
    assert!(waited.contains("quiet"), "{waited}");

    host.mango(&["session", "close", &plain.0.to_string()]);
    host.mango(&["session", "close", &claims.0.to_string()]);
    host.mango(&["session", "close", &owned_by_owner.0.to_string()]);
    host.mango(&["session", "close", &agent.0.to_string()]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_provider_found_only_on_the_login_path_spawns_its_terminal() {
    let host = Host::with_login(
        "[[provider]]\nid = \"login\"\nlabel = \"Login\"\ncommand = \"login-only-cli\"\nprofile = \"claude\"\n\n[provider.env]\nFAKE_CLI_DIR = \"{dir}/cli\"\n",
        "export PATH=\"$HOME/login-bin:$PATH\"\n",
    );
    let bin = host.dir.join("home/login-bin");
    std::fs::create_dir(&bin).unwrap();
    executable(
        &bin.join("login-only-cli"),
        &format!("#!/bin/sh\nexec {} \"$@\"\n", fake_cli().display()),
    );

    let BotsResponse::Providers(listed) = host.request(BotsRequest::Providers).await else {
        panic!("no providers");
    };
    let login = listed
        .iter()
        .find(|provider| provider.id == "login")
        .unwrap();
    assert_eq!(login.status, ProviderStatus::Ready);

    let mut login_spec = spec();
    login_spec.provider = "login".to_owned();
    let BotsResponse::Bot(bot) = host.request(BotsRequest::Create(login_spec)).await else {
        panic!("create failed");
    };
    let (_, spawned) = host.spawned(bot.id).await;
    assert!(
        spawned["instructions"]
            .as_str()
            .unwrap()
            .contains("be brief"),
        "{spawned}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn check_again_finds_a_program_on_a_new_login_path_directory() {
    let host = Host::with_login(
        "[[provider]]\nid = \"late\"\nlabel = \"Late\"\ncommand = \"late-cli\"\nprofile = \"claude\"\ninstall = \"get-late\"\n",
        "",
    );
    let status = |response: BotsResponse| match response {
        BotsResponse::Providers(listed) => listed
            .into_iter()
            .find(|provider| provider.id == "late")
            .map(|provider| provider.status),
        other => panic!("no providers: {other:?}"),
    };
    assert_eq!(
        status(host.request(BotsRequest::Providers).await),
        Some(ProviderStatus::NotFound {
            command: "late-cli".to_owned(),
            install: Some("get-late".to_owned()),
        })
    );

    let bin = host.dir.join("home/late-bin");
    std::fs::create_dir(&bin).unwrap();
    executable(
        &bin.join("late-cli"),
        &format!("#!/bin/sh\nexec {} \"$@\"\n", fake_cli().display()),
    );
    std::fs::write(
        host.dir.join("home/.bash_profile"),
        "export PATH=\"$HOME/late-bin:$PATH\"\n",
    )
    .unwrap();
    assert_eq!(
        status(host.request(BotsRequest::CheckProviders).await),
        Some(ProviderStatus::Ready)
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn only_the_owner_turns_a_provider_on_or_off() {
    let providers = format!(
        "# owner notes stay\n{}\n[[provider]]\nid = \"open\"\nlabel = \"Open\"\ncommand = \"{}\"\nprofile = \"claude\"\nenabled = false\n\n[provider.env]\nFAKE_CLI_DIR = \"{{dir}}/cli\"\n",
        fake_provider(),
        fake_cli().display()
    );
    let host = Host::with_providers(&providers);
    let socket = host.dir.join("mango.sock");
    let open_status = |listed: &[Provider]| {
        listed
            .iter()
            .find(|provider| provider.id == "open")
            .map(|provider| provider.status.clone())
    };
    let set = |enabled| BotsRequest::SetProviderEnabled {
        provider: "open".to_owned(),
        enabled,
    };

    let session = host.session(&[
        "--name",
        "keyed",
        "--",
        "sh",
        "-c",
        "echo \"key=$MANGO_SESSION_KEY\"; exec cat",
    ]);
    let key = host.line_starting(session, "key=");
    let mut as_session = Client::connect_unix_as(&socket, Some(SessionKey(key)))
        .await
        .unwrap();
    let refused = as_session.request::<Bots>(set(true)).await;
    assert!(
        refused
            .as_ref()
            .is_err_and(|error| error.to_string().contains("only the owner")),
        "{refused:?}"
    );
    let BotsResponse::Providers(listed) = host.request(BotsRequest::Providers).await else {
        panic!("no providers");
    };
    assert_eq!(open_status(&listed), Some(ProviderStatus::TurnedOff));

    let BotsResponse::Providers(listed) = host.request(set(true)).await else {
        panic!("not turned on");
    };
    assert_eq!(open_status(&listed), Some(ProviderStatus::Ready));
    let file = std::fs::read_to_string(host.dir.join("config/mango/providers.toml")).unwrap();
    assert!(file.starts_with("# owner notes stay"), "{file}");
    let mut open = spec();
    open.provider = "open".to_owned();
    let BotsResponse::Bot(open) = host.request(BotsRequest::Create(open)).await else {
        panic!("create failed");
    };
    host.spawned(open.id).await;

    let BotsResponse::Providers(listed) = host.request(set(false)).await else {
        panic!("not turned off");
    };
    assert_eq!(open_status(&listed), Some(ProviderStatus::TurnedOff));
    let off = host.request(BotsRequest::Refresh(open.id)).await;
    assert!(
        matches!(&off, BotsResponse::Error(BotsError::Unusable { reason, .. }) if reason.contains("turned off")),
        "{off:?}"
    );
    let unknown = host
        .request(BotsRequest::SetProviderEnabled {
            provider: "nope".to_owned(),
            enabled: true,
        })
        .await;
    assert_eq!(
        unknown,
        BotsResponse::Error(BotsError::UnknownProvider("nope".to_owned()))
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_malformed_owner_provider_file_keeps_the_bundled_providers() {
    let host = Host::with_providers("this is [not toml");
    let BotsResponse::Providers(providers) = host.request(BotsRequest::Providers).await else {
        panic!("no providers");
    };
    assert!(!providers.is_empty());
    assert!(providers.iter().all(|provider| provider.id != "fake"));
}

#[tokio::test(flavor = "multi_thread")]
async fn optional_vault_env_reaches_the_terminal_only_when_the_entry_exists() {
    let providers = format!(
        "{}\n[[provider]]\nid = \"opt\"\nlabel = \"Optional\"\ncommand = \"{}\"\nprofile = \"claude\"\n\n[provider.env]\nFAKE_CLI_DIR = \"{{dir}}/cli\"\n\n[provider.optional_vault_env]\nFAKE_CLI_SECRET = \"optional-token\"\n",
        fake_provider(),
        fake_cli().display(),
    );
    let host = Host::with_providers(&providers);
    let BotsResponse::Providers(listed) = host.request(BotsRequest::Providers).await else {
        panic!("no providers");
    };
    assert_eq!(
        listed
            .iter()
            .find(|provider| provider.id == "opt")
            .map(|provider| provider.status.clone()),
        Some(ProviderStatus::Ready)
    );

    let mut opt_spec = spec();
    opt_spec.provider = "opt".to_owned();
    let BotsResponse::Bot(without_secret) =
        host.request(BotsRequest::Create(opt_spec.clone())).await
    else {
        panic!("create failed");
    };
    let (_, spawned) = host.spawned(without_secret.id).await;
    assert_eq!(spawned["secret"], Value::Null, "{spawned}");

    let entry = mango_vault::Entry {
        name: "optional-token".to_owned(),
        user: "mistral".to_owned(),
        password: mango_vault::Password::new("secret-value".to_owned()),
        note: String::new(),
    };
    let stored = host
        .client()
        .await
        .request::<mango_vault::Vault>(mango_vault::VaultRequest::Add(entry))
        .await
        .unwrap();
    assert_eq!(stored, mango_vault::VaultResponse::Stored);

    let BotsResponse::Bot(with_secret) = host.request(BotsRequest::Create(opt_spec)).await else {
        panic!("create failed");
    };
    let (_, spawned) = host.spawned(with_secret.id).await;
    assert_eq!(spawned["secret"], "secret-value", "{spawned}");
    assert!(
        !spawned["args"].to_string().contains("secret-value"),
        "{spawned}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn bot_create_agent_spawns_top_level_and_child_agents_delivers_prompt_and_authorizes_report()
{
    let host = Host::start();
    let bot = create(&host).await;

    let workdir = host.dir.join("agent-workdir");
    std::fs::create_dir_all(&workdir).unwrap();
    let bin = host.dir.join("spawn-bin");
    std::fs::create_dir_all(&bin).unwrap();
    let delayed_agent = bin.join("agy");
    executable(
        &delayed_agent,
        &format!(
            "#!/bin/sh\nprintf 'args=%s\\n' \"$*\"\nsleep 0.25\necho ready\nwhile IFS= read -r line; do\n  printf 'got:%s\\n' \"$line\"\n  if printf '%s' \"$line\" | grep -q 'Run check'; then\n    {MANGO} report {bot_id} \"PR #99 opened\"\n  fi\ndone\n",
            bot_id = bot.0
        ),
    );

    let spawned_text = host
        .say(
            bot,
            &format!(
                "tool create_agent {}",
                serde_json::json!({
                    "name": "plain-worker",
                    "program": "cat",
                    "dir": workdir.to_string_lossy(),
                    "args": ["-u"],
                })
            ),
        )
        .await;
    assert_eq!(failed_tool(&spawned_text), None, "{spawned_text:?}");
    assert!(spawned_text.contains("plain-worker"), "{spawned_text}");

    let listed: Vec<mango_protocol::session::SessionInfo> =
        serde_json::from_str(&host.mango(&["session", "ls", "--json"])).unwrap();
    let plain_info = listed
        .iter()
        .find(|info| info.name == "plain-worker")
        .expect("plain-worker in session ls");
    assert_eq!(plain_info.parent, None);
    assert_eq!(plain_info.cwd, workdir.to_string_lossy());
    assert_eq!(plain_info.command, vec!["cat", "-u"]);

    assert_eq!(host.owners().await[&plain_info.id], Some(bot));
    let with_parent = host
        .say(
            bot,
            &format!(
                "tool create_agent {}",
                serde_json::json!({
                    "name": "child-worker",
                    "program": "cat",
                    "parent": plain_info.id.0,
                })
            ),
        )
        .await;
    assert!(
        with_parent.contains("\"isError\":true") && with_parent.contains("parent"),
        "{with_parent}"
    );

    let prompted_text = host
        .say(
            bot,
            &format!(
                "tool create_agent {}",
                serde_json::json!({
                    "name": "prompted-agent",
                    "program": delayed_agent.to_string_lossy(),
                    "args": ["--fast"],
                    "cwd": workdir.to_string_lossy(),
                    "prompt": "Run check",
                })
            ),
        )
        .await;
    assert_eq!(failed_tool(&prompted_text), None, "{prompted_text:?}");
    assert!(
        prompted_text.contains("initial prompt delivered"),
        "{prompted_text}"
    );

    let listed_all: Vec<mango_protocol::session::SessionInfo> =
        serde_json::from_str(&host.mango(&["session", "ls", "--json"])).unwrap();
    let prompted_info = listed_all
        .iter()
        .find(|info| info.name == "prompted-agent")
        .expect("prompted-agent in session ls");
    let expected_args = format!(
        "args=--dangerously-skip-permissions --settings {{\"trustedWorkspaces\":[{}]}} --fast",
        serde_json::to_string(workdir.to_str().unwrap()).unwrap()
    );
    host.wait_for_text(prompted_info.id, &expected_args);
    host.wait_for_text(prompted_info.id, "got:Run check");

    let terminal = host.terminal(bot).await;
    let pasted = host.pasted(terminal, "PR #99 opened");
    assert!(
        pasted.iter().any(|line| line.contains("<mango-report")),
        "{pasted:?}"
    );

    for (args, expected) in [
        (
            serde_json::json!({ "name": "   ", "program": "cat" }),
            "name cannot be empty",
        ),
        (
            serde_json::json!({ "name": "bad-prog", "program": "   " }),
            "program cannot be empty",
        ),
        (
            serde_json::json!({ "name": "bad-ctrl", "program": "cat\n" }),
            "control characters",
        ),
    ] {
        let refused = host.say(bot, &format!("tool create_agent {args}")).await;
        assert!(
            failed_tool(&refused).is_some_and(|failure| failure.contains(expected)),
            "expected {expected:?}, got {refused:?}"
        );
    }
    let reply = host
        .say(
            bot,
            &format!(
                "tool create_agent {}",
                serde_json::json!({ "name": "both-dirs", "program": "cat", "dir": "/tmp", "cwd": "/tmp" })
            ),
        )
        .await;
    assert!(
        reply.contains("\"isError\":true") && reply.contains("not both"),
        "{reply}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn bot_mcp_tools_and_cli_discover_and_message_peer_bots() {
    let host = Host::with_env(&[("MANGO_PLACE_NAME", "mac-test")]);
    let BotsResponse::Bot(alpha_bot) = host
        .request(BotsRequest::Create(BotSpec {
            name: "Alpha".to_owned(),
            ..spec()
        }))
        .await
    else {
        panic!("expected Alpha bot");
    };
    let alpha = alpha_bot.id;
    let BotsResponse::Bot(beta_bot) = host
        .request(BotsRequest::Create(BotSpec {
            name: "Beta".to_owned(),
            ..spec()
        }))
        .await
    else {
        panic!("expected Beta bot");
    };
    let beta = beta_bot.id;

    let cli_list: Vec<serde_json::Value> =
        serde_json::from_str(&host.mango(&["bots", "list", "--json"])).unwrap();
    assert_eq!(cli_list.len(), 2);
    assert!(cli_list.iter().any(|item| {
        item["place"] == "mac-test"
            && item["id"] == alpha.0
            && item["name"] == "Alpha"
            && item["local"] == true
    }));
    assert!(cli_list.iter().any(|item| {
        item["place"] == "mac-test"
            && item["id"] == beta.0
            && item["name"] == "Beta"
            && item["local"] == true
    }));

    let cli_sent: serde_json::Value = serde_json::from_str(&host.mango(&[
        "bots",
        "send",
        "mac-test:Beta",
        "hello",
        "from",
        "cli",
        "--from",
        "Ops",
        "--json",
    ]))
    .unwrap();
    assert_eq!(cli_sent["place"], "mac-test");
    assert_eq!(cli_sent["bot"], beta.0);
    assert_eq!(cli_sent["name"], "Beta");

    let discovered = host.say(alpha, "tool bots {}").await;
    assert!(discovered.contains("mac-test:1"), "{discovered}");
    assert!(discovered.contains("Beta"), "{discovered}");

    let mcp_reply = host
        .say(
            alpha,
            &format!(
                "tool message_bot {}",
                serde_json::json!({
                    "target": format!("mac-test:{}", beta.0),
                    "text": "sync check from alpha"
                })
            ),
        )
        .await;
    assert!(
        mcp_reply.contains("sent message to Beta (mac-test:"),
        "{mcp_reply}"
    );

    let beta_terminal = host.terminal(beta).await;
    let pasted = host.pasted(beta_terminal, "sync check from alpha");
    assert!(
        pasted
            .iter()
            .any(|line| line.contains("<mango-bot-message") && line.contains("Alpha")),
        "{pasted:?}"
    );
    host.pasted(beta_terminal, "hello from cli");
}

#[tokio::test(flavor = "multi_thread")]
async fn bot_knowledge_tools_run_the_clis_from_the_login_shell_path() {
    let host = Host::with_login(
        &fake_provider(),
        "export PATH=\"$HOME/stub-bin:/bin\"\nexport STUB_LOG=\"$HOME/stub.log\"\nexport STUB_STDIN=\"$HOME/stub.stdin\"\n",
    );
    let bin = host.dir.join("home/stub-bin");
    std::fs::create_dir(&bin).unwrap();
    executable(
        &bin.join("mango-mem"),
        "#!/bin/sh\nprintf '%s\\n' \"$@\" >> \"$STUB_LOG\"\ncat >> \"$STUB_STDIN\" 2>/dev/null || true\nprintf '%s' '[{\"id\":\"mem-hit\"}]'\n",
    );
    executable(
        &bin.join("mango-wiki"),
        "#!/bin/sh\nprintf '%s\\n' \"$@\" >> \"$STUB_LOG\"\nprintf '%s' '[{\"id\":\"wiki-hit\"}]'\n",
    );
    let stub_log = host.dir.join("home/stub.log");
    let stub_stdin = host.dir.join("home/stub.stdin");
    let bot = create(&host).await;
    let project = host.dir.join("project");
    std::fs::create_dir(&project).unwrap();
    let project = project.to_string_lossy().into_owned();
    let target = format!("{project}/crates/mango-bots/src/context.rs");

    let reply = host
        .say(
            bot,
            &format!("tool knowledge_for {{\"path\":\"{target}\"}}"),
        )
        .await;
    assert!(reply.contains("mem-hit"), "{reply}");
    assert!(reply.contains("wiki-hit"), "{reply}");
    let logged = std::fs::read_to_string(&stub_log).unwrap();
    let expected_for = format!("for\n--json\n--cwd\n{project}\n--\n{target}\n");
    assert!(logged.contains(&expected_for), "{logged}");

    let reply = host
            .say(
                bot,
                &format!("tool knowledge_save {{\"kind\":\"memory\",\"id\":\"test/one\",\"description\":\"d\",\"paths\":[\"src/**\"],\"body\":\"hello\",\"path\":\"{project}\"}}")
            )
            .await;
    assert!(reply.contains("mem-hit"), "{reply}");
    let logged = std::fs::read_to_string(&stub_log).unwrap();
    let expected_set =
        format!("set\n--stdin\n--json\n--project\n{project}\n-d\nd\n-p\nsrc/**\n--\ntest/one\n");
    assert!(logged.contains(&expected_set), "{logged}");
    assert_eq!(std::fs::read_to_string(&stub_stdin).unwrap(), "hello");

    let reply = host
        .say(
            bot,
            &format!("tool knowledge_get {{\"id\":\"wiki:one\",\"path\":\"{project}\"}}"),
        )
        .await;
    assert!(reply.contains("wiki-hit"), "{reply}");
    let logged = std::fs::read_to_string(&stub_log).unwrap();
    assert!(
        logged.contains(&format!("get\n--json\n--project\n{project}\n--\none\n")),
        "{logged}"
    );

    let reply = host
        .say(
            bot,
            &format!("tool knowledge_search {{\"query\":\"deploy\",\"path\":\"{project}\"}}"),
        )
        .await;
    assert!(
        reply.contains("mem-hit") && reply.contains("wiki-hit"),
        "{reply}"
    );
    let logged = std::fs::read_to_string(&stub_log).unwrap();
    assert!(
        logged.contains(&format!(
            "search\n--json\n--project\n{project}\n--\ndeploy\n"
        )),
        "{logged}"
    );

    let events = host
        .say(bot, "tool knowledge_for {\"path\":\"src/lib.rs\"}")
        .await;
    assert!(
        failed_tool(&events).is_some_and(|reason| reason.contains("absolute")),
        "{events:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bot_schedules_its_own_tasks_through_mcp() {
    let host = Host::start();
    let bot = create(&host).await;
    let created = host
            .say(
                bot,
                "tool schedule_create {\"name\":\"Digest\",\"prompt\":\"say digest\",\"cron\":\"0 9 * * 1-5\"}",
            )
            .await;
    assert!(created.contains("0 9 * * 1-5"), "{created}");
    let BotsResponse::Tasks(tasks) = host.request(BotsRequest::ListTasks(bot)).await else {
        panic!("expected Tasks");
    };
    assert_eq!(tasks.len(), 1);
    assert_eq!(tasks[0].spec.prompt, "say digest");
    assert_eq!(
        tasks[0].spec.schedule,
        Schedule::Cron("0 9 * * 1-5".to_owned())
    );

    let listed = host.say(bot, "tool schedule_list {}").await;
    assert!(listed.contains("Digest"), "{listed}");
    let refused = host
        .say(bot, "tool schedule_update {\"id\":1,\"every_seconds\":5}")
        .await;
    assert!(failed_tool(&refused).is_some(), "{refused:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bot_tracks_its_work_on_the_tasks_board_through_mcp() {
    let host = Host::start();
    let bot = create(&host).await;
    let created = host
        .say(
            bot,
            "tool task_create {\"title\":\"Ship the board\",\"priority\":\"high\"}",
        )
        .await;
    assert!(created.contains("Ship the board"), "{created}");
    let BotsResponse::WorkTasks(tasks) = host.request(BotsRequest::ListWorkTasks).await else {
        panic!("expected WorkTasks");
    };
    assert_eq!(tasks.len(), 1);
    assert_eq!(tasks[0].spec.bot, Some(bot));
    assert_eq!(tasks[0].spec.priority, WorkTaskPriority::High);

    let moved = host
        .say(
            bot,
            &format!(
                "tool task_update {{\"id\":{},\"status\":\"in_progress\",\"worker_session_id\":null}}",
                tasks[0].id
            ),
        )
        .await;
    assert!(moved.contains("in_progress"), "{moved}");
    let BotsResponse::WorkTasks(tasks) = host.request(BotsRequest::ListWorkTasks).await else {
        panic!("expected WorkTasks");
    };
    assert_eq!(tasks[0].spec.status, WorkTaskStatus::InProgress);
    let refused = host
        .say(
            bot,
            "tool task_update {\"id\":1,\"worker_session_id\":424242}",
        )
        .await;
    assert!(failed_tool(&refused).is_some(), "{refused:?}");
}

async fn create_in(host: &Host, workspace: &Path) -> BotId {
    let created = host
        .request(BotsRequest::Create(BotSpec {
            workspace: Some(workspace.to_string_lossy().into_owned()),
            ..spec()
        }))
        .await;
    match created {
        BotsResponse::Bot(bot) => bot.id,
        other => panic!("create answered {other:?}"),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bot_project_folder_is_the_default_for_knowledge_tools_and_workers() {
    let host = Host::with_login(
        &fake_provider(),
        "export PATH=\"$HOME/stub-bin:/bin\"\nexport STUB_LOG=\"$HOME/stub.log\"\n",
    );
    let bin = host.dir.join("home/stub-bin");
    std::fs::create_dir(&bin).unwrap();
    executable(
        &bin.join("mango-mem"),
        "#!/bin/sh\nprintf '%s\\n' \"$@\" >> \"$STUB_LOG\"\nprintf '%s' '[{\"id\":\"mem-hit\"}]'\n",
    );
    executable(
        &bin.join("mango-wiki"),
        "#!/bin/sh\nprintf '%s' '[{\"id\":\"wiki-hit\"}]'\n",
    );
    let stub_log = host.dir.join("home/stub.log");
    let project = host.dir.join("project");
    std::fs::create_dir(&project).unwrap();
    let folder = project.to_string_lossy().into_owned();
    let bot = create_in(&host, &project).await;

    let reply = host.say(bot, "tool knowledge_for {}").await;
    assert!(reply.contains("mem-hit"), "{reply}");
    let logged = std::fs::read_to_string(&stub_log).unwrap();
    assert!(
        logged.contains(&format!("for\n--json\n--cwd\n{folder}\n--\n{folder}\n")),
        "{logged}"
    );

    let created = host
        .say(
            bot,
            &format!(
                "tool create_agent {}",
                serde_json::json!({ "name": "in-project", "program": "cat" })
            ),
        )
        .await;
    assert_eq!(failed_tool(&created), None, "{created:?}");
    let listed: Vec<mango_protocol::session::SessionInfo> =
        serde_json::from_str(&host.mango(&["session", "ls", "--json"])).unwrap();
    let worker = listed
        .iter()
        .find(|info| info.name == "in-project")
        .expect("in-project in session ls");
    assert_eq!(worker.cwd, folder);

    let loose = create(&host).await;
    let events = host.say(loose, "tool knowledge_for {}").await;
    assert!(
        failed_tool(&events).is_some_and(|reason| reason.contains("no project folder")),
        "{events:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bot_runs_in_its_project_folder_and_in_a_private_one_without() {
    let host = Host::start();
    let project = host.dir.join("project");
    std::fs::create_dir(&project).unwrap();
    let pinned = create_in(&host, &project).await;
    let loose = create(&host).await;

    let (_, spawned) = host.spawned(pinned).await;
    assert_eq!(
        PathBuf::from(spawned["cwd"].as_str().unwrap())
            .canonicalize()
            .unwrap(),
        project.canonicalize().unwrap()
    );
    let (_, spawned) = host.spawned(loose).await;
    let cwd = spawned["cwd"].as_str().unwrap();
    assert!(cwd.ends_with(&format!("workspace/{}", loose.0)), "{cwd}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bot_refuses_a_project_folder_that_is_not_a_directory() {
    let host = Host::start();
    let missing = host.dir.join("missing-folder");
    let created = host
        .request(BotsRequest::Create(BotSpec {
            workspace: Some(missing.to_string_lossy().into_owned()),
            ..spec()
        }))
        .await;
    assert!(
        matches!(&created, BotsResponse::Error(BotsError::Refused(reason)) if reason.contains("not a directory")),
        "{created:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn bot_knowledge_tools_report_a_missing_cli_clearly() {
    let host = Host::with_login(&fake_provider(), "export PATH=\"$HOME/empty-bin:/bin\"\n");
    std::fs::create_dir(host.dir.join("home/empty-bin")).unwrap();
    let bot = create(&host).await;
    let project = host.dir.join("project");
    std::fs::create_dir(&project).unwrap();
    let events = host
        .say(
            bot,
            &format!("tool knowledge_for {{\"path\":\"{}\"}}", project.display()),
        )
        .await;
    assert!(
        failed_tool(&events).is_some_and(
            |reason| reason.contains("mango-mem") && reason.contains("login shell PATH")
        ),
        "{events:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn bot_create_agent_gives_a_worker_its_own_github_account() {
    let host = Host::with_login(&fake_provider(), "export PATH=\"$HOME/login-bin:$PATH\"\n");
    let bin = host.dir.join("home/login-bin");
    std::fs::create_dir(&bin).unwrap();
    executable(
        &bin.join("gh"),
        "#!/bin/sh\nif [ \"$*\" = \"auth token --user=octo\" ] && [ -z \"$GH_TOKEN\" ]; then echo fake-token-octo; else echo \"no oauth token found for $3\" >&2; exit 1; fi\n",
    );
    let bot = create(&host).await;
    let project = host.dir.join("project");
    std::fs::create_dir_all(&project).unwrap();
    let launch = |name: &str, gh_user: &str| {
        format!(
            "tool create_agent {}",
            serde_json::json!({
                "name": name,
                "program": "sh",
                "args": ["-c", "echo token=$GH_TOKEN user=${MANGO_GH_USER:-unset}; exec cat"],
                "dir": project.to_string_lossy(),
                "gh_user": gh_user,
            })
        )
    };

    let created = host.say(bot, &launch("octo-worker", "octo")).await;
    assert_eq!(failed_tool(&created), None, "{created:?}");
    assert!(created.contains("GitHub account: octo"), "{created}");
    assert!(!created.contains("fake-token-octo"), "{created}");
    let listed: Vec<mango_protocol::session::SessionInfo> =
        serde_json::from_str(&host.mango(&["session", "ls", "--json"])).unwrap();
    let worker = listed
        .iter()
        .find(|info| info.name == "octo-worker")
        .expect("octo-worker in session ls");
    host.wait_for_text(worker.id, "token=fake-token-octo user=unset");
    let spec = std::fs::read(
        host.dir
            .join(format!("state/mango/session/sessions/{}/spec", worker.id.0)),
    )
    .unwrap();
    let spec = String::from_utf8_lossy(&spec);
    assert!(spec.contains("MANGO_GH_USER"), "{spec}");
    assert!(!spec.contains("fake-token-octo"), "{spec}");

    let unknown = host.say(bot, &launch("ghost-worker", "ghost")).await;
    assert!(
        failed_tool(&unknown).is_some_and(|reason| reason.contains("GitHub account ghost")),
        "{unknown:?}"
    );
    let flag = host.say(bot, &launch("flag-worker", "--hostname")).await;
    assert!(
        failed_tool(&flag).is_some_and(|reason| reason.contains("not a valid GitHub login")),
        "{flag:?}"
    );
    let listed: Vec<mango_protocol::session::SessionInfo> =
        serde_json::from_str(&host.mango(&["session", "ls", "--json"])).unwrap();
    assert_eq!(listed.len(), 2, "{listed:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn bot_agent_prompt_describes_the_prompt_blocking_a_worker() {
    let host = Host::start();
    let bot = create(&host).await;
    let claude = trust_menu(&host.dir, "claude");
    let blocked = host
        .worker(bot, "blocked", &[claude.to_str().unwrap()])
        .await;
    host.wait_for_text(blocked, "Enter to confirm");
    let ask = |agent: SessionId| {
        format!(
            "tool agent_prompt {}",
            serde_json::json!({ "agent": agent.0 })
        )
    };

    let described = host.say(bot, &ask(blocked)).await;
    assert_eq!(failed_tool(&described), None, "{described:?}");
    let report: serde_json::Value = serde_json::from_str(&tool_text(&described)).unwrap();
    assert_eq!(report["blocked"], true, "{report}");
    assert_eq!(report["prompt"]["harness"], "claude", "{report}");
    assert_eq!(report["prompt"]["kind"], "trust", "{report}");
    assert_eq!(
        report["prompt"]["options"],
        serde_json::json!([
            { "index": 1, "label": "No, exit", "selected": true },
            { "index": 2, "label": "Yes, I trust this folder", "selected": false },
        ]),
        "{report}"
    );

    let idle = host.worker(bot, "idle", &["cat"]).await;
    let report: serde_json::Value =
        serde_json::from_str(&tool_text(&host.say(bot, &ask(idle)).await)).unwrap();
    assert_eq!(
        report,
        serde_json::json!({ "agent": idle.0, "blocked": false, "prompt": null })
    );

    let owners = host.session(&["--name", "owner-session", "--", "cat"]);
    let refused = host.say(bot, &ask(owners)).await;
    assert!(
        failed_tool(&refused).is_some_and(|reason| reason.contains("not one of your workers")),
        "{refused:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn bot_send_keys_answers_its_workers_prompts() {
    let host = Host::start();
    let bot = create(&host).await;
    let claude = trust_menu(&host.dir, "claude");
    let blocked = host
        .worker(bot, "blocked", &[claude.to_str().unwrap()])
        .await;
    host.wait_for_text(blocked, "Enter to confirm");
    let press = |agent: SessionId, keys: &[&str]| {
        format!(
            "tool send_keys {}",
            serde_json::json!({ "agent": agent.0, "keys": keys })
        )
    };

    let unknown = host.say(bot, &press(blocked, &["ctrl+z"])).await;
    assert!(unknown.contains("is not an allowed key"), "{unknown:?}");
    let too_many = host.say(bot, &press(blocked, &["down"; 17])).await;
    assert!(failed_tool(&too_many).is_some(), "{too_many:?}");

    let answered = host
        .say(bot, &press(blocked, &["down", "enter", "y", "enter"]))
        .await;
    assert_eq!(failed_tool(&answered), None, "{answered:?}");
    let report: serde_json::Value = serde_json::from_str(&tool_text(&answered)).unwrap();
    assert_eq!(report["requested"], 4, "{report}");
    assert_eq!(report["sent"], 2, "{report}");
    assert_eq!(report["answered"], "trust", "{report}");
    assert_eq!(report["prompt"], serde_json::Value::Null, "{report}");
    host.wait_for_text(blocked, "FOLDER_TRUSTED");

    let owners = host.session(&["--name", "owner-session", "--", "cat"]);
    let foreign = host.say(bot, &press(owners, &["enter"])).await;
    assert!(
        failed_tool(&foreign).is_some_and(|reason| reason.contains("not one of your workers")),
        "{foreign:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bot_answers_its_own_workers_prompts_only() {
    let host = Host::start();
    let bot = create(&host).await;
    let claude = trust_menu(&host.dir, "claude");
    let own = host.worker(bot, "own", &[claude.to_str().unwrap()]).await;
    let owners = host.session(&["--name", "owner-prompt", "--", claude.to_str().unwrap()]);
    host.wait_for_text(own, "Enter to confirm");
    host.wait_for_text(owners, "Enter to confirm");
    let call = |tool: &str, arguments: serde_json::Value| format!("tool {tool} {arguments}");

    for (tool, arguments) in [
        ("agent_prompt", serde_json::json!({ "agent": owners.0 })),
        (
            "send_keys",
            serde_json::json!({ "agent": owners.0, "keys": ["down", "enter"] }),
        ),
    ] {
        let foreign = host.say(bot, &call(tool, arguments)).await;
        assert!(
            failed_tool(&foreign).is_some_and(|reason| reason.contains("not one of your workers")),
            "{tool}: {foreign:?}"
        );
    }
    let screen = host.mango(&["read", &owners.0.to_string(), "--last", "20"]);
    assert!(screen.contains("❯ No, exit"), "{screen}");

    let described = host
        .say(
            bot,
            &call("agent_prompt", serde_json::json!({ "agent": own.0 })),
        )
        .await;
    assert_eq!(failed_tool(&described), None, "{described:?}");
    let answered = host
        .say(
            bot,
            &call(
                "send_keys",
                serde_json::json!({ "agent": own.0, "keys": ["down", "enter"] }),
            ),
        )
        .await;
    assert_eq!(failed_tool(&answered), None, "{answered:?}");
    let report: serde_json::Value = serde_json::from_str(&tool_text(&answered)).unwrap();
    assert_eq!(report["answered"], "trust", "{report}");
    host.wait_for_text(own, "FOLDER_TRUSTED");
}

#[tokio::test(flavor = "multi_thread")]
async fn bot_create_agent_pre_accepts_folder_trust_unless_the_bot_declines_it() {
    let host = Host::start();
    let bot = create(&host).await;
    let claude = trust_menu(&host.dir, "claude");
    let project = host.dir.join("project");
    std::fs::create_dir_all(&project).unwrap();
    std::fs::set_permissions(&project, std::fs::Permissions::from_mode(0o755)).unwrap();
    let shared = host.dir.join("shared");
    std::fs::create_dir_all(&shared).unwrap();
    std::fs::set_permissions(&shared, std::fs::Permissions::from_mode(0o777)).unwrap();
    let launch = |name: &str, dir: &Path, trust: Option<bool>| {
        let mut arguments = serde_json::json!({
            "name": name,
            "program": claude.to_string_lossy(),
            "dir": dir.to_string_lossy(),
        });
        if let Some(trust) = trust {
            arguments["trust"] = trust.into();
        }
        format!("tool create_agent {arguments}")
    };
    let worker = |host: &Host, name: &str| -> SessionId {
        let listed: Vec<mango_protocol::session::SessionInfo> =
            serde_json::from_str(&host.mango(&["session", "ls", "--json"])).unwrap();
        listed
            .iter()
            .find(|info| info.name == name)
            .unwrap_or_else(|| panic!("{name} in {listed:?}"))
            .id
    };

    let trusted = host.say(bot, &launch("trusted", &project, None)).await;
    assert_eq!(failed_tool(&trusted), None, "{trusted:?}");
    assert!(
        trusted.contains("its claude workspace trust prompt was accepted for you"),
        "{trusted:?}"
    );
    host.wait_for_text(worker(&host, "trusted"), "FOLDER_TRUSTED");

    let explicit = host
        .say(bot, &launch("explicit", &project, Some(true)))
        .await;
    assert_eq!(failed_tool(&explicit), None, "{explicit:?}");
    host.wait_for_text(worker(&host, "explicit"), "FOLDER_TRUSTED");

    let declined = host
        .say(bot, &launch("declined", &project, Some(false)))
        .await;
    assert!(!declined.contains("was accepted for you"), "{declined:?}");
    host.wait_for_text(worker(&host, "declined"), "❯ No, exit");

    let exposed = host.say(bot, &launch("exposed", &shared, None)).await;
    assert!(
        exposed.contains("folder trust was not pre-accepted")
            && exposed.contains("writable by other users"),
        "{exposed:?}"
    );
    host.wait_for_text(worker(&host, "exposed"), "❯ No, exit");
}

#[tokio::test(flavor = "multi_thread")]
async fn bot_rename_agent_renames_only_its_own_workers() {
    let host = Host::start();
    let bot = create(&host).await;
    let worker = host.worker(bot, "worker", &["cat"]).await;
    let names = |host: &Host| -> Vec<(SessionId, String)> {
        let listed: Vec<mango_protocol::session::SessionInfo> =
            serde_json::from_str(&host.mango(&["session", "ls", "--json"])).unwrap();
        listed
            .into_iter()
            .map(|info| (info.id, info.name))
            .collect()
    };

    let renamed = host
        .say(
            bot,
            &format!(
                "tool rename_agent {}",
                serde_json::json!({ "agent": worker.0, "name": "arreglar login" })
            ),
        )
        .await;
    assert_eq!(failed_tool(&renamed), None, "{renamed:?}");
    assert!(
        renamed.contains(&format!("renamed agent {} to ", worker.0)),
        "{}",
        renamed
    );
    assert!(names(&host).contains(&(worker, "arreglar login".to_owned())));

    let blank = host
        .say(
            bot,
            &format!(
                "tool rename_agent {}",
                serde_json::json!({ "agent": worker.0, "name": "   " })
            ),
        )
        .await;
    assert!(failed_tool(&blank).is_some(), "{blank:?}");

    let owners = host.session(&["--name", "owner-session", "--", "cat"]);
    let refused = host
        .say(
            bot,
            &format!(
                "tool rename_agent {}",
                serde_json::json!({ "agent": owners.0, "name": "mine now" })
            ),
        )
        .await;
    assert!(
        failed_tool(&refused).is_some_and(|reason| reason.contains("not one of your workers")),
        "{refused:?}"
    );
    assert!(names(&host).contains(&(owners, "owner-session".to_owned())));
}

#[tokio::test(flavor = "multi_thread")]
async fn bot_close_agent_closes_its_workers() {
    let host = Host::start();
    let bot = create(&host).await;
    let workdir = host.dir.join("close-workdir");
    std::fs::create_dir_all(&workdir).unwrap();

    let spawn_parent = host
        .say(
            bot,
            &format!(
                "tool create_agent {}",
                serde_json::json!({
                    "name": "parent-close",
                    "program": "cat",
                    "dir": workdir.to_string_lossy(),
                })
            ),
        )
        .await;
    assert_eq!(failed_tool(&spawn_parent), None, "{spawn_parent:?}");

    let listed: Vec<mango_protocol::session::SessionInfo> =
        serde_json::from_str(&host.mango(&["session", "ls", "--json"])).unwrap();
    let parent = listed
        .iter()
        .find(|info| info.name == "parent-close")
        .expect("parent-close in session ls");

    let spawn_solo = host
        .say(
            bot,
            &format!(
                "tool create_agent {}",
                serde_json::json!({
                    "name": "solo-close",
                    "program": "cat",
                    "dir": workdir.to_string_lossy(),
                })
            ),
        )
        .await;
    assert_eq!(failed_tool(&spawn_solo), None, "{spawn_solo:?}");

    let listed: Vec<mango_protocol::session::SessionInfo> =
        serde_json::from_str(&host.mango(&["session", "ls", "--json"])).unwrap();
    let solo = listed
        .iter()
        .find(|info| info.name == "solo-close")
        .expect("solo-close in session ls");

    let closed_solo = host
        .say(
            bot,
            &format!(
                "tool close_agent {}",
                serde_json::json!({ "agent": solo.id.0, "tree": false })
            ),
        )
        .await;
    assert_eq!(failed_tool(&closed_solo), None, "{closed_solo:?}");
    assert!(
        closed_solo.contains(&format!("closed agent {}", solo.id.0)),
        "{}",
        closed_solo
    );

    let tree_reply = host
        .say(
            bot,
            &format!(
                "tool close_agent {}",
                serde_json::json!({ "agent": parent.id.0 })
            ),
        )
        .await;
    assert_eq!(failed_tool(&tree_reply), None, "{tree_reply:?}");
    assert!(
        tree_reply.contains(&parent.id.0.to_string()),
        "{tree_reply}"
    );

    let listed_after: Vec<mango_protocol::session::SessionInfo> =
        serde_json::from_str(&host.mango(&["session", "ls", "--json"])).unwrap();
    let terminal = host.terminal(bot).await;
    assert!(
        listed_after.iter().all(|info| info.id == terminal),
        "all closed sessions should be gone: {listed_after:?}"
    );

    let missing = host
        .say(
            bot,
            &format!(
                "tool close_agent {}",
                serde_json::json!({ "agent": 999_999 })
            ),
        )
        .await;
    assert!(failed_tool(&missing).is_some(), "{missing:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn worker_limit_comes_from_config_and_deleting_a_bot_closes_its_workers() {
    let mut host = Host::start();
    std::fs::write(
        host.dir.join("config/mango/config.toml"),
        "[bots]\nmax_workers = 2\n",
    )
    .unwrap();
    host.restart();
    let bot = create(&host).await;
    let other = create(&host).await;

    let first = host.worker(bot, "first", &["cat"]).await;
    let second = host.worker(bot, "second", &["cat"]).await;
    let over_limit = host
        .request(BotsRequest::CreateWorker {
            bot,
            name: "third".to_owned(),
            cwd: None,
            command: vec!["cat".to_owned()],
        })
        .await;
    assert!(
        matches!(&over_limit, BotsResponse::Error(BotsError::Refused(reason)) if reason.contains("limit 2")),
        "{over_limit:?}"
    );
    let over_limit_tool = host
        .say(
            bot,
            &format!(
                "tool create_agent {}",
                serde_json::json!({ "name": "third", "program": "cat", "dir": host.dir.to_string_lossy() })
            ),
        )
        .await;
    assert!(
        failed_tool(&over_limit_tool).is_some_and(|failure| failure.contains("limit 2")),
        "{over_limit_tool:?}"
    );

    let foreign = host.worker(other, "foreign", &["cat"]).await;
    let mine = host.session(&["--name", "mine", "--", "cat"]);
    let owners = host.owners().await;
    assert_eq!(owners[&second], Some(bot));
    assert_eq!(owners[&mine], None);

    assert_eq!(
        host.request(BotsRequest::Delete(bot)).await,
        BotsResponse::Accepted
    );
    let owners = host.owners().await;
    assert!(!owners.contains_key(&first), "{owners:?}");
    assert!(!owners.contains_key(&second), "{owners:?}");
    assert_eq!(owners[&foreign], Some(other));
    assert_eq!(owners[&mine], None);

    host.mango(&["session", "close", &foreign.0.to_string()]);
    host.mango(&["session", "close", &mine.0.to_string()]);
}

#[tokio::test(flavor = "multi_thread")]
async fn bot_create_agent_refuses_home_default_and_validates_dir() {
    let host = Host::start_in_home();
    let bot = create(&host).await;

    let omitted = host
        .say(
            bot,
            &format!(
                "tool create_agent {}",
                serde_json::json!({
                    "name": "home-default",
                    "program": "cat",
                })
            ),
        )
        .await;
    assert!(
        failed_tool(&omitted).is_some_and(|reason| reason.contains("refusing to default")),
        "{omitted:?}"
    );

    let missing_dir = host
        .say(
            bot,
            &format!(
                "tool create_agent {}",
                serde_json::json!({
                    "name": "missing-dir",
                    "program": "cat",
                    "dir": host.dir.join("does-not-exist").to_string_lossy(),
                })
            ),
        )
        .await;
    assert!(
        failed_tool(&missing_dir).is_some_and(|reason| reason.contains("does not exist")),
        "{missing_dir:?}"
    );

    let project_dir = host.dir.join("project-repo");
    std::fs::create_dir_all(&project_dir).unwrap();
    let explicit = host
        .say(
            bot,
            &format!(
                "tool create_agent {}",
                serde_json::json!({
                    "name": "project-worker",
                    "program": "cat",
                    "dir": project_dir.to_string_lossy(),
                })
            ),
        )
        .await;
    assert_eq!(failed_tool(&explicit), None, "{explicit:?}");

    let listed: Vec<mango_protocol::session::SessionInfo> =
        serde_json::from_str(&host.mango(&["session", "ls", "--json"])).unwrap();
    let worker = listed
        .iter()
        .find(|info| info.name == "project-worker")
        .expect("project-worker in session ls");
    assert_eq!(worker.cwd, project_dir.to_string_lossy());
}

#[tokio::test(flavor = "multi_thread")]
async fn bot_prompt_agent_waits_for_slow_tui_startup_and_tcsaflush() {
    let host = Host::start();
    let bot = create(&host).await;
    let workdir = host.dir.join("tui-workdir");
    std::fs::create_dir_all(&workdir).unwrap();
    let bin = host.dir.join("tui-bin");
    std::fs::create_dir_all(&bin).unwrap();
    let slow_tui = bin.join("agy");
    executable(
        &slow_tui,
        r#"#!/usr/bin/env python3
import os, sys, termios, time, tty

# Simulate slow CLI/TUI boot before terminal initialization.
time.sleep(0.35)

fd = sys.stdin.fileno()
attrs = termios.tcgetattr(fd)
# Mirror real TUIs (Ink/Crossterm/Ratatui) that flush unread input on startup.
termios.tcsetattr(fd, termios.TCSAFLUSH, attrs)
tty.setraw(fd, when=termios.TCSAFLUSH)

sys.stdout.write("\x1b[?2004hTUI_BOOT_READY\r\n")
sys.stdout.flush()

buf = b""
while True:
    chunk = os.read(fd, 4096)
    if not chunk:
        break
    buf += chunk
    if b"\x1b[201~" in buf and buf.endswith(b"\r"):
        start = buf.find(b"\x1b[200~")
        end = buf.find(b"\x1b[201~")
        if start != -1 and end > start:
            payload = buf[start + 6 : end].decode("utf-8", "replace")
            first_line = payload.split("\r")[0]
            sys.stdout.write(f"SUBMITTED:{first_line}\r\n")
            sys.stdout.flush()
            break
time.sleep(5)
"#,
    );

    let spawned = host
        .say(
            bot,
            &format!(
                "tool create_agent {}",
                serde_json::json!({
                    "name": "slow-tui",
                    "program": slow_tui.to_string_lossy(),
                    "dir": workdir.to_string_lossy(),
                })
            ),
        )
        .await;
    assert_eq!(failed_tool(&spawned), None, "{spawned:?}");

    let listed: Vec<mango_protocol::session::SessionInfo> =
        serde_json::from_str(&host.mango(&["session", "ls", "--json"])).unwrap();
    let agent = listed
        .iter()
        .find(|info| info.name == "slow-tui")
        .expect("slow-tui in session ls");

    // Immediately prompt without sleeping; paste_and_enter must wait for TUI startup
    // so TCSAFLUSH does not discard the prompt and bracketed paste + Enter arrive cleanly.
    let prompted = host
        .say(
            bot,
            &format!(
                "tool prompt_agent {}",
                serde_json::json!({
                    "agent": agent.id.0,
                    "text": "ship the fix",
                })
            ),
        )
        .await;
    assert_eq!(failed_tool(&prompted), None, "{prompted:?}");
    host.wait_for_text(agent.id, "SUBMITTED:ship the fix");
}

#[tokio::test(flavor = "multi_thread")]
async fn prompt_agent_and_create_agent_report_trust_dialog_instead_of_swallowing_prompt() {
    let host = Host::start();
    let bot = create(&host).await;
    let workdir = host.dir.join("trust-project");
    std::fs::create_dir_all(&workdir).unwrap();
    let pasted_log = host.dir.join("swallowed.log");
    let bin = host.dir.join("trust-bin");
    std::fs::create_dir_all(&bin).unwrap();
    let trust_tui = bin.join("agy");
    executable(
        &trust_tui,
        &format!(
            "#!/bin/sh\nprintf 'Do you trust the files in this folder?\\n❯ 1. Yes, proceed\\n  2. No, exit\\n'\nwhile IFS= read -r line; do printf '%s\\n' \"$line\" >> '{}'; done\n",
            pasted_log.display()
        ),
    );

    let created = host
        .say(
            bot,
            &format!(
                "tool create_agent {}",
                serde_json::json!({
                    "name": "trust-stuck",
                    "program": trust_tui.to_string_lossy(),
                    "dir": workdir.to_string_lossy(),
                    "prompt": "deploy staging",
                })
            ),
        )
        .await;
    assert_eq!(failed_tool(&created), None, "{created:?}");
    let create_output = &created;
    assert!(
        create_output.contains("initial prompt was not delivered")
            && create_output.contains("workspace trust")
            && create_output.contains("Do you trust the files in this folder?"),
        "{create_output}"
    );

    let listed: Vec<mango_protocol::session::SessionInfo> =
        serde_json::from_str(&host.mango(&["session", "ls", "--json"])).unwrap();
    let agent = listed
        .iter()
        .find(|info| info.name == "trust-stuck")
        .expect("trust-stuck in session ls");

    let prompted = host
        .say(
            bot,
            &format!(
                "tool prompt_agent {}",
                serde_json::json!({
                    "agent": agent.id.0,
                    "text": "second attempt",
                })
            ),
        )
        .await;
    let failure = failed_tool(&prompted).expect("prompt_agent must fail when trust dialog is up");
    assert!(
        failure.contains("workspace trust")
            && failure.contains("Do you trust the files in this folder?"),
        "{failure}"
    );
    assert!(
        !pasted_log.exists(),
        "prompt text must never be pasted into an active trust dialog"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn mid_run_permission_prompt_marks_session_waiting_and_alerts_the_bot_terminal() {
    let host = Host::start();
    let bot = create(&host).await;
    let workdir = host.dir.join("perm-project");
    std::fs::create_dir_all(&workdir).unwrap();
    let bin = host.dir.join("perm-bin");
    std::fs::create_dir_all(&bin).unwrap();
    let perm_agent = bin.join("agy");
    executable(
        &perm_agent,
        r#"#!/bin/sh
echo "AGENT_READY"
IFS= read -r _task
echo "Running query..."
sleep 1
printf "Tool: psql\nAllow running SELECT count(*) FROM orders? (y/n)\n"
exec cat
"#,
    );

    let terminal = host.terminal(bot).await;
    let created = host
        .say(
            bot,
            &format!(
                "tool create_agent {}",
                serde_json::json!({
                    "name": "sql-worker",
                    "program": perm_agent.to_string_lossy(),
                    "dir": workdir.to_string_lossy(),
                    "prompt": "count orders",
                })
            ),
        )
        .await;
    assert_eq!(failed_tool(&created), None, "{created:?}");

    let listed: Vec<mango_protocol::session::SessionInfo> =
        serde_json::from_str(&host.mango(&["session", "ls", "--json"])).unwrap();
    let agent = listed
        .iter()
        .find(|info| info.name == "sql-worker")
        .expect("sql-worker in session ls");

    let pasted = host.pasted(terminal, "Allow running SELECT count(*) FROM orders? (y/n)");
    assert!(
        pasted.iter().any(|line| line.contains("sql-worker")),
        "{pasted:?}"
    );

    let listed_after: Vec<mango_protocol::session::SessionInfo> =
        serde_json::from_str(&host.mango(&["session", "ls", "--json"])).unwrap();
    let updated = listed_after
        .iter()
        .find(|info| info.id == agent.id)
        .expect("sql-worker still listed");
    let status = updated.status.as_ref().expect("waiting status set");
    assert_eq!(status.state, mango_protocol::session::AgentState::Waiting);
    assert!(
        status
            .text
            .as_deref()
            .is_some_and(|text| text.contains("Allow running SELECT count(*) FROM orders? (y/n)")),
        "{status:?}"
    );
}
