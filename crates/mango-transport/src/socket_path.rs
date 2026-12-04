use std::env;
use std::ffi::OsString;
use std::path::{Path, PathBuf};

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
    let login_runtime =
        PathBuf::from("/run/user").join(rustix::process::getuid().as_raw().to_string());
    socket_path_in(
        env::var_os("MANGO_SOCK"),
        env::var_os("XDG_RUNTIME_DIR"),
        &login_runtime,
    )
}

fn socket_path_in(
    sock: Option<OsString>,
    runtime: Option<OsString>,
    login_runtime: &Path,
) -> Result<PathBuf, SocketPathError> {
    if let Some(path) = sock {
        return Ok(PathBuf::from(path));
    }
    if let Some(runtime) = runtime {
        return Ok(runtime_socket(Path::new(&runtime)));
    }
    let login = runtime_socket(login_runtime);
    if login.exists() {
        return Ok(login);
    }
    home_state_root()
        .map(|root| root.join("mango.sock"))
        .ok_or(SocketPathError)
}

fn runtime_socket(runtime: &Path) -> PathBuf {
    runtime.join("mango").join("mango.sock")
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

#[cfg(test)]
mod tests {
    use super::{runtime_socket, socket_path_in};
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let path = std::env::temp_dir().join(format!(
                "mango-socket-path-test-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::SeqCst)
            ));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn with_socket(&self) -> &Self {
            let socket = runtime_socket(&self.0);
            std::fs::create_dir_all(socket.parent().unwrap()).unwrap();
            std::fs::write(socket, "").unwrap();
            self
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn an_explicit_socket_wins_over_the_runtime_dir() {
        let login = TempDir::new();
        let path = socket_path_in(
            Some("/explicit.sock".into()),
            Some("/run/user/7".into()),
            &login.0,
        );
        assert_eq!(path.unwrap(), PathBuf::from("/explicit.sock"));
    }

    #[test]
    fn the_runtime_dir_places_the_socket_under_mango() {
        let login = TempDir::new();
        let path = socket_path_in(None, Some("/run/user/7".into()), &login.0);
        assert_eq!(path.unwrap(), PathBuf::from("/run/user/7/mango/mango.sock"));
    }

    #[test]
    fn a_shell_without_a_runtime_dir_finds_the_socket_of_the_login_runtime() {
        let login = TempDir::new();
        let path = socket_path_in(None, None, &login.with_socket().0);
        assert_eq!(path.unwrap(), login.0.join("mango").join("mango.sock"));
    }

    #[test]
    fn a_shell_without_a_runtime_dir_or_a_login_socket_falls_back_to_the_home_state() {
        let login = TempDir::new();
        let home = std::env::var_os("HOME").map(PathBuf::from);
        let path = socket_path_in(None, None, &login.0);
        assert_eq!(
            path.ok(),
            home.map(|home| home.join(".local/state/mango/mango.sock"))
        );
    }
}
