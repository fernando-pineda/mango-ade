pub mod cerebras;
pub mod driver;
pub mod engine;
pub mod frame;
pub mod geometry;
pub mod guard;
pub mod helper;
#[cfg(target_os = "linux")]
pub mod linux;
pub mod local;
pub mod mock;
pub mod narration;
pub mod protocol;
pub mod speech;
pub mod startup;
pub mod voice;

pub use cerebras::{
    CerebrasClient, CerebrasConfig, EscalationPolicy, LatencyProbe, Planner, PlannerError,
    ReasoningEffort,
};
pub use driver::{
    DesktopDriver, DriverError, DriverEvent, PermissionKind, PermissionState, Permissions,
};
pub use engine::{
    ActionSpeed, EngineConfig, LiveCommand, LiveEngine, LiveEvent, LiveHandle, LiveState,
    StepTelemetry,
};
pub use frame::{Frame, FrameRing, SettleDetector, TileHash};
pub use geometry::{DisplayGeometry, Point};
pub use local::LocalPlanner;
pub use narration::Narration;
pub use protocol::{Action, Annotation, AnnotationKind, Mode, ModelReply, Target};
pub use speech::{Decision, IncrementalDispatcher, SpeechEvent};
pub use startup::{LoadStage, Startup};
