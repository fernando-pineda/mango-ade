use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    #[default]
    Act,
    Guide,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MouseButton {
    #[default]
    Left,
    Right,
    Middle,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TypeMethod {
    #[default]
    Auto,
    Paste,
    Keys,
}

#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct Target {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub element: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
}

impl Target {
    pub fn element(id: u32) -> Self {
        Self {
            element: Some(id),
            x: None,
            y: None,
        }
    }

    pub fn at(x: f64, y: f64) -> Self {
        Self {
            element: None,
            x: Some(x),
            y: Some(y),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AnnotationKind {
    #[default]
    Box,
    Circle,
    Arrow,
    Callout,
    Note,
    Scoreboard,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Annotation {
    #[serde(default)]
    pub kind: AnnotationKind,
    #[serde(flatten)]
    pub target: Target,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub w: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub h: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ttl_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Action {
    Click {
        #[serde(flatten)]
        target: Target,
        #[serde(default)]
        button: MouseButton,
        #[serde(default = "one")]
        count: u8,
    },
    Move {
        #[serde(flatten)]
        target: Target,
    },
    Drag {
        from_x: f64,
        from_y: f64,
        to_x: f64,
        to_y: f64,
    },
    Scroll {
        #[serde(flatten)]
        target: Target,
        #[serde(default)]
        dx: f64,
        #[serde(default)]
        dy: f64,
    },
    Type {
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        element: Option<u32>,
        #[serde(default)]
        method: TypeMethod,
    },
    Hotkey {
        keys: Vec<String>,
    },
    OpenApp {
        name: String,
    },
    QuitApp {
        name: String,
    },
    OpenUrl {
        url: String,
    },
    Menu {
        path: Vec<String>,
    },
    SetVolume {
        percent: u32,
    },
    SetBrightness {
        percent: u32,
    },
    Wait {
        ms: u64,
    },
    Annotate(Annotation),
    ClearAnnotations,
    Speak {
        text: String,
    },
    Done {
        #[serde(default)]
        summary: String,
    },
}

fn one() -> u8 {
    1
}

impl Action {
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Click { .. } => "click",
            Self::Move { .. } => "move",
            Self::Drag { .. } => "drag",
            Self::Scroll { .. } => "scroll",
            Self::Type { .. } => "type",
            Self::Hotkey { .. } => "hotkey",
            Self::OpenApp { .. } => "open_app",
            Self::QuitApp { .. } => "quit_app",
            Self::OpenUrl { .. } => "open_url",
            Self::Menu { .. } => "menu",
            Self::SetVolume { .. } => "set_volume",
            Self::SetBrightness { .. } => "set_brightness",
            Self::Wait { .. } => "wait",
            Self::Annotate(_) => "annotate",
            Self::ClearAnnotations => "clear_annotations",
            Self::Speak { .. } => "speak",
            Self::Done { .. } => "done",
        }
    }

    pub fn is_input(&self) -> bool {
        matches!(
            self,
            Self::Click { .. }
                | Self::Move { .. }
                | Self::Drag { .. }
                | Self::Scroll { .. }
                | Self::Type { .. }
                | Self::Hotkey { .. }
                | Self::OpenApp { .. }
                | Self::QuitApp { .. }
                | Self::OpenUrl { .. }
                | Self::Menu { .. }
                | Self::SetVolume { .. }
                | Self::SetBrightness { .. }
        )
    }

    pub fn target_element(&self) -> Option<u32> {
        match self {
            Self::Click { target, .. } | Self::Move { target } | Self::Scroll { target, .. } => {
                target.element
            }
            Self::Type { element, .. } => *element,
            Self::Annotate(annotation) => annotation.target.element,
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct ModelReply {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub say: Option<String>,
    #[serde(default)]
    pub actions: Vec<Action>,
    #[serde(default)]
    pub rejected: usize,
    #[serde(default)]
    pub look: bool,
}

pub const OCR_BASE: u32 = 9000;

pub fn ocr_token(id: u32) -> Option<String> {
    id.checked_sub(OCR_BASE).map(|index| format!("@v{index}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ocr_references_become_tokens() {
        assert_eq!(ocr_token(OCR_BASE + 3).as_deref(), Some("@v3"));
        assert_eq!(ocr_token(4), None);
    }

    #[test]
    fn guide_classification() {
        assert!(Action::OpenUrl { url: "x".into() }.is_input());
        assert!(Action::QuitApp { name: "x".into() }.is_input());
        assert!(Action::SetVolume { percent: 30 }.is_input());
        assert_eq!(
            Action::SetBrightness { percent: 30 }.kind(),
            "set_brightness"
        );
        assert!(!Action::Annotate(Annotation::default()).is_input());
        assert!(!Action::Speak { text: "hi".into() }.is_input());
    }
}
