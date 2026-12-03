use std::sync::Arc;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use mango_client::{ClientError, Events};
use mango_protocol::bots::{Avatar, BotId};
use mango_protocol::calls::{
    AudioClip, CallDirection, CallEndReason, CallEvent, CallSnapshot, CallSpeaker, CallState,
    CallTurn, CallTurnReply, Calls, CallsError, CallsRequest, CallsResponse, SttProvider,
    VoiceOption, VoiceProvider, VoiceSettings, VoiceSettingsUpdate,
};
use mango_protocol::calls_v1::{
    CallsRequestV1, CallsResponseV1, CallsV1, VoiceProviderV1, VoiceSettingsUpdateV1,
    VoiceSettingsV1,
};
use mango_protocol::{Family, FamilyId, FamilyVersionMismatch, RequestError};
use serde::{Deserialize, Serialize};
use tokio::sync::watch as sync_watch;
use tokio::task::JoinHandle;

use crate::config::PlaceId;
use crate::place::{
    Backoff, CommandError, Connector, ProtocolWarningDto, ReportProtocolWarning, protocol_warning,
    wait_retry,
};

pub type PublishCallEvent = Arc<dyn Fn(&CallEventDto) + Send + Sync>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum VoiceProviderDto {
    FishAudio,
    ElevenLabs,
    Mistral,
}

impl From<VoiceProvider> for VoiceProviderDto {
    fn from(value: VoiceProvider) -> Self {
        match value {
            VoiceProvider::FishAudio => Self::FishAudio,
            VoiceProvider::ElevenLabs => Self::ElevenLabs,
            VoiceProvider::Mistral => Self::Mistral,
        }
    }
}

impl From<VoiceProviderDto> for VoiceProvider {
    fn from(value: VoiceProviderDto) -> Self {
        match value {
            VoiceProviderDto::FishAudio => Self::FishAudio,
            VoiceProviderDto::ElevenLabs => Self::ElevenLabs,
            VoiceProviderDto::Mistral => Self::Mistral,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SttProviderDto {
    Auto,
    FishAudio,
    ElevenLabs,
    OpenAi,
    Mistral,
}

impl From<SttProvider> for SttProviderDto {
    fn from(value: SttProvider) -> Self {
        match value {
            SttProvider::Auto => Self::Auto,
            SttProvider::FishAudio => Self::FishAudio,
            SttProvider::ElevenLabs => Self::ElevenLabs,
            SttProvider::OpenAi => Self::OpenAi,
            SttProvider::Mistral => Self::Mistral,
        }
    }
}

impl From<SttProviderDto> for SttProvider {
    fn from(value: SttProviderDto) -> Self {
        match value {
            SttProviderDto::Auto => Self::Auto,
            SttProviderDto::FishAudio => Self::FishAudio,
            SttProviderDto::ElevenLabs => Self::ElevenLabs,
            SttProviderDto::OpenAi => Self::OpenAi,
            SttProviderDto::Mistral => Self::Mistral,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceSettingsDto {
    pub supported: bool,
    pub enabled: bool,
    pub tts_provider: VoiceProviderDto,
    pub stt_provider: SttProviderDto,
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
    pub protocol_warning: Option<ProtocolWarningDto>,
}

impl VoiceSettingsDto {
    fn from_protocol(
        settings: VoiceSettings,
        protocol_warning: Option<ProtocolWarningDto>,
    ) -> Self {
        Self {
            supported: true,
            enabled: settings.enabled,
            tts_provider: settings.tts_provider.into(),
            stt_provider: settings.stt_provider.into(),
            fish_voice_id: settings.fish_voice_id,
            fish_model: settings.fish_model,
            elevenlabs_voice_id: settings.elevenlabs_voice_id,
            elevenlabs_model: settings.elevenlabs_model,
            mistral_voice_id: settings.mistral_voice_id,
            mistral_model: settings.mistral_model,
            quiet_hours_enabled: settings.quiet_hours_enabled,
            quiet_hours_start: settings.quiet_hours_start,
            quiet_hours_end: settings.quiet_hours_end,
            max_call_duration_secs: settings.max_call_duration_secs,
            default_cooldown_secs: settings.default_cooldown_secs,
            has_fish_api_key: settings.has_fish_api_key,
            has_elevenlabs_api_key: settings.has_elevenlabs_api_key,
            has_openai_api_key: settings.has_openai_api_key,
            has_mistral_api_key: settings.has_mistral_api_key,
            protocol_warning,
        }
    }

    fn unsupported(protocol_warning: Option<ProtocolWarningDto>) -> Self {
        let mut dto = Self::from_protocol(VoiceSettings::default(), protocol_warning);
        dto.supported = false;
        dto
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceSettingsUpdateInput {
    pub enabled: bool,
    pub tts_provider: VoiceProviderDto,
    pub stt_provider: SttProviderDto,
    pub fish_voice_id: Option<String>,
    pub fish_model: Option<String>,
    pub elevenlabs_voice_id: Option<String>,
    pub elevenlabs_model: Option<String>,
    #[serde(default)]
    pub mistral_voice_id: Option<String>,
    #[serde(default)]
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

impl From<VoiceSettingsUpdateInput> for VoiceSettingsUpdate {
    fn from(input: VoiceSettingsUpdateInput) -> Self {
        Self {
            enabled: input.enabled,
            tts_provider: input.tts_provider.into(),
            stt_provider: input.stt_provider.into(),
            fish_voice_id: input.fish_voice_id,
            fish_model: input.fish_model,
            elevenlabs_voice_id: input.elevenlabs_voice_id,
            elevenlabs_model: input.elevenlabs_model,
            mistral_voice_id: input.mistral_voice_id,
            mistral_model: input.mistral_model,
            quiet_hours_enabled: input.quiet_hours_enabled,
            quiet_hours_start: input.quiet_hours_start,
            quiet_hours_end: input.quiet_hours_end,
            max_call_duration_secs: input.max_call_duration_secs,
            default_cooldown_secs: input.default_cooldown_secs,
            fish_api_key: input.fish_api_key,
            elevenlabs_api_key: input.elevenlabs_api_key,
            openai_api_key: input.openai_api_key,
            mistral_api_key: input.mistral_api_key,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceOptionDto {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
}

impl From<VoiceOption> for VoiceOptionDto {
    fn from(v: VoiceOption) -> Self {
        Self {
            id: v.id,
            name: v.name,
            description: v.description,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum CallDirectionDto {
    OutboundBot,
    InboundUser,
}

impl From<CallDirection> for CallDirectionDto {
    fn from(d: CallDirection) -> Self {
        match d {
            CallDirection::OutboundBot => Self::OutboundBot,
            CallDirection::InboundUser => Self::InboundUser,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum CallStateDto {
    Ringing,
    Active,
    Ended,
}

impl From<CallState> for CallStateDto {
    fn from(s: CallState) -> Self {
        match s {
            CallState::Ringing => Self::Ringing,
            CallState::Active => Self::Active,
            CallState::Ended => Self::Ended,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum CallEndReasonDto {
    Declined,
    Missed,
    EndedByUser,
    EndedByBot,
    Failed,
}

impl From<CallEndReason> for CallEndReasonDto {
    fn from(r: CallEndReason) -> Self {
        match r {
            CallEndReason::Declined => Self::Declined,
            CallEndReason::Missed => Self::Missed,
            CallEndReason::EndedByUser => Self::EndedByUser,
            CallEndReason::EndedByBot => Self::EndedByBot,
            CallEndReason::Failed => Self::Failed,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CallSpeakerDto {
    User,
    Bot,
}

impl From<CallSpeaker> for CallSpeakerDto {
    fn from(s: CallSpeaker) -> Self {
        match s {
            CallSpeaker::User => Self::User,
            CallSpeaker::Bot => Self::Bot,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CallTurnDto {
    pub speaker: CallSpeakerDto,
    pub text: String,
    pub at_ms: u64,
}

impl From<CallTurn> for CallTurnDto {
    fn from(t: CallTurn) -> Self {
        Self {
            speaker: t.speaker.into(),
            text: t.text,
            at_ms: t.at_ms,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CallSnapshotDto {
    pub place: PlaceId,
    pub call_id: String,
    pub bot: u64,
    pub bot_name: String,
    pub bot_avatar: Avatar,
    pub direction: CallDirectionDto,
    pub state: CallStateDto,
    pub end_reason: Option<CallEndReasonDto>,
    pub reason: String,
    pub opening_line: String,
    pub started_at_ms: u64,
    pub answered_at_ms: Option<u64>,
    pub ended_at_ms: Option<u64>,
    pub turns: Vec<CallTurnDto>,
}

impl CallSnapshotDto {
    fn from_protocol(place: PlaceId, snapshot: CallSnapshot) -> Self {
        Self {
            place,
            call_id: snapshot.call_id,
            bot: snapshot.bot.0,
            bot_name: snapshot.bot_name,
            bot_avatar: snapshot.bot_avatar,
            direction: snapshot.direction.into(),
            state: snapshot.state.into(),
            end_reason: snapshot.end_reason.map(Into::into),
            reason: snapshot.reason,
            opening_line: snapshot.opening_line,
            started_at_ms: snapshot.started_at_ms,
            answered_at_ms: snapshot.answered_at_ms,
            ended_at_ms: snapshot.ended_at_ms,
            turns: snapshot.turns.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioClipDto {
    pub mime_type: String,
    pub base64: String,
}

impl From<AudioClip> for AudioClipDto {
    fn from(clip: AudioClip) -> Self {
        Self {
            mime_type: clip.mime_type,
            base64: STANDARD.encode(&clip.data),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CallWithAudioDto {
    pub call: CallSnapshotDto,
    pub opening_audio: Option<AudioClipDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CallTurnReplyDto {
    pub call_id: String,
    pub user_transcript: String,
    pub bot_text: String,
    pub audio: AudioClipDto,
}

impl From<CallTurnReply> for CallTurnReplyDto {
    fn from(reply: CallTurnReply) -> Self {
        Self {
            call_id: reply.call_id,
            user_transcript: reply.user_transcript,
            bot_text: reply.bot_text,
            audio: reply.audio.into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CallEventDto {
    #[serde(rename_all = "camelCase")]
    Updated {
        place: PlaceId,
        call: CallSnapshotDto,
    },
    #[serde(rename_all = "camelCase")]
    SpokenUpdate {
        place: PlaceId,
        call_id: String,
        text: String,
        audio: AudioClipDto,
    },
}

fn describe_error(error: CallsError) -> CommandError {
    let message = match error {
        CallsError::NotConfigured(msg)
        | CallsError::Busy(msg)
        | CallsError::NotFound(msg)
        | CallsError::InvalidState(msg)
        | CallsError::Guardrail(msg)
        | CallsError::Provider(msg)
        | CallsError::Bot(msg)
        | CallsError::Storage(msg) => msg,
    };
    CommandError::Refused(message)
}

const UNSUPPORTED_CALLS_MSG: &str = "this daemon does not support voice calls yet";

fn mistral_requires_update_error() -> CommandError {
    CommandError::Refused(
        "Mistral TTS requires updating this daemon. Fish Audio and ElevenLabs continue to work in v1 compatibility mode."
            .to_owned(),
    )
}

fn can_fallback_v1(mismatch: FamilyVersionMismatch) -> bool {
    mismatch.family == FamilyId::CALLS
        && mismatch.client == Calls::VERSION
        && mismatch.daemon == CallsV1::VERSION
}

fn to_v1_provider(provider: VoiceProvider) -> Result<VoiceProviderV1, CommandError> {
    match provider {
        VoiceProvider::FishAudio => Ok(VoiceProviderV1::FishAudio),
        VoiceProvider::ElevenLabs => Ok(VoiceProviderV1::ElevenLabs),
        VoiceProvider::Mistral => Err(mistral_requires_update_error()),
    }
}

fn to_v1_request(request: &CallsRequest) -> Result<CallsRequestV1, CommandError> {
    Ok(match request {
        CallsRequest::GetVoiceSettings => CallsRequestV1::GetVoiceSettings,
        CallsRequest::SaveVoiceSettings(update) => {
            CallsRequestV1::SaveVoiceSettings(Box::new(VoiceSettingsUpdateV1 {
                enabled: update.enabled,
                tts_provider: to_v1_provider(update.tts_provider)?,
                stt_provider: update.stt_provider,
                fish_voice_id: update.fish_voice_id.clone(),
                fish_model: update.fish_model.clone(),
                elevenlabs_voice_id: update.elevenlabs_voice_id.clone(),
                elevenlabs_model: update.elevenlabs_model.clone(),
                quiet_hours_enabled: update.quiet_hours_enabled,
                quiet_hours_start: update.quiet_hours_start.clone(),
                quiet_hours_end: update.quiet_hours_end.clone(),
                max_call_duration_secs: update.max_call_duration_secs,
                default_cooldown_secs: update.default_cooldown_secs,
                fish_api_key: update.fish_api_key.clone(),
                elevenlabs_api_key: update.elevenlabs_api_key.clone(),
                openai_api_key: update.openai_api_key.clone(),
                mistral_api_key: update.mistral_api_key.clone(),
            }))
        }
        CallsRequest::ListVoices { provider } => CallsRequestV1::ListVoices {
            provider: to_v1_provider(*provider)?,
        },
        CallsRequest::TestVoice {
            provider,
            voice_id,
            model,
            text,
        } => CallsRequestV1::TestVoice {
            provider: to_v1_provider(*provider)?,
            voice_id: voice_id.clone(),
            model: model.clone(),
            text: text.clone(),
        },
        CallsRequest::GetActiveCall => CallsRequestV1::GetActiveCall,
        CallsRequest::StartUserCall { bot } => CallsRequestV1::StartUserCall { bot: *bot },
        CallsRequest::AnswerCall { call_id } => CallsRequestV1::AnswerCall {
            call_id: call_id.clone(),
        },
        CallsRequest::DeclineCall { call_id } => CallsRequestV1::DeclineCall {
            call_id: call_id.clone(),
        },
        CallsRequest::EndCall { call_id } => CallsRequestV1::EndCall {
            call_id: call_id.clone(),
        },
        CallsRequest::SendAudioTurn {
            call_id,
            mime_type,
            audio,
        } => CallsRequestV1::SendAudioTurn {
            call_id: call_id.clone(),
            mime_type: mime_type.clone(),
            audio: audio.clone(),
        },
        CallsRequest::SendTextTurn { call_id, text } => CallsRequestV1::SendTextTurn {
            call_id: call_id.clone(),
            text: text.clone(),
        },
        CallsRequest::Watch => CallsRequestV1::Watch,
    })
}

fn from_v1_settings(settings: VoiceSettingsV1) -> VoiceSettings {
    VoiceSettings {
        enabled: settings.enabled,
        tts_provider: settings.tts_provider.into(),
        stt_provider: settings.stt_provider,
        fish_voice_id: settings.fish_voice_id,
        fish_model: settings.fish_model,
        elevenlabs_voice_id: settings.elevenlabs_voice_id,
        elevenlabs_model: settings.elevenlabs_model,
        mistral_voice_id: None,
        mistral_model: None,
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

fn from_v1_response(response: CallsResponseV1) -> CallsResponse {
    match response {
        CallsResponseV1::VoiceSettings(settings) => {
            CallsResponse::VoiceSettings(from_v1_settings(settings))
        }
        CallsResponseV1::Voices(voices) => CallsResponse::Voices(voices),
        CallsResponseV1::Audio(clip) => CallsResponse::Audio(clip),
        CallsResponseV1::ActiveCall(call) => CallsResponse::ActiveCall(call),
        CallsResponseV1::CallStarted {
            call,
            opening_audio,
        } => CallsResponse::CallStarted {
            call,
            opening_audio,
        },
        CallsResponseV1::CallAnswered {
            call,
            opening_audio,
        } => CallsResponse::CallAnswered {
            call,
            opening_audio,
        },
        CallsResponseV1::CallEnded(call) => CallsResponse::CallEnded(call),
        CallsResponseV1::TurnReply(reply) => CallsResponse::TurnReply(reply),
        CallsResponseV1::Accepted => CallsResponse::Accepted,
        CallsResponseV1::Error(error) => CallsResponse::Error(error),
    }
}

enum CallReply {
    Response {
        response: Box<CallsResponse>,
        warning: Option<ProtocolWarningDto>,
    },
    Unsupported,
    VersionMismatch(FamilyVersionMismatch),
}

fn version_mismatch_error(mismatch: FamilyVersionMismatch) -> CommandError {
    CommandError::Refused(format!(
        "voice calls protocol mismatch (client v{}, daemon v{}); update the {} to continue",
        mismatch.client,
        mismatch.daemon,
        mismatch.side_to_update()
    ))
}

async fn send(connector: &Connector, request: CallsRequest) -> Result<CallReply, CommandError> {
    let mut client = connector.connect().await?;
    match client.request::<Calls>(request.clone()).await {
        Ok(CallsResponse::Error(error)) => Err(describe_error(error)),
        Ok(response) => Ok(CallReply::Response {
            response: Box::new(response),
            warning: None,
        }),
        Err(ClientError::Failure(RequestError::UnsupportedFamily(FamilyId::CALLS))) => {
            Ok(CallReply::Unsupported)
        }
        Err(ClientError::Failure(RequestError::FamilyVersionMismatch(mismatch)))
            if can_fallback_v1(mismatch) =>
        {
            let v1_request = to_v1_request(&request)?;
            let mut v1_client = connector.connect().await?;
            match v1_client.request::<CallsV1>(v1_request).await {
                Ok(CallsResponseV1::Error(error)) => Err(describe_error(error)),
                Ok(response) => Ok(CallReply::Response {
                    response: Box::new(from_v1_response(response)),
                    warning: Some(protocol_warning("calls", mismatch, true)),
                }),
                Err(ClientError::Failure(RequestError::UnsupportedFamily(FamilyId::CALLS))) => {
                    Ok(CallReply::Unsupported)
                }
                Err(ClientError::Failure(RequestError::FamilyVersionMismatch(next)))
                    if next.family == FamilyId::CALLS =>
                {
                    Ok(CallReply::VersionMismatch(next))
                }
                Err(error) => Err(CommandError::from(error)),
            }
        }
        Err(ClientError::Failure(RequestError::FamilyVersionMismatch(mismatch)))
            if mismatch.family == FamilyId::CALLS =>
        {
            Ok(CallReply::VersionMismatch(mismatch))
        }
        Err(error) => Err(CommandError::from(error)),
    }
}

pub async fn get_voice_settings(connector: &Connector) -> Result<VoiceSettingsDto, CommandError> {
    match send(connector, CallsRequest::GetVoiceSettings).await? {
        CallReply::Response { response, warning } => match *response {
            CallsResponse::VoiceSettings(settings) => {
                Ok(VoiceSettingsDto::from_protocol(settings, warning))
            }
            _ => Err(CommandError::Unexpected),
        },
        CallReply::Unsupported => Ok(VoiceSettingsDto::unsupported(None)),
        CallReply::VersionMismatch(mismatch) => Ok(VoiceSettingsDto::unsupported(Some(
            protocol_warning("calls", mismatch, false),
        ))),
    }
}

pub async fn save_voice_settings(
    connector: &Connector,
    update: VoiceSettingsUpdateInput,
) -> Result<VoiceSettingsDto, CommandError> {
    match send(
        connector,
        CallsRequest::SaveVoiceSettings(Box::new(update.into())),
    )
    .await?
    {
        CallReply::Response { response, warning } => match *response {
            CallsResponse::VoiceSettings(settings) => {
                Ok(VoiceSettingsDto::from_protocol(settings, warning))
            }
            _ => Err(CommandError::Unexpected),
        },
        CallReply::Unsupported => Err(CommandError::Refused(UNSUPPORTED_CALLS_MSG.to_owned())),
        CallReply::VersionMismatch(mismatch) => Err(version_mismatch_error(mismatch)),
    }
}

pub async fn list_voices(
    connector: &Connector,
    provider: VoiceProviderDto,
) -> Result<Vec<VoiceOptionDto>, CommandError> {
    match send(
        connector,
        CallsRequest::ListVoices {
            provider: provider.into(),
        },
    )
    .await?
    {
        CallReply::Response { response, .. } => match *response {
            CallsResponse::Voices(voices) => Ok(voices.into_iter().map(Into::into).collect()),
            _ => Err(CommandError::Unexpected),
        },
        CallReply::Unsupported => Ok(Vec::new()),
        CallReply::VersionMismatch(mismatch) => Err(version_mismatch_error(mismatch)),
    }
}

pub async fn test_voice(
    connector: &Connector,
    provider: VoiceProviderDto,
    voice_id: Option<String>,
    model: Option<String>,
    text: Option<String>,
) -> Result<AudioClipDto, CommandError> {
    match send(
        connector,
        CallsRequest::TestVoice {
            provider: provider.into(),
            voice_id,
            model,
            text,
        },
    )
    .await?
    {
        CallReply::Response { response, .. } => match *response {
            CallsResponse::Audio(clip) => Ok(clip.into()),
            _ => Err(CommandError::Unexpected),
        },
        CallReply::Unsupported => Err(CommandError::Refused(UNSUPPORTED_CALLS_MSG.to_owned())),
        CallReply::VersionMismatch(mismatch) => Err(version_mismatch_error(mismatch)),
    }
}

pub async fn get_active_call(
    connector: &Connector,
    place: PlaceId,
) -> Result<Option<CallSnapshotDto>, CommandError> {
    match send(connector, CallsRequest::GetActiveCall).await? {
        CallReply::Response { response, .. } => match *response {
            CallsResponse::ActiveCall(call) => {
                Ok(call.map(|snapshot| CallSnapshotDto::from_protocol(place, snapshot)))
            }
            _ => Err(CommandError::Unexpected),
        },
        CallReply::Unsupported | CallReply::VersionMismatch(_) => Ok(None),
    }
}

pub async fn start_user_call(
    connector: &Connector,
    place: PlaceId,
    bot: u64,
) -> Result<CallWithAudioDto, CommandError> {
    match send(connector, CallsRequest::StartUserCall { bot: BotId(bot) }).await? {
        CallReply::Response { response, .. } => match *response {
            CallsResponse::CallStarted {
                call,
                opening_audio,
            } => Ok(CallWithAudioDto {
                call: CallSnapshotDto::from_protocol(place, call),
                opening_audio: opening_audio.map(Into::into),
            }),
            _ => Err(CommandError::Unexpected),
        },
        CallReply::Unsupported => Err(CommandError::Refused(UNSUPPORTED_CALLS_MSG.to_owned())),
        CallReply::VersionMismatch(mismatch) => Err(version_mismatch_error(mismatch)),
    }
}

pub async fn answer_call(
    connector: &Connector,
    place: PlaceId,
    call_id: String,
) -> Result<CallWithAudioDto, CommandError> {
    match send(connector, CallsRequest::AnswerCall { call_id }).await? {
        CallReply::Response { response, .. } => match *response {
            CallsResponse::CallAnswered {
                call,
                opening_audio,
            } => Ok(CallWithAudioDto {
                call: CallSnapshotDto::from_protocol(place, call),
                opening_audio: opening_audio.map(Into::into),
            }),
            _ => Err(CommandError::Unexpected),
        },
        CallReply::Unsupported => Err(CommandError::Refused(UNSUPPORTED_CALLS_MSG.to_owned())),
        CallReply::VersionMismatch(mismatch) => Err(version_mismatch_error(mismatch)),
    }
}

pub async fn decline_call(
    connector: &Connector,
    place: PlaceId,
    call_id: String,
) -> Result<CallSnapshotDto, CommandError> {
    match send(connector, CallsRequest::DeclineCall { call_id }).await? {
        CallReply::Response { response, .. } => match *response {
            CallsResponse::CallEnded(call) => Ok(CallSnapshotDto::from_protocol(place, call)),
            _ => Err(CommandError::Unexpected),
        },
        CallReply::Unsupported => Err(CommandError::Refused(UNSUPPORTED_CALLS_MSG.to_owned())),
        CallReply::VersionMismatch(mismatch) => Err(version_mismatch_error(mismatch)),
    }
}

pub async fn end_call(
    connector: &Connector,
    place: PlaceId,
    call_id: String,
) -> Result<CallSnapshotDto, CommandError> {
    match send(connector, CallsRequest::EndCall { call_id }).await? {
        CallReply::Response { response, .. } => match *response {
            CallsResponse::CallEnded(call) => Ok(CallSnapshotDto::from_protocol(place, call)),
            _ => Err(CommandError::Unexpected),
        },
        CallReply::Unsupported => Err(CommandError::Refused(UNSUPPORTED_CALLS_MSG.to_owned())),
        CallReply::VersionMismatch(mismatch) => Err(version_mismatch_error(mismatch)),
    }
}

pub async fn send_call_audio_turn(
    connector: &Connector,
    call_id: String,
    mime_type: String,
    audio_base64: String,
) -> Result<CallTurnReplyDto, CommandError> {
    let audio = STANDARD
        .decode(audio_base64.trim())
        .map_err(|error| CommandError::Refused(format!("invalid audio payload: {error}")))?;
    match send(
        connector,
        CallsRequest::SendAudioTurn {
            call_id,
            mime_type,
            audio,
        },
    )
    .await?
    {
        CallReply::Response { response, .. } => match *response {
            CallsResponse::TurnReply(reply) => Ok(reply.into()),
            _ => Err(CommandError::Unexpected),
        },
        CallReply::Unsupported => Err(CommandError::Refused(UNSUPPORTED_CALLS_MSG.to_owned())),
        CallReply::VersionMismatch(mismatch) => Err(version_mismatch_error(mismatch)),
    }
}

pub async fn send_call_text_turn(
    connector: &Connector,
    call_id: String,
    text: String,
) -> Result<CallTurnReplyDto, CommandError> {
    match send(connector, CallsRequest::SendTextTurn { call_id, text }).await? {
        CallReply::Response { response, .. } => match *response {
            CallsResponse::TurnReply(reply) => Ok(reply.into()),
            _ => Err(CommandError::Unexpected),
        },
        CallReply::Unsupported => Err(CommandError::Refused(UNSUPPORTED_CALLS_MSG.to_owned())),
        CallReply::VersionMismatch(mismatch) => Err(version_mismatch_error(mismatch)),
    }
}

async fn forward_call_events<F: Family<Event = CallEvent>>(
    place: PlaceId,
    stream: &mut Events<'_, F>,
    publish: &PublishCallEvent,
) {
    while let Some(item) = stream.next().await {
        let Ok(event) = item else {
            break;
        };
        match event {
            CallEvent::Updated(snapshot) => {
                publish(&CallEventDto::Updated {
                    place: place.clone(),
                    call: CallSnapshotDto::from_protocol(place.clone(), snapshot),
                });
            }
            CallEvent::SpokenUpdate {
                call_id,
                text,
                audio,
            } => {
                publish(&CallEventDto::SpokenUpdate {
                    place: place.clone(),
                    call_id,
                    text,
                    audio: audio.into(),
                });
            }
        }
    }
}

pub fn watch_calls(
    place: PlaceId,
    connector: Connector,
    publish: PublishCallEvent,
    report_warning: ReportProtocolWarning,
    mut foreground: sync_watch::Receiver<bool>,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut backoff = Backoff::default();
        loop {
            if !*foreground.borrow() && foreground.wait_for(|active| *active).await.is_err() {
                return;
            }
            let Ok(mut client) = connector.connect().await else {
                if !wait_retry(&mut backoff, &mut foreground).await {
                    return;
                }
                continue;
            };
            match client.request_stream::<Calls>(CallsRequest::Watch).await {
                Ok((CallsResponse::Accepted, mut stream)) => {
                    backoff.reset();
                    report_warning("calls", None);
                    forward_call_events(place.clone(), &mut stream, &publish).await;
                }
                Err(ClientError::Failure(RequestError::FamilyVersionMismatch(mismatch)))
                    if can_fallback_v1(mismatch) =>
                {
                    let Ok(mut v1_client) = connector.connect().await else {
                        if !wait_retry(&mut backoff, &mut foreground).await {
                            return;
                        }
                        continue;
                    };
                    match v1_client
                        .request_stream::<CallsV1>(CallsRequestV1::Watch)
                        .await
                    {
                        Ok((CallsResponseV1::Accepted, mut stream)) => {
                            backoff.reset();
                            report_warning(
                                "calls",
                                Some(protocol_warning("calls", mismatch, true)),
                            );
                            forward_call_events(place.clone(), &mut stream, &publish).await;
                        }
                        Err(ClientError::Failure(RequestError::FamilyVersionMismatch(next))) => {
                            report_warning("calls", Some(protocol_warning("calls", next, false)));
                        }
                        _ => {}
                    }
                }
                Err(ClientError::Failure(RequestError::FamilyVersionMismatch(mismatch)))
                    if mismatch.family == FamilyId::CALLS =>
                {
                    report_warning("calls", Some(protocol_warning("calls", mismatch, false)));
                }
                Err(ClientError::Failure(RequestError::UnsupportedFamily(FamilyId::CALLS))) => {
                    report_warning("calls", None);
                }
                _ => {}
            }
            if !wait_retry(&mut backoff, &mut foreground).await {
                return;
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use mango_daemon::{DaemonConfig, EventSink, Service, Services, serve_until};
    use mango_protocol::bots::Avatar;
    use mango_protocol::calls::{
        AudioClip, CallDirection, CallSnapshot, CallState, CallsError, DEFAULT_CALL_COOLDOWN_SECS,
        DEFAULT_MAX_CALL_DURATION_SECS, DEFAULT_QUIET_HOURS_END, DEFAULT_QUIET_HOURS_START,
        SttProvider, VoiceOption,
    };
    use mango_protocol::calls_v1::{
        CallsRequestV1, CallsResponseV1, CallsV1, VoiceProviderV1, VoiceSettingsV1,
    };
    use tokio::sync::{Notify, oneshot, watch as sync_watch};

    use super::*;
    use crate::place::Update;
    use crate::test_daemon::NoNetwork;

    fn sample_v1_settings() -> VoiceSettingsV1 {
        VoiceSettingsV1 {
            enabled: true,
            tts_provider: VoiceProviderV1::FishAudio,
            stt_provider: SttProvider::Auto,
            fish_voice_id: Some("fish-v1".to_owned()),
            fish_model: Some("s2.1-pro".to_owned()),
            elevenlabs_voice_id: None,
            elevenlabs_model: Some("eleven_flash_v2_5".to_owned()),
            quiet_hours_enabled: false,
            quiet_hours_start: DEFAULT_QUIET_HOURS_START.to_owned(),
            quiet_hours_end: DEFAULT_QUIET_HOURS_END.to_owned(),
            max_call_duration_secs: DEFAULT_MAX_CALL_DURATION_SECS,
            default_cooldown_secs: DEFAULT_CALL_COOLDOWN_SECS,
            has_fish_api_key: true,
            has_elevenlabs_api_key: false,
            has_openai_api_key: false,
            has_mistral_api_key: false,
        }
    }

    #[derive(Clone)]
    struct V1OnlyCallsService {
        settings: Arc<Mutex<VoiceSettingsV1>>,
    }

    impl Service for V1OnlyCallsService {
        type Family = CallsV1;

        async fn handle(
            &self,
            request: CallsRequestV1,
            _events: EventSink<CallsV1>,
        ) -> CallsResponseV1 {
            match request {
                CallsRequestV1::GetVoiceSettings => {
                    CallsResponseV1::VoiceSettings(self.settings.lock().unwrap().clone())
                }
                CallsRequestV1::SaveVoiceSettings(update) => {
                    let mut guard = self.settings.lock().unwrap();
                    guard.enabled = update.enabled;
                    guard.tts_provider = update.tts_provider;
                    guard.stt_provider = update.stt_provider;
                    guard.fish_voice_id = update.fish_voice_id;
                    guard.fish_model = update.fish_model;
                    guard.elevenlabs_voice_id = update.elevenlabs_voice_id;
                    guard.elevenlabs_model = update.elevenlabs_model;
                    guard.quiet_hours_enabled = update.quiet_hours_enabled;
                    guard.quiet_hours_start = update.quiet_hours_start;
                    guard.quiet_hours_end = update.quiet_hours_end;
                    guard.max_call_duration_secs = update.max_call_duration_secs;
                    guard.default_cooldown_secs = update.default_cooldown_secs;
                    if update.fish_api_key.is_some() {
                        guard.has_fish_api_key = true;
                    }
                    CallsResponseV1::VoiceSettings(guard.clone())
                }
                CallsRequestV1::ListVoices { provider } => {
                    CallsResponseV1::Voices(vec![VoiceOption {
                        id: format!("{provider:?}-v1"),
                        name: "V1 Voice".to_owned(),
                        description: None,
                    }])
                }
                CallsRequestV1::TestVoice { .. } => CallsResponseV1::Audio(AudioClip {
                    mime_type: "audio/mpeg".to_owned(),
                    data: vec![1, 2, 3],
                }),
                CallsRequestV1::GetActiveCall => CallsResponseV1::ActiveCall(None),
                CallsRequestV1::StartUserCall { bot } => CallsResponseV1::CallStarted {
                    call: CallSnapshot {
                        call_id: "call-v1".to_owned(),
                        bot,
                        bot_name: "LegacyBot".to_owned(),
                        bot_avatar: Avatar {
                            shape: "circle".to_owned(),
                            color: "#000000".to_owned(),
                        },
                        direction: CallDirection::InboundUser,
                        state: CallState::Active,
                        end_reason: None,
                        reason: "test".to_owned(),
                        opening_line: "hi".to_owned(),
                        started_at_ms: 1,
                        answered_at_ms: Some(1),
                        ended_at_ms: None,
                        turns: Vec::new(),
                    },
                    opening_audio: None,
                },
                CallsRequestV1::Watch => CallsResponseV1::Accepted,
                _ => CallsResponseV1::Error(CallsError::NotFound("unused".to_owned())),
            }
        }
    }

    fn temp_socket(name: &str) -> PathBuf {
        use std::os::unix::fs::DirBuilderExt;
        let dir = std::env::temp_dir().join(format!(
            "mango-calls-v1-fallback-{name}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&dir)
            .unwrap();
        dir.join("daemon.sock")
    }

    #[tokio::test]
    async fn v2_client_falls_back_to_v1_daemon_and_blocks_only_mistral_tts() {
        let socket = temp_socket("fallback");
        let service = V1OnlyCallsService {
            settings: Arc::new(Mutex::new(sample_v1_settings())),
        };
        let services = Services::new().with(service).unwrap();
        let (shutdown_tx, shutdown_rx) = oneshot::channel();
        let server = tokio::spawn(serve_until(
            DaemonConfig {
                socket: socket.clone(),
                quic_port: None,
            },
            NoNetwork,
            services,
            async {
                let _ = shutdown_rx.await;
            },
        ));
        for _ in 0..50 {
            if socket.exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }

        let connector = Connector::local_for_test(socket.clone());

        let settings = get_voice_settings(&connector).await.unwrap();
        assert!(settings.supported);
        assert!(settings.enabled);
        assert_eq!(settings.tts_provider, VoiceProviderDto::FishAudio);
        assert_eq!(settings.fish_voice_id.as_deref(), Some("fish-v1"));
        let warning = settings
            .protocol_warning
            .expect("expected v1 compatibility warning");
        assert!(warning.compatibility_mode);
        assert_eq!(warning.client, 2);
        assert_eq!(warning.daemon, 1);
        assert_eq!(warning.update, Update::Daemon);

        // Saving with ElevenLabs TTS and Mistral STT works against v1 daemon
        let saved = save_voice_settings(
            &connector,
            VoiceSettingsUpdateInput {
                enabled: true,
                tts_provider: VoiceProviderDto::ElevenLabs,
                stt_provider: SttProviderDto::Mistral,
                fish_voice_id: Some("fish-v1".to_owned()),
                fish_model: Some("s2.1-pro".to_owned()),
                elevenlabs_voice_id: Some("el-v1".to_owned()),
                elevenlabs_model: Some("eleven_flash_v2_5".to_owned()),
                mistral_voice_id: None,
                mistral_model: None,
                quiet_hours_enabled: false,
                quiet_hours_start: "22:00".to_owned(),
                quiet_hours_end: "08:00".to_owned(),
                max_call_duration_secs: 600,
                default_cooldown_secs: 300,
                fish_api_key: None,
                elevenlabs_api_key: None,
                openai_api_key: None,
                mistral_api_key: None,
            },
        )
        .await
        .unwrap();
        assert!(saved.supported);
        assert_eq!(saved.tts_provider, VoiceProviderDto::ElevenLabs);
        assert_eq!(saved.stt_provider, SttProviderDto::Mistral);
        assert_eq!(saved.elevenlabs_voice_id.as_deref(), Some("el-v1"));
        assert!(saved.protocol_warning.is_some());

        // Mistral TTS is rejected cleanly with an update message
        let mistral_err = save_voice_settings(
            &connector,
            VoiceSettingsUpdateInput {
                enabled: true,
                tts_provider: VoiceProviderDto::Mistral,
                stt_provider: SttProviderDto::Auto,
                fish_voice_id: None,
                fish_model: None,
                elevenlabs_voice_id: None,
                elevenlabs_model: None,
                mistral_voice_id: Some("en_paul_neutral".to_owned()),
                mistral_model: Some("voxtral-mini-tts-3".to_owned()),
                quiet_hours_enabled: false,
                quiet_hours_start: "22:00".to_owned(),
                quiet_hours_end: "08:00".to_owned(),
                max_call_duration_secs: 600,
                default_cooldown_secs: 300,
                fish_api_key: None,
                elevenlabs_api_key: None,
                openai_api_key: None,
                mistral_api_key: None,
            },
        )
        .await
        .unwrap_err();
        assert!(mistral_err.to_string().contains("Mistral"), "{mistral_err}");

        let voices = list_voices(&connector, VoiceProviderDto::FishAudio)
            .await
            .unwrap();
        assert_eq!(voices.len(), 1);
        assert_eq!(voices[0].id, "FishAudio-v1");

        let mistral_voices_err = list_voices(&connector, VoiceProviderDto::Mistral)
            .await
            .unwrap_err();
        assert!(
            mistral_voices_err.to_string().contains("Mistral"),
            "{mistral_voices_err}"
        );

        let clip = test_voice(&connector, VoiceProviderDto::FishAudio, None, None, None)
            .await
            .unwrap();
        assert_eq!(clip.mime_type, "audio/mpeg");

        let started = start_user_call(&connector, PlaceId::local(), 7)
            .await
            .unwrap();
        assert_eq!(started.call.call_id, "call-v1");

        let (_fg_tx, fg_rx) = sync_watch::channel(true);
        let reported = Arc::new(Mutex::new(None));
        let notified = Arc::new(Notify::new());
        let reported_clone = reported.clone();
        let notified_clone = notified.clone();
        let watcher = watch_calls(
            PlaceId::local(),
            connector,
            Arc::new(|_| {}),
            Arc::new(move |_family, warning| {
                *reported_clone.lock().unwrap() = warning;
                notified_clone.notify_one();
            }),
            fg_rx,
        );
        tokio::time::timeout(Duration::from_secs(2), notified.notified())
            .await
            .expect("watch_calls should report v1 compatibility warning");
        watcher.abort();
        let watched_warning = reported.lock().unwrap().clone();
        assert!(watched_warning.is_some());
        assert!(watched_warning.unwrap().compatibility_mode);

        let _ = shutdown_tx.send(());
        let _ = server.await;
        let _ = std::fs::remove_dir_all(socket.parent().unwrap());
    }

    #[test]
    fn call_event_dto_serializes_tagged_updated_and_spoken_update() {
        let updated = CallEventDto::Updated {
            place: PlaceId::host(),
            call: CallSnapshotDto::from_protocol(
                PlaceId::host(),
                CallSnapshot {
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
                },
            ),
        };
        let updated_json = serde_json::to_value(&updated).unwrap();
        assert_eq!(updated_json["kind"], "updated");
        assert_eq!(updated_json["place"], "host");
        assert_eq!(updated_json["call"]["callId"], "call-1");

        let spoken = CallEventDto::SpokenUpdate {
            place: PlaceId::host(),
            call_id: "call-1".to_owned(),
            text: "Sure, checking now.".to_owned(),
            audio: AudioClip {
                mime_type: "audio/mpeg".to_owned(),
                data: vec![1, 2, 3],
            }
            .into(),
        };
        let spoken_json = serde_json::to_value(&spoken).unwrap();
        assert_eq!(spoken_json["kind"], "spokenUpdate");
        assert_eq!(spoken_json["place"], "host");
        assert_eq!(spoken_json["callId"], "call-1");
        assert_eq!(spoken_json["text"], "Sure, checking now.");
        assert_eq!(spoken_json["audio"]["mimeType"], "audio/mpeg");
        assert_eq!(spoken_json["audio"]["base64"], "AQID");
    }
}
