mod acp;
mod address;
mod composio;
mod context;
mod knowledge;
mod local_mcp;
mod peers;
mod provider_error;
mod providers;
mod runners;
mod schedule;
mod service;
mod store;
mod web_search;

pub use composio::COMPOSIO_VAULT_ENTRY;
pub use peers::{ConfiguredPeer, local_hostname, read_configured_peers, read_local_place_name};
pub use provider_error::{is_transient_provider_error, sanitize_provider_error};
pub use providers::TransportKind;
pub use runners::{Runners, exec_agent};
pub use service::{
    BotNotification, BotNotificationKind, BotsConfig, BotsService, DEFAULT_COMPACT_AFTER,
    DEFAULT_COMPACT_MIN_MESSAGES, DEFAULT_MAX_WORKERS, DEFAULT_REFRESH, Host, NewWorker, OpenError,
    RefreshPolicy, read_max_workers, read_refresh,
};
pub use store::{LEGACY_DEFAULT_INSTRUCTIONS, LEGACY_DEFAULT_TURN_REMINDERS};
