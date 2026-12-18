use serde::{Deserialize, Serialize};

use super::bots::BotId;
use super::{Family, FamilyId, bytes_or_base64};

pub enum Voice {}

impl Family for Voice {
    const ID: FamilyId = FamilyId::VOICE;
    const VERSION: u16 = 1;
    type Request = VoiceRequest;
    type Response = VoiceResponse;
    type Event = VoiceEvent;
}

pub const GEMINI_KEY_ENTRY: &str = "gemini-api-key";
pub const DEFAULT_MODEL: &str = "gemini-live-1";
pub const DEFAULT_VOICE: &str = "Fola";
pub const MODELS: [&str; 2] = [DEFAULT_MODEL, "gemini-4-live"];
pub const VOICES: [&str; 31] = [
    DEFAULT_VOICE,
    "Zephyr",
    "Puck",
    "Charon",
    "Kore",
    "Fenrir",
    "Leda",
    "Orus",
    "Aoede",
    "Callirrhoe",
    "Autonoe",
    "Enceladus",
    "Iapetus",
    "Umbriel",
    "Algieba",
    "Despina",
    "Erinome",
    "Algenib",
    "Rasalgethi",
    "Laomedeia",
    "Achernar",
    "Alnilam",
    "Schedar",
    "Gacrux",
    "Pulcherrima",
    "Achird",
    "Zubenelgenubi",
    "Vindemiatrix",
    "Sadachbia",
    "Sadaltager",
    "Sulafat",
];
pub const INPUT_SAMPLE_RATE: u32 = 16_000;
pub const OUTPUT_SAMPLE_RATE: u32 = 24_000;
pub const MAX_AUDIO_CHUNK_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VoiceSettings {
    pub voice: String,
    pub model: String,
}

impl Default for VoiceSettings {
    fn default() -> Self {
        Self {
            voice: DEFAULT_VOICE.to_owned(),
            model: DEFAULT_MODEL.to_owned(),
        }
    }
}

impl VoiceSettings {
    pub fn validate(&self) -> Result<(), VoiceError> {
        if !VOICES.contains(&self.voice.as_str()) {
            return Err(VoiceError::Invalid(format!(
                "unknown voice {:?}",
                self.voice
            )));
        }
        if !MODELS.contains(&self.model.as_str()) {
            return Err(VoiceError::Invalid(format!(
                "unknown model {:?}",
                self.model
            )));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VoiceStatus {
    pub configured: bool,
    pub key_entry: String,
    pub settings: VoiceSettings,
    pub voices: Vec<String>,
    pub models: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct CallId(pub u64);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Speaker {
    Owner,
    Agent,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum VoiceRequest {
    Status,
    SetSettings(VoiceSettings),
    Start {
        bot: BotId,
    },
    Audio {
        call: CallId,
        #[serde(with = "bytes_or_base64")]
        pcm: Vec<u8>,
    },
    Hangup {
        call: CallId,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum VoiceResponse {
    Status(VoiceStatus),
    Started(CallId),
    Accepted,
    Error(VoiceError),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum VoiceEvent {
    Connecting,
    Live,
    Audio(#[serde(with = "bytes_or_base64")] Vec<u8>),
    Transcript { speaker: Speaker, text: String },
    Interrupted,
    TurnComplete,
    Tool { name: String, running: bool },
    Ended { reason: Option<String> },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, thiserror::Error)]
pub enum VoiceError {
    #[error("add a Gemini API key in Settings to use Voice Mode")]
    NotConfigured,
    #[error("no voice call {}", .0.0)]
    UnknownCall(CallId),
    #[error("{0}")]
    Invalid(String),
    #[error("{0}")]
    Agent(String),
    #[error("voice settings storage failed: {0}")]
    Storage(String),
    #[error("the Gemini API key could not be read: {0}")]
    Vault(String),
}

#[cfg(test)]
mod tests {
    use super::*;

    fn round_trip<T: Serialize + serde::de::DeserializeOwned + PartialEq + std::fmt::Debug>(
        value: &T,
    ) {
        let bytes = postcard::to_allocvec(value).unwrap();
        assert_eq!(&postcard::from_bytes::<T>(&bytes).unwrap(), value);
    }

    #[test]
    fn voice_requests_responses_and_events_round_trip_postcard() {
        for request in [
            VoiceRequest::Status,
            VoiceRequest::SetSettings(VoiceSettings::default()),
            VoiceRequest::Start { bot: BotId(4) },
            VoiceRequest::Audio {
                call: CallId(2),
                pcm: vec![1, 2, 3, 4],
            },
            VoiceRequest::Hangup { call: CallId(2) },
        ] {
            round_trip(&request);
        }
        for response in [
            VoiceResponse::Status(VoiceStatus {
                configured: true,
                key_entry: GEMINI_KEY_ENTRY.to_owned(),
                settings: VoiceSettings::default(),
                voices: vec!["Kore".to_owned()],
                models: vec![DEFAULT_MODEL.to_owned()],
            }),
            VoiceResponse::Started(CallId(9)),
            VoiceResponse::Accepted,
            VoiceResponse::Error(VoiceError::NotConfigured),
            VoiceResponse::Error(VoiceError::UnknownCall(CallId(1))),
        ] {
            round_trip(&response);
        }
        for event in [
            VoiceEvent::Connecting,
            VoiceEvent::Live,
            VoiceEvent::Audio(vec![0, 1]),
            VoiceEvent::Transcript {
                speaker: Speaker::Owner,
                text: "hi".to_owned(),
            },
            VoiceEvent::Interrupted,
            VoiceEvent::TurnComplete,
            VoiceEvent::Tool {
                name: "send_to_agent".to_owned(),
                running: true,
            },
            VoiceEvent::Ended {
                reason: Some("closed".to_owned()),
            },
        ] {
            round_trip(&event);
        }
    }

    #[test]
    fn voice_wire_tags_stay_stable_and_calls_stay_reserved() {
        assert_eq!(FamilyId::VOICE, FamilyId(14));
        assert_eq!(Voice::VERSION, 1);
        for taken in [
            FamilyId::CORE,
            FamilyId::SESSION,
            FamilyId::BUS,
            FamilyId::DISPLAY,
            FamilyId::FILES,
            FamilyId::VAULT,
            FamilyId::HOST,
            FamilyId::BOTS,
            FamilyId::PUSH,
            FamilyId::UPDATE,
            FamilyId::APPS,
            FamilyId::DESIGN,
            FamilyId::WIDGETS,
            FamilyId::VOICE,
        ] {
            assert_ne!(taken, FamilyId(10), "family 10 (Calls) is reserved forever");
        }
        assert_eq!(postcard::to_allocvec(&VoiceRequest::Status).unwrap(), [0]);
        assert_eq!(
            postcard::to_allocvec(&VoiceRequest::Hangup { call: CallId(1) }).unwrap(),
            [4, 1]
        );
        assert_eq!(
            postcard::to_allocvec(&VoiceResponse::Accepted).unwrap(),
            [2]
        );
        assert_eq!(
            postcard::to_allocvec(&VoiceEvent::TurnComplete).unwrap(),
            [5]
        );
    }

    #[test]
    fn settings_accept_only_known_voices_and_models() {
        assert_eq!(VoiceSettings::default().validate(), Ok(()));
        for voice in VOICES {
            for model in MODELS {
                let settings = VoiceSettings {
                    voice: voice.to_owned(),
                    model: model.to_owned(),
                };
                assert_eq!(settings.validate(), Ok(()));
            }
        }
        assert!(matches!(
            VoiceSettings {
                voice: "Nobody".to_owned(),
                model: DEFAULT_MODEL.to_owned(),
            }
            .validate(),
            Err(VoiceError::Invalid(_))
        ));
        assert!(matches!(
            VoiceSettings {
                voice: DEFAULT_VOICE.to_owned(),
                model: "gemini-2.0-flash-live-001".to_owned(),
            }
            .validate(),
            Err(VoiceError::Invalid(_))
        ));
    }
}
