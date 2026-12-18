use std::collections::HashMap;
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use base64::Engine as _;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::{broadcast, mpsc, oneshot};

use crate::driver::{
    AxSnapshot, AxUpdate, DesktopDriver, DriverError, DriverEvent, ExecAction, OverlayCommand,
    PermissionKind, Permissions, SettlePlan, Settled,
};
use crate::frame::{Frame, TileHash};
use crate::geometry::DisplayGeometry;
use crate::voice::{Microphone, VoiceEngine, VoiceModelStatus, VoiceSettings};

pub const PROTOCOL_VERSION: u32 = 1;
const TIMEOUT: Duration = Duration::from_secs(10);

fn timeout_for(request: &HelperRequest) -> Duration {
    match request {
        HelperRequest::RequestPermission { .. } => Duration::from_secs(600),
        HelperRequest::Listen { .. } => Duration::from_secs(180),
        HelperRequest::CaptureStart { .. }
        | HelperRequest::VoiceModels
        | HelperRequest::DownloadVoiceModel { .. }
        | HelperRequest::CancelVoiceModelDownload { .. }
        | HelperRequest::DeleteVoiceModel { .. } => Duration::from_secs(60),
        HelperRequest::Settle { timeout_ms, .. } => {
            Duration::from_millis(*timeout_ms).saturating_add(TIMEOUT)
        }
        _ => TIMEOUT,
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum HelperRequest {
    Hello {
        version: u32,
    },
    CaptureStart {
        fps: u32,
        max_width: u32,
        max_height: u32,
        quality: f32,
    },
    CaptureStop,
    Frame,
    Tiles,
    Settle {
        baseline: String,
        quiet_ms: u64,
        no_change_ms: u64,
        timeout_ms: u64,
    },
    Display,
    Accessibility {
        max_elements: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        since: Option<String>,
    },
    Execute {
        action: ExecAction,
    },
    Overlay {
        command: OverlayCommand,
    },
    AgentActive {
        active: bool,
    },
    Permissions,
    RequestPermission {
        kind: PermissionKind,
    },
    OpenSettings {
        kind: PermissionKind,
    },
    RegisterHotkey {
        keys: Vec<String>,
    },
    Listen {
        on: bool,
        engine: VoiceEngine,
        locale: Option<String>,
        vad_threshold_db: f32,
        silence_ms: u32,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        microphone: String,
    },
    Microphones,
    VoiceModels,
    DownloadVoiceModel {
        engine: VoiceEngine,
    },
    CancelVoiceModelDownload {
        engine: VoiceEngine,
    },
    DeleteVoiceModel {
        engine: VoiceEngine,
    },
    Speak {
        text: String,
    },
    Shutdown,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Envelope {
    pub id: u64,
    #[serde(flatten)]
    pub request: HelperRequest,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Reply {
    pub id: u64,
    pub ok: bool,
    #[serde(default)]
    pub result: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Incoming {
    Reply(Reply),
    Event(DriverEvent),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WireFrame {
    pub seq: u64,
    pub width: u32,
    pub height: u32,
    pub jpeg: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tiles: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WireTiles {
    pub tiles: String,
    #[serde(default)]
    pub changed: bool,
}

impl WireTiles {
    fn hash(&self) -> Result<TileHash, DriverError> {
        base64::engine::general_purpose::STANDARD
            .decode(&self.tiles)
            .ok()
            .and_then(|bytes| TileHash::from_bytes(&bytes))
            .ok_or_else(|| DriverError::Failed("helper sent malformed tiles".into()))
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Hello {
    pub version: u32,
    pub os: String,
    #[serde(default)]
    pub language: Option<String>,
    #[serde(default)]
    pub default_browser: Option<String>,
}

pub fn encode(id: u64, request: &HelperRequest) -> String {
    let mut line = serde_json::to_string(&Envelope {
        id,
        request: request.clone(),
    })
    .unwrap_or_default();
    line.push('\n');
    line
}

pub fn decode(line: &str) -> Option<Incoming> {
    serde_json::from_str(line.trim()).ok()
}

type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Reply>>>>;

#[derive(Debug)]
pub struct HelperDriver {
    next: AtomicU64,
    writer: mpsc::Sender<String>,
    pending: Pending,
    events: broadcast::Sender<DriverEvent>,
    ax: Mutex<Option<AxSnapshot>>,
    dead: Arc<AtomicBool>,
    language: Option<String>,
    default_browser: Option<String>,
    _child: Option<tokio::process::Child>,
}

impl HelperDriver {
    pub async fn spawn(path: &Path) -> Result<Self, DriverError> {
        let mut child = tokio::process::Command::new(path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .kill_on_drop(true)
            .spawn()
            .map_err(|error| DriverError::Unavailable(format!("{}: {error}", path.display())))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| DriverError::Unavailable("helper stdin".into()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| DriverError::Unavailable("helper stdout".into()))?;
        let mut driver = Self::connect(stdout, stdin);
        driver._child = Some(child);
        let hello: Hello = driver
            .call(HelperRequest::Hello {
                version: PROTOCOL_VERSION,
            })
            .await?;
        if hello.version != PROTOCOL_VERSION {
            return Err(DriverError::Unavailable(format!(
                "helper speaks protocol {}, Mango expects {PROTOCOL_VERSION}",
                hello.version
            )));
        }
        driver.language = hello.language;
        driver.default_browser = hello.default_browser;
        Ok(driver)
    }

    pub fn connect<R, W>(reader: R, writer: W) -> Self
    where
        R: AsyncRead + Unpin + Send + 'static,
        W: AsyncWrite + Unpin + Send + 'static,
    {
        let pending: Pending = Arc::default();
        let events = broadcast::channel(256).0;
        let (lines, mut outgoing) = mpsc::channel::<String>(64);
        tokio::spawn(async move {
            let mut writer = writer;
            while let Some(line) = outgoing.recv().await {
                if writer.write_all(line.as_bytes()).await.is_err() || writer.flush().await.is_err()
                {
                    break;
                }
            }
        });
        let route_pending = pending.clone();
        let route_events = events.clone();
        let dead = Arc::new(AtomicBool::new(false));
        let route_dead = dead.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(reader).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                match decode(&line) {
                    Some(Incoming::Reply(reply)) => {
                        let waiter = route_pending
                            .lock()
                            .unwrap_or_else(PoisonError::into_inner)
                            .remove(&reply.id);
                        if let Some(waiter) = waiter {
                            let _ = waiter.send(reply);
                        }
                    }
                    Some(Incoming::Event(event)) => {
                        let _ = route_events.send(event);
                    }
                    None => {}
                }
            }
            route_dead.store(true, Ordering::SeqCst);
            route_pending
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .clear();
            let _ = route_events.send(DriverEvent::Error {
                message: "The Live Control helper stopped".into(),
            });
        });
        Self {
            next: AtomicU64::new(1),
            writer: lines,
            pending,
            events,
            ax: Mutex::new(None),
            dead,
            language: None,
            default_browser: None,
            _child: None,
        }
    }

    pub async fn call<T: DeserializeOwned>(
        &self,
        request: HelperRequest,
    ) -> Result<T, DriverError> {
        if self.dead.load(Ordering::SeqCst) {
            return Err(DriverError::Unavailable(
                "the Live Control helper is not running".into(),
            ));
        }
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let limit = timeout_for(&request);
        let (sender, receiver) = oneshot::channel();
        self.pending
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(id, sender);
        let gone = || DriverError::Unavailable("the Live Control helper is not running".into());
        self.writer
            .send(encode(id, &request))
            .await
            .map_err(|_| gone())?;
        let reply = tokio::time::timeout(limit, receiver)
            .await
            .map_err(|_| {
                self.pending
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .remove(&id);
                DriverError::Failed("the Live Control helper did not answer".into())
            })?
            .map_err(|_| gone())?;
        if !reply.ok {
            let message = reply.error.unwrap_or_else(|| "unknown helper error".into());
            return Err(if let Some(kind) = message.strip_prefix("permission:") {
                DriverError::Permission(permission_name(kind.trim()))
            } else if let Some(id) = message.strip_prefix("stale:") {
                DriverError::Stale(id.trim().parse().unwrap_or_default())
            } else {
                DriverError::Failed(message)
            });
        }
        serde_json::from_value(reply.result)
            .map_err(|error| DriverError::Failed(format!("helper reply: {error}")))
    }

    async fn unit(&self, request: HelperRequest) -> Result<(), DriverError> {
        self.call::<Value>(request).await.map(|_| ())
    }
}

fn permission_name(kind: &str) -> &'static str {
    match kind {
        "screen_recording" => "Screen Recording",
        "accessibility" => "Accessibility",
        "microphone" => "Microphone",
        "speech_recognition" => "Speech Recognition",
        _ => "A macOS",
    }
}

#[async_trait::async_trait]
impl DesktopDriver for HelperDriver {
    fn name(&self) -> &'static str {
        "macos"
    }

    fn alive(&self) -> bool {
        !self.dead.load(Ordering::SeqCst) && !self.writer.is_closed()
    }

    fn language(&self) -> Option<&str> {
        self.language.as_deref()
    }

    fn default_browser(&self) -> Option<&str> {
        self.default_browser.as_deref()
    }

    fn subscribe(&self) -> broadcast::Receiver<DriverEvent> {
        self.events.subscribe()
    }

    async fn frame(&self) -> Result<Frame, DriverError> {
        let wire: WireFrame = self.call(HelperRequest::Frame).await?;
        let jpeg = base64::engine::general_purpose::STANDARD
            .decode(&wire.jpeg)
            .map_err(|error| DriverError::Failed(format!("frame: {error}")))?;
        let frame = Frame::from_jpeg(wire.seq, jpeg)
            .map_err(|error| DriverError::Failed(error.to_string()))?;
        Ok(match wire.tiles {
            Some(tiles) => frame.with_tiles(
                WireTiles {
                    tiles,
                    changed: false,
                }
                .hash()?,
            ),
            None => frame,
        })
    }

    async fn tiles(&self) -> Result<TileHash, DriverError> {
        self.call::<WireTiles>(HelperRequest::Tiles).await?.hash()
    }

    async fn settle(
        &self,
        baseline: TileHash,
        plan: SettlePlan,
    ) -> Result<Option<Settled>, DriverError> {
        let millis =
            |duration: std::time::Duration| u64::try_from(duration.as_millis()).unwrap_or(u64::MAX);
        let reply: WireTiles = self
            .call(HelperRequest::Settle {
                baseline: base64::engine::general_purpose::STANDARD.encode(baseline.as_bytes()),
                quiet_ms: millis(plan.quiet),
                no_change_ms: millis(plan.no_change),
                timeout_ms: millis(plan.timeout),
            })
            .await?;
        Ok(Some(Settled {
            hash: reply.hash()?,
            changed: reply.changed,
        }))
    }

    async fn display(&self) -> Result<DisplayGeometry, DriverError> {
        self.call(HelperRequest::Display).await
    }

    async fn accessibility(&self) -> Result<AxSnapshot, DriverError> {
        let cached = self
            .ax
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        let update: AxUpdate = self
            .call(HelperRequest::Accessibility {
                max_elements: 150,
                since: cached.as_ref().map(|snapshot| snapshot.token.clone()),
            })
            .await?;
        let snapshot = match update.apply(cached.as_ref()) {
            Some(snapshot) => snapshot,
            None => self
                .call::<AxUpdate>(HelperRequest::Accessibility {
                    max_elements: 150,
                    since: None,
                })
                .await?
                .apply(None)
                .ok_or_else(|| {
                    DriverError::Failed("helper sent an AX diff without a base".into())
                })?,
        };
        *self.ax.lock().unwrap_or_else(PoisonError::into_inner) = Some(snapshot.clone());
        Ok(snapshot)
    }

    async fn execute(&self, action: &ExecAction) -> Result<(), DriverError> {
        self.unit(HelperRequest::Execute {
            action: action.clone(),
        })
        .await
    }

    async fn overlay(&self, command: &OverlayCommand) -> Result<(), DriverError> {
        self.unit(HelperRequest::Overlay {
            command: command.clone(),
        })
        .await
    }

    async fn set_agent_active(&self, active: bool) -> Result<(), DriverError> {
        self.unit(HelperRequest::AgentActive { active }).await
    }

    async fn permissions(&self) -> Permissions {
        self.call(HelperRequest::Permissions)
            .await
            .unwrap_or_default()
    }

    async fn request_permission(&self, kind: PermissionKind) -> Result<(), DriverError> {
        self.unit(HelperRequest::RequestPermission { kind }).await
    }

    async fn open_permission_settings(&self, kind: PermissionKind) -> Result<(), DriverError> {
        self.unit(HelperRequest::OpenSettings { kind }).await
    }

    async fn listen(&self, on: bool, settings: VoiceSettings) -> Result<(), DriverError> {
        self.unit(HelperRequest::Listen {
            on,
            engine: settings.engine,
            locale: settings.language.locale().map(str::to_owned),
            vad_threshold_db: settings.vad_threshold_db(),
            silence_ms: settings.silence_ms(),
            microphone: settings.microphone.clone(),
        })
        .await
    }

    async fn speak(&self, text: &str) -> Result<(), DriverError> {
        self.unit(HelperRequest::Speak {
            text: text.to_owned(),
        })
        .await
    }

    async fn microphones(&self) -> Result<Vec<Microphone>, DriverError> {
        self.call(HelperRequest::Microphones).await
    }

    async fn voice_models(&self) -> Vec<VoiceModelStatus> {
        match self.call(HelperRequest::VoiceModels).await {
            Ok(models) => models,
            Err(error) => crate::voice::unavailable_everywhere(&error.to_string()),
        }
    }

    async fn register_hotkey(&self, keys: Vec<String>) -> Result<(), DriverError> {
        self.unit(HelperRequest::RegisterHotkey { keys }).await
    }

    async fn download_voice_model(&self, engine: VoiceEngine) -> Result<(), DriverError> {
        self.unit(HelperRequest::DownloadVoiceModel { engine })
            .await
    }

    async fn cancel_voice_model_download(&self, engine: VoiceEngine) -> Result<(), DriverError> {
        self.unit(HelperRequest::CancelVoiceModelDownload { engine })
            .await
    }

    async fn delete_voice_model(&self, engine: VoiceEngine) -> Result<(), DriverError> {
        self.unit(HelperRequest::DeleteVoiceModel { engine }).await
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn hello_reads_the_language_and_default_browser_the_helper_sends() {
        let hello: Hello = serde_json::from_str(
            r#"{"version":1,"os":"macOS 26","language":"es-MX","defaultBrowser":"Dia"}"#,
        )
        .unwrap();
        assert_eq!(hello.language.as_deref(), Some("es-MX"));
        assert_eq!(hello.default_browser.as_deref(), Some("Dia"));
    }

    use super::*;
    use crate::geometry::Point;
    use crate::protocol::{AnnotationKind, MouseButton};
    use crate::speech::SpeechEvent;
    use crate::voice::ModelState;

    #[test]
    fn requests_are_one_json_object_per_line() {
        let line = encode(
            7,
            &HelperRequest::Execute {
                action: ExecAction::Click {
                    at: Point { x: 10.5, y: -20.0 },
                    button: MouseButton::Left,
                    count: 2,
                    element: Some(crate::driver::ElementRef {
                        token: "s4".into(),
                        id: 9,
                    }),
                },
            },
        );
        assert!(line.ends_with('\n'));
        assert_eq!(line.matches('\n').count(), 1);
        let value: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(
            value,
            serde_json::json!({"id": 7, "op": "execute", "action": {"op": "click", "at": {"x": 10.5, "y": -20.0}, "button": "left", "count": 2, "element": {"token": "s4", "id": 9}}})
        );
        let overlay = encode(
            8,
            &HelperRequest::Overlay {
                command: OverlayCommand::Annotate {
                    id: 3,
                    kind: AnnotationKind::Callout,
                    rect: crate::geometry::Rect {
                        x: 1.0,
                        y: 2.0,
                        w: 3.0,
                        h: 4.0,
                    },
                    label: Some("Inbox".into()),
                    color: None,
                    text_color: Some("#fff".into()),
                    background: None,
                    ttl_ms: Some(4000),
                },
            },
        );
        let value: Value = serde_json::from_str(&overlay).unwrap();
        assert_eq!(value["command"]["op"], "annotate");
        assert_eq!(value["command"]["kind"], "callout");
        assert_eq!(value["command"]["ttl_ms"], 4000);
        let listen: Value = serde_json::from_str(&encode(
            9,
            &HelperRequest::Listen {
                on: true,
                engine: VoiceEngine::WhisperLargeV3Turbo,
                locale: Some("es-ES".into()),
                vad_threshold_db: -45.0,
                silence_ms: 600,
                microphone: String::new(),
            },
        ))
        .unwrap();
        assert_eq!(listen["engine"], "whisper_large_v3_turbo");
    }

    #[test]
    fn helper_lines_decode_into_replies_and_events() {
        assert_eq!(
            decode(r#"{"id":3,"ok":false,"error":"permission:accessibility"}"#),
            Some(Incoming::Reply(Reply {
                id: 3,
                ok: false,
                result: Value::Null,
                error: Some("permission:accessibility".into())
            }))
        );
        assert_eq!(
            decode(r#"{"event":"speech","kind":"partial","text":"entra a mi correo"}"#),
            Some(Incoming::Event(DriverEvent::Speech(SpeechEvent::Partial {
                text: "entra a mi correo".into()
            })))
        );
        assert_eq!(
            decode(r#"{"event":"speech","kind":"began"}"#),
            Some(Incoming::Event(DriverEvent::Speech(SpeechEvent::Began)))
        );
        assert_eq!(
            decode(r#"{"event":"user_input","at":{"x":1.0,"y":2.0}}"#),
            Some(Incoming::Event(DriverEvent::UserInput {
                at: Point { x: 1.0, y: 2.0 }
            }))
        );
        assert_eq!(
            decode(r#"{"event":"kill_switch"}"#),
            Some(Incoming::Event(DriverEvent::KillSwitch))
        );
        assert_eq!(
            decode(
                r#"{"event":"voice_model","engine":"whisper_large_v3_turbo","state":"downloading","progress":0.25}"#
            ),
            Some(Incoming::Event(DriverEvent::VoiceModel(VoiceModelStatus {
                engine: VoiceEngine::WhisperLargeV3Turbo,
                state: ModelState::Downloading { progress: 0.25 }
            })))
        );
        assert_eq!(
            decode(r#"{"event":"annotation_dismissed","id":4}"#),
            Some(Incoming::Event(DriverEvent::AnnotationDismissed { id: 4 }))
        );
        assert_eq!(decode("garbage"), None);
    }

    #[tokio::test]
    async fn a_helper_that_exits_is_reported_dead_and_fails_fast() {
        let (driver_side, helper_side) = tokio::io::duplex(1 << 10);
        let (driver_read, driver_write) = tokio::io::split(driver_side);
        let driver = HelperDriver::connect(driver_read, driver_write);
        assert!(driver.alive());
        drop(helper_side);
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while driver.alive() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert!(matches!(
            driver.call::<Value>(HelperRequest::Display).await,
            Err(DriverError::Unavailable(_))
        ));
    }

    #[tokio::test]
    async fn driver_round_trips_calls_and_events_over_ndjson() {
        let (driver_side, helper_side) = tokio::io::duplex(1 << 16);
        let (driver_read, driver_write) = tokio::io::split(driver_side);
        let (helper_read, mut helper_write) = tokio::io::split(helper_side);
        let driver = HelperDriver::connect(driver_read, driver_write);
        let mut events = driver.subscribe();
        let frame = Frame::solid(4, 64, 36, [200, 10, 10]);
        let jpeg = base64::engine::general_purpose::STANDARD.encode(&frame.jpeg);
        let tiles = base64::engine::general_purpose::STANDARD.encode(frame.hash().as_bytes());
        let expected = frame.hash();
        let native = TileHash::from_bytes(&[7; 256]).unwrap();
        let native_tiles = base64::engine::general_purpose::STANDARD.encode(native.as_bytes());
        tokio::spawn(async move {
            let mut lines = BufReader::new(helper_read).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let envelope: Envelope = serde_json::from_str(&line).unwrap();
                let reply = match envelope.request {
                    HelperRequest::Frame => {
                        serde_json::json!({"id": envelope.id, "ok": true, "result": {"seq": 4, "width": 64, "height": 36, "jpeg": jpeg, "tiles": native_tiles}})
                    }
                    HelperRequest::Permissions => {
                        serde_json::json!({"id": envelope.id, "ok": true, "result": {"screenRecording": "granted", "accessibility": "denied", "microphone": "not_determined", "speechRecognition": "granted"}})
                    }
                    HelperRequest::Execute {
                        action: ExecAction::OpenApp { .. },
                    } => {
                        serde_json::json!({"id": envelope.id, "ok": false, "error": "permission:accessibility"})
                    }
                    HelperRequest::Execute { .. } => {
                        serde_json::json!({"id": envelope.id, "ok": false, "error": "stale:9"})
                    }
                    HelperRequest::Tiles | HelperRequest::Settle { .. } => {
                        serde_json::json!({"id": envelope.id, "ok": true, "result": {"tiles": tiles, "changed": true}})
                    }
                    HelperRequest::Accessibility { since: None, .. } => {
                        serde_json::json!({"id": envelope.id, "ok": true, "result": {"token": "s1", "app": "Mail", "full": [{"id": 1, "role": "AXButton", "label": "Inbox", "rect": {"x": 0, "y": 0, "w": 1, "h": 1}}]}})
                    }
                    HelperRequest::Accessibility {
                        since: Some(base), ..
                    } => {
                        serde_json::json!({"id": envelope.id, "ok": true, "result": {"token": "s2", "base": base, "app": "Mail", "+": [{"id": 2, "role": "AXButton", "label": "Send", "rect": {"x": 0, "y": 0, "w": 1, "h": 1}}]}})
                    }
                    _ => serde_json::json!({"id": envelope.id, "ok": true, "result": null}),
                };
                let mut out = reply.to_string();
                out.push('\n');
                helper_write
                    .write_all(b"{\"event\":\"kill_switch\"}\n")
                    .await
                    .unwrap();
                helper_write.write_all(out.as_bytes()).await.unwrap();
            }
        });
        let received = driver.frame().await.unwrap();
        assert_eq!((received.seq, received.width, received.height), (4, 64, 36));
        assert_eq!(received.hash(), native);
        assert!(received.hash().differs(&frame.hash()));
        let permissions = driver.permissions().await;
        assert!(!permissions.can_act());
        assert_eq!(
            driver
                .execute(&ExecAction::OpenApp {
                    name: "Mail".into()
                })
                .await,
            Err(DriverError::Permission("Accessibility"))
        );
        assert_eq!(
            driver
                .execute(&ExecAction::Menu {
                    path: vec!["File".into()]
                })
                .await,
            Err(DriverError::Stale(9))
        );
        assert_eq!(driver.tiles().await.unwrap(), expected);
        let plan = SettlePlan {
            quiet: std::time::Duration::from_millis(100),
            no_change: std::time::Duration::from_millis(300),
            timeout: std::time::Duration::from_millis(1500),
            poll: std::time::Duration::from_millis(25),
        };
        assert_eq!(
            driver
                .settle(expected, plan)
                .await
                .unwrap()
                .map(|settled| settled.hash),
            Some(expected)
        );
        let first = driver.accessibility().await.unwrap();
        assert_eq!((first.token.as_str(), first.elements.len()), ("s1", 1));
        let second = driver.accessibility().await.unwrap();
        assert_eq!(second.token, "s2");
        assert_eq!(second.elements.len(), 2);
        driver.set_agent_active(true).await.unwrap();
        assert_eq!(events.recv().await.unwrap(), DriverEvent::KillSwitch);
    }
}
