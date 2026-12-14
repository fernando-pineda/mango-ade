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
use crate::protocol::{Action, Annotation, Mode, Target};
use crate::speech::{Decision, IncrementalDispatcher, SpeechEvent};

#[derive(Debug, Clone, PartialEq)]
pub struct EngineConfig {
    pub space: CoordinateSpace,
    pub confirm_sensitive: bool,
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
    pub max_steps: u32,
}

impl Default for EngineConfig {
    fn default() -> Self {
        Self {
            space: CoordinateSpace::Normalized,
            confirm_sensitive: true,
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
            max_steps: 40,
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
    Start { goal: String, mode: Mode },
    Steer { text: String },
    Speech(SpeechEvent),
    SetMode(Mode),
    Pause,
    Resume,
    Stop,
    Confirm { approve: bool },
    DismissAnnotation { id: u64 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LiveState {
    Idle,
    Listening,
    Seeing,
    Thinking,
    Acting,
    Settling,
    Holding,
    Confirming,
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
    Confirmation {
        reason: String,
        actions: Vec<Action>,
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
        let runner = Runner {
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
            errored: false,
            held: false,
            confirmation: None,
            started: Instant::now(),
            annotations: 0,
            failures: 0,
            retry_at: None,
        };
        LiveHandle {
            commands,
            task: tokio::spawn(runner.run(receiver, events)),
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

const MAX_FAILURES: u32 = 3;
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
    Confirm {
        reason: String,
        actions: Vec<Action>,
    },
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
}

enum Wake {
    Command(Option<LiveCommand>),
    Driver(Result<DriverEvent, broadcast::error::RecvError>),
    Turn(Result<Box<TurnResult>, tokio::task::JoinError>),
    Tick,
    Retry,
}

struct Runner {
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
    errored: bool,
    held: bool,
    confirmation: Option<(String, Vec<Action>)>,
    started: Instant,
    annotations: u64,
    failures: u32,
    retry_at: Option<Instant>,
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
                self.launch(None);
            }
            let deadline = self.dispatcher.deadline().map(|after| self.started + after);
            let wake = tokio::select! {
                command = commands.recv() => Wake::Command(command),
                event = events.recv() => Wake::Driver(event),
                result = join(&mut self.turn) => Wake::Turn(result),
                () = sleep_until(deadline), if deadline.is_some() => Wake::Tick,
                () = sleep_until(self.retry_at), if self.retry_at.is_some() => Wake::Retry,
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
        self.goal.is_some()
            && self.retry_at.is_none()
            && self.paused.is_none()
            && self.confirmation.is_none()
            && !self.held
            && self.step < self.config.max_steps
    }

    fn emit(&self, event: LiveEvent) {
        (self.sink)(event);
    }

    fn state(&self, state: LiveState, detail: Option<String>) {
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
                            text: format!("{}\nUpdate from the user: {text}", goal.text),
                            finalized: true,
                        });
                        self.held = false;
                        self.confirmation = None;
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
            LiveCommand::Confirm { approve } => {
                let Some((reason, actions)) = self.confirmation.take() else {
                    return;
                };
                if approve {
                    self.history.push(format!("user approved: {reason}"));
                    self.launch(Some(actions));
                } else {
                    self.history.push(format!(
                        "user rejected: {reason}; choose another way or finish"
                    ));
                    self.state(self.idle_state(), None);
                }
            }
        }
    }

    async fn speech(&mut self, event: SpeechEvent) {
        let decision = match &event {
            SpeechEvent::Partial { text } => {
                self.emit(LiveEvent::Transcript {
                    text: text.clone(),
                    is_final: false,
                });
                self.dispatcher.on_partial(text, self.now())
            }
            SpeechEvent::Final { text } => {
                self.emit(LiveEvent::Transcript {
                    text: text.clone(),
                    is_final: true,
                });
                Some(self.dispatcher.on_final(text))
            }
        };
        if let Some(decision) = decision {
            self.decide(decision).await;
        }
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
                self.confirmation = None;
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
        self.generation += 1;
        self.goal = Some(Goal { text, finalized });
        self.step = 0;
        self.history.clear();
        self.held = false;
        self.confirmation = None;
        self.paused = None;
        self.errored = false;
        self.failures = 0;
        self.retry_at = None;
        self.frame_changed = true;
        self.frames.clear();
        self.policy.reset();
        self.state(LiveState::Seeing, None);
    }

    fn extend(&mut self, text: String, finalized: bool) {
        match self.goal.as_mut() {
            Some(goal) => {
                goal.text = text;
                goal.finalized = goal.finalized || finalized;
                if finalized {
                    self.held = false;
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
        } else if self.confirmation.is_some() {
            LiveState::Confirming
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
        self.confirmation = None;
        self.paused = None;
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
                if self.turn.is_some() && self.config.pause_on_user_input {
                    self.cancel_turn();
                    self.paused = Some(Pause::User);
                    let _ = self.driver.set_agent_active(false).await;
                    self.state(LiveState::PausedByUser, Some("You moved the mouse".into()));
                }
            }
            DriverEvent::KillSwitch => self.stop().await,
            DriverEvent::AnnotationDismissed { id } => {
                self.emit(LiveEvent::Overlay(OverlayCommand::Dismiss { id }));
                self.history.push(format!("user dismissed annotation {id}"));
            }
            DriverEvent::Speech(event) => self.speech(event).await,
            DriverEvent::Error { message } => self.emit(LiveEvent::Error { message }),
            DriverEvent::Hotkey | DriverEvent::Level { .. } | DriverEvent::VoiceModel(_) => {}
        }
    }

    fn launch(&mut self, preset: Option<Vec<Action>>) {
        let Some(goal) = self.goal.clone() else {
            return;
        };
        self.step += 1;
        let escalate = preset.is_none() && self.policy.next_turn(self.frame_changed, self.errored);
        let cancel = CancellationToken::new();
        let context = TurnContext {
            driver: self.driver.clone(),
            planner: self.planner.clone(),
            config: self.config.clone(),
            sink: self.sink.clone(),
            cancel: cancel.clone(),
            goal,
            mode: self.mode,
            step: self.step,
            history: self.history.clone(),
            escalate,
            previous: self.frames.clone(),
            last_hash: self.last_hash,
            preset,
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
        self.annotations = result.annotations;
        self.frame_changed = match (result.hash, self.last_hash) {
            (Some(now), Some(before)) => now.differs(&before),
            _ => true,
        };
        if result.hash.is_some() {
            self.last_hash = result.hash;
        }
        self.errored = result.errored;
        self.history.extend(result.history);
        if let Some(frame) = result.frame {
            self.frames.push(frame);
            let keep = self.config.history_frames;
            if self.frames.len() > keep {
                self.frames.drain(..self.frames.len() - keep);
            }
        }
        match result.outcome {
            Outcome::Continue => {
                if self.step >= self.config.max_steps {
                    self.goal = None;
                    let _ = self.driver.set_agent_active(false).await;
                    self.state(LiveState::Done, Some("Step limit reached".into()));
                }
            }
            Outcome::Done(summary) => {
                self.goal = None;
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
            Outcome::Confirm { reason, actions } => {
                self.emit(LiveEvent::Confirmation {
                    reason: reason.clone(),
                    actions: actions.clone(),
                });
                self.confirmation = Some((reason.clone(), actions));
                self.state(LiveState::Confirming, Some(reason));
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
    driver: Arc<dyn DesktopDriver>,
    planner: Arc<dyn Planner>,
    config: EngineConfig,
    sink: EventSink,
    cancel: CancellationToken,
    goal: Goal,
    mode: Mode,
    step: u32,
    history: Vec<String>,
    escalate: bool,
    previous: Vec<Frame>,
    last_hash: Option<TileHash>,
    preset: Option<Vec<Action>>,
    annotation_base: u64,
}

fn ms(since: Instant) -> f64 {
    since.elapsed().as_secs_f64() * 1000.0
}

impl TurnContext {
    fn state(&self, state: LiveState) {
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
        };
        let _ = self.driver.set_agent_active(self.mode == Mode::Act).await;
        self.state(LiveState::Seeing);
        let capture = Instant::now();
        let frame = match self.cancellable(self.driver.frame()).await {
            None => return self.cancelled(result, telemetry, started),
            Some(Err(error)) => return self.failed(result, telemetry, started, error.to_string()),
            Some(Ok(frame)) => frame,
        };
        telemetry.capture_ms = ms(capture);
        result.hash = Some(frame.hash());
        result.frame = Some(frame.clone());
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
        let mapper = Mapper {
            display,
            frame_width: frame.width,
            frame_height: frame.height,
            space: self.config.space,
        };
        let (actions, approved) = match self.preset.clone() {
            Some(actions) => (actions, true),
            None => {
                self.state(LiveState::Thinking);
                let previous = self.window(&frame);
                telemetry.frames_sent = u32::try_from(previous.len() + 1).unwrap_or(u32::MAX);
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
                        ..
                    })) => {
                        telemetry.model = model;
                        telemetry.server_ms = server_ms;
                        telemetry.tokens_per_sec = tokens_per_sec;
                        if let Some(say) = reply.say.filter(|say| !say.trim().is_empty()) {
                            telemetry.summary = Some(say.clone());
                            (self.sink)(LiveEvent::Say { text: say });
                        }
                        (reply.actions, false)
                    }
                }
            }
        };
        self.state(LiveState::Acting);
        let exec = Instant::now();
        let mut acted = false;
        let mut focus: Option<Option<u32>> = None;
        let secure_on_screen = snapshot.elements.iter().any(|element| element.secure);
        for (index, action) in actions.iter().enumerate() {
            if self.cancel.is_cancelled() {
                skip(&mut telemetry, &actions[index..], "cancelled");
                return self.cancelled(result, telemetry, started);
            }
            let element = guarded_element(action, &snapshot, &mapper, focus);
            let verdict = guard::check(
                action,
                GuardContext {
                    mode: self.mode,
                    finalized: self.goal.finalized,
                    confirm_sensitive: self.config.confirm_sensitive && !(approved && index == 0),
                    element,
                    focus_unknown: focus == Some(None),
                    secure_on_screen,
                },
            );
            match verdict {
                Verdict::SkipInGuide => telemetry.actions.push(record(action, "skipped_guide")),
                Verdict::HoldUntilFinal => {
                    skip(&mut telemetry, &actions[index..], "held");
                    result.outcome = Outcome::Held;
                    break;
                }
                Verdict::Confirm { reason } => {
                    let pending = match action {
                        Action::AskConfirmation {
                            pending_actions, ..
                        } => pending_actions.clone(),
                        _ => actions[index..].to_vec(),
                    };
                    skip(&mut telemetry, &actions[index..], "confirm");
                    result.outcome = Outcome::Confirm {
                        reason,
                        actions: pending,
                    };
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
                                | Action::OpenUrl { .. }
                                | Action::Menu { .. } => Some(None),
                                _ => focus,
                            };
                            telemetry.actions.push(record(action, "executed"));
                            result.history.push(describe(action));
                        }
                        Ok(Performed::Visual) => telemetry.actions.push(record(action, "executed")),
                        Err(None) => {
                            skip(&mut telemetry, &actions[index..], "cancelled");
                            return self.cancelled(result, telemetry, started);
                        }
                        Err(Some(error)) => {
                            telemetry.actions.push(record(action, "failed"));
                            skip(&mut telemetry, &actions[index + 1..], "not_attempted");
                            result.errored = true;
                            let rest: Vec<String> =
                                actions[index + 1..].iter().map(describe).collect();
                            result.history.push(if rest.is_empty() {
                                format!("{} failed: {error}", describe(action))
                            } else {
                                format!(
                                    "{} failed: {error}; not attempted: {}",
                                    describe(action),
                                    rest.join(", ")
                                )
                            });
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
                    Some(Ok(Some(hash))) => result.hash = Some(hash),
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
            Action::AskConfirmation { .. } => Ok(Performed::Visual),
            input => {
                let exec = resolve(input, snapshot, mapper).ok_or_else(|| {
                    Some(DriverError::Failed(format!(
                        "{} has no target on screen",
                        input.kind()
                    )))
                })?;
                let at = match &exec {
                    ExecAction::Click { at, .. }
                    | ExecAction::Move { at }
                    | ExecAction::Scroll { at, .. } => Some(*at),
                    ExecAction::Drag { from, .. } => Some(*from),
                    _ => None,
                };
                if let Some(at) = at {
                    let glide_ms = self.config.speed.glide_ms();
                    self.overlay(OverlayCommand::Cursor { at, glide_ms }).await;
                    if glide_ms > 0 {
                        self.cancellable(tokio::time::sleep(Duration::from_millis(u64::from(
                            glide_ms,
                        ))))
                        .await
                        .ok_or(None)?;
                    }
                }
                self.cancellable(self.driver.execute(&exec))
                    .await
                    .ok_or(None)?
                    .map_err(Some)?;
                if let (ExecAction::Click { .. }, Some(at)) = (&exec, at) {
                    self.overlay(OverlayCommand::Ripple { at }).await;
                }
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
        Action::OpenUrl { url } => format!("open_url {url}"),
        Action::Menu { path } => format!("menu {}", path.join(" > ")),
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
        Action::AskConfirmation { reason, .. } => format!("ask {reason}"),
        Action::Done { summary } => format!("done {summary}"),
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
        Action::OpenUrl { url } => ExecAction::OpenUrl { url: url.clone() },
        Action::Menu { path } => ExecAction::Menu { path: path.clone() },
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
