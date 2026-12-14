use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value};

use crate::document::{
    DesignTokens, LayoutMode, LineHeightUnit, MotionSpec, Node, NodeKind, NodeOp, ProjectSettings,
    ShaderProps, Style, TextProps, VectorProps,
};
use crate::family::{DesignError, Rect};

pub const MAX_NODES: usize = 4000;
pub const MAX_DEPTH: usize = 32;
pub const MAX_NAME: usize = 128;
pub const MAX_TEXT: usize = 20_000;
pub const MAX_CODE: usize = 262_144;
pub const MAX_SHADER: usize = 16_384;
pub const MAX_VECTOR_PATHS: usize = 64;
pub const MAX_VECTOR_POINTS: usize = 4000;
pub const MAX_TOKENS: usize = 128;
const MAX_PAINT: usize = 512;
const BINDABLE: [&str; 11] = [
    "gap",
    "rowGap",
    "columnGap",
    "padding",
    "radius",
    "fontSize",
    "lineHeight",
    "letterSpacing",
    "fontFamily",
    "fontWeight",
    "shadow",
];
const MAX_COORDINATE: f64 = 1_000_000.0;
const MAX_SIZE: f64 = 100_000.0;

pub fn apply(nodes: &mut Vec<Node>, ops: Vec<NodeOp>) -> Result<(), DesignError> {
    for op in ops {
        match op {
            NodeOp::Insert { node, index } => insert(nodes, *node, index)?,
            NodeOp::Update { id, set } => {
                let current = position(nodes, &id)?;
                nodes[current] = patched(&nodes[current], set)?;
            }
            NodeOp::Delete { id } => {
                position(nodes, &id)?;
                let doomed = subtree(nodes, &id);
                nodes.retain(|node| !doomed.contains(&node.id));
            }
            NodeOp::Move { id, parent, index } => {
                let current = position(nodes, &id)?;
                if let Some(parent) = &parent
                    && subtree(nodes, &id).contains(parent)
                {
                    return Err(DesignError::Invalid(format!(
                        "node {id:?} cannot move inside itself"
                    )));
                }
                let mut node = nodes.remove(current);
                node.parent = parent;
                insert(nodes, node, Some(index))?;
            }
        }
    }
    validate(nodes)
}

fn patched(node: &Node, set: Map<String, Value>) -> Result<Node, DesignError> {
    if set.contains_key("id") || set.contains_key("parent") {
        return Err(DesignError::Invalid(format!(
            "node {:?}: change the parent with a move op; ids never change",
            node.id
        )));
    }
    let mut value =
        serde_json::to_value(node).map_err(|error| invalid(node, &error.to_string()))?;
    merge(&mut value, Value::Object(set));
    serde_json::from_value(value).map_err(|error| invalid(node, &error.to_string()))
}

pub fn merge(target: &mut Value, patch: Value) {
    let Value::Object(patch) = patch else {
        *target = patch;
        return;
    };
    if !target.is_object() {
        *target = Value::Object(Map::new());
    }
    if let Value::Object(fields) = target {
        for (key, value) in patch {
            if value.is_null() {
                fields.remove(&key);
            } else {
                merge(fields.entry(key).or_insert(Value::Null), value);
            }
        }
    }
}

fn position(nodes: &[Node], id: &str) -> Result<usize, DesignError> {
    nodes
        .iter()
        .position(|node| node.id == id)
        .ok_or_else(|| DesignError::UnknownNode(id.to_owned()))
}

fn insert(nodes: &mut Vec<Node>, node: Node, index: Option<u32>) -> Result<(), DesignError> {
    if nodes.iter().any(|existing| existing.id == node.id) {
        return Err(DesignError::Invalid(format!(
            "node id {:?} is already used on this page",
            node.id
        )));
    }
    if let Some(parent) = &node.parent {
        position(nodes, parent)?;
    }
    let at = index
        .and_then(|index| {
            nodes
                .iter()
                .enumerate()
                .filter(|(_, sibling)| sibling.parent == node.parent)
                .nth(usize::try_from(index).ok()?)
                .map(|(at, _)| at)
        })
        .unwrap_or(nodes.len());
    nodes.insert(at, node);
    Ok(())
}

pub fn subtree(nodes: &[Node], root: &str) -> HashSet<String> {
    let mut children: HashMap<&str, Vec<&str>> = HashMap::new();
    for node in nodes {
        if let Some(parent) = &node.parent {
            children.entry(parent).or_default().push(&node.id);
        }
    }
    let mut found = HashSet::new();
    let mut stack = vec![root];
    while let Some(id) = stack.pop() {
        if found.insert(id.to_owned())
            && let Some(below) = children.get(id)
        {
            stack.extend(below);
        }
    }
    found
}

pub fn validate(nodes: &[Node]) -> Result<(), DesignError> {
    if nodes.len() > MAX_NODES {
        return Err(DesignError::Limit(format!(
            "a page holds at most {MAX_NODES} nodes"
        )));
    }
    let mut kinds = HashMap::with_capacity(nodes.len());
    for node in nodes {
        validate_node(node)?;
        if kinds.insert(node.id.as_str(), node.kind).is_some() {
            return Err(DesignError::Invalid(format!(
                "node id {:?} is used twice",
                node.id
            )));
        }
    }
    let parents: HashMap<&str, Option<&str>> = nodes
        .iter()
        .map(|node| (node.id.as_str(), node.parent.as_deref()))
        .collect();
    for node in nodes {
        let Some(parent) = node.parent.as_deref() else {
            continue;
        };
        match kinds.get(parent) {
            None => return Err(DesignError::UnknownNode(parent.to_owned())),
            Some(kind) if !kind.is_container() => {
                return Err(DesignError::Invalid(format!(
                    "node {:?} cannot hold children",
                    parent
                )));
            }
            Some(_) => {}
        }
        let mut depth = 1;
        let mut above = Some(parent);
        while let Some(current) = above {
            depth += 1;
            if depth > MAX_DEPTH || current == node.id {
                return Err(DesignError::Invalid(format!(
                    "node {:?} is nested too deep or inside itself",
                    node.id
                )));
            }
            above = parents.get(current).copied().flatten();
        }
    }
    Ok(())
}

fn invalid(node: &Node, what: &str) -> DesignError {
    DesignError::Invalid(format!("node {:?}: {what}", node.id))
}

fn validate_node(node: &Node) -> Result<(), DesignError> {
    if !is_id(&node.id) {
        return Err(DesignError::Invalid(format!(
            "node id {:?} must be 1 to 64 letters, digits, - or _",
            node.id
        )));
    }
    if node.name.chars().count() > MAX_NAME {
        return Err(invalid(node, "the name is longer than 128 characters"));
    }
    let coordinates = [node.x, node.y];
    if coordinates
        .iter()
        .any(|value| !value.is_finite() || value.abs() > MAX_COORDINATE)
    {
        return Err(invalid(node, "x and y must be finite and within 1000000"));
    }
    if [node.width, node.height]
        .iter()
        .any(|value| !value.is_finite() || !(0.0..=MAX_SIZE).contains(value))
    {
        return Err(invalid(
            node,
            "width and height must be between 0 and 100000",
        ));
    }
    validate_style(node, &node.style)?;
    let kind = node.kind;
    if node.frame.is_some() != (kind == NodeKind::Frame) {
        return Err(invalid(node, "frame settings belong to frame nodes only"));
    }
    if node.layout.is_some() && !kind.is_container() {
        return Err(invalid(
            node,
            "auto layout belongs to frames and groups only",
        ));
    }
    if node.text.is_some() != (kind == NodeKind::Text) {
        return Err(invalid(node, "text nodes need text settings, others none"));
    }
    if node.code.is_some() != (kind == NodeKind::Code) {
        return Err(invalid(node, "code nodes need code settings, others none"));
    }
    if node.component.is_some() != (kind == NodeKind::Instance) {
        return Err(invalid(
            node,
            "instance nodes need a component, others none",
        ));
    }
    if node.asset.is_some() != (kind == NodeKind::Image) {
        return Err(invalid(node, "image nodes need an asset, others none"));
    }
    if node.vector.is_some() != (kind == NodeKind::Vector) {
        return Err(invalid(node, "vector nodes need vector paths, others none"));
    }
    if let Some(layout) = &node.layout {
        let gaps = [layout.row_gap, layout.column_gap].into_iter().flatten();
        if std::iter::once(layout.gap)
            .chain(layout.padding)
            .chain(gaps)
            .any(|value| !in_range(value, 0.0, 10_000.0))
        {
            return Err(invalid(node, "gap and padding must be between 0 and 10000"));
        }
        if [&layout.columns, &layout.rows]
            .into_iter()
            .flatten()
            .any(|track| !is_track(track))
        {
            return Err(invalid(
                node,
                "grid columns and rows are a count or a CSS track list of at most 128 characters",
            ));
        }
        if layout.mode() == LayoutMode::Masonry
            && let Some(columns) = &layout.columns
            && !columns
                .trim()
                .parse::<u8>()
                .is_ok_and(|count| (2..=12).contains(&count))
        {
            return Err(invalid(
                node,
                "masonry columns must be a count from 2 to 12",
            ));
        }
    }
    if let Some(item) = &node.grid_item
        && ![item.col_span, item.row_span]
            .iter()
            .all(|span| (1..=24).contains(span))
    {
        return Err(invalid(node, "grid spans must be between 1 and 24"));
    }
    if let Some(bindings) = &node.bindings
        && (bindings.len() > BINDABLE.len()
            || bindings
                .iter()
                .any(|(key, token)| !BINDABLE.contains(&key.as_str()) || !is_token_name(token)))
    {
        return Err(invalid(
            node,
            "bindings map gap, rowGap, columnGap, padding, radius, fontSize, lineHeight, letterSpacing, fontFamily or shadow to a token name",
        ));
    }
    if let Some(text) = &node.text {
        validate_text(node, text)?;
    }
    if let Some(shader) = &node.shader {
        validate_shader(node, shader)?;
    }
    if let Some(vector) = &node.vector {
        validate_vector(node, vector)?;
    }
    if let Some(motion) = &node.motion {
        validate_motion(node, motion)?;
    }
    if let Some(code) = &node.code
        && code.source.len() > MAX_CODE
    {
        return Err(invalid(node, "code is larger than 262144 bytes"));
    }
    Ok(())
}

fn in_range(value: f64, low: f64, high: f64) -> bool {
    value.is_finite() && (low..=high).contains(&value)
}

fn validate_text(node: &Node, text: &TextProps) -> Result<(), DesignError> {
    if text.content.chars().count() > MAX_TEXT {
        return Err(invalid(node, "text is longer than 20000 characters"));
    }
    let line_height = match text.line_height_unit.unwrap_or(LineHeightUnit::Unitless) {
        LineHeightUnit::Unitless | LineHeightUnit::Em => (0.5, 5.0),
        LineHeightUnit::Px => (1.0, 2000.0),
        LineHeightUnit::Percent => (50.0, 500.0),
    };
    if !in_range(text.font_size, 0.1, 1000.0)
        || !(100..=1000).contains(&text.font_weight)
        || !in_range(text.line_height, line_height.0, line_height.1)
    {
        return Err(invalid(
            node,
            "font size 0.1 to 1000, weight 100 to 1000, line height 0.5 to 5 (unitless or em), 1 to 2000 px or 50 to 500 %",
        ));
    }
    if text
        .letter_spacing
        .is_some_and(|spacing| !in_range(spacing, -100.0, 100.0))
    {
        return Err(invalid(node, "letter spacing must be between -100 and 100"));
    }
    if text
        .font_family
        .as_deref()
        .is_some_and(|family| !is_font_family(family))
    {
        return Err(invalid(
            node,
            "font family is a CSS font list or var(--token) of at most 128 characters",
        ));
    }
    Ok(())
}

fn validate_shader(node: &Node, shader: &ShaderProps) -> Result<(), DesignError> {
    if ![shader.refract, shader.depth, shader.chroma, shader.frost]
        .into_iter()
        .all(|value| in_range(value, 0.0, 100.0))
        || !in_range(shader.opacity, 0.0, 1.0)
        || !in_range(shader.speed, 0.0, 10.0)
    {
        return Err(invalid(
            node,
            "shader refract, depth, chroma and frost are 0 to 100, opacity 0 to 1, speed 0 to 10",
        ));
    }
    if !is_color(&shader.tint) {
        return Err(invalid(node, "shader tint must be a CSS color"));
    }
    if shader
        .fragment_source
        .as_ref()
        .is_some_and(|source| source.len() > MAX_SHADER)
    {
        return Err(invalid(node, "shader source is larger than 16384 bytes"));
    }
    if let Some(uniforms) = &shader.uniforms
        && (uniforms.len() > 16
            || uniforms
                .iter()
                .any(|(name, value)| !is_uniform(name) || !in_range(*value, -10_000.0, 10_000.0)))
    {
        return Err(invalid(
            node,
            "at most 16 shader uniforms named like speed or warp_2 with values within 10000",
        ));
    }
    Ok(())
}

fn validate_vector(node: &Node, vector: &VectorProps) -> Result<(), DesignError> {
    if !in_range(vector.view_box.width, 0.0, MAX_SIZE)
        || !in_range(vector.view_box.height, 0.0, MAX_SIZE)
    {
        return Err(invalid(node, "vector viewBox must be between 0 and 100000"));
    }
    if vector.paths.len() > MAX_VECTOR_PATHS
        || vector
            .paths
            .iter()
            .map(|path| path.points.len())
            .sum::<usize>()
            > MAX_VECTOR_POINTS
    {
        return Err(DesignError::Limit(format!(
            "node {:?}: a vector holds at most {MAX_VECTOR_PATHS} paths and {MAX_VECTOR_POINTS} points",
            node.id
        )));
    }
    let coordinate = |value: f64| in_range(value, -MAX_COORDINATE, MAX_COORDINATE);
    let mut ids = HashSet::with_capacity(vector.paths.len());
    for path in &vector.paths {
        if !is_id(&path.id) || !ids.insert(path.id.as_str()) {
            return Err(invalid(
                node,
                "vector path ids are unique, 1 to 64 letters, digits, - or _",
            ));
        }
        let finite = path.points.iter().all(|point| {
            [
                Some((point.x, point.y)),
                point.in_handle.map(|h| (h.x, h.y)),
                point.out_handle.map(|h| (h.x, h.y)),
            ]
            .into_iter()
            .flatten()
            .all(|(x, y)| coordinate(x) && coordinate(y))
        });
        if !finite {
            return Err(invalid(
                node,
                "vector points must be finite and within 1000000",
            ));
        }
    }
    if vector.stroke_dasharray.as_deref().is_some_and(|dashes| {
        dashes.len() > 64
            || !dashes
                .bytes()
                .all(|byte| byte.is_ascii_digit() || b"., ".contains(&byte))
    }) || vector
        .stroke_dashoffset
        .is_some_and(|offset| !in_range(offset, -MAX_SIZE, MAX_SIZE))
    {
        return Err(invalid(
            node,
            "stroke dash array is numbers separated by spaces or commas, offset within 100000",
        ));
    }
    Ok(())
}

fn validate_motion(node: &Node, motion: &MotionSpec) -> Result<(), DesignError> {
    if motion.name.chars().count() > 64
        || !in_range(motion.duration_ms, 50.0, 10_000.0)
        || !in_range(motion.delay_ms, 0.0, 5000.0)
        || motion.iterations > 100
        || !in_range(motion.overshoot, 0.0, 100.0)
    {
        return Err(invalid(
            node,
            "motion name at most 64 characters, duration 50 to 10000 ms, delay 0 to 5000 ms, iterations 0 to 100, overshoot 0 to 100",
        ));
    }
    if motion.cubic_bezier.is_some_and(|[x1, y1, x2, y2]| {
        !in_range(x1, 0.0, 1.0)
            || !in_range(x2, 0.0, 1.0)
            || !in_range(y1, -5.0, 5.0)
            || !in_range(y2, -5.0, 5.0)
    }) {
        return Err(invalid(
            node,
            "cubic bezier x values are 0 to 1 and y values -5 to 5",
        ));
    }
    let ranges = [
        (motion.opacity, 0.0, 1.0),
        (motion.scale, 0.0, 10.0),
        (motion.translate_x, -10_000.0, 10_000.0),
        (motion.translate_y, -10_000.0, 10_000.0),
        (motion.rotate, -3600.0, 3600.0),
        (motion.svg_draw, 0.0, 1.0),
        (motion.blur, 0.0, 100.0),
    ];
    if ranges.iter().any(|(pair, low, high)| {
        pair.is_some_and(|values| !values.iter().all(|value| in_range(*value, *low, *high)))
    }) {
        return Err(invalid(
            node,
            "motion opacity 0 to 1, scale 0 to 10, translate within 10000, rotate within 3600, svgDraw 0 to 1, blur 0 to 100",
        ));
    }
    if motion.svg_draw.is_some() && node.kind != NodeKind::Vector {
        return Err(invalid(node, "svgDraw animates vector nodes only"));
    }
    Ok(())
}

pub fn validate_tokens(tokens: &DesignTokens) -> Result<(), DesignError> {
    let names = tokens
        .colors
        .keys()
        .chain(tokens.spacing.keys())
        .chain(tokens.radii.keys())
        .chain(tokens.typography.keys())
        .chain(tokens.shadows.keys());
    let mut count = 0;
    for name in names {
        count += 1;
        if !is_token_name(name) {
            return Err(DesignError::Invalid(format!(
                "token name {name:?} must be 1 to 48 lowercase letters, digits or -"
            )));
        }
    }
    if count > MAX_TOKENS {
        return Err(DesignError::Limit(format!(
            "a project has at most {MAX_TOKENS} tokens"
        )));
    }
    let bad = |what: &str| Err(DesignError::Invalid(format!("token {what}")));
    if tokens.colors.values().any(|color| !is_color(color)) {
        return bad("colors are CSS colors of at most 64 characters");
    }
    if tokens
        .spacing
        .values()
        .chain(tokens.radii.values())
        .any(|value| !in_range(*value, 0.0, 10_000.0))
    {
        return bad("spacing and radii are between 0 and 10000");
    }
    if tokens.typography.values().any(|font| {
        !is_font_family(&font.family)
            || !in_range(font.size, 1.0, 1000.0)
            || !(100..=1000).contains(&font.weight)
            || !in_range(font.line_height, 0.5, 5.0)
    }) {
        return bad(
            "typography has a font family, size 1 to 1000, weight 100 to 1000 and line height 0.5 to 5",
        );
    }
    if tokens.shadows.values().any(|shadow| !is_shadow(shadow)) {
        return bad("shadows are CSS box shadows of at most 256 characters");
    }
    Ok(())
}

pub const MAX_CUSTOM_SKILLS: usize = 16;
pub const MAX_ENABLED_SKILLS: usize = 48;
pub const MAX_SKILL_BODY: usize = 2000;

pub fn validate_skills(settings: &ProjectSettings) -> Result<(), DesignError> {
    let bad = |what: &str| Err(DesignError::Invalid(what.to_owned()));
    if settings
        .design_system
        .as_ref()
        .is_some_and(|id| !is_token_name(id))
    {
        return bad("designSystem must be 1 to 48 lowercase letters, digits or -");
    }
    let skills = &settings.skills;
    if skills.custom.len() > MAX_CUSTOM_SKILLS || skills.enabled.len() > MAX_ENABLED_SKILLS {
        return Err(DesignError::Limit(format!(
            "a project has at most {MAX_CUSTOM_SKILLS} custom skills and {MAX_ENABLED_SKILLS} enabled skills"
        )));
    }
    if skills.enabled.iter().any(|id| !is_token_name(id)) {
        return bad("skill ids are 1 to 48 lowercase letters, digits or -");
    }
    let mut ids = HashSet::new();
    for skill in &skills.custom {
        if !is_token_name(&skill.id) || !ids.insert(skill.id.as_str()) {
            return bad("custom skill ids are unique and 1 to 48 lowercase letters, digits or -");
        }
        let name = skill.name.trim().chars().count();
        if name == 0 || name > 64 {
            return bad("a custom skill name has 1 to 64 characters");
        }
        if skill.body.chars().count() > MAX_SKILL_BODY {
            return Err(DesignError::Limit(format!(
                "a custom skill has at most {MAX_SKILL_BODY} characters"
            )));
        }
    }
    Ok(())
}

fn safe_css(value: &str, max: usize, extra: &[u8]) -> bool {
    let lower = value.to_ascii_lowercase();
    !value.trim().is_empty()
        && value.len() <= max
        && !lower.contains("url(")
        && !lower.contains("expression")
        && value.bytes().all(|byte| {
            byte.is_ascii_alphanumeric() || b"#(),.% -_/".contains(&byte) || extra.contains(&byte)
        })
}

fn is_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

pub fn is_token_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 48
        && !name.starts_with('-')
        && name
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

fn is_uniform(name: &str) -> bool {
    name.len() <= 32
        && name
            .bytes()
            .next()
            .is_some_and(|byte| byte.is_ascii_lowercase())
        && name
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
}

fn is_track(track: &str) -> bool {
    safe_css(track, 128, b"")
}

fn is_font_family(family: &str) -> bool {
    safe_css(family, 128, b"\"' ")
}

fn is_shadow(shadow: &str) -> bool {
    safe_css(shadow, 256, b"")
}

pub fn is_paint(paint: &str) -> bool {
    let lower = paint.to_ascii_lowercase();
    is_color(paint)
        || ((lower.starts_with("linear-gradient(") || lower.starts_with("radial-gradient("))
            && safe_css(paint, MAX_PAINT, b""))
}

fn validate_style(node: &Node, style: &Style) -> Result<(), DesignError> {
    if style.fill.as_deref().is_some_and(|fill| !is_paint(fill)) {
        return Err(invalid(
            node,
            "fills are CSS colors, var(--token) or a linear or radial gradient of at most 512 characters",
        ));
    }
    let colors = style
        .stroke
        .iter()
        .map(|stroke| &stroke.color)
        .chain(style.shadows.iter().flatten().map(|shadow| &shadow.color));
    for color in colors {
        if !is_color(color) {
            return Err(invalid(
                node,
                "colors are CSS colors or var(--token) of at most 64 characters",
            ));
        }
    }
    if style.corners.is_some_and(|corners| {
        !corners
            .iter()
            .all(|corner| in_range(*corner, 0.0, 10_000.0))
    }) {
        return Err(invalid(node, "corner radii must be between 0 and 10000"));
    }
    if let Some(shadows) = &style.shadows
        && (shadows.len() > 8
            || shadows.iter().any(|shadow| {
                !in_range(shadow.x, -1000.0, 1000.0)
                    || !in_range(shadow.y, -1000.0, 1000.0)
                    || !in_range(shadow.blur, 0.0, 1000.0)
                    || !in_range(shadow.spread, -1000.0, 1000.0)
            }))
    {
        return Err(invalid(
            node,
            "at most 8 shadows with offsets and spread within 1000 and blur 0 to 1000",
        ));
    }
    if [style.blur, style.backdrop_blur]
        .into_iter()
        .flatten()
        .any(|blur| !in_range(blur, 0.0, 250.0))
    {
        return Err(invalid(
            node,
            "blur and backdrop blur must be between 0 and 250",
        ));
    }
    if let Some(stroke) = &style.stroke
        && !(stroke.width.is_finite() && (0.0..=100.0).contains(&stroke.width))
    {
        return Err(invalid(node, "stroke width must be between 0 and 100"));
    }
    if !(style.radius.is_finite() && (0.0..=10_000.0).contains(&style.radius)) {
        return Err(invalid(node, "radius must be between 0 and 10000"));
    }
    if !(style.opacity.is_finite() && (0.0..=1.0).contains(&style.opacity)) {
        return Err(invalid(node, "opacity must be between 0 and 1"));
    }
    Ok(())
}

pub fn is_color(color: &str) -> bool {
    let lower = color.to_ascii_lowercase();
    !color.is_empty()
        && color.len() <= 64
        && !lower.contains("url(")
        && !lower.contains("expression")
        && color
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"#(),.% -_/".contains(&byte))
}

pub fn bounds(nodes: &[Node]) -> Option<Rect> {
    nodes
        .iter()
        .filter(|node| node.parent.is_none() && node.visible)
        .map(Node::rect)
        .reduce(|union, rect| {
            let x = union.x.min(rect.x);
            let y = union.y.min(rect.y);
            Rect {
                x,
                y,
                width: (union.x + union.width).max(rect.x + rect.width) - x,
                height: (union.y + union.height).max(rect.y + rect.height) - y,
            }
        })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::document::{Breakpoint, FrameProps, TextAlign, TextProps};
    use serde_json::json;

    pub(crate) fn frame(id: &str, x: f64) -> Node {
        Node {
            id: id.to_owned(),
            parent: None,
            name: id.to_owned(),
            kind: NodeKind::Frame,
            x,
            y: 0.0,
            width: 1440.0,
            height: 900.0,
            visible: true,
            locked: false,
            style: Style {
                fill: Some("#ffffff".to_owned()),
                ..Style::default()
            },
            frame: Some(FrameProps {
                breakpoint: Breakpoint::Desktop,
                clip: true,
            }),
            layout: None,
            text: None,
            code: None,
            component: None,
            asset: None,
            grid_item: None,
            bindings: None,
            shader: None,
            vector: None,
            motion: None,
        }
    }

    pub(crate) fn text(id: &str, parent: &str) -> Node {
        Node {
            id: id.to_owned(),
            parent: Some(parent.to_owned()),
            name: id.to_owned(),
            kind: NodeKind::Text,
            x: 10.0,
            y: 10.0,
            width: 200.0,
            height: 30.0,
            visible: true,
            locked: false,
            style: Style::default(),
            frame: None,
            layout: None,
            text: Some(TextProps {
                content: "Hello".to_owned(),
                font_size: 16.0,
                font_weight: 400,
                line_height: 1.4,
                align: TextAlign::Left,
                font_size_unit: None,
                line_height_unit: None,
                letter_spacing: None,
                letter_spacing_unit: None,
                font_family: None,
                transform: None,
                decoration: None,
            }),
            code: None,
            component: None,
            asset: None,
            grid_item: None,
            bindings: None,
            shader: None,
            vector: None,
            motion: None,
        }
    }

    fn ids(nodes: &[Node]) -> Vec<&str> {
        nodes.iter().map(|node| node.id.as_str()).collect()
    }

    #[test]
    fn inserts_at_a_sibling_index_and_moves_between_parents() {
        let mut nodes = vec![frame("a", 0.0), frame("b", 2000.0)];
        apply(
            &mut nodes,
            vec![
                NodeOp::Insert {
                    node: Box::new(text("t1", "a")),
                    index: None,
                },
                NodeOp::Insert {
                    node: Box::new(text("t2", "a")),
                    index: Some(0),
                },
                NodeOp::Move {
                    id: "t1".to_owned(),
                    parent: Some("b".to_owned()),
                    index: 0,
                },
            ],
        )
        .unwrap();
        assert_eq!(ids(&nodes), ["a", "b", "t2", "t1"]);
        assert_eq!(nodes[3].parent.as_deref(), Some("b"));
    }

    #[test]
    fn delete_removes_the_whole_subtree_and_update_keeps_the_parent() {
        let mut nodes = vec![frame("a", 0.0), text("t", "a"), frame("b", 2000.0)];
        let set = json!({ "x": 99.0, "style": { "fill": "#ff0000" }, "text": { "content": "Hi" } });
        let Value::Object(set) = set else {
            unreachable!()
        };
        apply(
            &mut nodes,
            vec![NodeOp::Update {
                id: "t".to_owned(),
                set,
            }],
        )
        .unwrap();
        assert_eq!(nodes[1].parent.as_deref(), Some("a"));
        assert_eq!(nodes[1].x, 99.0);
        assert_eq!(nodes[1].style.fill.as_deref(), Some("#ff0000"));
        assert_eq!(
            nodes[1].text.as_ref().map(|text| text.content.as_str()),
            Some("Hi")
        );
        assert_eq!(
            nodes[1].text.as_ref().map(|text| text.font_size),
            Some(16.0)
        );
        apply(&mut nodes, vec![NodeOp::Delete { id: "a".to_owned() }]).unwrap();
        assert_eq!(ids(&nodes), ["b"]);
    }

    #[test]
    fn refuses_cycles_duplicates_bad_parents_and_bad_values() {
        let base = vec![frame("a", 0.0), text("t", "a")];
        let refused = |ops: Vec<NodeOp>| {
            let mut nodes = base.clone();
            apply(&mut nodes, ops).unwrap_err()
        };
        refused(vec![NodeOp::Move {
            id: "a".to_owned(),
            parent: Some("a".to_owned()),
            index: 0,
        }]);
        let Value::Object(reparent) = json!({ "parent": null }) else {
            unreachable!()
        };
        refused(vec![NodeOp::Update {
            id: "t".to_owned(),
            set: reparent,
        }]);
        let Value::Object(untext) = json!({ "text": null }) else {
            unreachable!()
        };
        refused(vec![NodeOp::Update {
            id: "t".to_owned(),
            set: untext,
        }]);
        refused(vec![NodeOp::Insert {
            node: Box::new(frame("a", 1.0)),
            index: None,
        }]);
        refused(vec![NodeOp::Insert {
            node: Box::new(text("u", "t")),
            index: None,
        }]);
        let mut wide = frame("w", 0.0);
        wide.width = f64::NAN;
        refused(vec![NodeOp::Insert {
            node: Box::new(wide),
            index: None,
        }]);
        let mut sneaky = frame("s", 0.0);
        sneaky.style.fill = Some("url(https://example.com/x.png)".to_owned());
        refused(vec![NodeOp::Insert {
            node: Box::new(sneaky),
            index: None,
        }]);
        let mut mixed = frame("m", 0.0);
        mixed.text = text("x", "a").text;
        refused(vec![NodeOp::Insert {
            node: Box::new(mixed),
            index: None,
        }]);
    }

    #[test]
    fn code_layers_hold_full_screens_up_to_256_kib() {
        let mut node = frame("c", 0.0);
        node.kind = NodeKind::Code;
        node.frame = None;
        node.code = Some(crate::document::CodeProps {
            language: crate::document::CodeLanguage::Html,
            source: "a".repeat(MAX_CODE),
        });
        assert!(validate(std::slice::from_ref(&node)).is_ok());
        if let Some(code) = node.code.as_mut() {
            code.source.push('a');
        }
        assert!(validate(&[node]).is_err());
    }

    #[test]
    fn a_failed_batch_reports_the_first_unknown_node() {
        let mut nodes = vec![frame("a", 0.0)];
        assert_eq!(
            apply(
                &mut nodes,
                vec![NodeOp::Delete {
                    id: "zz".to_owned()
                }]
            ),
            Err(DesignError::UnknownNode("zz".to_owned()))
        );
    }

    #[test]
    fn bounds_cover_visible_top_level_nodes() {
        let mut hidden = frame("c", -5000.0);
        hidden.visible = false;
        let nodes = vec![frame("a", 0.0), frame("b", 2000.0), hidden, text("t", "a")];
        assert_eq!(
            bounds(&nodes),
            Some(Rect {
                x: 0.0,
                y: 0.0,
                width: 3440.0,
                height: 900.0
            })
        );
        assert_eq!(bounds(&[]), None);
    }

    #[test]
    fn golden_vectors_shared_with_the_frontend_hold() {
        let cases: Vec<Value> = serde_json::from_str(include_str!("../fixtures/ops.json")).unwrap();
        for case in cases {
            let name = case["name"].as_str().unwrap();
            let mut nodes: Vec<Node> = serde_json::from_value(case["nodes"].clone()).unwrap();
            let ops: Vec<NodeOp> = serde_json::from_value(case["ops"].clone()).unwrap();
            let outcome = apply(&mut nodes, ops);
            match case.get("expected") {
                Some(expected) => {
                    outcome.unwrap_or_else(|error| panic!("{name}: {error}"));
                    let expected: Vec<Node> = serde_json::from_value(expected.clone()).unwrap();
                    assert_eq!(nodes, expected, "{name}");
                }
                None => assert!(outcome.is_err(), "{name} should fail"),
            }
        }
    }

    #[test]
    fn tokens_are_validated_by_name_value_and_count() {
        let mut tokens = DesignTokens::default();
        validate_tokens(&tokens).unwrap();
        tokens
            .colors
            .insert("Bad Name".to_owned(), "#000".to_owned());
        assert!(validate_tokens(&tokens).is_err());
        let mut tokens = DesignTokens::default();
        tokens
            .shadows
            .insert("glow".to_owned(), "0 0 4px url(x)".to_owned());
        assert!(validate_tokens(&tokens).is_err());
        let mut tokens = DesignTokens::default();
        for at in 0..MAX_TOKENS {
            tokens.spacing.insert(format!("s{at}"), 4.0);
        }
        assert!(matches!(
            validate_tokens(&tokens),
            Err(DesignError::Limit(_))
        ));
        assert!(is_paint(
            "radial-gradient(circle at 50% 50%, #fff 0%, var(--ds-color-brand) 100%)"
        ));
        assert!(!is_paint("linear-gradient(red, url(x))"));
    }

    #[test]
    fn token_colors_are_accepted() {
        assert!(is_color("var(--color-background-primary-default)"));
        assert!(is_color("rgb(0 0 0 / 0.5)"));
        assert!(!is_color("red; background: url(x)"));
    }
}
