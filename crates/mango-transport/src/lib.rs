mod identity;
mod quic;
mod socket_path;
mod tailscale;
mod unix;

pub use identity::{IdentityError, IdentitySource, LocalNode, PeerNode, UserId};
pub use quic::{
    HostCredentialPaths, QUIC_IDLE_TIMEOUT, QUIC_PORT, QuicConnection, QuicError, QuicListener,
    connect_quic,
};
pub use socket_path::{
    ConfigPathError, SocketPathError, StateRootError, default_config_path, default_socket_path,
    default_state_root,
};
pub use tailscale::TailscaleCli;
pub use unix::{UnixError, UnixServer, prepare_private_dir};
