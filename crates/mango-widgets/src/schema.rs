use std::collections::BTreeMap;

use mango_protocol::widgets::{MAX_DEPTH, MAX_NODES, MIN_REFRESH_SECS, WidgetSize, WidgetsError};
use serde::Deserialize;
use serde::de::{self, Deserializer};
use serde_json::{Map, Value};

pub const SCHEMA: u16 = 1;
const MAX_TITLE_CHARS: usize = 60;
const MAX_DESCRIPTION_CHARS: usize = 300;
const MAX_ICON_CHARS: usize = 64;
const MAX_COLUMNS: u16 = 31;
const MAX_DOTS: f64 = 400.0;
const NAMED_COLORS: [&str; 22] = [
    "accent",
    "text",
    "secondary",
    "surface",
    "background",
    "white",
    "black",
    "clear",
    "red",
    "orange",
    "yellow",
    "green",
    "mint",
    "teal",
    "cyan",
    "blue",
    "indigo",
    "purple",
    "pink",
    "brown",
    "gray",
    "primary",
];

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WidgetSpec {
    #[serde(default = "schema_version")]
    pub schema: u16,
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub icon: String,
    #[serde(default = "all_sizes")]
    pub supported_sizes: Vec<WidgetSize>,
    #[serde(default)]
    pub theme: Theme,
    pub layout: Node,
    #[serde(default)]
    pub layouts: Layouts,
    #[serde(default)]
    pub data: Value,
    #[serde(default)]
    pub state: Value,
    #[serde(default)]
    pub source: Source,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub timezone: Option<String>,
    #[serde(default)]
    pub reset: Option<Reset>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Reset {
    pub every: Every,
    #[serde(default)]
    pub week_start: Option<WeekStart>,
    #[serde(default)]
    pub at: Option<String>,
    pub state: Map<String, Value>,
    #[serde(default)]
    pub upcoming: Vec<u64>,
    #[serde(default)]
    pub last_at: Option<u64>,
}

impl Reset {
    pub fn clock(&self) -> Option<(i8, i8)> {
        let Some(at) = &self.at else {
            return Some((0, 0));
        };
        let (hour, minute) = at.split_once(':')?;
        let digits = |part: &str| part.len() == 2 && part.bytes().all(|byte| byte.is_ascii_digit());
        if !digits(hour) || !digits(minute) {
            return None;
        }
        let (hour, minute) = (hour.parse().ok()?, minute.parse().ok()?);
        ((0..24).contains(&hour) && (0..60).contains(&minute)).then_some((hour, minute))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Every {
    Day,
    Week,
    Month,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WeekStart {
    #[default]
    Monday,
    Tuesday,
    Wednesday,
    Thursday,
    Friday,
    Saturday,
    Sunday,
}

impl WeekStart {
    pub const fn monday_offset(self) -> i8 {
        self as i8
    }
}

fn schema_version() -> u16 {
    SCHEMA
}

fn all_sizes() -> Vec<WidgetSize> {
    WidgetSize::ALL.to_vec()
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Theme {
    pub background: Option<Fill>,
    pub surface: Option<Color>,
    pub text: Option<Color>,
    pub secondary: Option<Color>,
    pub accent: Option<Color>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Layouts {
    pub small: Option<Node>,
    pub medium: Option<Node>,
    pub large: Option<Node>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Color(pub String);

impl<'de> Deserialize<'de> for Color {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = String::deserialize(deserializer)?;
        if is_color(&value) {
            Ok(Self(value))
        } else {
            Err(de::Error::custom(format!(
                "invalid color {value:?}: use #RGB, #RRGGBB, #RRGGBBAA or one of {}",
                NAMED_COLORS.join(", ")
            )))
        }
    }
}

pub fn is_color(value: &str) -> bool {
    match value.strip_prefix('#') {
        Some(hex) => {
            matches!(hex.len(), 3 | 6 | 8) && hex.bytes().all(|byte| byte.is_ascii_hexdigit())
        }
        None => NAMED_COLORS.contains(&value),
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum Fill {
    Color(Color),
    Gradient(Gradient),
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Gradient {
    pub colors: Vec<Color>,
    #[serde(default)]
    pub direction: Option<Direction>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Direction {
    Vertical,
    Horizontal,
    Diagonal,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum Num {
    Number(f64),
    Template(String),
}

#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum Series<T> {
    Values(Vec<T>),
    Path(String),
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Align {
    Start,
    Center,
    End,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ZAlign {
    Center,
    Top,
    Bottom,
    Leading,
    Trailing,
    TopLeading,
    TopTrailing,
    BottomLeading,
    BottomTrailing,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Weight {
    Regular,
    Medium,
    Semibold,
    Bold,
    Heavy,
    Black,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Design {
    Default,
    Rounded,
    Monospaced,
    Serif,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TimerStyle {
    Timer,
    Relative,
    Date,
    Time,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProgressStyle {
    Bar,
    Ring,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ButtonStyle {
    Filled,
    Tinted,
    Bordered,
    Plain,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Tone {
    Neutral,
    Accent,
    Success,
    Warning,
    Danger,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Flow {
    Vertical,
    Horizontal,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Condition {
    pub path: String,
    #[serde(default)]
    pub equals: Option<Value>,
    #[serde(default)]
    pub equals_path: Option<String>,
    #[serde(default)]
    pub not: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Border {
    pub color: Color,
    #[serde(default)]
    pub width: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Node {
    Vstack {
        children: Vec<Node>,
        spacing: Option<f64>,
        align: Option<Align>,
        padding: Option<f64>,
        when: Option<Condition>,
    },
    Hstack {
        children: Vec<Node>,
        spacing: Option<f64>,
        align: Option<Align>,
        padding: Option<f64>,
        when: Option<Condition>,
    },
    Zstack {
        children: Vec<Node>,
        align: Option<ZAlign>,
        when: Option<Condition>,
    },
    Grid {
        children: Vec<Node>,
        columns: u16,
        spacing: Option<f64>,
        when: Option<Condition>,
    },
    Spacer {
        min: Option<f64>,
        when: Option<Condition>,
    },
    Divider {
        color: Option<Color>,
        when: Option<Condition>,
    },
    #[serde(rename = "box")]
    Frame {
        child: Box<Node>,
        padding: Option<f64>,
        radius: Option<f64>,
        background: Option<Fill>,
        border: Option<Border>,
        #[serde(default)]
        clip: bool,
        #[serde(default)]
        expand: bool,
        when: Option<Condition>,
    },
    Text {
        content: String,
        size: Option<f64>,
        weight: Option<Weight>,
        design: Option<Design>,
        color: Option<Color>,
        align: Option<Align>,
        max_lines: Option<u16>,
        #[serde(default)]
        tabular: bool,
        when: Option<Condition>,
    },
    Timer {
        target: String,
        style: Option<TimerStyle>,
        size: Option<f64>,
        weight: Option<Weight>,
        design: Option<Design>,
        color: Option<Color>,
        align: Option<Align>,
        when: Option<Condition>,
    },
    Icon {
        name: String,
        size: Option<f64>,
        color: Option<Color>,
        when: Option<Condition>,
    },
    Badge {
        label: String,
        tone: Option<Tone>,
        color: Option<Color>,
        background: Option<Color>,
        when: Option<Condition>,
    },
    Progress {
        value: Num,
        style: Option<ProgressStyle>,
        color: Option<Color>,
        track_color: Option<Color>,
        label: Option<String>,
        size: Option<f64>,
        when: Option<Condition>,
    },
    BarChart {
        values: Series<f64>,
        labels: Option<Series<String>>,
        color: Option<Color>,
        #[serde(default)]
        show_labels: bool,
        height: Option<f64>,
        when: Option<Condition>,
    },
    Sparkline {
        values: Series<f64>,
        color: Option<Color>,
        #[serde(default)]
        fill: bool,
        height: Option<f64>,
        line_width: Option<f64>,
        when: Option<Condition>,
    },
    DotGrid {
        total: Num,
        filled: Option<Num>,
        states: Option<Series<String>>,
        columns: u16,
        dot_size: Option<f64>,
        spacing: Option<f64>,
        color: Option<Color>,
        empty_color: Option<Color>,
        colors: Option<BTreeMap<String, Color>>,
        when: Option<Condition>,
    },
    Button {
        label: Option<String>,
        icon: Option<String>,
        child: Option<Box<Node>>,
        style: Option<ButtonStyle>,
        color: Option<Color>,
        action: Action,
        when: Option<Condition>,
    },
    Toggle {
        label: String,
        state_key: String,
        color: Option<Color>,
        action: Option<Action>,
        when: Option<Condition>,
    },
    Repeat {
        items: String,
        child: Box<Node>,
        limit: Option<u16>,
        direction: Option<Flow>,
        spacing: Option<f64>,
        when: Option<Condition>,
    },
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Action {
    Increment {
        path: String,
        #[serde(default = "one")]
        delta: f64,
        min: Option<f64>,
        max: Option<f64>,
    },
    SetState {
        path: String,
        value: Value,
    },
    ToggleState {
        path: String,
    },
    OpenUrl {
        url: String,
    },
    OpenBot {
        bot_id: Option<u64>,
        place: Option<String>,
        prompt: Option<String>,
        #[serde(default)]
        auto_send: bool,
    },
    OpenApp {
        slug: String,
        place: Option<String>,
    },
    Refresh,
}

fn one() -> f64 {
    1.0
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Source {
    #[default]
    Manual,
    AppBackend {
        app_slug: String,
        method: String,
        #[serde(default)]
        params: Value,
        interval_secs: u64,
        pick: Option<String>,
    },
    Http {
        url: String,
        #[serde(default)]
        method: HttpMethod,
        #[serde(default)]
        headers: BTreeMap<String, String>,
        #[serde(default)]
        vault_headers: BTreeMap<String, String>,
        body: Option<Value>,
        interval_secs: u64,
        pick: Option<String>,
    },
}

impl Source {
    pub fn interval_secs(&self) -> Option<u64> {
        match self {
            Self::Manual => None,
            Self::AppBackend { interval_secs, .. } | Self::Http { interval_secs, .. } => {
                Some(*interval_secs)
            }
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum HttpMethod {
    #[default]
    Get,
    Post,
}

pub fn parse_spec(value: &Value) -> Result<WidgetSpec, WidgetsError> {
    let spec: WidgetSpec = serde_json::from_value(value.clone())
        .map_err(|error| WidgetsError::Invalid(format!("invalid widget spec: {error}")))?;
    check_spec(&spec)?;
    Ok(spec)
}

pub fn parse_action(text: &str) -> Result<Action, WidgetsError> {
    let action: Action = serde_json::from_str(text)
        .map_err(|error| WidgetsError::Invalid(format!("invalid widget action: {error}")))?;
    check_action(&action)?;
    Ok(action)
}

fn invalid(message: impl Into<String>) -> WidgetsError {
    WidgetsError::Invalid(message.into())
}

fn check_spec(spec: &WidgetSpec) -> Result<(), WidgetsError> {
    if spec.schema != SCHEMA {
        return Err(invalid(format!(
            "unsupported widget schema {}: use {SCHEMA}",
            spec.schema
        )));
    }
    let title = spec.title.trim();
    if title.is_empty() || title.chars().count() > MAX_TITLE_CHARS {
        return Err(invalid(format!(
            "the title needs 1 to {MAX_TITLE_CHARS} characters"
        )));
    }
    if spec.description.chars().count() > MAX_DESCRIPTION_CHARS {
        return Err(invalid(format!(
            "the description has more than {MAX_DESCRIPTION_CHARS} characters"
        )));
    }
    if spec.icon.chars().count() > MAX_ICON_CHARS {
        return Err(invalid(format!(
            "the icon name has more than {MAX_ICON_CHARS} characters"
        )));
    }
    if spec.supported_sizes.is_empty() {
        return Err(invalid("supported_sizes needs at least one size"));
    }
    let mut sizes = spec.supported_sizes.clone();
    sizes.sort();
    sizes.dedup();
    if sizes.len() != spec.supported_sizes.len() {
        return Err(invalid("supported_sizes lists a size twice"));
    }
    for (size, layout) in [
        (WidgetSize::Small, &spec.layouts.small),
        (WidgetSize::Medium, &spec.layouts.medium),
        (WidgetSize::Large, &spec.layouts.large),
    ] {
        if layout.is_some() && !spec.supported_sizes.contains(&size) {
            return Err(invalid(format!(
                "layouts.{} is given but {} is not in supported_sizes",
                size.as_str(),
                size.as_str()
            )));
        }
    }
    if let Some(gradient) = spec.theme.background.as_ref().and_then(gradient) {
        check_gradient(gradient)?;
    }
    if let Some(Fill::Color(Color(name))) = &spec.theme.background
        && name == "background"
    {
        return Err(invalid(
            "theme.background is a color or a gradient, not \"background\"",
        ));
    }
    for value in [&spec.data, &spec.state] {
        if !(value.is_object() || value.is_null()) {
            return Err(invalid("data and state must be JSON objects"));
        }
    }
    if let Some(url) = &spec.url {
        check_link(url)?;
    }
    check_source(&spec.source)?;
    if let Some(name) = &spec.timezone
        && jiff::tz::TimeZone::get(name).is_err()
    {
        return Err(invalid(format!(
            "unknown timezone {name:?}: use an IANA name such as America/New_York"
        )));
    }
    if let Some(reset) = &spec.reset {
        check_reset(reset)?;
    }
    let mut count = 0;
    for layout in [
        Some(&spec.layout),
        spec.layouts.small.as_ref(),
        spec.layouts.medium.as_ref(),
        spec.layouts.large.as_ref(),
    ]
    .into_iter()
    .flatten()
    {
        check_node(layout, 1, &mut count)?;
    }
    Ok(())
}

fn gradient(fill: &Fill) -> Option<&Gradient> {
    match fill {
        Fill::Gradient(gradient) => Some(gradient),
        Fill::Color(_) => None,
    }
}

fn check_gradient(gradient: &Gradient) -> Result<(), WidgetsError> {
    if (2..=4).contains(&gradient.colors.len()) {
        Ok(())
    } else {
        Err(invalid("a gradient needs 2 to 4 colors"))
    }
}

fn check_node(node: &Node, depth: usize, count: &mut usize) -> Result<(), WidgetsError> {
    *count += 1;
    if *count > MAX_NODES {
        return Err(WidgetsError::TooLarge(format!(
            "a widget may have at most {MAX_NODES} nodes"
        )));
    }
    if depth > MAX_DEPTH {
        return Err(WidgetsError::TooLarge(format!(
            "widget nodes may nest at most {MAX_DEPTH} deep"
        )));
    }
    if let Some(condition) = condition(node) {
        check_path(&condition.path, true)?;
        if let Some(other) = &condition.equals_path {
            if condition.equals.is_some() {
                return Err(invalid("when takes equals or equals_path, not both"));
            }
            check_path(other, true)?;
        }
    }
    match node {
        Node::Vstack { children, .. }
        | Node::Hstack { children, .. }
        | Node::Zstack { children, .. } => {
            for child in children {
                check_node(child, depth + 1, count)?;
            }
        }
        Node::Grid {
            children, columns, ..
        } => {
            if !(1..=6).contains(columns) {
                return Err(invalid("a grid needs 1 to 6 columns"));
            }
            for child in children {
                check_node(child, depth + 1, count)?;
            }
        }
        Node::Frame {
            child, background, ..
        } => {
            if let Some(gradient) = background.as_ref().and_then(gradient) {
                check_gradient(gradient)?;
            }
            check_node(child, depth + 1, count)?;
        }
        Node::Progress { value, .. } => check_num(value)?,
        Node::BarChart { values, labels, .. } => {
            check_series(values)?;
            if let Some(Series::Path(path)) = labels {
                check_path(path, true)?;
            }
        }
        Node::Sparkline { values, .. } => check_series(values)?,
        Node::DotGrid {
            total,
            filled,
            states,
            columns,
            ..
        } => {
            check_num(total)?;
            if let Num::Number(total) = total
                && !(0.0..=MAX_DOTS).contains(total)
            {
                return Err(invalid(format!("a dot grid shows 0 to {MAX_DOTS} dots")));
            }
            if let Some(filled) = filled {
                check_num(filled)?;
            }
            if let Some(Series::Path(path)) = states {
                check_path(path, true)?;
            }
            if !(1..=MAX_COLUMNS).contains(columns) {
                return Err(invalid(format!(
                    "a dot grid needs 1 to {MAX_COLUMNS} columns"
                )));
            }
        }
        Node::Button {
            label,
            icon,
            child,
            action,
            ..
        } => {
            if label.is_none() && icon.is_none() && child.is_none() {
                return Err(invalid("a button needs a label, an icon or a child"));
            }
            check_action(action)?;
            if let Some(child) = child {
                check_node(child, depth + 1, count)?;
            }
        }
        Node::Toggle {
            state_key, action, ..
        } => {
            check_path(state_key, false)?;
            if let Some(action) = action {
                check_action(action)?;
            }
        }
        Node::Repeat { items, child, .. } => {
            check_path(items, true)?;
            check_node(child, depth + 1, count)?;
        }
        Node::Spacer { .. }
        | Node::Divider { .. }
        | Node::Text { .. }
        | Node::Timer { .. }
        | Node::Icon { .. }
        | Node::Badge { .. } => {}
    }
    Ok(())
}

fn condition(node: &Node) -> Option<&Condition> {
    match node {
        Node::Vstack { when, .. }
        | Node::Hstack { when, .. }
        | Node::Zstack { when, .. }
        | Node::Grid { when, .. }
        | Node::Spacer { when, .. }
        | Node::Divider { when, .. }
        | Node::Frame { when, .. }
        | Node::Text { when, .. }
        | Node::Timer { when, .. }
        | Node::Icon { when, .. }
        | Node::Badge { when, .. }
        | Node::Progress { when, .. }
        | Node::BarChart { when, .. }
        | Node::Sparkline { when, .. }
        | Node::DotGrid { when, .. }
        | Node::Button { when, .. }
        | Node::Toggle { when, .. }
        | Node::Repeat { when, .. } => when.as_ref(),
    }
}

fn check_num(num: &Num) -> Result<(), WidgetsError> {
    match num {
        Num::Number(value) if !value.is_finite() => Err(invalid("numbers must be finite")),
        Num::Template(template) if !template.contains("{{") => Err(invalid(format!(
            "{template:?} is neither a number nor a {{{{template}}}}"
        ))),
        _ => Ok(()),
    }
}

fn check_series(series: &Series<f64>) -> Result<(), WidgetsError> {
    match series {
        Series::Values(values) if values.iter().any(|value| !value.is_finite()) => {
            Err(invalid("chart values must be finite numbers"))
        }
        Series::Values(_) => Ok(()),
        Series::Path(path) => check_path(path, true),
    }
}

fn check_path(path: &str, rooted: bool) -> Result<(), WidgetsError> {
    let trimmed = path.trim();
    let bad = trimmed.is_empty() || trimmed.split('.').any(str::is_empty);
    let root = trimmed.split('.').next().unwrap_or_default();
    if bad || (rooted && !matches!(root, "state" | "data" | "item" | "index" | "now")) {
        let expected = if rooted {
            "a dotted path that starts with state., data., item. or now."
        } else {
            "a dotted state path such as score.home"
        };
        return Err(invalid(format!("invalid path {path:?}: use {expected}")));
    }
    Ok(())
}

fn check_reset(reset: &Reset) -> Result<(), WidgetsError> {
    if reset.clock().is_none() {
        return Err(invalid(format!(
            "reset.at {:?} is not a 24-hour HH:MM time",
            reset.at.as_deref().unwrap_or_default()
        )));
    }
    if reset.week_start.is_some() && reset.every != Every::Week {
        return Err(invalid("reset.week_start only applies to every: week"));
    }
    if reset.state.is_empty() {
        return Err(invalid(
            "reset.state needs at least one state key to set when the period starts",
        ));
    }
    Ok(())
}

pub fn check_action(action: &Action) -> Result<(), WidgetsError> {
    match action {
        Action::Increment {
            path,
            delta,
            min,
            max,
        } => {
            check_path(path, false)?;
            if !delta.is_finite()
                || min.is_some_and(|min| !min.is_finite())
                || max.is_some_and(|max| !max.is_finite())
            {
                return Err(invalid("increment numbers must be finite"));
            }
            if let (Some(min), Some(max)) = (min, max)
                && min > max
            {
                return Err(invalid("increment min is above max"));
            }
            Ok(())
        }
        Action::SetState { path, .. } | Action::ToggleState { path } => check_path(path, false),
        Action::OpenUrl { url } => check_url(url),
        Action::OpenApp { slug, .. } => {
            if slug.contains("{{") {
                Ok(())
            } else {
                crate::store::validate_slug(slug)
            }
        }
        Action::OpenBot { .. } | Action::Refresh => Ok(()),
    }
}

pub fn check_url(url: &str) -> Result<(), WidgetsError> {
    let lower = url.trim().to_ascii_lowercase();
    let scheme_ok = ["https://", "http://", "tel:", "mailto:"]
        .iter()
        .any(|scheme| lower.starts_with(scheme) && lower.len() > scheme.len());
    let templated_host = lower.starts_with("{{");
    if (scheme_ok || templated_host) && !url.chars().any(char::is_control) {
        Ok(())
    } else {
        Err(invalid(format!(
            "invalid url {url:?}: use https://, http://, tel: or mailto:"
        )))
    }
}

fn check_link(url: &str) -> Result<(), WidgetsError> {
    let lower = url.trim().to_ascii_lowercase();
    if lower.starts_with("mango://") && !url.chars().any(char::is_control) {
        Ok(())
    } else {
        check_url(url)
    }
}

fn is_loopback(url: &str) -> bool {
    reqwest::Url::parse(url).is_ok_and(|parsed| {
        parsed.host_str().is_some_and(|host| {
            host.eq_ignore_ascii_case("localhost")
                || host
                    .trim_matches(['[', ']'])
                    .parse::<std::net::IpAddr>()
                    .is_ok_and(|address| address.is_loopback())
        })
    })
}

fn check_source(source: &Source) -> Result<(), WidgetsError> {
    if let Some(interval) = source.interval_secs()
        && interval < MIN_REFRESH_SECS
    {
        return Err(invalid(format!(
            "interval_secs must be at least {MIN_REFRESH_SECS}"
        )));
    }
    match source {
        Source::Manual => Ok(()),
        Source::AppBackend {
            app_slug,
            method,
            pick,
            ..
        } => {
            crate::store::validate_slug(app_slug)?;
            if method.trim().is_empty() {
                return Err(invalid("app_backend needs a method"));
            }
            pick.as_deref()
                .map_or(Ok(()), |pick| check_path(pick, false))
        }
        Source::Http {
            url,
            headers,
            vault_headers,
            pick,
            ..
        } => {
            let lower = url.to_ascii_lowercase();
            if !(lower.starts_with("https://") || lower.starts_with("http://")) {
                return Err(invalid(format!(
                    "invalid source url {url:?}: use https:// or http://"
                )));
            }
            if !vault_headers.is_empty() && !lower.starts_with("https://") && !is_loopback(url) {
                return Err(invalid(format!(
                    "vault_headers need an https:// source url, not {url:?}"
                )));
            }
            for name in headers.keys().chain(vault_headers.keys()) {
                if name.is_empty()
                    || !name
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
                {
                    return Err(invalid(format!("invalid header name {name:?}")));
                }
            }
            pick.as_deref()
                .map_or(Ok(()), |pick| check_path(pick, false))
        }
    }
}
