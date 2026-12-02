use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use mango_protocol::calls::{
    AudioClip, CallsError, SttProvider, VoiceOption, VoiceProvider, VoiceSettings,
};
use reqwest::Client;
use reqwest::multipart::{Form, Part};
use serde::Deserialize;
use serde_json::{Value, json};

pub const FISH_API_KEY_VAULT_ENTRY: &str = "voice-fish-audio-api-key";
pub const ELEVENLABS_API_KEY_VAULT_ENTRY: &str = "voice-elevenlabs-api-key";
pub const OPENAI_API_KEY_VAULT_ENTRY: &str = "voice-openai-api-key";
pub const MISTRAL_API_KEY_VAULT_ENTRY: &str = "voice-mistral-api-key";

pub const DEFAULT_FISH_BASE_URL: &str = "https://api.fish.audio";
pub const DEFAULT_ELEVENLABS_BASE_URL: &str = "https://api.elevenlabs.io";
pub const DEFAULT_OPENAI_BASE_URL: &str = "https://api.openai.com";
pub const DEFAULT_MISTRAL_BASE_URL: &str = "https://api.mistral.ai";

pub const DEFAULT_FISH_TTS_MODEL: &str = "s2.1-pro";
pub const DEFAULT_FISH_ASR_MODEL: &str = "transcribe-1-pro";
pub const DEFAULT_ELEVENLABS_TTS_MODEL: &str = "eleven_flash_v2_5";
pub const DEFAULT_ELEVENLABS_STT_MODEL: &str = "scribe_v2";
pub const DEFAULT_ELEVENLABS_VOICE_ID: &str = "JBFqnCBsd6RMkjVDRZzb";
pub const DEFAULT_OPENAI_STT_MODEL: &str = "gpt-4o-mini-transcribe";
pub const DEFAULT_MISTRAL_TTS_MODEL: &str = "voxtral-mini-tts-3";
pub const DEFAULT_MISTRAL_VOICE_ID: &str = "en_paul_neutral";
pub const DEFAULT_MISTRAL_STT_MODEL: &str = "voxtral-mini-latest";
pub const DEFAULT_TEST_PHRASE: &str = "Hey, this is your Mango bot calling. Voice calls are ready.";

const REQUEST_TIMEOUT: Duration = Duration::from_secs(45);
const MAX_SPOKEN_CHARS: usize = 600;

#[derive(Debug, Clone)]
pub struct VoiceEndpoints {
    pub fish_base_url: String,
    pub elevenlabs_base_url: String,
    pub openai_base_url: String,
    pub mistral_base_url: String,
}

impl Default for VoiceEndpoints {
    fn default() -> Self {
        Self {
            fish_base_url: DEFAULT_FISH_BASE_URL.to_owned(),
            elevenlabs_base_url: DEFAULT_ELEVENLABS_BASE_URL.to_owned(),
            openai_base_url: DEFAULT_OPENAI_BASE_URL.to_owned(),
            mistral_base_url: DEFAULT_MISTRAL_BASE_URL.to_owned(),
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct VoiceSecrets {
    pub fish_api_key: Option<String>,
    pub elevenlabs_api_key: Option<String>,
    pub openai_api_key: Option<String>,
    pub mistral_api_key: Option<String>,
}

#[derive(Clone)]
pub struct VoiceClient {
    http: Client,
    endpoints: VoiceEndpoints,
}

impl VoiceClient {
    pub fn new(endpoints: VoiceEndpoints) -> Result<Self, CallsError> {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let http = Client::builder()
            .timeout(REQUEST_TIMEOUT)
            .build()
            .map_err(|error| CallsError::Provider(format!("cannot build HTTP client: {error}")))?;
        Ok(Self { http, endpoints })
    }

    pub async fn list_voices(
        &self,
        provider: VoiceProvider,
        secrets: &VoiceSecrets,
    ) -> Result<Vec<VoiceOption>, CallsError> {
        match provider {
            VoiceProvider::FishAudio => self.list_fish_voices(secrets).await,
            VoiceProvider::ElevenLabs => self.list_elevenlabs_voices(secrets).await,
            VoiceProvider::Mistral => self.list_mistral_voices(secrets).await,
        }
    }

    pub async fn synthesize(
        &self,
        provider: VoiceProvider,
        voice_id: Option<&str>,
        model: Option<&str>,
        raw_text: &str,
        secrets: &VoiceSecrets,
    ) -> Result<AudioClip, CallsError> {
        let text = sanitize_spoken_text(raw_text);
        if text.is_empty() {
            return Err(CallsError::Provider(
                "nothing speakable to synthesize".to_owned(),
            ));
        }
        match provider {
            VoiceProvider::FishAudio => self.synthesize_fish(&text, voice_id, model, secrets).await,
            VoiceProvider::ElevenLabs => {
                self.synthesize_elevenlabs(&text, voice_id, model, secrets)
                    .await
            }
            VoiceProvider::Mistral => {
                self.synthesize_mistral(&text, voice_id, model, secrets)
                    .await
            }
        }
    }

    pub async fn transcribe(
        &self,
        settings: &VoiceSettings,
        audio: &[u8],
        mime_type: &str,
        secrets: &VoiceSecrets,
    ) -> Result<String, CallsError> {
        if audio.is_empty() {
            return Err(CallsError::Provider("empty audio clip".to_owned()));
        }
        let resolved = resolve_stt_provider(settings, secrets)?;
        match resolved {
            ResolvedStt::FishAudio => self.transcribe_fish(audio, mime_type, secrets).await,
            ResolvedStt::ElevenLabs => self.transcribe_elevenlabs(audio, mime_type, secrets).await,
            ResolvedStt::OpenAi => self.transcribe_openai(audio, mime_type, secrets).await,
            ResolvedStt::Mistral => self.transcribe_mistral(audio, mime_type, secrets).await,
        }
    }

    async fn list_fish_voices(
        &self,
        secrets: &VoiceSecrets,
    ) -> Result<Vec<VoiceOption>, CallsError> {
        let key = require_key(secrets.fish_api_key.as_deref(), "Fish Audio")?;
        let base = self.endpoints.fish_base_url.trim_end_matches('/');
        let url = format!("{base}/model?page_size=20&page_number=1");
        let response = self
            .http
            .get(&url)
            .bearer_auth(key)
            .send()
            .await
            .map_err(|error| CallsError::Provider(format!("Fish Audio request failed: {error}")))?;
        let body = read_ok_json(response, "Fish Audio").await?;
        let items = body
            .get("items")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let voices = items
            .into_iter()
            .filter_map(|item| {
                let id = item
                    .get("_id")
                    .or_else(|| item.get("id"))
                    .and_then(Value::as_str)?
                    .trim()
                    .to_owned();
                if id.is_empty() {
                    return None;
                }
                let name = item
                    .get("title")
                    .or_else(|| item.get("name"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&id)
                    .to_owned();
                let description = item
                    .get("description")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned);
                Some(VoiceOption {
                    id,
                    name,
                    description,
                })
            })
            .collect();
        Ok(voices)
    }

    async fn list_elevenlabs_voices(
        &self,
        secrets: &VoiceSecrets,
    ) -> Result<Vec<VoiceOption>, CallsError> {
        let key = require_key(secrets.elevenlabs_api_key.as_deref(), "ElevenLabs")?;
        let base = self.endpoints.elevenlabs_base_url.trim_end_matches('/');
        let url = format!("{base}/v1/voices");
        let response = self
            .http
            .get(&url)
            .header("xi-api-key", key)
            .send()
            .await
            .map_err(|error| CallsError::Provider(format!("ElevenLabs request failed: {error}")))?;
        let body = read_ok_json(response, "ElevenLabs").await?;
        let items = body
            .get("voices")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let voices = items
            .into_iter()
            .filter_map(|item| {
                let id = item
                    .get("voice_id")
                    .and_then(Value::as_str)?
                    .trim()
                    .to_owned();
                if id.is_empty() {
                    return None;
                }
                let name = item
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&id)
                    .to_owned();
                let description = item
                    .get("description")
                    .or_else(|| item.get("category"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned);
                Some(VoiceOption {
                    id,
                    name,
                    description,
                })
            })
            .collect();
        Ok(voices)
    }

    async fn list_mistral_voices(
        &self,
        secrets: &VoiceSecrets,
    ) -> Result<Vec<VoiceOption>, CallsError> {
        let key = require_key(secrets.mistral_api_key.as_deref(), "Mistral")?;
        let base = self.endpoints.mistral_base_url.trim_end_matches('/');
        let url = format!("{base}/v1/audio/voices?limit=100");
        let response = self
            .http
            .get(&url)
            .bearer_auth(key)
            .send()
            .await
            .map_err(|error| CallsError::Provider(format!("Mistral request failed: {error}")))?;
        let body = read_ok_json(response, "Mistral").await?;
        let items = body
            .get("items")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let voices = items
            .into_iter()
            .filter_map(|item| {
                let id = item
                    .get("slug")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .or_else(|| {
                        item.get("id")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                    })?
                    .to_owned();
                let name = item
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&id)
                    .to_owned();
                let languages = item
                    .get("languages")
                    .and_then(Value::as_array)
                    .map(|langs| {
                        langs
                            .iter()
                            .filter_map(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .collect::<Vec<_>>()
                            .join(", ")
                    })
                    .filter(|s| !s.is_empty());
                let gender = item
                    .get("gender")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned);
                let description = match (languages, gender) {
                    (Some(langs), Some(gender_str)) => Some(format!("{langs} · {gender_str}")),
                    (Some(langs), None) => Some(langs),
                    (None, Some(gender_str)) => Some(gender_str),
                    (None, None) => None,
                };
                Some(VoiceOption {
                    id,
                    name,
                    description,
                })
            })
            .collect();
        Ok(voices)
    }

    async fn synthesize_fish(
        &self,
        text: &str,
        voice_id: Option<&str>,
        model: Option<&str>,
        secrets: &VoiceSecrets,
    ) -> Result<AudioClip, CallsError> {
        let key = require_key(secrets.fish_api_key.as_deref(), "Fish Audio")?;
        let base = self.endpoints.fish_base_url.trim_end_matches('/');
        let url = format!("{base}/v1/tts");
        let model_header = model
            .map(str::trim)
            .filter(|m| !m.is_empty())
            .unwrap_or(DEFAULT_FISH_TTS_MODEL);
        let mut payload = json!({
            "text": text,
            "format": "mp3",
            "mp3_bitrate": 128,
            "latency": "balanced",
        });
        if let Some(reference_id) = voice_id.map(str::trim).filter(|id| !id.is_empty()) {
            payload["reference_id"] = json!(reference_id);
        }
        let response = self
            .http
            .post(&url)
            .bearer_auth(key)
            .header("model", model_header)
            .json(&payload)
            .send()
            .await
            .map_err(|error| CallsError::Provider(format!("Fish Audio TTS failed: {error}")))?;
        read_ok_audio(response, "Fish Audio", "audio/mpeg").await
    }

    async fn synthesize_elevenlabs(
        &self,
        text: &str,
        voice_id: Option<&str>,
        model: Option<&str>,
        secrets: &VoiceSecrets,
    ) -> Result<AudioClip, CallsError> {
        let key = require_key(secrets.elevenlabs_api_key.as_deref(), "ElevenLabs")?;
        let voice = voice_id
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .unwrap_or(DEFAULT_ELEVENLABS_VOICE_ID);
        let model_id = model
            .map(str::trim)
            .filter(|m| !m.is_empty())
            .unwrap_or(DEFAULT_ELEVENLABS_TTS_MODEL);
        let base = self.endpoints.elevenlabs_base_url.trim_end_matches('/');
        let url = format!("{base}/v1/text-to-speech/{voice}?output_format=mp3_44100_128");
        let payload = json!({
            "text": text,
            "model_id": model_id,
        });
        let response = self
            .http
            .post(&url)
            .header("xi-api-key", key)
            .header("accept", "audio/mpeg")
            .json(&payload)
            .send()
            .await
            .map_err(|error| CallsError::Provider(format!("ElevenLabs TTS failed: {error}")))?;
        read_ok_audio(response, "ElevenLabs", "audio/mpeg").await
    }

    async fn synthesize_mistral(
        &self,
        text: &str,
        voice_id: Option<&str>,
        model: Option<&str>,
        secrets: &VoiceSecrets,
    ) -> Result<AudioClip, CallsError> {
        let key = require_key(secrets.mistral_api_key.as_deref(), "Mistral")?;
        let voice = voice_id
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .unwrap_or(DEFAULT_MISTRAL_VOICE_ID);
        let model_id = model
            .map(str::trim)
            .filter(|m| !m.is_empty())
            .unwrap_or(DEFAULT_MISTRAL_TTS_MODEL);
        let base = self.endpoints.mistral_base_url.trim_end_matches('/');
        let url = format!("{base}/v1/audio/speech");
        let payload = json!({
            "model": model_id,
            "input": text,
            "response_format": "mp3",
            "voice_id": voice,
        });
        let response = self
            .http
            .post(&url)
            .bearer_auth(key)
            .json(&payload)
            .send()
            .await
            .map_err(|error| CallsError::Provider(format!("Mistral TTS failed: {error}")))?;
        let body = read_ok_json(response, "Mistral").await?;
        let audio_b64 = body
            .get("audio_data")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| CallsError::Provider("Mistral returned empty audio".to_owned()))?;
        let data = STANDARD.decode(audio_b64).map_err(|error| {
            CallsError::Provider(format!("Mistral invalid audio_data: {error}"))
        })?;
        if data.is_empty() {
            return Err(CallsError::Provider(
                "Mistral returned empty audio".to_owned(),
            ));
        }
        Ok(AudioClip {
            mime_type: "audio/mpeg".to_owned(),
            data,
        })
    }

    async fn transcribe_fish(
        &self,
        audio: &[u8],
        mime_type: &str,
        secrets: &VoiceSecrets,
    ) -> Result<String, CallsError> {
        let key = require_key(secrets.fish_api_key.as_deref(), "Fish Audio")?;
        let base = self.endpoints.fish_base_url.trim_end_matches('/');
        let url = format!("{base}/v1/asr");
        let part = audio_part(audio, mime_type)?;
        let form = Form::new().part("audio", part);
        let response = self
            .http
            .post(&url)
            .bearer_auth(key)
            .header("model", DEFAULT_FISH_ASR_MODEL)
            .multipart(form)
            .send()
            .await
            .map_err(|error| CallsError::Provider(format!("Fish Audio ASR failed: {error}")))?;
        parse_transcript_response(response, "Fish Audio").await
    }

    async fn transcribe_elevenlabs(
        &self,
        audio: &[u8],
        mime_type: &str,
        secrets: &VoiceSecrets,
    ) -> Result<String, CallsError> {
        let key = require_key(secrets.elevenlabs_api_key.as_deref(), "ElevenLabs")?;
        let base = self.endpoints.elevenlabs_base_url.trim_end_matches('/');
        let url = format!("{base}/v1/speech-to-text");
        let part = audio_part(audio, mime_type)?;
        let form = Form::new()
            .text("model_id", DEFAULT_ELEVENLABS_STT_MODEL)
            .part("file", part);
        let response = self
            .http
            .post(&url)
            .header("xi-api-key", key)
            .multipart(form)
            .send()
            .await
            .map_err(|error| CallsError::Provider(format!("ElevenLabs STT failed: {error}")))?;
        parse_transcript_response(response, "ElevenLabs").await
    }

    async fn transcribe_openai(
        &self,
        audio: &[u8],
        mime_type: &str,
        secrets: &VoiceSecrets,
    ) -> Result<String, CallsError> {
        let key = require_key(secrets.openai_api_key.as_deref(), "OpenAI")?;
        let base = self.endpoints.openai_base_url.trim_end_matches('/');
        let url = format!("{base}/v1/audio/transcriptions");
        let part = audio_part(audio, mime_type)?;
        let form = Form::new()
            .text("model", DEFAULT_OPENAI_STT_MODEL)
            .part("file", part);
        let response = self
            .http
            .post(&url)
            .bearer_auth(key)
            .multipart(form)
            .send()
            .await
            .map_err(|error| CallsError::Provider(format!("OpenAI STT failed: {error}")))?;
        parse_transcript_response(response, "OpenAI").await
    }

    async fn transcribe_mistral(
        &self,
        audio: &[u8],
        mime_type: &str,
        secrets: &VoiceSecrets,
    ) -> Result<String, CallsError> {
        let key = require_key(secrets.mistral_api_key.as_deref(), "Mistral")?;
        let base = self.endpoints.mistral_base_url.trim_end_matches('/');
        let url = format!("{base}/v1/audio/transcriptions");
        let part = audio_part(audio, mime_type)?;
        let form = Form::new()
            .text("model", DEFAULT_MISTRAL_STT_MODEL)
            .part("file", part);
        let response = self
            .http
            .post(&url)
            .bearer_auth(key)
            .multipart(form)
            .send()
            .await
            .map_err(|error| CallsError::Provider(format!("Mistral STT failed: {error}")))?;
        parse_transcript_response(response, "Mistral").await
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ResolvedStt {
    FishAudio,
    ElevenLabs,
    OpenAi,
    Mistral,
}

fn resolve_stt_provider(
    settings: &VoiceSettings,
    secrets: &VoiceSecrets,
) -> Result<ResolvedStt, CallsError> {
    match settings.stt_provider {
        SttProvider::FishAudio => Ok(ResolvedStt::FishAudio),
        SttProvider::ElevenLabs => Ok(ResolvedStt::ElevenLabs),
        SttProvider::OpenAi => Ok(ResolvedStt::OpenAi),
        SttProvider::Mistral => Ok(ResolvedStt::Mistral),
        SttProvider::Auto => {
            let primary = match settings.tts_provider {
                VoiceProvider::FishAudio => secrets
                    .fish_api_key
                    .as_deref()
                    .map(|_| ResolvedStt::FishAudio),
                VoiceProvider::ElevenLabs => secrets
                    .elevenlabs_api_key
                    .as_deref()
                    .map(|_| ResolvedStt::ElevenLabs),
                VoiceProvider::Mistral => secrets
                    .mistral_api_key
                    .as_deref()
                    .map(|_| ResolvedStt::Mistral),
            };
            primary
                .or_else(|| {
                    secrets
                        .fish_api_key
                        .as_deref()
                        .map(|_| ResolvedStt::FishAudio)
                })
                .or_else(|| {
                    secrets
                        .elevenlabs_api_key
                        .as_deref()
                        .map(|_| ResolvedStt::ElevenLabs)
                })
                .or_else(|| {
                    secrets
                        .openai_api_key
                        .as_deref()
                        .map(|_| ResolvedStt::OpenAi)
                })
                .or_else(|| {
                    secrets
                        .mistral_api_key
                        .as_deref()
                        .map(|_| ResolvedStt::Mistral)
                })
                .ok_or_else(|| {
                    CallsError::NotConfigured(
                        "no speech-to-text provider key is configured".to_owned(),
                    )
                })
        }
    }
}

fn require_key<'a>(key: Option<&'a str>, provider: &str) -> Result<&'a str, CallsError> {
    key.map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            CallsError::NotConfigured(format!(
                "{provider} API key is not configured in Settings > Voice"
            ))
        })
}

fn audio_part(audio: &[u8], mime_type: &str) -> Result<Part, CallsError> {
    let clean_mime = mime_type
        .split(';')
        .next()
        .map(str::trim)
        .filter(|m| !m.is_empty())
        .unwrap_or("audio/webm");
    let extension = match clean_mime {
        "audio/wav" | "audio/x-wav" => "wav",
        "audio/mp4" | "audio/m4a" | "audio/aac" => "m4a",
        "audio/mpeg" | "audio/mp3" => "mp3",
        "audio/ogg" => "ogg",
        _ => "webm",
    };
    Part::bytes(audio.to_vec())
        .file_name(format!("turn.{extension}"))
        .mime_str(clean_mime)
        .map_err(|error| CallsError::Provider(format!("invalid audio MIME type: {error}")))
}

async fn read_ok_json(response: reqwest::Response, provider: &str) -> Result<Value, CallsError> {
    let status = response.status();
    let text = response
        .text()
        .await
        .map_err(|error| CallsError::Provider(format!("{provider} read failed: {error}")))?;
    if !status.is_success() {
        return Err(CallsError::Provider(format!(
            "{provider} returned HTTP {}: {}",
            status.as_u16(),
            truncate_error(&text)
        )));
    }
    serde_json::from_str(&text)
        .map_err(|error| CallsError::Provider(format!("{provider} invalid JSON: {error}")))
}

async fn read_ok_audio(
    response: reqwest::Response,
    provider: &str,
    default_mime: &str,
) -> Result<AudioClip, CallsError> {
    let status = response.status();
    let mime_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .map(str::trim)
        .filter(|v| !v.is_empty() && v.starts_with("audio/"))
        .unwrap_or(default_mime)
        .to_owned();
    let bytes = response
        .bytes()
        .await
        .map_err(|error| CallsError::Provider(format!("{provider} read failed: {error}")))?;
    if !status.is_success() {
        let message = String::from_utf8_lossy(&bytes);
        return Err(CallsError::Provider(format!(
            "{provider} returned HTTP {}: {}",
            status.as_u16(),
            truncate_error(&message)
        )));
    }
    if bytes.is_empty() {
        return Err(CallsError::Provider(format!(
            "{provider} returned empty audio"
        )));
    }
    Ok(AudioClip {
        mime_type,
        data: bytes.to_vec(),
    })
}

#[derive(Deserialize)]
struct TranscriptPayload {
    text: Option<String>,
}

async fn parse_transcript_response(
    response: reqwest::Response,
    provider: &str,
) -> Result<String, CallsError> {
    let body = read_ok_json(response, provider).await?;
    let parsed: TranscriptPayload = serde_json::from_value(body)
        .map_err(|error| CallsError::Provider(format!("{provider} bad transcript: {error}")))?;
    let transcript = parsed.text.unwrap_or_default().trim().to_owned();
    if transcript.is_empty() {
        return Err(CallsError::Provider(format!(
            "{provider} returned an empty transcript"
        )));
    }
    Ok(transcript)
}

fn truncate_error(text: &str) -> String {
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = collapsed.chars();
    let snippet: String = chars.by_ref().take(200).collect();
    if chars.next().is_some() {
        format!("{snippet}...")
    } else {
        snippet
    }
}

pub fn sanitize_spoken_text(raw: &str) -> String {
    let mut without_fences = String::with_capacity(raw.len());
    let mut in_fence = false;
    for line in raw.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        let cleaned = trimmed
            .trim_start_matches(['#', '>', '-', '*', '+'])
            .trim_start();
        let cleaned = strip_ordered_list_prefix(cleaned);
        if !cleaned.is_empty() {
            if !without_fences.is_empty() {
                without_fences.push(' ');
            }
            without_fences.push_str(cleaned);
        }
    }

    let unlinked = strip_markdown_links(&without_fences);
    let mut tokens = Vec::new();
    for token in unlinked.split_whitespace() {
        let bare = token.trim_matches(|c: char| {
            matches!(c, '`' | '(' | ')' | '[' | ']' | '<' | '>' | '"' | '\'')
        });
        if bare.starts_with("http://")
            || bare.starts_with("https://")
            || bare.starts_with("www.")
            || is_file_path_token(bare)
        {
            continue;
        }
        let stripped = token
            .trim_matches(['*', '_', '~', '`'])
            .replace(['`', '*', '~'], "");
        if !stripped.is_empty() {
            tokens.push(stripped);
        }
    }
    let joined = tokens.join(" ");
    truncate_spoken_words(&joined, MAX_SPOKEN_CHARS)
}

fn is_file_path_token(token: &str) -> bool {
    let trimmed = token.trim_end_matches(['.', ',', ';', ':']);
    if trimmed.starts_with('/')
        || trimmed.starts_with("~/")
        || trimmed.starts_with("./")
        || trimmed.starts_with("../")
    {
        return trimmed.len() > 2;
    }
    trimmed.matches('/').count() >= 2
        || (trimmed.contains('/')
            && trimmed
                .rsplit('/')
                .next()
                .is_some_and(|seg| seg.contains('.')))
}

fn truncate_spoken_words(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.trim().to_owned();
    }
    let mut out = String::new();
    for word in text.split_whitespace() {
        let next_len = out.chars().count() + word.chars().count() + usize::from(!out.is_empty());
        if next_len > max_chars {
            break;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(word);
    }
    out.trim().to_owned()
}

fn strip_ordered_list_prefix(line: &str) -> &str {
    let bytes = line.as_bytes();
    let mut idx = 0;
    while idx < bytes.len() && bytes[idx].is_ascii_digit() {
        idx += 1;
    }
    if idx > 0
        && idx + 1 < bytes.len()
        && (bytes[idx] == b'.' || bytes[idx] == b')')
        && bytes[idx + 1] == b' '
    {
        return line[idx + 2..].trim_start();
    }
    line
}

fn strip_markdown_links(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(open_bracket) = rest.find('[') {
        out.push_str(&rest[..open_bracket]);
        let after_bracket = &rest[open_bracket + 1..];
        let Some(close_bracket) = after_bracket.find("](") else {
            out.push('[');
            rest = after_bracket;
            continue;
        };
        let label = &after_bracket[..close_bracket];
        let after_paren = &after_bracket[close_bracket + 2..];
        let Some(close_paren) = after_paren.find(')') else {
            out.push('[');
            rest = after_bracket;
            continue;
        };
        out.push_str(label);
        rest = &after_paren[close_paren + 1..];
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn spawn_mock_http(
        expected_status: &'static str,
        content_type: &'static str,
        body: Vec<u8>,
    ) -> (String, tokio::sync::oneshot::Receiver<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (tx, rx) = tokio::sync::oneshot::channel();
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 64 * 1024];
            let n = socket.read(&mut buf).await.unwrap_or(0);
            let raw_req = String::from_utf8_lossy(&buf[..n]).into_owned();
            let _ = tx.send(raw_req);
            let header = format!(
                "HTTP/1.1 {expected_status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = socket.write_all(header.as_bytes()).await;
            let _ = socket.write_all(&body).await;
            let _ = socket.shutdown().await;
        });
        (format!("http://{addr}"), rx)
    }

    #[test]
    fn sanitize_spoken_text_strips_markdown_code_and_urls() {
        let raw = "### Heads up!\n- **Deploy** failed at `src/main.rs` — see [logs](https://example.com/logs).\n```rust\nfn main() {}\n```\nVisit https://status.example.com now.";
        let clean = sanitize_spoken_text(raw);
        assert_eq!(clean, "Heads up! Deploy failed at — see logs. Visit now.");
    }

    #[tokio::test]
    async fn fish_audio_tts_and_asr_send_expected_headers_and_parse_responses() {
        let (tts_url, tts_rx) =
            spawn_mock_http("200 OK", "audio/mpeg", vec![0xff, 0xfb, 0x90, 0x64]).await;
        let client = VoiceClient::new(VoiceEndpoints {
            fish_base_url: tts_url,
            ..VoiceEndpoints::default()
        })
        .unwrap();
        let secrets = VoiceSecrets {
            fish_api_key: Some("fish-secret-key".to_owned()),
            ..VoiceSecrets::default()
        };

        let clip = client
            .synthesize(
                VoiceProvider::FishAudio,
                Some("ref-voice-1"),
                Some("s2.1-pro"),
                "**Hello** from Mango!",
                &secrets,
            )
            .await
            .unwrap();
        assert_eq!(clip.mime_type, "audio/mpeg");
        assert_eq!(clip.data, vec![0xff, 0xfb, 0x90, 0x64]);
        let req = tts_rx.await.unwrap();
        let req_lower = req.to_ascii_lowercase();
        assert!(req.starts_with("POST /v1/tts HTTP/1.1"), "{req}");
        assert!(
            req_lower.contains("authorization: bearer fish-secret-key"),
            "{req}"
        );
        assert!(req_lower.contains("model: s2.1-pro"), "{req}");
        assert!(req.contains("\"reference_id\":\"ref-voice-1\""), "{req}");
        assert!(req.contains("\"text\":\"Hello from Mango!\""), "{req}");

        let (asr_url, asr_rx) = spawn_mock_http(
            "200 OK",
            "application/json",
            br#"{"text":"Check production status"}"#.to_vec(),
        )
        .await;
        let client = VoiceClient::new(VoiceEndpoints {
            fish_base_url: asr_url,
            ..VoiceEndpoints::default()
        })
        .unwrap();
        let settings = VoiceSettings {
            tts_provider: VoiceProvider::FishAudio,
            stt_provider: SttProvider::Auto,
            ..VoiceSettings::default()
        };
        let transcript = client
            .transcribe(&settings, b"fake-audio", "audio/webm", &secrets)
            .await
            .unwrap();
        assert_eq!(transcript, "Check production status");
        let req = asr_rx.await.unwrap();
        let req_lower = req.to_ascii_lowercase();
        assert!(req.starts_with("POST /v1/asr HTTP/1.1"), "{req}");
        assert!(
            req_lower.contains("authorization: bearer fish-secret-key"),
            "{req}"
        );
        assert!(req_lower.contains("model: transcribe-1-pro"), "{req}");
        assert!(req_lower.contains("multipart/form-data"), "{req}");
    }

    #[tokio::test]
    async fn elevenlabs_tts_stt_and_voices_use_xi_api_key_and_parse_responses() {
        let (tts_url, tts_rx) =
            spawn_mock_http("200 OK", "audio/mpeg", vec![0x49, 0x44, 0x33, 0x04]).await;
        let client = VoiceClient::new(VoiceEndpoints {
            elevenlabs_base_url: tts_url,
            ..VoiceEndpoints::default()
        })
        .unwrap();
        let secrets = VoiceSecrets {
            elevenlabs_api_key: Some("el-secret-key".to_owned()),
            ..VoiceSecrets::default()
        };
        let clip = client
            .synthesize(
                VoiceProvider::ElevenLabs,
                Some("voice-xyz"),
                Some("eleven_flash_v2_5"),
                "All systems green.",
                &secrets,
            )
            .await
            .unwrap();
        assert_eq!(clip.data, vec![0x49, 0x44, 0x33, 0x04]);
        let req = tts_rx.await.unwrap();
        let req_lower = req.to_ascii_lowercase();
        assert!(
            req.starts_with(
                "POST /v1/text-to-speech/voice-xyz?output_format=mp3_44100_128 HTTP/1.1"
            ),
            "{req}"
        );
        assert!(req_lower.contains("xi-api-key: el-secret-key"), "{req}");
        assert!(req.contains("\"model_id\":\"eleven_flash_v2_5\""), "{req}");

        let (voices_url, voices_rx) = spawn_mock_http(
            "200 OK",
            "application/json",
            br#"{"voices":[{"voice_id":"v1","name":"Rachel","category":"premade"}]}"#.to_vec(),
        )
        .await;
        let client = VoiceClient::new(VoiceEndpoints {
            elevenlabs_base_url: voices_url,
            ..VoiceEndpoints::default()
        })
        .unwrap();
        let voices = client
            .list_voices(VoiceProvider::ElevenLabs, &secrets)
            .await
            .unwrap();
        assert_eq!(voices.len(), 1);
        assert_eq!(voices[0].id, "v1");
        assert_eq!(voices[0].name, "Rachel");
        let req = voices_rx.await.unwrap();
        assert!(req.starts_with("GET /v1/voices HTTP/1.1"), "{req}");

        let (stt_url, stt_rx) = spawn_mock_http(
            "200 OK",
            "application/json",
            br#"{"text":"Restart staging please"}"#.to_vec(),
        )
        .await;
        let client = VoiceClient::new(VoiceEndpoints {
            elevenlabs_base_url: stt_url,
            ..VoiceEndpoints::default()
        })
        .unwrap();
        let settings = VoiceSettings {
            tts_provider: VoiceProvider::ElevenLabs,
            stt_provider: SttProvider::ElevenLabs,
            ..VoiceSettings::default()
        };
        let transcript = client
            .transcribe(&settings, b"ogg-bytes", "audio/ogg", &secrets)
            .await
            .unwrap();
        assert_eq!(transcript, "Restart staging please");
        let req = stt_rx.await.unwrap();
        assert!(req.starts_with("POST /v1/speech-to-text HTTP/1.1"), "{req}");
        assert!(req.contains("scribe_v2"), "{req}");
    }

    #[tokio::test]
    async fn provider_http_error_returns_clean_error() {
        let (err_url, _rx) = spawn_mock_http(
            "401 Unauthorized",
            "application/json",
            b"{\"detail\":\"bad key\"}".to_vec(),
        )
        .await;
        let client = VoiceClient::new(VoiceEndpoints {
            fish_base_url: err_url,
            ..VoiceEndpoints::default()
        })
        .unwrap();
        let secrets = VoiceSecrets {
            fish_api_key: Some("bad".to_owned()),
            ..VoiceSecrets::default()
        };
        let err = client
            .synthesize(VoiceProvider::FishAudio, None, None, "Hi", &secrets)
            .await
            .unwrap_err();
        match err {
            CallsError::Provider(msg) => assert!(msg.contains("401"), "{msg}"),
            other => panic!("unexpected error: {other:?}"),
        }
    }

    #[test]
    fn sanitize_spoken_text_strips_file_paths_and_truncates_on_word_boundary() {
        let cleaned = sanitize_spoken_text(
            "Check `/etc/nginx/nginx.conf` and src/bots/calls.rs at https://example.com/logs right now.",
        );
        assert_eq!(cleaned, "Check and at right now.");

        let long = "hello ".repeat(200);
        let truncated = sanitize_spoken_text(&long);
        assert!(truncated.len() <= MAX_SPOKEN_CHARS);
        assert!(truncated.ends_with("hello"), "{truncated}");
    }

    #[tokio::test]
    async fn mistral_list_voices_tts_and_auto_stt_parse_responses() {
        let (voices_url, voices_rx) = spawn_mock_http(
            "200 OK",
            "application/json",
            br#"{"items":[{"name":"Paul - Neutral","slug":"en_paul_neutral","id":"uuid-1","languages":["en_us","en_gb"],"gender":"male","type":"preset"},{"name":"Custom Voice","slug":"","id":"uuid-2","languages":[],"gender":"female"},{"name":"","slug":"voice_483","id":"uuid-3"}]}"#.to_vec(),
        )
        .await;
        let client = VoiceClient::new(VoiceEndpoints {
            mistral_base_url: voices_url,
            ..VoiceEndpoints::default()
        })
        .unwrap();
        let secrets = VoiceSecrets {
            fish_api_key: Some("fish-key".to_owned()),
            mistral_api_key: Some("mistral-secret".to_owned()),
            ..VoiceSecrets::default()
        };

        let voices = client
            .list_voices(VoiceProvider::Mistral, &secrets)
            .await
            .unwrap();
        assert_eq!(voices.len(), 3);
        assert_eq!(voices[0].id, "en_paul_neutral");
        assert_eq!(voices[0].name, "Paul - Neutral");
        assert_eq!(
            voices[0].description.as_deref(),
            Some("en_us, en_gb · male")
        );
        assert_eq!(voices[1].id, "uuid-2");
        assert_eq!(voices[1].name, "Custom Voice");
        assert_eq!(voices[1].description.as_deref(), Some("female"));
        assert_eq!(voices[2].id, "voice_483");
        assert_eq!(voices[2].name, "voice_483");
        assert_eq!(voices[2].description, None);
        let req = voices_rx.await.unwrap();
        let req_lower = req.to_ascii_lowercase();
        assert!(
            req.starts_with("GET /v1/audio/voices?limit=100 HTTP/1.1"),
            "{req}"
        );
        assert!(
            req_lower.contains("authorization: bearer mistral-secret"),
            "{req}"
        );

        let raw_mp3 = vec![0xff, 0xfb, 0x90, 0x64, 0x00];
        let encoded_mp3 = STANDARD.encode(&raw_mp3);
        let (tts_url, tts_rx) = spawn_mock_http(
            "200 OK",
            "application/json",
            format!(r#"{{"audio_data":"{encoded_mp3}"}}"#).into_bytes(),
        )
        .await;
        let client = VoiceClient::new(VoiceEndpoints {
            mistral_base_url: tts_url,
            ..VoiceEndpoints::default()
        })
        .unwrap();

        let clip = client
            .synthesize(
                VoiceProvider::Mistral,
                None,
                None,
                "Deploy is green.",
                &secrets,
            )
            .await
            .unwrap();
        assert_eq!(clip.mime_type, "audio/mpeg");
        assert_eq!(clip.data, raw_mp3);
        let req = tts_rx.await.unwrap();
        let req_lower = req.to_ascii_lowercase();
        assert!(req.starts_with("POST /v1/audio/speech HTTP/1.1"), "{req}");
        assert!(
            req_lower.contains("authorization: bearer mistral-secret"),
            "{req}"
        );
        assert!(req.contains(r#""model":"voxtral-mini-tts-3""#), "{req}");
        assert!(req.contains(r#""voice_id":"en_paul_neutral""#), "{req}");
        assert!(req.contains(r#""response_format":"mp3""#), "{req}");
        assert!(req.contains(r#""input":"Deploy is green.""#), "{req}");

        let (stt_url, stt_rx) = spawn_mock_http(
            "200 OK",
            "application/json",
            br#"{"text":"Ship it now"}"#.to_vec(),
        )
        .await;
        let client = VoiceClient::new(VoiceEndpoints {
            mistral_base_url: stt_url,
            ..VoiceEndpoints::default()
        })
        .unwrap();
        let settings = VoiceSettings {
            tts_provider: VoiceProvider::Mistral,
            stt_provider: SttProvider::Auto,
            ..VoiceSettings::default()
        };
        let transcript = client
            .transcribe(&settings, b"webm-audio", "audio/webm", &secrets)
            .await
            .unwrap();
        assert_eq!(transcript, "Ship it now");
        let req = stt_rx.await.unwrap();
        assert!(
            req.starts_with("POST /v1/audio/transcriptions HTTP/1.1"),
            "{req}"
        );
        assert!(req.contains("voxtral-mini-latest"), "{req}");
    }

    #[tokio::test]
    async fn mistral_tts_handles_http_error_and_empty_audio_data() {
        let (err_url, _rx) = spawn_mock_http(
            "400 Bad Request",
            "application/json",
            br#"{"message":"Either ref_audio or voice must be provided."}"#.to_vec(),
        )
        .await;
        let client = VoiceClient::new(VoiceEndpoints {
            mistral_base_url: err_url,
            ..VoiceEndpoints::default()
        })
        .unwrap();
        let secrets = VoiceSecrets {
            mistral_api_key: Some("mistral-secret".to_owned()),
            ..VoiceSecrets::default()
        };
        let err = client
            .synthesize(VoiceProvider::Mistral, None, None, "Hi", &secrets)
            .await
            .unwrap_err();
        match err {
            CallsError::Provider(msg) => assert!(msg.contains("400"), "{msg}"),
            other => panic!("unexpected error: {other:?}"),
        }

        let (empty_url, _rx) = spawn_mock_http(
            "200 OK",
            "application/json",
            br#"{"audio_data":""}"#.to_vec(),
        )
        .await;
        let client = VoiceClient::new(VoiceEndpoints {
            mistral_base_url: empty_url,
            ..VoiceEndpoints::default()
        })
        .unwrap();
        let err = client
            .synthesize(VoiceProvider::Mistral, None, None, "Hi", &secrets)
            .await
            .unwrap_err();
        match err {
            CallsError::Provider(msg) => assert!(msg.contains("empty audio"), "{msg}"),
            other => panic!("unexpected error: {other:?}"),
        }
    }
}
