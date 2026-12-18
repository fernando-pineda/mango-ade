use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;

use crate::frame::{Frame, Settle, SettleDetector, TileHash};
use crate::geometry::{DisplayGeometry, Point, Rect};
use crate::protocol::{AnnotationKind, MouseButton, TypeMethod};
use crate::speech::SpeechEvent;
use crate::voice::{VoiceModelStatus, VoiceSettings};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AxElement {
    pub id: u32,
    pub role: String,
    #[serde(default)]
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    pub rect: Rect,
    #[serde(default)]
    pub secure: bool,
    #[serde(default = "enabled")]
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub focused: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub selected: bool,
}

fn enabled() -> bool {
    true
}

fn is_false(value: &bool) -> bool {
    !*value
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct AxSnapshot {
    #[serde(default)]
    pub token: String,
    #[serde(default)]
    pub app: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window_id: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default)]
    pub elements: Vec<AxElement>,
}

impl AxSnapshot {
    pub fn element(&self, id: u32) -> Option<&AxElement> {
        self.elements.iter().find(|element| element.id == id)
    }

    pub fn focused(&self) -> Option<&AxElement> {
        self.elements.iter().find(|element| element.focused)
    }

    pub fn hit(&self, at: Point) -> Option<&AxElement> {
        self.elements
            .iter()
            .filter(|element| {
                let rect = element.rect;
                at.x >= rect.x
                    && at.x <= rect.x + rect.w
                    && at.y >= rect.y
                    && at.y <= rect.y + rect.h
            })
            .min_by(|left, right| {
                (left.rect.w * left.rect.h).total_cmp(&(right.rect.w * right.rect.h))
            })
    }

    pub fn reference(&self, id: u32) -> Option<ElementRef> {
        self.element(id).map(|_| ElementRef {
            token: self.token.clone(),
            id,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ElementRef {
    pub token: String,
    pub id: u32,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct AxUpdate {
    pub token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
    #[serde(default)]
    pub app: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window_id: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub full: Option<Vec<AxElement>>,
    #[serde(default, rename = "+")]
    pub added: Vec<AxElement>,
    #[serde(default, rename = "-")]
    pub removed: Vec<u32>,
    #[serde(default, rename = "~")]
    pub changed: Vec<AxElement>,
}

impl AxUpdate {
    pub fn apply(self, cache: Option<&AxSnapshot>) -> Option<AxSnapshot> {
        let mut elements = match (self.full, self.base.as_deref(), cache) {
            (Some(full), _, _) => full,
            (None, Some(base), Some(cache)) if cache.token == base => cache.elements.clone(),
            _ => return None,
        };
        elements.retain(|element| !self.removed.contains(&element.id));
        for changed in self.changed {
            if let Some(slot) = elements.iter_mut().find(|element| element.id == changed.id) {
                *slot = changed;
            }
        }
        elements.extend(self.added);
        Some(AxSnapshot {
            token: self.token,
            app: self.app,
            window_id: self.window_id,
            window: self.window,
            url: self.url,
            elements,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionKind {
    ScreenRecording,
    Accessibility,
    Microphone,
    SpeechRecognition,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionState {
    Granted,
    Denied,
    #[default]
    NotDetermined,
    NotRequired,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Permissions {
    pub screen_recording: PermissionState,
    pub accessibility: PermissionState,
    pub microphone: PermissionState,
    pub speech_recognition: PermissionState,
}

impl Permissions {
    pub fn not_required() -> Self {
        Self {
            screen_recording: PermissionState::NotRequired,
            accessibility: PermissionState::NotRequired,
            microphone: PermissionState::NotRequired,
            speech_recognition: PermissionState::NotRequired,
        }
    }

    pub fn can_act(&self) -> bool {
        [self.screen_recording, self.accessibility]
            .iter()
            .all(|state| {
                matches!(
                    state,
                    PermissionState::Granted | PermissionState::NotRequired
                )
            })
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum ExecAction {
    Click {
        at: Point,
        button: MouseButton,
        count: u8,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        element: Option<ElementRef>,
    },
    Move {
        at: Point,
    },
    Drag {
        from: Point,
        to: Point,
    },
    Scroll {
        at: Point,
        dx: f64,
        dy: f64,
    },
    Type {
        text: String,
        method: TypeMethod,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        element: Option<ElementRef>,
    },
    Hotkey {
        keys: Vec<String>,
    },
    OpenApp {
        name: String,
    },
    OpenUrl {
        url: String,
    },
    Menu {
        path: Vec<String>,
    },
    QuitApp {
        name: String,
    },
    Volume {
        percent: u32,
    },
    Brightness {
        percent: u32,
    },
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum OverlayCommand {
    Annotate {
        id: u64,
        kind: AnnotationKind,
        rect: Rect,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        color: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        text_color: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        background: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ttl_ms: Option<u64>,
    },
    Dismiss {
        id: u64,
    },
    Clear,
    Hud {
        state: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        detail: Option<String>,
    },
    Hide,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum DriverEvent {
    UserInput { at: Point },
    AnnotationDismissed { id: u64 },
    KillSwitch,
    Hotkey,
    Speech(SpeechEvent),
    Level { rms: f32 },
    VoiceModel(VoiceModelStatus),
    Error { message: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Settled {
    pub hash: TileHash,
    pub changed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SettlePlan {
    pub quiet: std::time::Duration,
    pub no_change: std::time::Duration,
    pub timeout: std::time::Duration,
    pub poll: std::time::Duration,
}

#[derive(Debug, Clone, thiserror::Error, PartialEq, Eq)]
pub enum DriverError {
    #[error("the screen changed since element {0} was seen; look again")]
    Stale(u32),
    #[error("{0} permission is missing")]
    Permission(&'static str),
    #[error("desktop driver is unavailable: {0}")]
    Unavailable(String),
    #[error("desktop action failed: {0}")]
    Failed(String),
    #[error("{0} is not supported by this driver")]
    Unsupported(&'static str),
}

#[async_trait::async_trait]
pub trait DesktopDriver: Send + Sync + 'static {
    fn name(&self) -> &'static str;
    fn alive(&self) -> bool {
        true
    }
    fn language(&self) -> Option<&str> {
        None
    }
    fn default_browser(&self) -> Option<&str> {
        None
    }
    fn subscribe(&self) -> broadcast::Receiver<DriverEvent>;
    async fn frame(&self) -> Result<Frame, DriverError>;
    async fn tiles(&self) -> Result<TileHash, DriverError> {
        Ok(self.frame().await?.hash())
    }
    async fn settle(
        &self,
        baseline: TileHash,
        plan: SettlePlan,
    ) -> Result<Option<Settled>, DriverError> {
        let mut detector = SettleDetector::new(baseline, plan.quiet, plan.no_change, plan.timeout);
        let started = tokio::time::Instant::now();
        loop {
            tokio::time::sleep(plan.poll).await;
            let hash = self.tiles().await?;
            if let Settle::Settled { changed } = detector.feed(hash, started.elapsed()) {
                return Ok(Some(Settled { hash, changed }));
            }
        }
    }
    async fn display(&self) -> Result<DisplayGeometry, DriverError>;
    async fn accessibility(&self) -> Result<AxSnapshot, DriverError>;
    async fn execute(&self, action: &ExecAction) -> Result<(), DriverError>;
    async fn overlay(&self, command: &OverlayCommand) -> Result<(), DriverError>;
    async fn set_agent_active(&self, active: bool) -> Result<(), DriverError>;
    async fn permissions(&self) -> Permissions;
    async fn request_permission(&self, kind: PermissionKind) -> Result<(), DriverError>;
    async fn open_permission_settings(&self, kind: PermissionKind) -> Result<(), DriverError>;
    async fn listen(&self, on: bool, settings: VoiceSettings) -> Result<(), DriverError> {
        let _ = (on, settings);
        Err(DriverError::Unsupported("on-device speech"))
    }
    async fn speak(&self, text: &str) -> Result<(), DriverError> {
        let _ = text;
        Err(DriverError::Unsupported("on-device speech output"))
    }
    async fn microphones(&self) -> Result<Vec<crate::voice::Microphone>, DriverError> {
        Ok(Vec::new())
    }
    async fn voice_models(&self) -> Vec<VoiceModelStatus> {
        crate::voice::unavailable_everywhere("On-device voice needs the macOS helper")
    }
    async fn download_voice_model(
        &self,
        engine: crate::voice::VoiceEngine,
    ) -> Result<(), DriverError> {
        let _ = engine;
        Err(DriverError::Unsupported("voice model download"))
    }
    async fn cancel_voice_model_download(
        &self,
        engine: crate::voice::VoiceEngine,
    ) -> Result<(), DriverError> {
        let _ = engine;
        Err(DriverError::Unsupported("voice model download"))
    }
    async fn delete_voice_model(
        &self,
        engine: crate::voice::VoiceEngine,
    ) -> Result<(), DriverError> {
        let _ = engine;
        Err(DriverError::Unsupported("voice model removal"))
    }
    async fn register_hotkey(&self, keys: Vec<String>) -> Result<(), DriverError> {
        let _ = keys;
        Err(DriverError::Unsupported("global hotkeys"))
    }
}

pub fn settings_url(kind: PermissionKind) -> &'static str {
    match kind {
        PermissionKind::ScreenRecording => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
        }
        PermissionKind::Accessibility => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
        }
        PermissionKind::Microphone => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
        }
        PermissionKind::SpeechRecognition => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition"
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn element(id: u32, label: &str) -> AxElement {
        AxElement {
            id,
            role: "AXButton".into(),
            label: label.into(),
            value: None,
            rect: Rect::default(),
            secure: false,
            enabled: true,
            focused: false,
            selected: false,
        }
    }

    #[test]
    fn new_actions_reach_the_helper_by_name() {
        let wire = |action: &ExecAction| serde_json::to_value(action).unwrap();
        assert_eq!(
            wire(&ExecAction::QuitApp {
                name: "Spotify".into()
            }),
            serde_json::json!({"op": "quit_app", "name": "Spotify"})
        );
        assert_eq!(
            wire(&ExecAction::Volume { percent: 30 }),
            serde_json::json!({"op": "volume", "percent": 30})
        );
        assert_eq!(
            wire(&ExecAction::Brightness { percent: 80 }),
            serde_json::json!({"op": "brightness", "percent": 80})
        );
    }

    #[test]
    fn diffs_apply_on_the_matching_snapshot_only() {
        let full = AxUpdate {
            token: "s1".into(),
            app: "Mail".into(),
            window_id: Some(42),
            full: Some(vec![element(1, "Inbox"), element(2, "Compose")]),
            ..AxUpdate::default()
        };
        let first = full.apply(None).unwrap();
        assert_eq!(first.token, "s1");
        let diff: AxUpdate = serde_json::from_str(
            r#"{"token":"s2","base":"s1","app":"Mail","window_id":42,"+":[{"id":3,"role":"AXButton","label":"Send","rect":{"x":0,"y":0,"w":1,"h":1}}],"-":[1],"~":[{"id":2,"role":"AXButton","label":"Compose new","rect":{"x":0,"y":0,"w":1,"h":1}}]}"#,
        )
        .unwrap();
        let second = diff.clone().apply(Some(&first)).unwrap();
        assert_eq!(second.token, "s2");
        let labels: Vec<&str> = second
            .elements
            .iter()
            .map(|element| element.label.as_str())
            .collect();
        assert_eq!(labels, ["Compose new", "Send"]);
        assert_eq!(
            second.reference(3),
            Some(ElementRef {
                token: "s2".into(),
                id: 3
            })
        );
        assert_eq!(second.reference(1), None);
        assert!(diff.apply(Some(&second)).is_none());
    }
}
