mod address;
mod composio;
mod context;
mod knowledge;
mod local_mcp;
mod peers;
mod profiles;
mod providers;
mod schedule;
mod service;
mod store;
mod web_search;

pub use composio::COMPOSIO_VAULT_ENTRY;
pub use peers::{ConfiguredPeer, local_hostname, read_configured_peers, read_local_place_name};
pub use service::{
    BotsConfig, BotsService, DEFAULT_MAX_WORKERS, Host, NewWorker, OpenError, read_max_workers,
};
