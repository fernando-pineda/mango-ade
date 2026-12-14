use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VoiceEngine {
    #[default]
    AppleOnDevice,
    ParakeetTdtV3,
    WhisperLargeV3Turbo,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VoiceLanguage {
    #[default]
    Auto,
    Es,
    En,
}

impl VoiceLanguage {
    pub fn locale(self) -> Option<&'static str> {
        match self {
            Self::Auto => None,
            Self::Es => Some("es-ES"),
            Self::En => Some("en-US"),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceSettings {
    pub engine: VoiceEngine,
    pub language: VoiceLanguage,
    pub vad_sensitivity: f32,
    pub speak_feedback: bool,
}

impl Default for VoiceSettings {
    fn default() -> Self {
        Self {
            engine: VoiceEngine::AppleOnDevice,
            language: VoiceLanguage::Auto,
            vad_sensitivity: 0.6,
            speak_feedback: false,
        }
    }
}

impl VoiceSettings {
    pub fn vad_threshold_db(&self) -> f32 {
        let sensitivity = self.vad_sensitivity.clamp(0.0, 1.0);
        -30.0 - sensitivity * 25.0
    }

    pub fn silence_ms(&self) -> u32 {
        let sensitivity = self.vad_sensitivity.clamp(0.0, 1.0);
        900 - (sensitivity * 400.0) as u32
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceModelInfo {
    pub engine: VoiceEngine,
    pub label: &'static str,
    pub detail: &'static str,
    pub size_mb: u32,
    pub download: bool,
}

pub const CATALOG: &[VoiceModelInfo] = &[
    VoiceModelInfo {
        engine: VoiceEngine::AppleOnDevice,
        label: "Apple On-Device",
        detail: "SpeechAnalyzer on macOS 26, SFSpeechRecognizer on-device before that. Built in, nothing to download.",
        size_mb: 0,
        download: false,
    },
    VoiceModelInfo {
        engine: VoiceEngine::ParakeetTdtV3,
        label: "Parakeet TDT v3",
        detail: "Parakeet TDT 0.6B v3 on the Neural Engine through CoreML. 25 languages, streaming in 160 to 320 ms chunks.",
        size_mb: 470,
        download: true,
    },
    VoiceModelInfo {
        engine: VoiceEngine::WhisperLargeV3Turbo,
        label: "Whisper Large v3 Turbo",
        detail: "WhisperKit CoreML model for mixed Spanish and English. Highest accuracy, more memory.",
        size_mb: 1600,
        download: true,
    },
];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum ModelState {
    BuiltIn,
    NotDownloaded,
    Downloading { progress: f32 },
    Ready,
    Unavailable { reason: String },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceModelStatus {
    pub engine: VoiceEngine,
    #[serde(flatten)]
    pub state: ModelState,
}

pub fn unavailable_everywhere(reason: &str) -> Vec<VoiceModelStatus> {
    CATALOG
        .iter()
        .map(|model| VoiceModelStatus {
            engine: model.engine,
            state: ModelState::Unavailable {
                reason: reason.to_owned(),
            },
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sensitivity_maps_to_threshold_and_silence() {
        let quiet = VoiceSettings {
            vad_sensitivity: 1.0,
            ..VoiceSettings::default()
        };
        let loud = VoiceSettings {
            vad_sensitivity: 0.0,
            ..VoiceSettings::default()
        };
        assert!((quiet.vad_threshold_db() - -55.0).abs() < f32::EPSILON);
        assert!((loud.vad_threshold_db() - -30.0).abs() < f32::EPSILON);
        assert_eq!(quiet.silence_ms(), 500);
        assert_eq!(loud.silence_ms(), 900);
    }

    #[test]
    fn status_wire_format_is_flat() {
        let status = VoiceModelStatus {
            engine: VoiceEngine::ParakeetTdtV3,
            state: ModelState::Downloading { progress: 0.5 },
        };
        let json = serde_json::to_value(&status).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"engine": "parakeet_tdt_v3", "state": "downloading", "progress": 0.5})
        );
        assert_eq!(
            serde_json::from_value::<VoiceModelStatus>(json).unwrap(),
            status
        );
    }

    #[test]
    fn catalog_has_only_local_engines() {
        assert_eq!(CATALOG.len(), 3);
        assert!(
            CATALOG
                .iter()
                .all(|model| !model.detail.contains("API key"))
        );
        assert_eq!(VoiceLanguage::Es.locale(), Some("es-ES"));
    }
}
