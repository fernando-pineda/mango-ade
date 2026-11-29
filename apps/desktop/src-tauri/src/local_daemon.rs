use std::fs::{File, OpenOptions};
use std::io;
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};

use mango_transport::{default_socket_path, default_state_root, prepare_private_dir};

pub fn ensure_running(program: &Path) {
    let socket = match default_socket_path() {
        Ok(socket) => socket,
        Err(error) => {
            eprintln!("local daemon not started: {error}");
            return;
        }
    };
    if UnixStream::connect(&socket).is_ok() {
        return;
    }
    if let Err(error) = launch(program) {
        eprintln!(
            "cannot start the local daemon {}: {error}",
            program.display()
        );
    }
}

fn launch(program: &Path) -> io::Result<()> {
    let log = open_log()?;
    let mut daemon = Command::new(program)
        .args(["daemon", "--local"])
        .stdin(Stdio::null())
        .stdout(log.try_clone()?)
        .stderr(log)
        .process_group(0)
        .spawn()?;
    std::thread::spawn(move || daemon.wait());
    Ok(())
}

fn open_log() -> io::Result<File> {
    let root = default_state_root().map_err(io::Error::other)?;
    prepare_private_dir(&root).map_err(io::Error::other)?;
    OpenOptions::new()
        .create(true)
        .append(true)
        .mode(0o600)
        .open(root.join("daemon.log"))
}
