use serde::{Deserialize, Serialize};

use super::bots::{Avatar, BotId};
use super::{Family, FamilyId, bytes_or_base64};

pub enum Calls {}

pub const DEFAULT_MAX_CALL_DURATION_SECS: u32 = 600;
pub const DEFAULT_CALL_COOLDOWN_SECS: u32 = 300;
pub const DEFAULT_QUIET_HOURS_START: &str = "22:00";
pub const DEFAULT_QUIET_HOURS_END: &str = "08:00";

impl Family for Calls {
    const ID: FamilyId = FamilyId::CALLS;
    const VERSION: u16 = 2;
    type Request = CallsRequest;
    type Response = CallsResponse;
    type Event = CallEvent;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum VoiceProvider {
    FishAudio,
    ElevenLabs,
    Mistral,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum SttProvider {
    Auto,
    FishAudio,
    ElevenLabs,
    OpenAi,
    Mistral,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VoiceSettings {
    pub enabled: bool,
    pub tts_provider: VoiceProvider,
    pub stt_provider: SttProvider,
    pub fish_voice_id: Option<String>,
    pub fish_model: Option<String>,
    pub elevenlabs_voice_id: Option<String>,
    pub elevenlabs_model: Option<String>,
    pub mistral_voice_id: Option<String>,
    pub mistral_model: Option<String>,
    pub quiet_hours_enabled: bool,
    pub quiet_hours_start: String,
    pub quiet_hours_end: String,
    pub max_call_duration_secs: u32,
    pub default_cooldown_secs: u32,
    pub has_fish_api_key: bool,
    pub has_elevenlabs_api_key: bool,
    pub has_openai_api_key: bool,
    pub has_mistral_api_key: bool,
}

impl Default for VoiceSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            tts_provider: VoiceProvider::FishAudio,
            stt_provider: SttProvider::Auto,
            fish_voice_id: None,
            fish_model: Some("s2.1-pro".to_owned()),
            elevenlabs_voice_id: None,
            elevenlabs_model: Some("eleven_flash_v2_5".to_owned()),
            mistral_voice_id: None,
            mistral_model: Some("voxtral-mini-tts-3".to_owned()),
            quiet_hours_enabled: false,
            quiet_hours_start: DEFAULT_QUIET_HOURS_START.to_owned(),
            quiet_hours_end: DEFAULT_QUIET_HOURS_END.to_owned(),
            max_call_duration_secs: DEFAULT_MAX_CALL_DURATION_SECS,
            default_cooldown_secs: DEFAULT_CALL_COOLDOWN_SECS,
            has_fish_api_key: false,
            has_elevenlabs_api_key: false,
            has_openai_api_key: false,
            has_mistral_api_key: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VoiceSettingsUpdate {
    pub enabled: bool,
    pub tts_provider: VoiceProvider,
    pub stt_provider: SttProvider,
    pub fish_voice_id: Option<String>,
    pub fish_model: Option<String>,
    pub elevenlabs_voice_id: Option<String>,
    pub elevenlabs_model: Option<String>,
    pub mistral_voice_id: Option<String>,
    pub mistral_model: Option<String>,
    pub quiet_hours_enabled: bool,
    pub quiet_hours_start: String,
    pub quiet_hours_end: String,
    pub max_call_duration_secs: u32,
    pub default_cooldown_secs: u32,
    pub fish_api_key: Option<String>,
    pub elevenlabs_api_key: Option<String>,
    pub openai_api_key: Option<String>,
    pub mistral_api_key: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VoiceOption {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum CallDirection {
    OutboundBot,
    InboundUser,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum CallState {
    Ringing,
    Active,
    Ended,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum CallEndReason {
    Declined,
    Missed,
    EndedByUser,
    EndedByBot,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum CallSpeaker {
    User,
    Bot,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CallTurn {
    pub speaker: CallSpeaker,
    pub text: String,
    pub at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CallSnapshot {
    pub call_id: String,
    pub bot: BotId,
    pub bot_name: String,
    pub bot_avatar: Avatar,
    pub direction: CallDirection,
    pub state: CallState,
    pub end_reason: Option<CallEndReason>,
    pub reason: String,
    pub opening_line: String,
    pub started_at_ms: u64,
    pub answered_at_ms: Option<u64>,
    pub ended_at_ms: Option<u64>,
    pub turns: Vec<CallTurn>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AudioClip {
    pub mime_type: String,
    #[serde(with = "bytes_or_base64")]
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CallTurnReply {
    pub call_id: String,
    pub user_transcript: String,
    pub bot_text: String,
    pub audio: AudioClip,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum CallsRequest {
    GetVoiceSettings,
    SaveVoiceSettings(Box<VoiceSettingsUpdate>),
    ListVoices {
        provider: VoiceProvider,
    },
    TestVoice {
        provider: VoiceProvider,
        voice_id: Option<String>,
        model: Option<String>,
        text: Option<String>,
    },
    GetActiveCall,
    StartUserCall {
        bot: BotId,
    },
    AnswerCall {
        call_id: String,
    },
    DeclineCall {
        call_id: String,
    },
    EndCall {
        call_id: String,
    },
    SendAudioTurn {
        call_id: String,
        mime_type: String,
        #[serde(with = "bytes_or_base64")]
        audio: Vec<u8>,
    },
    SendTextTurn {
        call_id: String,
        text: String,
    },
    Watch,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum CallsResponse {
    VoiceSettings(VoiceSettings),
    Voices(Vec<VoiceOption>),
    Audio(AudioClip),
    ActiveCall(Option<CallSnapshot>),
    CallStarted {
        call: CallSnapshot,
        opening_audio: Option<AudioClip>,
    },
    CallAnswered {
        call: CallSnapshot,
        opening_audio: Option<AudioClip>,
    },
    CallEnded(CallSnapshot),
    TurnReply(CallTurnReply),
    Accepted,
    Error(CallsError),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum CallEvent {
    Updated(CallSnapshot),
    SpokenUpdate {
        call_id: String,
        text: String,
        audio: AudioClip,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum CallsError {
    NotConfigured(String),
    Busy(String),
    NotFound(String),
    InvalidState(String),
    Guardrail(String),
    Provider(String),
    Bot(String),
    Storage(String),
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn calls_protocol_round_trips_over_postcard() {
        let req = CallsRequest::SendAudioTurn {
            call_id: "call-1".to_owned(),
            mime_type: "audio/webm".to_owned(),
            audio: vec![1, 2, 3, 4],
        };
        let encoded = postcard::to_stdvec(&req).unwrap();
        let decoded: CallsRequest = postcard::from_bytes(&encoded).unwrap();
        assert_eq!(decoded, req);

        let reply = CallsResponse::TurnReply(CallTurnReply {
            call_id: "call-1".to_owned(),
            user_transcript: "is prod ok?".to_owned(),
            bot_text: "All green, nothing to worry about.".to_owned(),
            audio: AudioClip {
                mime_type: "audio/mpeg".to_owned(),
                data: vec![0xff, 0xfb, 0x90, 0x64],
            },
        });
        let encoded = postcard::to_stdvec(&reply).unwrap();
        let decoded: CallsResponse = postcard::from_bytes(&encoded).unwrap();
        assert_eq!(decoded, reply);
    }

    #[test]
    fn voice_settings_with_mistral_round_trips_over_postcard() {
        assert_eq!(Calls::VERSION, 2);
        let settings = VoiceSettings {
            enabled: true,
            tts_provider: VoiceProvider::Mistral,
            stt_provider: SttProvider::Auto,
            mistral_voice_id: Some("en_paul_neutral".to_owned()),
            mistral_model: Some("voxtral-mini-tts-3".to_owned()),
            has_mistral_api_key: true,
            ..VoiceSettings::default()
        };
        let encoded = postcard::to_stdvec(&CallsResponse::VoiceSettings(settings.clone())).unwrap();
        let decoded: CallsResponse = postcard::from_bytes(&encoded).unwrap();
        assert_eq!(decoded, CallsResponse::VoiceSettings(settings));

        let update = CallsRequest::SaveVoiceSettings(Box::new(VoiceSettingsUpdate {
            enabled: true,
            tts_provider: VoiceProvider::Mistral,
            stt_provider: SttProvider::Auto,
            fish_voice_id: None,
            fish_model: None,
            elevenlabs_voice_id: None,
            elevenlabs_model: None,
            mistral_voice_id: Some("en_paul_neutral".to_owned()),
            mistral_model: Some("voxtral-mini-tts-3".to_owned()),
            quiet_hours_enabled: false,
            quiet_hours_start: DEFAULT_QUIET_HOURS_START.to_owned(),
            quiet_hours_end: DEFAULT_QUIET_HOURS_END.to_owned(),
            max_call_duration_secs: DEFAULT_MAX_CALL_DURATION_SECS,
            default_cooldown_secs: DEFAULT_CALL_COOLDOWN_SECS,
            fish_api_key: None,
            elevenlabs_api_key: None,
            openai_api_key: None,
            mistral_api_key: Some("mistral-key".to_owned()),
        }));
        let encoded = postcard::to_stdvec(&update).unwrap();
        let decoded: CallsRequest = postcard::from_bytes(&encoded).unwrap();
        assert_eq!(decoded, update);
    }

    #[test]
    fn call_event_keeps_updated_at_discriminant_zero_and_round_trips_spoken_update() {
        assert_eq!(Calls::VERSION, 2);
        let snapshot = CallSnapshot {
            call_id: "call-1".to_owned(),
            bot: BotId(7),
            bot_name: "Ops".to_owned(),
            bot_avatar: Avatar {
                shape: "circle".to_owned(),
                color: "#38bdf8".to_owned(),
            },
            direction: CallDirection::InboundUser,
            state: CallState::Active,
            end_reason: None,
            reason: "Voice call".to_owned(),
            opening_line: "Hey!".to_owned(),
            started_at_ms: 1_700_000_000_000,
            answered_at_ms: Some(1_700_000_001_000),
            ended_at_ms: None,
            turns: Vec::new(),
        };
        let updated = CallEvent::Updated(snapshot);
        let updated_bytes = postcard::to_stdvec(&updated).unwrap();
        assert_eq!(updated_bytes.first().copied(), Some(0));
        let decoded_updated: CallEvent = postcard::from_bytes(&updated_bytes).unwrap();
        assert_eq!(decoded_updated, updated);

        let spoken = CallEvent::SpokenUpdate {
            call_id: "call-1".to_owned(),
            text: "Sure, let me check your Downloads folder right now.".to_owned(),
            audio: AudioClip {
                mime_type: "audio/mpeg".to_owned(),
                data: vec![0xff, 0xfb, 0x90, 0x64],
            },
        };
        let spoken_bytes = postcard::to_stdvec(&spoken).unwrap();
        assert_eq!(spoken_bytes.first().copied(), Some(1));
        let decoded_spoken: CallEvent = postcard::from_bytes(&spoken_bytes).unwrap();
        assert_eq!(decoded_spoken, spoken);
    }
}
