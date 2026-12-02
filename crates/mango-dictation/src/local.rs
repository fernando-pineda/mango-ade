use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use transcribe_rs::onnx::Quantization;
use transcribe_rs::onnx::parakeet::ParakeetModel;
use transcribe_rs::{SpeechModel, TranscribeOptions};

use crate::DictationError;
use crate::config::LocalModelId;
use crate::model::{is_model_downloaded, model_dir};

struct LoadedState {
    model: Option<ParakeetModel>,
    last_used: Option<Instant>,
    idle_unload_secs: Option<u64>,
}

pub struct LocalTranscriber {
    models_root: PathBuf,
    model_id: LocalModelId,
    state: Mutex<LoadedState>,
}

impl LocalTranscriber {
    pub fn new(
        models_root: PathBuf,
        model_id: LocalModelId,
        idle_unload_secs: Option<u64>,
    ) -> Self {
        Self {
            models_root,
            model_id,
            state: Mutex::new(LoadedState {
                model: None,
                last_used: None,
                idle_unload_secs,
            }),
        }
    }

    pub fn is_loaded(&self) -> bool {
        self.state
            .lock()
            .map(|guard| guard.model.is_some())
            .unwrap_or(false)
    }

    pub fn is_downloaded(&self) -> bool {
        is_model_downloaded(&self.models_root, self.model_id)
    }

    pub fn set_idle_unload_secs(&self, secs: Option<u64>) {
        if let Ok(mut guard) = self.state.lock() {
            guard.idle_unload_secs = secs;
        }
    }

    pub fn unload(&self) -> bool {
        if let Ok(mut guard) = self.state.lock() {
            let was_loaded = guard.model.take().is_some();
            guard.last_used = None;
            return was_loaded;
        }
        false
    }

    pub fn unload_if_idle(&self, now: Instant) -> bool {
        let Ok(mut guard) = self.state.lock() else {
            return false;
        };
        let Some(timeout_secs) = guard.idle_unload_secs else {
            return false;
        };
        let Some(last_used) = guard.last_used else {
            return false;
        };
        if guard.model.is_some()
            && now.saturating_duration_since(last_used) >= Duration::from_secs(timeout_secs)
        {
            guard.model = None;
            guard.last_used = None;
            return true;
        }
        false
    }

    pub fn transcribe(&self, samples: &[f32]) -> Result<String, DictationError> {
        if samples.is_empty() {
            return Ok(String::new());
        }
        if !self.is_downloaded() {
            return Err(DictationError::ModelNotDownloaded);
        }

        let dir = model_dir(&self.models_root, self.model_id);
        let mut guard = self
            .state
            .lock()
            .map_err(|_| DictationError::Transcription("Transcriber lock poisoned".to_owned()))?;

        if guard.model.is_none() {
            let loaded = load_parakeet(&dir)?;
            guard.model = Some(loaded);
        }

        let model = guard.model.as_mut().ok_or_else(|| {
            DictationError::Transcription("Model failed to initialize".to_owned())
        })?;

        let result = model
            .transcribe(samples, &TranscribeOptions::default())
            .map_err(|e| DictationError::Transcription(e.to_string()))?;

        guard.last_used = Some(Instant::now());
        Ok(result.text.trim().to_owned())
    }
}

fn load_parakeet(dir: &Path) -> Result<ParakeetModel, DictationError> {
    ParakeetModel::load(dir, &Quantization::Int8)
        .map_err(|e| DictationError::Transcription(format!("Failed to load Parakeet model: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn returns_model_not_downloaded_when_files_missing() {
        let dir = tempfile::tempdir().unwrap();
        let transcriber = LocalTranscriber::new(
            dir.path().to_path_buf(),
            LocalModelId::ParakeetTdtV3Int8,
            Some(120),
        );
        assert!(!transcriber.is_downloaded());
        assert!(!transcriber.is_loaded());
        let err = transcriber.transcribe(&[0.1; 1600]).unwrap_err();
        assert!(matches!(err, DictationError::ModelNotDownloaded));
    }

    #[test]
    fn empty_samples_returns_empty_without_loading_model() {
        let dir = tempfile::tempdir().unwrap();
        let transcriber = LocalTranscriber::new(
            dir.path().to_path_buf(),
            LocalModelId::ParakeetTdtV3Int8,
            Some(120),
        );
        assert_eq!(transcriber.transcribe(&[]).unwrap(), "");
        assert!(!transcriber.is_loaded());
    }

    #[test]
    fn idle_unload_does_nothing_when_never_or_not_loaded() {
        let dir = tempfile::tempdir().unwrap();
        let transcriber = LocalTranscriber::new(
            dir.path().to_path_buf(),
            LocalModelId::ParakeetTdtV3Int8,
            None,
        );
        assert!(!transcriber.unload_if_idle(Instant::now()));
        transcriber.set_idle_unload_secs(Some(60));
        assert!(!transcriber.unload_if_idle(Instant::now()));
    }
}
