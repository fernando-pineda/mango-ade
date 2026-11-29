use std::env;
use std::path::PathBuf;

#[derive(Debug, thiserror::Error)]
#[error("cannot place the daemon socket: set MANGO_SOCK, XDG_RUNTIME_DIR or HOME")]
pub struct SocketPathError;

pub fn default_socket_path() -> Result<PathBuf, SocketPathError> {
    if let Some(path) = env::var_os("MANGO_SOCK") {
        return Ok(PathBuf::from(path));
    }
    if let Some(runtime) = env::var_os("XDG_RUNTIME_DIR") {
        return Ok(PathBuf::from(runtime).join("mango").join("mango.sock"));
    }
    env::var_os("HOME")
        .map(|home| PathBuf::from(home).join(".local/state/mango/mango.sock"))
        .ok_or(SocketPathError)
}
