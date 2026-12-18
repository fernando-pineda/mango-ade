mod acp;
mod address;
mod context;
mod custom_ui;
mod flag_meta;
mod generation;
mod groups;
mod knowledge;
mod peers;
mod provider_error;
mod providers;
mod runners;
mod schedule;
mod service;
mod side_reply;
mod store;
mod tui_model;
mod web_search;

pub use peers::{ConfiguredPeer, local_hostname, read_configured_peers, read_local_place_name};
pub use provider_error::{is_transient_provider_error, sanitize_provider_error};
pub use runners::{Runners, exec_agent};
pub use service::{
    BotNotification, BotNotificationKind, BotsConfig, BotsService, DEFAULT_COMPACT_AFTER,
    DEFAULT_COMPACT_MIN_MESSAGES, DEFAULT_MAX_WORKERS, DEFAULT_SIDE_REPLY_TIMEOUT,
    DEFAULT_TURN_IDLE_TIMEOUT, Host, NewWorker, OpenError, PeerSender, read_compact_after,
    read_max_workers, read_side_reply_timeout, read_turn_idle_timeout,
};
