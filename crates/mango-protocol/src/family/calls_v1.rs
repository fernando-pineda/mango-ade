use serde::{Deserialize, Serialize};

use super::bots::BotId;
use super::calls::{
    AudioClip, CallEvent, CallSnapshot, CallTurnReply, CallsError, SttProvider, VoiceOption,
    VoiceProvider,
};
use super::{Family, FamilyId, bytes_or_base64};

pub enum CallsV1 {}

impl Family for CallsV1 {
    const ID: FamilyId = FamilyId::CALLS;
    const VERSION: u16 = 1;
    type Request = CallsRequestV1;
    type Response = CallsResponseV1;
    type Event = CallEvent;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum VoiceProviderV1 {
    FishAudio,
    ElevenLabs,
}

impl From<VoiceProviderV1> for VoiceProvider {
    fn from(provider: VoiceProviderV1) -> Self {
        match provider {
            VoiceProviderV1::FishAudio => Self::FishAudio,
            VoiceProviderV1::ElevenLabs => Self::ElevenLabs,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VoiceSettingsV1 {
    pub enabled: bool,
    pub tts_provider: VoiceProviderV1,
    pub stt_provider: SttProvider,
    pub fish_voice_id: Option<String>,
    pub fish_model: Option<String>,
    pub elevenlabs_voice_id: Option<String>,
    pub elevenlabs_model: Option<String>,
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VoiceSettingsUpdateV1 {
    pub enabled: bool,
    pub tts_provider: VoiceProviderV1,
    pub stt_provider: SttProvider,
    pub fish_voice_id: Option<String>,
    pub fish_model: Option<String>,
    pub elevenlabs_voice_id: Option<String>,
    pub elevenlabs_model: Option<String>,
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
pub enum CallsRequestV1 {
    GetVoiceSettings,
    SaveVoiceSettings(Box<VoiceSettingsUpdateV1>),
    ListVoices {
        provider: VoiceProviderV1,
    },
    TestVoice {
        provider: VoiceProviderV1,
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
pub enum CallsResponseV1 {
    VoiceSettings(VoiceSettingsV1),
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

#[cfg(test)]
mod tests {
    use super::super::calls::{
        DEFAULT_CALL_COOLDOWN_SECS, DEFAULT_MAX_CALL_DURATION_SECS, DEFAULT_QUIET_HOURS_END,
        DEFAULT_QUIET_HOURS_START,
    };
    use super::*;

    #[test]
    fn calls_v1_wire_format_matches_pre_mistral_schema() {
        assert_eq!(CallsV1::ID, FamilyId::CALLS);
        assert_eq!(CallsV1::VERSION, 1);

        #[derive(Serialize, Deserialize)]
        enum LegacyVoiceProvider {
            FishAudio,
            ElevenLabs,
        }

        #[derive(Serialize, Deserialize)]
        struct LegacyVoiceSettings {
            enabled: bool,
            tts_provider: LegacyVoiceProvider,
            stt_provider: SttProvider,
            fish_voice_id: Option<String>,
            fish_model: Option<String>,
            elevenlabs_voice_id: Option<String>,
            elevenlabs_model: Option<String>,
            quiet_hours_enabled: bool,
            quiet_hours_start: String,
            quiet_hours_end: String,
            max_call_duration_secs: u32,
            default_cooldown_secs: u32,
            has_fish_api_key: bool,
            has_elevenlabs_api_key: bool,
            has_openai_api_key: bool,
            has_mistral_api_key: bool,
        }

        #[derive(Serialize, Deserialize)]
        enum LegacyCallsResponse {
            VoiceSettings(LegacyVoiceSettings),
        }

        let legacy = LegacyCallsResponse::VoiceSettings(LegacyVoiceSettings {
            enabled: true,
            tts_provider: LegacyVoiceProvider::ElevenLabs,
            stt_provider: SttProvider::Mistral,
            fish_voice_id: Some("fish-1".to_owned()),
            fish_model: Some("s2.1-pro".to_owned()),
            elevenlabs_voice_id: Some("el-1".to_owned()),
            elevenlabs_model: Some("eleven_flash_v2_5".to_owned()),
            quiet_hours_enabled: true,
            quiet_hours_start: "22:00".to_owned(),
            quiet_hours_end: "08:00".to_owned(),
            max_call_duration_secs: 600,
            default_cooldown_secs: 300,
            has_fish_api_key: true,
            has_elevenlabs_api_key: true,
            has_openai_api_key: false,
            has_mistral_api_key: true,
        });

        let encoded = postcard::to_stdvec(&legacy).unwrap();
        let decoded: CallsResponseV1 = postcard::from_bytes(&encoded).unwrap();
        assert_eq!(
            decoded,
            CallsResponseV1::VoiceSettings(VoiceSettingsV1 {
                enabled: true,
                tts_provider: VoiceProviderV1::ElevenLabs,
                stt_provider: SttProvider::Mistral,
                fish_voice_id: Some("fish-1".to_owned()),
                fish_model: Some("s2.1-pro".to_owned()),
                elevenlabs_voice_id: Some("el-1".to_owned()),
                elevenlabs_model: Some("eleven_flash_v2_5".to_owned()),
                quiet_hours_enabled: true,
                quiet_hours_start: "22:00".to_owned(),
                quiet_hours_end: "08:00".to_owned(),
                max_call_duration_secs: 600,
                default_cooldown_secs: 300,
                has_fish_api_key: true,
                has_elevenlabs_api_key: true,
                has_openai_api_key: false,
                has_mistral_api_key: true,
            })
        );

        let update = CallsRequestV1::SaveVoiceSettings(Box::new(VoiceSettingsUpdateV1 {
            enabled: true,
            tts_provider: VoiceProviderV1::FishAudio,
            stt_provider: SttProvider::Auto,
            fish_voice_id: Some("fish-1".to_owned()),
            fish_model: None,
            elevenlabs_voice_id: None,
            elevenlabs_model: None,
            quiet_hours_enabled: false,
            quiet_hours_start: DEFAULT_QUIET_HOURS_START.to_owned(),
            quiet_hours_end: DEFAULT_QUIET_HOURS_END.to_owned(),
            max_call_duration_secs: DEFAULT_MAX_CALL_DURATION_SECS,
            default_cooldown_secs: DEFAULT_CALL_COOLDOWN_SECS,
            fish_api_key: Some("fish-key".to_owned()),
            elevenlabs_api_key: None,
            openai_api_key: None,
            mistral_api_key: None,
        }));
        let encoded_req = postcard::to_stdvec(&update).unwrap();
        let decoded_req: CallsRequestV1 = postcard::from_bytes(&encoded_req).unwrap();
        assert_eq!(decoded_req, update);
    }
}
