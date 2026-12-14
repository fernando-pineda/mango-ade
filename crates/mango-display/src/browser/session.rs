use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::time::Duration;

use mango_protocol::bots::{BrowserStep, BrowserWait, ScrollDirection as StepDirection};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::mpsc::{self, error::TryRecvError};
use tokio::time::Instant;

use super::snapshot::{self, Snapshot, Tabs, View};
use super::steps::{self, DEFAULT_SCROLL, DEFAULT_WAIT_MS};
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

pub struct Browser {
    page: Page,
    pointer: Pointer,
    owns_tabs: bool,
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
    pub fn new(page: Page, owns_tabs: bool) -> Self {
        let token = RandomState::new().build_hasher().finish();
        let events = page.cdp.watch(&page.session, LIFECYCLE);
        Self {
            page,
            pointer: Pointer::new(),
            owns_tabs,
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
        }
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
        Ok(Self::new(page, true))
    }

    pub async fn is_alive(&self) -> bool {
        if self.page.cdp.is_closed() {
            return false;
        }
        if !self.owns_tabs {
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
            && self.owns_tabs
            && let Some(target) = self.visible_target().await?
        {
            self.switch(&target, false).await?;
            view = self.view().await?;
        }
        let tabs = if self.owns_tabs {
            Some(self.tabs().await?)
        } else {
            None
        };
        let snapshot = Snapshot { view, tabs };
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
        let mut extracted = Vec::new();
        for (index, step) in batch.iter().enumerate() {
            let mark = self.mark();
            let last = index + 1 == batch.len();
            let stepped = if is_input(step) {
                let _resumed = control.agent_input().await;
                self.step(step).await
            } else {
                self.step(step).await
            };
            let done = match stepped {
                Ok(text) => self.after(mark, last).await.map(|()| text),
                Err(error) => Err(error),
            };
            match done {
                Ok(Some(text)) => extracted.push(format!("{}: {text}", step.label())),
                Ok(None) => {}
                Err(error) => {
                    let snapshot = self
                        .snapshot(Look::Full)
                        .await
                        .unwrap_or_else(|error| format!("no snapshot: {error}"));
                    return Err(format!(
                        "step {} of {} ({}) failed: {}\n{snapshot}",
                        index + 1,
                        batch.len(),
                        step.label(),
                        reason(&error)
                    ));
                }
            }
        }
        let acted = started.elapsed().as_millis();
        let snapshot = self
            .snapshot(Look::Changes)
            .await
            .map_err(|error| format!("the steps ran but no snapshot: {error}"))?;
        let mut text = format!(
            "done: {} steps in {acted} ms, snapshot in {} ms",
            batch.len(),
            started.elapsed().as_millis() - acted
        );
        for line in extracted {
            text.push('\n');
            text.push_str(&line);
        }
        text.push('\n');
        text.push_str(&snapshot);
        Ok(text)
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
            BrowserStep::Select { element, value } => {
                self.call("choose", json!([element, value])).await?;
            }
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
                self.require_tabs()?;
                let target = create_target(&self.page.cdp).await?;
                self.switch(&target, true).await?;
                if let Some(url) = url {
                    self.navigate(url).await?;
                }
            }
            BrowserStep::TabSwitch { index } => {
                self.require_tabs()?;
                let target = self.tab_at(*index).await?;
                self.switch(&target, true).await?;
            }
            BrowserStep::TabClose { index } => {
                self.require_tabs()?;
                let targets = self.tab_list().await?;
                if targets.len() < 2 {
                    return Err(DisplayError::InvalidAction(
                        "cannot close the last tab".to_owned(),
                    ));
                }
                let closing = match index {
                    Some(index) => self.tab_at(*index).await?,
                    None => self.page.target_id.clone(),
                };
                if closing == self.page.target_id {
                    let next = targets
                        .iter()
                        .find(|target| target.id != closing)
                        .map(|target| target.id.clone())
                        .ok_or_else(|| {
                            DisplayError::InvalidAction("cannot close the last tab".to_owned())
                        })?;
                    self.switch(&next, true).await?;
                }
                self.page
                    .cdp
                    .call::<Value>(None, "Target.closeTarget", json!({ "targetId": closing }))
                    .await?;
            }
        }
        Ok(None)
    }

    async fn fill(&mut self, element: &str, value: &str) -> Result<(), DisplayError> {
        let mode = self.call("clear", json!([element, AUTO_WAIT_MS])).await?;
        if mode == "value" {
            self.call("setValue", json!([element, value])).await?;
            return Ok(());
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
        let mut is_retry = false;
        loop {
            let mark = self.mark();
            let context = self.world().await?;
            match evaluate(&self.page, context, &expression).await {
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

    async fn tabs(&mut self) -> Result<Tabs, DisplayError> {
        let targets = self.tab_list().await?;
        Ok(Tabs {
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
        })
    }

    async fn tab_at(&mut self, index: u32) -> Result<String, DisplayError> {
        let targets = self.tab_list().await?;
        usize::try_from(index)
            .ok()
            .and_then(|index| index.checked_sub(1))
            .and_then(|index| targets.get(index))
            .map(|target| target.id.clone())
            .ok_or_else(|| {
                DisplayError::InvalidAction(format!(
                    "there is no tab {index}; there are {} tabs",
                    targets.len()
                ))
            })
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
        if !activate {
            return Ok(());
        }
        self.page
            .cdp
            .call::<Value>(None, "Target.activateTarget", json!({ "targetId": target }))
            .await
            .map(drop)
    }

    fn require_tabs(&self) -> Result<(), DisplayError> {
        if self.owns_tabs {
            Ok(())
        } else {
            Err(DisplayError::InvalidAction(
                "tab steps are not available on this browser yet; use navigate".to_owned(),
            ))
        }
    }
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
        let mut probe = Browser::new(page, false);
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
