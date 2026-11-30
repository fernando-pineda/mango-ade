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
}
