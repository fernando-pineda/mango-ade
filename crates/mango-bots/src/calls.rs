use std::collections::HashMap;
use std::fmt::Write as _;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use mango_daemon::{BOT_TOOLS_ONLY, Caller, EventSink, Service, random_hex};
use mango_protocol::bots::{Bot, BotId, ChatMessage, Part, Role};
use mango_protocol::calls::{
    AudioClip, CallDirection, CallEndReason, CallEvent, CallSnapshot, CallSpeaker, CallState,
    CallTurn, CallTurnReply, Calls, CallsError, CallsRequest, CallsResponse,
    DEFAULT_CALL_COOLDOWN_SECS, DEFAULT_MAX_CALL_DURATION_SECS, DEFAULT_QUIET_HOURS_END,
    DEFAULT_QUIET_HOURS_START, SttProvider, VoiceOption, VoiceProvider, VoiceSettings,
    VoiceSettingsUpdate,
};
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;

use crate::service::{BotNotification, BotNotificationKind, BotsService, Host};
use crate::voice::{
    DEFAULT_ELEVENLABS_TTS_MODEL, DEFAULT_FISH_TTS_MODEL, DEFAULT_MISTRAL_TTS_MODEL,
    DEFAULT_TEST_PHRASE, ELEVENLABS_API_KEY_VAULT_ENTRY, FISH_API_KEY_VAULT_ENTRY,
    MISTRAL_API_KEY_VAULT_ENTRY, OPENAI_API_KEY_VAULT_ENTRY, VoiceClient, VoiceEndpoints,
    VoiceSecrets, sanitize_spoken_text,
};

const VOICE_SETTINGS_META_KEY: &str = "voice_settings_v1";
const RING_TIMEOUT: Duration = Duration::from_secs(45);
const DEFAULT_ACK_DELAY: Duration = Duration::from_millis(2500);
const CALL_EVENT_CAPACITY: usize = 64;
const MAX_AUDIO_TURN_BYTES: usize = 10 * 1024 * 1024;
const EXPLICIT_CALL_REQUEST_WINDOW_MS: u64 = 10 * 60 * 1000;
const FALLBACK_ACK_EN: &str = "One moment, let me check that for you right now.";
const FALLBACK_ACK_ES: &str = "Un momento, déjame revisarlo ahora mismo.";

fn default_mistral_tts_model() -> Option<String> {
    Some(DEFAULT_MISTRAL_TTS_MODEL.to_owned())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredVoiceSettings {
    enabled: bool,
    tts_provider: VoiceProvider,
    stt_provider: SttProvider,
    fish_voice_id: Option<String>,
    fish_model: Option<String>,
    elevenlabs_voice_id: Option<String>,
    elevenlabs_model: Option<String>,
    #[serde(default)]
    mistral_voice_id: Option<String>,
    #[serde(default = "default_mistral_tts_model")]
    mistral_model: Option<String>,
    quiet_hours_enabled: bool,
    quiet_hours_start: String,
    quiet_hours_end: String,
    max_call_duration_secs: u32,
    default_cooldown_secs: u32,
}

impl Default for StoredVoiceSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            tts_provider: VoiceProvider::FishAudio,
            stt_provider: SttProvider::Auto,
            fish_voice_id: None,
            fish_model: Some(DEFAULT_FISH_TTS_MODEL.to_owned()),
            elevenlabs_voice_id: None,
            elevenlabs_model: Some(DEFAULT_ELEVENLABS_TTS_MODEL.to_owned()),
            mistral_voice_id: None,
            mistral_model: default_mistral_tts_model(),
            quiet_hours_enabled: false,
            quiet_hours_start: DEFAULT_QUIET_HOURS_START.to_owned(),
            quiet_hours_end: DEFAULT_QUIET_HOURS_END.to_owned(),
            max_call_duration_secs: DEFAULT_MAX_CALL_DURATION_SECS,
            default_cooldown_secs: DEFAULT_CALL_COOLDOWN_SECS,
        }
    }
}

struct ActiveCall {
    snapshot: CallSnapshot,
    opening_audio: Option<AudioClip>,
    persisted: bool,
}

#[derive(Default)]
struct CallRuntime {
    current: Option<ActiveCall>,
    last_bot_call_ms: HashMap<BotId, u64>,
}

#[derive(Default)]
pub(crate) struct AckGate {
    pub(crate) turn_finished: bool,
    pub(crate) published: bool,
    pub(crate) pre_tool_prefix: Option<String>,
}

pub(crate) fn lock_gate(gate: &Mutex<AckGate>) -> MutexGuard<'_, AckGate> {
    gate.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(crate) struct CallsHub {
    voice: VoiceClient,
    runtime: Mutex<CallRuntime>,
    events: broadcast::Sender<CallEvent>,
    ring_timeout: Duration,
    ack_delay: Duration,
}

impl CallsHub {
    pub(crate) fn new() -> Result<Self, String> {
        Self::with_options(VoiceEndpoints::default(), RING_TIMEOUT)
    }

    pub(crate) fn with_options(
        endpoints: VoiceEndpoints,
        ring_timeout: Duration,
    ) -> Result<Self, String> {
        Self::with_full_options(endpoints, ring_timeout, DEFAULT_ACK_DELAY)
    }

    pub(crate) fn with_full_options(
        endpoints: VoiceEndpoints,
        ring_timeout: Duration,
        ack_delay: Duration,
    ) -> Result<Self, String> {
        let voice = VoiceClient::new(endpoints)
            .map_err(|error| format!("voice client init failed: {error:?}"))?;
        let (events, _) = broadcast::channel(CALL_EVENT_CAPACITY);
        Ok(Self {
            voice,
            runtime: Mutex::new(CallRuntime::default()),
            events,
            ring_timeout,
            ack_delay,
        })
    }

    pub(crate) fn ack_delay(&self) -> Duration {
        self.ack_delay
    }

    fn lock(&self) -> MutexGuard<'_, CallRuntime> {
        self.runtime.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn subscribe(&self) -> broadcast::Receiver<CallEvent> {
        self.events.subscribe()
    }

    fn broadcast(&self, snapshot: &CallSnapshot) {
        let _ = self.events.send(CallEvent::Updated(snapshot.clone()));
    }

    fn broadcast_spoken_update(&self, call_id: String, text: String, audio: AudioClip) {
        let _ = self.events.send(CallEvent::SpokenUpdate {
            call_id,
            text,
            audio,
        });
    }
}

#[derive(Clone)]
pub struct CallsService<H>(pub(crate) BotsService<H>);

impl<H: Host> CallsService<H> {
    pub fn from_bots(bots: BotsService<H>) -> Self {
        Self(bots)
    }

    pub(crate) async fn respond(&self, request: CallsRequest) -> Result<CallsResponse, CallsError> {
        match request {
            CallsRequest::GetVoiceSettings => {
                let settings = self.0.voice_settings().await?;
                Ok(CallsResponse::VoiceSettings(settings))
            }
            CallsRequest::SaveVoiceSettings(update) => {
                let settings = self.0.save_voice_settings(*update).await?;
                Ok(CallsResponse::VoiceSettings(settings))
            }
            CallsRequest::ListVoices { provider } => {
                let voices = self.0.list_voices(provider).await?;
                Ok(CallsResponse::Voices(voices))
            }
            CallsRequest::TestVoice {
                provider,
                voice_id,
                model,
                text,
            } => {
                let clip = self.0.test_voice(provider, voice_id, model, text).await?;
                Ok(CallsResponse::Audio(clip))
            }
            CallsRequest::GetActiveCall => Ok(CallsResponse::ActiveCall(self.0.active_call())),
            CallsRequest::StartUserCall { bot } => {
                let (call, opening_audio) = self.0.start_user_call(bot).await?;
                Ok(CallsResponse::CallStarted {
                    call,
                    opening_audio,
                })
            }
            CallsRequest::AnswerCall { call_id } => {
                let (call, opening_audio) = self.0.answer_call(&call_id).await?;
                Ok(CallsResponse::CallAnswered {
                    call,
                    opening_audio,
                })
            }
            CallsRequest::DeclineCall { call_id } => {
                let ended = self.0.end_call(&call_id, CallEndReason::Declined)?;
                Ok(CallsResponse::CallEnded(ended))
            }
            CallsRequest::EndCall { call_id } => {
                let ended = self.0.end_call(&call_id, CallEndReason::EndedByUser)?;
                Ok(CallsResponse::CallEnded(ended))
            }
            CallsRequest::SendAudioTurn {
                call_id,
                mime_type,
                audio,
            } => {
                let reply = self
                    .0
                    .send_call_audio_turn(&call_id, &mime_type, &audio)
                    .await?;
                Ok(CallsResponse::TurnReply(reply))
            }
            CallsRequest::SendTextTurn { call_id, text } => {
                let reply = self.0.send_call_text_turn(&call_id, &text).await?;
                Ok(CallsResponse::TurnReply(reply))
            }
            CallsRequest::Watch => Ok(CallsResponse::Accepted),
        }
    }
}

pub(crate) fn spawn_watch_events<H: Host, F: mango_protocol::Family<Event = CallEvent>>(
    bots: &BotsService<H>,
    events: EventSink<F>,
    include_spoken_updates: bool,
) {
    let mut rx = bots.calls_hub().subscribe();
    let current = bots.active_call();
    tokio::spawn(async move {
        if let Some(snapshot) = current
            && events.send(CallEvent::Updated(snapshot)).await.is_err()
        {
            return;
        }
        loop {
            tokio::select! {
                () = events.closed() => break,
                received = rx.recv() => match received {
                    Ok(event) => {
                        if !include_spoken_updates && matches!(event, CallEvent::SpokenUpdate { .. }) {
                            continue;
                        }
                        if events.send(event).await.is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        }
    });
}

impl<H: Host> Service for CallsService<H> {
    type Family = Calls;

    async fn handle(&self, request: CallsRequest, events: EventSink<Calls>) -> CallsResponse {
        if matches!(request, CallsRequest::Watch) {
            spawn_watch_events(&self.0, events, true);
            return CallsResponse::Accepted;
        }
        self.respond(request)
            .await
            .unwrap_or_else(CallsResponse::Error)
    }

    fn authorize(&self, caller: Caller, _request: &CallsRequest) -> Result<(), String> {
        match caller {
            Caller::Owner => Ok(()),
            Caller::Session(_) => Err("only the owner may use voice calls".to_owned()),
            Caller::Bot(_) => Err(BOT_TOOLS_ONLY.to_owned()),
        }
    }
}

impl<H: Host> BotsService<H> {
    pub fn calls_service(&self) -> CallsService<H> {
        CallsService::from_bots(self.clone())
    }

    fn load_stored_voice_settings(&self) -> Result<StoredVoiceSettings, CallsError> {
        let raw = self
            .bot_store()
            .get_meta(VOICE_SETTINGS_META_KEY)
            .map_err(|error| CallsError::Storage(format!("{error:?}")))?;
        match raw {
            Some(json) => serde_json::from_str(&json)
                .map_err(|error| CallsError::Storage(format!("invalid voice settings: {error}"))),
            None => Ok(StoredVoiceSettings::default()),
        }
    }

    async fn read_secret(&self, entry: &str) -> Option<String> {
        self.bot_host()
            .password(entry)
            .await
            .ok()
            .flatten()
            .map(|v| v.trim().to_owned())
            .filter(|v| !v.is_empty())
    }

    async fn load_voice_secrets(&self) -> VoiceSecrets {
        VoiceSecrets {
            fish_api_key: self.read_secret(FISH_API_KEY_VAULT_ENTRY).await,
            elevenlabs_api_key: self.read_secret(ELEVENLABS_API_KEY_VAULT_ENTRY).await,
            openai_api_key: self.read_secret(OPENAI_API_KEY_VAULT_ENTRY).await,
            mistral_api_key: self.read_secret(MISTRAL_API_KEY_VAULT_ENTRY).await,
        }
    }

    pub async fn voice_settings(&self) -> Result<VoiceSettings, CallsError> {
        let stored = self.load_stored_voice_settings()?;
        let secrets = self.load_voice_secrets().await;
        Ok(to_public_settings(&stored, &secrets))
    }

    pub async fn save_voice_settings(
        &self,
        update: VoiceSettingsUpdate,
    ) -> Result<VoiceSettings, CallsError> {
        validate_hhmm(&update.quiet_hours_start)?;
        validate_hhmm(&update.quiet_hours_end)?;
        let stored = StoredVoiceSettings {
            enabled: update.enabled,
            tts_provider: update.tts_provider,
            stt_provider: update.stt_provider,
            fish_voice_id: clean_opt(update.fish_voice_id),
            fish_model: clean_opt(update.fish_model)
                .or_else(|| Some(DEFAULT_FISH_TTS_MODEL.to_owned())),
            elevenlabs_voice_id: clean_opt(update.elevenlabs_voice_id),
            elevenlabs_model: clean_opt(update.elevenlabs_model)
                .or_else(|| Some(DEFAULT_ELEVENLABS_TTS_MODEL.to_owned())),
            mistral_voice_id: clean_opt(update.mistral_voice_id),
            mistral_model: clean_opt(update.mistral_model).or_else(default_mistral_tts_model),
            quiet_hours_enabled: update.quiet_hours_enabled,
            quiet_hours_start: update.quiet_hours_start.trim().to_owned(),
            quiet_hours_end: update.quiet_hours_end.trim().to_owned(),
            max_call_duration_secs: update.max_call_duration_secs.clamp(30, 3600),
            default_cooldown_secs: update.default_cooldown_secs.min(86_400),
        };
        let encoded = serde_json::to_string(&stored)
            .map_err(|error| CallsError::Storage(error.to_string()))?;
        self.bot_store()
            .set_meta(VOICE_SETTINGS_META_KEY, &encoded)
            .map_err(|error| CallsError::Storage(format!("{error:?}")))?;

        self.maybe_store_voice_secret(
            FISH_API_KEY_VAULT_ENTRY,
            update.fish_api_key,
            "Fish Audio API key for Mango voice calls",
        )
        .await?;
        self.maybe_store_voice_secret(
            ELEVENLABS_API_KEY_VAULT_ENTRY,
            update.elevenlabs_api_key,
            "ElevenLabs API key for Mango voice calls",
        )
        .await?;
        self.maybe_store_voice_secret(
            OPENAI_API_KEY_VAULT_ENTRY,
            update.openai_api_key,
            "OpenAI API key for Mango voice STT",
        )
        .await?;
        self.maybe_store_voice_secret(
            MISTRAL_API_KEY_VAULT_ENTRY,
            update.mistral_api_key,
            "Mistral API key for Mango voice calls",
        )
        .await?;

        self.voice_settings().await
    }

    async fn maybe_store_voice_secret(
        &self,
        entry: &str,
        value: Option<String>,
        note: &str,
    ) -> Result<(), CallsError> {
        let Some(raw) = value else {
            return Ok(());
        };
        let trimmed = raw.trim();
        let secret = (!trimmed.is_empty()).then_some(trimmed);
        self.bot_host()
            .set_password(entry, secret, note)
            .await
            .map_err(CallsError::Storage)
    }

    pub async fn list_voices(
        &self,
        provider: VoiceProvider,
    ) -> Result<Vec<VoiceOption>, CallsError> {
        let secrets = self.load_voice_secrets().await;
        self.calls_hub().voice.list_voices(provider, &secrets).await
    }

    pub async fn test_voice(
        &self,
        provider: VoiceProvider,
        voice_id: Option<String>,
        model: Option<String>,
        text: Option<String>,
    ) -> Result<AudioClip, CallsError> {
        let stored = self.load_stored_voice_settings()?;
        let secrets = self.load_voice_secrets().await;
        let resolved_voice = clean_opt(voice_id).or_else(|| default_voice_id(&stored, provider));
        let resolved_model = clean_opt(model).or_else(|| default_model(&stored, provider));
        let phrase = text
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .unwrap_or(DEFAULT_TEST_PHRASE);
        self.calls_hub()
            .voice
            .synthesize(
                provider,
                resolved_voice.as_deref(),
                resolved_model.as_deref(),
                phrase,
                &secrets,
            )
            .await
    }

    pub fn active_call(&self) -> Option<CallSnapshot> {
        let runtime = self.calls_hub().lock();
        runtime
            .current
            .as_ref()
            .filter(|call| matches!(call.snapshot.state, CallState::Ringing | CallState::Active))
            .map(|call| call.snapshot.clone())
    }

    pub async fn start_bot_call(
        &self,
        bot_id: BotId,
        reason: String,
        opening_line: String,
    ) -> Result<String, String> {
        let bot = self
            .bot_store()
            .bot(bot_id)
            .map_err(|error| format!("unknown bot: {error:?}"))?;
        if !bot.spec.calls_enabled {
            return Err(
                "voice calls are disabled for this bot; send a normal chat message instead"
                    .to_owned(),
            );
        }
        let settings = self
            .voice_settings()
            .await
            .map_err(|error| format!("cannot read voice settings: {error:?}"))?;
        if !settings.enabled {
            return Err(
                "voice calls are disabled in Settings > Voice; send a normal chat message instead"
                    .to_owned(),
            );
        }
        if !has_tts_key(&settings) {
            return Err(
                "the configured voice provider API key is missing in Settings > Voice".to_owned(),
            );
        }

        let recent = self.bot_store().history(bot_id, 6).unwrap_or_default();
        let owner_requested = recent_owner_asked_to_call(&recent, now_ms());

        let now = now_ms();
        let local_minutes = self
            .bot_store()
            .local_minutes_of_day()
            .unwrap_or_else(current_utc_minutes);
        if !owner_requested
            && settings.quiet_hours_enabled
            && is_in_quiet_hours(&settings, local_minutes)
        {
            return Err(format!(
                "quiet hours ({}-{}) are active; send a chat message instead of calling",
                settings.quiet_hours_start, settings.quiet_hours_end
            ));
        }

        let cooldown_secs = bot
            .spec
            .call_cooldown_secs
            .unwrap_or(settings.default_cooldown_secs);

        let clean_reason = collapse_line(&reason, 180);
        let clean_opening = sanitize_spoken_text(&opening_line);
        if clean_opening.is_empty() {
            return Err("opening_line must contain speakable text".to_owned());
        }

        let call_id = format!("call-{}", random_hex::<8>().map_err(|e| e.to_string())?);
        let snapshot = CallSnapshot {
            call_id: call_id.clone(),
            bot: bot.id,
            bot_name: bot.spec.name.clone(),
            bot_avatar: bot.spec.avatar.clone(),
            direction: CallDirection::OutboundBot,
            state: CallState::Ringing,
            end_reason: None,
            reason: if clean_reason.is_empty() {
                "Incoming call".to_owned()
            } else {
                clean_reason.clone()
            },
            opening_line: clean_opening.clone(),
            started_at_ms: now,
            answered_at_ms: None,
            ended_at_ms: None,
            turns: vec![CallTurn {
                speaker: CallSpeaker::Bot,
                text: clean_opening.clone(),
                at_ms: now,
            }],
        };

        {
            let mut runtime = self.calls_hub().lock();
            if let Some(existing) = runtime.current.as_ref()
                && matches!(
                    existing.snapshot.state,
                    CallState::Ringing | CallState::Active
                )
            {
                return Err(format!(
                    "another call ({}) is already in progress",
                    existing.snapshot.bot_name
                ));
            }
            if !owner_requested
                && cooldown_secs > 0
                && let Some(&last_ms) = runtime.last_bot_call_ms.get(&bot.id)
            {
                let elapsed_ms = now.saturating_sub(last_ms);
                let required_ms = u64::from(cooldown_secs) * 1000;
                if elapsed_ms < required_ms {
                    let wait_secs = (required_ms - elapsed_ms).div_ceil(1000);
                    return Err(format!(
                        "call cooldown active for this bot ({wait_secs}s remaining); send a chat message instead"
                    ));
                }
            }
            runtime.last_bot_call_ms.insert(bot.id, now);
            runtime.current = Some(ActiveCall {
                snapshot: snapshot.clone(),
                opening_audio: None,
                persisted: false,
            });
        }

        self.calls_hub().broadcast(&snapshot);
        self.bot_host().notify_bot(BotNotification {
            bot: bot.id,
            bot_name: bot.spec.name.clone(),
            kind: BotNotificationKind::IncomingCall {
                call_id: call_id.clone(),
                reason: snapshot.reason.clone(),
            },
        });

        let this = self.clone();
        let ring_id = call_id.clone();
        let ring_timeout = self.calls_hub().ring_timeout;
        tokio::spawn(async move {
            tokio::time::sleep(ring_timeout).await;
            let _ = this.expire_ringing_call(&ring_id);
        });

        Ok(format!(
            "ringing the owner (call_id: {call_id}). Stop speaking in chat while the call rings."
        ))
    }

    pub async fn start_user_call(
        &self,
        bot_id: BotId,
    ) -> Result<(CallSnapshot, Option<AudioClip>), CallsError> {
        let bot = self
            .bot_store()
            .bot(bot_id)
            .map_err(|error| CallsError::Bot(format!("{error:?}")))?;
        let settings = self.voice_settings().await?;
        if !settings.enabled {
            return Err(CallsError::NotConfigured(
                "enable voice calls in Settings > Voice first".to_owned(),
            ));
        }
        if !has_tts_key(&settings) {
            return Err(CallsError::NotConfigured(
                "configure a voice provider API key in Settings > Voice first".to_owned(),
            ));
        }
        let call_id = format!(
            "call-{}",
            random_hex::<8>().map_err(|e| CallsError::Storage(e.to_string()))?
        );
        let now = now_ms();

        {
            let mut runtime = self.calls_hub().lock();
            if let Some(existing) = runtime.current.as_ref()
                && matches!(
                    existing.snapshot.state,
                    CallState::Ringing | CallState::Active
                )
            {
                return Err(CallsError::Busy(format!(
                    "another call with {} is already active",
                    existing.snapshot.bot_name
                )));
            }
            let initial = CallSnapshot {
                call_id: call_id.clone(),
                bot: bot.id,
                bot_name: bot.spec.name.clone(),
                bot_avatar: bot.spec.avatar.clone(),
                direction: CallDirection::InboundUser,
                state: CallState::Active,
                end_reason: None,
                reason: "Voice call".to_owned(),
                opening_line: String::new(),
                started_at_ms: now,
                answered_at_ms: Some(now),
                ended_at_ms: None,
                turns: Vec::new(),
            };
            runtime.current = Some(ActiveCall {
                snapshot: initial.clone(),
                opening_audio: None,
                persisted: false,
            });
            self.calls_hub().broadcast(&initial);
        }

        let max_duration = Duration::from_secs(u64::from(settings.max_call_duration_secs));
        self.spawn_duration_guard(call_id.clone(), max_duration);

        let greeting = match self.run_voice_call_turn(&bot, "", true, None).await {
            Ok(reply) => {
                let clean = sanitize_spoken_text(&reply);
                if clean.is_empty() {
                    format!("Hey, {} here. What's up?", bot.spec.name)
                } else {
                    clean
                }
            }
            Err(_) => format!("Hey, {} here. How can I help?", bot.spec.name),
        };
        let audio = self.synthesize_for_bot(&bot, &greeting).await.ok();
        let snapshot = {
            let mut runtime = self.calls_hub().lock();
            let Some(active) = runtime.current.as_mut() else {
                return Err(CallsError::NotFound("call ended".to_owned()));
            };
            if active.snapshot.call_id != call_id {
                return Err(CallsError::NotFound("call superseded".to_owned()));
            }
            active.snapshot.opening_line = greeting.clone();
            active.snapshot.turns.push(CallTurn {
                speaker: CallSpeaker::Bot,
                text: greeting,
                at_ms: now_ms(),
            });
            active.opening_audio = audio.clone();
            active.snapshot.clone()
        };
        self.calls_hub().broadcast(&snapshot);
        Ok((snapshot, audio))
    }

    pub async fn answer_call(
        &self,
        call_id: &str,
    ) -> Result<(CallSnapshot, Option<AudioClip>), CallsError> {
        let settings = self.voice_settings().await?;
        let (bot_id, opening_line, cached_audio) = {
            let mut runtime = self.calls_hub().lock();
            let active = runtime
                .current
                .as_mut()
                .filter(|call| call.snapshot.call_id == call_id)
                .ok_or_else(|| CallsError::NotFound(format!("call {call_id} not found")))?;
            if active.snapshot.state == CallState::Ended {
                return Err(CallsError::InvalidState("call already ended".to_owned()));
            }
            if active.snapshot.state == CallState::Ringing {
                active.snapshot.state = CallState::Active;
                active.snapshot.answered_at_ms = Some(now_ms());
                self.calls_hub().broadcast(&active.snapshot);
            }
            (
                active.snapshot.bot,
                active.snapshot.opening_line.clone(),
                active.opening_audio.clone(),
            )
        };

        let max_duration = Duration::from_secs(u64::from(settings.max_call_duration_secs));
        self.spawn_duration_guard(call_id.to_owned(), max_duration);

        let audio = match cached_audio {
            Some(clip) => Some(clip),
            None if !opening_line.trim().is_empty() => {
                let bot = self
                    .bot_store()
                    .bot(bot_id)
                    .map_err(|error| CallsError::Bot(format!("{error:?}")))?;
                let clip = self.synthesize_for_bot(&bot, &opening_line).await?;
                let mut runtime = self.calls_hub().lock();
                if let Some(active) = runtime
                    .current
                    .as_mut()
                    .filter(|call| call.snapshot.call_id == call_id)
                {
                    active.opening_audio = Some(clip.clone());
                }
                Some(clip)
            }
            None => None,
        };

        let snapshot = {
            let runtime = self.calls_hub().lock();
            runtime
                .current
                .as_ref()
                .filter(|call| call.snapshot.call_id == call_id)
                .map(|call| call.snapshot.clone())
                .ok_or_else(|| CallsError::NotFound(format!("call {call_id} not found")))?
        };
        Ok((snapshot, audio))
    }

    pub fn end_call(
        &self,
        call_id: &str,
        reason: CallEndReason,
    ) -> Result<CallSnapshot, CallsError> {
        let (snapshot, should_persist) = {
            let mut runtime = self.calls_hub().lock();
            let active = runtime
                .current
                .as_mut()
                .filter(|call| call.snapshot.call_id == call_id)
                .ok_or_else(|| CallsError::NotFound(format!("call {call_id} not found")))?;
            if active.snapshot.state != CallState::Ended {
                active.snapshot.state = CallState::Ended;
                active.snapshot.end_reason = Some(reason);
                active.snapshot.ended_at_ms = Some(now_ms());
            }
            let should_persist = !active.persisted;
            active.persisted = true;
            (active.snapshot.clone(), should_persist)
        };
        self.calls_hub().broadcast(&snapshot);
        if should_persist {
            self.persist_call_record(&snapshot);
        }
        Ok(snapshot)
    }

    fn expire_ringing_call(&self, call_id: &str) -> Result<(), CallsError> {
        let should_end = {
            let runtime = self.calls_hub().lock();
            runtime.current.as_ref().is_some_and(|call| {
                call.snapshot.call_id == call_id && call.snapshot.state == CallState::Ringing
            })
        };
        if should_end {
            let _ = self.end_call(call_id, CallEndReason::Missed);
        }
        Ok(())
    }

    fn spawn_duration_guard(&self, call_id: String, max_duration: Duration) {
        let this = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(max_duration).await;
            let still_active = {
                let runtime = this.calls_hub().lock();
                runtime.current.as_ref().is_some_and(|call| {
                    call.snapshot.call_id == call_id && call.snapshot.state == CallState::Active
                })
            };
            if still_active {
                let _ = this.end_call(&call_id, CallEndReason::EndedByBot);
            }
        });
    }

    pub async fn send_call_audio_turn(
        &self,
        call_id: &str,
        mime_type: &str,
        audio: &[u8],
    ) -> Result<CallTurnReply, CallsError> {
        if audio.len() > MAX_AUDIO_TURN_BYTES {
            return Err(CallsError::Provider(
                "audio clip exceeds the 10 MiB limit".to_owned(),
            ));
        }
        self.ensure_call_active(call_id)?;
        let settings = self.voice_settings().await?;
        let secrets = self.load_voice_secrets().await;
        let transcript = self
            .calls_hub()
            .voice
            .transcribe(&settings, audio, mime_type, &secrets)
            .await?;
        self.send_call_text_turn(call_id, &transcript).await
    }

    pub async fn send_call_text_turn(
        &self,
        call_id: &str,
        user_text: &str,
    ) -> Result<CallTurnReply, CallsError> {
        let user_text = user_text.trim().to_owned();
        if user_text.is_empty() {
            return Err(CallsError::InvalidState("empty spoken message".to_owned()));
        }
        let bot_id = self.ensure_call_active(call_id)?;
        let bot = self
            .bot_store()
            .bot(bot_id)
            .map_err(|error| CallsError::Bot(format!("{error:?}")))?;

        {
            let mut runtime = self.calls_hub().lock();
            let active = runtime
                .current
                .as_mut()
                .filter(|call| {
                    call.snapshot.call_id == call_id && call.snapshot.state == CallState::Active
                })
                .ok_or_else(|| CallsError::InvalidState("call is no longer active".to_owned()))?;
            active.snapshot.turns.push(CallTurn {
                speaker: CallSpeaker::User,
                text: user_text.clone(),
                at_ms: now_ms(),
            });
            self.calls_hub().broadcast(&active.snapshot);
        }

        let raw_reply = self
            .run_voice_call_turn(&bot, &user_text, false, Some(call_id))
            .await
            .map_err(CallsError::Bot)?;
        let bot_text = sanitize_spoken_text(&raw_reply);
        let spoken = if bot_text.is_empty() {
            "Got it. Anything else you need?".to_owned()
        } else {
            bot_text
        };
        let audio = self.synthesize_for_bot(&bot, &spoken).await?;

        {
            let mut runtime = self.calls_hub().lock();
            if let Some(active) = runtime
                .current
                .as_mut()
                .filter(|call| call.snapshot.call_id == call_id)
            {
                active.snapshot.turns.push(CallTurn {
                    speaker: CallSpeaker::Bot,
                    text: spoken.clone(),
                    at_ms: now_ms(),
                });
                self.calls_hub().broadcast(&active.snapshot);
            }
        }

        Ok(CallTurnReply {
            call_id: call_id.to_owned(),
            user_transcript: user_text,
            bot_text: spoken,
            audio,
        })
    }

    pub(crate) async fn publish_call_spoken_ack(
        &self,
        call_id: &str,
        bot: &Bot,
        text: String,
        pre_tool_prefix: Option<String>,
        gate: Arc<Mutex<AckGate>>,
    ) {
        if lock_gate(&gate).turn_finished || !self.is_call_active(call_id) {
            return;
        }
        let clean = sanitize_spoken_text(&text);
        if clean.is_empty() {
            return;
        }
        let Ok(audio) = self.synthesize_for_bot(bot, &clean).await else {
            return;
        };
        let snapshot = {
            let mut gate_guard = lock_gate(&gate);
            if gate_guard.turn_finished {
                return;
            }
            let mut runtime = self.calls_hub().lock();
            let Some(active) = runtime.current.as_mut().filter(|call| {
                call.snapshot.call_id == call_id && call.snapshot.state == CallState::Active
            }) else {
                return;
            };
            active.snapshot.turns.push(CallTurn {
                speaker: CallSpeaker::Bot,
                text: clean.clone(),
                at_ms: now_ms(),
            });
            gate_guard.published = true;
            gate_guard.pre_tool_prefix = pre_tool_prefix;
            active.snapshot.clone()
        };
        self.calls_hub().broadcast(&snapshot);
        self.calls_hub()
            .broadcast_spoken_update(call_id.to_owned(), clean, audio);
    }

    fn is_call_active(&self, call_id: &str) -> bool {
        let runtime = self.calls_hub().lock();
        runtime.current.as_ref().is_some_and(|call| {
            call.snapshot.call_id == call_id && call.snapshot.state == CallState::Active
        })
    }

    fn ensure_call_active(&self, call_id: &str) -> Result<BotId, CallsError> {
        let runtime = self.calls_hub().lock();
        let active = runtime
            .current
            .as_ref()
            .filter(|call| call.snapshot.call_id == call_id)
            .ok_or_else(|| CallsError::NotFound(format!("call {call_id} not found")))?;
        if active.snapshot.state != CallState::Active {
            return Err(CallsError::InvalidState(
                "call must be active before sending audio".to_owned(),
            ));
        }
        Ok(active.snapshot.bot)
    }

    async fn synthesize_for_bot(&self, bot: &Bot, text: &str) -> Result<AudioClip, CallsError> {
        let stored = self.load_stored_voice_settings()?;
        let secrets = self.load_voice_secrets().await;
        let voice_id = bot
            .spec
            .voice_id
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_owned)
            .or_else(|| default_voice_id(&stored, stored.tts_provider));
        let model = default_model(&stored, stored.tts_provider);
        self.calls_hub()
            .voice
            .synthesize(
                stored.tts_provider,
                voice_id.as_deref(),
                model.as_deref(),
                text,
                &secrets,
            )
            .await
    }

    fn persist_call_record(&self, snapshot: &CallSnapshot) {
        let duration_secs = match (snapshot.answered_at_ms, snapshot.ended_at_ms) {
            (Some(start), Some(end)) => end.saturating_sub(start) / 1000,
            _ => 0,
        };
        let outcome = match snapshot.end_reason {
            Some(CallEndReason::Declined) => "declined",
            Some(CallEndReason::Missed) => "missed",
            Some(CallEndReason::EndedByUser) => "ended",
            Some(CallEndReason::EndedByBot) => "ended by bot",
            Some(CallEndReason::Failed) => "failed",
            None => "completed",
        };
        let direction = match snapshot.direction {
            CallDirection::OutboundBot => "Outgoing bot call",
            CallDirection::InboundUser => "Voice call",
        };
        let mut summary = format!(
            "{direction} ({outcome}, {}s) - {}",
            duration_secs, snapshot.reason
        );
        if !snapshot.turns.is_empty() {
            summary.push_str("\n\nTranscript:");
            for turn in &snapshot.turns {
                let speaker = match turn.speaker {
                    CallSpeaker::User => "Owner",
                    CallSpeaker::Bot => &snapshot.bot_name,
                };
                let _ = write!(summary, "\n- {speaker}: {}", turn.text);
            }
        }
        let message = ChatMessage {
            role: Role::Bot,
            parts: vec![Part::Text(summary)],
            sent_at_ms: snapshot.ended_at_ms.unwrap_or_else(now_ms),
        };
        if let Err(error) = self.bot_store().add_message(snapshot.bot, &message) {
            eprintln!(
                "bots cannot persist call transcript for bot {}: {error:?}",
                snapshot.bot.0
            );
            return;
        }
        self.broadcast_bot_report(snapshot.bot, message);
    }
}

fn to_public_settings(stored: &StoredVoiceSettings, secrets: &VoiceSecrets) -> VoiceSettings {
    VoiceSettings {
        enabled: stored.enabled,
        tts_provider: stored.tts_provider,
        stt_provider: stored.stt_provider,
        fish_voice_id: stored.fish_voice_id.clone(),
        fish_model: stored.fish_model.clone(),
        elevenlabs_voice_id: stored.elevenlabs_voice_id.clone(),
        elevenlabs_model: stored.elevenlabs_model.clone(),
        mistral_voice_id: stored.mistral_voice_id.clone(),
        mistral_model: stored.mistral_model.clone(),
        quiet_hours_enabled: stored.quiet_hours_enabled,
        quiet_hours_start: stored.quiet_hours_start.clone(),
        quiet_hours_end: stored.quiet_hours_end.clone(),
        max_call_duration_secs: stored.max_call_duration_secs,
        default_cooldown_secs: stored.default_cooldown_secs,
        has_fish_api_key: secrets.fish_api_key.is_some(),
        has_elevenlabs_api_key: secrets.elevenlabs_api_key.is_some(),
        has_openai_api_key: secrets.openai_api_key.is_some(),
        has_mistral_api_key: secrets.mistral_api_key.is_some(),
    }
}

fn has_tts_key(settings: &VoiceSettings) -> bool {
    match settings.tts_provider {
        VoiceProvider::FishAudio => settings.has_fish_api_key,
        VoiceProvider::ElevenLabs => settings.has_elevenlabs_api_key,
        VoiceProvider::Mistral => settings.has_mistral_api_key,
    }
}

fn default_voice_id(stored: &StoredVoiceSettings, provider: VoiceProvider) -> Option<String> {
    match provider {
        VoiceProvider::FishAudio => stored.fish_voice_id.clone(),
        VoiceProvider::ElevenLabs => stored.elevenlabs_voice_id.clone(),
        VoiceProvider::Mistral => stored.mistral_voice_id.clone(),
    }
}

fn default_model(stored: &StoredVoiceSettings, provider: VoiceProvider) -> Option<String> {
    match provider {
        VoiceProvider::FishAudio => stored.fish_model.clone(),
        VoiceProvider::ElevenLabs => stored.elevenlabs_model.clone(),
        VoiceProvider::Mistral => stored.mistral_model.clone(),
    }
}

fn clean_opt(value: Option<String>) -> Option<String> {
    value.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty())
}

fn collapse_line(input: &str, max_chars: usize) -> String {
    let collapsed = input.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = collapsed.chars();
    let out: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{out}...")
    } else {
        out
    }
}

fn validate_hhmm(value: &str) -> Result<(), CallsError> {
    parse_hhmm(value)
        .ok_or_else(|| CallsError::InvalidState(format!("invalid HH:MM time value: {value}")))?;
    Ok(())
}

fn parse_hhmm(value: &str) -> Option<u32> {
    let (h, m) = value.trim().split_once(':')?;
    let hour: u32 = h.parse().ok()?;
    let minute: u32 = m.parse().ok()?;
    if hour > 23 || minute > 59 {
        return None;
    }
    Some(hour * 60 + minute)
}

fn is_in_quiet_hours(settings: &VoiceSettings, local_minutes: u32) -> bool {
    let (Some(start), Some(end)) = (
        parse_hhmm(&settings.quiet_hours_start),
        parse_hhmm(&settings.quiet_hours_end),
    ) else {
        return false;
    };
    minutes_in_window(local_minutes, start, end)
}

fn minutes_in_window(minute: u32, start: u32, end: u32) -> bool {
    if start == end {
        return false;
    }
    if start < end {
        minute >= start && minute < end
    } else {
        minute >= start || minute < end
    }
}

fn current_utc_minutes() -> u32 {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    ((secs / 60) % (24 * 60)) as u32
}

fn recent_owner_asked_to_call(recent: &[ChatMessage], now: u64) -> bool {
    recent.iter().rev().any(|message| {
        if !matches!(message.role, Role::User) {
            return false;
        }
        if now.saturating_sub(message.sent_at_ms) > EXPLICIT_CALL_REQUEST_WINDOW_MS {
            return false;
        }
        message.parts.iter().any(|part| match part {
            Part::Text(text) => is_explicit_immediate_call_request(text),
            _ => false,
        })
    })
}

fn is_explicit_immediate_call_request(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    let asks = lower.contains("call me")
        || lower.contains("give me a call")
        || lower.contains("ring me")
        || lower.contains("llámame")
        || lower.contains("llamame");
    if !asks {
        return false;
    }
    let negated_or_deferred = [
        "don't call",
        "dont call",
        "do not call",
        "never call",
        "stop calling",
        "don't ring",
        "do not ring",
        "no me llames",
        "no llames",
        "call me tomorrow",
        "call me later",
        "call me back later",
        "call me next",
        "ring me tomorrow",
        "ring me later",
        "llámame mañana",
        "llamame manana",
        "llámame luego",
        "llamame luego",
    ];
    !negated_or_deferred
        .iter()
        .any(|phrase| lower.contains(phrase))
}

pub(crate) fn fallback_ack_phrase(user_text: &str) -> &'static str {
    if looks_like_spanish(user_text) {
        FALLBACK_ACK_ES
    } else {
        FALLBACK_ACK_EN
    }
}

fn looks_like_spanish(text: &str) -> bool {
    if text.chars().any(|c| {
        matches!(
            c,
            'á' | 'é'
                | 'í'
                | 'ó'
                | 'ú'
                | 'ñ'
                | 'ü'
                | '¿'
                | '¡'
                | 'Á'
                | 'É'
                | 'Í'
                | 'Ó'
                | 'Ú'
                | 'Ñ'
                | 'Ü'
        )
    }) {
        return true;
    }
    const SPANISH_MARKERS: &[&str] = &[
        "hola",
        "revisa",
        "revisar",
        "revisame",
        "checa",
        "checar",
        "chequea",
        "descargas",
        "archivo",
        "archivos",
        "carpeta",
        "carpetas",
        "puedes",
        "podrias",
        "quiero",
        "necesito",
        "dime",
        "tengo",
        "tienes",
        "existe",
        "algun",
        "alguna",
        "porque",
        "como",
        "donde",
        "cuando",
        "cual",
        "quien",
        "texto",
        "favor",
        "gracias",
        "buenos",
        "buenas",
        "esta",
        "estan",
        "esto",
        "para",
        "sobre",
        "ahora",
    ];
    let mut hits = 0usize;
    for raw in text.split(|c: char| !c.is_alphanumeric()) {
        if raw.is_empty() {
            continue;
        }
        let word = raw.to_lowercase();
        if SPANISH_MARKERS.contains(&word.as_str()) {
            hits += 1;
            if hits >= 2 {
                return true;
            }
        }
    }
    false
}

pub(crate) fn strip_spoken_prefix(full_reply: &str, spoken_prefix: &str) -> String {
    let trimmed_full = full_reply.trim();
    let trimmed_prefix = spoken_prefix.trim();
    if trimmed_prefix.is_empty() {
        return trimmed_full.to_owned();
    }
    if let Some(rest) = trimmed_full.strip_prefix(trimmed_prefix) {
        return rest.trim().to_owned();
    }
    let clean_full = sanitize_spoken_text(trimmed_full);
    let clean_prefix = sanitize_spoken_text(trimmed_prefix);
    if !clean_prefix.is_empty()
        && let Some(rest) = clean_full.strip_prefix(&clean_prefix)
    {
        return rest.trim().to_owned();
    }
    trimmed_full.to_owned()
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis().min(u128::from(u64::MAX)) as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quiet_hours_window_handles_overnight_and_daytime() {
        assert!(minutes_in_window(23 * 60, 22 * 60, 8 * 60));
        assert!(minutes_in_window(7 * 60 + 30, 22 * 60, 8 * 60));
        assert!(!minutes_in_window(12 * 60, 22 * 60, 8 * 60));
        assert!(minutes_in_window(14 * 60, 13 * 60, 15 * 60));
        assert!(!minutes_in_window(16 * 60, 13 * 60, 15 * 60));
        assert!(!minutes_in_window(10 * 60, 10 * 60, 10 * 60));
    }

    #[test]
    fn explicit_call_request_detection_respects_recency() {
        let now = 1_000_000;
        let fresh = vec![ChatMessage {
            role: Role::User,
            parts: vec![Part::Text("Can you call me when it finishes?".to_owned())],
            sent_at_ms: now - 5_000,
        }];
        assert!(recent_owner_asked_to_call(&fresh, now));

        let stale = vec![ChatMessage {
            role: Role::User,
            parts: vec![Part::Text("Call me".to_owned())],
            sent_at_ms: now - EXPLICIT_CALL_REQUEST_WINDOW_MS - 1_000,
        }];
        assert!(!recent_owner_asked_to_call(&stale, now));
    }

    #[test]
    fn stored_voice_settings_deserializes_v1_json_without_mistral_fields() {
        let v1_json = r#"{
            "enabled": true,
            "tts_provider": "FishAudio",
            "stt_provider": "Auto",
            "fish_voice_id": "v-fish",
            "fish_model": "s2.1-pro",
            "elevenlabs_voice_id": null,
            "elevenlabs_model": "eleven_flash_v2_5",
            "quiet_hours_enabled": false,
            "quiet_hours_start": "22:00",
            "quiet_hours_end": "08:00",
            "max_call_duration_secs": 600,
            "default_cooldown_secs": 300
        }"#;
        let parsed: StoredVoiceSettings = serde_json::from_str(v1_json).unwrap();
        assert!(parsed.enabled);
        assert_eq!(parsed.tts_provider, VoiceProvider::FishAudio);
        assert_eq!(parsed.fish_voice_id.as_deref(), Some("v-fish"));
        assert_eq!(parsed.mistral_voice_id, None);
        assert_eq!(
            parsed.mistral_model.as_deref(),
            Some(DEFAULT_MISTRAL_TTS_MODEL)
        );
    }

    #[test]
    fn mistral_provider_helpers_resolve_key_voice_and_model() {
        let stored = StoredVoiceSettings {
            tts_provider: VoiceProvider::Mistral,
            mistral_voice_id: Some("en_paul_neutral".to_owned()),
            mistral_model: Some("voxtral-mini-tts-3".to_owned()),
            ..StoredVoiceSettings::default()
        };
        let secrets = VoiceSecrets {
            mistral_api_key: Some("mk-123".to_owned()),
            ..VoiceSecrets::default()
        };
        let public = to_public_settings(&stored, &secrets);
        assert!(has_tts_key(&public));
        assert_eq!(
            default_voice_id(&stored, VoiceProvider::Mistral).as_deref(),
            Some("en_paul_neutral")
        );
        assert_eq!(
            default_model(&stored, VoiceProvider::Mistral).as_deref(),
            Some("voxtral-mini-tts-3")
        );
    }

    #[test]
    fn fallback_ack_phrase_matches_user_language() {
        assert_eq!(
            fallback_ack_phrase("Can you check if there is a text file in my Downloads folder?"),
            FALLBACK_ACK_EN
        );
        assert_eq!(
            fallback_ack_phrase("¿Puedes revisar si hay un archivo de texto en mis descargas?"),
            FALLBACK_ACK_ES
        );
        assert_eq!(
            fallback_ack_phrase("Puedes revisar mis descargas por favor"),
            FALLBACK_ACK_ES
        );
    }

    #[test]
    fn strip_spoken_prefix_removes_already_spoken_ack() {
        assert_eq!(
            strip_spoken_prefix(
                "Sure, let me check your Downloads folder right now. I found notes.txt in Downloads.",
                "Sure, let me check your Downloads folder right now."
            ),
            "I found notes.txt in Downloads."
        );
        assert_eq!(
            strip_spoken_prefix("Sure, let me check.", "Sure, let me check."),
            ""
        );
        assert_eq!(
            strip_spoken_prefix("Everything looks healthy.", ""),
            "Everything looks healthy."
        );
    }
}
