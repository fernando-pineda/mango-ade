use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tokio::sync::{broadcast, mpsc};
use tokio::task::JoinHandle;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use crate::cerebras::{EscalationPolicy, PlanOutcome, PlanRequest, Planner};
use crate::driver::{
    AxElement, AxSnapshot, DesktopDriver, DriverError, DriverEvent, ExecAction, OverlayCommand,
    SettlePlan,
};
use crate::frame::{Frame, TileHash};
use crate::geometry::{CoordinateSpace, Mapper, Point, Rect};
use crate::guard::{self, GuardContext, Verdict};
use crate::narration::Narration;
use crate::protocol::{Action, Annotation, Mode, OCR_BASE, Target};
use crate::speech::{Decision, IncrementalDispatcher, SpeechEvent};

#[derive(Debug, Clone, PartialEq)]
pub struct EngineConfig {
    pub space: CoordinateSpace,
    pub pause_on_user_input: bool,
    pub overlay: bool,
    pub escalate_on_stall: bool,
    pub speak_feedback: bool,
    pub speed: ActionSpeed,
    pub instructions: String,
    pub history_frames: usize,
    pub stability: Duration,
    pub settle_quiet: Duration,
    pub settle_no_change: Duration,
    pub settle_timeout: Duration,
    pub frame_poll: Duration,
    pub narration: Narration,
}

impl Default for EngineConfig {
    fn default() -> Self {
        Self {
            space: CoordinateSpace::Normalized,
            pause_on_user_input: true,
            overlay: true,
            escalate_on_stall: true,
            speak_feedback: false,
            speed: ActionSpeed::Balanced,
            instructions: String::new(),
            history_frames: 2,
            stability: Duration::from_millis(180),
            settle_quiet: Duration::from_millis(120),
            settle_no_change: Duration::from_millis(350),
            settle_timeout: Duration::from_millis(1500),
            frame_poll: Duration::from_millis(25),
            narration: Narration::default(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActionSpeed {
    Deliberate,
    #[default]
    Balanced,
    Fast,
}

impl ActionSpeed {
    pub fn glide_ms(self) -> u32 {
        match self {
            Self::Deliberate => 420,
            Self::Balanced => 160,
            Self::Fast => 0,
        }
    }

    pub fn cadence(self) -> Duration {
        Duration::from_millis(match self {
            Self::Deliberate => 350,
            Self::Balanced => 60,
            Self::Fast => 0,
        })
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum LiveCommand {
    Ready,
    Start { goal: String, mode: Mode },
    Steer { text: String },
    Speech(SpeechEvent),
    SetMode(Mode),
    Pause,
    Resume,
    Stop,
    DismissAnnotation { id: u64 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LiveState {
    Idle,
    Loading,
    Listening,
    Seeing,
    Thinking,
    Acting,
    Settling,
    Holding,
    Paused,
    PausedByUser,
    Done,
    Error,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionRecord {
    pub kind: &'static str,
    pub detail: String,
    pub outcome: &'static str,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StepTelemetry {
    pub step: u32,
    pub mode: Mode,
    pub goal: String,
    pub capture_ms: f64,
    pub ax_ms: f64,
    pub inference_ms: f64,
    pub server_ms: Option<f64>,
    pub exec_ms: f64,
    pub settle_ms: f64,
    pub total_ms: f64,
    pub model: String,
    pub escalated: bool,
    pub frames_sent: u32,
    pub actions: Vec<ActionRecord>,
    pub overlay_annotations: u32,
    pub summary: Option<String>,
    pub reasoning: Option<String>,
    pub tokens_per_sec: Option<f64>,
    pub app: String,
    pub cancelled: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum LiveEvent {
    State {
        state: LiveState,
        goal: Option<String>,
        mode: Mode,
        finalized: bool,
        detail: Option<String>,
    },
    Step(StepTelemetry),
    Overlay(OverlayCommand),
    Transcript {
        text: String,
        #[serde(rename = "final")]
        is_final: bool,
    },
    Say {
        text: String,
    },
    Error {
        message: String,
    },
}

pub type EventSink = Arc<dyn Fn(LiveEvent) + Send + Sync>;

#[derive(Debug)]
pub struct LiveHandle {
    commands: mpsc::Sender<LiveCommand>,
    task: JoinHandle<()>,
    narrator: Option<JoinHandle<()>>,
}

impl LiveHandle {
    pub async fn send(&self, command: LiveCommand) -> bool {
        self.commands.send(command).await.is_ok()
    }

    pub fn sender(&self) -> mpsc::Sender<LiveCommand> {
        self.commands.clone()
    }

    pub async fn shutdown(self) {
        drop(self.commands);
        let _ = self.task.await;
        if let Some(narrator) = self.narrator {
            let _ = narrator.await;
        }
    }
}

pub struct LiveEngine;

impl LiveEngine {
    pub fn spawn(
        driver: Arc<dyn DesktopDriver>,
        planner: Arc<dyn Planner>,
        config: EngineConfig,
        sink: EventSink,
    ) -> LiveHandle {
        let (commands, receiver) = mpsc::channel(64);
        let events = driver.subscribe();
        let (narrator, narrating) =
            Narrator::spawn(driver.clone(), config.overlay, config.narration);
        let runner = Runner {
            narrator,
            dispatcher: IncrementalDispatcher::new(config.stability),
            policy: EscalationPolicy::new(config.escalate_on_stall),
            driver,
            planner,
            config,
            sink,
            goal: None,
            mode: Mode::Act,
            paused: None,
            turn: None,
            generation: 0,
            step: 0,
            history: Vec::new(),
            last_hash: None,
            frames: Vec::new(),
            frame_changed: true,
            stalled: 0,
            recent: Vec::new(),
            dead: Vec::new(),
            look: false,
            idle: false,
            errored: false,
            held: false,
            started: Instant::now(),
            annotations: 0,
            failures: 0,
            failure: None,
            prepared: false,
            retry_at: None,
            resume_at: None,
        };
        LiveHandle {
            commands,
            task: tokio::spawn(runner.run(receiver, events)),
            narrator: narrating,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
struct Goal {
    text: String,
    finalized: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Pause {
    Manual,
    User,
}

pub const STEER_MARK: &str = "\nUpdate from the user: ";

pub fn latest_request(goal: &str) -> &str {
    goal.rsplit_once(STEER_MARK)
        .map_or(goal, |(_, update)| update)
        .trim()
}

const MAX_FAILURES: u32 = 3;
const STALL_LIMIT: u32 = 4;
const REPEAT_LIMIT: u32 = 3;
const SCROLL_LIMIT: u32 = 6;
const LABELED_ENOUGH: usize = 8;
const PLAIN_ROLES: [&str; 2] = ["text", "image"];
const RECENT_TURNS: usize = 6;
const USER_IDLE: Duration = Duration::from_secs(2);
const THREAD_LINES: usize = 40;
const RETRY_BACKOFF: Duration = Duration::from_millis(600);

struct RunningTurn {
    cancel: CancellationToken,
    handle: JoinHandle<TurnResult>,
    generation: u64,
}

#[derive(Debug)]
enum Outcome {
    Continue,
    Done(String),
    Held,
    Cancelled,
    Failed(String),
}

#[derive(Debug)]
struct TurnResult {
    outcome: Outcome,
    hash: Option<TileHash>,
    frame: Option<Frame>,
    history: Vec<String>,
    errored: bool,
    annotations: u64,
    said: bool,
    signatures: Vec<String>,
    unchanged: bool,
    look: bool,
    idle: bool,
    failure: Option<String>,
}

enum Wake {
    Command(Option<LiveCommand>),
    Driver(Result<DriverEvent, broadcast::error::RecvError>),
    Turn(Result<Box<TurnResult>, tokio::task::JoinError>),
    Tick,
    Retry,
    Resume,
}

#[derive(Clone)]
struct Narrator {
    commands: Option<mpsc::UnboundedSender<OverlayCommand>>,
    language: Narration,
}

impl Narrator {
    fn spawn(
        driver: Arc<dyn DesktopDriver>,
        enabled: bool,
        language: Narration,
    ) -> (Self, Option<JoinHandle<()>>) {
        if !enabled {
            return (
                Self {
                    commands: None,
                    language,
                },
                None,
            );
        }
        let (commands, mut queue) = mpsc::unbounded_channel::<OverlayCommand>();
        let task = tokio::spawn(async move {
            let mut caption: Option<OverlayCommand> = None;
            while let Some(command) = queue.recv().await {
                if caption.as_ref() == Some(&command) {
                    continue;
                }
                let _ = driver.overlay(&command).await;
                caption = Some(command);
            }
        });
        (
            Self {
                commands: Some(commands),
                language,
            },
            Some(task),
        )
    }

    fn send(&self, command: OverlayCommand) {
        if let Some(commands) = &self.commands {
            let _ = commands.send(command);
        }
    }

    fn caption(&self, text: Option<String>) {
        if let Some(text) = text {
            self.send(OverlayCommand::Hud {
                state: text,
                detail: None,
            });
        }
    }

    fn state(&self, state: LiveState, detail: Option<&str>) {
        self.caption(self.language.state(state, detail));
    }

    fn action(&self, action: &Action, snapshot: &AxSnapshot) {
        self.caption(self.language.action(action, snapshot));
    }
}

struct Runner {
    narrator: Narrator,
    driver: Arc<dyn DesktopDriver>,
    planner: Arc<dyn Planner>,
    config: EngineConfig,
    sink: EventSink,
    dispatcher: IncrementalDispatcher,
    policy: EscalationPolicy,
    goal: Option<Goal>,
    mode: Mode,
    paused: Option<Pause>,
    turn: Option<RunningTurn>,
    generation: u64,
    step: u32,
    history: Vec<String>,
    last_hash: Option<TileHash>,
    frames: Vec<Frame>,
    frame_changed: bool,
    stalled: u32,
    recent: Vec<Vec<String>>,
    dead: Vec<String>,
    look: bool,
    idle: bool,
    errored: bool,
    held: bool,
    started: Instant,
    annotations: u64,
    failures: u32,
    failure: Option<String>,
    prepared: bool,
    retry_at: Option<Instant>,
    resume_at: Option<Instant>,
}

async fn join(turn: &mut Option<RunningTurn>) -> Result<Box<TurnResult>, tokio::task::JoinError> {
    match turn {
        Some(turn) => (&mut turn.handle).await.map(Box::new),
        None => std::future::pending().await,
    }
}

impl Runner {
    async fn run(
        mut self,
        mut commands: mpsc::Receiver<LiveCommand>,
        mut events: broadcast::Receiver<DriverEvent>,
    ) {
        loop {
            self.dispatcher.set_engaged(self.goal.is_some());
            if self.turn.is_none() && self.ready() {
                self.launch();
            }
            let deadline = self.dispatcher.deadline().map(|after| self.started + after);
            let wake = tokio::select! {
                command = commands.recv() => Wake::Command(command),
                event = events.recv() => Wake::Driver(event),
                result = join(&mut self.turn) => Wake::Turn(result),
                () = sleep_until(deadline), if deadline.is_some() => Wake::Tick,
                () = sleep_until(self.retry_at), if self.retry_at.is_some() => Wake::Retry,
                () = sleep_until(self.resume_at), if self.resume_at.is_some() => Wake::Resume,
            };
            match wake {
                Wake::Command(None) => break,
                Wake::Command(Some(command)) => self.command(command).await,
                Wake::Driver(Ok(event)) => self.driver_event(event).await,
                Wake::Driver(Err(broadcast::error::RecvError::Lagged(_))) => {}
                Wake::Driver(Err(broadcast::error::RecvError::Closed)) => {
                    events = self.driver.subscribe();
                }
                Wake::Turn(result) => self.finish(result).await,
                Wake::Retry => self.retry_at = None,
                Wake::Resume => {
                    self.resume_at = None;
                    if self.paused == Some(Pause::User) {
                        self.paused = None;
                        self.state(self.idle_state(), None);
                    }
                }
                Wake::Tick => {
                    if let Some(decision) = self.dispatcher.tick(self.now()) {
                        self.decide(decision).await;
                    }
                }
            }
        }
        self.stop().await;
    }

    fn now(&self) -> Duration {
        Instant::now().duration_since(self.started)
    }

    fn ready(&self) -> bool {
        self.goal
            .as_ref()
            .is_some_and(|goal| goal.finalized || self.planner.speculative())
            && self.retry_at.is_none()
            && self.paused.is_none()
            && !self.held
    }

    fn note(&mut self, line: String) {
        self.history.push(line);
        let keep = self.history.len().saturating_sub(THREAD_LINES);
        self.history.drain(..keep);
    }

    fn emit(&self, event: LiveEvent) {
        (self.sink)(event);
    }

    fn state(&self, state: LiveState, detail: Option<String>) {
        self.narrator.state(state, detail.as_deref());
        self.emit(LiveEvent::State {
            state,
            goal: self.goal.as_ref().map(|goal| goal.text.clone()),
            mode: self.mode,
            finalized: self.goal.as_ref().is_some_and(|goal| goal.finalized),
            detail,
        });
    }

    async fn command(&mut self, command: LiveCommand) {
        match command {
            LiveCommand::Ready => self.state(LiveState::Listening, None),
            LiveCommand::Start { goal, mode } => {
                self.mode = mode;
                self.cancel_turn();
                self.begin(goal, true);
            }
            LiveCommand::Steer { text } => {
                let text = text.trim().to_owned();
                if text.is_empty() {
                    return;
                }
                self.cancel_turn();
                match self.goal.take() {
                    Some(goal) => {
                        self.goal = Some(Goal {
                            text: format!("{}{STEER_MARK}{text}", goal.text),
                            finalized: true,
                        });
                        self.held = false;
                        self.paused = None;
                        self.policy.reset();
                    }
                    None => self.begin(text, true),
                }
            }
            LiveCommand::Speech(event) => self.speech(event).await,
            LiveCommand::SetMode(mode) => {
                if mode != self.mode {
                    self.cancel_turn();
                    if mode == Mode::Guide {
                        let _ = self.driver.set_agent_active(false).await;
                    }
                }
                self.mode = mode;
                self.state(self.idle_state(), None);
            }
            LiveCommand::Pause => {
                self.cancel_turn();
                self.paused = Some(Pause::Manual);
                let _ = self.driver.set_agent_active(false).await;
                self.state(LiveState::Paused, None);
            }
            LiveCommand::Resume => {
                if self.paused.take().is_some() {
                    self.state(self.idle_state(), None);
                }
            }
            LiveCommand::Stop => self.stop().await,
            LiveCommand::DismissAnnotation { id } => {
                let command = OverlayCommand::Dismiss { id };
                let _ = self.driver.overlay(&command).await;
                self.emit(LiveEvent::Overlay(command));
            }
        }
    }

    async fn speech(&mut self, event: SpeechEvent) {
        let decision = match &event {
            SpeechEvent::Began => {
                self.prepared = false;
                self.read_ahead();
                None
            }
            SpeechEvent::Partial { text } => {
                self.emit(LiveEvent::Transcript {
                    text: text.clone(),
                    is_final: false,
                });
                self.read_ahead();
                self.dispatcher.on_partial(text, self.now())
            }
            SpeechEvent::Final { text } => {
                self.emit(LiveEvent::Transcript {
                    text: text.clone(),
                    is_final: true,
                });
                self.prepared = false;
                Some(self.dispatcher.on_final(text))
            }
        };
        if let Some(decision) = decision {
            self.decide(decision).await;
        }
    }

    fn read_ahead(&mut self) {
        if self.prepared || self.turn.is_some() || !self.planner.reads_ahead() {
            return;
        }
        self.prepared = true;
        let (driver, planner) = (self.driver.clone(), self.planner.clone());
        tokio::spawn(async move {
            if let Ok(snapshot) = driver.accessibility().await {
                planner.prepare(&snapshot).await;
            }
        });
    }

    async fn decide(&mut self, decision: Decision) {
        match decision {
            Decision::Start { goal } => match self.goal.as_mut() {
                Some(current) => {
                    current.text = goal;
                    current.finalized = false;
                    self.state(self.idle_state(), Some("Goal updated".into()));
                }
                None => self.begin(goal, false),
            },
            Decision::Extend { goal } => self.extend(goal, false),
            Decision::Finalize { goal } => self.extend(goal, true),
            Decision::Interrupt { goal } => {
                self.cancel_turn();
                self.held = false;
                if self.config.overlay {
                    let _ = self.driver.overlay(&OverlayCommand::Clear).await;
                }
                match goal {
                    Some(goal) => self.begin(goal, false),
                    None => {
                        self.goal = None;
                        self.state(
                            LiveState::Listening,
                            Some("Waiting for the correction".into()),
                        );
                    }
                }
            }
            Decision::Stop => self.stop().await,
        }
    }

    fn begin(&mut self, text: String, finalized: bool) {
        if self.goal.take().is_some_and(|goal| goal.finalized) {
            self.note("you: stopped there because the user spoke again".into());
        }
        if finalized {
            self.note(format!("user: {text}"));
        }
        self.generation += 1;
        self.goal = Some(Goal { text, finalized });
        self.step = 0;
        self.held = false;
        self.paused = None;
        self.errored = false;
        self.failures = 0;
        self.failure = None;
        self.retry_at = None;
        self.frame_changed = true;
        self.stalled = 0;
        self.recent.clear();
        self.dead.clear();
        self.look = false;
        self.idle = false;
        self.frames.clear();
        self.policy.reset();
        self.state(LiveState::Seeing, None);
    }

    fn extend(&mut self, text: String, finalized: bool) {
        match self.goal.as_mut() {
            Some(goal) => {
                let heard = finalized && !goal.finalized;
                goal.text = text;
                goal.finalized = goal.finalized || finalized;
                if heard {
                    let line = format!("user: {}", goal.text);
                    self.note(line);
                }
                if finalized {
                    self.held = false;
                    if self.paused == Some(Pause::User) {
                        self.paused = None;
                        self.resume_at = None;
                    }
                }
                self.state(self.idle_state(), Some("Goal updated".into()));
            }
            None => self.begin(text, finalized),
        }
    }

    fn idle_state(&self) -> LiveState {
        if self.paused == Some(Pause::User) {
            LiveState::PausedByUser
        } else if self.paused.is_some() {
            LiveState::Paused
        } else if self.held {
            LiveState::Holding
        } else if self.turn.is_some() {
            LiveState::Acting
        } else if self.goal.is_some() {
            LiveState::Seeing
        } else {
            LiveState::Idle
        }
    }

    fn cancel_turn(&mut self) {
        if let Some(turn) = self.turn.take() {
            turn.cancel.cancel();
        }
    }

    async fn stop(&mut self) {
        self.cancel_turn();
        self.goal = None;
        self.held = false;
        self.paused = None;
        self.prepared = false;
        self.dispatcher = IncrementalDispatcher::new(self.config.stability);
        let _ = self.driver.set_agent_active(false).await;
        if self.config.overlay {
            let _ = self.driver.overlay(&OverlayCommand::Clear).await;
        }
        self.state(LiveState::Idle, None);
    }

    async fn driver_event(&mut self, event: DriverEvent) {
        match event {
            DriverEvent::UserInput { .. } => {
                if self.paused == Some(Pause::User) {
                    self.resume_at = Some(Instant::now() + USER_IDLE);
                } else if self.turn.is_some() && self.config.pause_on_user_input {
                    self.cancel_turn();
                    self.paused = Some(Pause::User);
                    self.resume_at = Some(Instant::now() + USER_IDLE);
                    let _ = self.driver.set_agent_active(false).await;
                    self.state(LiveState::PausedByUser, Some("You moved the mouse".into()));
                }
            }
            DriverEvent::KillSwitch => self.stop().await,
            DriverEvent::AnnotationDismissed { id } => {
                self.emit(LiveEvent::Overlay(OverlayCommand::Dismiss { id }));
                self.note(format!("user dismissed annotation {id}"));
            }
            DriverEvent::Speech(event) => self.speech(event).await,
            DriverEvent::Error { message } => self.emit(LiveEvent::Error { message }),
            DriverEvent::Hotkey | DriverEvent::Level { .. } | DriverEvent::VoiceModel(_) => {}
        }
    }

    fn launch(&mut self) {
        let Some(goal) = self.goal.clone() else {
            return;
        };
        self.step += 1;
        let escalate = self.policy.next_turn(self.frame_changed, self.errored);
        let cancel = CancellationToken::new();
        let context = TurnContext {
            narrator: self.narrator.clone(),
            driver: self.driver.clone(),
            planner: self.planner.clone(),
            config: self.config.clone(),
            sink: self.sink.clone(),
            cancel: cancel.clone(),
            goal,
            mode: self.mode,
            step: self.step,
            history: self.history.clone(),
            dead: self.dead.clone(),
            look: self.look,
            idle: self.idle,
            escalate,
            failure: self.failure.clone(),
            previous: self.frames.clone(),
            last_hash: self.last_hash,
            annotation_base: self.annotations,
        };
        self.turn = Some(RunningTurn {
            cancel,
            handle: tokio::spawn(context.run()),
            generation: self.generation,
        });
    }

    async fn finish(&mut self, result: Result<Box<TurnResult>, tokio::task::JoinError>) {
        let Some(turn) = self.turn.take() else {
            return;
        };
        let result = match result {
            Ok(result) => *result,
            Err(error) if error.is_cancelled() => return,
            Err(error) => {
                self.emit(LiveEvent::Error {
                    message: format!("Live Control turn crashed: {error}"),
                });
                self.goal = None;
                self.state(LiveState::Error, None);
                return;
            }
        };
        if turn.generation != self.generation {
            return;
        }
        if !matches!(result.outcome, Outcome::Failed(_)) {
            self.failures = 0;
        }
        self.failure.clone_from(&result.failure);
        self.annotations = result.annotations;
        self.frame_changed = match (result.hash, self.last_hash) {
            (Some(now), Some(before)) => now.differs(&before),
            _ => true,
        };
        if result.hash.is_some() {
            self.last_hash = result.hash;
        }
        self.errored = result.errored;
        for line in &result.history {
            self.note(line.clone());
        }
        if let Some(frame) = result.frame {
            self.frames.push(frame);
            let keep = self.config.history_frames;
            if self.frames.len() > keep {
                self.frames.drain(..self.frames.len() - keep);
            }
        }
        self.stalled = if self.frame_changed {
            0
        } else if result.signatures.is_empty() {
            self.stalled
        } else {
            self.stalled + 1
        };
        self.look = result.look || result.unchanged;
        self.idle = result.idle;
        if result.unchanged {
            self.frame_changed = false;
            self.note(format!(
                "[NO_CHANGE] nothing on screen or in the element list changed after: {}. Do not repeat it; use another element from the list, a keyboard shortcut or a menu.",
                result.signatures.join(", ")
            ));
            self.dead.extend(result.signatures.iter().cloned());
        } else if !result.signatures.is_empty() {
            self.dead.clear();
        }
        if !result.signatures.is_empty() {
            self.recent.push(result.signatures.clone());
            let keep = self.recent.len().saturating_sub(RECENT_TURNS);
            self.recent.drain(..keep);
        }
        let scrolling = result
            .signatures
            .iter()
            .all(|signature| signature.starts_with("scroll"));
        let limit = if scrolling {
            SCROLL_LIMIT
        } else {
            REPEAT_LIMIT
        };
        let looping = self.recent.last().is_some_and(|last| {
            self.recent.iter().filter(|turn| *turn == last).count() >= limit as usize
        });
        match result.outcome {
            Outcome::Continue
                if self.goal.as_ref().is_some_and(|goal| !goal.finalized)
                    && !self.frame_changed =>
            {
                self.held = true;
                self.state(LiveState::Holding, None);
            }
            Outcome::Continue
                if self.stalled >= STALL_LIMIT
                    || looping
                    || self.step >= self.planner.step_limit() =>
            {
                self.goal = None;
                let _ = self.driver.set_agent_active(false).await;
                self.state(LiveState::Error, Some(self.config.narration.stuck()));
            }
            Outcome::Continue => {}
            Outcome::Done(summary) => {
                self.goal = None;
                self.note(format!("you: done, told the user \"{summary}\""));
                let _ = self.driver.set_agent_active(false).await;
                if self.config.speak_feedback && !summary.is_empty() {
                    let _ = self.driver.speak(&summary).await;
                }
                self.state(LiveState::Done, Some(summary));
            }
            Outcome::Held => {
                if self.goal.as_ref().is_some_and(|goal| !goal.finalized) {
                    self.held = true;
                    self.state(
                        LiveState::Holding,
                        Some("Waiting for you to finish speaking".into()),
                    );
                }
            }
            Outcome::Cancelled => {}
            Outcome::Failed(message) => {
                self.failures += 1;
                if self.failures >= MAX_FAILURES {
                    self.goal = None;
                    let _ = self.driver.set_agent_active(false).await;
                    self.emit(LiveEvent::Error {
                        message: message.clone(),
                    });
                    self.state(LiveState::Error, Some(message));
                } else {
                    self.retry_at = Some(Instant::now() + RETRY_BACKOFF * self.failures);
                    self.emit(LiveEvent::Error { message });
                }
            }
        }
    }
}

async fn sleep_until(deadline: Option<Instant>) {
    match deadline {
        Some(deadline) => tokio::time::sleep_until(deadline).await,
        None => std::future::pending().await,
    }
}

struct TurnContext {
    narrator: Narrator,
    driver: Arc<dyn DesktopDriver>,
    planner: Arc<dyn Planner>,
    config: EngineConfig,
    sink: EventSink,
    cancel: CancellationToken,
    goal: Goal,
    mode: Mode,
    step: u32,
    history: Vec<String>,
    dead: Vec<String>,
    look: bool,
    idle: bool,
    escalate: bool,
    failure: Option<String>,
    previous: Vec<Frame>,
    last_hash: Option<TileHash>,
    annotation_base: u64,
}

fn ms(since: Instant) -> f64 {
    since.elapsed().as_secs_f64() * 1000.0
}

impl TurnContext {
    fn state(&self, state: LiveState) {
        self.narrator.state(state, None);
        (self.sink)(LiveEvent::State {
            state,
            goal: Some(self.goal.text.clone()),
            mode: self.mode,
            finalized: self.goal.finalized,
            detail: None,
        });
    }

    async fn cancellable<T>(&self, future: impl Future<Output = T>) -> Option<T> {
        tokio::select! {
            biased;
            () = self.cancel.cancelled() => None,
            value = future => Some(value),
        }
    }

    fn window(&self, frame: &Frame) -> Vec<Frame> {
        let now = frame.hash();
        self.previous
            .iter()
            .filter_map(|earlier| {
                let dirty = earlier.hash().dirty_tiles(&now)?;
                earlier.crop_tiles(dirty).ok()
            })
            .collect()
    }

    async fn sight(&self) -> Result<(TileHash, Option<Frame>), DriverError> {
        if self.planner.sees_pixels() {
            let frame = self.driver.frame().await?;
            return Ok((frame.hash(), Some(frame)));
        }
        Ok((self.driver.tiles().await?, None))
    }

    async fn run(self) -> TurnResult {
        let started = Instant::now();
        let mut telemetry = StepTelemetry {
            step: self.step,
            mode: self.mode,
            goal: self.goal.text.clone(),
            escalated: self.escalate,
            ..StepTelemetry::default()
        };
        let mut result = TurnResult {
            outcome: Outcome::Continue,
            hash: None,
            frame: None,
            history: Vec::new(),
            errored: false,
            annotations: self.annotation_base,
            said: false,
            signatures: Vec::new(),
            unchanged: false,
            look: false,
            idle: false,
            failure: None,
        };
        let _ = self.driver.set_agent_active(self.mode == Mode::Act).await;
        self.state(LiveState::Seeing);
        let capture = Instant::now();
        let (hash, frame) = match self.cancellable(self.sight()).await {
            None => return self.cancelled(result, telemetry, started),
            Some(Err(error)) => return self.failed(result, telemetry, started, error.to_string()),
            Some(Ok(sight)) => sight,
        };
        telemetry.capture_ms = ms(capture);
        result.hash = Some(hash);
        result.frame.clone_from(&frame);
        let ax = Instant::now();
        let (snapshot, display) = match self
            .cancellable(async { tokio::join!(self.driver.accessibility(), self.driver.display()) })
            .await
        {
            None => return self.cancelled(result, telemetry, started),
            Some((snapshot, display)) => (snapshot.unwrap_or_default(), display),
        };
        telemetry.ax_ms = ms(ax);
        telemetry.app = snapshot.app.clone();
        let display = match display {
            Ok(display) => display,
            Err(error) => return self.failed(result, telemetry, started, error.to_string()),
        };
        let (frame_width, frame_height) = frame
            .as_ref()
            .map_or_else(|| display.points(), |frame| (frame.width, frame.height));
        let mapper = Mapper {
            display,
            frame_width,
            frame_height,
            space: self.config.space,
        };
        let actions = {
            {
                self.state(LiveState::Thinking);
                let images = frame.is_some() && (self.look || sparse(&snapshot));
                let previous = match &frame {
                    Some(frame) if images => self.window(frame),
                    _ => Vec::new(),
                };
                telemetry.frames_sent = if images {
                    u32::try_from(previous.len() + 1).unwrap_or(u32::MAX)
                } else {
                    0
                };
                let request = PlanRequest {
                    goal: self.goal.text.clone(),
                    finalized: self.goal.finalized,
                    mode: self.mode,
                    frame: frame.clone(),
                    snapshot: snapshot.clone(),
                    mapper,
                    history: self.history.clone(),
                    previous,
                    instructions: self.config.instructions.clone(),
                    escalate: self.escalate,
                    images,
                    step: self.step,
                    failure: self.failure.clone(),
                };
                let inference = Instant::now();
                let planned = self.cancellable(self.planner.plan(&request)).await;
                telemetry.inference_ms = ms(inference);
                match planned {
                    None => return self.cancelled(result, telemetry, started),
                    Some(Err(error)) => {
                        return self.failed(result, telemetry, started, error.to_string());
                    }
                    Some(Ok(PlanOutcome {
                        reply,
                        model,
                        server_ms,
                        tokens_per_sec,
                        reasoning,
                        ..
                    })) => {
                        telemetry.reasoning = reasoning;
                        result.look = reply.look;
                        telemetry.model = model;
                        telemetry.server_ms = server_ms;
                        telemetry.tokens_per_sec = tokens_per_sec;
                        if let Some(say) = reply.say.filter(|say| !say.trim().is_empty()) {
                            self.narrator.caption(Some(say.clone()));
                            result.said = true;
                            result.history.push(format!("you told the user: {say}"));
                            telemetry.summary = Some(say.clone());
                            (self.sink)(LiveEvent::Say { text: say });
                        }
                        reply.actions
                    }
                }
            }
        };
        if actions.is_empty() && self.goal.finalized && !result.look {
            if self.idle {
                result.outcome = Outcome::Done(telemetry.summary.clone().unwrap_or_default());
            } else {
                result.idle = true;
                result.look = true;
                result.history.push(
                    "you: replied with no actions; reply done with the answer if the goal is reached, otherwise the next actions".into(),
                );
            }
            telemetry.total_ms = ms(started);
            (self.sink)(LiveEvent::Step(telemetry));
            return result;
        }
        self.state(LiveState::Acting);
        let exec = Instant::now();
        let mut acted = false;
        let mut focus: Option<Option<u32>> = None;
        for (index, action) in actions.iter().enumerate() {
            if self.cancel.is_cancelled() {
                skip(&mut telemetry, &actions[index..], "cancelled");
                return self.cancelled(result, telemetry, started);
            }
            let element = guarded_element(action, &snapshot, &mapper, focus);
            let signature = signature(action, element);
            if matches!(action, Action::Click { .. }) && self.dead.contains(&signature) {
                telemetry.actions.push(record(action, "blocked_repeat"));
                result.history.push(format!(
                    "you: did not repeat {signature} because it changed nothing last time"
                ));
                continue;
            }
            let verdict = guard::check(
                action,
                GuardContext {
                    mode: self.mode,
                    finalized: self.goal.finalized,
                    element,
                },
            );
            match verdict {
                Verdict::SkipInGuide => telemetry.actions.push(record(action, "skipped_guide")),
                Verdict::HoldUntilFinal => {
                    skip(&mut telemetry, &actions[index..], "held");
                    result.outcome = Outcome::Held;
                    break;
                }
                Verdict::Run => {
                    if acted
                        && action.is_input()
                        && !self.config.speed.cadence().is_zero()
                        && self
                            .cancellable(tokio::time::sleep(self.config.speed.cadence()))
                            .await
                            .is_none()
                    {
                        skip(&mut telemetry, &actions[index..], "cancelled");
                        return self.cancelled(result, telemetry, started);
                    }
                    match self.perform(action, &snapshot, &mapper, &mut result).await {
                        Ok(Performed::Done(summary)) => {
                            telemetry.actions.push(record(action, "executed"));
                            telemetry.summary = Some(summary.clone());
                            result.outcome = Outcome::Done(summary);
                            break;
                        }
                        Ok(Performed::Input) => {
                            acted = true;
                            focus = match action {
                                Action::Click { .. } | Action::Type { .. } => {
                                    Some(element.map(|element| element.id))
                                }
                                Action::Hotkey { .. }
                                | Action::OpenApp { .. }
                                | Action::QuitApp { .. }
                                | Action::OpenUrl { .. }
                                | Action::Menu { .. } => Some(None),
                                _ => focus,
                            };
                            telemetry.actions.push(record(action, "executed"));
                            result
                                .history
                                .push(format!("you: {}", describe_on(action, element)));
                            result.signatures.push(signature);
                            if reshapes(action)
                                && actions[index + 1..]
                                    .iter()
                                    .any(|next| next.target_element().is_some())
                            {
                                skip(&mut telemetry, &actions[index + 1..], "replanned");
                                result.history.push(
                                    "you: stopped the batch to look again because the screen changed".into(),
                                );
                                break;
                            }
                        }
                        Ok(Performed::Visual) => telemetry.actions.push(record(action, "executed")),
                        Err(None) => {
                            skip(&mut telemetry, &actions[index..], "cancelled");
                            return self.cancelled(result, telemetry, started);
                        }
                        Err(Some(error)) => {
                            failed(
                                &mut telemetry,
                                &mut result,
                                &actions,
                                index,
                                &error.to_string(),
                            );
                            break;
                        }
                    }
                }
            }
        }
        telemetry.exec_ms = ms(exec);
        telemetry.overlay_annotations =
            u32::try_from(result.annotations - self.annotation_base).unwrap_or(u32::MAX);
        if acted && matches!(result.outcome, Outcome::Continue) {
            self.state(LiveState::Settling);
            let settle = Instant::now();
            let plan = SettlePlan {
                quiet: self.config.settle_quiet,
                no_change: self.config.settle_no_change,
                timeout: self.config.settle_timeout,
                poll: self.config.frame_poll,
            };
            let baseline = result.hash.or(self.last_hash);
            if let Some(baseline) = baseline {
                match self.cancellable(self.driver.settle(baseline, plan)).await {
                    None => return self.cancelled(result, telemetry, started),
                    Some(Ok(Some(settled))) => {
                        result.hash = Some(settled.hash);
                        result.unchanged = !settled.changed;
                    }
                    Some(_) => {}
                }
            }
            telemetry.settle_ms = ms(settle);
        }
        telemetry.total_ms = ms(started);
        (self.sink)(LiveEvent::Step(telemetry));
        result
    }

    async fn perform(
        &self,
        action: &Action,
        snapshot: &AxSnapshot,
        mapper: &Mapper,
        result: &mut TurnResult,
    ) -> Result<Performed, Option<DriverError>> {
        if !result.said {
            self.narrator.action(action, snapshot);
        }
        match action {
            Action::Wait { ms } => {
                self.cancellable(tokio::time::sleep(Duration::from_millis((*ms).min(5_000))))
                    .await
                    .ok_or(None)?;
                Ok(Performed::Visual)
            }
            Action::Annotate(annotation) => {
                result.annotations += 1;
                let command = annotate(result.annotations, annotation, snapshot, mapper);
                self.overlay(command).await;
                Ok(Performed::Visual)
            }
            Action::ClearAnnotations => {
                self.overlay(OverlayCommand::Clear).await;
                Ok(Performed::Visual)
            }
            Action::Speak { text } => {
                (self.sink)(LiveEvent::Say { text: text.clone() });
                if self.config.speak_feedback {
                    let _ = self.driver.speak(text).await;
                }
                Ok(Performed::Visual)
            }
            Action::Done { summary } => Ok(Performed::Done(summary.clone())),
            input => {
                let exec = resolve(input, snapshot, mapper).ok_or_else(|| {
                    Some(DriverError::Failed(format!(
                        "{} has no target on screen",
                        input.kind()
                    )))
                })?;
                self.cancellable(self.driver.execute(&exec))
                    .await
                    .ok_or(None)?
                    .map_err(Some)?;
                Ok(Performed::Input)
            }
        }
    }

    async fn overlay(&self, command: OverlayCommand) {
        if !self.config.overlay {
            return;
        }
        (self.sink)(LiveEvent::Overlay(command.clone()));
        let _ = self.driver.overlay(&command).await;
    }

    fn cancelled(
        &self,
        mut result: TurnResult,
        mut telemetry: StepTelemetry,
        started: Instant,
    ) -> TurnResult {
        telemetry.cancelled = true;
        telemetry.total_ms = ms(started);
        (self.sink)(LiveEvent::Step(telemetry));
        result.outcome = Outcome::Cancelled;
        result
    }

    fn failed(
        &self,
        mut result: TurnResult,
        mut telemetry: StepTelemetry,
        started: Instant,
        message: String,
    ) -> TurnResult {
        telemetry.total_ms = ms(started);
        telemetry.summary = Some(message.clone());
        (self.sink)(LiveEvent::Step(telemetry));
        result.errored = true;
        result.outcome = Outcome::Failed(message);
        result
    }
}

enum Performed {
    Input,
    Visual,
    Done(String),
}

fn skip(telemetry: &mut StepTelemetry, actions: &[Action], outcome: &'static str) {
    telemetry
        .actions
        .extend(actions.iter().map(|action| record(action, outcome)));
}

fn record(action: &Action, outcome: &'static str) -> ActionRecord {
    ActionRecord {
        kind: action.kind(),
        detail: describe(action),
        outcome,
    }
}

fn describe(action: &Action) -> String {
    match action {
        Action::Click { target, count, .. } => format!(
            "{} {}",
            if *count > 1 { "double click" } else { "click" },
            target_text(target)
        ),
        Action::Move { target } => format!("move {}", target_text(target)),
        Action::Drag {
            from_x,
            from_y,
            to_x,
            to_y,
        } => format!("drag {from_x},{from_y} to {to_x},{to_y}"),
        Action::Scroll { dx, dy, .. } => format!("scroll {dx},{dy}"),
        Action::Type { text, .. } => format!("type {} chars", text.chars().count()),
        Action::Hotkey { keys } => format!("hotkey {}", keys.join("+")),
        Action::OpenApp { name } => format!("open_app {name}"),
        Action::QuitApp { name } => format!("quit_app {name}"),
        Action::OpenUrl { url } => format!("open_url {url}"),
        Action::Menu { path } => format!("menu {}", path.join(" > ")),
        Action::SetVolume { percent } => format!("set_volume {percent}"),
        Action::SetBrightness { percent } => format!("set_brightness {percent}"),
        Action::Wait { ms } => format!("wait {ms} ms"),
        Action::Annotate(annotation) => format!(
            "annotate {}",
            annotation
                .label
                .clone()
                .unwrap_or_else(|| target_text(&annotation.target))
        ),
        Action::ClearAnnotations => "clear annotations".to_owned(),
        Action::Speak { text } => format!("say {text}"),
        Action::Done { summary } => format!("done {summary}"),
    }
}

fn actionable(element: &AxElement) -> bool {
    element.id > OCR_BASE || !PLAIN_ROLES.contains(&element.role.as_str())
}

fn sparse(snapshot: &AxSnapshot) -> bool {
    snapshot
        .elements
        .iter()
        .filter(|element| {
            element.enabled && !element.label.trim().is_empty() && actionable(element)
        })
        .count()
        < LABELED_ENOUGH
}

fn failed(
    telemetry: &mut StepTelemetry,
    result: &mut TurnResult,
    actions: &[Action],
    index: usize,
    error: &str,
) {
    let action = &actions[index];
    telemetry.actions.push(record(action, "failed"));
    skip(telemetry, &actions[index + 1..], "not_attempted");
    result.errored = true;
    result.failure = Some(error.to_owned());
    let rest: Vec<String> = actions[index + 1..].iter().map(describe).collect();
    result.history.push(if rest.is_empty() {
        format!("you: {} failed: {error}", describe(action))
    } else {
        format!(
            "you: {} failed: {error}; not attempted: {}",
            describe(action),
            rest.join(", ")
        )
    });
}

fn describe_on(action: &Action, element: Option<&AxElement>) -> String {
    match (action, element) {
        (Action::Click { count, .. }, Some(element)) => format!(
            "{} {} \"{}\" (#{})",
            if *count > 1 { "double click" } else { "click" },
            element.role.trim_start_matches("AX"),
            element.label,
            element.id
        ),
        (Action::Type { text, .. }, Some(element)) => format!(
            "type {} chars into {} \"{}\" (#{})",
            text.chars().count(),
            element.role.trim_start_matches("AX"),
            element.label,
            element.id
        ),
        _ => describe(action),
    }
}

fn signature(action: &Action, element: Option<&AxElement>) -> String {
    let place = |target: &Target| match (element, target.x, target.y) {
        (Some(element), _, _) => format!("#{}", element.id),
        (None, Some(x), Some(y)) => format!("{},{}", quantize(x), quantize(y)),
        _ => "focused".to_owned(),
    };
    match action {
        Action::Click { target, count, .. } => format!(
            "click{} {}",
            if *count > 1 { "x2" } else { "" },
            place(target)
        ),
        Action::Scroll { target, dx, dy } => format!("scroll {} {dx},{dy}", place(target)),
        Action::Type { text, .. } => format!(
            "type {} chars into {}",
            text.chars().count(),
            element.map_or_else(
                || "focused".to_owned(),
                |element| format!("#{}", element.id)
            )
        ),
        _ => describe(action),
    }
}

fn quantize(value: f64) -> i64 {
    (value / 12.0).round() as i64 * 12
}

fn reshapes(action: &Action) -> bool {
    match action {
        Action::OpenUrl { .. }
        | Action::OpenApp { .. }
        | Action::QuitApp { .. }
        | Action::Menu { .. } => true,
        Action::Hotkey { keys } => keys.iter().any(|key| {
            ["cmd", "ctrl", "return", "enter", "escape", "esc"]
                .contains(&key.to_ascii_lowercase().as_str())
        }),
        _ => false,
    }
}

fn target_text(target: &Target) -> String {
    match (target.element, target.x, target.y) {
        (Some(id), _, _) => {
            crate::protocol::ocr_token(id).unwrap_or_else(|| format!("element {id}"))
        }
        (None, Some(x), Some(y)) => format!("{x},{y}"),
        _ => "focused".to_owned(),
    }
}

fn guarded_element<'a>(
    action: &Action,
    snapshot: &'a AxSnapshot,
    mapper: &Mapper,
    focus: Option<Option<u32>>,
) -> Option<&'a AxElement> {
    if let Some(element) = action.target_element().and_then(|id| snapshot.element(id)) {
        return Some(element);
    }
    match action {
        Action::Click { target, .. } | Action::Move { target } => {
            point(target, snapshot, mapper).and_then(|at| snapshot.hit(at))
        }
        Action::Type { .. } | Action::Hotkey { .. } => match focus {
            None => snapshot.focused(),
            Some(id) => id.and_then(|id| snapshot.element(id)),
        },
        _ => None,
    }
}

fn point(target: &Target, snapshot: &AxSnapshot, mapper: &Mapper) -> Option<Point> {
    if let Some(element) = target.element.and_then(|id| snapshot.element(id)) {
        return Some(element.rect.center());
    }
    Some(mapper.to_screen(target.x?, target.y?))
}

fn resolve(action: &Action, snapshot: &AxSnapshot, mapper: &Mapper) -> Option<ExecAction> {
    Some(match action {
        Action::Click {
            target,
            button,
            count,
        } => ExecAction::Click {
            at: point(target, snapshot, mapper)?,
            button: *button,
            count: (*count).clamp(1, 3),
            element: target.element.and_then(|id| snapshot.reference(id)),
        },
        Action::Move { target } => ExecAction::Move {
            at: point(target, snapshot, mapper)?,
        },
        Action::Drag {
            from_x,
            from_y,
            to_x,
            to_y,
        } => ExecAction::Drag {
            from: mapper.to_screen(*from_x, *from_y),
            to: mapper.to_screen(*to_x, *to_y),
        },
        Action::Scroll { target, dx, dy } => ExecAction::Scroll {
            at: point(target, snapshot, mapper).unwrap_or_else(|| mapper.to_screen(500.0, 500.0)),
            dx: *dx,
            dy: *dy,
        },
        Action::Type {
            text,
            method,
            element,
        } => ExecAction::Type {
            text: text.clone(),
            method: *method,
            element: element.and_then(|id| snapshot.reference(id)),
        },
        Action::Hotkey { keys } => ExecAction::Hotkey {
            keys: keys.iter().map(|key| guard::canonical_key(key)).collect(),
        },
        Action::OpenApp { name } => ExecAction::OpenApp { name: name.clone() },
        Action::QuitApp { name } => ExecAction::QuitApp { name: name.clone() },
        Action::OpenUrl { url } => ExecAction::OpenUrl { url: url.clone() },
        Action::Menu { path } => ExecAction::Menu { path: path.clone() },
        Action::SetVolume { percent } => ExecAction::Volume {
            percent: (*percent).min(100),
        },
        Action::SetBrightness { percent } => ExecAction::Brightness {
            percent: (*percent).min(100),
        },
        _ => return None,
    })
}

fn annotate(
    id: u64,
    annotation: &Annotation,
    snapshot: &AxSnapshot,
    mapper: &Mapper,
) -> OverlayCommand {
    let rect = match annotation
        .target
        .element
        .and_then(|id| snapshot.element(id))
    {
        Some(element) => element.rect,
        None => {
            let (x, y) = (
                annotation.target.x.unwrap_or(500.0),
                annotation.target.y.unwrap_or(500.0),
            );
            let origin = mapper.to_screen(x, y);
            let end = mapper.to_screen(
                x + annotation.w.unwrap_or(0.0),
                y + annotation.h.unwrap_or(0.0),
            );
            let (w, h) = (end.x - origin.x, end.y - origin.y);
            let (w, h) = if w <= 0.0 || h <= 0.0 {
                (48.0, 48.0)
            } else {
                (w, h)
            };
            let centered = annotation.w.is_none();
            Rect {
                x: if centered {
                    origin.x - w / 2.0
                } else {
                    origin.x
                },
                y: if centered {
                    origin.y - h / 2.0
                } else {
                    origin.y
                },
                w,
                h,
            }
        }
    };
    OverlayCommand::Annotate {
        id,
        kind: annotation.kind,
        rect,
        label: annotation.label.clone(),
        color: annotation.color.clone(),
        text_color: annotation.text_color.clone(),
        background: annotation.background.clone(),
        ttl_ms: annotation.ttl_ms,
    }
}
