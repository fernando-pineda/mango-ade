use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::family::Rect;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Breakpoint {
    Desktop,
    Tablet,
    Mobile,
    Custom,
}

impl Breakpoint {
    pub fn size(self) -> Option<(f64, f64)> {
        match self {
            Self::Desktop => Some((1440.0, 900.0)),
            Self::Tablet => Some((768.0, 1024.0)),
            Self::Mobile => Some((390.0, 844.0)),
            Self::Custom => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CanvasTheme {
    Light,
    Dark,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepoLink {
    pub url: String,
    pub branch: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ProjectSettings {
    pub breakpoint: Breakpoint,
    pub theme: CanvasTheme,
    pub repo: Option<RepoLink>,
}

impl Default for ProjectSettings {
    fn default() -> Self {
        Self {
            breakpoint: Breakpoint::Desktop,
            theme: CanvasTheme::Light,
            repo: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NodeKind {
    Frame,
    Group,
    Rect,
    Ellipse,
    Line,
    Text,
    Code,
    Instance,
    Image,
}

impl NodeKind {
    pub fn is_container(self) -> bool {
        matches!(self, Self::Frame | Self::Group)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Stroke {
    pub color: String,
    pub width: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Style {
    #[serde(default)]
    pub fill: Option<String>,
    #[serde(default)]
    pub stroke: Option<Stroke>,
    #[serde(default)]
    pub radius: f64,
    #[serde(default = "full_opacity")]
    pub opacity: f64,
}

fn full_opacity() -> f64 {
    1.0
}

impl Default for Style {
    fn default() -> Self {
        Self {
            fill: None,
            stroke: None,
            radius: 0.0,
            opacity: 1.0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FrameProps {
    pub breakpoint: Breakpoint,
    #[serde(default = "clip_by_default")]
    pub clip: bool,
}

fn clip_by_default() -> bool {
    true
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LayoutDirection {
    Row,
    Column,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LayoutAlign {
    Start,
    Center,
    End,
    Stretch,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LayoutJustify {
    Start,
    Center,
    End,
    SpaceBetween,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AutoLayout {
    pub direction: LayoutDirection,
    #[serde(default)]
    pub gap: f64,
    #[serde(default)]
    pub padding: [f64; 4],
    #[serde(default = "align_start")]
    pub align: LayoutAlign,
    #[serde(default = "justify_start")]
    pub justify: LayoutJustify,
    #[serde(default)]
    pub wrap: bool,
}

fn align_start() -> LayoutAlign {
    LayoutAlign::Start
}

fn justify_start() -> LayoutJustify {
    LayoutJustify::Start
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TextAlign {
    Left,
    Center,
    Right,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextProps {
    pub content: String,
    #[serde(default = "default_font_size")]
    pub font_size: f64,
    #[serde(default = "default_font_weight")]
    pub font_weight: u16,
    #[serde(default = "default_line_height")]
    pub line_height: f64,
    #[serde(default = "text_left")]
    pub align: TextAlign,
}

fn default_font_size() -> f64 {
    16.0
}

fn default_font_weight() -> u16 {
    400
}

fn default_line_height() -> f64 {
    1.4
}

fn text_left() -> TextAlign {
    TextAlign::Left
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CodeLanguage {
    Html,
    Jsx,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CodeProps {
    pub language: CodeLanguage,
    pub source: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Node {
    pub id: String,
    #[serde(default)]
    pub parent: Option<String>,
    pub name: String,
    pub kind: NodeKind,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default = "visible_by_default")]
    pub visible: bool,
    #[serde(default)]
    pub locked: bool,
    #[serde(default)]
    pub style: Style,
    #[serde(default)]
    pub frame: Option<FrameProps>,
    #[serde(default)]
    pub layout: Option<AutoLayout>,
    #[serde(default)]
    pub text: Option<TextProps>,
    #[serde(default)]
    pub code: Option<CodeProps>,
    #[serde(default)]
    pub component: Option<u64>,
    #[serde(default)]
    pub asset: Option<u64>,
}

fn visible_by_default() -> bool {
    true
}

impl Node {
    pub fn rect(&self) -> Rect {
        Rect {
            x: self.x,
            y: self.y,
            width: self.width,
            height: self.height,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum NodeOp {
    Insert {
        node: Box<Node>,
        #[serde(default)]
        index: Option<u32>,
    },
    Update {
        id: String,
        set: Map<String, Value>,
    },
    Delete {
        id: String,
    },
    Move {
        id: String,
        #[serde(default)]
        parent: Option<String>,
        index: u32,
    },
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_nodes_fill_defaults_for_omitted_fields() {
        let node: Node = serde_json::from_str(
            r#"{"id":"a","name":"Box","kind":"rect","x":0,"y":0,"width":10,"height":10}"#,
        )
        .unwrap();
        assert!(node.visible);
        assert_eq!(node.style.opacity, 1.0);
        assert_eq!(node.parent, None);
    }

    #[test]
    fn ops_are_tagged_by_op() {
        let op: NodeOp = serde_json::from_str(r#"{"op":"update","id":"a","set":{"x":4}}"#).unwrap();
        assert!(matches!(op, NodeOp::Update { ref id, .. } if id == "a"));
        let settings: ProjectSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(settings, ProjectSettings::default());
    }
}
