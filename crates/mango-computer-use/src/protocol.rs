use serde::{Deserialize, Serialize};
use serde_json::Value;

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

#[derive(Debug, Clone, thiserror::Error, PartialEq, Eq)]
pub enum ReplyError {
    #[error("the model reply is not JSON: {0}")]
    NotJson(String),
    #[error("the model reply has no actions")]
    Empty,
}

pub const OCR_BASE: u32 = 9000;

pub fn ocr_token(id: u32) -> Option<String> {
    id.checked_sub(OCR_BASE).map(|index| format!("@v{index}"))
}

fn element_id(value: &Value) -> Option<Value> {
    let text = value.as_str()?.trim();
    if let Some(index) = text.strip_prefix("@v") {
        return index
            .parse::<u32>()
            .ok()
            .map(|index| Value::from(OCR_BASE + index));
    }
    text.trim_start_matches(['#', 'e'])
        .parse::<u32>()
        .ok()
        .map(Value::from)
}

pub fn parse_reply(raw: &str) -> Result<ModelReply, ReplyError> {
    let body = strip_fences(raw);
    let value: Value =
        serde_json::from_str(body).map_err(|error| ReplyError::NotJson(error.to_string()))?;
    let mut look = false;
    let (say, items) = match value {
        Value::Array(items) => (None, items),
        Value::Object(mut object) => {
            look = object
                .remove("look")
                .and_then(|value| value.as_bool())
                .unwrap_or(false);
            let say = object
                .remove("say")
                .or_else(|| object.remove("thought"))
                .and_then(|value| value.as_str().map(str::to_owned));
            match object.remove("actions") {
                Some(Value::Array(items)) => (say, items),
                Some(single @ Value::Object(_)) => (say, vec![single]),
                _ if object.contains_key("type") => (say, vec![Value::Object(object)]),
                _ => (say, Vec::new()),
            }
        }
        _ => return Err(ReplyError::Empty),
    };
    let mut reply = ModelReply {
        say,
        look,
        ..ModelReply::default()
    };
    for item in items {
        match serde_json::from_value::<Action>(normalize(item)) {
            Ok(action) => reply.actions.push(action),
            Err(_) => reply.rejected += 1,
        }
    }
    if reply.actions.is_empty() && reply.say.is_none() && !reply.look {
        return Err(ReplyError::Empty);
    }
    Ok(reply)
}

fn strip_fences(raw: &str) -> &str {
    let trimmed = raw.trim();
    let Some(rest) = trimmed.strip_prefix("```") else {
        return trimmed;
    };
    let rest = rest.trim_start_matches(|character: char| character.is_ascii_alphabetic());
    rest.strip_suffix("```").unwrap_or(rest).trim()
}

fn normalize(mut item: Value) -> Value {
    let Some(object) = item.as_object_mut() else {
        return item;
    };
    if let Some(Value::String(kind)) = object.get("type") {
        let kind = kind.to_ascii_lowercase().replace(['-', ' '], "_");
        let kind = match kind.as_str() {
            "double_click" => {
                object.insert("count".into(), Value::from(2));
                "click".to_owned()
            }
            "key" | "keypress" | "press" => "hotkey".to_owned(),
            "open" | "launch" => "open_app".to_owned(),
            "navigate" | "goto" => "open_url".to_owned(),
            other => other.to_owned(),
        };
        object.insert("type".into(), Value::String(kind));
    }
    for key in ["point", "point_2d", "x"] {
        if let Some(Value::Array(pair)) = object.get(key).cloned()
            && let [x, y] = pair.as_slice()
        {
            object.insert("x".into(), x.clone());
            object.insert("y".into(), y.clone());
            if key != "x" {
                object.remove(key);
            }
        }
    }
    if let Some(id) = object.get("element").and_then(element_id) {
        object.insert("element".into(), id);
    }
    if let Some(Value::String(path)) = object.get("path").cloned() {
        let split = path
            .split(['>', '/'])
            .map(|item| Value::String(item.trim().to_owned()))
            .collect();
        object.insert("path".into(), Value::Array(split));
    }
    if let Some(Value::String(keys)) = object.get("keys").cloned() {
        let split = keys
            .split('+')
            .map(|key| Value::String(key.trim().to_owned()))
            .collect();
        object.insert("keys".into(), Value::Array(split));
    }
    item
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_batched_macro_actions() {
        let reply = parse_reply(
            r#"{"say":"Opening mail","actions":[
                {"type":"open_url","url":"https://mail.google.com"},
                {"type":"click","element":7},
                {"type":"type","text":"prioridades","method":"paste"},
                {"type":"hotkey","keys":["cmd","enter"]},
                {"type":"annotate","kind":"circle","x":500,"y":420,"label":"Inbox"},
                {"type":"done","summary":"ok"}]}"#,
        )
        .unwrap();
        assert_eq!(reply.say.as_deref(), Some("Opening mail"));
        assert_eq!(reply.actions.len(), 6);
        assert_eq!(
            reply.actions[1],
            Action::Click {
                target: Target::element(7),
                button: MouseButton::Left,
                count: 1
            }
        );
        let Action::Annotate(annotation) = &reply.actions[4] else {
            panic!("annotation expected");
        };
        assert_eq!(annotation.kind, AnnotationKind::Circle);
        assert_eq!(annotation.target, Target::at(500.0, 420.0));
    }

    #[test]
    fn accepts_fences_arrays_aliases_and_coordinate_pairs() {
        let reply = parse_reply(
            "```json\n[{\"type\":\"double_click\",\"x\":[640,115]},{\"type\":\"key\",\"keys\":\"cmd+l\"},{\"type\":\"teleport\"}]\n```",
        )
        .unwrap();
        assert_eq!(
            reply.actions,
            vec![
                Action::Click {
                    target: Target::at(640.0, 115.0),
                    button: MouseButton::Left,
                    count: 2
                },
                Action::Hotkey {
                    keys: vec!["cmd".into(), "l".into()]
                }
            ]
        );
        assert_eq!(reply.rejected, 1);
    }

    #[test]
    fn single_action_object_and_errors() {
        let reply = parse_reply(r#"{"type":"open_app","name":"Mail"}"#).unwrap();
        assert_eq!(
            reply.actions,
            vec![Action::OpenApp {
                name: "Mail".into()
            }]
        );
        assert!(matches!(parse_reply("nope"), Err(ReplyError::NotJson(_))));
        assert_eq!(parse_reply(r#"{"actions":[]}"#), Err(ReplyError::Empty));
    }

    #[test]
    fn ocr_and_string_element_references_resolve() {
        let reply = parse_reply(
            r##"[{"type":"click","element":"@v3"},{"type":"click","element":"12"},{"type":"menu","path":"File > New Window"},{"type":"annotate","kind":"scoreboard","x":10,"y":10,"label":"Score 3-1","text_color":"#fff","background":"#111"}]"##,
        )
        .unwrap();
        assert_eq!(reply.actions[0].target_element(), Some(OCR_BASE + 3));
        assert_eq!(reply.actions[1].target_element(), Some(12));
        assert_eq!(
            reply.actions[2],
            Action::Menu {
                path: vec!["File".into(), "New Window".into()]
            }
        );
        let Action::Annotate(note) = &reply.actions[3] else {
            panic!("annotation expected");
        };
        assert_eq!(note.kind, AnnotationKind::Scoreboard);
        assert_eq!(note.background.as_deref(), Some("#111"));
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
