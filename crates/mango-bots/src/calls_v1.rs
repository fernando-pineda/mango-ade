use mango_daemon::{BOT_TOOLS_ONLY, Caller, EventSink, Service};
use mango_protocol::calls::{
    CallsError, CallsRequest, CallsResponse, VoiceProvider, VoiceSettings, VoiceSettingsUpdate,
};
use mango_protocol::calls_v1::{
    CallsRequestV1, CallsResponseV1, CallsV1, VoiceProviderV1, VoiceSettingsUpdateV1,
    VoiceSettingsV1,
};

use crate::calls::{CallsService, spawn_watch_events};
use crate::service::{BotsService, Host};

#[derive(Clone)]
pub struct CallsV1Service<H>(CallsService<H>);

impl<H: Host> CallsV1Service<H> {
    pub fn from_bots(bots: BotsService<H>) -> Self {
        Self(CallsService::from_bots(bots))
    }

    async fn respond(&self, request: CallsRequestV1) -> Result<CallsResponseV1, CallsError> {
        let v2_request = match request {
            CallsRequestV1::GetVoiceSettings => CallsRequest::GetVoiceSettings,
            CallsRequestV1::SaveVoiceSettings(update) => {
                let existing = self.0.0.voice_settings().await?;
                CallsRequest::SaveVoiceSettings(Box::new(merge_v1_update(*update, &existing)))
            }
            CallsRequestV1::ListVoices { provider } => CallsRequest::ListVoices {
                provider: provider.into(),
            },
            CallsRequestV1::TestVoice {
                provider,
                voice_id,
                model,
                text,
            } => CallsRequest::TestVoice {
                provider: provider.into(),
                voice_id,
                model,
                text,
            },
            CallsRequestV1::GetActiveCall => CallsRequest::GetActiveCall,
            CallsRequestV1::StartUserCall { bot } => CallsRequest::StartUserCall { bot },
            CallsRequestV1::AnswerCall { call_id } => CallsRequest::AnswerCall { call_id },
            CallsRequestV1::DeclineCall { call_id } => CallsRequest::DeclineCall { call_id },
            CallsRequestV1::EndCall { call_id } => CallsRequest::EndCall { call_id },
            CallsRequestV1::SendAudioTurn {
                call_id,
                mime_type,
                audio,
            } => CallsRequest::SendAudioTurn {
                call_id,
                mime_type,
                audio,
            },
            CallsRequestV1::SendTextTurn { call_id, text } => {
                CallsRequest::SendTextTurn { call_id, text }
            }
            CallsRequestV1::Watch => return Ok(CallsResponseV1::Accepted),
        };
        self.0.respond(v2_request).await.map(to_v1_response)
    }
}

impl<H: Host> Service for CallsV1Service<H> {
    type Family = CallsV1;

    async fn handle(&self, request: CallsRequestV1, events: EventSink<CallsV1>) -> CallsResponseV1 {
        if matches!(request, CallsRequestV1::Watch) {
            spawn_watch_events(&self.0.0, events, false);
            return CallsResponseV1::Accepted;
        }
        self.respond(request)
            .await
            .unwrap_or_else(CallsResponseV1::Error)
    }

    fn authorize(&self, caller: Caller, _request: &CallsRequestV1) -> Result<(), String> {
        match caller {
            Caller::Owner => Ok(()),
            Caller::Session(_) => Err("only the owner may use voice calls".to_owned()),
            Caller::Bot(_) => Err(BOT_TOOLS_ONLY.to_owned()),
        }
    }
}

impl<H: Host> BotsService<H> {
    pub fn calls_v1_service(&self) -> CallsV1Service<H> {
        CallsV1Service::from_bots(self.clone())
    }
}

fn to_v1_response(response: CallsResponse) -> CallsResponseV1 {
    match response {
        CallsResponse::VoiceSettings(settings) => {
            CallsResponseV1::VoiceSettings(to_v1_settings(settings))
        }
        CallsResponse::Voices(voices) => CallsResponseV1::Voices(voices),
        CallsResponse::Audio(clip) => CallsResponseV1::Audio(clip),
        CallsResponse::ActiveCall(call) => CallsResponseV1::ActiveCall(call),
        CallsResponse::CallStarted {
            call,
            opening_audio,
        } => CallsResponseV1::CallStarted {
            call,
            opening_audio,
        },
        CallsResponse::CallAnswered {
            call,
            opening_audio,
        } => CallsResponseV1::CallAnswered {
            call,
            opening_audio,
        },
        CallsResponse::CallEnded(call) => CallsResponseV1::CallEnded(call),
        CallsResponse::TurnReply(reply) => CallsResponseV1::TurnReply(reply),
        CallsResponse::Accepted => CallsResponseV1::Accepted,
        CallsResponse::Error(err) => CallsResponseV1::Error(err),
    }
}

fn to_v1_provider(provider: VoiceProvider) -> VoiceProviderV1 {
    match provider {
        VoiceProvider::FishAudio => VoiceProviderV1::FishAudio,
        VoiceProvider::ElevenLabs => VoiceProviderV1::ElevenLabs,
        VoiceProvider::Mistral => VoiceProviderV1::FishAudio,
    }
}

fn to_v1_settings(settings: VoiceSettings) -> VoiceSettingsV1 {
    VoiceSettingsV1 {
        enabled: settings.enabled,
        tts_provider: to_v1_provider(settings.tts_provider),
        stt_provider: settings.stt_provider,
        fish_voice_id: settings.fish_voice_id,
        fish_model: settings.fish_model,
        elevenlabs_voice_id: settings.elevenlabs_voice_id,
        elevenlabs_model: settings.elevenlabs_model,
        quiet_hours_enabled: settings.quiet_hours_enabled,
        quiet_hours_start: settings.quiet_hours_start,
        quiet_hours_end: settings.quiet_hours_end,
        max_call_duration_secs: settings.max_call_duration_secs,
        default_cooldown_secs: settings.default_cooldown_secs,
        has_fish_api_key: settings.has_fish_api_key,
        has_elevenlabs_api_key: settings.has_elevenlabs_api_key,
        has_openai_api_key: settings.has_openai_api_key,
        has_mistral_api_key: settings.has_mistral_api_key,
    }
}

fn merge_v1_update(update: VoiceSettingsUpdateV1, existing: &VoiceSettings) -> VoiceSettingsUpdate {
    let tts_provider = if existing.tts_provider == VoiceProvider::Mistral
        && update.tts_provider == VoiceProviderV1::FishAudio
    {
        VoiceProvider::Mistral
    } else {
        update.tts_provider.into()
    };
    VoiceSettingsUpdate {
        enabled: update.enabled,
        tts_provider,
        stt_provider: update.stt_provider,
        fish_voice_id: update.fish_voice_id,
        fish_model: update.fish_model,
        elevenlabs_voice_id: update.elevenlabs_voice_id,
        elevenlabs_model: update.elevenlabs_model,
        mistral_voice_id: existing.mistral_voice_id.clone(),
        mistral_model: existing.mistral_model.clone(),
        quiet_hours_enabled: update.quiet_hours_enabled,
        quiet_hours_start: update.quiet_hours_start,
        quiet_hours_end: update.quiet_hours_end,
        max_call_duration_secs: update.max_call_duration_secs,
        default_cooldown_secs: update.default_cooldown_secs,
        fish_api_key: update.fish_api_key,
        elevenlabs_api_key: update.elevenlabs_api_key,
        openai_api_key: update.openai_api_key,
        mistral_api_key: update.mistral_api_key,
    }
}
