use std::io;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::family::{DisplayError, Target};
use crate::files::{self, failed};

const STATE_FILE: &str = "state.json";
const INSTANCE_BYTES: usize = 8;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct State {
    pub instance: String,
    pub displays: Vec<Record>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Record {
    pub target: Target,
    pub number: u32,
    pub profiles: Vec<String>,
}

impl State {
    pub fn load_or_create(dir: &Path) -> Result<Self, DisplayError> {
        let path = dir.join(STATE_FILE);
        match std::fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map_err(|error| DisplayError::Failed(format!("{}: {error}", path.display()))),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                let instance = files::random_bytes(INSTANCE_BYTES)?
                    .iter()
                    .map(|byte| format!("{byte:02x}"))
                    .collect();
                let state = Self {
                    instance,
                    displays: Vec::new(),
                };
                state.save(dir)?;
                Ok(state)
            }
            Err(error) => Err(failed(&path, error)),
        }
    }

    pub fn save(&self, dir: &Path) -> Result<(), DisplayError> {
        let bytes = serde_json::to_vec_pretty(self)
            .map_err(|error| DisplayError::Failed(format!("state encoding failed: {error}")))?;
        files::write_private(&dir.join(STATE_FILE), &bytes)
    }
}
