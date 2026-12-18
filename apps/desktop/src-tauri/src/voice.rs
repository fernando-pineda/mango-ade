use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use mango_client::ClientError;
use mango_protocol::bots::BotId;
use mango_protocol::voice::{
    CallId, Speaker, Voice, VoiceError, VoiceEvent, VoiceRequest, VoiceResponse, VoiceSettings,
    VoiceStatus,
};
use mango_protocol::{FamilyId, RequestError};
use serde::Serialize;
use tauri::State;
use tauri::ipc::Channel;
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;

use crate::config::PlaceId;
use crate::keep_alive::KeepAlive;
use crate::place::{CommandError, Connector, Places};

const UNSUPPORTED: &str = "this machine's daemon has no Voice Mode yet; update it";
const UPLINK_QUEUE: usize = 32;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceStatusDto {
    supported: bool,
    configured: bool,
    key_entry: String,
    voice: String,
    model: String,
    voices: Vec<String>,
    models: Vec<String>,
}

impl From<VoiceStatus> for VoiceStatusDto {
    fn from(status: VoiceStatus) -> Self {
        Self {
            supported: true,
            configured: status.configured,
            key_entry: status.key_entry,
            voice: status.settings.voice,
            model: status.settings.model,
            voices: status.voices,
            models: status.models,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum VoiceEventDto {
    Connecting,
    Live,
    Audio { pcm: String },
    Transcript { speaker: &'static str, text: String },
    Interrupted,
    TurnComplete,
    Tool { name: String, running: bool },
    Ended { reason: Option<String> },
}

impl From<VoiceEvent> for VoiceEventDto {
    fn from(event: VoiceEvent) -> Self {
        match event {
            VoiceEvent::Connecting => Self::Connecting,
            VoiceEvent::Live => Self::Live,
            VoiceEvent::Audio(pcm) => Self::Audio {
                pcm: STANDARD.encode(pcm),
            },
            VoiceEvent::Transcript { speaker, text } => Self::Transcript {
                speaker: match speaker {
                    Speaker::Owner => "owner",
                    Speaker::Agent => "agent",
                },
                text,
            },
            VoiceEvent::Interrupted => Self::Interrupted,
            VoiceEvent::TurnComplete => Self::TurnComplete,
            VoiceEvent::Tool { name, running } => Self::Tool { name, running },
            VoiceEvent::Ended { reason } => Self::Ended { reason },
        }
    }
}

struct Call {
    connector: Connector,
    call: CallId,
    uplink: mpsc::Sender<Vec<u8>>,
    tasks: [JoinHandle<()>; 2],
}

type Registry = HashMap<u64, Option<Call>>;

#[derive(Default)]
pub struct VoiceCalls {
    next: AtomicU64,
    calls: Arc<Mutex<Registry>>,
}

impl VoiceCalls {
    fn calls(&self) -> MutexGuard<'_, Registry> {
        lock(&self.calls)
    }
}

impl Drop for VoiceCalls {
    fn drop(&mut self) {
        for call in self.calls().drain().filter_map(|(_, call)| call) {
            call.tasks.iter().for_each(JoinHandle::abort);
        }
    }
}

fn lock(calls: &Mutex<Registry>) -> MutexGuard<'_, Registry> {
    calls.lock().unwrap_or_else(PoisonError::into_inner)
}

#[tauri::command]
pub async fn voice_status(
    places: State<'_, Places>,
    place: PlaceId,
) -> Result<VoiceStatusDto, CommandError> {
    match request(&places.connector(place)?, VoiceRequest::Status).await {
        Ok(VoiceResponse::Status(status)) => Ok(status.into()),
        Ok(_) => Err(CommandError::Unexpected),
        Err(CommandError::Client(error)) if unsupported(&error) => Ok(VoiceStatusDto {
            supported: false,
            configured: false,
            key_entry: String::new(),
            voice: String::new(),
            model: String::new(),
            voices: Vec::new(),
            models: Vec::new(),
        }),
        Err(error) => Err(error),
    }
}

#[tauri::command]
pub async fn voice_set_settings(
    places: State<'_, Places>,
    place: PlaceId,
    voice: String,
    model: String,
) -> Result<VoiceStatusDto, CommandError> {
    match request(
        &places.connector(place)?,
        VoiceRequest::SetSettings(VoiceSettings { voice, model }),
    )
    .await?
    {
        VoiceResponse::Status(status) => Ok(status.into()),
        _ => Err(CommandError::Unexpected),
    }
}

#[tauri::command]
pub async fn voice_start(
    places: State<'_, Places>,
    calls: State<'_, VoiceCalls>,
    keep_alive: State<'_, KeepAlive>,
    place: PlaceId,
    bot: u64,
    events: Channel<VoiceEventDto>,
) -> Result<u64, CommandError> {
    let connector = places.connector(place)?;
    let handle = calls.next.fetch_add(1, Ordering::Relaxed) + 1;
    calls.calls().insert(handle, None);
    let (ready, started) = oneshot::channel();
    let registry = calls.calls.clone();
    let keep_alive = keep_alive.inner().clone();
    let follow_connector = connector.clone();
    let listen = tokio::spawn(async move {
        let _guard = keep_alive.acquire();
        let reason = follow(follow_connector, BotId(bot), &events, ready).await;
        if let Some(Some(call)) = lock(&registry).remove(&handle) {
            call.tasks[1].abort();
        }
        if let Some(reason) = reason {
            let _ = events.send(VoiceEventDto::Ended {
                reason: Some(reason),
            });
        }
    });
    let call = match started.await {
        Ok(Ok(call)) => call,
        Ok(Err(error)) => return Err(error),
        Err(_) => {
            return Err(CommandError::Refused(
                "the voice call ended before starting".to_owned(),
            ));
        }
    };
    let (uplink, audio) = mpsc::channel(UPLINK_QUEUE);
    let send = tokio::spawn(upload(connector.clone(), call, audio));
    let mut registered = calls.calls();
    let Some(slot) = registered.get_mut(&handle) else {
        send.abort();
        listen.abort();
        tokio::spawn(async move { request(&connector, VoiceRequest::Hangup { call }).await });
        return Err(CommandError::Refused(
            "the voice call already ended".to_owned(),
        ));
    };
    *slot = Some(Call {
        connector,
        call,
        uplink,
        tasks: [listen, send],
    });
    Ok(handle)
}

#[tauri::command]
pub fn voice_audio(
    calls: State<'_, VoiceCalls>,
    call: u64,
    pcm: String,
) -> Result<(), CommandError> {
    let pcm = STANDARD
        .decode(pcm)
        .map_err(|_| CommandError::BadInput("voice audio must be base64"))?;
    let registered = calls.calls();
    let call = registered
        .get(&call)
        .and_then(Option::as_ref)
        .ok_or_else(|| CommandError::Refused("the voice call has ended".to_owned()))?;
    match call.uplink.try_send(pcm) {
        Ok(()) | Err(mpsc::error::TrySendError::Full(_)) => Ok(()),
        Err(mpsc::error::TrySendError::Closed(_)) => {
            Err(CommandError::Refused("the voice call has ended".to_owned()))
        }
    }
}

#[tauri::command]
pub async fn voice_hangup(calls: State<'_, VoiceCalls>, call: u64) -> Result<(), CommandError> {
    let Some(Some(call)) = calls.calls().remove(&call) else {
        return Ok(());
    };
    call.tasks[1].abort();
    let outcome = request(&call.connector, VoiceRequest::Hangup { call: call.call }).await;
    match outcome {
        Ok(_) | Err(CommandError::Refused(_)) => Ok(()),
        Err(error) => {
            call.tasks[0].abort();
            Err(error)
        }
    }
}

async fn follow(
    connector: Connector,
    bot: BotId,
    events: &Channel<VoiceEventDto>,
    ready: oneshot::Sender<Result<CallId, CommandError>>,
) -> Option<String> {
    let mut client = match connector.connect().await {
        Ok(client) => client,
        Err(error) => {
            let _ = ready.send(Err(error.into()));
            return None;
        }
    };
    let mut stream = match client
        .request_stream::<Voice>(VoiceRequest::Start { bot })
        .await
    {
        Ok((VoiceResponse::Started(call), stream)) => {
            let _ = ready.send(Ok(call));
            stream
        }
        Ok((response, _)) => {
            let _ = ready.send(Err(refused(response)));
            return None;
        }
        Err(error) => {
            let _ = ready.send(Err(client_error(error)));
            return None;
        }
    };
    loop {
        match stream.next().await {
            Some(Ok(event)) => {
                let ended = matches!(event, VoiceEvent::Ended { .. });
                if events.send(event.into()).is_err() || ended {
                    return None;
                }
            }
            Some(Err(error)) => return Some(error.to_string()),
            None => return Some("the daemon closed the voice call".to_owned()),
        }
    }
}

async fn upload(connector: Connector, call: CallId, mut audio: mpsc::Receiver<Vec<u8>>) {
    let Ok(mut client) = connector.connect().await else {
        return;
    };
    while let Some(pcm) = audio.recv().await {
        match client
            .request::<Voice>(VoiceRequest::Audio { call, pcm })
            .await
        {
            Ok(VoiceResponse::Accepted) => {}
            _ => return,
        }
    }
}

async fn request(connector: &Connector, body: VoiceRequest) -> Result<VoiceResponse, CommandError> {
    let mut client = connector.connect().await?;
    match client.request::<Voice>(body).await {
        Ok(VoiceResponse::Error(error)) => Err(rejected(&error)),
        Ok(response) => Ok(response),
        Err(error) => Err(client_error(error)),
    }
}

fn client_error(error: ClientError) -> CommandError {
    if unsupported(&error) {
        CommandError::Refused(UNSUPPORTED.to_owned())
    } else {
        error.into()
    }
}

fn rejected(error: &VoiceError) -> CommandError {
    CommandError::Refused(error.to_string())
}

fn refused(response: VoiceResponse) -> CommandError {
    match response {
        VoiceResponse::Error(error) => rejected(&error),
        _ => CommandError::Unexpected,
    }
}

fn unsupported(error: &ClientError) -> bool {
    match error {
        ClientError::Failure(RequestError::UnsupportedFamily(family)) => *family == FamilyId::VOICE,
        ClientError::Failure(RequestError::FamilyVersionMismatch(mismatch)) => {
            mismatch.family == FamilyId::VOICE
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use mango_protocol::voice::{DEFAULT_MODEL, DEFAULT_VOICE, GEMINI_KEY_ENTRY};

    use super::*;

    #[test]
    fn status_and_events_keep_their_json_shape() {
        let status = VoiceStatusDto::from(VoiceStatus {
            configured: true,
            key_entry: GEMINI_KEY_ENTRY.to_owned(),
            settings: VoiceSettings::default(),
            voices: vec![DEFAULT_VOICE.to_owned()],
            models: vec![DEFAULT_MODEL.to_owned()],
        });
        assert_eq!(
            serde_json::to_value(status).unwrap(),
            serde_json::json!({
                "supported": true,
                "configured": true,
                "keyEntry": "gemini-api-key",
                "voice": "Fola",
                "model": "gemini-live-1",
                "voices": ["Fola"],
                "models": ["gemini-live-1"],
            })
        );
        assert_eq!(
            serde_json::to_value(VoiceEventDto::from(VoiceEvent::Audio(vec![1, 2, 3]))).unwrap(),
            serde_json::json!({"type": "audio", "pcm": "AQID"})
        );
        assert_eq!(
            serde_json::to_value(VoiceEventDto::from(VoiceEvent::Transcript {
                speaker: Speaker::Owner,
                text: "hi".to_owned(),
            }))
            .unwrap(),
            serde_json::json!({"type": "transcript", "speaker": "owner", "text": "hi"})
        );
        assert_eq!(
            serde_json::to_value(VoiceEventDto::from(VoiceEvent::Tool {
                name: "stop_agent".to_owned(),
                running: true,
            }))
            .unwrap(),
            serde_json::json!({"type": "tool", "name": "stop_agent", "running": true})
        );
        assert_eq!(
            serde_json::to_value(VoiceEventDto::from(VoiceEvent::TurnComplete)).unwrap(),
            serde_json::json!({"type": "turnComplete"})
        );
        assert_eq!(
            serde_json::to_value(VoiceEventDto::from(VoiceEvent::Ended { reason: None })).unwrap(),
            serde_json::json!({"type": "ended", "reason": null})
        );
    }

    #[test]
    fn only_voice_family_failures_mean_an_old_daemon() {
        assert!(unsupported(&ClientError::Failure(
            RequestError::UnsupportedFamily(FamilyId::VOICE)
        )));
        assert!(!unsupported(&ClientError::Failure(
            RequestError::UnsupportedFamily(FamilyId::WIDGETS)
        )));
    }
}
