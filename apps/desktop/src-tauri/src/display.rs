use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use mango_client::{Client, ClientError};
use mango_display::family::{
    Display, DisplayError, DisplayEvent, DisplayInfo, DisplayRequest, DisplayResponse, OwnerInput,
    PageInfo, Surface, TabId, Target, WatchId,
};
use mango_protocol::RequestError;
use mango_protocol::bots::BotId;
use mango_protocol::session::SessionId;
use serde::{Deserialize, Serialize};
use tokio::sync::{Mutex as AsyncMutex, watch};
use tokio::task::JoinHandle;

use crate::attach::{FrameSink, frame};
use crate::config::PlaceId;
use crate::place::{Backoff, CommandError, Connector, Places, wait_retry};

pub const KEY: u8 = 0;
pub const DELTA: u8 = 1;
pub const LOST: u8 = 2;
pub const ENDED: u8 = 3;
pub const FAILED: u8 = 4;
pub const LIVE: u8 = 5;
pub const PAGE: u8 = 6;

const NO_BOT_SCREEN: &str =
    "No screen is open. The bot opens one when it uses its browser or computer.";

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ViewTarget {
    Session {
        place: PlaceId,
        session: u64,
        #[serde(default)]
        tab: Option<u64>,
    },
    Bot {
        place: PlaceId,
        bot: u64,
    },
}

impl ViewTarget {
    fn display(self) -> (PlaceId, Target, Option<TabId>) {
        match self {
            Self::Session {
                place,
                session,
                tab,
            } => (place, Target::Agent(SessionId(session)), tab.map(TabId)),
            Self::Bot { place, bot } => (place, Target::Bot(BotId(bot)), None),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ControlOutcome {
    Controlled,
    Released,
    Held,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum InputOutcome {
    Delivered,
    Released,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PasteOutcome {
    Delivered,
    Released,
    Empty,
}

type Seat = Arc<AsyncMutex<Option<Client>>>;

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct DisplaySize {
    pub width: u16,
    pub height: u16,
}

struct Viewer {
    connector: Connector,
    target: Target,
    tab: Option<TabId>,
    watching: watch::Receiver<Option<WatchId>>,
    size: watch::Sender<Option<DisplaySize>>,
    seat: Seat,
    batches: Arc<AtomicBool>,
    task: JoinHandle<()>,
}

#[derive(Default)]
pub struct Viewers {
    next: AtomicU64,
    live: Mutex<HashMap<u64, Viewer>>,
}

impl Viewers {
    pub fn watch(
        &self,
        places: &Places,
        target: ViewTarget,
        browser: bool,
        size: Option<DisplaySize>,
        sink: FrameSink,
    ) -> Result<u64, CommandError> {
        let (place, target, tab) = target.display();
        let connector = places.connector(place)?;
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let (publish, watching) = watch::channel(None);
        let (size, sizes) = watch::channel(size);
        let seat = Seat::default();
        let batches = Arc::new(AtomicBool::new(true));
        let task = tokio::spawn(stream(
            connector.clone(),
            target,
            tab,
            browser,
            Watching {
                publish,
                seat: seat.clone(),
                batches: batches.clone(),
                size: sizes,
            },
            sink,
        ));
        self.lock().insert(
            id,
            Viewer {
                connector,
                target,
                tab,
                watching,
                size,
                seat,
                batches,
                task,
            },
        );
        Ok(id)
    }

    pub async fn resize(&self, id: u64, size: DisplaySize) -> Result<(), CommandError> {
        let (connector, target) = {
            let live = self.lock();
            let viewer = live.get(&id).ok_or(CommandError::UnknownViewer(id))?;
            viewer.size.send_replace(Some(size));
            (viewer.connector.clone(), viewer.target)
        };
        let mut client = connector.connect().await?;
        match client.request::<Display>(resize(target, size)).await? {
            DisplayResponse::Resized { .. } => Ok(()),
            DisplayResponse::Error(error) => Err(CommandError::Display(error)),
            _ => Err(CommandError::Unexpected),
        }
    }

    pub async fn is_page_only(&self, id: u64) -> Result<bool, CommandError> {
        let (connector, target, _) = self.target(id)?;
        let mut client = connector.connect().await?;
        let shown = listed(&mut client, target).await?;
        Ok(shown.is_some_and(|info| matches!(info.surface, Surface::Chrome { .. })))
    }

    pub async fn is_active(
        &self,
        places: &Places,
        target: ViewTarget,
    ) -> Result<bool, CommandError> {
        let (place, target, _) = target.display();
        let connector = places.connector(place)?;
        let Ok(mut client) = connector.connect().await else {
            return Ok(false);
        };
        match listed(&mut client, target).await {
            Ok(shown) => Ok(shown.is_some()),
            Err(CommandError::Client(_)) => Ok(false),
            Err(error) => Err(error),
        }
    }

    pub async fn open_url(&self, id: u64, url: String) -> Result<(), CommandError> {
        let (connector, target, tab) = self.target(id)?;
        let mut client = connector.connect().await?;
        let open = DisplayRequest::Navigate { target, tab, url };
        match client.request::<Display>(open).await? {
            DisplayResponse::Opened => Ok(()),
            DisplayResponse::Error(error) => Err(CommandError::Display(error)),
            _ => Err(CommandError::Unexpected),
        }
    }

    pub async fn close_tab(&self, places: &Places, target: ViewTarget) -> Result<(), CommandError> {
        let (place, target, tab) = target.display();
        let Some(tab) = tab else {
            return Ok(());
        };
        let connector = places.connector(place)?;
        let mut client = connector.connect().await?;
        match client
            .request::<Display>(DisplayRequest::CloseTab { target, tab })
            .await?
        {
            DisplayResponse::Closed => Ok(()),
            DisplayResponse::Error(error) => Err(CommandError::Display(error)),
            _ => Err(CommandError::Unexpected),
        }
    }

    fn target(&self, id: u64) -> Result<(Connector, Target, Option<TabId>), CommandError> {
        let live = self.lock();
        let viewer = live.get(&id).ok_or(CommandError::UnknownViewer(id))?;
        Ok((viewer.connector.clone(), viewer.target, viewer.tab))
    }

    pub fn unwatch(&self, id: u64) {
        if let Some(viewer) = self.lock().remove(&id) {
            viewer.task.abort();
        }
    }

    pub async fn control(&self, id: u64, take: bool) -> Result<ControlOutcome, CommandError> {
        let (connector, seat, watch) = self.seat(id)?;
        let Some(watch) = watch else {
            return Ok(ControlOutcome::Released);
        };
        match request(&connector, &seat, DisplayRequest::Control { watch, take }).await? {
            DisplayResponse::Controlled => Ok(ControlOutcome::Controlled),
            DisplayResponse::Released
            | DisplayResponse::Error(
                DisplayError::NotInControl(_) | DisplayError::UnknownWatch(_),
            ) => Ok(ControlOutcome::Released),
            DisplayResponse::Error(DisplayError::ControlHeld(_)) => Ok(ControlOutcome::Held),
            DisplayResponse::Error(error) => Err(CommandError::Display(error)),
            _ => Err(CommandError::Unexpected),
        }
    }

    pub async fn input(&self, id: u64, input: OwnerInput) -> Result<InputOutcome, CommandError> {
        let (connector, seat, watch) = self.seat(id)?;
        let Some(watch) = watch else {
            return Ok(InputOutcome::Released);
        };
        let fallback_text = match &input {
            OwnerInput::Text(text) => Some(text.clone()),
            _ => None,
        };
        match send_input(&connector, &seat, watch, input).await {
            Ok(outcome) => Ok(outcome),
            Err(CommandError::Client(ClientError::Failure(RequestError::Malformed)))
                if fallback_text.is_some() =>
            {
                type_text_as_keys(
                    &connector,
                    &seat,
                    watch,
                    fallback_text.as_deref().unwrap_or_default(),
                )
                .await
            }
            Err(error) => Err(error),
        }
    }

    pub async fn inputs(
        &self,
        id: u64,
        inputs: Vec<OwnerInput>,
    ) -> Result<InputOutcome, CommandError> {
        let (connector, seat, watch) = self.seat(id)?;
        let Some(watch) = watch else {
            return Ok(InputOutcome::Released);
        };
        let batches = self.batches(id)?;
        if batches.load(Ordering::Relaxed) {
            let batch = DisplayRequest::Inputs {
                watch,
                inputs: inputs.clone(),
            };
            match deliver(&connector, &seat, batch).await {
                Err(CommandError::Client(ClientError::Failure(RequestError::Malformed))) => {
                    batches.store(false, Ordering::Relaxed);
                }
                delivered => return delivered,
            }
        }
        for input in inputs {
            if self.input(id, input).await? == InputOutcome::Released {
                return Ok(InputOutcome::Released);
            }
        }
        Ok(InputOutcome::Delivered)
    }

    pub async fn paste<R: tauri::Runtime>(
        &self,
        app: tauri::AppHandle<R>,
        id: u64,
    ) -> Result<PasteOutcome, CommandError> {
        let Some(text) =
            tokio::task::spawn_blocking(move || crate::paste::read_clipboard_text(&app))
                .await
                .map_err(|error| CommandError::Refused(error.to_string()))??
        else {
            return Ok(PasteOutcome::Empty);
        };
        match self.input(id, OwnerInput::Text(text)).await? {
            InputOutcome::Delivered => Ok(PasteOutcome::Delivered),
            InputOutcome::Released => Ok(PasteOutcome::Released),
        }
    }

    fn seat(&self, id: u64) -> Result<(Connector, Seat, Option<WatchId>), CommandError> {
        let live = self.lock();
        let viewer = live.get(&id).ok_or(CommandError::UnknownViewer(id))?;
        Ok((
            viewer.connector.clone(),
            viewer.seat.clone(),
            *viewer.watching.borrow(),
        ))
    }

    fn batches(&self, id: u64) -> Result<Arc<AtomicBool>, CommandError> {
        let live = self.lock();
        let viewer = live.get(&id).ok_or(CommandError::UnknownViewer(id))?;
        Ok(viewer.batches.clone())
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<u64, Viewer>> {
        self.live.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Drop for Viewers {
    fn drop(&mut self) {
        for viewer in self.lock().values() {
            viewer.task.abort();
        }
    }
}

async fn listed(client: &mut Client, target: Target) -> Result<Option<DisplayInfo>, CommandError> {
    match client.request::<Display>(DisplayRequest::List).await? {
        DisplayResponse::Displays(displays) => Ok(displays
            .into_iter()
            .find(|display| display.target == target)),
        DisplayResponse::Error(error) => Err(CommandError::Display(error)),
        _ => Err(CommandError::Unexpected),
    }
}

async fn send_input(
    connector: &Connector,
    seat: &Seat,
    watch: WatchId,
    input: OwnerInput,
) -> Result<InputOutcome, CommandError> {
    deliver(connector, seat, DisplayRequest::Input { watch, input }).await
}

async fn deliver(
    connector: &Connector,
    seat: &Seat,
    input: DisplayRequest,
) -> Result<InputOutcome, CommandError> {
    match request(connector, seat, input).await? {
        DisplayResponse::Delivered => Ok(InputOutcome::Delivered),
        DisplayResponse::Error(DisplayError::NotInControl(_) | DisplayError::UnknownWatch(_)) => {
            Ok(InputOutcome::Released)
        }
        DisplayResponse::Error(error) => Err(CommandError::Display(error)),
        _ => Err(CommandError::Unexpected),
    }
}

async fn type_text_as_keys(
    connector: &Connector,
    seat: &Seat,
    watch: WatchId,
    text: &str,
) -> Result<InputOutcome, CommandError> {
    const MODIFIERS: [u32; 4] = [0xffe3, 0xffe4, 0xffe9, 0xffea];
    for keysym in MODIFIERS {
        let input = OwnerInput::Key {
            keysym,
            pressed: false,
        };
        if send_input(connector, seat, watch, input).await? == InputOutcome::Released {
            return Ok(InputOutcome::Released);
        }
    }
    let mut chars = text.chars().peekable();
    while let Some(character) = chars.next() {
        let keysym = match character {
            '\t' => 0xff09,
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                0xff0d
            }
            '\n' => 0xff0d,
            other => {
                let point = u32::from(other);
                if point <= 0xff {
                    point
                } else {
                    0x0100_0000 + point
                }
            }
        };
        for pressed in [true, false] {
            let input = OwnerInput::Key { keysym, pressed };
            if send_input(connector, seat, watch, input).await? == InputOutcome::Released {
                return Ok(InputOutcome::Released);
            }
        }
    }
    Ok(InputOutcome::Delivered)
}

async fn request(
    connector: &Connector,
    seat: &Seat,
    request: DisplayRequest,
) -> Result<DisplayResponse, CommandError> {
    let mut client = seat.lock().await;
    let mut connected = match client.take() {
        Some(connected) => connected,
        None => connector.connect().await?,
    };
    let response = connected.request::<Display>(request).await?;
    *client = Some(connected);
    Ok(response)
}

struct Watching {
    publish: watch::Sender<Option<WatchId>>,
    seat: Seat,
    batches: Arc<AtomicBool>,
    size: watch::Receiver<Option<DisplaySize>>,
}

impl Watching {
    async fn started(&self, watch: WatchId) {
        *self.seat.lock().await = None;
        self.batches.store(true, Ordering::Relaxed);
        self.publish.send_replace(Some(watch));
    }
}

enum Stop {
    Ended,
    Failed(String),
    SinkGone,
}

async fn stream(
    connector: Connector,
    target: Target,
    tab: Option<TabId>,
    browser: bool,
    watching: Watching,
    sink: FrameSink,
) {
    let mut lost = false;
    let mut backoff = Backoff::default();
    let mut foreground = connector.foreground();
    let mut reconnect = connector.reconnects();
    loop {
        let stop = follow(
            &connector,
            target,
            tab,
            browser,
            &watching,
            &sink,
            &mut lost,
            &mut backoff,
        )
        .await;
        watching.publish.send_replace(None);
        match stop {
            Ok(Stop::Ended) => {
                sink(frame(ENDED, &[]));
                return;
            }
            Ok(Stop::Failed(message)) => {
                sink(frame(FAILED, message.as_bytes()));
                return;
            }
            Ok(Stop::SinkGone) => return,
            Err(error) => {
                if !lost {
                    eprintln!("display stream of {target:?} lost: {error}");
                    if !sink(frame(LOST, &[])) {
                        return;
                    }
                    lost = true;
                }
                if !wait_retry(&mut backoff, &mut foreground, &mut reconnect).await {
                    return;
                }
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn follow(
    connector: &Connector,
    target: Target,
    tab: Option<TabId>,
    browser: bool,
    watching: &Watching,
    sink: &FrameSink,
    lost: &mut bool,
    backoff: &mut Backoff,
) -> Result<Stop, ClientError> {
    let mut client = connector.connect().await?;
    if let Target::Bot(_) = target {
        match listed(&mut client, target).await {
            Ok(Some(_)) => {}
            Ok(None) => return Ok(Stop::Failed(NO_BOT_SCREEN.to_owned())),
            Err(CommandError::Client(error)) => return Err(error),
            Err(error) => return Ok(Stop::Failed(error.to_string())),
        }
    }
    let size = *watching.size.borrow();
    if let Some(size) = size {
        match client.request::<Display>(resize(target, size)).await {
            Ok(DisplayResponse::Resized { .. }) => {}
            Ok(other) => eprintln!("display {target:?} not resized: {other:?}"),
            Err(error @ ClientError::Failure(_)) => {
                eprintln!("display {target:?} not resized: {error}")
            }
            Err(error) => return Err(error),
        }
    }
    let (response, mut events) = match client
        .request_stream::<Display>(DisplayRequest::Watch { target, tab })
        .await
    {
        Ok(watching) => watching,
        Err(error @ ClientError::Failure(_)) => return Ok(Stop::Failed(error.to_string())),
        Err(error) => return Err(error),
    };
    let watch = match response {
        DisplayResponse::Watching(watch) => watch,
        DisplayResponse::Error(error) => return Ok(Stop::Failed(error.to_string())),
        _ => return Err(ClientError::UnexpectedFrame),
    };
    backoff.reset();
    watching.started(watch).await;
    if !sink(frame(LIVE, &[])) {
        return Ok(Stop::SinkGone);
    }
    *lost = false;
    let opening = async {
        if browser {
            open_browser(connector, target, tab).await
        } else {
            Ok(None)
        }
    };
    tokio::pin!(opening);
    let mut is_opening = true;
    loop {
        tokio::select! {
            opened = &mut opening, if is_opening => {
                is_opening = false;
                if let Some(failure) = opened? {
                    return Ok(Stop::Failed(failure));
                }
            }
            event = events.next() => match event {
                Some(Ok(DisplayEvent::Frame(video))) => {
                    let tag = if video.key { KEY } else { DELTA };
                    if !sink(frame(tag, &video.data)) {
                        return Ok(Stop::SinkGone);
                    }
                }
                Some(Ok(DisplayEvent::Page(page))) => {
                    if !sink(frame(PAGE, &encode_page(&page))) {
                        return Ok(Stop::SinkGone);
                    }
                }
                Some(Ok(DisplayEvent::Ended)) => return Ok(Stop::Ended),
                Some(Err(error)) => return Err(error),
                None => return Err(ClientError::Closed),
            },
        }
    }
}

fn encode_page(page: &PageInfo) -> Vec<u8> {
    let title = page.title.as_bytes();
    let url = page.url.as_deref().map(str::as_bytes);
    let title_len = u32::try_from(title.len()).unwrap_or(u32::MAX);
    let mut bytes = Vec::with_capacity(4 + title_len as usize + 1 + url.map_or(0, <[u8]>::len));
    bytes.extend_from_slice(&title_len.to_be_bytes());
    bytes.extend_from_slice(&title[..title_len as usize]);
    match url {
        Some(url) => {
            bytes.push(1);
            bytes.extend_from_slice(url);
        }
        None => bytes.push(0),
    }
    bytes
}

fn resize(target: Target, size: DisplaySize) -> DisplayRequest {
    DisplayRequest::Resize {
        target,
        width: size.width,
        height: size.height,
    }
}

async fn open_browser(
    connector: &Connector,
    target: Target,
    tab: Option<TabId>,
) -> Result<Option<String>, ClientError> {
    let mut client = connector.connect().await?;
    match client
        .request::<Display>(DisplayRequest::Browser { target, tab })
        .await
    {
        Ok(DisplayResponse::Opened) => Ok(None),
        Ok(DisplayResponse::Error(error)) => Ok(Some(error.to_string())),
        Ok(_) => Err(ClientError::UnexpectedFrame),
        Err(error @ ClientError::Failure(_)) => Ok(Some(error.to_string())),
        Err(error) => Err(error),
    }
}
