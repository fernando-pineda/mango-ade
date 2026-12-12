use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use mango_client::Client;
use mango_daemon::{EventSink, Service};
use mango_display::DisplayService;
use mango_display::family::{
    Action, ActionOutput, Check, Display, DisplayError, DisplayEvent, DisplayInfo, DisplayRequest,
    DisplayResponse, OwnerInput, Point, PointerButton, Surface, Target, WatchId,
};
use mango_protocol::bots::BotId;
use mango_protocol::session::SessionId;
use mango_protocol::{Family, FamilyId};
use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use tokio::sync::mpsc;

use super::{Daemon, Frames, Host, Served, within};
use crate::config::{PlaceConfig, PlaceId, Target as PlaceTarget};
use crate::display::{self, ControlOutcome, DisplaySize, InputOutcome, ViewTarget, Viewers};
use crate::place::{CommandError, PlaceSnapshot, Places};
use crate::watch::Split;

const IDLE_NEVER: Duration = Duration::from_secs(3600);
const SESSION: u64 = 7;
const AGENT: Target = Target::Agent(SessionId(SESSION));
const BOT: Target = Target::Bot(BotId(3));
fn host_session() -> ViewTarget {
    ViewTarget::Session {
        place: PlaceId::host(),
        session: SESSION,
        tab: None,
    }
}
const POLL: Duration = Duration::from_millis(50);
const POINTER: OwnerInput = OwnerInput::PointerMove(Point { x: 10, y: 10 });
const PRESS: OwnerInput = OwnerInput::Button {
    button: PointerButton::Left,
    pressed: true,
};
const LIFT: OwnerInput = OwnerInput::Button {
    button: PointerButton::Left,
    pressed: false,
};
static UNDECODED_BATCHES: AtomicUsize = AtomicUsize::new(0);
static DELIVERED_ONE_BY_ONE: Mutex<Vec<OwnerInput>> = Mutex::new(Vec::new());

pub(super) enum DisplayBeforeBatches {}

impl Family for DisplayBeforeBatches {
    const ID: FamilyId = Display::ID;
    const VERSION: u16 = Display::VERSION;
    type Request = RequestBeforeBatches;
    type Response = DisplayResponse;
    type Event = DisplayEvent;
}

pub(super) struct RequestBeforeBatches(DisplayRequest);

impl Serialize for RequestBeforeBatches {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.0.serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for RequestBeforeBatches {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        match DisplayRequest::deserialize(deserializer)? {
            DisplayRequest::Inputs { .. } => {
                UNDECODED_BATCHES.fetch_add(1, Ordering::SeqCst);
                Err(D::Error::custom("unknown variant"))
            }
            request => Ok(Self(request)),
        }
    }
}

pub(super) struct DisplayWithoutBatches;

impl Service for DisplayWithoutBatches {
    type Family = DisplayBeforeBatches;

    async fn handle(
        &self,
        RequestBeforeBatches(request): RequestBeforeBatches,
        _events: EventSink<DisplayBeforeBatches>,
    ) -> DisplayResponse {
        match request {
            DisplayRequest::Watch { .. } => DisplayResponse::Watching(WatchId(1)),
            DisplayRequest::Control { take: true, .. } => DisplayResponse::Controlled,
            DisplayRequest::Input { input, .. } => {
                DELIVERED_ONE_BY_ONE
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .push(input);
                DisplayResponse::Delivered
            }
            other => DisplayResponse::Error(DisplayError::Failed(format!("{other:?}"))),
        }
    }
}

pub(super) async fn service(
    state: &Path,
    browser_opened: mpsc::UnboundedSender<SessionId>,
) -> DisplayService {
    DisplayService::new(
        state.join("displays"),
        state.join("bots"),
        IDLE_NEVER,
        Arc::new(|| Box::pin(async { None })),
        mpsc::unbounded_channel().0,
        browser_opened,
    )
    .await
    .unwrap()
}

struct SliceCleanup(PathBuf);

impl Drop for SliceCleanup {
    fn drop(&mut self) {
        let Ok(saved) = std::fs::read(self.0.join("displays/state.json")) else {
            return;
        };
        let saved: serde_json::Value = serde_json::from_slice(&saved).unwrap();
        let instance = saved["instance"].as_str().unwrap();
        Command::new("systemctl")
            .args(["--user", "stop"])
            .arg(format!("mango-{instance}_*.slice"))
            .status()
            .unwrap();
    }
}

fn host_places(socket: &Path) -> Places {
    let config = PlaceConfig {
        id: PlaceId::host(),
        label: "host".to_owned(),
        target: Ok(PlaceTarget::Unix(socket.to_owned())),
    };
    Places::start(
        vec![config],
        Arc::new(|_: &PlaceSnapshot| {}),
        Arc::new(|_: &Split| {}),
        Arc::new(|_: &_| {}),
        Arc::new(|_: &_| {}),
        Arc::new(|_: &PlaceId| {}),
    )
}

fn watch(viewers: &Viewers, places: &Places, target: ViewTarget) -> (u64, Frames) {
    watch_at(viewers, places, target, None)
}

fn watch_at(
    viewers: &Viewers,
    places: &Places,
    target: ViewTarget,
    size: Option<DisplaySize>,
) -> (u64, Frames) {
    let (sender, frames) = mpsc::unbounded_channel();
    let sink = Arc::new(move |frame: Vec<u8>| sender.send(frame).is_ok());
    let viewer = viewers.watch(places, target, false, size, sink).unwrap();
    (viewer, Frames(frames))
}

async fn request(client: &mut Client, request: DisplayRequest) -> DisplayResponse {
    client.request::<Display>(request).await.unwrap()
}

async fn displays(client: &mut Client) -> Vec<DisplayInfo> {
    match request(client, DisplayRequest::List).await {
        DisplayResponse::Displays(displays) => displays,
        other => panic!("list failed: {other:?}"),
    }
}

async fn has_video_stack(client: &mut Client) -> bool {
    let DisplayResponse::Doctor(report) = request(client, DisplayRequest::Doctor).await else {
        panic!("doctor failed");
    };
    let needed = ["xvfb", "systemd-scope", "xtest", "ffmpeg"];
    let is_ready = report
        .checks
        .iter()
        .filter(|check| needed.contains(&check.name.as_str()))
        .all(|check| check.check == Check::Ok);
    if is_ready {
        return true;
    }
    assert!(
        std::env::var_os("CI").is_some(),
        "display video stack missing: {report:?}"
    );
    eprintln!("skipping, display video stack missing on CI: {report:?}");
    false
}

fn encoders_of(number: u32) -> usize {
    let input = format!("-i\0:{number}\0");
    std::fs::read_dir("/proc")
        .unwrap()
        .filter_map(|entry| {
            let dir = entry.ok()?.path();
            let command = std::fs::read_to_string(dir.join("comm")).ok()?;
            let line = std::fs::read(dir.join("cmdline")).ok()?;
            Some(command.trim() == "ffmpeg" && String::from_utf8_lossy(&line).contains(&input))
        })
        .filter(|is_encoder| *is_encoder)
        .count()
}

async fn wait_until(mut ready: impl FnMut() -> bool) {
    within(async {
        while !ready() {
            tokio::time::sleep(POLL).await;
        }
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn display_viewer_streams_while_open_and_stops_when_closed() {
    let host = Host::new();
    let daemon = Daemon::start(&host, Served::Display).await;
    let _cleanup = SliceCleanup(host.state());
    let mut client = Client::connect_unix(&host.socket()).await.unwrap();
    if !has_video_stack(&mut client).await {
        return;
    }
    let places = host_places(&host.socket());
    let viewers = Viewers::default();

    let (viewer, mut frames) = watch(&viewers, &places, host_session());

    assert_eq!(frames.next().await.0, display::LIVE);
    assert_eq!(frames.next().await.0, display::KEY);
    let Surface::Xvfb { number, .. } = displays(&mut client).await[0].surface else {
        panic!("not an Xvfb display");
    };
    assert_eq!(encoders_of(number), 1);
    viewers.unwatch(viewer);
    wait_until(|| encoders_of(number) == 0).await;
    assert_eq!(
        request(&mut client, DisplayRequest::Close { target: AGENT }).await,
        DisplayResponse::Closed
    );
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn display_viewer_reconnects_after_the_daemon_restarts() {
    let host = Host::new();
    let daemon = Daemon::start(&host, Served::Display).await;
    let _cleanup = SliceCleanup(host.state());
    let mut client = Client::connect_unix(&host.socket()).await.unwrap();
    if !has_video_stack(&mut client).await {
        return;
    }
    let places = host_places(&host.socket());
    let viewers = Viewers::default();
    let (viewer, mut frames) = watch(&viewers, &places, host_session());
    frames.until_tag(display::KEY).await;
    assert_eq!(
        viewers.control(viewer, true).await.unwrap(),
        ControlOutcome::Controlled
    );

    daemon.stop().await;
    frames.until_tag(display::LOST).await;
    assert_eq!(
        viewers.input(viewer, POINTER).await.unwrap(),
        InputOutcome::Released
    );
    let daemon = Daemon::start(&host, Served::Display).await;
    frames.until_tag(display::LIVE).await;
    frames.until_tag(display::KEY).await;

    assert_eq!(
        viewers.input(viewer, POINTER).await.unwrap(),
        InputOutcome::Released
    );
    assert_eq!(
        viewers.control(viewer, true).await.unwrap(),
        ControlOutcome::Controlled
    );
    assert_eq!(
        viewers.input(viewer, POINTER).await.unwrap(),
        InputOutcome::Delivered
    );
    assert_eq!(
        viewers
            .inputs(viewer, vec![POINTER, PRESS, LIFT])
            .await
            .unwrap(),
        InputOutcome::Delivered
    );
    viewers.unwatch(viewer);
    let mut client = Client::connect_unix(&host.socket()).await.unwrap();
    assert_eq!(
        request(&mut client, DisplayRequest::Close { target: AGENT }).await,
        DisplayResponse::Closed
    );
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_daemon_without_displays_fails_with_the_reason() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host.socket());
    let viewers = Viewers::default();

    let (_viewer, mut frames) = watch(&viewers, &places, host_session());

    let (tag, reason) = frames.next().await;
    assert_eq!(tag, display::FAILED);
    assert!(String::from_utf8_lossy(&reason).contains("family"));
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bot_screen_is_watched_only_while_open_and_the_owner_can_control_it() {
    let host = Host::new();
    let daemon = Daemon::start(&host, Served::Display).await;
    let _cleanup = SliceCleanup(host.state());
    let mut client = Client::connect_unix(&host.socket()).await.unwrap();
    if !has_video_stack(&mut client).await {
        return;
    }
    let places = host_places(&host.socket());
    let viewers = Viewers::default();
    let bot = ViewTarget::Bot {
        place: PlaceId::host(),
        bot: 3,
    };

    let (closed, mut frames) = watch(&viewers, &places, bot.clone());
    let (tag, reason) = frames.next().await;
    assert_eq!(tag, display::FAILED);
    assert!(String::from_utf8_lossy(&reason).contains("No screen is open"));
    assert!(displays(&mut client).await.is_empty());
    viewers.unwatch(closed);

    let opened = DisplayRequest::OpenUrl {
        target: BOT,
        url: "about:blank".to_owned(),
        profile: None,
    };
    assert_eq!(request(&mut client, opened).await, DisplayResponse::Opened);
    let (viewer, mut frames) = watch(&viewers, &places, bot);
    frames.until_tag(display::KEY).await;
    assert_eq!(
        viewers.control(viewer, true).await.unwrap(),
        ControlOutcome::Controlled
    );
    assert_eq!(
        viewers.input(viewer, POINTER).await.unwrap(),
        InputOutcome::Delivered
    );
    assert_eq!(
        viewers.control(viewer, false).await.unwrap(),
        ControlOutcome::Released
    );
    viewers.unwatch(viewer);
    assert_eq!(
        request(&mut client, DisplayRequest::Close { target: BOT }).await,
        DisplayResponse::Closed
    );
    assert!(host.state().join("bots/3/browser-profile").exists());
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn checking_whether_a_bot_screen_is_open_never_opens_one() {
    let host = Host::new();
    let daemon = Daemon::start(&host, Served::Display).await;
    let _cleanup = SliceCleanup(host.state());
    let mut client = Client::connect_unix(&host.socket()).await.unwrap();
    if !has_video_stack(&mut client).await {
        return;
    }
    let places = host_places(&host.socket());
    let viewers = Viewers::default();
    let bot = ViewTarget::Bot {
        place: PlaceId::host(),
        bot: 3,
    };

    assert!(!viewers.is_active(&places, bot.clone()).await.unwrap());
    assert!(displays(&mut client).await.is_empty());

    let opened = DisplayRequest::OpenUrl {
        target: BOT,
        url: "about:blank".to_owned(),
        profile: None,
    };
    assert_eq!(request(&mut client, opened).await, DisplayResponse::Opened);
    assert!(viewers.is_active(&places, bot.clone()).await.unwrap());
    let other = ViewTarget::Bot {
        place: PlaceId::host(),
        bot: 4,
    };
    assert!(!viewers.is_active(&places, other).await.unwrap());
    assert_eq!(displays(&mut client).await.len(), 1);

    assert_eq!(
        request(&mut client, DisplayRequest::Close { target: BOT }).await,
        DisplayResponse::Closed
    );
    assert!(!viewers.is_active(&places, bot).await.unwrap());
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_daemon_without_displays_has_no_active_screen() {
    let host = Host::new();
    let daemon = Daemon::sessions(&host).await;
    let places = host_places(&host.socket());
    let viewers = Viewers::default();

    assert!(
        !viewers
            .is_active(
                &places,
                ViewTarget::Bot {
                    place: PlaceId::host(),
                    bot: 3,
                },
            )
            .await
            .unwrap()
    );
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_place_that_is_not_connected_has_no_active_screen() {
    let host = Host::new();
    let places = host_places(&host.socket());
    let viewers = Viewers::default();

    assert!(
        !viewers
            .is_active(
                &places,
                ViewTarget::Bot {
                    place: PlaceId::host(),
                    bot: 3,
                },
            )
            .await
            .unwrap()
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn an_x11_display_has_no_address_field_and_opens_urls_in_the_held_profile() {
    let host = Host::new();
    let daemon = Daemon::start(&host, Served::Display).await;
    let _cleanup = SliceCleanup(host.state());
    let mut client = Client::connect_unix(&host.socket()).await.unwrap();
    if !has_video_stack(&mut client).await {
        return;
    }
    let held = DisplayRequest::OpenUrl {
        target: AGENT,
        url: "about:blank".to_owned(),
        profile: Some("work".to_owned()),
    };
    assert_eq!(request(&mut client, held).await, DisplayResponse::Opened);
    let places = host_places(&host.socket());
    let viewers = Viewers::default();
    let (viewer, mut frames) = watch(&viewers, &places, host_session());
    frames.until_tag(display::KEY).await;

    assert!(!viewers.is_page_only(viewer).await.unwrap());
    viewers
        .open_url(viewer, "data:text/html,opened".to_owned())
        .await
        .unwrap();
    assert_eq!(displays(&mut client).await[0].profiles, ["work"]);
    assert!(
        !host
            .state()
            .join("displays/displays/s7/chrome-profile")
            .exists()
    );
    viewers.unwatch(viewer);
    assert_eq!(
        request(&mut client, DisplayRequest::Close { target: AGENT }).await,
        DisplayResponse::Closed
    );
    daemon.stop().await;
}

async fn screen_size(client: &mut Client) -> (u16, u16) {
    match request(
        client,
        DisplayRequest::Act {
            target: AGENT,
            action: Action::Screenshot,
        },
    )
    .await
    {
        DisplayResponse::Acted(ActionOutput::Screenshot(shot)) => (shot.width, shot.height),
        other => panic!("screenshot failed: {other:?}"),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn display_viewer_sizes_the_display_and_keeps_the_size_across_reconnects() {
    let host = Host::new();
    let daemon = Daemon::start(&host, Served::Display).await;
    let _cleanup = SliceCleanup(host.state());
    let mut client = Client::connect_unix(&host.socket()).await.unwrap();
    if !has_video_stack(&mut client).await {
        return;
    }
    let places = host_places(&host.socket());
    let viewers = Viewers::default();

    let tab = DisplaySize {
        width: 1000,
        height: 640,
    };
    let (viewer, mut frames) = watch_at(&viewers, &places, host_session(), Some(tab));
    assert_eq!(frames.next().await.0, display::LIVE);
    assert_eq!(screen_size(&mut client).await, (1000, 640));

    let smaller = DisplaySize {
        width: 800,
        height: 600,
    };
    viewers.resize(viewer, smaller).await.unwrap();
    assert_eq!(screen_size(&mut client).await, (800, 600));

    let other_viewer = DisplayRequest::Resize {
        target: AGENT,
        width: 1200,
        height: 700,
    };
    request(&mut client, other_viewer).await;
    daemon.stop().await;
    frames.until_tag(display::LOST).await;
    let daemon = Daemon::start(&host, Served::Display).await;
    frames.until_tag(display::LIVE).await;
    let mut client = Client::connect_unix(&host.socket()).await.unwrap();
    assert_eq!(screen_size(&mut client).await, (800, 600));
    viewers.unwatch(viewer);
    assert_eq!(
        request(&mut client, DisplayRequest::Close { target: AGENT }).await,
        DisplayResponse::Closed
    );
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_is_watched_through_its_own_place() {
    let host = Host::new();
    let daemon = Daemon::start(&host, Served::Display).await;
    let places = host_places(&host.socket());
    let viewers = Viewers::default();
    let (sender, _frames) = mpsc::unbounded_channel::<Vec<u8>>();
    let sink = Arc::new(move |frame: Vec<u8>| sender.send(frame).is_ok());
    let local = ViewTarget::Session {
        place: PlaceId::local(),
        session: SESSION,
        tab: None,
    };

    let watched = viewers.watch(&places, local, false, None, sink);

    assert!(matches!(
        watched,
        Err(CommandError::UnknownPlace(id)) if id == PlaceId::local()
    ));
    let mut client = Client::connect_unix(&host.socket()).await.unwrap();
    assert!(displays(&mut client).await.is_empty());
    daemon.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn inputs_go_one_request_each_to_a_daemon_without_batches_until_it_reconnects() {
    let host = Host::new();
    let daemon = Daemon::start(&host, Served::DisplayWithoutBatches).await;
    let places = host_places(&host.socket());
    let viewers = Viewers::default();
    let (viewer, mut frames) = watch(&viewers, &places, host_session());
    frames.until_tag(display::LIVE).await;
    assert_eq!(
        viewers.control(viewer, true).await.unwrap(),
        ControlOutcome::Controlled
    );

    for batch in [vec![POINTER, PRESS, LIFT], vec![POINTER]] {
        assert_eq!(
            viewers.inputs(viewer, batch).await.unwrap(),
            InputOutcome::Delivered
        );
    }

    assert_eq!(
        *DELIVERED_ONE_BY_ONE.lock().unwrap(),
        [POINTER, PRESS, LIFT, POINTER]
    );
    assert_eq!(UNDECODED_BATCHES.load(Ordering::SeqCst), 1);

    daemon.stop().await;
    frames.until_tag(display::LOST).await;
    let daemon = Daemon::start(&host, Served::DisplayWithoutBatches).await;
    frames.until_tag(display::LIVE).await;
    assert_eq!(
        viewers.control(viewer, true).await.unwrap(),
        ControlOutcome::Controlled
    );
    assert_eq!(
        viewers.inputs(viewer, vec![PRESS, LIFT]).await.unwrap(),
        InputOutcome::Delivered
    );

    assert_eq!(UNDECODED_BATCHES.load(Ordering::SeqCst), 2);
    assert_eq!(
        *DELIVERED_ONE_BY_ONE.lock().unwrap(),
        [POINTER, PRESS, LIFT, POINTER, PRESS, LIFT]
    );
    viewers.unwatch(viewer);
    daemon.stop().await;
}
