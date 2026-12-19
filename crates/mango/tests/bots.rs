use std::collections::HashMap;
use std::fs::DirBuilder;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use mango_client::Client;
use mango_protocol::MAX_FRAME_LENGTH;
use mango_protocol::apps::{Apps, AppsRequest, AppsResponse};
use mango_protocol::bots::{
    Action, AttachmentKind, Avatar, BotEvent, BotId, BotSpec, Bots, BotsError, BotsRequest,
    BotsResponse, GroupMember, GroupSpec, Login, MAX_TRANSFER_CHUNK_BYTES, Outcome, Part, Provider,
    ProviderStatus, Role, Schedule, SessionOptions, Tone, UiComponent,
};
use mango_protocol::session::{Session, SessionId, SessionKey, SessionRequest, SessionResponse};
use mango_protocol::widgets::{WidgetSize, Widgets, WidgetsRequest, WidgetsResponse};
use mango_test_support::{Guard, Owner};

const MANGO: &str = env!("CARGO_BIN_EXE_mango");
const BOT_TOOLS_ONLY: &str = "a bot may use only its own tools";
const WAIT_STEP: Duration = Duration::from_millis(20);
const WAIT_STEPS: usize = 500;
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
        std::fs::write(config.join("providers.toml"), providers).unwrap();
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

    async fn replying(&self, bot: BotId) -> bool {
        let BotsResponse::Bots(bots) = self.request(BotsRequest::List).await else {
            panic!("no bots");
        };
        bots.iter()
            .any(|listed| listed.bot.id == bot && listed.replying)
    }

    async fn turn(&self, bot: BotId, text: &str) -> Vec<BotEvent> {
        self.turn_with(bot, text, |_| async {}).await
    }

    async fn turn_with<F: Future<Output = ()>>(
        &self,
        bot: BotId,
        text: &str,
        mut on_event: impl FnMut(&BotEvent) -> F,
    ) -> Vec<BotEvent> {
        let mut client = self.client().await;
        let (response, mut events) = client
            .request_stream::<Bots>(BotsRequest::Send {
                bot,
                text: text.to_owned(),
                images: Vec::new(),
                videos: Vec::new(),
                files: Vec::new(),
                reply_to: None,
            })
            .await
            .unwrap();
        assert_eq!(response, BotsResponse::Accepted);
        let mut seen = Vec::new();
        while let Some(event) = events.next().await {
            let event = event.unwrap();
            on_event(&event).await;
            let last = matches!(event, BotEvent::Finished | BotEvent::Failed(_));
            seen.push(event);
            if last {
                return seen;
            }
        }
        panic!("the reply stream ended early: {seen:?}");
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
        "[[provider]]\nid = \"fake\"\nlabel = \"Fake\"\ncommand = \"{}\"\nrestricted = true\n",
        fake_agent().display()
    )
}

fn failed_tool(events: &[BotEvent]) -> Option<&str> {
    events.iter().find_map(|event| match event {
        BotEvent::ToolEnded {
            outcome: Outcome::Failed(reason),
            ..
        } => Some(reason.as_str()),
        _ => None,
    })
}

fn fake_agent() -> PathBuf {
    let deps = std::env::current_exe().unwrap();
    deps.parent()
        .and_then(Path::parent)
        .unwrap()
        .join("examples/fake_acp_agent")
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

fn tool_text(events: &[BotEvent]) -> String {
    events
        .iter()
        .find_map(|event| match event {
            BotEvent::ToolEnded {
                outcome: Outcome::Text(text),
                ..
            } => Some(text.clone()),
            _ => None,
        })
        .unwrap_or_else(|| panic!("no tool text in {events:?}"))
}

fn executable(path: &Path, text: &str) {
    std::fs::write(path, text).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

fn first_line(path: &Path) -> String {
    let mut text = String::new();
    for _ in 0..WAIT_STEPS {
        text = std::fs::read_to_string(path).unwrap_or_default();
        if text.contains('\n') {
            break;
        }
        std::thread::sleep(WAIT_STEP);
    }
    text
}

fn said(events: &[BotEvent]) -> String {
    events
        .iter()
        .filter_map(|event| match event {
            BotEvent::Text(text) => Some(text.as_str()),
            _ => None,
        })
        .collect()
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
            eyes: None,
        },
        provider: "fake".to_owned(),
        model: None,
        effort: effort.map(str::to_owned),
        soul: "cheerful".to_owned(),
        instructions: "be brief".to_owned(),
        workspace: None,
        extra_args: String::new(),
        orchestrate: true,
        notifications: true,
    }
}

async fn session_options(host: &Host, request: BotsRequest) -> SessionOptions {
    match host.request(request).await {
        BotsResponse::SessionOptions(options) => options,
        other => panic!("session options answered {other:?}"),
    }
}

fn model_ids(options: &SessionOptions) -> Vec<&str> {
    options
        .models
        .iter()
        .map(|model| model.id.as_str())
        .collect()
}

fn effort_ids(options: &SessionOptions) -> Vec<&str> {
    options
        .efforts
        .iter()
        .map(|effort| effort.id.as_str())
        .collect()
}

fn set_model(bot: BotId, model: &str) -> BotsRequest {
    BotsRequest::SetModel {
        bot,
        model: model.to_owned(),
    }
}

fn set_effort(bot: BotId, effort: &str) -> BotsRequest {
    BotsRequest::SetEffort {
        bot,
        effort: effort.to_owned(),
    }
}

async fn next_report(events: &mut mango_client::Events<'_, Bots>, limit: Duration) -> BotEvent {
    tokio::time::timeout(limit, async {
        loop {
            let event = events
                .next()
                .await
                .expect("watch stream ended")
                .expect("watch event error");
            if matches!(event, BotEvent::Report { .. }) {
                return event;
            }
        }
    })
    .await
    .expect("timed out waiting for a report event")
}

#[tokio::test(flavor = "multi_thread")]
async fn models_and_efforts_come_from_the_agent_and_switch_live_and_across_fresh_sessions() {
    let host = Host::start();
    let bot = create(&host).await;

    let probed = session_options(&host, BotsRequest::SessionOptions(bot)).await;
    assert_eq!(
        model_ids(&probed),
        ["fake-small", "fake-large", "fake-plain"]
    );
    assert_eq!(probed.model.as_deref(), Some("fake-small"));
    assert_eq!(effort_ids(&probed), ["low", "medium", "high"]);
    assert_eq!(probed.effort.as_deref(), Some("medium"));

    let large = session_options(&host, set_model(bot, "fake-large")).await;
    assert_eq!(large.model.as_deref(), Some("fake-large"));
    assert_eq!(effort_ids(&large), ["low", "medium", "high", "max"]);
    let max = session_options(&host, set_effort(bot, "max")).await;
    assert_eq!(max.effort.as_deref(), Some("max"));
    assert_eq!(
        said(&host.turn(bot, "context").await),
        "model=\"fake-large\" effort=\"max\" system=\"append\" first=false"
    );

    let plain = session_options(&host, set_model(bot, "fake-plain")).await;
    assert_eq!(plain.model.as_deref(), Some("fake-plain"));
    assert!(plain.efforts.is_empty(), "{plain:?}");
    assert_eq!(plain.effort, None);
    assert_eq!(
        session_options(&host, BotsRequest::SessionOptions(bot)).await,
        plain
    );
    assert!(said(&host.turn(bot, "context").await).starts_with("model=\"fake-plain\""));

    let back = session_options(&host, set_model(bot, "fake-large")).await;
    assert_eq!(effort_ids(&back), ["low", "medium", "high", "max"]);
    assert_eq!(back.effort.as_deref(), Some("max"));

    assert!(matches!(
        host.request(BotsRequest::Clear(bot)).await,
        BotsResponse::Accepted
    ));
    assert_eq!(
        said(&host.turn(bot, "context").await),
        "model=\"fake-large\" effort=\"max\" system=\"append\" first=true"
    );
    let BotsResponse::Bots(listed) = host.request(BotsRequest::List).await else {
        panic!("no bots");
    };
    assert_eq!(listed[0].bot.spec.model.as_deref(), Some("fake-large"));
    assert_eq!(listed[0].bot.spec.effort.as_deref(), Some("max"));

    assert!(matches!(
        host.request(set_model(bot, "not-offered")).await,
        BotsResponse::Error(BotsError::Refused(_))
    ));
    let mut renamed = spec();
    renamed.name = "Renamed".to_owned();
    let BotsResponse::Bot(edited) = host
        .request(BotsRequest::Update { bot, spec: renamed })
        .await
    else {
        panic!("update failed");
    };
    assert_eq!(edited.spec.model.as_deref(), Some("fake-large"));
    assert_eq!(edited.spec.effort.as_deref(), Some("max"));
    assert_eq!(
        said(&host.turn(bot, "context").await),
        "model=\"fake-large\" effort=\"max\" system=\"append\" first=true"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_model_list_agent_switches_with_set_model_and_its_effort_updates_follow() {
    let host = Host::with_providers(&format!(
        "{}\n[provider.env]\nFAKE_ACP_MODEL_LIST = \"1\"\n",
        fake_provider()
    ));
    let bot = create(&host).await;
    assert_eq!(said(&host.turn(bot, "echo hi").await), "echo: hi");

    let live = session_options(&host, BotsRequest::SessionOptions(bot)).await;
    assert_eq!(model_ids(&live), ["fake-small", "fake-large", "fake-plain"]);
    assert_eq!(live.model.as_deref(), Some("fake-small"));

    let plain = session_options(&host, set_model(bot, "fake-plain")).await;
    assert_eq!(plain.model.as_deref(), Some("fake-plain"));
    assert!(plain.efforts.is_empty(), "{plain:?}");

    let large = session_options(&host, set_model(bot, "fake-large")).await;
    assert_eq!(effort_ids(&large), ["low", "medium", "high", "max"]);
    assert!(said(&host.turn(bot, "context").await).starts_with("model=\"fake-large\""));
}

async fn create(host: &Host) -> BotId {
    match host.request(BotsRequest::Create(spec())).await {
        BotsResponse::Bot(bot) => bot.id,
        other => panic!("create answered {other:?}"),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bot_replies_prompts_an_agent_and_is_held_to_its_tools() {
    let host = Host::start();

    let BotsResponse::Providers(providers) = host.request(BotsRequest::Providers).await else {
        panic!("no providers");
    };
    let fake = providers
        .iter()
        .find(|provider| provider.id == "fake")
        .unwrap();
    assert_eq!(fake.status, ProviderStatus::Ready);
    let mut ids: Vec<&str> = providers
        .iter()
        .map(|provider| provider.id.as_str())
        .collect();
    ids.sort_unstable();
    assert_eq!(ids, ["antigravity", "claude", "codex", "fake", "opencode"]);
    assert!(
        providers
            .iter()
            .all(|provider| provider.status != ProviderStatus::TurnedOff),
        "{providers:?}"
    );

    let BotsResponse::Bot(created) = host
        .request(BotsRequest::Create(spec_with_effort(Some("high"))))
        .await
    else {
        panic!("create failed");
    };
    let bot = created.id;
    let first = host.turn(bot, "context").await;
    assert_eq!(
        said(&first),
        "model=\"fake-small\" effort=\"high\" system=\"append\" first=false"
    );
    assert_eq!(first.last(), Some(&BotEvent::Finished));
    let echoed = host.turn(bot, "echo hello there").await;
    assert_eq!(said(&echoed), "echo: hello there");

    let BotsResponse::History {
        messages: history,
        replying: None,
        ..
    } = host.request(BotsRequest::History(bot)).await
    else {
        panic!("no history");
    };
    assert_eq!(history.len(), 4);
    assert_eq!(history[2].role, Role::User);
    assert_eq!(
        history[3].parts,
        vec![Part::Text("echo: hello there".to_owned())]
    );

    let agent = host.reporting_worker(bot).await;
    let prompted = host
        .turn(
            bot,
            &format!(
                "tool prompt_agent {{\"agent\":{},\"text\":\"hello agent\"}}",
                agent.0
            ),
        )
        .await;
    assert!(matches!(
        &prompted[0],
        BotEvent::ToolStarted { action: Action::Prompt { agent: prompted, text }, .. }
            if *prompted == agent && text == "hello agent"
    ));
    assert!(matches!(
        &prompted[1],
        BotEvent::ToolEnded {
            outcome: Outcome::Text(_),
            ..
        }
    ));
    host.wait_for_line(agent, "^[[200~hello agent");

    let remembered = host
        .turn(bot, "tool remember {\"text\":\"likes tea\"}")
        .await;
    assert!(said(&remembered).contains("remembered as 1"));
    assert_eq!(
        host.request(BotsRequest::Memory(bot)).await,
        BotsResponse::Memory(vec!["likes tea".to_owned()])
    );

    let local = host
        .turn(
            bot,
            "tool browser_open {\"url\":\"http://127.0.0.1:6080/\"}",
        )
        .await;
    assert!(matches!(
        &local[1],
        BotEvent::ToolEnded { outcome: Outcome::Failed(reason), .. }
            if reason.contains("cannot be opened")
    ));

    assert_eq!(
        said(&host.turn(bot, "permission").await),
        "permission: \"cancelled\""
    );
    assert_eq!(
        said(&host.turn(bot, "mango-permission").await),
        "mango-permission: \"selected\"/\"allow_once\" \"selected\"/\"allow\""
    );
    assert_eq!(said(&host.turn(bot, "fs").await), "fs: -32601");
    let env = said(&host.turn(bot, "env").await);
    assert!(!env.contains(CANARY), "{env}");
    assert!(!env.contains("MANGO_BOT_KEY"), "{env}");
    assert!(!env.contains("MANGO_SOCK"), "{env}");

    let forged = host
        .request(BotsRequest::Act {
            key: "0".repeat(64),
            action: Action::Agents,
        })
        .await;
    assert!(matches!(forged, BotsResponse::Error(BotsError::Refused(_))));

    let updated = host
        .request(BotsRequest::Update { bot, spec: spec() })
        .await;
    assert!(matches!(updated, BotsResponse::Bot(_)), "{updated:?}");
    assert_eq!(
        said(&host.turn(bot, "context").await),
        "model=\"fake-small\" effort=\"high\" system=\"append\" first=true"
    );

    host.mango(&["session", "close", &agent.0.to_string()]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bot_agent_has_full_access_to_the_vault() {
    let host = Host::start();
    let bot = create(&host).await;
    let entry = mango_vault::Entry {
        name: "shared-token".to_owned(),
        user: "owner".to_owned(),
        password: mango_vault::Password::new("vault-value".to_owned()),
        note: String::new(),
    };
    let stored = host
        .client()
        .await
        .request::<mango_vault::Vault>(mango_vault::VaultRequest::Add(entry))
        .await
        .unwrap();
    assert_eq!(stored, mango_vault::VaultResponse::Stored);

    let listed = said(&host.turn(bot, "mango secret ls").await);
    assert_eq!(listed, "mango: exit status: 0 ");

    let run = said(
        &host
            .turn(bot, "mango secret run --env TOKEN=shared-token -- true")
            .await,
    );
    assert_eq!(run, "mango: exit status: 0 ");

    let filled = said(&host.turn(bot, "mango secret fill shared-token").await);
    assert!(!filled.contains(BOT_TOOLS_ONLY), "{filled}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bot_agent_reaches_mango_only_through_its_own_tools() {
    let host = Host::start();
    let bot = create(&host).await;
    let other = create(&host).await;
    for command in [
        "session ls",
        "session new --name escaped -- true",
        "spawn-agent --name escaped --program true",
        "send 1 hello",
    ] {
        let reply = said(&host.turn(bot, &format!("mango {command}")).await);
        assert!(reply.contains(BOT_TOOLS_ONLY), "{command}: {reply}");
    }
    let agents = said(&host.turn(bot, "tool agents {}").await);
    assert!(!agents.contains("isError\":true"), "{agents}");

    let other_key = said(&host.turn(other, "key").await);
    let borrowed = said(
        &host
            .turn(bot, &format!("tool-as {other_key} agents {{}}"))
            .await,
    );
    assert!(borrowed.contains(BOT_TOOLS_ONLY), "{borrowed}");

    let later = host
        .dir
        .join(format!("state/mango/bots/workspace/{}/later.err", bot.0));
    host.turn(bot, "mango-later session new --name escaped-later -- true")
        .await;
    let refused = first_line(&later);
    assert!(refused.contains(BOT_TOOLS_ONLY), "{refused}");

    let script = format!(
        "{{ printf '%s\\n' '{{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{{\"protocolVersion\":\"2025-06-18\"}}}}' \
         '{{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{{\"name\":\"agents\",\"arguments\":{{}}}}}}'; sleep 2; }} \
         | MANGO_BOT_KEY={other_key} {MANGO} bot-tools > tools.out 2>&1; echo tools-done; exec cat"
    );
    let cwd = host.dir.to_string_lossy().into_owned();
    let session = host.session(&[
        "--name", "borrower", "--cwd", &cwd, "--", "sh", "-c", &script,
    ]);
    host.wait_for_line(session, "tools-done");
    let output = std::fs::read_to_string(host.dir.join("tools.out")).unwrap();
    host.mango(&["session", "close", &session.0.to_string()]);
    assert!(
        output.contains("only the owner may manage or talk to bots"),
        "{output}"
    );

    let sessions = host.mango(&["session", "ls"]);
    assert!(!sessions.contains("escaped"), "{sessions}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_process_that_outlives_its_bot_agent_is_refused() {
    let host = Host::start();
    let bot = create(&host).await;
    host.turn(bot, "mango-later session new --name escaped-after -- true")
        .await;
    host.turn(bot, "exit").await;
    let later = host
        .dir
        .join(format!("state/mango/bots/workspace/{}/later.err", bot.0));
    let refused = first_line(&later);
    assert!(refused.contains("outlived the agent of bot"), "{refused}");
    let sessions = host.mango(&["session", "ls"]);
    assert!(!sessions.contains("escaped"), "{sessions}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bot_and_its_memory_survive_a_daemon_restart() {
    let mut host = Host::start();
    let bot = create(&host).await;
    let remembered = host
        .turn(bot, "tool remember {\"text\":\"likes tea\"}")
        .await;
    assert!(said(&remembered).contains("remembered as 1"));

    host.restart();

    let BotsResponse::Bots(bots) = host.request(BotsRequest::List).await else {
        panic!("no bots");
    };
    assert_eq!(
        bots.iter().map(|listed| listed.bot.id).collect::<Vec<_>>(),
        [bot]
    );
    assert_eq!(
        host.request(BotsRequest::Memory(bot)).await,
        BotsResponse::Memory(vec!["likes tea".to_owned()])
    );
    assert_eq!(
        said(&host.turn(bot, "context").await),
        "model=\"fake-small\" effort=\"medium\" system=\"append\" first=true"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn stop_ends_a_reply_and_delete_removes_the_bot() {
    let host = Host::start();
    let bot = create(&host).await;

    let stopped = host
        .turn_with(bot, "hang", |event| {
            let stop = matches!(event, BotEvent::Text(text) if text == "hanging");
            let host = &host;
            async move {
                if stop {
                    assert!(host.replying(bot).await);
                    host.request(BotsRequest::Stop(bot)).await;
                }
            }
        })
        .await;
    assert_eq!(stopped.last(), Some(&BotEvent::Finished));
    let mut replying = true;
    for _ in 0..WAIT_STEPS {
        replying = host.replying(bot).await;
        if !replying {
            break;
        }
        tokio::time::sleep(WAIT_STEP).await;
    }
    assert!(!replying);
    assert_eq!(said(&host.turn(bot, "echo again").await), "echo: again");

    let workspace = host
        .dir
        .join(format!("state/mango/bots/workspace/{}", bot.0));
    assert!(workspace.is_dir());
    assert_eq!(
        host.request(BotsRequest::Delete(bot)).await,
        BotsResponse::Accepted
    );
    assert!(!workspace.exists());
    assert_eq!(
        host.request(BotsRequest::History(bot)).await,
        BotsResponse::Error(BotsError::NotFound(bot))
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn the_voice_bridge_drives_a_real_agent_chat_through_the_bots_service() {
    use mango_voice::{Agents, DaemonAgents, Line};

    let host = Host::start();
    let bot = create(&host).await;
    let agents = DaemonAgents::new(host.dir.join("mango.sock"));

    let profile = agents.profile(bot).await.unwrap();
    assert_eq!(profile.name, "Pip");
    assert_eq!(profile.soul, "cheerful");
    assert!(profile.recent.is_empty());
    assert!(agents.profile(BotId(bot.0 + 1000)).await.is_err());

    let mut replies = agents.replies(bot).await.unwrap();
    agents
        .send(bot, "echo from voice".to_owned())
        .await
        .unwrap();
    let reply = tokio::time::timeout(Duration::from_secs(10), replies.recv())
        .await
        .expect("the agent reply never reached the voice bridge")
        .unwrap();
    assert_eq!(reply, "echo: from voice");
    assert_eq!(
        agents.recent(bot, 5).await.unwrap(),
        [
            Line {
                from: "owner".to_owned(),
                text: "echo from voice".to_owned(),
            },
            Line {
                from: "agent".to_owned(),
                text: "echo: from voice".to_owned(),
            },
        ]
    );
    assert!(!agents.status(bot).await.unwrap().replying);

    agents.send(bot, "hang".to_owned()).await.unwrap();
    let mut replying = false;
    for _ in 0..WAIT_STEPS {
        replying = agents.status(bot).await.unwrap().replying;
        if replying {
            break;
        }
        tokio::time::sleep(WAIT_STEP).await;
    }
    assert!(replying);
    agents.stop(bot).await.unwrap();
    for _ in 0..WAIT_STEPS {
        replying = agents.status(bot).await.unwrap().replying;
        if !replying {
            break;
        }
        tokio::time::sleep(WAIT_STEP).await;
    }
    assert!(!replying);
}

struct VoiceIdentity;

impl mango_transport::IdentitySource for VoiceIdentity {
    async fn local(&self) -> Result<mango_transport::LocalNode, mango_transport::IdentityError> {
        Ok(mango_transport::LocalNode {
            user: mango_transport::UserId(1001),
            ipv4: std::net::Ipv4Addr::LOCALHOST,
        })
    }

    async fn whois(
        &self,
        _peer: std::net::SocketAddr,
    ) -> Result<Option<mango_transport::UserId>, mango_transport::IdentityError> {
        Ok(None)
    }
}

struct VoiceOwner;

impl mango_daemon::Callers for VoiceOwner {
    fn examine(&self, _pid: u32) -> mango_daemon::Evidence {
        mango_daemon::Evidence::None
    }

    fn session_with_key(&self, _key: &SessionKey) -> Option<SessionId> {
        None
    }
}

async fn gemini_frame(
    socket: &mut tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>,
) -> serde_json::Value {
    use futures_util::StreamExt;
    use tokio_tungstenite::tungstenite::Message;

    loop {
        let message = tokio::time::timeout(Duration::from_secs(10), socket.next())
            .await
            .expect("no frame from the voice service")
            .unwrap()
            .unwrap();
        if let Message::Text(text) = message {
            return serde_json::from_str(&text).unwrap();
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_spoken_request_enters_the_real_chat_and_the_reply_comes_back_as_an_agent_update() {
    use futures_util::SinkExt;
    use mango_protocol::voice::{GEMINI_KEY_ENTRY, Voice, VoiceRequest, VoiceResponse};
    use mango_vault::{Entry, Password, Vault, VaultRequest, VaultResponse};
    use mango_voice::{DaemonAgents, Pauses, VoiceConfig, VoiceService};
    use serde_json::json;
    use tokio_tungstenite::tungstenite::Message;

    let host = Host::start();
    let bot = create(&host).await;
    let daemon_socket = host.dir.join("mango.sock");
    assert_eq!(
        host.client()
            .await
            .request::<Vault>(VaultRequest::Add(Entry {
                name: GEMINI_KEY_ENTRY.to_owned(),
                user: String::new(),
                password: Password::new("AIza-test".to_owned()),
                note: String::new(),
            }))
            .await
            .unwrap(),
        VaultResponse::Stored
    );

    let gemini = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
        .await
        .unwrap();
    let endpoint = format!("ws://{}/live", gemini.local_addr().unwrap());
    let voice_socket = host.dir.join("voice.sock");
    let services = mango_daemon::Services::new()
        .with(VoiceService::with_pauses(
            VoiceConfig {
                state_dir: host.dir.join("voice-state"),
                vault_dir: host.dir.join("state/mango/vault"),
                endpoint,
                idle_timeout: Duration::from_secs(60),
            },
            std::sync::Arc::new(DaemonAgents::new(daemon_socket.clone())),
            Pauses {
                settle: Duration::from_secs(30),
                fallback: Duration::from_secs(30),
            },
        ))
        .unwrap()
        .identify_with(VoiceOwner);
    let (shutdown, stopped) = tokio::sync::oneshot::channel::<()>();
    tokio::spawn(mango_daemon::serve_until(
        mango_daemon::DaemonConfig {
            socket: voice_socket.clone(),
            quic_port: None,
        },
        VoiceIdentity,
        services,
        async {
            stopped.await.ok();
        },
    ));
    for _ in 0..WAIT_STEPS {
        if voice_socket.exists() {
            break;
        }
        tokio::time::sleep(WAIT_STEP).await;
    }

    let mut caller = Client::connect_unix(&voice_socket).await.unwrap();
    let (response, _events) = caller
        .request_stream::<Voice>(VoiceRequest::Start { bot })
        .await
        .unwrap();
    assert!(
        matches!(response, VoiceResponse::Started(_)),
        "{response:?}"
    );
    let (stream, _) = tokio::time::timeout(Duration::from_secs(10), gemini.accept())
        .await
        .unwrap()
        .unwrap();
    let mut live = tokio_tungstenite::accept_async(stream).await.unwrap();
    let setup = gemini_frame(&mut live).await;
    assert!(
        !setup["setup"]["tools"][0]["functionDeclarations"]
            .to_string()
            .contains("send_to_agent")
    );
    live.send(Message::text(json!({"setupComplete": {}}).to_string()))
        .await
        .unwrap();
    live.send(Message::text(
        json!({"serverContent": {
            "inputTranscription": {"text": "echo from"},
            "outputTranscription": {"text": "Passing that on."}
        }})
        .to_string(),
    ))
    .await
    .unwrap();
    live.send(Message::text(
        json!({"serverContent": {"inputTranscription": {"text": " voice"}, "turnComplete": true}})
            .to_string(),
    ))
    .await
    .unwrap();

    let update = gemini_frame(&mut live).await;
    let text = update["clientContent"]["turns"][0]["parts"][0]["text"]
        .as_str()
        .unwrap();
    assert!(
        text.starts_with("[Chat reply] This is the answer you just wrote in your chat:"),
        "{text}"
    );
    assert!(text.contains("echo: from voice"), "{text}");

    let BotsResponse::History { messages, .. } = host.request(BotsRequest::History(bot)).await
    else {
        panic!("no history");
    };
    let spoken: Vec<(Role, String)> = messages
        .iter()
        .map(|message| {
            let text = message
                .parts
                .iter()
                .filter_map(|part| match part {
                    Part::Text(text) => Some(text.as_str()),
                    _ => None,
                })
                .collect::<String>();
            (message.role.clone(), text)
        })
        .collect();
    assert_eq!(
        spoken,
        [
            (Role::User, "echo from voice".to_owned()),
            (Role::Bot, "echo: from voice".to_owned()),
        ]
    );

    drop(shutdown);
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
async fn a_bot_builds_and_updates_a_mango_app_with_its_tools() {
    let host = Host::start();
    let bot = create(&host).await;
    let created = said(
        &host
            .turn(
                bot,
                "tool app_create {\"slug\":\"tea-timer\",\"name\":\"Tea timer\",\"icon\":\"🍵\",\"html\":\"<h1>Tea</h1>\"}",
            )
            .await,
    );
    assert!(
        created.contains("\\\"slug\\\":\\\"tea-timer\\\""),
        "{created}"
    );
    let updated = said(
        &host
            .turn(
                bot,
                "tool app_update {\"slug\":\"tea-timer\",\"files\":[{\"path\":\"app.js\",\"content\":\"1\"}]}",
            )
            .await,
    );
    assert!(updated.contains("\\\"file_count\\\":2"), "{updated}");
    let dist = host.dir.join("tea-dist");
    std::fs::create_dir_all(dist.join("assets")).unwrap();
    std::fs::write(dist.join("index.html"), "<h1>Built</h1>").unwrap();
    let font: Vec<u8> = (0..=255).collect();
    std::fs::write(dist.join("assets/tea.woff2"), &font).unwrap();
    let published = said(
        &host
            .turn(
                bot,
                &format!(
                    "tool app_update {{\"slug\":\"tea-timer\",\"source_dir\":\"{}\",\"replace_files\":true}}",
                    dist.display()
                ),
            )
            .await,
    );
    assert!(published.contains("\\\"file_count\\\":2"), "{published}");
    let mut client = host.client().await;
    let AppsResponse::File(served) = client
        .request::<Apps>(AppsRequest::File {
            slug: "tea-timer".to_owned(),
            path: "assets/tea.woff2".to_owned(),
        })
        .await
        .unwrap()
    else {
        panic!("expected the font");
    };
    assert_eq!(served.content, font);
    let AppsResponse::Apps(apps) = client.request::<Apps>(AppsRequest::List).await.unwrap() else {
        panic!("expected apps");
    };
    assert_eq!(apps.len(), 1);
    assert_eq!(apps[0].name, "Tea timer");
    assert_eq!(apps[0].created_by_bot, Some(bot));
    let fetched = said(
        &host
            .turn(bot, "tool app_get {\"slug\":\"tea-timer\"}")
            .await,
    );
    assert!(fetched.contains("<h1>Built</h1>"), "{fetched}");
    let deleted = said(
        &host
            .turn(bot, "tool app_delete {\"slug\":\"tea-timer\"}")
            .await,
    );
    assert!(deleted.contains("Deleted app tea-timer."), "{deleted}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bot_builds_a_home_screen_widget_and_shows_it_in_chat() {
    let host = Host::start();
    let bot = create(&host).await;
    let created = said(
        &host
            .turn(
                bot,
                r#"tool widget_create {"slug":"pickleball","spec":{"title":"Pickleball","supported_sizes":["small"],"state":{"home":4},"layout":{"type":"vstack","children":[{"type":"text","content":"{{state.home}}"},{"type":"button","label":"+1","action":{"type":"increment","path":"home"}}]}}}"#,
            )
            .await,
    );
    assert!(
        created.contains(r#"render_ui with kind widget and slug pickleball"#),
        "{created}"
    );
    let refused = said(
        &host
            .turn(
                bot,
                r#"tool widget_update {"slug":"pickleball","patch":{"url":"javascript:alert(1)"}}"#,
            )
            .await,
    );
    assert!(refused.contains("invalid url"), "{refused}");
    let data = said(
        &host
            .turn(
                bot,
                r#"tool widget_set_data {"slug":"pickleball","data":{"court":2}}"#,
            )
            .await,
    );
    assert!(data.contains(r#"\"revision\":2"#), "{data}");
    host.turn(
        bot,
        r#"tool render_ui {"kind":"widget","slug":"pickleball","size":"small"}"#,
    )
    .await;
    let BotsResponse::History { messages, .. } = host.request(BotsRequest::History(bot)).await
    else {
        panic!("expected history");
    };
    let shown = messages
        .iter()
        .flat_map(|message| &message.parts)
        .find_map(|part| match part {
            Part::Ui(UiComponent::Widget { slug, title, size }) => {
                Some((slug.clone(), title.clone(), *size))
            }
            _ => None,
        });
    assert_eq!(
        shown,
        Some((
            "pickleball".to_owned(),
            "Pickleball".to_owned(),
            Some(WidgetSize::Small)
        ))
    );
    let missing = said(
        &host
            .turn(bot, r#"tool render_ui {"kind":"widget","slug":"nope"}"#)
            .await,
    );
    assert!(missing.contains("no widget named"), "{missing}");
    let mut client = host.client().await;
    let WidgetsResponse::Widgets(widgets) = client
        .request::<Widgets>(WidgetsRequest::List)
        .await
        .unwrap()
    else {
        panic!("expected widgets");
    };
    assert_eq!(widgets.len(), 1);
    assert_eq!(widgets[0].created_by_bot, Some(bot));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bot_saves_and_renders_a_custom_ui_component_with_its_tools() {
    let host = Host::start();
    let bot = create(&host).await;
    let saved = said(
        &host
            .turn(
                bot,
                r#"tool ui_component_save {"slug":"deploy-status","name":"Deploy status","props":[{"name":"service","kind":"text","required":true}],"template":{"type":"card","title":"{{service}}","children":[{"type":"badge","text":"live","tone":"success"}]},"sample_data":{"service":"api"}}"#,
            )
            .await,
    );
    assert!(saved.contains(r#"\"saved\":\"deploy-status\""#), "{saved}");
    let listed = said(&host.turn(bot, "tool ui_component_list {}").await);
    assert!(listed.contains(r#"\"editable\":true"#), "{listed}");
    host.turn(
        bot,
        r#"tool render_ui {"kind":"custom","component":"deploy-status","data":{"service":"api"}}"#,
    )
    .await;
    let BotsResponse::History { messages, .. } = host.request(BotsRequest::History(bot)).await
    else {
        panic!("expected history");
    };
    let shown = messages
        .iter()
        .flat_map(|message| &message.parts)
        .find_map(|part| match part {
            Part::Ui(UiComponent::Custom { name, data, .. }) => Some((name.clone(), data.clone())),
            _ => None,
        });
    assert_eq!(
        shown,
        Some((
            "Deploy status".to_owned(),
            r#"{"service":"api"}"#.to_owned()
        ))
    );
    let BotsResponse::CustomComponents(components) =
        host.request(BotsRequest::ListCustomComponents).await
    else {
        panic!("expected custom components");
    };
    assert_eq!(components[0].created_by_bot, Some(bot));
}

#[tokio::test(flavor = "multi_thread")]
async fn bot_tools_are_a_closed_set_and_act_only_on_own_reporting_workers() {
    let host = Host::start();
    let bot = create(&host).await;
    assert_eq!(
        said(&host.turn(bot, "list-tools").await),
        "agents,create_agent,prompt_agent,read_agent,wait_agent,close_agent,rename_agent,agent_prompt,send_keys,render_ui,ui_component_list,ui_component_get,ui_component_save,ui_component_delete,publish_image,remember,forget,browser_open,browser_snapshot,browser_act,browser_flow,browser_fetch,browser_network,browser_page_tools,screenshot,web_search,web_fetch,computer,bots,message_bot,groups,message_group,manage_bot,manage_folder,manage_group,knowledge_for,knowledge_search,knowledge_get,knowledge_save,schedule_list,schedule_create,schedule_update,schedule_delete,schedule_run,app_list,app_get,app_create,app_update,app_backend_call,app_backend_restart,app_delete,widget_list,widget_get,widget_create,widget_update,widget_set_data,widget_delete,design_list_journeys,design_get_journey,design_create_journey,design_update_journey,design_delete_journey,design_list_comments,design_reply_comment,design_resolve_comment"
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
            .turn(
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
            .turn(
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
    let listed = said(&host.turn(bot, "tool agents {}").await);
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
        .turn(
            bot,
            &format!(
                "tool prompt_agent {{\"agent\":{},\"text\":\"hello recognized\"}}",
                recognized.0
            ),
        )
        .await;
    assert_eq!(failed_tool(&prompted), None, "{prompted:?}");
    host.wait_for_text(recognized, "got:hello recognized");

    assert!(matches!(
        host.request(BotsRequest::Update { bot, spec: spec() })
            .await,
        BotsResponse::Bot(_)
    ));
    let low = session_options(&host, set_effort(bot, "low")).await;
    assert_eq!(low.effort.as_deref(), Some("low"));
    assert_eq!(
        said(&host.turn(bot, "context").await),
        "model=\"fake-small\" effort=\"low\" system=\"append\" first=true"
    );

    let demo = host.turn(bot, &format!("demo {}", agent.0)).await;
    assert!(
        demo.iter()
            .any(|event| matches!(event, BotEvent::Reasoning(_)))
    );
    assert!(demo.iter().any(|event| matches!(
        event,
        BotEvent::Ui(UiComponent::Callout { title, .. }) if title == "Test plan"
    )));
    assert_eq!(failed_tool(&demo), None, "{demo:?}");
    host.wait_for_line(agent, "^[[200~Run the test suite and report what fails.");

    let read = said(
        &host
            .turn(
                bot,
                &format!("tool read_agent {{\"agent\":{},\"lines\":5}}", agent.0),
            )
            .await,
    );
    assert!(read.contains("Run the test suite"), "{read}");
    let waited = said(
        &host
            .turn(
                bot,
                &format!("tool wait_agent {{\"agent\":{},\"seconds\":30}}", agent.0),
            )
            .await,
    );
    assert!(waited.contains("quiet"), "{waited}");

    let BotsResponse::History { messages, .. } = host.request(BotsRequest::History(bot)).await
    else {
        panic!("no history");
    };
    assert!(
        messages
            .iter()
            .any(|message| message.parts.iter().any(|part| matches!(
                part,
                Part::Ui(UiComponent::Callout {
                    tone: Tone::Info,
                    ..
                })
            )))
    );

    host.mango(&["session", "close", &plain.0.to_string()]);
    host.mango(&["session", "close", &claims.0.to_string()]);
    host.mango(&["session", "close", &owned_by_owner.0.to_string()]);
    host.mango(&["session", "close", &agent.0.to_string()]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_running_reply_is_exclusive_visible_and_its_key_ends_with_it() {
    let host = Host::start();
    let bot = create(&host).await;
    let key = said(&host.turn(bot, "key").await);
    assert_eq!(key.len(), 64);
    let late = host
        .request(BotsRequest::Act {
            key,
            action: Action::Agents,
        })
        .await;
    assert!(
        matches!(&late, BotsResponse::Error(BotsError::Refused(reason)) if reason.contains("no reply")),
        "{late:?}"
    );

    let stopped = host
        .turn_with(bot, "hang", |event| {
            let hanging = matches!(event, BotEvent::Text(text) if text == "hanging");
            let host = &host;
            async move {
                if !hanging {
                    return;
                }
                let again = BotsRequest::Send {
                    bot,
                    text: "again".to_owned(),
                    images: Vec::new(),
                    videos: Vec::new(),
                    files: Vec::new(),
                    reply_to: None,
                };
                assert_eq!(
                    host.request(again).await,
                    BotsResponse::Error(BotsError::Busy(bot))
                );
                let BotsResponse::History { replying, .. } =
                    host.request(BotsRequest::History(bot)).await
                else {
                    panic!("no history");
                };
                assert_eq!(replying, Some(vec![Part::Text("hanging".to_owned())]));
                host.request(BotsRequest::Stop(bot)).await;
            }
        })
        .await;
    assert_eq!(stopped.last(), Some(&BotEvent::Finished));

    let plain = host.worker(bot, "plain", &["cat"]).await;
    let waited = host
        .turn_with(
            bot,
            &format!("tool wait_agent {{\"agent\":{},\"seconds\":300}}", plain.0),
            |event| {
                let started = matches!(event, BotEvent::ToolStarted { .. });
                let host = &host;
                async move {
                    if started {
                        host.request(BotsRequest::Stop(bot)).await;
                    }
                }
            },
        )
        .await;
    assert_eq!(failed_tool(&waited), Some("stopped by the owner"));
    host.mango(&["session", "close", &plain.0.to_string()]);
}

#[tokio::test(flavor = "multi_thread")]
async fn agent_failures_are_reported_and_the_next_message_starts_over() {
    let providers = format!(
        "{}\n[[provider]]\nid = \"missing\"\nlabel = \"Missing\"\ncommand = \"/nonexistent/agent\"\ninstall = \"get-agent --now\"\nrestricted = true\n\n[[provider]]\nid = \"vaulted\"\nlabel = \"Vaulted\"\ncommand = \"{}\"\nrestricted = true\n\n[provider.vault_env]\nFAKE_TOKEN = \"no-such-entry\"\n",
        fake_provider(),
        fake_agent().display()
    );
    let host = Host::with_providers(&providers);
    let BotsResponse::Providers(listed) = host.request(BotsRequest::Providers).await else {
        panic!("no providers");
    };
    let reason = |id: &str| {
        listed
            .iter()
            .find(|provider| provider.id == id)
            .map(|provider| provider.status.clone())
    };
    assert_eq!(
        reason("missing"),
        Some(ProviderStatus::NotFound {
            command: "/nonexistent/agent".to_owned(),
            install: Some("get-agent --now".to_owned()),
        })
    );
    assert_eq!(
        reason("vaulted"),
        Some(ProviderStatus::NeedsVaultEntry {
            entry: "no-such-entry".to_owned()
        })
    );

    let bot = create(&host).await;
    let exited = host.turn(bot, "exit").await;
    assert!(
        matches!(exited.last(), Some(BotEvent::Failed(reason)) if reason.contains("stopped")),
        "{exited:?}"
    );
    assert_eq!(said(&host.turn(bot, "echo back").await), "echo: back");
    let garbled = host.turn(bot, "garbage").await;
    assert_eq!(said(&garbled), "still here");
    assert_eq!(garbled.last(), Some(&BotEvent::Finished));
    let refused = host.turn(bot, "refuse").await;
    assert!(
        matches!(refused.last(), Some(BotEvent::Failed(reason)) if reason.contains("overloaded")),
        "{refused:?}"
    );
    assert_eq!(said(&host.turn(bot, "echo again").await), "echo: again");

    let BotsResponse::History { messages, .. } = host.request(BotsRequest::History(bot)).await
    else {
        panic!("no history");
    };
    assert!(
        matches!(
            &messages[1].parts[..],
            [Part::Text(said), Part::Text(failure)] if said == "leaving" && failure.contains("[the agent stopped")
        ),
        "{:?}",
        messages[1]
    );

    let mut missing = spec();
    missing.provider = "missing".to_owned();
    let BotsResponse::Bot(missing) = host.request(BotsRequest::Create(missing)).await else {
        panic!("create failed");
    };
    let failed = host.turn(missing.id, "echo hi").await;
    assert!(
        matches!(failed.last(), Some(BotEvent::Failed(reason)) if reason.contains("is not on the login shell PATH")),
        "{failed:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_provider_found_only_on_the_login_path_starts_with_the_login_environment() {
    let profile = "export PATH=\"$HOME/login-bin:$PATH\"\nexport LOGIN_SECRET=from-profile\n";
    let host = Host::with_login(
        "[[provider]]\nid = \"login\"\nlabel = \"Login\"\ncommand = \"login-only-acp\"\nrestricted = true\n",
        profile,
    );
    let bin = host.dir.join("home/login-bin");
    std::fs::create_dir(&bin).unwrap();
    executable(
        &bin.join("login-only-runtime"),
        &format!("#!/bin/sh\nexec {}\n", fake_agent().display()),
    );
    executable(
        &bin.join("login-only-acp"),
        "#!/usr/bin/env login-only-runtime\n",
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
    let env = said(&host.turn(bot.id, "env").await);
    assert!(env.contains("PATH"), "{env}");
    assert!(!env.contains("LOGIN_SECRET"), "{env}");
}

#[tokio::test(flavor = "multi_thread")]
async fn check_again_finds_a_program_on_a_new_login_path_directory() {
    let host = Host::with_login(
        "[[provider]]\nid = \"late\"\nlabel = \"Late\"\ncommand = \"late-acp\"\ninstall = \"get-late\"\nrestricted = true\n",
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
            command: "late-acp".to_owned(),
            install: Some("get-late".to_owned()),
        })
    );

    let bin = host.dir.join("home/late-bin");
    std::fs::create_dir(&bin).unwrap();
    executable(
        &bin.join("late-acp"),
        &format!("#!/bin/sh\nexec {}\n", fake_agent().display()),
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
async fn a_signed_out_provider_names_its_login_and_check_again_sees_the_login() {
    let signed_in =
        std::env::temp_dir().join(format!("mango-bots-signed-in-{}", std::process::id()));
    let _ = std::fs::remove_file(&signed_in);
    let host = Host::with_providers(&format!(
        "{}\n[provider.env]\nFAKE_ACP_SIGNED_IN = \"{}\"\n",
        fake_provider(),
        signed_in.display()
    ));
    let status = |response: BotsResponse| match response {
        BotsResponse::Providers(listed) => listed
            .into_iter()
            .find(|provider| provider.id == "fake")
            .map(|provider| provider.status),
        other => panic!("no providers: {other:?}"),
    };
    let needs_login = Some(ProviderStatus::NeedsLogin(vec![Login {
        name: "Fake login".to_owned(),
        description: "Signs in with a code".to_owned(),
        command: vec![fake_agent().display().to_string(), "--login".to_owned()],
    }]));
    assert_eq!(
        status(host.request(BotsRequest::Providers).await),
        needs_login
    );
    let bot = create(&host).await;
    let refused = host.turn(bot, "echo hi").await;
    assert!(
        matches!(refused.last(), Some(BotEvent::Failed(reason)) if reason.contains("needs a login")),
        "{refused:?}"
    );

    std::fs::write(&signed_in, "").unwrap();
    assert_eq!(
        status(host.request(BotsRequest::CheckProviders).await),
        Some(ProviderStatus::Ready)
    );
    assert_eq!(said(&host.turn(bot, "echo hi").await), "echo: hi");

    std::fs::remove_file(&signed_in).unwrap();
    let signed_out = host.turn(bot, "echo again").await;
    assert!(
        matches!(signed_out.last(), Some(BotEvent::Failed(reason)) if reason.contains("needs a login")),
        "{signed_out:?}"
    );
    assert_eq!(
        status(host.request(BotsRequest::Providers).await),
        needs_login
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn only_the_owner_turns_a_provider_on_or_off() {
    let providers = format!(
        "# owner notes stay\n{}\n[[provider]]\nid = \"open\"\nlabel = \"Open\"\ncommand = \"{}\"\nrestricted = false\nenabled = false\n",
        fake_provider(),
        fake_agent().display()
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
    let bot = create(&host).await;
    let from_bot = said(
        &host
            .turn(bot, &format!("set-provider {} open", socket.display()))
            .await,
    );
    assert!(from_bot.contains(BOT_TOOLS_ONLY), "{from_bot}");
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
    assert_eq!(said(&host.turn(open.id, "echo hi").await), "echo: hi");

    let BotsResponse::Providers(listed) = host.request(set(false)).await else {
        panic!("not turned off");
    };
    assert_eq!(open_status(&listed), Some(ProviderStatus::TurnedOff));
    let off = host.turn(open.id, "echo again").await;
    assert!(
        matches!(off.last(), Some(BotEvent::Failed(reason)) if reason.contains("turned off")),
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
async fn optional_vault_env_and_fallback_login_command_work_together() {
    let providers = format!(
        "{}\n[[provider]]\nid = \"opt\"\nlabel = \"Optional\"\ncommand = \"{}\"\nrestricted = true\n\n[provider.optional_vault_env]\nFAKE_OPTIONAL_TOKEN = \"optional-token\"\n\n[[provider]]\nid = \"browser\"\nlabel = \"Browser\"\ncommand = \"browser-auth-acp\"\nlogin = [\"vibe\"]\nrestricted = false\nenabled = true\n",
        fake_provider(),
        fake_agent().display(),
    );
    let host = Host::with_login(&providers, "export PATH=\"$HOME/login-bin:$PATH\"\n");
    let bin = host.dir.join("home/login-bin");
    std::fs::create_dir(&bin).unwrap();
    executable(
        &bin.join("browser-auth-acp"),
        "#!/bin/sh\nwhile IFS= read -r line; do\n  id=$(printf '%s' \"$line\" | sed -n 's/.*\"id\":\\([0-9][0-9]*\\).*/\\1/p')\n  case \"$line\" in\n    *'\"initialize\"'*)\n      printf '{\"jsonrpc\":\"2.0\",\"id\":%s,\"result\":{\"protocolVersion\":1,\"agentCapabilities\":{\"auth\":{\"status\":{}}},\"authMethods\":[{\"id\":\"browser-auth\",\"name\":\"Browser Auth\",\"description\":\"Sign in with Mistral\"}]}}\\n' \"$id\"\n      ;;\n    *'\"auth/status\"'*)\n      printf '{\"jsonrpc\":\"2.0\",\"id\":%s,\"result\":{\"state\":\"unauthenticated\"}}\\n' \"$id\"\n      ;;\n  esac\ndone\n",
    );

    let BotsResponse::Providers(listed) = host.request(BotsRequest::Providers).await else {
        panic!("no providers");
    };
    let status_of = |id: &str| {
        listed
            .iter()
            .find(|provider| provider.id == id)
            .map(|provider| provider.status.clone())
    };
    assert_eq!(status_of("opt"), Some(ProviderStatus::Ready));
    assert_eq!(
        status_of("browser"),
        Some(ProviderStatus::NeedsLogin(vec![Login {
            name: "Browser Auth".to_owned(),
            description: "Sign in with Mistral".to_owned(),
            command: vec!["vibe".to_owned()],
        }]))
    );

    let mut opt_spec = spec();
    opt_spec.provider = "opt".to_owned();
    let BotsResponse::Bot(without_secret) =
        host.request(BotsRequest::Create(opt_spec.clone())).await
    else {
        panic!("create failed");
    };
    let env_without = said(&host.turn(without_secret.id, "env").await);
    assert!(
        !env_without.contains("FAKE_OPTIONAL_TOKEN"),
        "{env_without}"
    );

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
    let env_with = said(&host.turn(with_secret.id, "env").await);
    assert!(env_with.contains("FAKE_OPTIONAL_TOKEN"), "{env_with}");
}

#[tokio::test(flavor = "multi_thread")]
async fn dropped_client_stream_does_not_stop_turn_and_persists_full_reply() {
    let host = Host::start();
    let bot = create(&host).await;
    assert_eq!(
        host.request(BotsRequest::Subscribe(bot)).await,
        BotsResponse::Idle
    );
    assert_eq!(
        host.request(BotsRequest::Subscribe(BotId(999_999))).await,
        BotsResponse::Error(BotsError::NotFound(BotId(999_999)))
    );

    let gate = host.dir.join("background-drop.gate");
    {
        let mut initial = host.client().await;
        let (response, mut events) = initial
            .request_stream::<Bots>(BotsRequest::Send {
                bot,
                text: format!("background {}", gate.display()),
                images: Vec::new(),
                videos: Vec::new(),
                files: Vec::new(),
                reply_to: None,
            })
            .await
            .unwrap();
        assert_eq!(response, BotsResponse::Accepted);

        while let Some(event) = events.next().await {
            let event = event.unwrap();
            if matches!(&event, BotEvent::Text(text) if text == "midway ") {
                break;
            }
            assert!(
                !matches!(event, BotEvent::Finished | BotEvent::Failed(_)),
                "turn ended before midway: {event:?}"
            );
        }
    }

    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(host.replying(bot).await);

    std::fs::write(&gate, "go").unwrap();

    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    while host.replying(bot).await {
        assert!(
            tokio::time::Instant::now() < deadline,
            "background turn did not finish"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    let BotsResponse::History {
        messages, replying, ..
    } = host.request(BotsRequest::History(bot)).await
    else {
        panic!("no history");
    };
    assert_eq!(replying, None);
    let reply = messages.last().expect("bot reply persisted");
    assert_eq!(reply.role, Role::Bot);
    let text: String = reply
        .parts
        .iter()
        .filter_map(|part| match part {
            Part::Text(text) => Some(text.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(text, "starting midway done in background");
    let tool_count = reply
        .parts
        .iter()
        .filter(|part| {
            matches!(
                part,
                Part::Tool {
                    outcome: Some(Outcome::Text(_)),
                    ..
                }
            )
        })
        .count();
    assert_eq!(tool_count, 2);
    assert_eq!(
        host.request(BotsRequest::Memory(bot)).await,
        BotsResponse::Memory(vec!["step one".to_owned(), "step two".to_owned()])
    );
    assert_eq!(
        host.request(BotsRequest::Subscribe(bot)).await,
        BotsResponse::Idle
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn subscribe_mid_turn_replays_parts_and_streams_remaining_events() {
    let host = Host::start();
    let bot = create(&host).await;
    let gate = host.dir.join("background-subscribe.gate");

    {
        let mut initial = host.client().await;
        let (response, mut initial_events) = initial
            .request_stream::<Bots>(BotsRequest::Send {
                bot,
                text: format!("background {}", gate.display()),
                images: Vec::new(),
                videos: Vec::new(),
                files: Vec::new(),
                reply_to: None,
            })
            .await
            .unwrap();
        assert_eq!(response, BotsResponse::Accepted);

        while let Some(event) = initial_events.next().await {
            let event = event.unwrap();
            if matches!(&event, BotEvent::Text(text) if text == "midway ") {
                break;
            }
            assert!(
                !matches!(event, BotEvent::Finished | BotEvent::Failed(_)),
                "turn ended before midway: {event:?}"
            );
        }
    }

    let mut reconnected = host.client().await;
    let (sub_response, mut sub_events) = reconnected
        .request_stream::<Bots>(BotsRequest::Subscribe(bot))
        .await
        .unwrap();
    assert_eq!(sub_response, BotsResponse::Accepted);

    let mut seen = Vec::new();
    let mut released = false;
    while let Some(event) = sub_events.next().await {
        let event = event.unwrap();
        let is_midway = matches!(&event, BotEvent::Text(text) if text.contains("midway"));
        let last = matches!(event, BotEvent::Finished | BotEvent::Failed(_));
        seen.push(event);
        if is_midway && !released {
            released = true;
            std::fs::write(&gate, "go").unwrap();
        }
        if last {
            break;
        }
    }

    assert!(
        released,
        "reconnected subscriber did not receive replayed midway text: {seen:?}"
    );
    assert_eq!(seen.last(), Some(&BotEvent::Finished));
    assert_eq!(said(&seen), "starting midway done in background");
    let started_tools: Vec<&str> = seen
        .iter()
        .filter_map(|event| match event {
            BotEvent::ToolStarted {
                action: Action::Remember(text),
                ..
            } => Some(text.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(started_tools, vec!["step one", "step two"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn bot_delegation_leaves_bot_free_and_allows_critical_agent_reports_end_to_end() {
    let mut host = Host::start();
    let bot = create(&host).await;
    let other_bot = create(&host).await;

    let mut watch_client = host.client().await;
    let (watch_response, mut watch_events) = watch_client
        .request_stream::<Bots>(BotsRequest::Watch)
        .await
        .unwrap();
    assert_eq!(watch_response, BotsResponse::Accepted);

    let delegated = host.reporting_worker(bot).await;
    let bystander_script =
        format!("until {MANGO} status working; do sleep 0.05; done; echo ready; exec sleep 60");
    let bystander = host.session(&["--name", "bystander", "--", "sh", "-c", &bystander_script]);
    host.wait_for_line(bystander, "ready");

    let delegated_turn = host
        .turn(
            bot,
            &format!(
                "tool prompt_agent {{\"agent\":{},\"text\":\"Fix auth race and open PR\"}}",
                delegated.0
            ),
        )
        .await;
    assert_eq!(failed_tool(&delegated_turn), None, "{delegated_turn:?}");
    assert!(!host.replying(bot).await);
    host.wait_for_line(delegated, "^[[200~Fix auth race and open PR");
    let delivered = host.mango(&["read", &delegated.0.to_string(), "--last", "10"]);
    assert!(
        delivered.contains(&format!("mango report {} \"<message>\"", bot.0)),
        "{delivered}"
    );

    let outside = mango(&host.dir)
        .args(["report", &bot.0.to_string(), "outside session"])
        .output()
        .unwrap();
    assert_eq!(outside.status.code(), Some(2));

    let exit_line = |cmd: &str| {
        format!(
            "{cmd} > /tmp/mango-rep-$$.out 2>&1; code=$?; printf 'EXIT:%s:%s\\n' \"$code\" \"$(tr '\\n' ' ' < /tmp/mango-rep-$$.out)\"; rm -f /tmp/mango-rep-$$.out; exec sleep 60"
        )
    };
    let run_in_owner_child = |name: &str, cmd: &str| -> String {
        let child = host.session(&[
            "--parent",
            &bystander.0.to_string(),
            "--name",
            name,
            "--",
            "sh",
            "-c",
            &exit_line(cmd),
        ]);
        host.line_starting(child, "EXIT:")
    };
    let run_in_worker = async |name: &str, cmd: &str| -> (SessionId, String) {
        let worker = host.worker(bot, name, &["sh", "-c", &exit_line(cmd)]).await;
        (worker, host.line_starting(worker, "EXIT:"))
    };

    let unsolicited = run_in_owner_child(
        "unsolicited-child",
        &format!("{MANGO} report {} \"unsolicited update\"", bot.0),
    );
    assert!(
        unsolicited.starts_with("1:") && unsolicited.contains("is not a worker of bot"),
        "{unsolicited}"
    );

    let (_, wrong_bot) = run_in_worker(
        "wrong-bot-worker",
        &format!("{MANGO} report {} \"wrong bot\"", other_bot.0),
    )
    .await;
    assert!(
        wrong_bot.starts_with("1:") && wrong_bot.contains("is not a worker of bot"),
        "{wrong_bot}"
    );

    let (_, empty_msg) = run_in_worker(
        "empty-msg-worker",
        &format!("{MANGO} report {} \"   \"", bot.0),
    )
    .await;
    assert!(
        empty_msg.starts_with("1:") && empty_msg.contains("empty"),
        "{empty_msg}"
    );

    let (_, nested) = run_in_worker(
        "nesting-worker",
        &format!("{MANGO} session new --name nested -- cat"),
    )
    .await;
    assert!(
        !nested.starts_with("0:") && nested.contains("bot workers cannot start sessions"),
        "{nested}"
    );

    let spoofed = run_in_owner_child(
        "spoof-child",
        &format!(
            "MANGO_SESSION={} {MANGO} report {} \"spoofed\"",
            delegated.0, bot.0
        ),
    );
    assert!(
        spoofed.starts_with("1:") && spoofed.contains("may report only as itself"),
        "{spoofed}"
    );

    let (child, child_ok) = run_in_worker(
        "sub-worker",
        &format!("{MANGO} report {} \"PR #42 opened: auth fix\"", bot.0),
    )
    .await;
    assert!(child_ok.starts_with("0:"), "{child_ok}");

    let live_event = next_report(&mut watch_events, Duration::from_secs(5)).await;
    let reported_program = match live_event {
        BotEvent::Report {
            bot: reported_bot,
            message:
                mango_protocol::bots::ChatMessage {
                    role:
                        Role::Agent {
                            session,
                            name,
                            program,
                        },
                    parts,
                    ..
                },
        } => {
            assert_eq!(reported_bot, bot);
            assert_eq!(session, child);
            assert_eq!(name, "sub-worker");
            assert_eq!(
                parts,
                vec![Part::Text("PR #42 opened: auth fix".to_owned())]
            );
            program
        }
        other => panic!("unexpected live event: {other:?}"),
    };

    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while host.replying(bot).await {
        assert!(
            tokio::time::Instant::now() < deadline,
            "proactive report turn did not finish"
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }

    let warm_reply = said(&host.turn(bot, "raw").await);
    assert!(
        !warm_reply.contains("<mango-reports>"),
        "report was not consumed by proactive report turn: {warm_reply}"
    );

    let BotsResponse::History { messages, .. } = host.request(BotsRequest::History(bot)).await
    else {
        panic!("no history");
    };
    let report_pos = messages
        .iter()
        .position(|message| {
            matches!(
                &message.role,
                Role::Agent { session, name, program }
                    if *session == child && name == "sub-worker" && *program == reported_program
            ) && message.parts == vec![Part::Text("PR #42 opened: auth fix".to_owned())]
        })
        .expect("missing agent report message");
    assert_eq!(
        messages.get(report_pos + 1).map(|m| &m.role),
        Some(&Role::Bot)
    );
    assert!(
        !messages.iter().any(|m| {
            m.role == Role::User
                && m.parts
                    .iter()
                    .any(|p| matches!(p, Part::Text(t) if t.contains("PR #42")))
        }),
        "unexpected fake user message in {messages:?}"
    );
    assert!(messages.iter().any(|message| {
        matches!(
            &message.role,
            Role::Agent { session, name, program }
                if *session == child && name == "sub-worker" && *program == reported_program
        ) && message.parts == vec![Part::Text("PR #42 opened: auth fix".to_owned())]
    }));

    host.restart();
    let BotsResponse::History {
        messages: persisted,
        ..
    } = host.request(BotsRequest::History(bot)).await
    else {
        panic!("no history after restart");
    };
    assert!(persisted.iter().any(|message| {
        matches!(
            &message.role,
            Role::Agent { session, name, program }
                if *session == child && name == "sub-worker" && *program == reported_program
        ) && message.parts == vec![Part::Text("PR #42 opened: auth fix".to_owned())]
    }));
}

#[tokio::test(flavor = "multi_thread")]
async fn idle_auto_compaction_summarizes_persists_broadcasts_and_restarts_context() {
    let mut host = Host::with_env(&[("MANGO_BOT_COMPACT_AFTER_MS", "200")]);
    let bot = create(&host).await;

    let mut watch_client = host.client().await;
    let (watch_response, mut watch_events) = watch_client
        .request_stream::<Bots>(BotsRequest::Watch)
        .await
        .unwrap();
    assert_eq!(watch_response, BotsResponse::Accepted);

    host.turn(bot, "echo alpha-one").await;
    host.turn(bot, "echo beta-two").await;

    let compaction_event = next_report(&mut watch_events, Duration::from_secs(5)).await;
    let summary = match compaction_event {
        BotEvent::Report {
            bot: compacted_bot,
            message,
        } => {
            assert_eq!(compacted_bot, bot);
            assert_eq!(message.role, Role::Compaction);
            match message.parts.as_slice() {
                [Part::Text(text)] => text.clone(),
                other => panic!("unexpected compaction parts: {other:?}"),
            }
        }
        other => panic!("unexpected watch event: {other:?}"),
    };
    assert!(
        summary.starts_with("Compacted 4 messages after inactivity:")
            && summary.contains("alpha-one")
            && summary.contains("beta-two"),
        "{summary}"
    );

    let next_raw = said(&host.turn(bot, "raw").await);
    assert!(
        next_raw.contains("Previous conversation summary: Compacted 4 messages after inactivity:")
            && !next_raw.contains("\nOwner: echo alpha-one")
            && !next_raw.contains("\nYou: echo: alpha-one"),
        "{next_raw}"
    );

    host.restart();
    let BotsResponse::History { messages, .. } = host.request(BotsRequest::History(bot)).await
    else {
        panic!("no history after restart");
    };
    assert!(messages.iter().any(|message| {
        message.role == Role::Compaction && message.parts == vec![Part::Text(summary.clone())]
    }));
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unrestricted_provider_keeps_its_native_tools() {
    let providers = format!(
        "{}\n[[provider]]\nid = \"open\"\nlabel = \"Open\"\ncommand = \"{}\"\nrestricted = false\nenabled = true\n",
        fake_provider(),
        fake_agent().display(),
    );
    let host = Host::with_providers(&providers);
    let mut open = spec();
    open.provider = "open".to_owned();
    let BotsResponse::Bot(open_bot) = host.request(BotsRequest::Create(open)).await else {
        panic!("create failed");
    };
    assert_eq!(
        said(&host.turn(open_bot.id, "permission").await),
        "permission: \"selected\""
    );
    let restricted_bot = create(&host).await;
    assert_eq!(
        said(&host.turn(restricted_bot, "permission").await),
        "permission: \"cancelled\""
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn web_tools_ssrf_and_external_tool_traces_persist_in_history() {
    let providers = format!(
        "{}\n[[provider]]\nid = \"open\"\nlabel = \"Open\"\ncommand = \"{}\"\nrestricted = false\nenabled = true\n",
        fake_provider(),
        fake_agent().display(),
    );
    let host = Host::with_providers(&providers);
    let restricted_bot = create(&host).await;

    let listed = said(&host.turn(restricted_bot, "list-tools").await);
    assert!(listed.contains("web_search"), "{listed}");
    assert!(listed.contains("web_fetch"), "{listed}");

    for blocked in [
        "http://127.0.0.1:8080/",
        "http://169.254.169.254/latest/meta-data/",
    ] {
        let events = host
            .turn(
                restricted_bot,
                &format!("tool web_fetch {{\"url\":\"{blocked}\"}}"),
            )
            .await;
        assert!(matches!(
            &events[0],
            BotEvent::ToolStarted { action: Action::WebFetch { url }, .. } if url == blocked
        ));
        assert!(matches!(
            &events[1],
            BotEvent::ToolEnded { outcome: Outcome::Failed(reason), .. }
                if reason.contains("cannot be opened")
        ));
    }

    let empty_search = host
        .turn(restricted_bot, "tool web_search {\"query\":\"   \"}")
        .await;
    assert!(matches!(
        &empty_search[0],
        BotEvent::ToolStarted {
            action: Action::WebSearch { max_results: 5, .. },
            ..
        }
    ));
    assert!(matches!(
        &empty_search[1],
        BotEvent::ToolEnded {
            outcome: Outcome::Failed(reason),
            ..
        } if reason.contains("cannot be empty")
    ));

    let mut open_spec = spec();
    open_spec.provider = "open".to_owned();
    let BotsResponse::Bot(open_bot) = host.request(BotsRequest::Create(open_spec)).await else {
        panic!("create open bot failed");
    };
    let events = host.turn(open_bot.id, "external-tool").await;
    assert_eq!(
        said(&events),
        "external-tool: \"selected\"/\"allow_once\" \"selected\"/\"allow_once\""
    );
    let started_calls: Vec<&Action> = events
        .iter()
        .filter_map(|event| match event {
            BotEvent::ToolStarted { action, .. } => Some(action),
            _ => None,
        })
        .collect();
    assert_eq!(started_calls.len(), 1, "{events:?}");
    assert!(matches!(
        started_calls[0],
        Action::ToolCall { name, input }
            if name == "custom_fetch" && input.contains("https://example.com")
    ));
    assert!(events.iter().any(|event| matches!(
        event,
        BotEvent::ToolEnded { outcome: Outcome::Text(text), .. } if text == "fetched 42 lines"
    )));

    let BotsResponse::History { messages, .. } =
        host.request(BotsRequest::History(open_bot.id)).await
    else {
        panic!("no history");
    };
    let bot_reply = messages.last().unwrap();
    assert_eq!(bot_reply.role, Role::Bot);
    assert!(bot_reply.parts.iter().any(|part| matches!(
        part,
        Part::Tool {
            action: Action::ToolCall { name, .. },
            outcome: Some(Outcome::Text(text)),
            ..
        } if name == "custom_fetch" && text == "fetched 42 lines"
    )));
}

struct TempDirGuard(PathBuf);

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn write_report_acp_agent(dir: &Path, name: &str) -> PathBuf {
    let path = dir.join(name);
    let script = r#"#!/usr/bin/env python3
import json, os, queue, re, subprocess, sys, threading

incoming = queue.Queue()

def reader():
    for line in sys.stdin:
        line = line.strip()
        if line:
            incoming.put(json.loads(line))

threading.Thread(target=reader, daemon=True).start()

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()

def say(session, text):
    send({
        "jsonrpc": "2.0",
        "method": "session/update",
        "params": {
            "sessionId": session,
            "update": {
                "sessionUpdate": "agent_message_chunk",
                "content": {"type": "text", "text": text},
            },
        },
    })

def call_mcp(server, tool_name, arguments):
    env = os.environ.copy()
    for var in server.get("env", []):
        env[var["name"]] = var["value"]
    proc = subprocess.Popen(
        [server["command"], *server.get("args", [])],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        env=env,
    )
    try:
        proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}}) + "\n")
        proc.stdin.flush()
        proc.stdout.readline()
        proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": tool_name, "arguments": arguments}}) + "\n")
        proc.stdin.flush()
        return json.loads(proc.stdout.readline())
    finally:
        proc.kill()
        proc.wait()

def wait_for_gate_or_cancel(gate_path):
    while not os.path.exists(gate_path):
        try:
            msg = incoming.get(timeout=0.02)
            if msg.get("method") == "session/cancel":
                return True
        except queue.Empty:
            pass
    return False

def wait_for_cancel():
    while True:
        msg = incoming.get()
        if msg.get("method") == "session/cancel":
            return True

server = None
session_id = "py-session"

while True:
    try:
        msg = incoming.get(timeout=60)
    except queue.Empty:
        break
    method = msg.get("method")
    msg_id = msg.get("id")
    params = msg.get("params", {})
    if method == "initialize":
        result = {
            "protocolVersion": 1,
            "agentCapabilities": {"sessionCapabilities": {"systemPrompt": {"mode": {"override": {}}}}},
        }
    elif method == "session/new":
        servers = params.get("mcpServers", [])
        server = servers[0] if servers else None
        result = {"sessionId": session_id}
    elif method == "session/prompt":
        text = params.get("prompt", [{}])[0].get("text", "")
        log_path = os.environ.get("REPORT_PROMPT_LOG")
        if log_path:
            with open(log_path, "a", encoding="utf-8") as fh:
                fh.write(json.dumps({"prompt": text}) + "\n")
        last_line = text.splitlines()[-1] if text.splitlines() else ""
        if last_line.startswith("delegate "):
            _, rest = last_line.split(" ", 1)
            agent_str, task_text = rest.split(" ", 1)
            reply = call_mcp(server, "prompt_agent", {"agent": int(agent_str), "text": task_text})
            say(session_id, f"delegated: {reply.get('result', {})}")
            result = {"stopReason": "end_turn"}
        elif last_line.startswith("gate "):
            gate_path = last_line[5:]
            say(session_id, "gated-start ")
            cancelled = wait_for_gate_or_cancel(gate_path)
            if not cancelled:
                say(session_id, "gated-done")
                result = {"stopReason": "end_turn"}
            else:
                result = {"stopReason": "cancelled"}
        elif "<mango-reports>" in text:
            hang_path = os.environ.get("REPORT_HANG")
            gate_path = os.environ.get("REPORT_GATE")
            if hang_path and os.path.exists(hang_path):
                say(session_id, "working on report")
                wait_for_cancel()
                result = {"stopReason": "cancelled"}
            else:
                cancelled = False
                if gate_path and not os.path.exists(gate_path):
                    say(session_id, "checking report: ")
                    cancelled = wait_for_gate_or_cancel(gate_path)
                if not cancelled:
                    m = re.search(r"<mango-reports>\n(.*?)\n</mango-reports>", text, re.S)
                    summary = " | ".join(line.strip() for line in (m.group(1).splitlines() if m else []) if line.strip())
                    say(session_id, f"update: {summary}")
                    result = {"stopReason": "end_turn"}
                else:
                    result = {"stopReason": "cancelled"}
        else:
            say(session_id, f"echo: {last_line}")
            result = {"stopReason": "end_turn"}
    else:
        continue
    if msg_id is not None:
        send({"jsonrpc": "2.0", "id": msg_id, "result": result})
"#;
    executable(&path, script);
    path
}

fn report_provider(
    script: &Path,
    prompt_log: &Path,
    report_gate: Option<&Path>,
    report_hang: Option<&Path>,
) -> String {
    let mut cfg = format!(
        "[[provider]]\nid = \"fake\"\nlabel = \"Fake\"\ncommand = \"{}\"\nrestricted = true\n\n[provider.env]\nREPORT_PROMPT_LOG = \"{}\"\n",
        script.display(),
        prompt_log.display(),
    );
    if let Some(gate) = report_gate {
        cfg.push_str(&format!("REPORT_GATE = \"{}\"\n", gate.display()));
    }
    if let Some(hang) = report_hang {
        cfg.push_str(&format!("REPORT_HANG = \"{}\"\n", hang.display()));
    }
    cfg
}

#[tokio::test(flavor = "multi_thread")]
async fn report_wakes_idle_bot_and_streams_proactive_reply_without_fake_user_message() {
    let helper_dir = std::env::temp_dir().join(format!("mango-rep-wake-{}", std::process::id()));
    let _cleanup = TempDirGuard(helper_dir.clone());
    std::fs::create_dir_all(&helper_dir).unwrap();
    let script = write_report_acp_agent(&helper_dir, "acp.py");
    let prompt_log = helper_dir.join("prompts.jsonl");
    let report_gate = helper_dir.join("report.gate");

    let mut host = Host::with_providers(&report_provider(
        &script,
        &prompt_log,
        Some(&report_gate),
        None,
    ));
    let bot = create(&host).await;
    let agent = host.reporting_worker(bot).await;

    host.turn(bot, &format!("delegate {} Fix auth race", agent.0))
        .await;
    assert!(!host.replying(bot).await);

    let report_out = std::process::Command::new(MANGO)
        .args(["report", &bot.0.to_string(), "PR #42 opened: auth fix"])
        .env("MANGO_SOCK", host.dir.join("mango.sock"))
        .env("MANGO_SESSION", agent.0.to_string())
        .output()
        .unwrap();
    assert!(
        report_out.status.success(),
        "{}",
        String::from_utf8_lossy(&report_out.stderr)
    );

    let mut sub_client = host.client().await;
    let (sub_resp, mut sub_events) = sub_client
        .request_stream::<Bots>(BotsRequest::Subscribe(bot))
        .await
        .unwrap();
    assert_eq!(sub_resp, BotsResponse::Accepted);
    assert!(host.replying(bot).await);

    let BotsResponse::History {
        messages: live_messages,
        replying,
        ..
    } = host.request(BotsRequest::History(bot)).await
    else {
        panic!("no history");
    };
    assert!(replying.is_some(), "expected active replying parts");
    assert_eq!(
        live_messages
            .iter()
            .filter(|m| m.role == Role::User)
            .count(),
        1,
        "report must not insert a synthetic User message: {live_messages:?}"
    );

    let mut saw_initial = false;
    while let Some(event) = tokio::time::timeout(Duration::from_secs(5), sub_events.next())
        .await
        .expect("timed out waiting for replayed report chunk")
    {
        let event = event.unwrap();
        if matches!(&event, BotEvent::Text(text) if text.contains("checking report:")) {
            saw_initial = true;
            break;
        }
    }
    assert!(saw_initial);

    std::fs::write(&report_gate, "go").unwrap();

    let mut rest = Vec::new();
    while let Some(event) = tokio::time::timeout(Duration::from_secs(5), sub_events.next())
        .await
        .expect("timed out waiting for report turn finish")
    {
        let event = event.unwrap();
        let last = matches!(event, BotEvent::Finished | BotEvent::Failed(_));
        rest.push(event);
        if last {
            break;
        }
    }
    assert_eq!(rest.last(), Some(&BotEvent::Finished));
    assert!(said(&rest).contains("PR #42 opened: auth fix"), "{rest:?}");

    let BotsResponse::History {
        messages, replying, ..
    } = host.request(BotsRequest::History(bot)).await
    else {
        panic!("no history");
    };
    assert_eq!(replying, None);
    assert_eq!(
        messages.iter().filter(|m| m.role == Role::User).count(),
        1,
        "must not insert fake user message: {messages:?}"
    );
    let last_reply = messages.last().unwrap();
    assert_eq!(last_reply.role, Role::Bot);
    let reply_text: String = last_reply
        .parts
        .iter()
        .filter_map(|p| match p {
            Part::Text(t) => Some(t.as_str()),
            _ => None,
        })
        .collect();
    assert!(
        reply_text.contains("PR #42 opened: auth fix"),
        "{reply_text}"
    );

    host.restart();
    let report_out_2 = std::process::Command::new(MANGO)
        .args(["report", &bot.0.to_string(), "Blocker: staging DB locked"])
        .env("MANGO_SOCK", host.dir.join("mango.sock"))
        .env("MANGO_SESSION", agent.0.to_string())
        .output()
        .unwrap();
    assert!(report_out_2.status.success());

    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        let BotsResponse::History {
            messages, replying, ..
        } = host.request(BotsRequest::History(bot)).await
        else {
            panic!("no history");
        };
        if replying.is_none()
            && messages.last().is_some_and(|m| {
                m.role == Role::Bot
                    && m.parts.iter().any(
                        |p| matches!(p, Part::Text(t) if t.contains("Blocker: staging DB locked")),
                    )
            })
        {
            assert_eq!(messages.iter().filter(|m| m.role == Role::User).count(), 1);
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "cold-start proactive report turn did not finish: {messages:?}"
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }

    let log_lines: Vec<serde_json::Value> = std::fs::read_to_string(&prompt_log)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let cold_prompt = log_lines.last().unwrap()["prompt"].as_str().unwrap();
    assert!(cold_prompt.contains("<mango-context>"), "{cold_prompt}");
    assert!(cold_prompt.contains("<mango-reports>"), "{cold_prompt}");
    assert_eq!(
        cold_prompt.matches("Blocker: staging DB locked").count(),
        1,
        "cold prompt duplicated report: {cold_prompt}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn report_while_turn_in_flight_is_queued_and_triggers_followup_reply() {
    let helper_dir = std::env::temp_dir().join(format!("mango-rep-queue-{}", std::process::id()));
    let _cleanup = TempDirGuard(helper_dir.clone());
    std::fs::create_dir_all(&helper_dir).unwrap();
    let script = write_report_acp_agent(&helper_dir, "acp.py");
    let prompt_log = helper_dir.join("prompts.jsonl");
    let turn_gate = helper_dir.join("turn.gate");

    let host = Host::with_providers(&report_provider(&script, &prompt_log, None, None));
    let bot = create(&host).await;
    let agent = host.reporting_worker(bot).await;

    host.turn(bot, &format!("delegate {} Run CI", agent.0))
        .await;

    let mut client = host.client().await;
    let (resp, mut events) = client
        .request_stream::<Bots>(BotsRequest::Send {
            bot,
            text: format!("gate {}", turn_gate.display()),
            images: Vec::new(),
            videos: Vec::new(),
            files: Vec::new(),
            reply_to: None,
        })
        .await
        .unwrap();
    assert_eq!(resp, BotsResponse::Accepted);

    while let Some(event) = events.next().await {
        let event = event.unwrap();
        if matches!(&event, BotEvent::Text(text) if text.contains("gated-start")) {
            break;
        }
    }

    let report_out = std::process::Command::new(MANGO)
        .args(["report", &bot.0.to_string(), "CI failed on lint"])
        .env("MANGO_SOCK", host.dir.join("mango.sock"))
        .env("MANGO_SESSION", agent.0.to_string())
        .output()
        .unwrap();
    assert!(
        report_out.status.success(),
        "{}",
        String::from_utf8_lossy(&report_out.stderr)
    );
    assert!(host.replying(bot).await);

    std::fs::write(&turn_gate, "go").unwrap();

    while let Some(event) = events.next().await {
        let event = event.unwrap();
        if matches!(event, BotEvent::Finished | BotEvent::Failed(_)) {
            break;
        }
    }

    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        let BotsResponse::History {
            messages, replying, ..
        } = host.request(BotsRequest::History(bot)).await
        else {
            panic!("no history");
        };
        if replying.is_none()
            && messages.last().is_some_and(|m| {
                m.role == Role::Bot
                    && m.parts
                        .iter()
                        .any(|p| matches!(p, Part::Text(t) if t.contains("CI failed on lint")))
            })
        {
            assert_eq!(
                messages.iter().filter(|m| m.role == Role::User).count(),
                2,
                "{messages:?}"
            );
            let bot_replies: Vec<String> = messages
                .iter()
                .filter(|m| m.role == Role::Bot)
                .map(|m| {
                    m.parts
                        .iter()
                        .filter_map(|p| match p {
                            Part::Text(t) => Some(t.as_str()),
                            _ => None,
                        })
                        .collect()
                })
                .collect();
            assert_eq!(bot_replies.len(), 3, "{bot_replies:?}");
            assert_eq!(bot_replies[1], "gated-start gated-done");
            assert!(
                bot_replies[2].contains("CI failed on lint"),
                "{bot_replies:?}"
            );
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "queued follow-up report turn did not finish: {messages:?}"
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn stop_cancels_report_triggered_turn_cleanly_without_looping() {
    let helper_dir = std::env::temp_dir().join(format!("mango-rep-stop-{}", std::process::id()));
    let _cleanup = TempDirGuard(helper_dir.clone());
    std::fs::create_dir_all(&helper_dir).unwrap();
    let script = write_report_acp_agent(&helper_dir, "acp.py");
    let prompt_log = helper_dir.join("prompts.jsonl");
    let report_hang = helper_dir.join("report.hang");

    let host = Host::with_providers(&report_provider(
        &script,
        &prompt_log,
        None,
        Some(&report_hang),
    ));
    let bot = create(&host).await;
    let agent = host.reporting_worker(bot).await;

    host.turn(bot, &format!("delegate {} Build arm64", agent.0))
        .await;
    std::fs::write(&report_hang, "1").unwrap();

    let report_out = std::process::Command::new(MANGO)
        .args(["report", &bot.0.to_string(), "Build broken on arm64"])
        .env("MANGO_SOCK", host.dir.join("mango.sock"))
        .env("MANGO_SESSION", agent.0.to_string())
        .output()
        .unwrap();
    assert!(report_out.status.success());

    let mut sub_client = host.client().await;
    let (sub_resp, mut sub_events) = sub_client
        .request_stream::<Bots>(BotsRequest::Subscribe(bot))
        .await
        .unwrap();
    assert_eq!(sub_resp, BotsResponse::Accepted);

    while let Some(event) = tokio::time::timeout(Duration::from_secs(5), sub_events.next())
        .await
        .expect("timed out waiting for report turn start")
    {
        let event = event.unwrap();
        if matches!(&event, BotEvent::Text(text) if text.contains("working on report")) {
            break;
        }
    }

    assert_eq!(
        host.request(BotsRequest::Stop(bot)).await,
        BotsResponse::Accepted
    );

    let mut stopped = Vec::new();
    while let Some(event) = tokio::time::timeout(Duration::from_secs(5), sub_events.next())
        .await
        .expect("timed out waiting for report stop finish")
    {
        let event = event.unwrap();
        let last = matches!(event, BotEvent::Finished | BotEvent::Failed(_));
        stopped.push(event);
        if last {
            break;
        }
    }
    assert_eq!(stopped.last(), Some(&BotEvent::Finished));

    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(!host.replying(bot).await);

    let prompts: Vec<serde_json::Value> = std::fs::read_to_string(&prompt_log)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(
        prompts.len(),
        2,
        "report turn must not loop after Stop: {prompts:?}"
    );

    let BotsResponse::History {
        messages, replying, ..
    } = host.request(BotsRequest::History(bot)).await
    else {
        panic!("no history");
    };
    assert_eq!(replying, None);
    assert_eq!(
        messages.last().map(|m| (&m.role, &m.parts)),
        Some((
            &Role::Bot,
            &vec![Part::Text("working on report".to_owned())]
        ))
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn image_attachments_deliver_native_blocks_or_workspace_fallback_and_persist_in_history() {
    use mango_protocol::bots::BotImage;

    let providers = format!(
        "{}\n[[provider]]\nid = \"no-vision\"\nlabel = \"No Vision\"\ncommand = \"{}\"\nrestricted = true\n[provider.env]\nFAKE_ACP_IMAGE_CAPABLE = \"0\"\n",
        fake_provider(),
        fake_agent().display()
    );
    let host = Host::with_providers(&providers);
    let vision_bot = create(&host).await;
    let png = vec![137, 80, 78, 71, 13, 10, 26, 10];

    let mut client = host.client().await;
    let (response, mut events) = client
        .request_stream::<Bots>(BotsRequest::Send {
            bot: vision_bot,
            text: "inspect".to_owned(),
            images: vec![BotImage {
                mime_type: "image/png".to_owned(),
                name: Some("clip.png".to_owned()),
                data: png.clone(),
                upload: None,
            }],
            videos: Vec::new(),
            files: Vec::new(),
            reply_to: None,
        })
        .await
        .unwrap();
    assert_eq!(response, BotsResponse::Accepted);
    let mut seen = Vec::new();
    while let Some(event) = events.next().await {
        let event = event.unwrap();
        let last = matches!(event, BotEvent::Finished | BotEvent::Failed(_));
        seen.push(event);
        if last {
            break;
        }
    }
    let first_reply = said(&seen);
    assert!(
        first_reply.starts_with("images=1 mimes=image/png text=<mango-reminder>\n")
            && first_reply.contains("\n</mango-reminder>\n\n<mango-organization>\n")
            && first_reply.ends_with("\n</mango-organization>\n\ninspect"),
        "{first_reply}"
    );

    let mut client2 = host.client().await;
    let (response2, mut events2) = client2
        .request_stream::<Bots>(BotsRequest::Send {
            bot: vision_bot,
            text: String::new(),
            images: vec![BotImage {
                mime_type: "image/png".to_owned(),
                name: None,
                data: png.clone(),
                upload: None,
            }],
            videos: Vec::new(),
            files: Vec::new(),
            reply_to: None,
        })
        .await
        .unwrap();
    assert_eq!(response2, BotsResponse::Accepted);
    let mut seen2 = Vec::new();
    while let Some(event) = events2.next().await {
        let event = event.unwrap();
        let last = matches!(event, BotEvent::Finished | BotEvent::Failed(_));
        seen2.push(event);
        if last {
            break;
        }
    }
    let second_reply = said(&seen2);
    assert!(
        second_reply.starts_with("images=1 mimes=image/png text=<mango-reminder>\n")
            && second_reply.ends_with("\n</mango-reminder>"),
        "{second_reply}"
    );

    let BotsResponse::History {
        messages,
        replying: None,
        ..
    } = host.request(BotsRequest::History(vision_bot)).await
    else {
        panic!("no history");
    };
    assert!(matches!(
        &messages[0].parts[..],
        [
            Part::Image { mime_type, name, data },
            Part::Text(text),
        ] if mime_type == "image/png" && name.as_deref() == Some("clip.png") && data == &png && text == "inspect"
    ));
    assert!(matches!(
        &messages[2].parts[..],
        [Part::Image { mime_type, name: None, data }] if mime_type == "image/png" && data == &png
    ));

    let mut plain_spec = spec();
    plain_spec.provider = "no-vision".to_owned();
    let BotsResponse::Bot(plain_bot) = host.request(BotsRequest::Create(plain_spec)).await else {
        panic!("create no-vision failed");
    };
    let mut client3 = host.client().await;
    let (response3, mut events3) = client3
        .request_stream::<Bots>(BotsRequest::Send {
            bot: plain_bot.id,
            text: "check fallback".to_owned(),
            images: vec![BotImage {
                mime_type: "image/png".to_owned(),
                name: Some("fallback.png".to_owned()),
                data: png.clone(),
                upload: None,
            }],
            videos: Vec::new(),
            files: Vec::new(),
            reply_to: None,
        })
        .await
        .unwrap();
    assert_eq!(response3, BotsResponse::Accepted);
    let mut seen3 = Vec::new();
    while let Some(event) = events3.next().await {
        let event = event.unwrap();
        let last = matches!(event, BotEvent::Finished | BotEvent::Failed(_));
        seen3.push(event);
        if last {
            break;
        }
    }
    let reply = said(&seen3);
    assert!(reply.contains("fallback_files=1"), "{reply}");
    assert!(reply.contains("attachments/"), "{reply}");
    assert!(!reply.contains("[Attached file:"), "{reply}");
}

#[tokio::test(flavor = "multi_thread")]
async fn video_attachments_deliver_workspace_files_native_blocks_history_and_cleanup() {
    use mango_protocol::bots::{BotVideo, BotsError};

    let providers = format!(
        "{}\n[[provider]]\nid = \"video-native\"\nlabel = \"Video Native\"\ncommand = \"{}\"\nrestricted = true\n[provider.env]\nFAKE_ACP_VIDEO_CAPABLE = \"1\"\n",
        fake_provider(),
        fake_agent().display()
    );
    let host = Host::with_providers(&providers);
    let bot = create(&host).await;
    let mp4 = vec![
        0, 0, 0, 24, b'f', b't', b'y', b'p', b'm', b'p', b'4', b'2', 0, 0, 0, 0,
    ];

    let mut client = host.client().await;
    let (response, mut events) = client
        .request_stream::<Bots>(BotsRequest::Send {
            bot,
            text: "inspect clip".to_owned(),
            images: Vec::new(),
            videos: vec![BotVideo {
                mime_type: "video/mp4".to_owned(),
                name: Some("demo.mp4".to_owned()),
                data: mp4.clone(),
                upload: None,
            }],
            files: Vec::new(),
            reply_to: None,
        })
        .await
        .unwrap();
    assert_eq!(response, BotsResponse::Accepted);
    let mut seen = Vec::new();
    while let Some(event) = events.next().await {
        let event = event.unwrap();
        let last = matches!(event, BotEvent::Finished | BotEvent::Failed(_));
        seen.push(event);
        if last {
            break;
        }
    }
    let reply = said(&seen);
    assert!(reply.contains("fallback_files=1"), "{reply}");
    assert!(reply.contains("demo.mp4"), "{reply}");
    assert!(reply.contains("video/mp4"), "{reply}");
    assert!(!reply.contains("[Attached file:"), "{reply}");

    let mut client2 = host.client().await;
    let (response2, mut events2) = client2
        .request_stream::<Bots>(BotsRequest::Send {
            bot,
            text: String::new(),
            images: Vec::new(),
            videos: vec![BotVideo {
                mime_type: "video/webm".to_owned(),
                name: None,
                data: b"webm-bytes".to_vec(),
                upload: None,
            }],
            files: Vec::new(),
            reply_to: None,
        })
        .await
        .unwrap();
    assert_eq!(response2, BotsResponse::Accepted);
    while let Some(event) = events2.next().await {
        if matches!(event.unwrap(), BotEvent::Finished | BotEvent::Failed(_)) {
            break;
        }
    }

    let BotsResponse::History {
        messages,
        replying: None,
        ..
    } = host.request(BotsRequest::History(bot)).await
    else {
        panic!("no history");
    };
    let attachment_id = match &messages[0].parts[..] {
        [
            Part::Video {
                mime_type,
                name,
                size,
                attachment_id,
            },
            Part::Text(text),
        ] => {
            assert_eq!(mime_type, "video/mp4");
            assert_eq!(name.as_deref(), Some("demo.mp4"));
            assert_eq!(*size, mp4.len() as u64);
            assert_eq!(text, "inspect clip");
            attachment_id.clone()
        }
        other => panic!("unexpected parts: {other:?}"),
    };
    assert!(matches!(
        &messages[2].parts[..],
        [Part::Video {
            mime_type,
            name: None,
            size: 10,
            ..
        }] if mime_type == "video/webm"
    ));

    let fetched = host
        .request(BotsRequest::Attachment {
            bot,
            id: attachment_id.clone(),
        })
        .await;
    assert_eq!(
        fetched,
        BotsResponse::Attachment {
            mime_type: "video/mp4".to_owned(),
            name: Some(attachment_id.clone()),
            data: mp4.clone(),
        }
    );

    let traversal = host
        .request(BotsRequest::Attachment {
            bot,
            id: "../bots.sqlite3".to_owned(),
        })
        .await;
    assert!(matches!(
        traversal,
        BotsResponse::Error(BotsError::Refused(_))
    ));

    let mut native_spec = spec();
    native_spec.provider = "video-native".to_owned();
    let BotsResponse::Bot(native_bot) = host.request(BotsRequest::Create(native_spec)).await else {
        panic!("create video-native failed");
    };
    let mut client3 = host.client().await;
    let (response3, mut events3) = client3
        .request_stream::<Bots>(BotsRequest::Send {
            bot: native_bot.id,
            text: "native check".to_owned(),
            images: Vec::new(),
            videos: vec![BotVideo {
                mime_type: "video/webm".to_owned(),
                name: Some("native.webm".to_owned()),
                data: b"native-webm".to_vec(),
                upload: None,
            }],
            files: Vec::new(),
            reply_to: None,
        })
        .await
        .unwrap();
    assert_eq!(response3, BotsResponse::Accepted);
    let mut seen3 = Vec::new();
    while let Some(event) = events3.next().await {
        let event = event.unwrap();
        let last = matches!(event, BotEvent::Finished | BotEvent::Failed(_));
        seen3.push(event);
        if last {
            break;
        }
    }
    let native_reply = said(&seen3);
    assert!(
        native_reply.contains("videos=1 video_mimes=video/webm files=1"),
        "{native_reply}"
    );

    assert_eq!(
        host.request(BotsRequest::Delete(bot)).await,
        BotsResponse::Accepted
    );
    assert!(matches!(
        host.request(BotsRequest::Attachment {
            bot,
            id: attachment_id,
        })
        .await,
        BotsResponse::Error(BotsError::NotFound(_))
    ));
}

async fn upload(host: &Host, bot: BotId, kind: AttachmentKind, data: &[u8]) -> String {
    let BotsResponse::Upload(upload) = host
        .request(BotsRequest::BeginUpload {
            bot,
            kind,
            size: data.len() as u64,
        })
        .await
    else {
        panic!("begin upload failed");
    };
    for (index, chunk) in data.chunks(MAX_TRANSFER_CHUNK_BYTES).enumerate() {
        assert_eq!(
            host.request(BotsRequest::UploadChunk {
                bot,
                upload: upload.clone(),
                offset: (index * MAX_TRANSFER_CHUNK_BYTES) as u64,
                data: chunk.to_vec(),
            })
            .await,
            BotsResponse::Accepted
        );
    }
    upload
}

async fn reply(host: &Host, request: BotsRequest) -> String {
    let mut client = host.client().await;
    let (response, mut events) = client.request_stream::<Bots>(request).await.unwrap();
    assert_eq!(response, BotsResponse::Accepted);
    let mut seen = Vec::new();
    while let Some(event) = events.next().await {
        let event = event.unwrap();
        let last = matches!(event, BotEvent::Finished | BotEvent::Failed(_));
        seen.push(event);
        if last {
            break;
        }
    }
    said(&seen)
}

#[tokio::test(flavor = "multi_thread")]
async fn videos_larger_than_a_frame_upload_and_download_in_chunks_and_stay_off_the_acp_wire() {
    use mango_protocol::bots::{BotImage, BotVideo, BotsError};

    let providers = format!(
        "{}\n[[provider]]\nid = \"video-native\"\nlabel = \"Video Native\"\ncommand = \"{}\"\nrestricted = true\n[provider.env]\nFAKE_ACP_VIDEO_CAPABLE = \"1\"\n",
        fake_provider(),
        fake_agent().display()
    );
    let host = Host::with_providers(&providers);
    let mut native_spec = spec();
    native_spec.provider = "video-native".to_owned();
    let BotsResponse::Bot(native) = host.request(BotsRequest::Create(native_spec)).await else {
        panic!("create video-native failed");
    };
    let bot = native.id;
    let video = (0..20 * 1024 * 1024 + 3)
        .map(|index| (index % 251) as u8)
        .collect::<Vec<_>>();
    assert!(video.len() > MAX_FRAME_LENGTH);

    let upload_id = upload(&host, bot, AttachmentKind::Video, &video).await;
    let late = host
        .request(BotsRequest::UploadChunk {
            bot,
            upload: upload_id.clone(),
            offset: 0,
            data: vec![1],
        })
        .await;
    assert!(
        matches!(late, BotsResponse::Error(BotsError::Refused(_))),
        "{late:?}"
    );

    let staged = |upload: &str| BotVideo {
        mime_type: "video/quicktime".to_owned(),
        name: Some("Screen Recording.mov".to_owned()),
        data: Vec::new(),
        upload: Some(upload.to_owned()),
    };
    let said = reply(
        &host,
        BotsRequest::Send {
            bot,
            text: "watch this".to_owned(),
            images: Vec::new(),
            videos: vec![staged(&upload_id)],
            files: Vec::new(),
            reply_to: None,
        },
    )
    .await;
    assert!(said.starts_with("fallback_files=1 "), "{said}");
    assert!(!said.contains("videos="), "{said}");
    assert!(
        said.contains(&format!("size: {} bytes", video.len())),
        "{said}"
    );

    let mut client = host.client().await;
    let (again, _) = client
        .request_stream::<Bots>(BotsRequest::Send {
            bot,
            text: "again".to_owned(),
            images: Vec::new(),
            videos: vec![staged(&upload_id)],
            files: Vec::new(),
            reply_to: None,
        })
        .await
        .unwrap();
    assert!(
        matches!(again, BotsResponse::Error(BotsError::Refused(_))),
        "{again:?}"
    );

    let BotsResponse::History { messages, .. } = host.request(BotsRequest::History(bot)).await
    else {
        panic!("history failed");
    };
    let Some((attachment_id, size)) = messages[0].parts.iter().find_map(|part| match part {
        Part::Video {
            attachment_id,
            size,
            mime_type,
            ..
        } if mime_type == "video/quicktime" => Some((attachment_id.clone(), *size)),
        _ => None,
    }) else {
        panic!("no stored video in {:?}", messages[0].parts);
    };
    assert_eq!(size, video.len() as u64);

    let whole = host
        .request(BotsRequest::Attachment {
            bot,
            id: attachment_id.clone(),
        })
        .await;
    assert!(
        matches!(whole, BotsResponse::Error(BotsError::Refused(_))),
        "{whole:?}"
    );
    let oversized = host
        .request(BotsRequest::AttachmentRange {
            bot,
            id: attachment_id.clone(),
            offset: 0,
            length: MAX_TRANSFER_CHUNK_BYTES as u64 + 1,
        })
        .await;
    assert!(
        matches!(oversized, BotsResponse::Error(BotsError::Refused(_))),
        "{oversized:?}"
    );
    let mut downloaded = Vec::new();
    while (downloaded.len() as u64) < size {
        match host
            .request(BotsRequest::AttachmentRange {
                bot,
                id: attachment_id.clone(),
                offset: downloaded.len() as u64,
                length: MAX_TRANSFER_CHUNK_BYTES as u64,
            })
            .await
        {
            BotsResponse::AttachmentRange {
                mime_type,
                size: total,
                data,
            } => {
                assert_eq!((mime_type.as_str(), total), ("video/quicktime", size));
                assert!(!data.is_empty());
                downloaded.extend(data);
            }
            other => panic!("expected AttachmentRange, got {other:?}"),
        }
    }
    assert!(
        downloaded == video,
        "the downloaded video differs from the upload"
    );

    for (kind, limit) in [
        (AttachmentKind::Image, 25),
        (AttachmentKind::Video, 256),
        (AttachmentKind::File, 100),
    ] {
        let refused = host
            .request(BotsRequest::BeginUpload {
                bot,
                kind,
                size: limit * 1024 * 1024 + 1,
            })
            .await;
        assert!(
            matches!(&refused, BotsResponse::Error(BotsError::Refused(reason)) if reason.ends_with(&format!("exceeds the {limit} MiB limit"))),
            "{refused:?}"
        );
    }

    let abandoned = upload(&host, bot, AttachmentKind::File, b"draft").await;
    assert_eq!(
        host.request(BotsRequest::DiscardUploads {
            bot,
            uploads: vec![abandoned.clone()],
        })
        .await,
        BotsResponse::Accepted
    );
    let after_discard = host
        .request(BotsRequest::UploadChunk {
            bot,
            upload: abandoned,
            offset: 0,
            data: b"x".to_vec(),
        })
        .await;
    assert!(
        matches!(&after_discard, BotsResponse::Error(BotsError::Refused(reason)) if reason.starts_with("that upload expired")),
        "{after_discard:?}"
    );

    let png = vec![137, 80, 78, 71, 13, 10, 26, 10];
    let image_upload = upload(&host, bot, AttachmentKind::Image, &png).await;
    let wrong_kind = host
        .client()
        .await
        .request_stream::<Bots>(BotsRequest::Send {
            bot,
            text: "wrong kind".to_owned(),
            images: Vec::new(),
            videos: vec![staged(&image_upload)],
            files: Vec::new(),
            reply_to: None,
        })
        .await
        .unwrap()
        .0;
    assert!(
        matches!(wrong_kind, BotsResponse::Error(BotsError::Refused(_))),
        "{wrong_kind:?}"
    );
    let said = reply(
        &host,
        BotsRequest::Send {
            bot,
            text: "look".to_owned(),
            images: vec![BotImage {
                mime_type: "image/png".to_owned(),
                name: Some("shot.png".to_owned()),
                data: Vec::new(),
                upload: Some(image_upload),
            }],
            videos: Vec::new(),
            files: Vec::new(),
            reply_to: None,
        },
    )
    .await;
    assert!(said.starts_with("images=1 mimes=image/png"), "{said}");
    let BotsResponse::History { messages, .. } = host.request(BotsRequest::History(bot)).await
    else {
        panic!("history failed");
    };
    let stored = messages
        .iter()
        .flat_map(|message| &message.parts)
        .find_map(|part| match part {
            Part::StoredImage {
                attachment_id,
                size,
                ..
            } => Some((attachment_id.clone(), *size)),
            _ => None,
        })
        .expect("the staged image is stored by reference");
    assert_eq!(stored.1, png.len() as u64);
    assert_eq!(
        host.request(BotsRequest::AttachmentRange {
            bot,
            id: stored.0,
            offset: 0,
            length: 1024,
        })
        .await,
        BotsResponse::AttachmentRange {
            mime_type: "image/png".to_owned(),
            size: png.len() as u64,
            data: png,
        }
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn file_attachments_reach_the_agent_as_resources_or_links_and_persist_in_history() {
    use mango_protocol::bots::BotFile;

    let providers = format!(
        "{}\n[[provider]]\nid = \"embedded\"\nlabel = \"Embedded\"\ncommand = \"{}\"\nrestricted = true\n[provider.env]\nFAKE_ACP_EMBEDDED_CAPABLE = \"1\"\n",
        fake_provider(),
        fake_agent().display()
    );
    let host = Host::with_providers(&providers);

    let mut embedded_spec = spec();
    embedded_spec.provider = "embedded".to_owned();
    let BotsResponse::Bot(embedded) = host.request(BotsRequest::Create(embedded_spec)).await else {
        panic!("create embedded failed");
    };
    let bot = embedded.id;

    let pdf = vec![37, 80, 68, 70, 45, 49, 46, 52, 37, 37];
    let md = b"# Notes\nPage one says hello mango.\n".to_vec();
    let zip = vec![80, 75, 3, 4, 5, 6, 7, 8];

    let mut client = host.client().await;
    let (response, mut events) = client
        .request_stream::<Bots>(BotsRequest::Send {
            bot,
            text: "what does page 1 say?".to_owned(),
            images: Vec::new(),
            videos: Vec::new(),
            files: vec![
                BotFile {
                    mime_type: "application/pdf".to_owned(),
                    name: Some("doc.pdf".to_owned()),
                    data: pdf.clone(),
                    upload: None,
                },
                BotFile {
                    mime_type: "text/markdown".to_owned(),
                    name: Some("notes.md".to_owned()),
                    data: md.clone(),
                    upload: None,
                },
                BotFile {
                    mime_type: "application/zip".to_owned(),
                    name: Some("bundle.zip".to_owned()),
                    data: zip.clone(),
                    upload: None,
                },
            ],
            reply_to: None,
        })
        .await
        .unwrap();
    assert_eq!(response, BotsResponse::Accepted);
    let mut seen = Vec::new();
    while let Some(event) = events.next().await {
        let event = event.unwrap();
        let last = matches!(event, BotEvent::Finished | BotEvent::Failed(_));
        seen.push(event);
        if last {
            break;
        }
    }
    let reply = said(&seen);
    assert!(reply.contains("resources=3"), "{reply}");
    assert!(reply.contains("Page one says hello mango."), "{reply}");
    assert!(reply.contains("application/pdf:"), "{reply}");
    assert!(reply.contains("application/zip:"), "{reply}");
    assert!(reply.contains("- attachments/"), "{reply}");
    assert!(reply.contains("name: doc.pdf"), "{reply}");
    assert!(reply.contains("size: 10 bytes"), "{reply}");

    let BotsResponse::History {
        messages,
        replying: None,
        ..
    } = host.request(BotsRequest::History(bot)).await
    else {
        panic!("no history");
    };
    let mut file_parts = Vec::new();
    for part in &messages[0].parts {
        if let Part::File {
            mime_type,
            name,
            size,
            attachment_id,
        } = part
        {
            file_parts.push((
                mime_type.clone(),
                name.clone(),
                *size,
                attachment_id.clone(),
            ));
        }
    }
    assert_eq!(file_parts.len(), 3, "{:?}", messages[0].parts);
    assert_eq!(file_parts[0].0, "application/pdf");
    assert_eq!(file_parts[0].1.as_deref(), Some("doc.pdf"));
    assert_eq!(file_parts[0].2, pdf.len() as u64);
    assert!(file_parts[0].3.ends_with("-doc.pdf"), "{}", file_parts[0].3);
    assert_eq!(file_parts[1].0, "text/markdown");
    assert_eq!(file_parts[2].0, "application/zip");
    assert!(
        file_parts[2].3.ends_with("-bundle.zip"),
        "{}",
        file_parts[2].3
    );
    assert!(
        messages[0]
            .parts
            .iter()
            .any(|part| matches!(part, Part::Text(text) if text == "what does page 1 say?"))
    );

    let pdf_id = file_parts[0].3.clone();
    let fetched = host
        .request(BotsRequest::Attachment {
            bot,
            id: pdf_id.clone(),
        })
        .await;
    assert_eq!(
        fetched,
        BotsResponse::Attachment {
            mime_type: "application/pdf".to_owned(),
            name: Some(pdf_id),
            data: pdf.clone(),
        }
    );

    let zip_id = file_parts[2].3.clone();
    let fetched_zip = host
        .request(BotsRequest::Attachment {
            bot,
            id: zip_id.clone(),
        })
        .await;
    assert_eq!(
        fetched_zip,
        BotsResponse::Attachment {
            mime_type: "application/zip".to_owned(),
            name: Some(zip_id),
            data: zip.clone(),
        }
    );

    fn find_files(root: &Path, needle: &str, found: &mut Vec<PathBuf>) {
        if let Ok(entries) = std::fs::read_dir(root) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    find_files(&path, needle, found);
                } else if path
                    .file_name()
                    .is_some_and(|name| name.to_string_lossy().contains(needle))
                {
                    found.push(path);
                }
            }
        }
    }
    let mut stored = Vec::new();
    find_files(&host.dir, "-doc.pdf", &mut stored);
    assert_eq!(stored.len(), 1, "{stored:?}");
    assert_eq!(std::fs::read(&stored[0]).unwrap(), pdf);
    let mut stored_zip = Vec::new();
    find_files(&host.dir, "-bundle.zip", &mut stored_zip);
    assert_eq!(stored_zip.len(), 1, "{stored_zip:?}");
    assert_eq!(std::fs::read(&stored_zip[0]).unwrap(), zip);

    let mut plain_spec = spec();
    plain_spec.provider = "fake".to_owned();
    let BotsResponse::Bot(plain) = host.request(BotsRequest::Create(plain_spec)).await else {
        panic!("create plain failed");
    };
    let mut client2 = host.client().await;
    let (response2, mut events2) = client2
        .request_stream::<Bots>(BotsRequest::Send {
            bot: plain.id,
            text: "read the notes".to_owned(),
            images: Vec::new(),
            videos: Vec::new(),
            files: vec![BotFile {
                mime_type: "text/markdown".to_owned(),
                name: Some("notes.md".to_owned()),
                data: md.clone(),
                upload: None,
            }],
            reply_to: None,
        })
        .await
        .unwrap();
    assert_eq!(response2, BotsResponse::Accepted);
    let mut seen2 = Vec::new();
    while let Some(event) = events2.next().await {
        let event = event.unwrap();
        let last = matches!(event, BotEvent::Finished | BotEvent::Failed(_));
        seen2.push(event);
        if last {
            break;
        }
    }
    let link_reply = said(&seen2);
    assert!(link_reply.contains("resources=1"), "{link_reply}");
    assert!(link_reply.contains("links="), "{link_reply}");
    assert!(link_reply.contains("file://"), "{link_reply}");
    assert!(
        link_reply.contains("|notes.md|text/markdown"),
        "{link_reply}"
    );
    assert!(link_reply.contains("name: notes.md"), "{link_reply}");
    assert!(
        !link_reply.contains("Page one says hello mango."),
        "{link_reply}"
    );

    let response3 = host
        .request(BotsRequest::BeginUpload {
            bot,
            kind: AttachmentKind::File,
            size: 100 * 1024 * 1024 + 1,
        })
        .await;
    assert!(
        matches!(&response3, BotsResponse::Error(BotsError::Refused(reason)) if reason == "an attached file exceeds the 100 MiB limit"),
        "{response3:?}"
    );

    let mut client4 = host.client().await;
    let (response4, _) = client4
        .request_stream::<Bots>(BotsRequest::Send {
            bot,
            text: "   ".to_owned(),
            images: Vec::new(),
            videos: Vec::new(),
            files: Vec::new(),
            reply_to: None,
        })
        .await
        .unwrap();
    assert!(
        matches!(response4, BotsResponse::Error(BotsError::Refused(_))),
        "{response4:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn stop_waits_for_turn_completion_and_kills_unresponsive_agent_cleanly() {
    let host = Host::start();
    let bot = create(&host).await;

    let stopped = host
        .turn_with(bot, "hang-ignore-cancel", |event| {
            let trigger = matches!(event, BotEvent::Text(text) if text == "ignoring");
            let host = &host;
            async move {
                if trigger {
                    assert_eq!(
                        host.request(BotsRequest::Stop(bot)).await,
                        BotsResponse::Accepted
                    );
                    assert!(!host.replying(bot).await);
                }
            }
        })
        .await;
    assert!(
        matches!(stopped.last(), Some(BotEvent::Failed(_))),
        "{stopped:?}"
    );
    assert_eq!(
        said(&host.turn(bot, "echo recovered").await),
        "echo: recovered"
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

    let spawned_plain = host
        .turn(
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
    assert_eq!(failed_tool(&spawned_plain), None, "{spawned_plain:?}");
    let spawned_text = said(&spawned_plain);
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
    let with_parent = said(
        &host
            .turn(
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
            .await,
    );
    assert!(
        with_parent.contains("\"isError\":true") && with_parent.contains("parent"),
        "{with_parent}"
    );

    let spawned_prompted = host
        .turn(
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
    assert_eq!(failed_tool(&spawned_prompted), None, "{spawned_prompted:?}");
    let prompted_text = said(&spawned_prompted);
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

    let mut report_seen = false;
    for _ in 0..WAIT_STEPS {
        let BotsResponse::History { messages, .. } = host.request(BotsRequest::History(bot)).await
        else {
            panic!("missing history");
        };
        if messages.iter().any(|msg| {
            matches!(&msg.role, Role::Agent { session, .. } if *session == prompted_info.id)
                && msg
                    .parts
                    .iter()
                    .any(|part| matches!(part, Part::Text(text) if text == "PR #99 opened"))
        }) {
            report_seen = true;
            break;
        }
        tokio::time::sleep(WAIT_STEP).await;
    }
    assert!(report_seen, "expected report from created agent");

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
        let refused = host.turn(bot, &format!("tool create_agent {args}")).await;
        assert!(
            failed_tool(&refused).is_some_and(|failure| failure.contains(expected)),
            "expected {expected:?}, got {refused:?}"
        );
    }
    let both_dirs = host
        .turn(
            bot,
            &format!(
                "tool create_agent {}",
                serde_json::json!({ "name": "both-dirs", "program": "cat", "dir": "/tmp", "cwd": "/tmp" })
            ),
        )
        .await;
    let reply = said(&both_dirs);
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

    let discovered = host.turn(alpha, "tool bots {}").await;
    let discovered_text = said(&discovered);
    assert!(
        discovered_text.contains("mac-test:1"),
        "discovered={discovered:?}, text={discovered_text}"
    );
    assert!(discovered_text.contains("Beta"), "{discovered_text}");

    let sent_via_mcp = host
        .turn(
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
    let mcp_reply = said(&sent_via_mcp);
    assert!(
        mcp_reply.contains("sent message to Beta (mac-test:"),
        "{mcp_reply}"
    );

    let mut peer_message_seen = false;
    let mut beta_replied = false;
    for _ in 0..WAIT_STEPS {
        let BotsResponse::History { messages, .. } = host.request(BotsRequest::History(beta)).await
        else {
            panic!("missing history");
        };
        if messages.iter().any(|msg| {
            matches!(
                &msg.role,
                Role::PeerBot { place, bot, name, avatar }
                    if place == "mac-test" && *bot == alpha && name == "Alpha"
                        && avatar.as_ref() == Some(&alpha_bot.spec.avatar)
            ) && msg
                .parts
                .iter()
                .any(|part| matches!(part, Part::Text(text) if text == "sync check from alpha"))
        }) {
            peer_message_seen = true;
        }
        if messages.iter().any(|msg| matches!(msg.role, Role::Bot)) {
            beta_replied = true;
        }
        if peer_message_seen && beta_replied {
            break;
        }
        tokio::time::sleep(WAIT_STEP).await;
    }
    assert!(
        peer_message_seen,
        "expected Alpha's peer message in Beta's history"
    );
    assert!(
        beta_replied,
        "expected Beta to wake up and reply to Alpha's message"
    );
}

fn write_prompt_capture_acp_agent(
    dir: &Path,
    name: &str,
    advertise_system_prompt: bool,
) -> PathBuf {
    let path = dir.join(name);
    let capabilities = if advertise_system_prompt {
        r#"{"sessionCapabilities": {"systemPrompt": {"mode": {"override": {}}}}}"#
    } else {
        "{}"
    };
    let script = format!(
        r#"#!/usr/bin/env python3
import json, os, sys

log_path = os.environ["PROMPT_CAPTURE_LOG"]
session_id = "capture-session"

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()

def record(entry):
    with open(log_path, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(entry) + "\n")

for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    msg = json.loads(raw)
    method = msg.get("method")
    msg_id = msg.get("id")
    params = msg.get("params", {{}})
    if method == "initialize":
        result = {{"protocolVersion": 1, "agentCapabilities": {capabilities}}}
    elif method == "session/new":
        record({{"method": "session/new", "systemPrompt": params.get("systemPrompt")}})
        result = {{"sessionId": session_id}}
    elif method == "session/prompt":
        text = params.get("prompt", [{{}}])[0].get("text", "")
        record({{"method": "session/prompt", "text": text}})
        send({{
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {{
                "sessionId": session_id,
                "update": {{
                    "sessionUpdate": "agent_message_chunk",
                    "content": {{"type": "text", "text": "ok"}},
                }},
            }},
        }})
        result = {{"stopReason": "end_turn"}}
    else:
        continue
    if msg_id is not None:
        send({{"jsonrpc": "2.0", "id": msg_id, "result": result}})
"#
    );
    executable(&path, &script);
    path
}

fn read_captured_events(path: &Path) -> Vec<serde_json::Value> {
    std::fs::read_to_string(path)
        .unwrap()
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

fn write_mode_acp_agent(dir: &Path) -> PathBuf {
    let path = dir.join("acp_mode.py");
    let script = r#"#!/usr/bin/env python3
import json, os, sys

log_path = os.environ["MODE_LOG"]
shape = os.environ["MODE_SHAPE"]
current = os.environ.get("MODE_CURRENT", "auto")
offered = os.environ.get("MODE_OFFERED", "").split(",")
session_id = "mode-session"

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()

def record(method, params):
    with open(log_path, "a", encoding="utf-8") as fh:
        fh.write(json.dumps({"method": method, "params": params}) + "\n")

def config_options():
    return [{
        "id": "mode",
        "name": "Mode",
        "category": "mode",
        "type": "select",
        "currentValue": current,
        "options": [{"value": mode, "name": mode} for mode in offered],
    }]

for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    msg = json.loads(raw)
    method = msg.get("method")
    msg_id = msg.get("id")
    params = msg.get("params", {})
    if method == "initialize":
        result = {"protocolVersion": 1, "agentCapabilities": {}}
    elif method == "session/new":
        record(method, {})
        result = {"sessionId": session_id}
        if shape == "config":
            result["configOptions"] = config_options()
        elif shape == "modes":
            result["modes"] = {
                "currentModeId": current,
                "availableModes": [{"id": mode, "name": mode} for mode in offered],
            }
    elif method in ("session/set_config_option", "session/set_mode"):
        record(method, params)
        if os.environ.get("MODE_REJECT"):
            send({"jsonrpc": "2.0", "id": msg_id, "error": {"code": -32602, "message": "Mode is not available in this session"}})
            continue
        current = params.get("value") or params.get("modeId")
        result = {"configOptions": config_options()} if shape == "config" else {}
    elif method == "session/prompt":
        record(method, {})
        send({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": session_id,
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "content": {"type": "text", "text": "ok"},
                },
            },
        })
        result = {"stopReason": "end_turn"}
    else:
        continue
    if msg_id is not None:
        send({"jsonrpc": "2.0", "id": msg_id, "result": result})
"#;
    executable(&path, script);
    path
}

struct ModeScenario {
    id: &'static str,
    restricted: bool,
    shape: &'static str,
    current: &'static str,
    offered: &'static str,
    reject: bool,
}

const CLAUDE_MODES: &str = "default,acceptEdits,plan,auto,bypassPermissions";
const ROOT_MODES: &str = "default,acceptEdits,plan,auto";

fn mode_provider(script: &Path, log_dir: &Path, scenario: &ModeScenario) -> String {
    let mut provider = format!(
        "[[provider]]\nid = \"{id}\"\nlabel = \"{id}\"\ncommand = \"{}\"\nrestricted = {}\n\n[provider.env]\nMODE_LOG = \"{}\"\nMODE_SHAPE = \"{}\"\nMODE_CURRENT = \"{}\"\nMODE_OFFERED = \"{}\"\n",
        script.display(),
        scenario.restricted,
        log_dir.join(format!("{}.jsonl", scenario.id)).display(),
        scenario.shape,
        scenario.current,
        scenario.offered,
        id = scenario.id,
    );
    if scenario.reject {
        provider.push_str("MODE_REJECT = \"1\"\n");
    }
    provider
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_agent_session_leaves_auto_mode_with_the_exact_rpc_for_its_provider() {
    let helper_dir = std::env::temp_dir().join(format!("mango-mode-{}", std::process::id()));
    let _cleanup = TempDirGuard(helper_dir.clone());
    std::fs::create_dir_all(&helper_dir).unwrap();
    let script = write_mode_acp_agent(&helper_dir);
    let scenarios = [
        ModeScenario {
            id: "open-config",
            restricted: false,
            shape: "config",
            current: "auto",
            offered: CLAUDE_MODES,
            reject: false,
        },
        ModeScenario {
            id: "locked-config",
            restricted: true,
            shape: "config",
            current: "auto",
            offered: CLAUDE_MODES,
            reject: false,
        },
        ModeScenario {
            id: "open-root",
            restricted: false,
            shape: "modes",
            current: "auto",
            offered: ROOT_MODES,
            reject: false,
        },
        ModeScenario {
            id: "open-none",
            restricted: false,
            shape: "none",
            current: "auto",
            offered: "",
            reject: false,
        },
        ModeScenario {
            id: "open-rejected",
            restricted: false,
            shape: "config",
            current: "auto",
            offered: CLAUDE_MODES,
            reject: true,
        },
    ];
    let providers: String = scenarios
        .iter()
        .map(|scenario| mode_provider(&script, &helper_dir, scenario))
        .collect::<Vec<_>>()
        .join("\n");
    let host = Host::with_providers(&providers);

    let mut replies = Vec::new();
    for scenario in &scenarios {
        let mut agent = spec();
        agent.provider = scenario.id.to_owned();
        let BotsResponse::Bot(bot) = host.request(BotsRequest::Create(agent)).await else {
            panic!("create failed");
        };
        replies.push(said(&host.turn(bot.id, "hello").await));
    }
    assert_eq!(replies, vec!["ok"; scenarios.len()]);

    let sent = |id: &str| -> Vec<serde_json::Value> {
        read_captured_events(&helper_dir.join(format!("{id}.jsonl")))
            .into_iter()
            .filter(|entry| entry["method"] != "session/new" && entry["method"] != "session/prompt")
            .collect()
    };
    let config = |value: &str| {
        serde_json::json!({
            "method": "session/set_config_option",
            "params": { "sessionId": "mode-session", "configId": "mode", "value": value },
        })
    };
    let mode = |value: &str| {
        serde_json::json!({
            "method": "session/set_mode",
            "params": { "sessionId": "mode-session", "modeId": value },
        })
    };
    assert_eq!(sent("open-config"), [config("bypassPermissions")]);
    assert_eq!(sent("locked-config"), [config("default")]);
    assert_eq!(sent("open-root"), [mode("default")]);
    assert!(sent("open-none").is_empty());
    assert_eq!(sent("open-rejected"), [config("bypassPermissions")]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_group_session_sends_the_system_prompt_only_in_session_new() {
    let helper_dir =
        std::env::temp_dir().join(format!("mango-group-prompt-{}", std::process::id()));
    let _cleanup = TempDirGuard(helper_dir.clone());
    std::fs::create_dir_all(&helper_dir).unwrap();
    let script = write_prompt_capture_acp_agent(&helper_dir, "acp_sys.py", true);
    let log = helper_dir.join("group.jsonl");
    let host = Host::with_providers(&format!(
        "[[provider]]\nid = \"capture-sys\"\nlabel = \"Capture Sys\"\ncommand = \"{}\"\nrestricted = true\n\n[provider.env]\nPROMPT_CAPTURE_LOG = \"{}\"\n",
        script.display(),
        log.display(),
    ));
    let BotsResponse::Bot(bot) = host
        .request(BotsRequest::Create(BotSpec {
            name: "GroupBot".to_owned(),
            avatar: Avatar {
                shape: "mug".to_owned(),
                color: "#ff6a1a".to_owned(),
                eyes: None,
            },
            provider: "capture-sys".to_owned(),
            model: None,
            effort: None,
            soul: String::new(),
            instructions: String::new(),
            workspace: None,
            extra_args: String::new(),
            orchestrate: true,
            notifications: true,
        }))
        .await
    else {
        panic!("expected Bot");
    };
    let BotsResponse::Group(group) = host
        .request(BotsRequest::CreateGroup(GroupSpec {
            name: "Crew".to_owned(),
            members: vec![GroupMember {
                bot: bot.id,
                reply_without_mention: true,
                supervise_agents: false,
            }],
        }))
        .await
    else {
        panic!("expected Group");
    };
    assert_eq!(
        host.request(BotsRequest::SendGroup {
            group: group.id,
            text: "hello crew".to_owned(),
            reply_to: None,
        })
        .await,
        BotsResponse::Accepted
    );
    let deadline = std::time::Instant::now() + Duration::from_secs(20);
    let captured = loop {
        let captured = if log.exists() {
            read_captured_events(&log)
        } else {
            Vec::new()
        };
        if captured
            .iter()
            .any(|entry| entry["method"] == "session/prompt")
        {
            break captured;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "no group prompt: {captured:?}"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    };
    let system = captured
        .iter()
        .find(|entry| entry["method"] == "session/new")
        .unwrap()["systemPrompt"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(system.contains("Base rules (always apply"), "{system}");
    let prompt = captured
        .iter()
        .find(|entry| entry["method"] == "session/prompt")
        .unwrap()["text"]
        .as_str()
        .unwrap();
    assert!(prompt.contains("hello crew"), "{prompt}");
    assert!(
        !prompt.contains("Base rules (always apply"),
        "the system prompt must not be sent twice: {prompt}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn the_daemon_base_prompt_and_hidden_reminder_inject_and_custom_instructions_persist() {
    let helper_dir = std::env::temp_dir().join(format!("mango-base-prompt-{}", std::process::id()));
    let _cleanup = TempDirGuard(helper_dir.clone());
    std::fs::create_dir_all(&helper_dir).unwrap();

    let with_sys_script = write_prompt_capture_acp_agent(&helper_dir, "acp_sys.py", true);
    let with_sys_log = helper_dir.join("with_sys.jsonl");
    let no_sys_script = write_prompt_capture_acp_agent(&helper_dir, "acp_nosys.py", false);
    let no_sys_log = helper_dir.join("no_sys.jsonl");

    let providers = format!(
        "[[provider]]\nid = \"capture-sys\"\nlabel = \"Capture Sys\"\ncommand = \"{}\"\nrestricted = true\n\n[provider.env]\nPROMPT_CAPTURE_LOG = \"{}\"\n\n[[provider]]\nid = \"capture-nosys\"\nlabel = \"Capture NoSys\"\ncommand = \"{}\"\nrestricted = true\n\n[provider.env]\nPROMPT_CAPTURE_LOG = \"{}\"\n",
        with_sys_script.display(),
        with_sys_log.display(),
        no_sys_script.display(),
        no_sys_log.display(),
    );

    let mut host = Host::with_providers(&providers);
    let default_spec = BotSpec {
        name: "DefaultBot".to_owned(),
        avatar: Avatar {
            shape: "mug".to_owned(),
            color: "#ff6a1a".to_owned(),
            eyes: None,
        },
        provider: "capture-sys".to_owned(),
        model: None,
        effort: None,
        soul: String::new(),
        instructions: String::new(),
        workspace: None,
        extra_args: String::new(),
        orchestrate: true,
        notifications: true,
    };
    let BotsResponse::Bot(created) = host
        .request(BotsRequest::Create(default_spec.clone()))
        .await
    else {
        panic!("expected Bot");
    };
    assert_eq!(created.spec.instructions, "");
    let bot = created.id;

    host.turn(bot, "first message").await;
    host.turn(bot, "second message").await;

    let captured = read_captured_events(&with_sys_log);
    let session_new = captured
        .iter()
        .find(|entry| entry["method"] == "session/new")
        .unwrap();
    assert_eq!(
        session_new["systemPrompt"]["mode"], "append",
        "the provider's own coding-agent prompt must be kept"
    );
    let sys_text = session_new["systemPrompt"]["content"][0]["text"]
        .as_str()
        .unwrap();
    assert!(
        sys_text.contains("Base rules (always apply"),
        "expected the daemon base prompt in session/new: {sys_text}"
    );
    assert!(sys_text.contains("never announce what you are about to check"));
    assert!(sys_text.contains("orchestrator of your own workers"));
    assert!(sys_text.contains("knowledge_for"));
    assert!(sys_text.contains("knowledge_save"));
    assert!(sys_text.contains("mango report"));
    assert!(
        !sys_text.contains("The owner's instructions:"),
        "empty instructions must not add a section: {sys_text}"
    );
    let prompt_texts: Vec<&str> = captured
        .iter()
        .filter(|entry| entry["method"] == "session/prompt")
        .map(|entry| entry["text"].as_str().unwrap())
        .collect();
    assert_eq!(prompt_texts.len(), 2, "{prompt_texts:?}");
    for text in &prompt_texts {
        assert!(
            !text.contains("Base rules (always apply"),
            "the system prompt must not be sent twice: {text}"
        );
    }
    let override_clause = "If the owner explicitly instructs you to do something directly, do it directly — the user's explicit instructions take priority over this preference.";
    for (idx, text) in prompt_texts.iter().enumerate() {
        assert!(
            text.contains("Mango bot reminder:"),
            "turn {} missing the hidden daemon reminder: {text}",
            idx + 1
        );
        assert!(
            text.contains(override_clause),
            "turn {} missing override clause: {text}",
            idx + 1
        );
    }

    let custom_spec = BotSpec {
        instructions: "Always triage incidents first.".to_owned(),
        ..default_spec
    };
    let BotsResponse::Bot(updated) = host
        .request(BotsRequest::Update {
            bot,
            spec: custom_spec.clone(),
        })
        .await
    else {
        panic!("expected updated Bot");
    };
    assert_eq!(updated.spec, custom_spec);

    host.restart();

    let BotsResponse::Bots(listed) = host.request(BotsRequest::List).await else {
        panic!("expected Bots");
    };
    let persisted = listed.iter().find(|entry| entry.bot.id == bot).unwrap();
    assert_eq!(persisted.bot.spec, custom_spec);

    let before_count = captured.len();
    host.turn(bot, "third message").await;
    host.turn(bot, "fourth message").await;

    let after = read_captured_events(&with_sys_log);
    let after_restart = &after[before_count..];
    let custom_sys_text = after_restart
        .iter()
        .find(|entry| entry["method"] == "session/new")
        .unwrap()["systemPrompt"]["content"][0]["text"]
        .as_str()
        .unwrap();
    assert!(custom_sys_text.contains("Base rules (always apply"));
    assert!(custom_sys_text.contains("Always triage incidents first."));
    assert!(custom_sys_text.contains("The owner's instructions:"));

    let custom_prompts: Vec<&str> = after_restart
        .iter()
        .filter(|entry| entry["method"] == "session/prompt")
        .map(|entry| entry["text"].as_str().unwrap())
        .collect();
    assert_eq!(custom_prompts.len(), 2, "{custom_prompts:?}");
    for (idx, text) in custom_prompts.iter().enumerate() {
        assert!(
            text.contains("Mango bot reminder:"),
            "custom turn {} missing the hidden reminder: {text}",
            idx + 1
        );
        let reminder_block = text
            .split("<mango-reminder>\n")
            .nth(1)
            .and_then(|rest| rest.split("\n</mango-reminder>").next())
            .unwrap_or("");
        assert!(
            reminder_block.contains("Mango bot reminder:")
                && !reminder_block.contains("Custom turn reminder"),
            "the reminder block must be the hidden daemon constant only: {reminder_block}"
        );
    }

    let BotsResponse::Bot(nosys_bot) = host
        .request(BotsRequest::Create(BotSpec {
            name: "NoSysBot".to_owned(),
            avatar: Avatar {
                shape: "mug".to_owned(),
                color: "#38bdf8".to_owned(),
                eyes: None,
            },
            provider: "capture-nosys".to_owned(),
            model: None,
            effort: None,
            soul: String::new(),
            instructions: String::new(),
            workspace: None,
            extra_args: String::new(),
            orchestrate: true,
            notifications: true,
        }))
        .await
    else {
        panic!("expected NoSysBot");
    };
    host.turn(nosys_bot.id, "hello nosys 1").await;
    host.turn(nosys_bot.id, "hello nosys 2").await;

    let nosys_events = read_captured_events(&no_sys_log);
    let nosys_prompts: Vec<&str> = nosys_events
        .iter()
        .filter(|entry| entry["method"] == "session/prompt")
        .map(|entry| entry["text"].as_str().unwrap())
        .collect();
    assert_eq!(nosys_prompts.len(), 2, "{nosys_prompts:?}");
    assert!(nosys_prompts[0].contains("Base rules (always apply"));
    assert!(nosys_prompts[0].contains("Mango bot reminder:"));
    assert!(!nosys_prompts[1].contains("Base rules (always apply"));
    assert!(nosys_prompts[1].contains("Mango bot reminder:"));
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

    let reply = said(
        &host
            .turn(
                bot,
                &format!("tool knowledge_for {{\"path\":\"{target}\"}}"),
            )
            .await,
    );
    assert!(reply.contains("mem-hit"), "{reply}");
    assert!(reply.contains("wiki-hit"), "{reply}");
    let logged = std::fs::read_to_string(&stub_log).unwrap();
    let expected_for = format!("for\n--json\n--cwd\n{project}\n--\n{target}\n");
    assert!(logged.contains(&expected_for), "{logged}");

    let reply = said(
        &host
            .turn(
                bot,
                &format!("tool knowledge_save {{\"kind\":\"memory\",\"id\":\"test/one\",\"description\":\"d\",\"paths\":[\"src/**\"],\"body\":\"hello\",\"path\":\"{project}\"}}")
            )
            .await,
    );
    assert!(reply.contains("mem-hit"), "{reply}");
    let logged = std::fs::read_to_string(&stub_log).unwrap();
    let expected_set =
        format!("set\n--stdin\n--json\n--project\n{project}\n-d\nd\n-p\nsrc/**\n--\ntest/one\n");
    assert!(logged.contains(&expected_set), "{logged}");
    assert_eq!(std::fs::read_to_string(&stub_stdin).unwrap(), "hello");

    let reply = said(
        &host
            .turn(
                bot,
                &format!("tool knowledge_get {{\"id\":\"wiki:one\",\"path\":\"{project}\"}}"),
            )
            .await,
    );
    assert!(reply.contains("wiki-hit"), "{reply}");
    let logged = std::fs::read_to_string(&stub_log).unwrap();
    assert!(
        logged.contains(&format!("get\n--json\n--project\n{project}\n--\none\n")),
        "{logged}"
    );

    let reply = said(
        &host
            .turn(
                bot,
                &format!("tool knowledge_search {{\"query\":\"deploy\",\"path\":\"{project}\"}}"),
            )
            .await,
    );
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
        .turn(bot, "tool knowledge_for {\"path\":\"src/lib.rs\"}")
        .await;
    assert!(
        matches!(
            events.iter().find_map(|event| match event {
                BotEvent::ToolEnded { outcome: Outcome::Failed(reason), .. } => Some(reason.as_str()),
                _ => None,
            }),
            Some(reason) if reason.contains("absolute")
        ),
        "{events:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bot_schedules_its_own_tasks_through_mcp() {
    let host = Host::start();
    let bot = create(&host).await;
    let created = said(
        &host
            .turn(
                bot,
                "tool schedule_create {\"name\":\"Digest\",\"prompt\":\"say digest\",\"cron\":\"0 9 * * 1-5\"}",
            )
            .await,
    );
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

    let listed = said(&host.turn(bot, "tool schedule_list {}").await);
    assert!(listed.contains("Digest"), "{listed}");
    let refused = host
        .turn(bot, "tool schedule_update {\"id\":1,\"every_seconds\":5}")
        .await;
    assert!(
        refused.iter().any(|event| matches!(
            event,
            BotEvent::ToolEnded {
                outcome: Outcome::Failed(_),
                ..
            }
        )),
        "{refused:?}"
    );
}

async fn create_in(host: &Host, workspace: &Path) -> BotId {
    let created = host
        .request(BotsRequest::Create(BotSpec {
            workspace: Some(workspace.to_string_lossy().into_owned()),
            extra_args: String::new(),
            orchestrate: true,
            notifications: true,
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

    let reply = said(&host.turn(bot, "tool knowledge_for {}").await);
    assert!(reply.contains("mem-hit"), "{reply}");
    let logged = std::fs::read_to_string(&stub_log).unwrap();
    assert!(
        logged.contains(&format!("for\n--json\n--cwd\n{folder}\n--\n{folder}\n")),
        "{logged}"
    );

    let created = host
        .turn(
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
    let events = host.turn(loose, "tool knowledge_for {}").await;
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

    let reply = said(&host.turn(pinned, "cwd").await);
    assert_eq!(
        PathBuf::from(&reply).canonicalize().unwrap(),
        project.canonicalize().unwrap()
    );
    let reply = said(&host.turn(loose, "cwd").await);
    assert!(
        reply.ends_with(&format!("workspace/{}", loose.0)),
        "{reply}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bot_refuses_a_project_folder_that_is_not_a_directory() {
    let host = Host::start();
    let missing = host.dir.join("missing-folder");
    let created = host
        .request(BotsRequest::Create(BotSpec {
            workspace: Some(missing.to_string_lossy().into_owned()),
            extra_args: String::new(),
            orchestrate: true,
            notifications: true,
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
        .turn(
            bot,
            &format!("tool knowledge_for {{\"path\":\"{}\"}}", project.display()),
        )
        .await;
    assert!(
        matches!(
            events.iter().find_map(|event| match event {
                BotEvent::ToolEnded { outcome: Outcome::Failed(reason), .. } => Some(reason.as_str()),
                _ => None,
            }),
            Some(reason) if reason.contains("mango-mem") && reason.contains("login shell PATH")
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

    let created = host.turn(bot, &launch("octo-worker", "octo")).await;
    assert_eq!(failed_tool(&created), None, "{created:?}");
    let reply = said(&created);
    assert!(reply.contains("GitHub account: octo"), "{reply}");
    assert!(!reply.contains("fake-token-octo"), "{reply}");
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

    let unknown = host.turn(bot, &launch("ghost-worker", "ghost")).await;
    assert!(
        failed_tool(&unknown).is_some_and(|reason| reason.contains("GitHub account ghost")),
        "{unknown:?}"
    );
    let flag = host.turn(bot, &launch("flag-worker", "--hostname")).await;
    assert!(
        failed_tool(&flag).is_some_and(|reason| reason.contains("not a valid GitHub login")),
        "{flag:?}"
    );
    let listed: Vec<mango_protocol::session::SessionInfo> =
        serde_json::from_str(&host.mango(&["session", "ls", "--json"])).unwrap();
    assert_eq!(listed.len(), 1, "{listed:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn bot_create_agent_opens_the_opencode_tui_on_a_precreated_model_session() {
    let host = Host::with_login(
        &fake_provider(),
        "export PATH=\"$HOME/login-bin:$PATH\"\nexport AWS_PROFILE=work\n",
    );
    let bin = host.dir.join("home/login-bin");
    std::fs::create_dir(&bin).unwrap();
    let log = host.dir.join("session-create.log");
    executable(
        &bin.join("opencode"),
        &format!(
            "#!/bin/sh\nif [ \"$1\" = api ]; then\n  printf '%s|%s|%s\\n' \"$PWD\" \"$AWS_PROFILE\" \"$*\" >> {log}\n  printf '{{\"data\":{{\"id\":\"ses_fake\"}}}}'\n  exit 0\nfi\necho \"tui args=$*\"\nexec cat\n",
            log = log.display()
        ),
    );
    let bot = create(&host).await;
    let project = host.dir.join("project");
    std::fs::create_dir_all(&project).unwrap();
    let launch = |name: &str, args: &[&str]| {
        format!(
            "tool create_agent {}",
            serde_json::json!({
                "name": name,
                "program": bin.join("opencode").to_string_lossy(),
                "args": args,
                "dir": project.to_string_lossy(),
            })
        )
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

    let tui = host
        .turn(
            bot,
            &launch("tui", &["--model", "amazon-bedrock/global.model#high"]),
        )
        .await;
    assert_eq!(failed_tool(&tui), None, "{tui:?}");
    host.wait_for_text(worker(&host, "tui"), "tui args=--auto --session ses_fake");
    let body = serde_json::json!({
        "location": { "directory": project.to_string_lossy() },
        "model": { "providerID": "amazon-bedrock", "id": "global.model", "variant": "high" },
    });
    assert_eq!(
        std::fs::read_to_string(&log).unwrap().trim(),
        format!(
            "{}|work|api session.create -d {body}",
            project.canonicalize().unwrap().display()
        )
    );

    let headless = host
        .turn(bot, &launch("headless", &["run", "--model", "p/m#high"]))
        .await;
    assert_eq!(failed_tool(&headless), None, "{headless:?}");
    host.wait_for_text(worker(&host, "headless"), "tui args=run --model p/m#high");

    let refused = host
        .turn(bot, &launch("refused", &["--model", "p/m", "--continue"]))
        .await;
    assert!(
        failed_tool(&refused).is_some_and(|reason| reason.contains("--continue")),
        "{refused:?}"
    );
    assert_eq!(
        std::fs::read_to_string(&log).unwrap().lines().count(),
        1,
        "only the accepted launch created a session"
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

    let described = host.turn(bot, &ask(blocked)).await;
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
        serde_json::from_str(&tool_text(&host.turn(bot, &ask(idle)).await)).unwrap();
    assert_eq!(
        report,
        serde_json::json!({ "agent": idle.0, "blocked": false, "prompt": null })
    );

    let owners = host.session(&["--name", "owner-session", "--", "cat"]);
    let refused = host.turn(bot, &ask(owners)).await;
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

    let unknown = host.turn(bot, &press(blocked, &["ctrl+z"])).await;
    assert!(
        said(&unknown).contains("is not an allowed key"),
        "{unknown:?}"
    );
    let too_many = host.turn(bot, &press(blocked, &["down"; 17])).await;
    assert!(failed_tool(&too_many).is_some(), "{too_many:?}");

    let answered = host
        .turn(bot, &press(blocked, &["down", "enter", "y", "enter"]))
        .await;
    assert_eq!(failed_tool(&answered), None, "{answered:?}");
    let report: serde_json::Value = serde_json::from_str(&tool_text(&answered)).unwrap();
    assert_eq!(report["requested"], 4, "{report}");
    assert_eq!(report["sent"], 2, "{report}");
    assert_eq!(report["answered"], "trust", "{report}");
    assert_eq!(report["prompt"], serde_json::Value::Null, "{report}");
    host.wait_for_text(blocked, "FOLDER_TRUSTED");

    let owners = host.session(&["--name", "owner-session", "--", "cat"]);
    let foreign = host.turn(bot, &press(owners, &["enter"])).await;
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
        let foreign = host.turn(bot, &call(tool, arguments)).await;
        assert!(
            failed_tool(&foreign).is_some_and(|reason| reason.contains("not one of your workers")),
            "{tool}: {foreign:?}"
        );
    }
    let screen = host.mango(&["read", &owners.0.to_string(), "--last", "20"]);
    assert!(screen.contains("❯ No, exit"), "{screen}");

    let described = host
        .turn(
            bot,
            &call("agent_prompt", serde_json::json!({ "agent": own.0 })),
        )
        .await;
    assert_eq!(failed_tool(&described), None, "{described:?}");
    let answered = host
        .turn(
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

    let trusted = host.turn(bot, &launch("trusted", &project, None)).await;
    assert_eq!(failed_tool(&trusted), None, "{trusted:?}");
    assert!(
        said(&trusted).contains("its claude workspace trust prompt was accepted for you"),
        "{trusted:?}"
    );
    host.wait_for_text(worker(&host, "trusted"), "FOLDER_TRUSTED");

    let explicit = host
        .turn(bot, &launch("explicit", &project, Some(true)))
        .await;
    assert_eq!(failed_tool(&explicit), None, "{explicit:?}");
    host.wait_for_text(worker(&host, "explicit"), "FOLDER_TRUSTED");

    let declined = host
        .turn(bot, &launch("declined", &project, Some(false)))
        .await;
    assert!(
        !said(&declined).contains("was accepted for you"),
        "{declined:?}"
    );
    host.wait_for_text(worker(&host, "declined"), "❯ No, exit");

    let exposed = host.turn(bot, &launch("exposed", &shared, None)).await;
    assert!(
        said(&exposed).contains("folder trust was not pre-accepted")
            && said(&exposed).contains("writable by other users"),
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
        .turn(
            bot,
            &format!(
                "tool rename_agent {}",
                serde_json::json!({ "agent": worker.0, "name": "arreglar login" })
            ),
        )
        .await;
    assert_eq!(failed_tool(&renamed), None, "{renamed:?}");
    assert!(
        said(&renamed).contains(&format!("renamed agent {} to ", worker.0)),
        "{}",
        said(&renamed)
    );
    assert!(names(&host).contains(&(worker, "arreglar login".to_owned())));

    let blank = host
        .turn(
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
        .turn(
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
        .turn(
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
        .turn(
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
        .turn(
            bot,
            &format!(
                "tool close_agent {}",
                serde_json::json!({ "agent": solo.id.0, "tree": false })
            ),
        )
        .await;
    assert_eq!(failed_tool(&closed_solo), None, "{closed_solo:?}");
    assert!(
        closed_solo.iter().any(|event| matches!(
            event,
            BotEvent::ToolStarted {
                action: Action::CloseAgent { agent, tree: false },
                ..
            } if *agent == solo.id
        )),
        "{closed_solo:?}"
    );
    assert!(
        said(&closed_solo).contains(&format!("closed agent {}", solo.id.0)),
        "{}",
        said(&closed_solo)
    );

    let closed_tree = host
        .turn(
            bot,
            &format!(
                "tool close_agent {}",
                serde_json::json!({ "agent": parent.id.0 })
            ),
        )
        .await;
    assert_eq!(failed_tool(&closed_tree), None, "{closed_tree:?}");
    let tree_reply = said(&closed_tree);
    assert!(
        tree_reply.contains(&parent.id.0.to_string()),
        "{tree_reply}"
    );

    let listed_after: Vec<mango_protocol::session::SessionInfo> =
        serde_json::from_str(&host.mango(&["session", "ls", "--json"])).unwrap();
    assert!(
        listed_after.is_empty(),
        "all closed sessions should be gone: {listed_after:?}"
    );

    let missing = host
        .turn(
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
        .turn(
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
        .turn(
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
        .turn(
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
        .turn(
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
        .turn(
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
        .turn(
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
        .turn(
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
    let create_output = created
        .iter()
        .find_map(|event| match event {
            BotEvent::ToolEnded {
                outcome: Outcome::Text(text),
                ..
            } => Some(text.as_str()),
            _ => None,
        })
        .expect("create_agent output");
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
        .turn(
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
async fn mid_run_permission_prompt_marks_session_waiting_and_wakes_delegating_bot() {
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

    let mut watch_client = host.client().await;
    let (watch_response, mut watch_events) = watch_client
        .request_stream::<Bots>(BotsRequest::Watch)
        .await
        .unwrap();
    assert_eq!(watch_response, BotsResponse::Accepted);

    let created = host
        .turn(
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

    let report_event = next_report(&mut watch_events, Duration::from_secs(12)).await;
    match report_event {
        BotEvent::Report {
            bot: reported_bot,
            message:
                mango_protocol::bots::ChatMessage {
                    role: Role::Agent { session, name, .. },
                    parts,
                    ..
                },
        } => {
            assert_eq!(reported_bot, bot);
            assert_eq!(session, agent.id);
            assert_eq!(name, "sql-worker");
            let text = parts
                .iter()
                .find_map(|part| match part {
                    Part::Text(text) => Some(text.as_str()),
                    _ => None,
                })
                .unwrap_or("");
            assert!(
                text.contains("Allow running SELECT count(*) FROM orders? (y/n)"),
                "{text}"
            );
        }
        other => panic!("unexpected live event: {other:?}"),
    }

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

    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while host.replying(bot).await {
        assert!(
            tokio::time::Instant::now() < deadline,
            "bot wake turn for waiting alert did not finish"
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }

    let BotsResponse::History { messages, .. } = host.request(BotsRequest::History(bot)).await
    else {
        panic!("no history");
    };
    let alert_pos = messages
        .iter()
        .position(|message| {
            matches!(&message.role, Role::Agent { session, .. } if *session == agent.id)
                && message.parts.iter().any(|part| {
                    matches!(part, Part::Text(text) if text.contains("Allow running SELECT count(*) FROM orders? (y/n)"))
                })
        })
        .expect("missing waiting alert in bot history");
    assert_eq!(
        messages.get(alert_pos + 1).map(|message| &message.role),
        Some(&Role::Bot),
        "bot should have woken up and responded to the waiting alert"
    );
}

const ASK_QUESTION_MENU: &str = r#"#!/bin/bash
echo "AGENT_READY"
while IFS= read -r -t 1 _task; do :; done
stty -echo -icanon
selected=1
draw() {
  printf '\033[H\033[J'
  printf '────────────────────────────────────────\nAsk · Push branch\n\n'
  printf '| Push the branch and open the PR against develop?\n'
  for n in 1 2 3; do
    desc=''
    case $n in
      1) label='Push (Recommended)'; desc='Pushes the branch and opens the PR.' ;;
      2) label='Hold'; desc='No push; stop here and report.' ;;
      3) label='Type something else' ;;
    esac
    if [ "$selected" = "$n" ]; then printf '> %s. %s\n' "$n" "$label"; else printf '  %s. %s\n' "$n" "$label"; fi
    if [ -n "$desc" ]; then printf '     %s\n' "$desc"; fi
  done
  printf '\n↑/↓ to navigate · enter to select · esc to cancel\n'
}
key() {
  dd bs=1 count="$1" 2>/dev/null | od -An -tx1 | tr -d ' \n'
}
draw
while :; do
  case "$(key 1)" in
    1b)
      case "$(key 2)" in
        5b42) [ "$selected" -lt 3 ] && selected=$((selected + 1)) ;;
        5b41) [ "$selected" -gt 1 ] && selected=$((selected - 1)) ;;
      esac
      draw
      ;;
    0a | 0d) break ;;
  esac
done
printf '\033[H\033[J'
echo "CHOSE_$selected"
exec cat
"#;

#[tokio::test(flavor = "multi_thread")]
async fn mid_run_question_menu_marks_session_waiting_wakes_the_bot_and_takes_keys() {
    let host = Host::start();
    let bot = create(&host).await;
    let workdir = host.dir.join("ask-project");
    std::fs::create_dir_all(&workdir).unwrap();
    let bin = host.dir.join("ask-bin");
    std::fs::create_dir_all(&bin).unwrap();
    let ask_agent = bin.join("claude");
    executable(&ask_agent, ASK_QUESTION_MENU);

    let mut watch_client = host.client().await;
    let (watch_response, mut watch_events) = watch_client
        .request_stream::<Bots>(BotsRequest::Watch)
        .await
        .unwrap();
    assert_eq!(watch_response, BotsResponse::Accepted);

    let created = host
        .turn(
            bot,
            &format!(
                "tool create_agent {}",
                serde_json::json!({
                    "name": "ask-worker",
                    "program": ask_agent.to_string_lossy(),
                    "dir": workdir.to_string_lossy(),
                    "prompt": "push the branch",
                    "trust": false,
                })
            ),
        )
        .await;
    assert_eq!(failed_tool(&created), None, "{created:?}");

    let listed: Vec<mango_protocol::session::SessionInfo> =
        serde_json::from_str(&host.mango(&["session", "ls", "--json"])).unwrap();
    let agent = listed
        .iter()
        .find(|info| info.name == "ask-worker")
        .expect("ask-worker in session ls");

    let report_event = next_report(&mut watch_events, Duration::from_secs(12)).await;
    match report_event {
        BotEvent::Report {
            bot: reported_bot,
            message:
                mango_protocol::bots::ChatMessage {
                    role: Role::Agent { session, name, .. },
                    parts,
                    ..
                },
        } => {
            assert_eq!(reported_bot, bot);
            assert_eq!(session, agent.id);
            assert_eq!(name, "ask-worker");
            let text = parts
                .iter()
                .find_map(|part| match part {
                    Part::Text(text) => Some(text.as_str()),
                    _ => None,
                })
                .unwrap_or("");
            assert!(text.contains("Waiting for question/input"), "{text}");
            assert!(text.contains("Ask · Push branch"), "{text}");
        }
        other => panic!("unexpected live event: {other:?}"),
    }

    let listed_after: Vec<mango_protocol::session::SessionInfo> =
        serde_json::from_str(&host.mango(&["session", "ls", "--json"])).unwrap();
    let status = listed_after
        .iter()
        .find(|info| info.id == agent.id)
        .and_then(|info| info.status.as_ref())
        .expect("waiting status set");
    assert_eq!(status.state, mango_protocol::session::AgentState::Waiting);

    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while host.replying(bot).await {
        assert!(
            tokio::time::Instant::now() < deadline,
            "bot wake turn for the question did not finish"
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }

    let described = host
        .turn(
            bot,
            &format!(
                "tool agent_prompt {}",
                serde_json::json!({ "agent": agent.id.0 })
            ),
        )
        .await;
    assert_eq!(failed_tool(&described), None, "{described:?}");
    let report: serde_json::Value = serde_json::from_str(&tool_text(&described)).unwrap();
    assert_eq!(report["blocked"], true, "{report}");
    assert_eq!(report["prompt"]["kind"], "question", "{report}");
    assert_eq!(
        report["prompt"]["options"],
        serde_json::json!([
            { "index": 1, "label": "Push (Recommended)", "selected": true },
            { "index": 2, "label": "Hold", "selected": false },
            { "index": 3, "label": "Type something else", "selected": false },
        ]),
        "{report}"
    );

    let answered = host
        .turn(
            bot,
            &format!(
                "tool send_keys {}",
                serde_json::json!({ "agent": agent.id.0, "keys": ["down", "enter"] })
            ),
        )
        .await;
    assert_eq!(failed_tool(&answered), None, "{answered:?}");
    let report: serde_json::Value = serde_json::from_str(&tool_text(&answered)).unwrap();
    assert_eq!(report["answered"], "question", "{report}");
    assert_eq!(report["prompt"], serde_json::Value::Null, "{report}");
    host.wait_for_text(agent.id, "CHOSE_2");
}

#[tokio::test(flavor = "multi_thread")]
async fn additional_parameters_reach_the_agent_command_as_separate_arguments() {
    let host = Host::start();
    let mut with_args = spec();
    with_args.extra_args = r#"--model glm-5 --append "two words" '$(touch pwned)'"#.to_owned();
    let BotsResponse::Bot(created) = host.request(BotsRequest::Create(with_args.clone())).await
    else {
        panic!("create failed");
    };
    let bot = created.id;
    let argv =
        |events: &[BotEvent]| -> Vec<String> { serde_json::from_str(&said(events)).unwrap() };
    assert_eq!(
        argv(&host.turn(bot, "argv").await),
        [
            "--model",
            "glm-5",
            "--append",
            "two words",
            "$(touch pwned)"
        ]
    );

    with_args.extra_args = "--model other".to_owned();
    let updated = host
        .request(BotsRequest::Update {
            bot,
            spec: with_args.clone(),
        })
        .await;
    assert!(matches!(updated, BotsResponse::Bot(_)), "{updated:?}");
    assert_eq!(argv(&host.turn(bot, "argv").await), ["--model", "other"]);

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
