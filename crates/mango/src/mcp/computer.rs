use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use mango_display::family::{Action, ActionOutput, Click, Point};
use serde::Deserialize;
use serde_json::json;

use super::tools::{Annotations, Content, Tool, WRITES, object, respond, text};
use crate::browser;
use crate::command::CommandError;
use crate::computer::{self, Direction};

const MAX_DURATION_SECONDS: f64 = 300.0;

pub fn tools() -> [Tool; 2] {
    [
        Tool {
            name: "browser_open",
            description: "Open a URL in Chrome on your own display. profile keeps a named Chrome profile whose logins survive; without it the profile is thrown away.",
            input_schema: || {
                object(
                    json!({
                        "url": { "type": "string" },
                        "profile": { "type": "string" },
                    }),
                    &["url"],
                )
            },
            annotations: Annotations {
                open_world_hint: true,
                ..WRITES
            },
            call: |arguments| Box::pin(respond(arguments, open_url)),
        },
        Tool {
            name: "computer",
            description: "Act on your own display with the Anthropic computer use actions. Coordinates are screen pixels from the top-left corner of the screenshot. text on clicks and scroll holds modifier keys (shift, ctrl, alt, super, joined with +). screenshot returns a PNG.",
            input_schema: || {
                object(
                    json!({
                        "action": { "type": "string", "enum": [
                            "screenshot", "left_click", "right_click", "middle_click", "double_click",
                            "triple_click", "left_click_drag", "mouse_move", "left_mouse_down",
                            "left_mouse_up", "cursor_position", "scroll", "type", "key", "hold_key", "wait",
                        ] },
                        "coordinate": coordinate(),
                        "start_coordinate": coordinate(),
                        "text": { "type": "string" },
                        "scroll_direction": { "type": "string", "enum": ["up", "down", "left", "right"] },
                        "scroll_amount": { "type": "integer", "minimum": 1, "maximum": 100 },
                        "repeat": { "type": "integer", "minimum": 1, "maximum": 100 },
                        "duration": { "type": "number", "exclusiveMinimum": 0, "maximum": MAX_DURATION_SECONDS },
                    }),
                    &["action"],
                )
            },
            annotations: Annotations {
                destructive_hint: true,
                open_world_hint: true,
                ..WRITES
            },
            call: |arguments| Box::pin(respond(arguments, act)),
        },
    ]
}

fn coordinate() -> serde_json::Value {
    json!({
        "type": "array",
        "items": { "type": "integer", "minimum": 0, "maximum": u16::MAX },
        "minItems": 2,
        "maxItems": 2,
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OpenUrl {
    url: String,
    profile: Option<String>,
}

async fn open_url(arguments: OpenUrl) -> Result<Vec<Content>, CommandError> {
    browser::open_url(arguments.url, arguments.profile).await?;
    Ok(text("opened"))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum ComputerAction {
    Screenshot,
    LeftClick(ClickInput),
    RightClick(ClickInput),
    MiddleClick(ClickInput),
    DoubleClick(ClickInput),
    TripleClick(ClickInput),
    LeftClickDrag {
        start_coordinate: [u16; 2],
        coordinate: [u16; 2],
        text: Option<String>,
    },
    MouseMove {
        coordinate: [u16; 2],
    },
    LeftMouseDown,
    LeftMouseUp,
    CursorPosition,
    Scroll {
        scroll_direction: Direction,
        scroll_amount: u8,
        coordinate: Option<[u16; 2]>,
        text: Option<String>,
    },
    Type {
        text: String,
    },
    Key {
        text: String,
        repeat: Option<u8>,
    },
    HoldKey {
        text: String,
        duration: f64,
    },
    Wait {
        duration: f64,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ClickInput {
    coordinate: Option<[u16; 2]>,
    text: Option<String>,
}

impl From<ClickInput> for Click {
    fn from(input: ClickInput) -> Self {
        Self {
            at: input.coordinate.map(point),
            modifiers: input.text,
        }
    }
}

fn point([x, y]: [u16; 2]) -> Point {
    Point { x, y }
}

fn duration_ms(seconds: f64) -> Result<u32, CommandError> {
    if seconds > 0.0 && seconds <= MAX_DURATION_SECONDS {
        Ok((seconds * 1000.0).round() as u32)
    } else {
        Err(CommandError::Refused(format!(
            "duration must be more than 0 and at most {MAX_DURATION_SECONDS} seconds, got {seconds}"
        )))
    }
}

fn action(input: ComputerAction) -> Result<Action, CommandError> {
    Ok(match input {
        ComputerAction::Screenshot => Action::Screenshot,
        ComputerAction::LeftClick(click) => Action::LeftClick(click.into()),
        ComputerAction::RightClick(click) => Action::RightClick(click.into()),
        ComputerAction::MiddleClick(click) => Action::MiddleClick(click.into()),
        ComputerAction::DoubleClick(click) => Action::DoubleClick(click.into()),
        ComputerAction::TripleClick(click) => Action::TripleClick(click.into()),
        ComputerAction::LeftClickDrag {
            start_coordinate,
            coordinate,
            text,
        } => Action::LeftClickDrag {
            start: point(start_coordinate),
            end: point(coordinate),
            modifiers: text,
        },
        ComputerAction::MouseMove { coordinate } => Action::MouseMove(point(coordinate)),
        ComputerAction::LeftMouseDown => Action::LeftMouseDown,
        ComputerAction::LeftMouseUp => Action::LeftMouseUp,
        ComputerAction::CursorPosition => Action::CursorPosition,
        ComputerAction::Scroll {
            scroll_direction,
            scroll_amount,
            coordinate,
            text,
        } => Action::Scroll {
            direction: scroll_direction.into(),
            amount: scroll_amount,
            at: coordinate.map(point),
            modifiers: text,
        },
        ComputerAction::Type { text } => Action::Type(text),
        ComputerAction::Key { text, repeat } => Action::Key {
            combo: text,
            repeat: repeat.unwrap_or(1),
        },
        ComputerAction::HoldKey { text, duration } => Action::HoldKey {
            combo: text,
            duration_ms: duration_ms(duration)?,
        },
        ComputerAction::Wait { duration } => Action::Wait {
            duration_ms: duration_ms(duration)?,
        },
    })
}

async fn act(input: ComputerAction) -> Result<Vec<Content>, CommandError> {
    Ok(match computer::act(action(input)?).await? {
        ActionOutput::Done => text("done"),
        ActionOutput::CursorPosition(at) => text(format!("[{},{}]", at.x, at.y)),
        ActionOutput::Screenshot(shot) => vec![
            Content::Image {
                data: STANDARD.encode(&shot.png),
                mime_type: "image/png",
            },
            Content::Text {
                text: format!("{}x{}", shot.width, shot.height),
            },
        ],
    })
}
