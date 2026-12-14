use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::path::{Path, PathBuf};
use std::time::Duration;

use mango_protocol::bots::{
    BrowserStep, BrowserWait, FlowCommand, PageRequest, PageToolCall,
    ScrollDirection as StepDirection,
};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use tokio::sync::mpsc::{self, error::TryRecvError};
use tokio::time::Instant;

use super::flows::{self, Candidate, Fingerprint, Flow, FlowStep, Located, Store};
use super::network::{self, Capture};
use super::snapshot::{self, Snapshot, Tabs, View};
use super::steps::{self, DEFAULT_SCROLL, DEFAULT_WAIT_MS};
use super::webmcp;
use crate::cdp::{Cdp, Event};
use crate::control::Control;
use crate::family::{Action, Click, DisplayError, Point, ScrollDirection};
use crate::page_input::{self, Page, Pointer};

const WALKER: &str = include_str!("walker.js");
const WALKER_GLOBAL: &str = "globalThis.M =";
const WALKER_SEED: &str = "let next = 0;";
const LIFECYCLE: &[&str] = &[
    "Page.frameNavigated",
    "Page.navigatedWithinDocument",
    "Page.frameRequestedNavigation",
    "Page.frameStartedLoading",
    "Page.frameStoppedLoading",
];
const LOAD_TIMEOUT: Duration = Duration::from_secs(20);
const LOAD_GRACE_MS: u32 = 2_000;
const AUTO_WAIT_MS: u32 = 1_500;
const FINAL_SETTLE: (u32, u32) = (30, 300);
const MAX_ITEMS: u32 = 80;
const ANY_SIZE: (u16, u16) = (u16::MAX, u16::MAX);
const BLANK: &str = "about:blank";
const MAX_CANDIDATES: u32 = 400;
const RELOCATE: Duration = Duration::from_millis(40);
const MAX_KEY_MOVES: u32 = 400;
const SNAPSHOT_TOOLS_TIMEOUT: Duration = Duration::from_secs(1);
const PAGE_TOOL_TIMEOUT: Duration = Duration::from_secs(15);

pub struct Browser {
    page: Page,
    pointer: Pointer,
    tabs: TabMode,
    world_name: String,
    global: String,
    world: Option<World>,
    is_world_stale: bool,
    events: mpsc::UnboundedReceiver<Event>,
    navigations: u64,
    starts: u64,
    stops: u64,
    next_ref: u64,
    last: Option<Seen>,
    tab_order: Vec<String>,
    capture: Option<Capture>,
}

enum Mode<'a> {
    Plain,
    Record(&'a mut Vec<Option<Fingerprint>>),
    Replay {
        prints: &'a mut [Option<Fingerprint>],
        heals: &'a mut usize,
    },
}

struct Stopped {
    index: usize,
    error: DisplayError,
}

#[derive(Deserialize)]
struct SelectPlan {
    index: i64,
    current: i64,
    listed: bool,
    moves: i64,
    at: Value,
}

#[derive(Deserialize)]
struct Chosen {
    index: i64,
    text: String,
}

#[derive(Deserialize)]
struct RangePlan {
    target: String,
    at: Value,
}

#[derive(Deserialize)]
struct Fetched {
    status: u16,
    status_text: String,
    url: String,
    ms: u64,
    headers: Vec<(String, String)>,
    body: Option<String>,
    size: u64,
}

#[derive(Clone, Copy)]
struct Mark {
    navigations: u64,
    starts: u64,
    stops: u64,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Look {
    Full,
    Changes,
}

struct World {
    context: i64,
    loader: String,
}

struct Seen {
    target: String,
    loader: String,
    snapshot: Snapshot,
}

#[derive(Deserialize)]
struct Evaluated {
    result: Remote,
    #[serde(rename = "exceptionDetails")]
    exception: Option<Exception>,
}

#[derive(Deserialize)]
struct Remote {
    value: Option<Value>,
}

#[derive(Deserialize)]
struct Exception {
    text: String,
    exception: Option<Thrown>,
}

#[derive(Deserialize)]
struct Thrown {
    description: Option<String>,
}

#[derive(Deserialize)]
struct FrameTree {
    #[serde(rename = "frameTree")]
    tree: FrameNode,
}

#[derive(Deserialize)]
struct FrameNode {
    frame: Frame,
}

#[derive(Deserialize)]
struct Frame {
    id: String,
    #[serde(rename = "loaderId")]
    loader: String,
}

#[derive(Deserialize)]
struct CreatedWorld {
    #[serde(rename = "executionContextId")]
    context: i64,
}

#[derive(Deserialize)]
struct Navigated {
    #[serde(rename = "loaderId")]
    loader: Option<String>,
    #[serde(rename = "errorText")]
    error: Option<String>,
}

#[derive(Deserialize)]
struct History {
    #[serde(rename = "currentIndex")]
    current: usize,
    entries: Vec<HistoryEntry>,
}

#[derive(Deserialize)]
struct HistoryEntry {
    id: i64,
}

#[derive(Deserialize)]
struct TargetList {
    #[serde(rename = "targetInfos")]
    infos: Vec<TargetInfo>,
}

#[derive(Deserialize)]
struct TargetInfo {
    #[serde(rename = "targetId")]
    id: String,
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    url: String,
}

#[derive(Deserialize)]
struct Attached {
    #[serde(rename = "sessionId")]
    session: String,
}

#[derive(Deserialize)]
struct Created {
    #[serde(rename = "targetId")]
    target: String,
}

impl Browser {
    pub fn new(page: Page, tabs: TabMode) -> Self {
        let token = RandomState::new().build_hasher().finish();
        let events = page.cdp.watch(&page.session, LIFECYCLE);
        Self {
            page,
            pointer: Pointer::new(),
            tabs,
            world_name: format!("w{token:016x}"),
            global: format!("_{:016x}", token.rotate_left(29)),
            world: None,
            is_world_stale: false,
            events,
            navigations: 0,
            starts: 0,
            stops: 0,
            next_ref: 0,
            last: None,
            tab_order: Vec::new(),
            capture: None,
        }
    }

    #[cfg(target_os = "macos")]
    pub fn target_id(&self) -> &str {
        &self.page.target_id
    }

    pub fn next_ref(&self) -> u64 {
        self.next_ref
    }

    pub fn continue_refs(&mut self, next: u64) {
        self.next_ref = self.next_ref.max(next);
    }

    pub async fn capture_network(&mut self) -> Result<(), DisplayError> {
        self.capture = Some(Capture::start(&self.page).await?);
        Ok(())
    }

    #[cfg(target_os = "linux")]
    pub async fn connect(endpoint: &str) -> Result<Self, DisplayError> {
        let cdp = Cdp::connect(endpoint).await?;
        let targets = page_targets(&cdp).await?;
        let target = match targets.as_slice() {
            [] => create_target(&cdp).await?,
            [only] => only.id.clone(),
            _ => focused_target(&cdp, &targets).await?.1,
        };
        let page = attach(&cdp, &target).await?;
        let mut browser = Self::new(page, TabMode::Targets);
        browser.capture_network().await?;
        Ok(browser)
    }

    pub async fn is_alive(&self) -> bool {
        if self.page.cdp.is_closed() {
            return false;
        }
        if !matches!(self.tabs, TabMode::Targets) {
            return true;
        }
        page_targets(&self.page.cdp).await.is_ok_and(|targets| {
            targets
                .iter()
                .any(|target| target.id == self.page.target_id)
        })
    }

    pub async fn navigate(&mut self, url: &str) -> Result<(), DisplayError> {
        let mark = self.mark();
        let navigated: Navigated = self
            .page
            .cdp
            .call(
                Some(&self.page.session),
                "Page.navigate",
                json!({ "url": url }),
            )
            .await?;
        if let Some(error) = navigated.error {
            return Err(DisplayError::ChromeFailed(format!(
                "cannot open {url}: {error}"
            )));
        }
        if navigated.loader.is_none() {
            return Ok(());
        }
        self.load(mark).await?;
        self.call("loaded", json!(["complete", LOAD_GRACE_MS]))
            .await
            .map(drop)
    }

    pub async fn snapshot(&mut self, look: Look) -> Result<String, DisplayError> {
        let mut view = self.view().await?;
        if !view.visible
            && matches!(self.tabs, TabMode::Targets)
            && let Some(target) = self.visible_target().await?
        {
            self.switch(&target, false).await?;
            view = self.view().await?;
        }
        let tabs = self.tab_titles().await?;
        let tools = self.tool_names().await;
        let snapshot = Snapshot { view, tabs, tools };
        let loader = self
            .world
            .as_ref()
            .map(|world| world.loader.clone())
            .unwrap_or_default();
        let previous = self
            .last
            .take()
            .filter(|seen| seen.target == self.page.target_id && seen.loader == loader);
        let text = match (look, &previous) {
            (Look::Changes, Some(seen)) => snapshot::changes(&seen.snapshot, &snapshot),
            _ => snapshot::full(&snapshot),
        };
        self.last = Some(Seen {
            target: self.page.target_id.clone(),
            loader,
            snapshot,
        });
        Ok(text)
    }

    pub async fn act(
        &mut self,
        batch: &[BrowserStep],
        control: &Control,
    ) -> Result<String, String> {
        steps::validate(batch)?;
        let started = Instant::now();
        match self.drive(batch, control, &mut Mode::Plain).await {
            Ok(extracted) => {
                let headline = format!(
                    "done: {} steps in {} ms",
                    batch.len(),
                    started.elapsed().as_millis()
                );
                self.done(headline, started, extracted).await
            }
            Err(stopped) => {
                let label = batch[stopped.index].label();
                Err(self.stopped(&stopped, batch.len(), &label).await)
            }
        }
    }

    pub async fn flow(
        &mut self,
        command: &FlowCommand,
        store: &Path,
        control: &Control,
    ) -> Result<String, String> {
        let origin = flows::origin(&self.location().await.map_err(|error| reason(&error))?)?;
        let path = store.to_path_buf();
        match command {
            FlowCommand::Save {
                name,
                steps,
                params,
            } => {
                let used = flows::validate(name, steps, params)?;
                flows::stays_on(&origin, steps)?;
                steps::validate(steps)?;
                let live = steps
                    .iter()
                    .map(|step| flows::fill_in(step, params))
                    .collect::<Result<Vec<_>, _>>()?;
                let started = Instant::now();
                let mut prints = Vec::new();
                let extracted = match self
                    .drive(&live, control, &mut Mode::Record(&mut prints))
                    .await
                {
                    Ok(extracted) => extracted,
                    Err(stopped) => {
                        let label = live[stopped.index].label();
                        return Err(format!(
                            "flow {name:?} not saved: {}",
                            self.stopped(&stopped, live.len(), &label).await
                        ));
                    }
                };
                let flow = Flow {
                    steps: steps
                        .iter()
                        .zip(prints)
                        .map(|(step, target)| FlowStep {
                            step: step.clone(),
                            target,
                        })
                        .collect(),
                    params: used,
                };
                flows::no_secret_literals(&flow.steps)?;
                let (key, saved) = (origin.clone(), name.clone());
                stored(path, move |store| store.save(&key, &saved, &flow))
                    .await
                    .map_err(|error| reason(&error))?;
                let headline = format!(
                    "saved flow {name:?} for {origin}: {} steps in {} ms",
                    live.len(),
                    started.elapsed().as_millis()
                );
                self.done(headline, started, extracted).await
            }
            FlowCommand::Run { name, params } => {
                let (key, wanted) = (origin.clone(), name.clone());
                let flow = stored(path.clone(), move |store| store.get(&key, &wanted))
                    .await
                    .map_err(|error| reason(&error))?;
                let Some(flow) = flow else {
                    let key = origin.clone();
                    let saved = stored(path, move |store| store.list(&key))
                        .await
                        .map_err(|error| reason(&error))?;
                    let names: Vec<String> =
                        saved.into_iter().map(|summary| summary.name).collect();
                    return Err(format!(
                        "there is no flow {name:?} for {origin}; saved here: {}",
                        if names.is_empty() {
                            "none".to_owned()
                        } else {
                            names.join(", ")
                        }
                    ));
                };
                let live = flow
                    .steps
                    .iter()
                    .map(|step| flows::fill_in(&step.step, params))
                    .collect::<Result<Vec<_>, _>>()?;
                flows::stays_on(&origin, &live)?;
                let mut prints: Vec<Option<Fingerprint>> =
                    flow.steps.iter().map(|step| step.target.clone()).collect();
                let mut heals = 0;
                let started = Instant::now();
                let ran = self
                    .drive(
                        &live,
                        control,
                        &mut Mode::Replay {
                            prints: &mut prints,
                            heals: &mut heals,
                        },
                    )
                    .await;
                let took = started.elapsed().as_millis();
                let unsaved = if ran.is_ok() {
                    let steps: Vec<FlowStep> = flow
                        .steps
                        .iter()
                        .zip(&prints)
                        .map(|(step, target)| FlowStep {
                            step: step.step.clone(),
                            target: target.clone(),
                        })
                        .collect();
                    let (key, ran_name) = (origin.clone(), name.clone());
                    stored(path, move |store| store.ran(&key, &ran_name, &steps, heals))
                        .await
                        .err()
                } else {
                    None
                };
                match ran {
                    Ok(extracted) => {
                        let headline = format!(
                            "ran flow {name:?}: {} steps in {took} ms with no model calls{}",
                            live.len(),
                            match heals {
                                0 => String::new(),
                                1 => ", 1 step healed and saved".to_owned(),
                                heals => format!(", {heals} steps healed and saved"),
                            }
                        );
                        let mut text = self.done(headline, started, extracted).await?;
                        if let Some(error) = unsaved {
                            text.push_str(&format!(
                                "\nthe run was not recorded: {}",
                                reason(&error)
                            ));
                        }
                        Ok(text)
                    }
                    Err(stopped) => {
                        let label = flows::label(&flow.steps[stopped.index]);
                        Err(format!(
                            "flow {name:?} {}\nthe page no longer matches this flow; finish with browser_act and save the flow again",
                            self.stopped(&stopped, live.len(), &label).await
                        ))
                    }
                }
            }
            FlowCommand::List => {
                let key = origin.clone();
                let saved = stored(path, move |store| store.list(&key))
                    .await
                    .map_err(|error| reason(&error))?;
                if saved.is_empty() {
                    return Ok(format!("no flows saved for {origin}"));
                }
                let mut text = format!("flows for {origin}:");
                for summary in saved {
                    text.push_str(&format!(
                        "\n{:?}: {} steps, run {} times, {} heals",
                        summary.name, summary.steps, summary.runs, summary.heals
                    ));
                    if !summary.params.is_empty() {
                        text.push_str(&format!(", params {}", summary.params.join(", ")));
                    }
                }
                Ok(text)
            }
            FlowCommand::Delete { name } => {
                let (key, deleted) = (origin.clone(), name.clone());
                let removed = stored(path, move |store| store.delete(&key, &deleted))
                    .await
                    .map_err(|error| reason(&error))?;
                if removed {
                    Ok(format!("deleted flow {name:?} for {origin}"))
                } else {
                    Err(format!("there is no flow {name:?} for {origin}"))
                }
            }
        }
    }

    pub async fn fetch(
        &mut self,
        request: &PageRequest,
        control: &Control,
    ) -> Result<String, String> {
        let (method, timeout) = network::check(request)?;
        let headers: Map<String, Value> = request
            .headers
            .iter()
            .map(|(name, value)| (name.clone(), json!(value)))
            .collect();
        let _resumed = match method.as_str() {
            "GET" | "HEAD" => None,
            _ => Some(control.agent_input().await),
        };
        let raw = self
            .call(
                "request",
                json!([
                    request.url,
                    method,
                    headers,
                    request.body,
                    timeout,
                    network::MAX_RESPONSE,
                    network::RESPONSE_HEADERS
                ]),
            )
            .await
            .map_err(|error| reason(&error))?;
        let fetched: Fetched = serde_json::from_value(raw)
            .map_err(|error| format!("the answer was not understood: {error}"))?;
        let mut text = format!(
            "{} {} in {} ms, {} bytes: {method} {}",
            fetched.status, fetched.status_text, fetched.ms, fetched.size, fetched.url
        );
        for (name, value) in &fetched.headers {
            text.push_str(&format!("\n{name}: {value}"));
        }
        match &fetched.body {
            Some(body) if !body.is_empty() => {
                text.push('\n');
                text.push_str(body);
                if fetched.size as usize > body.len() {
                    text.push_str(&format!(
                        "\n… cut at {} KB of {} bytes",
                        network::MAX_RESPONSE / 1024,
                        fetched.size
                    ));
                }
            }
            Some(_) => text.push_str("\n(empty body)"),
            None => text.push_str("\n(binary body not shown)"),
        }
        Ok(text)
    }

    pub async fn network(
        &self,
        filter: Option<&str>,
        id: Option<u32>,
    ) -> Result<String, DisplayError> {
        let capture = self.capture.as_ref().ok_or_else(|| {
            DisplayError::Unavailable("network capture is not running on this tab".to_owned())
        })?;
        capture.list(&self.page, filter, id).await
    }

    pub async fn page_tools(
        &mut self,
        call: Option<&PageToolCall>,
        control: &Control,
    ) -> Result<String, String> {
        let Some(call) = call else {
            let listed = tokio::time::timeout(PAGE_TOOL_TIMEOUT, self.tools(None, ""))
                .await
                .map_err(|_| {
                    format!(
                        "the page did not list its tools in {} s",
                        PAGE_TOOL_TIMEOUT.as_secs()
                    )
                })?
                .map_err(|error| reason(&error))?;
            return Ok(match listed {
                None => "this page exposes no WebMCP tools (document.modelContext)".to_owned(),
                Some(listed) => webmcp::describe(&listed),
            });
        };
        let _resumed = control.agent_input().await;
        let started = Instant::now();
        let answered =
            tokio::time::timeout(PAGE_TOOL_TIMEOUT, self.tools(Some(&call.name), &call.input))
                .await
                .map_err(|_| {
                    format!(
                        "{} did not answer in {} s",
                        call.name,
                        PAGE_TOOL_TIMEOUT.as_secs()
                    )
                })?
                .map_err(|error| reason(&error))?
                .ok_or_else(|| {
                    "this page exposes no WebMCP tools (document.modelContext)".to_owned()
                })?;
        Ok(format!(
            "{} answered in {} ms:\n{}",
            call.name,
            started.elapsed().as_millis(),
            webmcp::answer(&answered)
        ))
    }

    async fn tools(
        &mut self,
        name: Option<&str>,
        input: &str,
    ) -> Result<Option<Value>, DisplayError> {
        let found = self.run(&webmcp::isolated(name, input)).await?;
        if !found.is_null() {
            return Ok(Some(found));
        }
        webmcp::main_world(&self.page, name, input).await
    }

    async fn tool_names(&mut self) -> Vec<String> {
        match tokio::time::timeout(SNAPSHOT_TOOLS_TIMEOUT, self.tools(None, "")).await {
            Ok(Ok(Some(listed))) => webmcp::names(&listed),
            _ => Vec::new(),
        }
    }

    async fn location(&mut self) -> Result<String, DisplayError> {
        let href = self.call("location", json!([])).await?;
        Ok(href.as_str().unwrap_or_default().to_owned())
    }

    async fn drive(
        &mut self,
        batch: &[BrowserStep],
        control: &Control,
        mode: &mut Mode<'_>,
    ) -> Result<Vec<String>, Stopped> {
        let mut extracted = Vec::new();
        for (index, step) in batch.iter().enumerate() {
            let mark = self.mark();
            let last = index + 1 == batch.len();
            let stepped = if is_input(step) {
                let _resumed = control.agent_input().await;
                self.bound(step, index, mode).await
            } else {
                self.bound(step, index, mode).await
            };
            let done = match stepped {
                Ok(text) => self.after(mark, last).await.map(|()| text),
                Err(error) => Err(error),
            };
            match done {
                Ok(Some(text)) => extracted.push(format!("{}: {text}", step.label())),
                Ok(None) => {}
                Err(error) => return Err(Stopped { index, error }),
            }
        }
        Ok(extracted)
    }

    async fn bound(
        &mut self,
        step: &BrowserStep,
        index: usize,
        mode: &mut Mode<'_>,
    ) -> Result<Option<String>, DisplayError> {
        match mode {
            Mode::Plain => self.step(step).await,
            Mode::Record(prints) => {
                let print = match flows::element_of(step) {
                    Some(element) => Some(self.fingerprint(element).await?),
                    None => None,
                };
                prints.push(print);
                self.step(step).await
            }
            Mode::Replay { prints, heals } => {
                let Some(print) = prints[index].clone() else {
                    return self.step(step).await;
                };
                let is_gone_wait = matches!(
                    step,
                    BrowserStep::Wait {
                        until: BrowserWait::ElementGone(_),
                        ..
                    }
                );
                let located = if is_gone_wait {
                    match flows::locate(&print, &self.candidates(&print).await?) {
                        Ok(located) => located,
                        Err(_) => return Ok(None),
                    }
                } else {
                    self.locate(&print).await?
                };
                let text = self
                    .step(&flows::with_element(step, &located.element))
                    .await?;
                if located.is_healed {
                    prints[index] = Some(located.print);
                    **heals += 1;
                }
                Ok(text)
            }
        }
    }

    async fn fingerprint(&mut self, element: &str) -> Result<Fingerprint, DisplayError> {
        let raw = self.call("fingerprint", json!([element])).await?;
        serde_json::from_value(raw).map_err(|error| {
            DisplayError::Failed(format!("element fingerprint not understood: {error}"))
        })
    }

    async fn locate(&mut self, print: &Fingerprint) -> Result<Located, DisplayError> {
        let deadline = Instant::now() + Duration::from_millis(AUTO_WAIT_MS.into());
        loop {
            let candidates = self.candidates(print).await?;
            match flows::locate(print, &candidates) {
                Ok(located) => return Ok(located),
                Err(missed) if Instant::now() >= deadline => {
                    return Err(DisplayError::InvalidAction(missed));
                }
                Err(_) => tokio::time::sleep(RELOCATE).await,
            }
        }
    }

    async fn candidates(&mut self, print: &Fingerprint) -> Result<Vec<Candidate>, DisplayError> {
        let raw = self
            .call("candidates", json!([print, MAX_CANDIDATES]))
            .await?;
        serde_json::from_value(raw)
            .map_err(|error| DisplayError::Failed(format!("page elements not understood: {error}")))
    }

    async fn done(
        &mut self,
        headline: String,
        started: Instant,
        extracted: Vec<String>,
    ) -> Result<String, String> {
        let acted = started.elapsed();
        let snapshot = self
            .snapshot(Look::Changes)
            .await
            .map_err(|error| format!("the steps ran but no snapshot: {error}"))?;
        let mut text = format!(
            "{headline}, snapshot in {} ms",
            (started.elapsed() - acted).as_millis()
        );
        for line in extracted {
            text.push('\n');
            text.push_str(&line);
        }
        text.push('\n');
        text.push_str(&snapshot);
        Ok(text)
    }

    async fn stopped(&mut self, stopped: &Stopped, total: usize, label: &str) -> String {
        let snapshot = self
            .snapshot(Look::Full)
            .await
            .unwrap_or_else(|error| format!("no snapshot: {error}"));
        format!(
            "step {} of {total} ({label}) failed: {}\n{snapshot}",
            stopped.index + 1,
            reason(&stopped.error)
        )
    }

    async fn step(&mut self, step: &BrowserStep) -> Result<Option<String>, DisplayError> {
        match step {
            BrowserStep::Click { element } => {
                let (at, size) = self.point("point", element).await?;
                self.input(Action::LeftClick(click(at)), size).await?;
            }
            BrowserStep::DoubleClick { element } => {
                let (at, size) = self.point("point", element).await?;
                self.input(Action::DoubleClick(click(at)), size).await?;
            }
            BrowserStep::Hover { element } => {
                let (at, size) = self.point("point", element).await?;
                self.input(Action::MouseMove(at), size).await?;
            }
            BrowserStep::Fill { element, value } => self.fill(element, value).await?,
            BrowserStep::Type { element, text } => {
                if let Some(element) = element {
                    self.call("focus", json!([element, AUTO_WAIT_MS])).await?;
                }
                self.input(Action::Type(text.clone()), ANY_SIZE).await?;
            }
            BrowserStep::Select { element, value } => self.select(element, value).await?,
            BrowserStep::Press { key } => {
                self.input(
                    Action::Key {
                        combo: key.clone(),
                        repeat: 1,
                    },
                    ANY_SIZE,
                )
                .await?;
            }
            BrowserStep::Scroll {
                direction,
                amount,
                element,
            } => {
                let (at, size) = match element {
                    Some(element) => self.point("center", element).await?,
                    None => position(self.call("viewport", json!([])).await?)?,
                };
                self.input(
                    Action::Scroll {
                        direction: scroll_direction(*direction),
                        amount: amount.unwrap_or(DEFAULT_SCROLL),
                        at: Some(at),
                        modifiers: None,
                    },
                    size,
                )
                .await?;
            }
            BrowserStep::Wait { until, timeout_ms } => {
                let timeout = timeout_ms.unwrap_or(DEFAULT_WAIT_MS);
                match until {
                    BrowserWait::Ms(ms) => {
                        tokio::time::sleep(Duration::from_millis((*ms).into())).await;
                    }
                    BrowserWait::Text(text) => self.wait("text", text, timeout).await?,
                    BrowserWait::Selector(selector) => {
                        self.wait("selector", selector, timeout).await?;
                    }
                    BrowserWait::ElementGone(element) => {
                        self.wait("gone", element, timeout).await?;
                    }
                    BrowserWait::Idle => self.wait("idle", "", timeout).await?,
                }
            }
            BrowserStep::Extract { element, selector } => {
                let text = self.call("extract", json!([element, selector])).await?;
                return Ok(Some(text.as_str().unwrap_or_default().to_owned()));
            }
            BrowserStep::Navigate { url } => self.navigate(url).await?,
            BrowserStep::Back => self.history(-1).await?,
            BrowserStep::Forward => self.history(1).await?,
            BrowserStep::Reload => {
                let mark = self.mark();
                self.page.send("Page.reload", json!({})).await?;
                self.load(mark).await?;
            }
            BrowserStep::TabNew { url } => {
                self.open_tab().await?;
                if let Some(url) = url {
                    self.navigate(url).await?;
                }
            }
            BrowserStep::TabSwitch { index } => self.switch_tab(*index).await?,
            BrowserStep::TabClose { index } => self.close_tab(*index).await?,
        }
        Ok(None)
    }

    async fn select(&mut self, element: &str, value: &str) -> Result<(), DisplayError> {
        let raw = self
            .call("selectPlan", json!([element, value, AUTO_WAIT_MS]))
            .await?;
        let plan: SelectPlan = serde_json::from_value(raw).map_err(|error| {
            DisplayError::Failed(format!("select plan not understood: {error}"))
        })?;
        if plan.index == plan.current {
            return Ok(());
        }
        let (at, size) = position(plan.at)?;
        self.input(Action::LeftClick(click(at)), size).await?;
        if !plan.listed {
            let is_open = self.call("isOpen", json!([element])).await? == true;
            let key = if plan.moves > 0 { "Down" } else { "Up" };
            self.keys(
                key,
                u32::try_from(plan.moves.unsigned_abs()).unwrap_or(u32::MAX),
            )
            .await?;
            if is_open {
                self.keys("Return", 1).await?;
            }
        }
        let raw = self.call("selected", json!([element])).await?;
        let chosen: Chosen = serde_json::from_value(raw)
            .map_err(|error| DisplayError::Failed(format!("selection not understood: {error}")))?;
        if chosen.index != plan.index {
            return Err(DisplayError::Failed(format!(
                "{element} shows {:?} after choosing {value:?}",
                chosen.text
            )));
        }
        Ok(())
    }

    async fn keys(&self, combo: &str, count: u32) -> Result<(), DisplayError> {
        if count > MAX_KEY_MOVES {
            return Err(DisplayError::InvalidAction(format!(
                "that needs {count} key presses; at most {MAX_KEY_MOVES}"
            )));
        }
        let keys = vec![combo.to_owned(); usize::try_from(count).unwrap_or_default()];
        page_input::taps(&self.page, &keys).await
    }

    async fn set_value(&mut self, element: &str, value: &str) -> Result<(), DisplayError> {
        let kind = self.call("valueKind", json!([element])).await?;
        match kind.as_str() {
            Some("range") => {
                let raw = self.call("rangePlan", json!([element, value])).await?;
                let Some(plan) =
                    serde_json::from_value::<Option<RangePlan>>(raw).map_err(|error| {
                        DisplayError::Failed(format!("slider plan not understood: {error}"))
                    })?
                else {
                    self.call("setValue", json!([element, value])).await?;
                    return Ok(());
                };
                let (at, size) = position(plan.at)?;
                self.input(Action::LeftClick(click(at)), size).await?;
                let moves = self.range_moves(element, &plan.target).await?;
                let key = if moves > 0 { "Up" } else { "Down" };
                self.keys(key, u32::try_from(moves.unsigned_abs()).unwrap_or(u32::MAX))
                    .await?;
                if self.range_moves(element, &plan.target).await? == 0 {
                    return Ok(());
                }
                let shown = self.call("valueOf", json!([element])).await?;
                Err(DisplayError::Failed(format!(
                    "{element} shows {shown} after moving it to {}",
                    plan.target
                )))
            }
            Some("color" | "week") => {
                self.call("setValue", json!([element, value])).await?;
                Ok(())
            }
            _ => {
                let keys = self.call("fieldKeys", json!([element, value])).await?;
                let keys: Vec<String> = serde_json::from_value(keys).map_err(|_| {
                    DisplayError::InvalidAction(format!(
                        "{value:?} is not a value for {element}; use YYYY-MM-DD for dates, HH:MM for times, YYYY-MM-DDTHH:MM for date and time, YYYY-MM for months"
                    ))
                })?;
                page_input::taps(&self.page, &keys).await?;
                self.check_value(element, value).await
            }
        }
    }

    async fn range_moves(&mut self, element: &str, target: &str) -> Result<i64, DisplayError> {
        Ok(self
            .call("rangeMoves", json!([element, target]))
            .await?
            .as_i64()
            .unwrap_or_default())
    }

    async fn check_value(&mut self, element: &str, wanted: &str) -> Result<(), DisplayError> {
        let shown = self.call("valueOf", json!([element])).await?;
        if shown.as_str() == Some(wanted) {
            return Ok(());
        }
        Err(DisplayError::Failed(format!(
            "{element} shows {shown} after typing {wanted:?}"
        )))
    }

    async fn fill(&mut self, element: &str, value: &str) -> Result<(), DisplayError> {
        let mode = self.call("clear", json!([element, AUTO_WAIT_MS])).await?;
        if mode == "value" {
            return self.set_value(element, value).await;
        }
        let action = if value.is_empty() {
            Action::Key {
                combo: "BackSpace".to_owned(),
                repeat: 1,
            }
        } else {
            Action::Type(value.to_owned())
        };
        self.input(action, ANY_SIZE).await
    }

    async fn wait(&mut self, kind: &str, arg: &str, timeout: u32) -> Result<(), DisplayError> {
        self.call("wait", json!([kind, arg, timeout]))
            .await
            .map(drop)
    }

    async fn history(&mut self, delta: i64) -> Result<(), DisplayError> {
        let history: History = self
            .page
            .cdp
            .call(
                Some(&self.page.session),
                "Page.getNavigationHistory",
                json!({}),
            )
            .await?;
        let entry = history
            .current
            .checked_add_signed(delta as isize)
            .and_then(|index| history.entries.get(index))
            .ok_or_else(|| {
                DisplayError::InvalidAction(format!(
                    "there is no page to go {}",
                    if delta < 0 { "back to" } else { "forward to" }
                ))
            })?;
        let mark = self.mark();
        self.page
            .send(
                "Page.navigateToHistoryEntry",
                json!({ "entryId": entry.id }),
            )
            .await?;
        self.load(mark).await
    }

    async fn after(&mut self, mark: Mark, last: bool) -> Result<(), DisplayError> {
        self.drain();
        if last && !self.is_navigating(mark) {
            let (quiet, max) = FINAL_SETTLE;
            match self.call("settle", json!([quiet, max])).await {
                Err(error) if is_navigation(&error) => {}
                settled => {
                    settled?;
                }
            }
            self.drain();
        }
        if self.is_navigating(mark) {
            self.load(mark).await?;
        }
        Ok(())
    }

    fn is_navigating(&self, mark: Mark) -> bool {
        self.starts > mark.starts || self.navigations > mark.navigations
    }

    async fn load(&mut self, mark: Mark) -> Result<(), DisplayError> {
        let deadline = Instant::now() + LOAD_TIMEOUT;
        if !self.commit(mark, deadline).await? {
            return Ok(());
        }
        let left = deadline.saturating_duration_since(Instant::now());
        self.call(
            "loaded",
            json!([
                "interactive",
                left.as_millis().clamp(1, u128::from(u32::MAX))
            ]),
        )
        .await
        .map(drop)
    }

    async fn commit(&mut self, mark: Mark, deadline: Instant) -> Result<bool, DisplayError> {
        loop {
            self.drain();
            if self.navigations > mark.navigations {
                return Ok(true);
            }
            if self.stops > mark.stops {
                return Ok(false);
            }
            match tokio::time::timeout_at(deadline, self.events.recv()).await {
                Ok(Some(event)) => self.note(&event),
                Ok(None) => {
                    return Err(DisplayError::Failed(
                        "the browser closed its DevTools connection".to_owned(),
                    ));
                }
                Err(_) => {
                    return Err(DisplayError::Failed(format!(
                        "the page did not navigate in {} s",
                        LOAD_TIMEOUT.as_secs()
                    )));
                }
            }
        }
    }

    fn mark(&mut self) -> Mark {
        self.drain();
        Mark {
            navigations: self.navigations,
            starts: self.starts,
            stops: self.stops,
        }
    }

    fn drain(&mut self) {
        loop {
            match self.events.try_recv() {
                Ok(event) => self.note(&event),
                Err(TryRecvError::Empty | TryRecvError::Disconnected) => return,
            }
        }
    }

    fn note(&mut self, event: &Event) {
        let frame = match event.method.as_str() {
            "Page.frameNavigated" => &event.params["frame"]["id"],
            _ => &event.params["frameId"],
        };
        if frame.as_str() != Some(self.page.target_id.as_str()) {
            return;
        }
        match event.method.as_str() {
            "Page.frameNavigated" => {
                self.navigations += 1;
                self.is_world_stale = true;
            }
            "Page.navigatedWithinDocument" => self.navigations += 1,
            "Page.frameRequestedNavigation" if event.params["disposition"] == "currentTab" => {
                self.starts += 1;
            }
            "Page.frameStartedLoading" => self.starts += 1,
            "Page.frameStoppedLoading" => self.stops += 1,
            _ => {}
        }
    }

    async fn view(&mut self) -> Result<View, DisplayError> {
        let raw = self.call("snapshot", json!([MAX_ITEMS])).await?;
        let view: View = serde_json::from_value(raw).map_err(|error| {
            DisplayError::Failed(format!("page snapshot not understood: {error}"))
        })?;
        self.next_ref = self.next_ref.max(view.next);
        Ok(view)
    }

    async fn point(
        &mut self,
        function: &str,
        element: &str,
    ) -> Result<(Point, (u16, u16)), DisplayError> {
        position(self.call(function, json!([element, AUTO_WAIT_MS])).await?)
    }

    async fn input(&self, action: Action, size: (u16, u16)) -> Result<(), DisplayError> {
        page_input::perform(&self.page, &self.pointer, action, size)
            .await
            .map(drop)
    }

    async fn call(&mut self, function: &str, args: Value) -> Result<Value, DisplayError> {
        let expression = format!("{}.{function}(...{args})", self.global);
        self.run(&expression).await
    }

    async fn run(&mut self, expression: &str) -> Result<Value, DisplayError> {
        let mut is_retry = false;
        loop {
            let mark = self.mark();
            let context = self.world().await?;
            match evaluate(&self.page, context, expression).await {
                Err(error) if !is_retry && self.is_stale(&error) => {
                    self.world = None;
                    is_retry = true;
                }
                Err(error) if !is_retry && is_navigation(&error) => {
                    self.world = None;
                    is_retry = true;
                    self.commit(mark, Instant::now() + LOAD_TIMEOUT).await?;
                }
                result => return result,
            }
        }
    }

    fn is_stale(&self, error: &DisplayError) -> bool {
        matches!(error, DisplayError::Failed(reason)
            if reason.contains("Cannot find context")
                || reason.contains(&format!("{} is not defined", self.global)))
    }

    async fn world(&mut self) -> Result<i64, DisplayError> {
        self.drain();
        if let Some(world) = &self.world
            && !self.is_world_stale
        {
            return Ok(world.context);
        }
        let tree: FrameTree = self
            .page
            .cdp
            .call(Some(&self.page.session), "Page.getFrameTree", json!({}))
            .await?;
        self.is_world_stale = false;
        if let Some(world) = &self.world
            && world.loader == tree.tree.frame.loader
        {
            return Ok(world.context);
        }
        let created: CreatedWorld = self
            .page
            .cdp
            .call(
                Some(&self.page.session),
                "Page.createIsolatedWorld",
                json!({
                    "frameId": tree.tree.frame.id,
                    "worldName": self.world_name,
                    "grantUniveralAccess": true,
                }),
            )
            .await?;
        let source = WALKER
            .replacen(WALKER_GLOBAL, &format!("globalThis.{} =", self.global), 1)
            .replacen(WALKER_SEED, &format!("let next = {};", self.next_ref), 1);
        evaluate(&self.page, created.context, &source).await?;
        self.world = Some(World {
            context: created.context,
            loader: tree.tree.frame.loader,
        });
        Ok(created.context)
    }

    async fn tab_list(&mut self) -> Result<Vec<TargetInfo>, DisplayError> {
        let mut targets = page_targets(&self.page.cdp).await?;
        self.tab_order
            .retain(|known| targets.iter().any(|target| target.id == *known));
        for target in targets.iter().rev() {
            if !self.tab_order.contains(&target.id) {
                self.tab_order.push(target.id.clone());
            }
        }
        targets.sort_by_key(|target| self.tab_order.iter().position(|known| *known == target.id));
        Ok(targets)
    }

    async fn tab_titles(&mut self) -> Result<Option<Tabs>, DisplayError> {
        match &self.tabs {
            TabMode::Targets => {
                let targets = self.tab_list().await?;
                Ok(Some(Tabs {
                    active: targets
                        .iter()
                        .position(|target| target.id == self.page.target_id)
                        .unwrap_or_default(),
                    titles: targets
                        .into_iter()
                        .map(|target| {
                            if target.title.is_empty() {
                                target.url
                            } else {
                                target.title
                            }
                        })
                        .collect(),
                }))
            }
            #[cfg(target_os = "macos")]
            TabMode::Hosted(host) => {
                let listed = host.list();
                Ok(Some(Tabs {
                    active: listed
                        .iter()
                        .position(|tab| tab.page.target_id == self.page.target_id)
                        .unwrap_or_default(),
                    titles: listed.into_iter().map(|tab| tab.title).collect(),
                }))
            }
            TabMode::Fixed => Ok(None),
        }
    }

    async fn open_tab(&mut self) -> Result<(), DisplayError> {
        match &self.tabs {
            TabMode::Targets => {
                let target = create_target(&self.page.cdp).await?;
                self.switch(&target, true).await
            }
            #[cfg(target_os = "macos")]
            TabMode::Hosted(host) => {
                let page = host.clone().open().await?;
                self.adopt(page).await
            }
            TabMode::Fixed => Err(no_tabs()),
        }
    }

    async fn switch_tab(&mut self, index: u32) -> Result<(), DisplayError> {
        match &self.tabs {
            TabMode::Targets => {
                let target = self.tab_at(index).await?;
                self.switch(&target, true).await
            }
            #[cfg(target_os = "macos")]
            TabMode::Hosted(host) => {
                let host = host.clone();
                let listed = host.list();
                let tab = tab_number(index, listed.len()).map(|at| listed[at].id)?;
                let page = host.show(tab).await?;
                self.adopt(page).await
            }
            TabMode::Fixed => Err(no_tabs()),
        }
    }

    async fn close_tab(&mut self, index: Option<u32>) -> Result<(), DisplayError> {
        match &self.tabs {
            TabMode::Targets => {
                let targets = self.tab_list().await?;
                if targets.len() < 2 {
                    return Err(last_tab());
                }
                let closing = match index {
                    Some(index) => self.tab_at(index).await?,
                    None => self.page.target_id.clone(),
                };
                if closing == self.page.target_id {
                    let next = targets
                        .iter()
                        .find(|target| target.id != closing)
                        .map(|target| target.id.clone())
                        .ok_or_else(last_tab)?;
                    self.switch(&next, true).await?;
                }
                self.page
                    .cdp
                    .call::<Value>(None, "Target.closeTarget", json!({ "targetId": closing }))
                    .await
                    .map(drop)
            }
            #[cfg(target_os = "macos")]
            TabMode::Hosted(host) => {
                let host = host.clone();
                let listed = host.list();
                if listed.len() < 2 {
                    return Err(last_tab());
                }
                let current = listed
                    .iter()
                    .position(|tab| tab.page.target_id == self.page.target_id);
                let closing = match index {
                    Some(index) => tab_number(index, listed.len())?,
                    None => current.ok_or_else(|| {
                        DisplayError::Failed("the current tab is not listed".to_owned())
                    })?,
                };
                if Some(closing) == current {
                    let next = listed
                        .iter()
                        .enumerate()
                        .find(|(at, _)| *at != closing)
                        .map(|(_, tab)| tab.id)
                        .ok_or_else(last_tab)?;
                    let page = host.show(next).await?;
                    self.adopt(page).await?;
                }
                host.close(listed[closing].id).await
            }
            TabMode::Fixed => Err(no_tabs()),
        }
    }

    #[cfg(target_os = "macos")]
    async fn adopt(&mut self, page: Page) -> Result<(), DisplayError> {
        self.page = page;
        self.events = self.page.cdp.watch(&self.page.session, LIFECYCLE);
        self.world = None;
        self.is_world_stale = false;
        self.capture_network().await
    }

    async fn tab_at(&mut self, index: u32) -> Result<String, DisplayError> {
        let targets = self.tab_list().await?;
        tab_number(index, targets.len()).map(|at| targets[at].id.clone())
    }

    async fn visible_target(&self) -> Result<Option<String>, DisplayError> {
        let targets = page_targets(&self.page.cdp).await?;
        if targets.len() < 2 {
            return Ok(None);
        }
        let (score, target) = focused_target(&self.page.cdp, &targets).await?;
        Ok((score > 0 && target != self.page.target_id).then_some(target))
    }

    async fn switch(&mut self, target: &str, activate: bool) -> Result<(), DisplayError> {
        let page = attach(&self.page.cdp, target).await?;
        let previous = std::mem::replace(&mut self.page, page);
        detach(&previous).await;
        self.events = self.page.cdp.watch(&self.page.session, LIFECYCLE);
        self.world = None;
        self.is_world_stale = false;
        self.capture_network().await?;
        if !activate {
            return Ok(());
        }
        self.page
            .cdp
            .call::<Value>(None, "Target.activateTarget", json!({ "targetId": target }))
            .await
            .map(drop)
    }
}

async fn stored<T: Send + 'static>(
    path: PathBuf,
    work: impl FnOnce(&Store) -> Result<T, DisplayError> + Send + 'static,
) -> Result<T, DisplayError> {
    tokio::task::spawn_blocking(move || work(&Store::open(&path)?))
        .await
        .map_err(|error| DisplayError::Failed(format!("flow store: {error}")))?
}

async fn evaluate(page: &Page, context: i64, expression: &str) -> Result<Value, DisplayError> {
    let evaluated: Evaluated = page
        .cdp
        .call(
            Some(&page.session),
            "Runtime.evaluate",
            json!({
                "expression": expression,
                "contextId": context,
                "returnByValue": true,
                "awaitPromise": true,
                "silent": true,
            }),
        )
        .await?;
    if let Some(exception) = evaluated.exception {
        let described = exception
            .exception
            .and_then(|thrown| thrown.description)
            .unwrap_or(exception.text);
        let first = described.lines().next().unwrap_or_default();
        return Err(DisplayError::Failed(
            first.strip_prefix("Error: ").unwrap_or(first).to_owned(),
        ));
    }
    Ok(evaluated.result.value.unwrap_or(Value::Null))
}

async fn page_targets(cdp: &Cdp) -> Result<Vec<TargetInfo>, DisplayError> {
    let list: TargetList = cdp.call(None, "Target.getTargets", json!({})).await?;
    Ok(list
        .infos
        .into_iter()
        .filter(|target| target.kind == "page" && !target.url.starts_with("devtools://"))
        .collect())
}

async fn create_target(cdp: &Cdp) -> Result<String, DisplayError> {
    let created: Created = cdp
        .call(None, "Target.createTarget", json!({ "url": BLANK }))
        .await?;
    Ok(created.target)
}

async fn attach(cdp: &Cdp, target: &str) -> Result<Page, DisplayError> {
    let attached: Attached = cdp
        .call(
            None,
            "Target.attachToTarget",
            json!({ "targetId": target, "flatten": true }),
        )
        .await?;
    let page = Page {
        cdp: cdp.clone(),
        session: attached.session,
        target_id: target.to_owned(),
    };
    page.send("Page.enable", json!({})).await?;
    Ok(page)
}

async fn detach(page: &Page) {
    let _ = page
        .cdp
        .call::<Value>(
            None,
            "Target.detachFromTarget",
            json!({ "sessionId": page.session }),
        )
        .await;
}

async fn focused_target(cdp: &Cdp, targets: &[TargetInfo]) -> Result<(u64, String), DisplayError> {
    let mut best = (0, targets.last().map(|target| target.id.clone()));
    for target in targets {
        let page = attach(cdp, &target.id).await?;
        let mut probe = Browser::new(page, TabMode::Fixed);
        let score = probe
            .call("scoreFocus", json!([]))
            .await
            .ok()
            .and_then(|score| score.as_u64())
            .unwrap_or_default();
        detach(&probe.page).await;
        if score > best.0 {
            best = (score, Some(target.id.clone()));
        }
    }
    let (score, target) = best;
    target
        .map(|target| (score, target))
        .ok_or_else(|| DisplayError::Failed("the browser has no page".to_owned()))
}

pub(crate) enum TabMode {
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    Targets,
    #[cfg(target_os = "macos")]
    Hosted(crate::stack::HostTabs),
    Fixed,
}

fn tab_number(index: u32, count: usize) -> Result<usize, DisplayError> {
    usize::try_from(index)
        .ok()
        .and_then(|index| index.checked_sub(1))
        .filter(|at| *at < count)
        .ok_or_else(|| {
            DisplayError::InvalidAction(format!("there is no tab {index}; there are {count} tabs"))
        })
}

fn last_tab() -> DisplayError {
    DisplayError::InvalidAction("cannot close the last tab".to_owned())
}

fn no_tabs() -> DisplayError {
    DisplayError::InvalidAction("this browser has no tabs to manage; use navigate".to_owned())
}

fn position(value: Value) -> Result<(Point, (u16, u16)), DisplayError> {
    let numbers: Vec<u16> = serde_json::from_value(value).map_err(|error| {
        DisplayError::Failed(format!("element position not understood: {error}"))
    })?;
    match numbers.as_slice() {
        [x, y, width, height] => Ok((Point { x: *x, y: *y }, (*width, *height))),
        _ => Err(DisplayError::Failed(
            "element position not understood".to_owned(),
        )),
    }
}

fn click(at: Point) -> Click {
    Click {
        at: Some(at),
        modifiers: None,
    }
}

fn is_input(step: &BrowserStep) -> bool {
    matches!(
        step,
        BrowserStep::Click { .. }
            | BrowserStep::DoubleClick { .. }
            | BrowserStep::Hover { .. }
            | BrowserStep::Fill { .. }
            | BrowserStep::Type { .. }
            | BrowserStep::Select { .. }
            | BrowserStep::Press { .. }
            | BrowserStep::Scroll { .. }
    )
}

fn scroll_direction(direction: StepDirection) -> ScrollDirection {
    match direction {
        StepDirection::Up => ScrollDirection::Up,
        StepDirection::Down => ScrollDirection::Down,
        StepDirection::Left => ScrollDirection::Left,
        StepDirection::Right => ScrollDirection::Right,
    }
}

fn is_navigation(error: &DisplayError) -> bool {
    matches!(error, DisplayError::Failed(reason)
        if reason.contains("Execution context was destroyed")
            || reason.contains("Inspected target navigated or closed")
            || reason.contains("Cannot find context"))
}

fn reason(error: &DisplayError) -> String {
    match error {
        DisplayError::Failed(reason) | DisplayError::InvalidAction(reason) => reason.clone(),
        other => other.to_string(),
    }
}
