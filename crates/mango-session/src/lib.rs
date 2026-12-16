mod activity;
mod clock;
mod detection;
mod dir;
mod foreground;
mod gh_account;
mod holder;
mod identity;
mod launch;
mod launch_alias;
mod live;
mod login_env;
mod program_status;
mod prompt_gate;
pub mod providers;
mod screen;
mod scrollback;
mod sequence;
mod service;
mod snapshot;
mod store;
mod sweep;
mod trust;
mod wire;

pub use holder::{HolderError, run_holder};
pub use launch::HolderCommand;
pub use launch_alias::{
    LaunchAliasError, LaunchAliases, OpencodeArg, is_opencode, opencode_args, opencode_directory,
    opencode_root_tui,
};
pub use login_env::{LoginEnvStatus, read_login_env_status};
pub use prompt_gate::{
    InteractivePrompt, PromptKind, detect as detect_interactive_prompt,
    detect_excluding as detect_interactive_prompt_excluding,
};
pub use service::{
    KeysError, Lifecycle, PasteError, SessionConfig, SessionService, SessionServiceError,
    SessionStatusChange, TrustError,
};
pub use store::LaunchEnv;
pub use wire::SpecError;
