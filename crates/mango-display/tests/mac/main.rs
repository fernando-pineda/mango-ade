#![cfg(target_os = "macos")]

use std::fs::DirBuilder;
use std::io::Cursor;
use std::net::SocketAddr;
use std::os::unix::fs::DirBuilderExt;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use mango_client::{Client, ClientError};
use mango_daemon::{Callers, DaemonConfig, Evidence, Services, serve_until};
use mango_display::family::{
    Action, ActionOutput, Check, Click, Display, DisplayError, DisplayEvent, DisplayRequest,
    DisplayResponse, OwnerInput, PageInfo, Point, Surface, TabId, Target, WatchId,
};
use mango_display::{DisplayService, LoginPath};
use mango_protocol::RequestError;
use mango_protocol::session::{SessionId, SessionKey};
use mango_test_support::{Guard, Owner, is_alive};
use mango_transport::{IdentityError, IdentitySource, LocalNode, UserId};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use xkeysym::{Keysym, key};

const IDLE_NEVER: Duration = Duration::from_secs(24 * 60 * 60);
const EVENT_TIMEOUT: Duration = Duration::from_secs(20);
const GREEN: [u8; 3] = [0, 128, 0];
const SESSION: SessionId = SessionId(7);
const SESSION_KEY: &str = "session";
const CHROME: &str = "Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const FORM: &str = r#"<html><body style="margin:0;background:#fff">
<form id="f" onsubmit="event.preventDefault();
  document.body.style.background = (a.value == 'user' && b.value == 'pass') ? 'green' : 'red';">
<input id="a" style="position:absolute;left:0;top:0;width:200px;height:40px">
<input id="b" style="position:absolute;left:0;top:60px;width:200px;height:40px">
<button type="submit" style="position:absolute;left:0;top:120px">go</button>
</form></body></html>"#;
const ALERT: &str = r#"<html><body style="margin:0"><script>
alert('hello'); document.body.style.background = 'green';
</script></body></html>"#;
const POPUP: &str = r##"<html><body style="margin:0;background:#fff">
<a href="#" onclick="window.open('about:blank').document.write('<body style=background:green>'); return false"
   style="position:absolute;left:0;top:0;width:300px;height:100px;display:block">open</a>
</body></html>"##;

const EDITOR: &str = r#"<html><body style="margin:0;background:#fff">
<textarea id="t" style="position:absolute;left:0;top:0;width:300px;height:100px"
  oninput="document.body.style.background = t.value == 'X' ? 'green' : 'red'">hello world</textarea>
</body></html>"#;
const SHIFTED: &str = r#"<html><body style="margin:0;background:#fff">
<input id="i" style="position:absolute;left:0;top:0;width:300px;height:40px"
  oninput="document.body.style.background = i.value == 'A!' ? 'green' : '#fff'">
</body></html>"#;
const SELECTABLE: &str = r#"<html><body style="margin:0;background:#fff;font-size:32px"
  onmouseup="document.body.style.background = getSelection().toString().length > 3 ? 'green' : 'red'">
<p style="margin:0;position:absolute;left:0;top:0;white-space:nowrap">select this whole line of text</p>
</body></html>"#;
const POPUP_ALERT: &str = r##"<html><body style="margin:0;background:#fff">
<a href="#" onclick="var w = window.open('about:blank'); w.document.write('<body style=background:green>'); w.alert('x'); return false"
   style="position:absolute;left:0;top:0;width:300px;height:100px;display:block">open</a>
</body></html>"##;

const OWNER_TYPED: &str = r#"<html><body style="margin:0;background:#fff">
<input id="i" autofocus style="position:absolute;left:0;top:0;width:300px;height:40px"
  oninput="document.body.style.background = i.value == '/@' ? 'green' : '#fff'">
</body></html>"#;
const OWNER_PASTE: &str = r#"<html><head><meta charset="utf-8"></head><body style="margin:0;background:#fff">
<textarea id="t" autofocus style="position:absolute;left:0;top:0;width:400px;height:200px"
  oninput="document.body.style.background = t.value == 'user@example.com\nhello@world\tcafé' ? 'green' : '#fff'"></textarea>
</body></html>"#;

struct LocalOwner;

impl IdentitySource for LocalOwner {
    async fn local(&self) -> Result<LocalNode, IdentityError> {
        Ok(LocalNode {
            user: UserId(1),
            ipv4: std::net::Ipv4Addr::LOCALHOST,
        })
    }

    async fn whois(&self, _peer: SocketAddr) -> Result<Option<UserId>, IdentityError> {
        Ok(None)
    }
}

struct KeyedCallers;

impl Callers for KeyedCallers {
    fn examine(&self, _pid: u32) -> Evidence {
        Evidence::None
    }

    fn session_with_key(&self, key: &SessionKey) -> Option<SessionId> {
        (key.0 == SESSION_KEY).then_some(SESSION)
    }
}

struct Harness {
    client: Client,
    socket: PathBuf,
    guard: Guard,
    _service: DisplayService,
    _shutdown: oneshot::Sender<()>,
    dir: PathBuf,
}

impl Harness {
    async fn start() -> Option<Self> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "mango-mac-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        DirBuilder::new().mode(0o700).create(&dir).unwrap();
        let socket = dir.join("mango.sock");
        let no_login_path: LoginPath = Arc::new(|| Box::pin(async { None }));
        let (timeline, _) = tokio::sync::mpsc::unbounded_channel();
        let (browser_opened, _) = tokio::sync::mpsc::unbounded_channel();
        let service = DisplayService::new(
            dir.join("state"),
            dir.join("bots"),
            IDLE_NEVER,
            no_login_path,
            timeline,
            browser_opened,
        )
        .await
        .unwrap();
        let services = Services::new()
            .with(service.clone())
            .unwrap()
            .identify_with(KeyedCallers);
        let (shutdown, stopped) = oneshot::channel::<()>();
        let config = DaemonConfig {
            socket: socket.clone(),
            quic_port: None,
        };
        tokio::spawn(serve_until(config, LocalOwner, services, async {
            let _ = stopped.await;
        }));
        for _ in 0..500 {
            if socket.exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let mut client = Client::connect_unix(&socket).await.unwrap();
        let DisplayResponse::Doctor(report) = client
            .request::<Display>(DisplayRequest::Doctor)
            .await
            .unwrap()
        else {
            panic!("doctor failed");
        };
        if report.ready {
            let owner = Owner::new(&dir, &socket, &chrome());
            return Some(Self {
                client,
                guard: Guard::start("teardown_guard", &owner),
                socket,
                _service: service,
                _shutdown: shutdown,
                dir,
            });
        }
        assert!(
            std::env::var_os("CI").is_some(),
            "display stack missing: {report:?}"
        );
        eprintln!("skipping, display stack missing on CI: {report:?}");
        None
    }

    fn logs(&self) -> String {
        let displays = self.dir.join("state").join("displays");
        std::fs::read_dir(displays)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| std::fs::read_to_string(entry.path().join("apps.log")).ok())
            .collect::<Vec<_>>()
            .join("\n---\n")
    }

    async fn request(&mut self, request: DisplayRequest) -> DisplayResponse {
        self.client.request::<Display>(request).await.unwrap()
    }

    async fn open(&mut self, target: Target, html: &str, profile: Option<&str>) {
        let url = format!("data:text/html;base64,{}", STANDARD.encode(html));
        let opened = self
            .request(DisplayRequest::OpenUrl {
                target,
                url,
                profile: profile.map(str::to_owned),
            })
            .await;
        assert_eq!(opened, DisplayResponse::Opened);
        let pid = self.pid(target).await;
        self.guard.adopt(pid);
    }

    async fn act(&mut self, target: Target, action: Action) -> ActionOutput {
        match self.request(DisplayRequest::Act { target, action }).await {
            DisplayResponse::Acted(output) => output,
            other => panic!("act failed: {other:?}\n{}", self.logs()),
        }
    }

    async fn pixel(&mut self, target: Target, at: Point) -> [u8; 3] {
        let ActionOutput::Screenshot(shot) = self.act(target, Action::Screenshot).await else {
            panic!("no screenshot");
        };
        let mut decoder = png::Decoder::new(Cursor::new(shot.png));
        decoder.set_transformations(png::Transformations::EXPAND);
        let mut reader = decoder.read_info().unwrap();
        let mut buffer = vec![0; reader.output_buffer_size().unwrap()];
        let info = reader.next_frame(&mut buffer).unwrap();
        assert_eq!((info.width, info.height), (1280, 800));
        let channels = info.line_size / info.width as usize;
        let start = (usize::from(at.y) * info.width as usize + usize::from(at.x)) * channels;
        [buffer[start], buffer[start + 1], buffer[start + 2]]
    }

    async fn becomes(&mut self, target: Target, at: Point, color: [u8; 3]) {
        let deadline = tokio::time::Instant::now() + EVENT_TIMEOUT;
        loop {
            let seen = self.pixel(target, at).await;
            if seen == color {
                return;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "pixel {at:?} is {seen:?}, not {color:?}\n{}",
                self.logs()
            );
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    async fn pid(&mut self, target: Target) -> u32 {
        let DisplayResponse::Displays(displays) = self.request(DisplayRequest::List).await else {
            panic!("list failed");
        };
        let display = displays
            .into_iter()
            .find(|display| display.target == target)
            .unwrap_or_else(|| panic!("no display for {target:?}"));
        let Surface::Chrome { pid } = display.surface else {
            panic!("not a browser display: {display:?}");
        };
        pid
    }

    async fn close(&mut self, target: Target) {
        assert_eq!(
            self.request(DisplayRequest::Close { target }).await,
            DisplayResponse::Closed
        );
    }

    async fn watch(
        &self,
        target: Target,
    ) -> (WatchId, tokio::sync::mpsc::UnboundedReceiver<DisplayEvent>) {
        self.watch_tab(target, None).await
    }

    async fn watch_tab(
        &self,
        target: Target,
        tab: Option<TabId>,
    ) -> (WatchId, tokio::sync::mpsc::UnboundedReceiver<DisplayEvent>) {
        let mut client = Client::connect_unix(&self.socket).await.unwrap();
        let (sender, events) = tokio::sync::mpsc::unbounded_channel();
        let (started, watching) = oneshot::channel();
        tokio::spawn(async move {
            let (response, mut stream) = client
                .request_stream::<Display>(DisplayRequest::Watch { target, tab })
                .await
                .unwrap();
            started.send(response).unwrap();
            while let Some(event) = stream.next().await {
                if sender.send(event.unwrap()).is_err() {
                    return;
                }
            }
        });
        let response = watching.await.unwrap();
        let DisplayResponse::Watching(watch) = response else {
            panic!("watch failed: {response:?}");
        };
        (watch, events)
    }

    async fn type_as_owner(&mut self, watch: WatchId, modifier: Keysym, character: Keysym) {
        let taken = self
            .request(DisplayRequest::Control { watch, take: true })
            .await;
        assert_eq!(taken, DisplayResponse::Controlled);
        for (keysym, pressed) in [
            (modifier, true),
            (character, true),
            (character, false),
            (modifier, false),
        ] {
            let input = OwnerInput::Key {
                keysym: keysym.raw(),
                pressed,
            };
            let delivered = self.request(DisplayRequest::Input { watch, input }).await;
            assert_eq!(delivered, DisplayResponse::Delivered);
        }
    }
}

impl Drop for Harness {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn agent(id: u64) -> Target {
    Target::Agent(SessionId(id))
}

fn at(x: u16, y: u16) -> Point {
    Point { x, y }
}

async fn gone(pid: u32) {
    for _ in 0..200 {
        if !is_alive(pid) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("browser {pid} still runs");
}

#[tokio::test]
async fn resize_changes_the_page_size_and_restarts_the_stream() {
    let Some(mut harness) = Harness::start().await else {
        return;
    };
    harness.open(agent(1), FORM, None).await;
    let (_, mut events) = harness.watch(agent(1)).await;
    next_frame(&mut events).await;
    let resized = harness
        .request(DisplayRequest::Resize {
            target: agent(1),
            width: 1001,
            height: 701,
        })
        .await;
    assert_eq!(
        resized,
        DisplayResponse::Resized {
            width: 1000,
            height: 700
        }
    );
    let ActionOutput::Screenshot(shot) = harness.act(agent(1), Action::Screenshot).await else {
        panic!("no screenshot");
    };
    assert_eq!((shot.width, shot.height), (1000, 700));
    assert_eq!(png_size(&shot.png), (1000, 700));
    let click = Click {
        at: Some(at(1100, 20)),
        modifiers: None,
    };
    assert!(matches!(
        harness
            .request(DisplayRequest::Act {
                target: agent(1),
                action: Action::LeftClick(click),
            })
            .await,
        DisplayResponse::Error(DisplayError::InvalidAction(_))
    ));
    loop {
        let frame = next_frame(&mut events).await;
        if frame.key && has_sps(&frame.data) {
            break;
        }
    }
    harness.close(agent(1)).await;
}

fn png_size(png: &[u8]) -> (u32, u32) {
    let info = png::Decoder::new(Cursor::new(png)).read_info().unwrap();
    (info.info().width, info.info().height)
}

#[test]
#[ignore = "started by each test harness to end its browsers"]
fn teardown_guard() {
    mango_test_support::guard();
}

fn chrome() -> PathBuf {
    let home = PathBuf::from(std::env::var_os("HOME").unwrap());
    [PathBuf::from("/"), home]
        .into_iter()
        .map(|root| root.join(CHROME))
        .find(|candidate| candidate.is_file())
        .unwrap()
}

fn key(combo: &str) -> Action {
    Action::Key {
        combo: combo.to_owned(),
        repeat: 1,
    }
}

fn click(x: u16, y: u16) -> Action {
    Action::LeftClick(Click {
        at: Some(at(x, y)),
        modifiers: None,
    })
}

#[tokio::test]
async fn select_all_then_typing_replaces_the_text_with_control_or_command() {
    let Some(mut harness) = Harness::start().await else {
        return;
    };
    for combo in ["ctrl+a", "super+a"] {
        harness.open(agent(1), EDITOR, None).await;
        harness.act(agent(1), click(150, 50)).await;
        harness.act(agent(1), key(combo)).await;
        harness.act(agent(1), Action::Type("X".to_owned())).await;
        harness.becomes(agent(1), at(600, 600), GREEN).await;
    }
    harness.close(agent(1)).await;
}

#[tokio::test]
async fn shift_types_the_shifted_character() {
    let Some(mut harness) = Harness::start().await else {
        return;
    };
    harness.open(agent(1), SHIFTED, None).await;
    harness.act(agent(1), click(150, 20)).await;
    harness.act(agent(1), key("shift+a")).await;
    harness.act(agent(1), key("shift+1")).await;
    harness.becomes(agent(1), at(600, 600), GREEN).await;
    harness.close(agent(1)).await;
}

#[tokio::test]
async fn a_drag_selects_text() {
    let Some(mut harness) = Harness::start().await else {
        return;
    };
    harness.open(agent(1), SELECTABLE, None).await;
    let drag = Action::LeftClickDrag {
        start: at(2, 20),
        end: at(300, 20),
        modifiers: None,
    };
    harness.act(agent(1), drag).await;
    harness.becomes(agent(1), at(600, 600), GREEN).await;
    harness.close(agent(1)).await;
}

#[tokio::test]
async fn an_alert_in_a_new_popup_is_accepted() {
    let Some(mut harness) = Harness::start().await else {
        return;
    };
    harness.open(agent(1), POPUP_ALERT, None).await;
    harness.act(agent(1), click(20, 20)).await;
    harness.becomes(agent(1), at(600, 600), GREEN).await;
    harness.close(agent(1)).await;
}

#[tokio::test]
async fn a_session_acts_only_on_its_own_display() {
    let Some(mut harness) = Harness::start().await else {
        return;
    };
    let mut session =
        Client::connect_unix_as(&harness.socket, Some(SessionKey(SESSION_KEY.to_owned())))
            .await
            .unwrap();
    for target in [agent(8), Target::Owner] {
        let refused = session
            .request::<Display>(DisplayRequest::Act {
                target,
                action: Action::Screenshot,
            })
            .await;
        assert!(
            matches!(
                &refused,
                Err(ClientError::Failure(RequestError::Refused(reason)))
                    if reason == "session 7 may use only its own display"
            ),
            "{refused:?}"
        );
    }
    let own = session
        .request::<Display>(DisplayRequest::Act {
            target: Target::Agent(SESSION),
            action: Action::Screenshot,
        })
        .await
        .unwrap();
    let pid = harness.pid(Target::Agent(SESSION)).await;
    harness.guard.adopt(pid);
    assert!(
        matches!(own, DisplayResponse::Acted(ActionOutput::Screenshot(_))),
        "{own:?}"
    );
    harness.close(Target::Agent(SESSION)).await;
    gone(pid).await;
}

#[tokio::test]
async fn the_owner_types_characters_that_need_shift_or_option() {
    let Some(mut harness) = Harness::start().await else {
        return;
    };
    harness.open(agent(1), OWNER_TYPED, None).await;
    harness.act(agent(1), click(150, 20)).await;
    let (watch, _events) = harness.watch(agent(1)).await;
    harness
        .type_as_owner(watch, Keysym::from(key::Shift_L), Keysym::from(key::slash))
        .await;
    harness
        .type_as_owner(watch, Keysym::from(key::Alt_L), Keysym::from(key::at))
        .await;
    harness.becomes(agent(1), at(600, 600), GREEN).await;
    harness.close(agent(1)).await;
}

#[tokio::test]
async fn the_owner_types_at_and_pastes_text_while_modifiers_are_held() {
    let Some(mut harness) = Harness::start().await else {
        return;
    };
    harness.open(agent(1), OWNER_PASTE, None).await;
    harness.act(agent(1), click(150, 40)).await;
    let (watch, _events) = harness.watch(agent(1)).await;
    let taken = harness
        .request(DisplayRequest::Control { watch, take: true })
        .await;
    assert_eq!(taken, DisplayResponse::Controlled);
    for input in [
        OwnerInput::Text("user".to_owned()),
        OwnerInput::Key {
            keysym: key::Shift_L,
            pressed: true,
        },
        OwnerInput::Key {
            keysym: key::at,
            pressed: true,
        },
        OwnerInput::Key {
            keysym: key::at,
            pressed: false,
        },
        OwnerInput::Key {
            keysym: key::Shift_L,
            pressed: false,
        },
        OwnerInput::Text("example.com".to_owned()),
        OwnerInput::Key {
            keysym: key::Control_L,
            pressed: true,
        },
        OwnerInput::Text("\r\nhello@world\t".to_owned()),
        OwnerInput::Key {
            keysym: key::Control_L,
            pressed: false,
        },
        OwnerInput::Key {
            keysym: key::Alt_L,
            pressed: true,
        },
        OwnerInput::Text("café".to_owned()),
        OwnerInput::Key {
            keysym: key::Alt_L,
            pressed: false,
        },
    ] {
        let delivered = harness
            .request(DisplayRequest::Input { watch, input })
            .await;
        assert_eq!(delivered, DisplayResponse::Delivered);
    }
    harness.becomes(agent(1), at(600, 600), GREEN).await;
    harness.close(agent(1)).await;
}

async fn next_frame(
    events: &mut tokio::sync::mpsc::UnboundedReceiver<DisplayEvent>,
) -> mango_display::family::VideoFrame {
    tokio::time::timeout(EVENT_TIMEOUT, async {
        loop {
            match events.recv().await {
                Some(DisplayEvent::Frame(frame)) => return frame,
                Some(DisplayEvent::Page(_)) => {}
                other => panic!("no frame: {other:?}"),
            }
        }
    })
    .await
    .expect("no frame in time")
}

async fn wait_page_title(
    events: &mut tokio::sync::mpsc::UnboundedReceiver<DisplayEvent>,
    expected: &str,
) -> PageInfo {
    let mut seen = Vec::new();
    let result = tokio::time::timeout(EVENT_TIMEOUT, async {
        loop {
            match events.recv().await {
                Some(DisplayEvent::Page(page)) => {
                    if page.title == expected {
                        return page;
                    }
                    seen.push(page);
                }
                Some(DisplayEvent::Frame(_)) => {}
                other => panic!("expected page title {expected:?}, got {other:?}, seen {seen:?}"),
            }
        }
    })
    .await;
    result.unwrap_or_else(|_| panic!("did not receive title {expected:?} in time; seen: {seen:?}"))
}

fn has_sps(data: &[u8]) -> bool {
    data.windows(4)
        .any(|window| window[..3] == [0, 0, 1] && window[3] & 0x1f == 7)
}

#[tokio::test]
async fn typing_with_tab_and_newline_fills_and_submits_a_form() {
    let Some(mut harness) = Harness::start().await else {
        return;
    };
    harness.open(agent(1), FORM, None).await;
    let click = Click {
        at: Some(at(50, 20)),
        modifiers: None,
    };
    harness.act(agent(1), Action::LeftClick(click)).await;
    harness
        .act(agent(1), Action::Type("user\tpass\n".to_owned()))
        .await;
    harness.becomes(agent(1), at(600, 600), GREEN).await;
    let pid = harness.pid(agent(1)).await;
    harness.close(agent(1)).await;
    gone(pid).await;
}

#[tokio::test]
async fn an_alert_is_accepted_and_does_not_block_screenshots() {
    let Some(mut harness) = Harness::start().await else {
        return;
    };
    harness.open(agent(1), ALERT, None).await;
    harness.becomes(agent(1), at(600, 600), GREEN).await;
    harness.close(agent(1)).await;
}

#[tokio::test]
async fn a_popup_becomes_the_page_agents_act_on() {
    let Some(mut harness) = Harness::start().await else {
        return;
    };
    harness.open(agent(1), POPUP, None).await;
    let click = Click {
        at: Some(at(20, 20)),
        modifiers: None,
    };
    harness.act(agent(1), Action::LeftClick(click)).await;
    harness.becomes(agent(1), at(600, 600), GREEN).await;
    harness.close(agent(1)).await;
}

#[tokio::test]
async fn two_agents_get_separate_browsers_and_close_ends_each() {
    let Some(mut harness) = Harness::start().await else {
        return;
    };
    harness.open(agent(1), ALERT, None).await;
    harness.open(agent(2), FORM, None).await;
    let first = harness.pid(agent(1)).await;
    let second = harness.pid(agent(2)).await;
    assert_ne!(first, second);
    harness.becomes(agent(1), at(600, 600), GREEN).await;
    assert_eq!(harness.pixel(agent(2), at(600, 600)).await, [255, 255, 255]);
    harness.close(agent(1)).await;
    gone(first).await;
    assert!(is_alive(second));
    harness.close(agent(2)).await;
    gone(second).await;
}

#[tokio::test]
async fn watching_streams_h264_and_survives_a_profile_switch() {
    let Some(mut harness) = Harness::start().await else {
        return;
    };
    harness.open(agent(1), FORM, None).await;
    let (_, mut events) = harness.watch(agent(1)).await;
    let first = next_frame(&mut events).await;
    assert!(first.key && has_sps(&first.data));
    let before = harness.pid(agent(1)).await;
    harness.open(agent(1), ALERT, Some("work")).await;
    let after = harness.pid(agent(1)).await;
    assert_ne!(before, after);
    gone(before).await;
    while !matches!(
        events.try_recv(),
        Err(tokio::sync::mpsc::error::TryRecvError::Empty)
    ) {}
    next_frame(&mut events).await;
    harness.becomes(agent(1), at(600, 600), GREEN).await;
    harness.close(agent(1)).await;
    gone(after).await;
}

#[tokio::test]
async fn a_browser_that_exits_ends_its_display() {
    let Some(mut harness) = Harness::start().await else {
        return;
    };
    harness.open(agent(1), FORM, None).await;
    let (_, mut events) = harness.watch(agent(1)).await;
    next_frame(&mut events).await;
    let pid = harness.pid(agent(1)).await;
    assert!(
        Command::new("kill")
            .arg(pid.to_string())
            .status()
            .unwrap()
            .success()
    );
    let ended = tokio::time::timeout(EVENT_TIMEOUT, async {
        loop {
            match events.recv().await {
                Some(DisplayEvent::Ended) | None => return,
                Some(DisplayEvent::Frame(_) | DisplayEvent::Page(_)) => {}
            }
        }
    });
    ended.await.expect("the watch did not end");
    let DisplayResponse::Displays(displays) = harness.request(DisplayRequest::List).await else {
        panic!("list failed");
    };
    assert!(displays.is_empty(), "{displays:?}");
}

#[tokio::test]
async fn doctor_names_chrome_and_ffmpeg() {
    let Some(mut harness) = Harness::start().await else {
        return;
    };
    let DisplayResponse::Doctor(report) = harness.request(DisplayRequest::Doctor).await else {
        panic!("doctor failed");
    };
    let names: Vec<&str> = report
        .checks
        .iter()
        .map(|check| check.name.as_str())
        .collect();
    assert_eq!(names, ["chrome", "ffmpeg"]);
    assert!(report.checks.iter().all(|check| check.check == Check::Ok));
}

#[tokio::test]
async fn multiple_browser_tabs_stream_independent_pages_and_live_titles() {
    let Some(mut harness) = Harness::start().await else {
        return;
    };
    let (_, mut tab1_events) = harness.watch_tab(agent(1), Some(TabId(1))).await;
    assert_eq!(
        harness
            .request(DisplayRequest::Browser {
                target: agent(1),
                tab: Some(TabId(1)),
            })
            .await,
        DisplayResponse::Opened
    );
    let pid = harness.pid(agent(1)).await;
    harness.guard.adopt(pid);
    wait_page_title(&mut tab1_events, "New Tab").await;
    next_frame(&mut tab1_events).await;

    let alpha_html = r#"<html><head><title>Alpha Page</title></head><body style="margin:0;background:#008000"><script>setTimeout(() => { document.title = 'Alpha Updated'; }, 150);</script></body></html>"#;
    let alpha_url = format!("data:text/html;base64,{}", STANDARD.encode(alpha_html));
    assert_eq!(
        harness
            .request(DisplayRequest::Navigate {
                target: agent(1),
                tab: Some(TabId(1)),
                url: alpha_url,
            })
            .await,
        DisplayResponse::Opened
    );
    let updated = wait_page_title(&mut tab1_events, "Alpha Updated").await;
    assert!(
        updated
            .url
            .as_deref()
            .is_some_and(|u| u.starts_with("data:text/html"))
    );

    let (_, mut tab2_events) = harness.watch_tab(agent(1), Some(TabId(2))).await;
    assert_eq!(
        harness
            .request(DisplayRequest::Browser {
                target: agent(1),
                tab: Some(TabId(2)),
            })
            .await,
        DisplayResponse::Opened
    );
    assert_eq!(harness.pid(agent(1)).await, pid);

    let beta_html = r#"<html><head><title>Beta Page</title></head><body style="margin:0;background:#0000ff"></body></html>"#;
    let beta_url = format!("data:text/html;base64,{}", STANDARD.encode(beta_html));
    assert_eq!(
        harness
            .request(DisplayRequest::Navigate {
                target: agent(1),
                tab: Some(TabId(2)),
                url: beta_url,
            })
            .await,
        DisplayResponse::Opened
    );
    wait_page_title(&mut tab2_events, "Beta Page").await;

    drop(tab1_events);
    drop(tab2_events);

    let (_, mut back_to_tab1) = harness.watch_tab(agent(1), Some(TabId(1))).await;
    assert_eq!(
        harness
            .request(DisplayRequest::Browser {
                target: agent(1),
                tab: Some(TabId(1)),
            })
            .await,
        DisplayResponse::Opened
    );
    wait_page_title(&mut back_to_tab1, "Alpha Updated").await;
    next_frame(&mut back_to_tab1).await;

    assert_eq!(
        harness
            .request(DisplayRequest::CloseTab {
                target: agent(1),
                tab: TabId(2),
            })
            .await,
        DisplayResponse::Closed
    );
    assert!(is_alive(pid));
    assert_eq!(harness.pid(agent(1)).await, pid);
    harness.close(agent(1)).await;
    gone(pid).await;
}

struct LocalHttpServer {
    port: u16,
    main_headers: oneshot::Receiver<String>,
    main_report: oneshot::Receiver<serde_json::Value>,
    popup_headers: oneshot::Receiver<String>,
    popup_report: oneshot::Receiver<serde_json::Value>,
}

async fn spawn_fingerprint_server() -> LocalHttpServer {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (main_hdr_tx, main_headers) = oneshot::channel();
    let (main_rep_tx, main_report) = oneshot::channel();
    let (popup_hdr_tx, popup_headers) = oneshot::channel();
    let (popup_rep_tx, popup_report) = oneshot::channel();

    let main_hdr_tx = Arc::new(std::sync::Mutex::new(Some(main_hdr_tx)));
    let main_rep_tx = Arc::new(std::sync::Mutex::new(Some(main_rep_tx)));
    let popup_hdr_tx = Arc::new(std::sync::Mutex::new(Some(popup_hdr_tx)));
    let popup_rep_tx = Arc::new(std::sync::Mutex::new(Some(popup_rep_tx)));

    let main_html = r#"<!doctype html>
<html>
<head><title>Fingerprint Initial</title></head>
<body style="margin:0;background:#fff">
<a id="popup-link" href="/popup" target="_blank" style="position:fixed;inset:0;display:block">open</a>
<script>
(async () => {
  let runtimeEnableDetected = false;
  const origPrepare = Error.prepareStackTrace;
  Error.prepareStackTrace = () => { runtimeEnableDetected = true; return ""; };
  console.debug(new Error());
  Error.prepareStackTrace = origPrepare;

  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl");
  const ext = gl && gl.getExtension("WEBGL_debug_renderer_info");
  const webglRenderer = gl ? (ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) : null;

  const he = navigator.userAgentData
    ? await navigator.userAgentData.getHighEntropyValues(["architecture","bitness","fullVersionList","platform","platformVersion","mobile","model","wow64"])
    : null;
  await new Promise(resolve => {
    const check = () => (window.outerWidth > 0 && window.outerHeight > 0)
      ? resolve()
      : setTimeout(check, 20);
    check();
  });

  const report = {
    webdriver: navigator.webdriver,
    webdriverOwn: !!Object.getOwnPropertyDescriptor(navigator, "webdriver"),
    userAgent: navigator.userAgent,
    appVersion: navigator.appVersion,
    platform: navigator.platform,
    languages: navigator.languages,
    brands: navigator.userAgentData ? navigator.userAgentData.brands : null,
    highEntropy: he,
    runtimeEnableDetected,
    mangoTitleGlobal: typeof window.__mangoTitle,
    hasWindowChrome: typeof window.chrome === "object" && window.chrome !== null,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    outerWidth: window.outerWidth,
    outerHeight: window.outerHeight,
    screenWidth: screen.width,
    screenHeight: screen.height,
    hasFocus: document.hasFocus(),
    webglRenderer,
  };
  await fetch("/report", { method: "POST", body: JSON.stringify(report) });
  setTimeout(() => { document.title = "Fingerprint Updated"; }, 150);
})();
</script>
</body>
</html>"#;

    let popup_html = r#"<!doctype html>
<html>
<head><title>Popup Clean</title></head>
<body style="margin:0;background:#008000">
<script>
(() => {
  let runtimeEnableDetected = false;
  const origPrepare = Error.prepareStackTrace;
  Error.prepareStackTrace = () => { runtimeEnableDetected = true; return ""; };
  console.debug(new Error());
  Error.prepareStackTrace = origPrepare;
  fetch("/popup-report", {
    method: "POST",
    body: JSON.stringify({
      webdriver: navigator.webdriver,
      userAgent: navigator.userAgent,
      runtimeEnableDetected,
      mangoTitleGlobal: typeof window.__mangoTitle,
    }),
  });
})();
</script>
</body>
</html>"#;

    tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                return;
            };
            let main_hdr_tx = main_hdr_tx.clone();
            let main_rep_tx = main_rep_tx.clone();
            let popup_hdr_tx = popup_hdr_tx.clone();
            let popup_rep_tx = popup_rep_tx.clone();
            tokio::spawn(async move {
                let mut buf = Vec::new();
                let mut tmp = [0u8; 4096];
                let header_end = loop {
                    let Ok(n) = stream.read(&mut tmp).await else {
                        return;
                    };
                    if n == 0 {
                        return;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        break pos + 4;
                    }
                };
                let head = String::from_utf8_lossy(&buf[..header_end]).into_owned();
                let content_len = head
                    .lines()
                    .find_map(|line| {
                        let (k, v) = line.split_once(':')?;
                        k.eq_ignore_ascii_case("content-length")
                            .then(|| v.trim().parse::<usize>().ok())
                            .flatten()
                    })
                    .unwrap_or(0);
                while buf.len() < header_end + content_len {
                    let Ok(n) = stream.read(&mut tmp).await else {
                        return;
                    };
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                }
                let body = &buf[header_end..header_end + content_len];
                let first_line = head.lines().next().unwrap_or("");
                let path = first_line.split_whitespace().nth(1).unwrap_or("/");
                let (status, resp_headers, resp_body) = match path {
                    "/" => {
                        if let Some(tx) = main_hdr_tx.lock().unwrap().take() {
                            let _ = tx.send(head.clone());
                        }
                        (
                            "200 OK",
                            "Content-Type: text/html\r\nAccept-CH: Sec-CH-UA-Full-Version-List, Sec-CH-UA-Platform-Version, Sec-CH-UA-Arch\r\n",
                            main_html.as_bytes(),
                        )
                    }
                    "/popup" => {
                        if let Some(tx) = popup_hdr_tx.lock().unwrap().take() {
                            let _ = tx.send(head.clone());
                        }
                        (
                            "200 OK",
                            "Content-Type: text/html\r\n",
                            popup_html.as_bytes(),
                        )
                    }
                    "/report" => {
                        if let Ok(json) = serde_json::from_slice::<serde_json::Value>(body)
                            && let Some(tx) = main_rep_tx.lock().unwrap().take()
                        {
                            let _ = tx.send(json);
                        }
                        ("200 OK", "Content-Type: text/plain\r\n", b"ok".as_slice())
                    }
                    "/popup-report" => {
                        if let Ok(json) = serde_json::from_slice::<serde_json::Value>(body)
                            && let Some(tx) = popup_rep_tx.lock().unwrap().take()
                        {
                            let _ = tx.send(json);
                        }
                        ("200 OK", "Content-Type: text/plain\r\n", b"ok".as_slice())
                    }
                    _ => (
                        "404 Not Found",
                        "Content-Type: text/plain\r\n",
                        b"not found".as_slice(),
                    ),
                };
                let reply = format!(
                    "HTTP/1.1 {status}\r\n{resp_headers}Content-Length: {}\r\nConnection: close\r\n\r\n",
                    resp_body.len()
                );
                let _ = stream.write_all(reply.as_bytes()).await;
                let _ = stream.write_all(resp_body).await;
            });
        }
    });

    LocalHttpServer {
        port,
        main_headers,
        main_report,
        popup_headers,
        popup_report,
    }
}

fn header_value<'a>(headers: &'a str, name: &str) -> Option<&'a str> {
    headers.lines().find_map(|line| {
        let (k, v) = line.split_once(':')?;
        k.eq_ignore_ascii_case(name).then_some(v.trim())
    })
}

#[tokio::test]
async fn browser_hides_automation_and_headless_fingerprints() {
    let Some(mut harness) = Harness::start().await else {
        return;
    };
    let server = spawn_fingerprint_server().await;
    let url = format!("http://127.0.0.1:{}/", server.port);
    let (_, mut events) = harness.watch(agent(1)).await;
    let opened = harness
        .request(DisplayRequest::OpenUrl {
            target: agent(1),
            url,
            profile: None,
        })
        .await;
    assert_eq!(opened, DisplayResponse::Opened);
    let pid = harness.pid(agent(1)).await;
    harness.guard.adopt(pid);

    let main_headers = tokio::time::timeout(EVENT_TIMEOUT, server.main_headers)
        .await
        .expect("main HTTP request timeout")
        .unwrap();
    let main_ua = header_value(&main_headers, "user-agent").expect("missing User-Agent");
    assert!(main_ua.contains("Chrome/"), "{main_ua}");
    assert!(!main_ua.contains("HeadlessChrome"), "{main_ua}");
    let sec_ch_ua = header_value(&main_headers, "sec-ch-ua").expect("missing Sec-CH-UA");
    assert!(sec_ch_ua.contains("Google Chrome"), "{sec_ch_ua}");
    assert!(sec_ch_ua.contains("Chromium"), "{sec_ch_ua}");
    assert!(!sec_ch_ua.contains("HeadlessChrome"), "{sec_ch_ua}");
    assert_eq!(
        header_value(&main_headers, "sec-ch-ua-platform"),
        Some("\"macOS\"")
    );

    let report = tokio::time::timeout(EVENT_TIMEOUT, server.main_report)
        .await
        .expect("main fingerprint report timeout")
        .unwrap();
    assert_eq!(report["webdriver"], false, "{report}");
    assert_eq!(report["webdriverOwn"], false, "{report}");
    assert_eq!(report["runtimeEnableDetected"], false, "{report}");
    assert_eq!(report["mangoTitleGlobal"], "undefined", "{report}");
    assert_eq!(report["hasWindowChrome"], true, "{report}");
    assert_eq!(report["platform"], "MacIntel", "{report}");
    assert_eq!(report["languages"], serde_json::json!(["en-US", "en"]));
    assert_eq!(report["hasFocus"], true, "{report}");

    let js_ua = report["userAgent"].as_str().unwrap();
    assert!(js_ua.contains("Chrome/"), "{js_ua}");
    assert!(!js_ua.contains("HeadlessChrome"), "{js_ua}");
    let app_ver = report["appVersion"].as_str().unwrap();
    assert!(!app_ver.contains("HeadlessChrome"), "{app_ver}");

    let brands = report["brands"].as_array().unwrap();
    assert!(
        brands.iter().any(|b| b["brand"] == "Google Chrome"),
        "{brands:?}"
    );
    assert!(
        !brands
            .iter()
            .any(|b| b["brand"].as_str().unwrap_or("").contains("Headless")),
        "{brands:?}"
    );
    let he = &report["highEntropy"];
    assert_eq!(he["platform"], "macOS", "{he}");
    assert!(
        !he["architecture"].as_str().unwrap_or("").is_empty(),
        "{he}"
    );
    assert_eq!(he["bitness"], "64", "{he}");
    assert!(
        !he["platformVersion"].as_str().unwrap_or("").is_empty(),
        "{he}"
    );
    let full_list = he["fullVersionList"].as_array().unwrap();
    assert!(
        full_list.iter().any(|b| b["brand"] == "Google Chrome"),
        "{full_list:?}"
    );

    let inner_w = report["innerWidth"].as_u64().unwrap();
    let inner_h = report["innerHeight"].as_u64().unwrap();
    let outer_w = report["outerWidth"].as_u64().unwrap();
    let outer_h = report["outerHeight"].as_u64().unwrap();
    let screen_w = report["screenWidth"].as_u64().unwrap();
    let screen_h = report["screenHeight"].as_u64().unwrap();
    assert_eq!((inner_w, inner_h), (1280, 800), "{report}");
    assert!(outer_w >= inner_w && outer_h > inner_h, "{report}");
    assert!(screen_w >= inner_w && screen_h > inner_h, "{report}");

    let renderer = report["webglRenderer"].as_str().unwrap_or("");
    assert!(!renderer.is_empty(), "{report}");
    assert!(!renderer.contains("SwiftShader"), "{renderer}");

    wait_page_title(&mut events, "Fingerprint Updated").await;

    let ActionOutput::Screenshot(shot) = harness.act(agent(1), Action::Screenshot).await else {
        panic!("no screenshot");
    };
    assert_eq!((shot.width, shot.height), (1280, 800));
    assert_eq!(png_size(&shot.png), (1280, 800));

    harness.act(agent(1), click(50, 50)).await;
    let popup_headers = tokio::time::timeout(EVENT_TIMEOUT, server.popup_headers)
        .await
        .expect("popup HTTP request timeout")
        .unwrap();
    let popup_http_ua = header_value(&popup_headers, "user-agent").expect("missing popup UA");
    assert!(popup_http_ua.contains("Chrome/"), "{popup_http_ua}");
    assert!(!popup_http_ua.contains("HeadlessChrome"), "{popup_http_ua}");
    let popup_ch = header_value(&popup_headers, "sec-ch-ua").expect("missing popup Sec-CH-UA");
    assert!(popup_ch.contains("Google Chrome"), "{popup_ch}");
    assert!(!popup_ch.contains("HeadlessChrome"), "{popup_ch}");

    let popup_report = tokio::time::timeout(EVENT_TIMEOUT, server.popup_report)
        .await
        .expect("popup fingerprint report timeout")
        .unwrap();
    assert_eq!(popup_report["webdriver"], false, "{popup_report}");
    assert_eq!(
        popup_report["runtimeEnableDetected"], false,
        "{popup_report}"
    );
    assert_eq!(
        popup_report["mangoTitleGlobal"], "undefined",
        "{popup_report}"
    );
    let popup_js_ua = popup_report["userAgent"].as_str().unwrap();
    assert!(popup_js_ua.contains("Chrome/"), "{popup_js_ua}");
    assert!(!popup_js_ua.contains("HeadlessChrome"), "{popup_js_ua}");

    harness.close(agent(1)).await;
    gone(pid).await;
}
