pub mod cerebras;
pub mod driver;
pub mod engine;
pub mod frame;
pub mod geometry;
pub mod guard;
pub mod helper;
#[cfg(target_os = "linux")]
pub mod linux;
pub mod mock;
pub mod protocol;
pub mod speech;
pub mod voice;

pub use cerebras::{
    CerebrasClient, CerebrasConfig, EscalationPolicy, LatencyProbe, Planner, PlannerError,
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
pub use protocol::{Action, Annotation, AnnotationKind, Mode, ModelReply, Target};
pub use speech::{Decision, IncrementalDispatcher, SpeechEvent};
