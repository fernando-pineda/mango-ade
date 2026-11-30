use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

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
