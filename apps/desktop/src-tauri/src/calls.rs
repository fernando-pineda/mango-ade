use std::sync::Arc;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use mango_client::ClientError;
use mango_protocol::bots::{Avatar, BotId};
use mango_protocol::calls::{
    AudioClip, CallDirection, CallEndReason, CallEvent, CallSnapshot, CallSpeaker, CallState,
    CallTurn, CallTurnReply, Calls, CallsError, CallsRequest, CallsResponse, SttProvider,
    VoiceOption, VoiceProvider, VoiceSettings, VoiceSettingsUpdate,
};
use mango_protocol::{FamilyId, FamilyVersionMismatch, RequestError};
use serde::{Deserialize, Serialize};
use tokio::sync::watch as sync_watch;
use tokio::task::JoinHandle;

use crate::config::PlaceId;
use crate::place::{Backoff, CommandError, Connector, wait_retry};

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
}

impl VoiceSettingsDto {
    fn from_protocol(settings: VoiceSettings) -> Self {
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
        }
    }

    fn unsupported() -> Self {
        let mut dto = Self::from_protocol(VoiceSettings::default());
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
#[serde(rename_all = "camelCase")]
pub struct CallEventDto {
    pub place: PlaceId,
    pub call: CallSnapshotDto,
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

enum CallReply {
    Response(Box<CallsResponse>),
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
    match client.request::<Calls>(request).await {
        Ok(CallsResponse::Error(error)) => Err(describe_error(error)),
        Ok(response) => Ok(CallReply::Response(Box::new(response))),
        Err(ClientError::Failure(RequestError::UnsupportedFamily(FamilyId::CALLS))) => {
            Ok(CallReply::Unsupported)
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
        CallReply::Response(response) => match *response {
            CallsResponse::VoiceSettings(settings) => Ok(VoiceSettingsDto::from_protocol(settings)),
            _ => Err(CommandError::Unexpected),
        },
        CallReply::Unsupported | CallReply::VersionMismatch(_) => {
            Ok(VoiceSettingsDto::unsupported())
        }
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
        CallReply::Response(response) => match *response {
            CallsResponse::VoiceSettings(settings) => Ok(VoiceSettingsDto::from_protocol(settings)),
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
        CallReply::Response(response) => match *response {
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
        CallReply::Response(response) => match *response {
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
        CallReply::Response(response) => match *response {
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
        CallReply::Response(response) => match *response {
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
        CallReply::Response(response) => match *response {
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
        CallReply::Response(response) => match *response {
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
        CallReply::Response(response) => match *response {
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
        CallReply::Response(response) => match *response {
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
        CallReply::Response(response) => match *response {
            CallsResponse::TurnReply(reply) => Ok(reply.into()),
            _ => Err(CommandError::Unexpected),
        },
        CallReply::Unsupported => Err(CommandError::Refused(UNSUPPORTED_CALLS_MSG.to_owned())),
        CallReply::VersionMismatch(mismatch) => Err(version_mismatch_error(mismatch)),
    }
}

pub fn watch_calls(
    place: PlaceId,
    connector: Connector,
    publish: PublishCallEvent,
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
            let mut stream = match client.request_stream::<Calls>(CallsRequest::Watch).await {
                Ok((CallsResponse::Accepted, events)) => {
                    backoff.reset();
                    events
                }
                _ => {
                    if !wait_retry(&mut backoff, &mut foreground).await {
                        return;
                    }
                    continue;
                }
            };
            while let Some(item) = stream.next().await {
                let Ok(CallEvent::Updated(snapshot)) = item else {
                    break;
                };
                publish(&CallEventDto {
                    place,
                    call: CallSnapshotDto::from_protocol(place, snapshot),
                });
            }
            if !wait_retry(&mut backoff, &mut foreground).await {
                return;
            }
        }
    })
}
