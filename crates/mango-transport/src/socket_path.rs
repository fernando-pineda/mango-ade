use std::env;
use std::path::PathBuf;

#[derive(Debug, thiserror::Error)]
#[error("cannot place the daemon socket: set MANGO_SOCK, XDG_RUNTIME_DIR or HOME")]
pub struct SocketPathError;

#[derive(Debug, thiserror::Error)]
#[error("cannot place the daemon state: set XDG_STATE_HOME or HOME")]
pub struct StateRootError;

#[derive(Debug, thiserror::Error)]
#[error("cannot place the config file: set XDG_CONFIG_HOME or HOME")]
pub struct ConfigPathError;

pub fn default_socket_path() -> Result<PathBuf, SocketPathError> {
    if let Some(path) = env::var_os("MANGO_SOCK") {
        return Ok(PathBuf::from(path));
    }
    if let Some(runtime) = env::var_os("XDG_RUNTIME_DIR") {
        return Ok(PathBuf::from(runtime).join("mango").join("mango.sock"));
    }
    home_state_root()
        .map(|root| root.join("mango.sock"))
        .ok_or(SocketPathError)
}

pub fn default_state_root() -> Result<PathBuf, StateRootError> {
    if let Some(state) = env::var_os("XDG_STATE_HOME") {
        return Ok(PathBuf::from(state).join("mango"));
    }
    home_state_root().ok_or(StateRootError)
}

pub fn default_config_path() -> Result<PathBuf, ConfigPathError> {
    env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| env::var_os("HOME").map(|home| PathBuf::from(home).join(".config")))
        .map(|base| base.join("mango").join("config.toml"))
        .ok_or(ConfigPathError)
}

fn home_state_root() -> Option<PathBuf> {
    env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/state/mango"))
}
