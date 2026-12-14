use std::collections::{BTreeMap, BTreeSet, HashMap};

use crate::family::{
    AssetInfo, Branch, BranchSpec, DesignError, EdgeSpec, Graph, JourneyEdge, JourneyNode,
    JourneySpec, NodeKind, NodeSpec, Platform, Rect, Screen, ScreenSpec, Variant, VariantSpec,
    Variants,
};

pub const MOBILE_WIDTH: f64 = 200.0;
pub const DESKTOP_WIDTH: f64 = 440.0;
pub const DECISION_WIDTH: f64 = 160.0;
pub const TEXT_WIDTH: f64 = 220.0;
pub const HEADER_HEIGHT: f64 = 54.0;
pub const DECISION_HEIGHT: f64 = 76.0;
pub const TEXT_HEIGHT: f64 = 88.0;
const SPINE_GAP: f64 = 104.0;
const BRANCH_COL_GAP: f64 = 32.0;
const BRANCH_ROW_GAP: f64 = 48.0;
const BRANCH_PAD_X: f64 = 28.0;
const BRANCH_PAD_TOP: f64 = 64.0;
const BRANCH_PAD_BOTTOM: f64 = 28.0;
const BRANCH_SIBLING_GAP: f64 = 36.0;
const BRANCH_TOP_GAP: f64 = 116.0;
const CANVAS_PAD: f64 = 56.0;
const LABEL_LIFT: f64 = 20.0;
const DEFAULT_BRANCH_COLS: usize = 3;
pub const MAX_SCREENS: usize = 200;
pub const MAX_NODES: usize = 400;
pub const MAX_BRANCHES: usize = 64;
const MAX_ID: usize = 64;
const MAX_TEXT: usize = 300;
const MAX_POINTS: usize = 64;
const MAX_COORD: f64 = 100_000.0;
const MAX_WIDTH: f64 = 4000.0;
const MAX_HEIGHT: f64 = 40_000.0;

pub struct Laid {
    pub screens: BTreeMap<String, Screen>,
    pub graph: Graph,
    pub branches: Vec<Branch>,
    pub assets: BTreeSet<String>,
}

fn invalid(message: impl Into<String>) -> DesignError {
    DesignError::Invalid(message.into())
}

fn on_canvas(values: &[f64]) -> bool {
    values
        .iter()
        .all(|value| value.is_finite() && (0.0..=MAX_COORD).contains(value))
}

fn extent(value: f64, max: f64) -> bool {
    value.is_finite() && value > 0.0 && value <= max
}

fn id(value: &str, what: &str) -> Result<(), DesignError> {
    let mut bytes = value.bytes();
    let starts = bytes.next().is_some_and(|byte| byte.is_ascii_alphabetic());
    if starts
        && value.len() <= MAX_ID
        && bytes.all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    {
        return Ok(());
    }
    Err(invalid(format!(
        "{what} id {value:?} must start with a letter and use only letters, digits, _ or - (at most 64)"
    )))
}

fn text(value: &str, what: &str) -> Result<(), DesignError> {
    if value.trim().is_empty() || value.chars().count() > MAX_TEXT {
        return Err(invalid(format!(
            "{what} needs visible text of at most 300 characters"
        )));
    }
    Ok(())
}

fn optional_text(value: Option<&String>, what: &str) -> Result<(), DesignError> {
    match value {
        Some(value) if value.chars().count() > MAX_TEXT => {
            Err(invalid(format!("{what} is longer than 300 characters")))
        }
        _ => Ok(()),
    }
}

fn variant(
    spec: Option<&VariantSpec>,
    assets: &impl Fn(&str) -> Option<AssetInfo>,
    key: &str,
) -> Result<Option<Variant>, DesignError> {
    let Some(spec) = spec else {
        return Ok(None);
    };
    let info = assets(&spec.asset).ok_or_else(|| {
        invalid(format!(
            "screen {key:?} uses asset {:?}, which was never uploaded",
            spec.asset
        ))
    })?;
    Ok(Some(Variant {
        asset_id: info.id.clone(),
        mime: info.mime,
        width: info.width,
        height: info.height,
        sha256: info.id,
        provenance: spec.provenance.clone(),
    }))
}

fn screen(
    key: &str,
    spec: &ScreenSpec,
    assets: &impl Fn(&str) -> Option<AssetInfo>,
) -> Result<Screen, DesignError> {
    id(key, "screen")?;
    text(&spec.title, "a screen title")?;
    optional_text(spec.version_label.as_ref(), "a version label")?;
    let variants = Variants {
        light: variant(spec.variants.light.as_ref(), assets, key)?,
        dark: variant(spec.variants.dark.as_ref(), assets, key)?,
    };
    if variants.light.is_none() && variants.dark.is_none() {
        return Err(invalid(format!(
            "screen {key:?} needs a light or a dark capture"
        )));
    }
    Ok(Screen {
        title: spec.title.trim().to_owned(),
        platform: spec.platform,
        historical: spec.historical,
        version_label: spec.version_label.clone(),
        variants,
    })
}

pub fn captured(screen: &Screen) -> Option<&Variant> {
    screen
        .variants
        .light
        .as_ref()
        .or(screen.variants.dark.as_ref())
}

pub fn platform_of(screen: &Screen, journey: Option<Platform>) -> Platform {
    screen.platform.or(journey).unwrap_or_else(|| {
        captured(screen).map_or(Platform::DesktopWeb, |variant| {
            if variant.height > variant.width {
                Platform::Mobile
            } else {
                Platform::DesktopWeb
            }
        })
    })
}

struct Measure<'a> {
    screens: &'a BTreeMap<String, Screen>,
    platform: Option<Platform>,
}

impl Measure<'_> {
    fn screen(&self, node: &NodeSpec) -> Result<Option<&Screen>, DesignError> {
        match (node.kind, node.screen.as_deref()) {
            (NodeKind::Screen, Some(key)) => self.screens.get(key).map(Some).ok_or_else(|| {
                invalid(format!(
                    "node {:?} shows screen {key:?}, which is not in screens",
                    node.id
                ))
            }),
            (NodeKind::Screen, None) => Err(invalid(format!(
                "screen node {:?} needs a screen key",
                node.id
            ))),
            _ => Ok(None),
        }
    }

    fn size(&self, node: &NodeSpec) -> Result<(f64, f64), DesignError> {
        let screen = self.screen(node)?;
        let width = node.width.unwrap_or(match (node.kind, screen) {
            (NodeKind::Decision, _) => DECISION_WIDTH,
            (NodeKind::Text, _) => TEXT_WIDTH,
            (_, Some(screen)) if platform_of(screen, self.platform) == Platform::Mobile => {
                MOBILE_WIDTH
            }
            _ => DESKTOP_WIDTH,
        });
        if !extent(width, MAX_WIDTH) {
            return Err(invalid(format!(
                "node {:?} needs a width between 0 and 4000",
                node.id
            )));
        }
        let height = node.height.unwrap_or_else(|| match (node.kind, screen) {
            (NodeKind::Decision, _) => DECISION_HEIGHT,
            (NodeKind::Text, _) => TEXT_HEIGHT,
            (_, Some(screen)) => {
                let aspect = captured(screen).map_or(0.64, |variant| {
                    f64::from(variant.height) / f64::from(variant.width)
                });
                HEADER_HEIGHT + (width * aspect).round()
            }
            _ => HEADER_HEIGHT,
        });
        if !extent(height, MAX_HEIGHT) {
            return Err(invalid(format!(
                "node {:?} needs a height between 0 and 40000",
                node.id
            )));
        }
        Ok((width, height))
    }
}

fn place(
    node: &NodeSpec,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<JourneyNode, DesignError> {
    id(&node.id, "node")?;
    text(&node.title, "a node title")?;
    optional_text(node.subtitle.as_ref(), "a node subtitle")?;
    optional_text(node.state.as_ref(), "a node state")?;
    let x = node.x.unwrap_or(x);
    let y = node.y.unwrap_or(y);
    if !on_canvas(&[x, y]) {
        return Err(invalid(format!(
            "node {:?} needs x and y between 0 and 100000",
            node.id
        )));
    }
    Ok(JourneyNode {
        id: node.id.clone(),
        kind: node.kind,
        title: node.title.trim().to_owned(),
        subtitle: node.subtitle.clone(),
        x,
        y,
        width,
        height,
        state: node.state.clone(),
        screen: node.screen.clone(),
    })
}

fn mid(a: f64, b: f64) -> f64 {
    ((a + b) / 2.0).round()
}

fn edge(
    spec: &EdgeSpec,
    points: Vec<[f64; 2]>,
    label_at: [f64; 2],
) -> Result<JourneyEdge, DesignError> {
    optional_text(spec.label.as_ref(), "an edge label")?;
    let points = spec.points.clone().unwrap_or(points);
    if points.len() < 2
        || points.len() > MAX_POINTS
        || !on_canvas(points.as_flattened())
        || spec.label_at.is_some_and(|at| !on_canvas(&at))
    {
        return Err(invalid(format!(
            "edge {} -> {} needs 2 to 64 points and a label position between 0 and 100000",
            spec.from, spec.to
        )));
    }
    Ok(JourneyEdge {
        from: spec.from.clone(),
        to: spec.to.clone(),
        label_at: spec
            .label
            .as_ref()
            .map(|_| spec.label_at.unwrap_or(label_at)),
        label: spec.label.clone(),
        points,
        tone: spec.tone,
    })
}

fn elbow(ax: f64, ay: f64, bx: f64, by: f64) -> (Vec<[f64; 2]>, [f64; 2]) {
    let middle = mid(ay, by);
    let points = if (ax - bx).abs() < 0.5 {
        vec![[ax, ay], [bx, by]]
    } else {
        vec![[ax, ay], [ax, middle], [bx, middle], [bx, by]]
    };
    (points, [mid(ax, bx), middle])
}

type Placed = HashMap<String, JourneyNode>;

fn find<'a>(
    id: &str,
    first: &'a Placed,
    second: &'a Placed,
) -> Result<&'a JourneyNode, DesignError> {
    first
        .get(id)
        .or_else(|| second.get(id))
        .ok_or_else(|| invalid(format!("an edge references unknown node {id:?}")))
}

fn branch(
    spec: &BranchSpec,
    measure: &Measure<'_>,
    spine: &Placed,
    top: f64,
    min_x: &mut f64,
    taken: &mut BTreeSet<String>,
) -> Result<Branch, DesignError> {
    id(&spec.id, "branch")?;
    text(&spec.title, "a branch title")?;
    text(&spec.action, "a branch action")?;
    let anchor = spine
        .get(&spec.from)
        .filter(|node| node.kind == NodeKind::Screen)
        .ok_or_else(|| {
            invalid(format!(
                "branch {:?} must start from a main-path screen, not {:?}",
                spec.id, spec.from
            ))
        })?;
    if let Some(hotspot) = spec.hotspot {
        let [x, y, width, height] = hotspot;
        let inside = hotspot.iter().all(|value| (0.0..=100.0).contains(value))
            && x + width <= 100.0
            && y + height <= 100.0;
        if !inside {
            return Err(invalid(format!(
                "branch {:?} hotspot must stay within 0-100 percent",
                spec.id
            )));
        }
    }
    if spec.nodes.is_empty() {
        return Err(invalid(format!("branch {:?} needs nodes", spec.id)));
    }
    if let Some(bounds) = spec.bounds
        && !(on_canvas(&[bounds.x, bounds.y])
            && extent(bounds.width, MAX_COORD)
            && extent(bounds.height, MAX_COORD))
    {
        return Err(invalid(format!(
            "branch {:?} bounds must stay between 0 and 100000",
            spec.id
        )));
    }
    let measured = spec
        .nodes
        .iter()
        .map(|node| measure.size(node).map(|size| (node, size)))
        .collect::<Result<Vec<_>, _>>()?;
    let cols = spec
        .cols
        .and_then(|cols| usize::try_from(cols).ok())
        .filter(|cols| *cols > 0)
        .unwrap_or(DEFAULT_BRANCH_COLS)
        .min(measured.len());
    let rows = measured.len().div_ceil(cols);
    let mut widths = vec![0.0_f64; cols];
    let mut heights = vec![0.0_f64; rows];
    for (index, (_, (width, height))) in measured.iter().enumerate() {
        widths[index % cols] = widths[index % cols].max(*width);
        heights[index / cols] = heights[index / cols].max(*height);
    }
    let gaps = |count: usize, gap: f64| {
        gap * f64::from(u32::try_from(count.saturating_sub(1)).unwrap_or(0))
    };
    let inner_width = widths.iter().sum::<f64>() + gaps(cols, BRANCH_COL_GAP);
    let inner_height = heights.iter().sum::<f64>() + gaps(rows, BRANCH_ROW_GAP);
    let box_x = (anchor.x - BRANCH_PAD_X).max(CANVAS_PAD).max(*min_x);
    let box_y = top;
    let box_width = inner_width + BRANCH_PAD_X * 2.0;
    let box_height = inner_height + BRANCH_PAD_TOP + BRANCH_PAD_BOTTOM;
    *min_x = box_x + box_width + BRANCH_SIBLING_GAP;
    let mut placed = Placed::new();
    let mut nodes = Vec::with_capacity(measured.len());
    for (index, (node, (width, height))) in measured.iter().enumerate() {
        let (col, row) = (index % cols, index / cols);
        let x = box_x
            + BRANCH_PAD_X
            + widths[..col]
                .iter()
                .map(|w| w + BRANCH_COL_GAP)
                .sum::<f64>();
        let y = box_y
            + BRANCH_PAD_TOP
            + heights[..row]
                .iter()
                .map(|h| h + BRANCH_ROW_GAP)
                .sum::<f64>();
        if !taken.insert(node.id.clone()) {
            return Err(invalid(format!("node id {:?} is used twice", node.id)));
        }
        let node = place(node, x, y, *width, *height)?;
        placed.insert(node.id.clone(), node.clone());
        nodes.push(node);
    }
    let edges = match spec.edges.as_deref() {
        Some(edges) if !edges.is_empty() => edges
            .iter()
            .map(|spec| {
                let from = find(&spec.from, &placed, spine)?;
                let to = find(&spec.to, &placed, spine)?;
                let (points, label_at) = elbow(
                    (from.x + from.width / 2.0).round(),
                    from.y + from.height,
                    (to.x + to.width / 2.0).round(),
                    to.y,
                );
                edge(spec, points, label_at)
            })
            .collect::<Result<Vec<_>, _>>()?,
        _ => {
            let first = &nodes[0];
            let (points, label_at) = elbow(
                (anchor.x + anchor.width / 2.0).round(),
                anchor.y + anchor.height + 52.0,
                (first.x + first.width / 2.0).round(),
                box_y,
            );
            let auto = EdgeSpec {
                from: spec.from.clone(),
                to: first.id.clone(),
                points: None,
                label: None,
                label_at: None,
                tone: crate::family::Tone::Neutral,
            };
            vec![edge(&auto, points, label_at)?]
        }
    };
    Ok(Branch {
        id: spec.id.clone(),
        from: spec.from.clone(),
        title: spec.title.trim().to_owned(),
        action: spec.action.trim().to_owned(),
        hotspot: spec.hotspot,
        bounds: spec.bounds.unwrap_or(Rect {
            x: box_x,
            y: box_y,
            width: box_width,
            height: box_height,
        }),
        nodes,
        edges,
    })
}

pub fn lay_out(
    spec: &JourneySpec,
    assets: impl Fn(&str) -> Option<AssetInfo>,
) -> Result<Laid, DesignError> {
    text(&spec.title, "the journey title")?;
    optional_text(spec.subtitle.as_ref(), "the journey subtitle")?;
    if spec.screens.len() > MAX_SCREENS {
        return Err(DesignError::Limit(
            "a journey has at most 200 screens".to_owned(),
        ));
    }
    let total = spec.nodes.len()
        + spec
            .branches
            .iter()
            .map(|branch| branch.nodes.len())
            .sum::<usize>();
    if total > MAX_NODES || spec.branches.len() > MAX_BRANCHES {
        return Err(DesignError::Limit(
            "a journey has at most 400 nodes and 64 branches".to_owned(),
        ));
    }
    if spec.nodes.is_empty() {
        return Err(invalid("a journey needs at least one main-path node"));
    }
    let screens = spec
        .screens
        .iter()
        .map(|(key, screen_spec)| {
            screen(key, screen_spec, &assets).map(|screen| (key.clone(), screen))
        })
        .collect::<Result<BTreeMap<_, _>, _>>()?;
    let measure = Measure {
        screens: &screens,
        platform: spec.platform,
    };
    let measured = spec
        .nodes
        .iter()
        .map(|node| measure.size(node).map(|size| (node, size)))
        .collect::<Result<Vec<_>, _>>()?;
    let tallest = measured
        .iter()
        .map(|(_, (_, height))| *height)
        .fold(0.0, f64::max);
    let center = CANVAS_PAD + (tallest / 2.0).round();
    let mut cursor = CANVAS_PAD;
    let mut taken = BTreeSet::new();
    let mut spine = Placed::new();
    let mut nodes = Vec::with_capacity(measured.len());
    for (node, (width, height)) in &measured {
        if !taken.insert(node.id.clone()) {
            return Err(invalid(format!("node id {:?} is used twice", node.id)));
        }
        let placed = place(
            node,
            cursor,
            (center - (height / 2.0).round()).max(CANVAS_PAD),
            *width,
            *height,
        )?;
        cursor = placed.x + width + SPINE_GAP;
        spine.insert(placed.id.clone(), placed.clone());
        nodes.push(placed);
    }
    let straight = |from: &JourneyNode, to: &JourneyNode| {
        let (x1, x2) = (from.x + from.width, to.x);
        (
            vec![[x1, center], [x2, center]],
            [mid(x1, x2), center - LABEL_LIFT],
        )
    };
    let edges = match &spec.edges {
        Some(edges) => edges
            .iter()
            .map(|spec| {
                let none = Placed::new();
                let (from, to) = (
                    find(&spec.from, &spine, &none)?,
                    find(&spec.to, &spine, &none)?,
                );
                let (points, label_at) = straight(from, to);
                edge(spec, points, label_at)
            })
            .collect::<Result<Vec<_>, _>>()?,
        None => spec
            .nodes
            .windows(2)
            .map(|pair| {
                let (from, to) = (&spine[&pair[0].id], &spine[&pair[1].id]);
                let (points, label_at) = straight(from, to);
                let auto = EdgeSpec {
                    from: from.id.clone(),
                    to: to.id.clone(),
                    points: None,
                    label: pair[0].next_label.clone(),
                    label_at: None,
                    tone: crate::family::Tone::Neutral,
                };
                edge(&auto, points, label_at)
            })
            .collect::<Result<Vec<_>, _>>()?,
    };
    let spine_bottom = nodes
        .iter()
        .map(|node| node.y + node.height)
        .fold(0.0, f64::max);
    let mut width = nodes
        .iter()
        .map(|node| node.x + node.width)
        .fold(0.0, f64::max)
        + CANVAS_PAD;
    let mut height = spine_bottom + CANVAS_PAD;
    let mut min_x = CANVAS_PAD;
    let mut branches = Vec::with_capacity(spec.branches.len());
    let mut branch_ids = BTreeSet::new();
    for branch_spec in &spec.branches {
        if !branch_ids.insert(branch_spec.id.clone()) {
            return Err(invalid(format!(
                "branch id {:?} is used twice",
                branch_spec.id
            )));
        }
        let placed = branch(
            branch_spec,
            &measure,
            &spine,
            spine_bottom + BRANCH_TOP_GAP,
            &mut min_x,
            &mut taken,
        )?;
        width = width.max(placed.bounds.x + placed.bounds.width + CANVAS_PAD);
        height = height.max(placed.bounds.y + placed.bounds.height + CANVAS_PAD);
        branches.push(placed);
    }
    let assets = screens
        .values()
        .flat_map(|screen| {
            [
                screen.variants.light.as_ref(),
                screen.variants.dark.as_ref(),
            ]
        })
        .flatten()
        .map(|variant| variant.asset_id.clone())
        .collect();
    Ok(Laid {
        screens,
        graph: Graph {
            width,
            height,
            nodes,
            edges,
        },
        branches,
        assets,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::family::{Tone, VariantSpecs};

    fn info(id: &str) -> Option<AssetInfo> {
        let (width, height) = match id {
            "phone" => (390, 844),
            "web" => (1440, 900),
            _ => return None,
        };
        Some(AssetInfo {
            id: id.to_owned(),
            mime: "image/png".to_owned(),
            width,
            height,
            size: 10,
        })
    }

    fn shot(title: &str, light: Option<&str>, dark: Option<&str>) -> ScreenSpec {
        let variant = |asset: Option<&str>| {
            asset.map(|asset| VariantSpec {
                asset: asset.to_owned(),
                provenance: None,
            })
        };
        ScreenSpec {
            title: title.to_owned(),
            platform: None,
            historical: false,
            version_label: None,
            variants: VariantSpecs {
                light: variant(light),
                dark: variant(dark),
            },
        }
    }

    fn node(id: &str, kind: NodeKind, screen: Option<&str>) -> NodeSpec {
        NodeSpec {
            id: id.to_owned(),
            kind,
            title: id.to_owned(),
            subtitle: None,
            x: None,
            y: None,
            width: None,
            height: None,
            state: None,
            screen: screen.map(str::to_owned),
            next_label: None,
        }
    }

    fn journey() -> JourneySpec {
        let mut welcome = node("welcome", NodeKind::Screen, Some("welcome"));
        welcome.next_label = Some("Sign in".to_owned());
        JourneySpec {
            title: "Sign in".to_owned(),
            subtitle: None,
            platform: None,
            author_bot_id: None,
            author_place: None,
            screens: BTreeMap::from([
                (
                    "welcome".to_owned(),
                    shot("Welcome", Some("phone"), Some("phone")),
                ),
                ("home".to_owned(), shot("Home", Some("phone"), None)),
                ("error".to_owned(), shot("Error", None, Some("phone"))),
                (
                    "retry".to_owned(),
                    shot("Retry", Some("phone"), Some("phone")),
                ),
            ]),
            nodes: vec![
                welcome,
                node("method", NodeKind::Decision, None),
                node("home", NodeKind::Screen, Some("home")),
            ],
            edges: None,
            branches: vec![
                BranchSpec {
                    id: "auth".to_owned(),
                    from: "welcome".to_owned(),
                    title: "Auth states".to_owned(),
                    action: "Auth states".to_owned(),
                    hotspot: Some([10.0, 80.0, 80.0, 10.0]),
                    bounds: None,
                    nodes: vec![
                        node("error", NodeKind::Screen, Some("error")),
                        node("retry", NodeKind::Screen, Some("retry")),
                    ],
                    edges: None,
                    cols: None,
                },
                BranchSpec {
                    id: "later".to_owned(),
                    from: "welcome".to_owned(),
                    title: "Later".to_owned(),
                    action: "Later".to_owned(),
                    hotspot: None,
                    bounds: None,
                    nodes: vec![node("note", NodeKind::Text, None)],
                    edges: None,
                    cols: None,
                },
            ],
        }
    }

    #[test]
    fn the_spine_runs_left_to_right_centred_with_labelled_straight_edges() {
        let laid = lay_out(&journey(), info).unwrap();
        let [welcome, method, home] = &laid.graph.nodes[..] else {
            panic!("three spine nodes");
        };
        assert_eq!((welcome.x, welcome.width), (CANVAS_PAD, MOBILE_WIDTH));
        assert_eq!(
            welcome.height,
            HEADER_HEIGHT + (200.0_f64 * 844.0 / 390.0).round()
        );
        assert_eq!(method.x, welcome.x + welcome.width + SPINE_GAP);
        assert_eq!(home.x, method.x + DECISION_WIDTH + SPINE_GAP);
        let centre = |node: &JourneyNode| node.y + (node.height / 2.0).round();
        assert!((centre(welcome) - centre(method)).abs() <= 1.0);
        let first = &laid.graph.edges[0];
        assert_eq!(
            first.points,
            vec![[256.0, centre(welcome)], [360.0, centre(welcome)]]
        );
        assert_eq!(first.label.as_deref(), Some("Sign in"));
        assert_eq!(first.label_at, Some([308.0, centre(welcome) - LABEL_LIFT]));
        assert_eq!(laid.graph.edges[1].label, None);
        assert_eq!(laid.graph.edges[1].tone, Tone::Neutral);
    }

    #[test]
    fn sibling_branches_sit_below_the_spine_without_overlapping() {
        let laid = lay_out(&journey(), info).unwrap();
        let [auth, later] = &laid.branches[..] else {
            panic!("two branches");
        };
        let spine_bottom = laid
            .graph
            .nodes
            .iter()
            .map(|n| n.y + n.height)
            .fold(0.0, f64::max);
        assert_eq!(auth.bounds.y, spine_bottom + BRANCH_TOP_GAP);
        assert!(later.bounds.x >= auth.bounds.x + auth.bounds.width + BRANCH_SIBLING_GAP);
        assert_eq!(
            auth.nodes[1].x,
            auth.nodes[0].x + MOBILE_WIDTH + BRANCH_COL_GAP
        );
        for node in &auth.nodes {
            assert!(
                node.x >= auth.bounds.x && node.x + node.width <= auth.bounds.x + auth.bounds.width
            );
            assert!(node.y + node.height <= auth.bounds.y + auth.bounds.height);
        }
        assert_eq!(auth.edges[0].from, "welcome");
        assert_eq!(auth.edges[0].to, "error");
        assert_eq!(
            auth.edges[0].points.last(),
            Some(&[auth.nodes[0].x + 100.0, auth.bounds.y])
        );
        assert!(laid.graph.width >= later.bounds.x + later.bounds.width);
        assert!(laid.graph.height >= auth.bounds.y + auth.bounds.height);
    }

    #[test]
    fn a_single_theme_capture_is_kept_and_the_missing_one_is_empty() {
        let laid = lay_out(&journey(), info).unwrap();
        assert!(laid.screens["home"].variants.dark.is_none());
        assert!(laid.screens["error"].variants.light.is_none());
        assert_eq!(
            laid.screens["error"].variants.dark.as_ref().unwrap().width,
            390
        );
        assert!(laid.assets.contains("phone"));
    }

    #[test]
    fn explicit_coordinates_and_points_win() {
        let mut spec = journey();
        spec.nodes[1].x = Some(900.0);
        spec.nodes[1].y = Some(40.0);
        spec.edges = Some(vec![EdgeSpec {
            from: "welcome".to_owned(),
            to: "home".to_owned(),
            points: Some(vec![[1.0, 2.0], [3.0, 4.0]]),
            label: Some("Skip".to_owned()),
            label_at: Some([5.0, 6.0]),
            tone: Tone::Error,
        }]);
        let laid = lay_out(&spec, info).unwrap();
        assert_eq!(
            (laid.graph.nodes[1].x, laid.graph.nodes[1].y),
            (900.0, 40.0)
        );
        assert_eq!(laid.graph.edges[0].points, vec![[1.0, 2.0], [3.0, 4.0]]);
        assert_eq!(laid.graph.edges[0].label_at, Some([5.0, 6.0]));
        assert_eq!(laid.graph.edges[0].tone, Tone::Error);
    }

    #[test]
    fn desktop_web_captures_get_the_wide_card() {
        let mut spec = journey();
        spec.screens.insert(
            "web".to_owned(),
            shot("Dashboard", Some("web"), Some("web")),
        );
        spec.nodes.push(node("web", NodeKind::Screen, Some("web")));
        let laid = lay_out(&spec, info).unwrap();
        let web = laid.graph.nodes.iter().find(|n| n.id == "web").unwrap();
        assert_eq!(web.width, DESKTOP_WIDTH);
        assert_eq!(
            web.height,
            HEADER_HEIGHT + (440.0_f64 * 900.0 / 1440.0).round()
        );
    }

    #[test]
    fn rejects_broken_specs_with_a_reason() {
        type Break = Box<dyn Fn(&mut JourneySpec)>;
        let cases: Vec<(Break, &str)> = vec![
            (
                Box::new(|spec| spec.nodes[0].id = "1bad".to_owned()),
                "must start with a letter",
            ),
            (
                Box::new(|spec| spec.nodes[2].id = "welcome".to_owned()),
                "used twice",
            ),
            (
                Box::new(|spec| spec.nodes[0].screen = Some("nope".to_owned())),
                "not in screens",
            ),
            (
                Box::new(|spec| {
                    spec.screens
                        .get_mut("home")
                        .unwrap()
                        .variants
                        .light
                        .as_mut()
                        .unwrap()
                        .asset = "gone".to_owned()
                }),
                "never uploaded",
            ),
            (
                Box::new(|spec| spec.screens.get_mut("home").unwrap().variants.light = None),
                "light or a dark",
            ),
            (
                Box::new(|spec| spec.branches[0].from = "method".to_owned()),
                "main-path screen",
            ),
            (
                Box::new(|spec| spec.branches[0].hotspot = Some([90.0, 0.0, 20.0, 10.0])),
                "0-100",
            ),
            (Box::new(|spec| spec.nodes.clear()), "at least one"),
            (
                Box::new(|spec| spec.nodes[0].height = Some(f64::NAN)),
                "height between",
            ),
            (
                Box::new(|spec| spec.nodes[0].x = Some(1e9)),
                "between 0 and 100000",
            ),
            (
                Box::new(|spec| {
                    spec.branches[0].bounds = Some(Rect {
                        x: 0.0,
                        y: 0.0,
                        width: f64::INFINITY,
                        height: 10.0,
                    })
                }),
                "bounds must stay",
            ),
            (
                Box::new(|spec| {
                    spec.edges = Some(vec![EdgeSpec {
                        from: "welcome".to_owned(),
                        to: "ghost".to_owned(),
                        points: None,
                        label: None,
                        label_at: None,
                        tone: Tone::Neutral,
                    }])
                }),
                "unknown node",
            ),
            (
                Box::new(|spec| spec.title = " ".to_owned()),
                "journey title",
            ),
        ];
        for (break_it, reason) in cases {
            let mut spec = journey();
            break_it(&mut spec);
            match lay_out(&spec, info) {
                Err(DesignError::Invalid(message)) => {
                    assert!(message.contains(reason), "{message}")
                }
                other => panic!("{reason}: {:?}", other.map(|laid| laid.graph)),
            }
        }
    }
}
