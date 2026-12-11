use std::collections::BTreeMap;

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

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ProjectSettings {
    pub breakpoint: Breakpoint,
    pub theme: CanvasTheme,
    pub repo: Option<RepoLink>,
    pub tokens: DesignTokens,
    #[serde(rename = "designSystem", skip_serializing_if = "Option::is_none")]
    pub design_system: Option<String>,
    #[serde(skip_serializing_if = "Skills::is_empty")]
    pub skills: Skills,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CustomSkill {
    pub id: String,
    pub name: String,
    pub body: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Skills {
    pub enabled: Vec<String>,
    pub custom: Vec<CustomSkill>,
}

impl Skills {
    pub fn is_empty(&self) -> bool {
        self.enabled.is_empty() && self.custom.is_empty()
    }
}

impl Default for ProjectSettings {
    fn default() -> Self {
        Self {
            breakpoint: Breakpoint::Desktop,
            theme: CanvasTheme::Light,
            repo: None,
            tokens: DesignTokens::default(),
            design_system: None,
            skills: Skills::default(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TypographyToken {
    pub family: String,
    pub size: f64,
    #[serde(default = "default_font_weight")]
    pub weight: u16,
    #[serde(default = "default_line_height")]
    pub line_height: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct DesignTokens {
    pub colors: BTreeMap<String, String>,
    pub spacing: BTreeMap<String, f64>,
    pub radii: BTreeMap<String, f64>,
    pub typography: BTreeMap<String, TypographyToken>,
    pub shadows: BTreeMap<String, String>,
}

impl Default for DesignTokens {
    fn default() -> Self {
        let named = |pairs: &[(&str, &str)]| -> BTreeMap<String, String> {
            pairs
                .iter()
                .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
                .collect()
        };
        let sized = |pairs: &[(&str, f64)]| -> BTreeMap<String, f64> {
            pairs
                .iter()
                .map(|(name, value)| ((*name).to_owned(), *value))
                .collect()
        };
        let font = |family: &str, size: f64, weight: u16, line_height: f64| TypographyToken {
            family: family.to_owned(),
            size,
            weight,
            line_height,
        };
        Self {
            colors: named(&[
                ("brand", "#ff6b00"),
                ("surface", "#ffffff"),
                ("surface-muted", "#f4f5f7"),
                ("ink", "#111214"),
                ("ink-muted", "#5f6672"),
                ("line", "#e4e6eb"),
                ("success", "#16a34a"),
                ("danger", "#dc2626"),
            ]),
            spacing: sized(&[
                ("1", 4.0),
                ("2", 8.0),
                ("3", 12.0),
                ("4", 16.0),
                ("6", 24.0),
                ("8", 32.0),
            ]),
            radii: sized(&[("sm", 6.0), ("md", 10.0), ("lg", 16.0), ("full", 999.0)]),
            typography: [
                ("display", font("Inter", 48.0, 700, 1.1)),
                ("title", font("Inter", 24.0, 600, 1.25)),
                ("body", font("Inter", 16.0, 400, 1.5)),
                ("caption", font("Inter", 12.0, 500, 1.4)),
            ]
            .into_iter()
            .map(|(name, token)| (name.to_owned(), token))
            .collect(),
            shadows: named(&[
                ("sm", "0 1px 2px rgb(0 0 0 / 0.08)"),
                ("md", "0 8px 24px -8px rgb(0 0 0 / 0.18)"),
                ("lg", "0 24px 60px -20px rgb(0 0 0 / 0.35)"),
            ]),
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
    Vector,
}

impl NodeKind {
    pub fn is_container(self) -> bool {
        matches!(self, Self::Frame | Self::Group)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StrokeStyle {
    Solid,
    Dashed,
    Dotted,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Stroke {
    pub color: String,
    pub width: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<StrokeStyle>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Shadow {
    pub x: f64,
    pub y: f64,
    #[serde(default)]
    pub blur: f64,
    #[serde(default)]
    pub spread: f64,
    pub color: String,
    #[serde(default)]
    pub inset: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum BlendMode {
    Normal,
    Multiply,
    Screen,
    Overlay,
    Darken,
    Lighten,
    ColorDodge,
    Difference,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Style {
    #[serde(default)]
    pub fill: Option<String>,
    #[serde(default)]
    pub stroke: Option<Stroke>,
    #[serde(default)]
    pub radius: f64,
    #[serde(default = "full_opacity")]
    pub opacity: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub corners: Option<[f64; 4]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shadows: Option<Vec<Shadow>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blur: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backdrop_blur: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blend_mode: Option<BlendMode>,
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
            corners: None,
            shadows: None,
            blur: None,
            backdrop_blur: None,
            blend_mode: None,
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LayoutMode {
    Flex,
    Grid,
    Masonry,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GridFlow {
    Row,
    Column,
    Dense,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoLayout {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<LayoutMode>,
    #[serde(default = "column")]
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub row_gap: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub column_gap: Option<f64>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "track"
    )]
    pub columns: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "track"
    )]
    pub rows: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_flow: Option<GridFlow>,
}

impl AutoLayout {
    pub fn mode(&self) -> LayoutMode {
        self.mode.unwrap_or(LayoutMode::Flex)
    }
}

fn track<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Option<String>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Track {
        Count(u32),
        List(String),
    }
    Ok(
        Option::<Track>::deserialize(deserializer)?.map(|track| match track {
            Track::Count(count) => count.to_string(),
            Track::List(list) => list,
        }),
    )
}

fn column() -> LayoutDirection {
    LayoutDirection::Column
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GridItem {
    #[serde(default = "one_track")]
    pub col_span: u8,
    #[serde(default = "one_track")]
    pub row_span: u8,
}

fn one_track() -> u8 {
    1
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
    Justify,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum FontUnit {
    #[serde(rename = "px")]
    Px,
    #[serde(rename = "rem")]
    Rem,
    #[serde(rename = "em")]
    Em,
    #[serde(rename = "%")]
    Percent,
    #[serde(rename = "ch")]
    Ch,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum LineHeightUnit {
    #[serde(rename = "")]
    Unitless,
    #[serde(rename = "px")]
    Px,
    #[serde(rename = "em")]
    Em,
    #[serde(rename = "%")]
    Percent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TextTransform {
    None,
    Uppercase,
    Lowercase,
    Capitalize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TextDecoration {
    None,
    Underline,
    LineThrough,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_size_unit: Option<FontUnit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_height_unit: Option<LineHeightUnit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub letter_spacing: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub letter_spacing_unit: Option<FontUnit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_family: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transform: Option<TextTransform>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decoration: Option<TextDecoration>,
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ShaderPreset {
    Glass,
    LiquidGlass,
    Aurora,
    MeshGradient,
    Grain,
    Custom,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShaderProps {
    #[serde(default = "enabled")]
    pub enabled: bool,
    pub preset: ShaderPreset,
    #[serde(default = "half")]
    pub refract: f64,
    #[serde(default = "half")]
    pub depth: f64,
    #[serde(default = "half")]
    pub chroma: f64,
    #[serde(default = "half")]
    pub frost: f64,
    #[serde(default = "white")]
    pub tint: String,
    #[serde(default = "full_opacity")]
    pub opacity: f64,
    #[serde(default = "unit_speed")]
    pub speed: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fragment_source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uniforms: Option<BTreeMap<String, f64>>,
}

fn enabled() -> bool {
    true
}

fn half() -> f64 {
    50.0
}

fn white() -> String {
    "#ffffff".to_owned()
}

fn unit_speed() -> f64 {
    1.0
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PointType {
    Corner,
    Smooth,
    Symmetric,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VectorPoint {
    pub x: f64,
    pub y: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub in_handle: Option<Point>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub out_handle: Option<Point>,
    #[serde(default = "corner")]
    pub point_type: PointType,
}

fn corner() -> PointType {
    PointType::Corner
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VectorPath {
    pub id: String,
    #[serde(default)]
    pub closed: bool,
    pub points: Vec<VectorPoint>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ViewBox {
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FillRule {
    Nonzero,
    Evenodd,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LineCap {
    Butt,
    Round,
    Square,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LineJoin {
    Miter,
    Round,
    Bevel,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VectorProps {
    pub view_box: ViewBox,
    pub paths: Vec<VectorPath>,
    #[serde(default = "nonzero")]
    pub fill_rule: FillRule,
    #[serde(default = "round_cap")]
    pub stroke_linecap: LineCap,
    #[serde(default = "round_join")]
    pub stroke_linejoin: LineJoin,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stroke_dasharray: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stroke_dashoffset: Option<f64>,
}

fn nonzero() -> FillRule {
    FillRule::Nonzero
}

fn round_cap() -> LineCap {
    LineCap::Round
}

fn round_join() -> LineJoin {
    LineJoin::Round
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MotionPreset {
    FadeIn,
    SlideUp,
    SlideDown,
    PopBouncy,
    Float,
    Pulse,
    Spin,
    SvgDraw,
    GlassShimmer,
    Custom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MotionTrigger {
    Mount,
    Hover,
    Click,
    Loop,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MotionDirection {
    Normal,
    Reverse,
    Alternate,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Easing {
    Ease,
    EaseIn,
    EaseOut,
    EaseInOut,
    Linear,
    Bouncy,
    Spring,
    CustomBezier,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MotionSpec {
    #[serde(default)]
    pub name: String,
    pub preset: MotionPreset,
    pub trigger: MotionTrigger,
    pub duration_ms: f64,
    #[serde(default)]
    pub delay_ms: f64,
    #[serde(default = "one_iteration")]
    pub iterations: u32,
    #[serde(default = "normal_direction")]
    pub direction: MotionDirection,
    pub easing: Easing,
    #[serde(default)]
    pub overshoot: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cubic_bezier: Option<[f64; 4]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opacity: Option<[f64; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scale: Option<[f64; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub translate_x: Option<[f64; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub translate_y: Option<[f64; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotate: Option<[f64; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub svg_draw: Option<[f64; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blur: Option<[f64; 2]>,
}

fn one_iteration() -> u32 {
    1
}

fn normal_direction() -> MotionDirection {
    MotionDirection::Normal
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
    #[serde(default, rename = "gridItem", skip_serializing_if = "Option::is_none")]
    pub grid_item: Option<GridItem>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bindings: Option<BTreeMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shader: Option<ShaderProps>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vector: Option<VectorProps>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub motion: Option<MotionSpec>,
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
    fn phase_one_documents_load_with_defaults_and_numeric_tracks_become_strings() {
        let settings: ProjectSettings =
            serde_json::from_str(r#"{"breakpoint":"tablet","theme":"dark","repo":null}"#).unwrap();
        assert_eq!(settings.tokens, DesignTokens::default());
        let phase_one = r##"{"id":"a","parent":null,"name":"Card","kind":"frame","x":0.0,"y":0.0,"width":10.0,"height":10.0,"visible":true,"locked":false,"style":{"fill":"#fff","stroke":{"color":"#000","width":1.0},"radius":4.0,"opacity":1.0},"frame":{"breakpoint":"custom","clip":true},"layout":{"direction":"row","gap":8.0,"padding":[1.0,2.0,3.0,4.0],"align":"start","justify":"start","wrap":false},"text":null,"code":null,"component":null,"asset":null}"##;
        let node: Node = serde_json::from_str(phase_one).unwrap();
        assert_eq!(node.layout.as_ref().unwrap().mode(), LayoutMode::Flex);
        let again: Value = serde_json::to_value(&node).unwrap();
        assert_eq!(again, serde_json::from_str::<Value>(phase_one).unwrap());
        let layout: AutoLayout =
            serde_json::from_str(r#"{"mode":"masonry","columns":3,"rows":"auto"}"#).unwrap();
        assert_eq!(layout.columns.as_deref(), Some("3"));
        assert_eq!(layout.direction, LayoutDirection::Column);
    }

    #[test]
    fn ops_are_tagged_by_op() {
        let op: NodeOp = serde_json::from_str(r#"{"op":"update","id":"a","set":{"x":4}}"#).unwrap();
        assert!(matches!(op, NodeOp::Update { ref id, .. } if id == "a"));
        let settings: ProjectSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(settings, ProjectSettings::default());
    }

    #[test]
    fn design_system_and_skills_round_trip_and_stay_out_of_old_settings() {
        let text = r#"{"designSystem":"shadcn-slate","skills":{"enabled":["accessibility","brand"],"custom":[{"id":"brand","name":"Brand","body":"Use orange"}]}}"#;
        let settings: ProjectSettings = serde_json::from_str(text).unwrap();
        assert_eq!(settings.design_system.as_deref(), Some("shadcn-slate"));
        assert_eq!(settings.skills.custom[0].body, "Use orange");
        let json = serde_json::to_value(&settings).unwrap();
        assert_eq!(json["skills"]["enabled"][1], "brand");
        let plain = serde_json::to_value(ProjectSettings::default()).unwrap();
        assert!(plain.get("designSystem").is_none() && plain.get("skills").is_none());
    }
}
