use std::fs::{self, DirBuilder, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

const MAX_SOCKET_PATH: usize = 103;
const SHORT_ROOT: &str = "/tmp";
const SHORT_LINK: &str = "session";
const SHORT_NAME_BYTES: usize = 8;
const SHORT_DIR_MODE: u32 = 0o700;

#[derive(Debug, Clone)]
pub(crate) struct SessionDir(PathBuf);

impl SessionDir {
    pub(crate) fn new(path: PathBuf) -> Self {
        Self(path)
    }

    pub(crate) fn path(&self) -> &Path {
        &self.0
    }

    pub(crate) fn socket(&self) -> PathBuf {
        self.0.join("holder.sock")
    }

    pub(crate) fn socket_path(&self) -> io::Result<SocketPath> {
        let socket = self.socket();
        if socket.as_os_str().len() <= MAX_SOCKET_PATH {
            return Ok(SocketPath {
                path: socket,
                short_dir: None,
            });
        }
        let short_dir = create_short_dir()?;
        let link = short_dir.join(SHORT_LINK);
        let socket_path = SocketPath {
            path: link.join("holder.sock"),
            short_dir: Some(short_dir),
        };
        std::os::unix::fs::symlink(std::path::absolute(&self.0)?, &link)?;
        Ok(socket_path)
    }

    pub(crate) fn spec(&self) -> PathBuf {
        self.0.join("spec")
    }

    pub(crate) fn exit_marker(&self) -> PathBuf {
        self.0.join("exited")
    }

    pub(crate) fn scrollback(&self) -> PathBuf {
        self.0.join("scrollback")
    }

    pub(crate) fn program(&self) -> PathBuf {
        self.0.join("program")
    }

    pub(crate) fn holder_log(&self) -> PathBuf {
        self.0.join("holder.log")
    }

    pub(crate) fn state(&self) -> PathBuf {
        self.0.join("state")
    }
}

pub(crate) fn replace_file(path: &Path, contents: &[u8]) -> io::Result<()> {
    let mut staged = path.as_os_str().to_owned();
    staged.push(".new");
    let mut file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&staged)?;
    file.write_all(contents)?;
    fs::rename(&staged, path)
}

pub(crate) struct SocketPath {
    path: PathBuf,
    short_dir: Option<PathBuf>,
}

impl SocketPath {
    pub(crate) fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for SocketPath {
    fn drop(&mut self) {
        let Some(short_dir) = &self.short_dir else {
            return;
        };
        let removed = remove_if_present(fs::remove_file(short_dir.join(SHORT_LINK)))
            .and_then(|()| fs::remove_dir(short_dir));
        if let Err(error) = removed {
            eprintln!("cannot remove {}: {error}", short_dir.display());
        }
    }
}

fn create_short_dir() -> io::Result<PathBuf> {
    loop {
        let mut bytes = [0u8; SHORT_NAME_BYTES];
        getrandom::fill(&mut bytes).map_err(io::Error::other)?;
        let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
        let short_dir = Path::new(SHORT_ROOT).join(format!("mango-{hex}"));
        match DirBuilder::new().mode(SHORT_DIR_MODE).create(&short_dir) {
            Ok(()) => return Ok(short_dir),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
    }
}

fn remove_if_present(result: io::Result<()>) -> io::Result<()> {
    match result {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}
