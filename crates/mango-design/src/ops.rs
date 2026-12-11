use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value};

use crate::document::{Node, NodeKind, NodeOp, Style};
use crate::family::{DesignError, Rect};

pub const MAX_NODES: usize = 4000;
pub const MAX_DEPTH: usize = 32;
pub const MAX_NAME: usize = 128;
pub const MAX_TEXT: usize = 20_000;
pub const MAX_CODE: usize = 100_000;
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
    if node.id.is_empty()
        || node.id.len() > 64
        || !node
            .id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    {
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
    if let Some(layout) = &node.layout
        && std::iter::once(layout.gap)
            .chain(layout.padding)
            .any(|value| !value.is_finite() || !(0.0..=10_000.0).contains(&value))
    {
        return Err(invalid(node, "gap and padding must be between 0 and 10000"));
    }
    if let Some(text) = &node.text {
        if text.content.chars().count() > MAX_TEXT {
            return Err(invalid(node, "text is longer than 20000 characters"));
        }
        if !(1.0..=1000.0).contains(&text.font_size)
            || !(100..=1000).contains(&text.font_weight)
            || !(0.5..=5.0).contains(&text.line_height)
        {
            return Err(invalid(
                node,
                "font size 1 to 1000, weight 100 to 1000, line height 0.5 to 5",
            ));
        }
    }
    if let Some(code) = &node.code
        && code.source.len() > MAX_CODE
    {
        return Err(invalid(node, "code is larger than 100000 bytes"));
    }
    Ok(())
}

fn validate_style(node: &Node, style: &Style) -> Result<(), DesignError> {
    let colors = style
        .fill
        .iter()
        .chain(style.stroke.iter().map(|stroke| &stroke.color));
    for color in colors {
        if !is_color(color) {
            return Err(invalid(
                node,
                "colors are CSS colors or var(--token) of at most 64 characters",
            ));
        }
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
            }),
            code: None,
            component: None,
            asset: None,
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
    fn token_colors_are_accepted() {
        assert!(is_color("var(--color-background-primary-default)"));
        assert!(is_color("rgb(0 0 0 / 0.5)"));
        assert!(!is_color("red; background: url(x)"));
    }
}
