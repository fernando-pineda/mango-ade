use std::io::ErrorKind;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};

const MIN: u16 = 70;
const MAX: u16 = 150;
const STEP: u16 = 10;
const DEFAULT: u16 = 100;

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ZoomChange {
    In,
    Out,
    Reset,
}

#[derive(Debug, thiserror::Error)]
pub enum ZoomError {
    #[error("cannot save the zoom to {path}: {source}")]
    Save {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error(transparent)]
    Webview(#[from] tauri::Error),
}

impl Serialize for ZoomError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

pub struct Zoom {
    file: PathBuf,
    percent: Mutex<u16>,
}

impl Zoom {
    pub fn load(file: PathBuf) -> Self {
        let percent = match std::fs::read_to_string(&file) {
            Ok(text) => match text.trim().parse::<u16>() {
                Ok(percent) => percent.clamp(MIN, MAX),
                Err(error) => {
                    eprintln!("saved zoom in {} ignored: {error}", file.display());
                    DEFAULT
                }
            },
            Err(error) if error.kind() == ErrorKind::NotFound => DEFAULT,
            Err(error) => {
                eprintln!("saved zoom in {} unreadable: {error}", file.display());
                DEFAULT
            }
        };
        Self {
            file,
            percent: Mutex::new(percent),
        }
    }

    pub fn percent(&self) -> u16 {
        *self.lock()
    }

    pub fn change(&self, change: ZoomChange) -> Result<u16, ZoomError> {
        let mut percent = self.lock();
        let next = match change {
            ZoomChange::In => (*percent + STEP).min(MAX),
            ZoomChange::Out => (*percent - STEP).max(MIN),
            ZoomChange::Reset => DEFAULT,
        };
        self.save(next)?;
        *percent = next;
        Ok(next)
    }

    fn save(&self, percent: u16) -> Result<(), ZoomError> {
        let written = match self.file.parent() {
            Some(dir) => std::fs::create_dir_all(dir),
            None => Ok(()),
        }
        .and_then(|()| std::fs::write(&self.file, percent.to_string()));
        written.map_err(|source| ZoomError::Save {
            path: self.file.clone(),
            source,
        })
    }

    fn lock(&self) -> MutexGuard<'_, u16> {
        self.percent.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(not(target_os = "ios"))]
pub fn factor(percent: u16) -> f64 {
    f64::from(percent) / 100.0
}
