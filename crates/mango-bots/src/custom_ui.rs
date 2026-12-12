use std::collections::HashSet;

use mango_protocol::bots::{ComponentProp, CustomComponent, CustomComponentSpec, PropKind};
use serde::Deserialize;
use serde_json::{Map, Value, json};

pub(crate) const TOOLS: &[&str] = &[
    "ui_component_list",
    "ui_component_get",
    "ui_component_save",
    "ui_component_delete",
];
pub(crate) const FORMAT: u16 = 1;
pub(crate) const MAX_COMPONENTS: usize = 200;
pub(crate) const MAX_COMPONENTS_PER_BOT: usize = 50;
const MAX_TEMPLATE_BYTES: usize = 16 * 1024;
const MAX_DATA_BYTES: usize = 24 * 1024;
const MAX_SAMPLE_BYTES: usize = 16 * 1024;
const MAX_EACH_NESTING: usize = 3;
const MAX_SEND_BYTES: usize = 500;
const MAX_TABLE_COLUMNS: usize = 12;
const RESERVED: [&str; 3] = ["__proto__", "constructor", "prototype"];
const MAX_DEPTH: usize = 12;
const MAX_NODES: usize = 200;
const MAX_SLUG_BYTES: usize = 48;
const MAX_NAME_BYTES: usize = 80;
const MAX_DESCRIPTION_BYTES: usize = 500;
const MAX_PROPS: usize = 30;
const MAX_PROP_NAME_BYTES: usize = 40;
const MAX_PROP_DESCRIPTION_BYTES: usize = 200;
const MAX_TEXT_BYTES: usize = 2048;
const INDEX: &str = "$index";
const TONES: [&str; 7] = [
    "default", "muted", "accent", "info", "success", "warning", "danger",
];

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Direction {
    Vertical,
    Horizontal,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Gap {
    None,
    Sm,
    Md,
    Lg,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Align {
    Start,
    Center,
    End,
    Stretch,
    Between,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum TextStyle {
    Title,
    Heading,
    Body,
    Caption,
    Mono,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum ButtonStyle {
    Primary,
    Secondary,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Amount {
    Number(f64),
    Text(String),
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Rows {
    Bound(String),
    Literal(Vec<Vec<String>>),
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Items<T> {
    Bound(String),
    Literal(Vec<T>),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Field {
    label: String,
    value: String,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
#[expect(
    dead_code,
    reason = "style fields are parsed only to validate their values"
)]
enum Node {
    Stack {
        direction: Option<Direction>,
        gap: Option<Gap>,
        align: Option<Align>,
        wrap: Option<bool>,
        children: Vec<Node>,
        when: Option<String>,
    },
    Card {
        title: Option<String>,
        subtitle: Option<String>,
        children: Vec<Node>,
        when: Option<String>,
    },
    Text {
        text: String,
        style: Option<TextStyle>,
        tone: Option<String>,
        when: Option<String>,
    },
    Badge {
        text: String,
        tone: Option<String>,
        when: Option<String>,
    },
    Metric {
        label: String,
        value: String,
        delta: Option<String>,
        tone: Option<String>,
        when: Option<String>,
    },
    Progress {
        value: Amount,
        max: Option<Amount>,
        label: Option<String>,
        when: Option<String>,
    },
    Fields {
        items: Items<Field>,
        when: Option<String>,
    },
    Table {
        columns: Vec<String>,
        rows: Rows,
        when: Option<String>,
    },
    Image {
        src: String,
        alt: String,
        when: Option<String>,
    },
    Divider {
        when: Option<String>,
    },
    Button {
        label: String,
        send: String,
        style: Option<ButtonStyle>,
        when: Option<String>,
    },
    Link {
        label: String,
        href: String,
        when: Option<String>,
    },
    Each {
        items: String,
        #[serde(rename = "as")]
        alias: Option<String>,
        children: Vec<Node>,
        when: Option<String>,
    },
}

struct Checker<'a> {
    props: &'a [ComponentProp],
    scope: Vec<String>,
    nodes: usize,
}

impl<'a> Checker<'a> {
    const fn new(props: &'a [ComponentProp]) -> Self {
        Self {
            props,
            scope: Vec::new(),
            nodes: 0,
        }
    }
}

impl Checker<'_> {
    fn text(&self, field: &str, value: &str) -> Result<(), String> {
        if value.len() > MAX_TEXT_BYTES {
            return Err(format!("{field} is longer than {MAX_TEXT_BYTES} bytes"));
        }
        for path in bindings(value).map_err(|error| format!("{field}: {error}"))? {
            self.path(field, &path)?;
        }
        Ok(())
    }

    fn single(&self, field: &str, value: &str) -> Result<(), String> {
        match single_binding(value) {
            Some(path) => self.path(field, path),
            None => Err(format!(
                "{field} must be one binding, such as {{{{items}}}}"
            )),
        }
    }

    fn path(&self, field: &str, path: &str) -> Result<(), String> {
        let root = path.split('.').next().unwrap_or_default();
        if root == INDEX
            || self.scope.iter().any(|alias| alias == root)
            || self.props.iter().any(|prop| prop.name == root)
        {
            Ok(())
        } else {
            Err(format!(
                "{field} binds {{{{{path}}}}}, but {root} is not a declared prop or an each alias"
            ))
        }
    }

    fn url(&self, field: &str, value: &str) -> Result<(), String> {
        self.text(field, value)?;
        if value.starts_with("https://") || single_binding(value).is_some() {
            Ok(())
        } else {
            Err(format!("{field} must be an https:// URL or one binding"))
        }
    }

    fn amount(&self, field: &str, value: &Amount) -> Result<(), String> {
        match value {
            Amount::Number(number) if number.is_finite() => Ok(()),
            Amount::Number(_) => Err(format!("{field} must be finite")),
            Amount::Text(text) => self.single(field, text),
        }
    }

    fn tone(&self, tone: Option<&String>) -> Result<(), String> {
        match tone {
            Some(tone) if !TONES.contains(&tone.as_str()) && single_binding(tone).is_none() => {
                Err(format!(
                    "tone {tone:?} must be one of {} or one binding",
                    TONES.join(", ")
                ))
            }
            Some(tone) => single_binding(tone).map_or(Ok(()), |path| self.path("tone", path)),
            None => Ok(()),
        }
    }

    fn when(&self, when: Option<&String>) -> Result<(), String> {
        when.map_or(Ok(()), |when| self.single("when", when))
    }

    fn children(&mut self, children: &[Node], depth: usize) -> Result<(), String> {
        children
            .iter()
            .try_for_each(|child| self.node(child, depth + 1))
    }

    fn node(&mut self, node: &Node, depth: usize) -> Result<(), String> {
        self.nodes += 1;
        if self.nodes > MAX_NODES {
            return Err(format!("a template has at most {MAX_NODES} nodes"));
        }
        if depth > MAX_DEPTH {
            return Err(format!("a template nests at most {MAX_DEPTH} levels"));
        }
        match node {
            Node::Stack { children, when, .. } => {
                self.when(when.as_ref())?;
                self.children(children, depth)
            }
            Node::Card {
                title,
                subtitle,
                children,
                when,
            } => {
                self.when(when.as_ref())?;
                for (field, value) in [("card title", title), ("card subtitle", subtitle)] {
                    value
                        .as_ref()
                        .map_or(Ok(()), |value| self.text(field, value))?;
                }
                self.children(children, depth)
            }
            Node::Text {
                text, tone, when, ..
            }
            | Node::Badge { text, tone, when } => {
                self.when(when.as_ref())?;
                self.tone(tone.as_ref())?;
                self.text("text", text)
            }
            Node::Metric {
                label,
                value,
                delta,
                tone,
                when,
            } => {
                self.when(when.as_ref())?;
                self.tone(tone.as_ref())?;
                self.text("metric label", label)?;
                self.text("metric value", value)?;
                delta
                    .as_ref()
                    .map_or(Ok(()), |delta| self.text("metric delta", delta))
            }
            Node::Progress {
                value,
                max,
                label,
                when,
            } => {
                self.when(when.as_ref())?;
                self.amount("progress value", value)?;
                max.as_ref()
                    .map_or(Ok(()), |max| self.amount("progress max", max))?;
                label
                    .as_ref()
                    .map_or(Ok(()), |label| self.text("progress label", label))
            }
            Node::Fields { items, when } => {
                self.when(when.as_ref())?;
                match items {
                    Items::Bound(path) => self.single("fields items", path),
                    Items::Literal(fields) => fields.iter().try_for_each(|field| {
                        self.text("field label", &field.label)?;
                        self.text("field value", &field.value)
                    }),
                }
            }
            Node::Table {
                columns,
                rows,
                when,
            } => {
                self.when(when.as_ref())?;
                if columns.is_empty() || columns.len() > MAX_TABLE_COLUMNS {
                    return Err(format!("a table has 1 to {MAX_TABLE_COLUMNS} columns"));
                }
                columns
                    .iter()
                    .try_for_each(|column| self.text("table column", column))?;
                match rows {
                    Rows::Bound(path) => self.single("table rows", path),
                    Rows::Literal(rows) => rows
                        .iter()
                        .flatten()
                        .try_for_each(|cell| self.text("table cell", cell)),
                }
            }
            Node::Image { src, alt, when } => {
                self.when(when.as_ref())?;
                self.url("image src", src)?;
                self.text("image alt", alt)
            }
            Node::Divider { when } => self.when(when.as_ref()),
            Node::Button {
                label, send, when, ..
            } => {
                self.when(when.as_ref())?;
                self.text("button label", label)?;
                if send.trim().is_empty() || send.len() > MAX_SEND_BYTES || send.contains('\n') {
                    return Err(format!(
                        "a button needs a one-line send text of at most {MAX_SEND_BYTES} bytes"
                    ));
                }
                self.text("button send", send)
            }
            Node::Link { label, href, when } => {
                self.when(when.as_ref())?;
                self.text("link label", label)?;
                self.url("link href", href)
            }
            Node::Each {
                items,
                alias,
                children,
                when,
            } => {
                self.when(when.as_ref())?;
                self.single("each items", items)?;
                let alias = alias.clone().unwrap_or_else(|| "item".to_owned());
                if !identifier(&alias) {
                    return Err(format!("each as {alias:?} must be a plain name"));
                }
                if self.scope.len() >= MAX_EACH_NESTING {
                    return Err(format!("each nests at most {MAX_EACH_NESTING} levels"));
                }
                self.scope.push(alias);
                let checked = self.children(children, depth);
                self.scope.pop();
                checked
            }
        }
    }
}

fn identifier(name: &str) -> bool {
    let mut chars = name.chars();
    chars
        .next()
        .is_some_and(|first| first.is_ascii_alphabetic() || first == '_')
        && chars.all(|char| char.is_ascii_alphanumeric() || char == '_')
        && name.len() <= MAX_PROP_NAME_BYTES
        && !RESERVED.contains(&name)
}

fn valid_path(path: &str) -> bool {
    path == INDEX
        || path.split('.').enumerate().all(|(index, segment)| {
            if index == 0 {
                identifier(segment) || segment == INDEX
            } else {
                identifier(segment)
                    || (!segment.is_empty() && segment.bytes().all(|byte| byte.is_ascii_digit()))
            }
        })
}

fn bindings(text: &str) -> Result<Vec<String>, String> {
    let mut found = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find("{{") {
        let after = &rest[start + 2..];
        let end = after
            .find("}}")
            .ok_or_else(|| "a {{ binding is never closed".to_owned())?;
        let path = after[..end].trim();
        if !valid_path(path) {
            return Err(format!(
                "{{{{{path}}}}} is not a data path such as service or item.name"
            ));
        }
        found.push(path.to_owned());
        rest = &after[end + 2..];
    }
    Ok(found)
}

fn single_binding(text: &str) -> Option<&str> {
    let inner = text.trim().strip_prefix("{{")?.strip_suffix("}}")?.trim();
    (!inner.contains("{{") && valid_path(inner)).then_some(inner)
}

pub(crate) fn check_template(template: &str, props: &[ComponentProp]) -> Result<String, String> {
    if template.len() > MAX_TEMPLATE_BYTES {
        return Err(format!(
            "the template is larger than {} KiB",
            MAX_TEMPLATE_BYTES / 1024
        ));
    }
    let value: Value = serde_json::from_str(template)
        .map_err(|error| format!("the template is not JSON: {error}"))?;
    let node: Node = serde_json::from_value(value.clone())
        .map_err(|error| format!("the template is not a valid node tree: {error}"))?;
    Checker::new(props).node(&node, 1)?;
    Ok(value.to_string())
}

pub(crate) fn check_data(
    data: &str,
    props: &[ComponentProp],
    limit: usize,
) -> Result<String, String> {
    if data.len() > limit {
        return Err(format!("the data is larger than {} KiB", limit / 1024));
    }
    let value: Value =
        serde_json::from_str(data).map_err(|error| format!("the data is not JSON: {error}"))?;
    let Value::Object(object) = &value else {
        return Err("the data must be a JSON object".to_owned());
    };
    for (key, entry) in object {
        let prop = props
            .iter()
            .find(|prop| &prop.name == key)
            .ok_or_else(|| format!("the data has {key}, which is not a declared prop"))?;
        let fits = match prop.kind {
            PropKind::Text => matches!(entry, Value::String(_) | Value::Number(_) | Value::Bool(_)),
            PropKind::Number => entry.is_number(),
            PropKind::Boolean => entry.is_boolean(),
            PropKind::List => entry.is_array(),
            PropKind::Object => entry.is_object(),
        };
        if !fits && !entry.is_null() {
            return Err(format!("{key} must be {}", prop.kind.as_str()));
        }
    }
    if let Some(missing) = props
        .iter()
        .find(|prop| prop.required && object.get(&prop.name).is_none_or(Value::is_null))
    {
        return Err(format!(
            "the data is missing the required prop {}",
            missing.name
        ));
    }
    Ok(value.to_string())
}

pub(crate) fn check_render_data(data: &str, props: &[ComponentProp]) -> Result<String, String> {
    check_data(data, props, MAX_DATA_BYTES)
}

pub(crate) fn check_spec(spec: CustomComponentSpec) -> Result<CustomComponentSpec, String> {
    let slug = spec.slug.trim().to_owned();
    if slug.is_empty()
        || slug.len() > MAX_SLUG_BYTES
        || !slug.starts_with(|char: char| char.is_ascii_lowercase() || char.is_ascii_digit())
        || !slug
            .chars()
            .all(|char| char.is_ascii_lowercase() || char.is_ascii_digit() || char == '-')
    {
        return Err(format!(
            "the slug uses 1 to {MAX_SLUG_BYTES} lowercase letters, digits and dashes, such as deploy-status"
        ));
    }
    let name = spec.name.trim().to_owned();
    if name.is_empty() || name.len() > MAX_NAME_BYTES {
        return Err(format!("the name has 1 to {MAX_NAME_BYTES} bytes"));
    }
    let description = spec.description.trim().to_owned();
    if description.len() > MAX_DESCRIPTION_BYTES {
        return Err(format!(
            "the description has at most {MAX_DESCRIPTION_BYTES} bytes"
        ));
    }
    if spec.props.len() > MAX_PROPS {
        return Err(format!("a component has at most {MAX_PROPS} props"));
    }
    let mut names = HashSet::new();
    for prop in &spec.props {
        if !identifier(&prop.name) || prop.name == "item" {
            return Err(format!(
                "prop {:?} must be a plain name (letters, digits, underscore) other than item",
                prop.name
            ));
        }
        if !names.insert(prop.name.as_str()) {
            return Err(format!("prop {} is declared twice", prop.name));
        }
        if prop.description.len() > MAX_PROP_DESCRIPTION_BYTES {
            return Err(format!(
                "prop {} has a description longer than {MAX_PROP_DESCRIPTION_BYTES} bytes",
                prop.name
            ));
        }
    }
    let template = check_template(&spec.template, &spec.props)?;
    let sample = if spec.sample_data.trim().is_empty() {
        "{}"
    } else {
        spec.sample_data.as_str()
    };
    let sample_data = check_data(sample, &spec.props, MAX_SAMPLE_BYTES)
        .map_err(|error| format!("sample data: {error}"))?;
    Ok(CustomComponentSpec {
        slug,
        name,
        description,
        props: spec.props,
        template,
        sample_data,
        enabled: spec.enabled,
    })
}

fn parsed(json: &str) -> Value {
    serde_json::from_str(json).unwrap_or(Value::Null)
}

fn props_json(props: &[ComponentProp]) -> Value {
    Value::Array(
        props
            .iter()
            .map(|prop| {
                json!({
                    "name": prop.name,
                    "kind": prop.kind.as_str(),
                    "required": prop.required,
                    "description": prop.description,
                })
            })
            .collect(),
    )
}

fn creator(component: &CustomComponent) -> Value {
    component
        .created_by_bot
        .map_or_else(|| json!("owner"), |bot| json!(format!("bot {}", bot.0)))
}

pub(crate) fn summary_json(component: &CustomComponent, editable: bool) -> Value {
    let spec = &component.spec;
    json!({
        "slug": spec.slug,
        "name": spec.name,
        "description": spec.description,
        "enabled": spec.enabled,
        "created_by": creator(component),
        "editable": editable,
        "props": props_json(&spec.props),
    })
}

pub(crate) fn detail_json(component: &CustomComponent, editable: bool) -> Value {
    let mut value = summary_json(component, editable);
    if let Value::Object(object) = &mut value {
        object.insert("template".to_owned(), parsed(&component.spec.template));
        object.insert(
            "sample_data".to_owned(),
            parsed(&component.spec.sample_data),
        );
        object.insert("updated_at_ms".to_owned(), json!(component.updated_at_ms));
    }
    value
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PropInput {
    name: String,
    kind: String,
    #[serde(default)]
    required: bool,
    #[serde(default)]
    description: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ToolInput {
    pub(crate) slug: Option<String>,
    name: Option<String>,
    description: Option<String>,
    props: Option<Vec<PropInput>>,
    template: Option<Value>,
    sample_data: Option<Map<String, Value>>,
}

pub(crate) fn parse_input(tool: &str, input: &str) -> Result<ToolInput, String> {
    serde_json::from_str(if input.trim().is_empty() { "{}" } else { input })
        .map_err(|error| format!("invalid {tool} input: {error}"))
}

impl ToolInput {
    pub(crate) fn slug(&self) -> Result<&str, String> {
        self.slug
            .as_deref()
            .ok_or_else(|| "pass the component slug".to_owned())
    }

    pub(crate) fn into_spec(
        self,
        current: Option<&CustomComponentSpec>,
    ) -> Result<CustomComponentSpec, String> {
        let slug = self
            .slug
            .ok_or_else(|| "pass the component slug".to_owned())?;
        let props = match self.props {
            Some(props) => props
                .into_iter()
                .map(|prop| {
                    Ok(ComponentProp {
                        kind: PropKind::parse(&prop.kind).ok_or_else(|| {
                            format!(
                                "prop {} has kind {:?}; use text, number, boolean, list or object",
                                prop.name, prop.kind
                            )
                        })?,
                        name: prop.name,
                        required: prop.required,
                        description: prop.description,
                    })
                })
                .collect::<Result<_, String>>()?,
            None => current.map(|spec| spec.props.clone()).unwrap_or_default(),
        };
        let template = match (self.template, current) {
            (Some(template), _) => template.to_string(),
            (None, Some(spec)) => spec.template.clone(),
            (None, None) => return Err("pass the template node tree".to_owned()),
        };
        Ok(CustomComponentSpec {
            name: self
                .name
                .or_else(|| current.map(|spec| spec.name.clone()))
                .ok_or_else(|| "pass the component name".to_owned())?,
            description: self
                .description
                .or_else(|| current.map(|spec| spec.description.clone()))
                .unwrap_or_default(),
            props,
            template,
            sample_data: self
                .sample_data
                .map(|data| Value::Object(data).to_string())
                .or_else(|| current.map(|spec| spec.sample_data.clone()))
                .unwrap_or_default(),
            enabled: current.is_none_or(|spec| spec.enabled),
            slug,
        })
    }
}

#[cfg(test)]
mod tests {
    use mango_protocol::bots::BotId;

    use super::*;

    const FIXTURES: &str = include_str!("custom_ui_fixtures.json");

    fn fixtures() -> Value {
        serde_json::from_str(FIXTURES).unwrap()
    }

    fn props() -> Vec<ComponentProp> {
        fixtures()["props"]
            .as_array()
            .unwrap()
            .iter()
            .map(|prop| ComponentProp {
                name: prop["name"].as_str().unwrap().to_owned(),
                kind: PropKind::parse(prop["kind"].as_str().unwrap()).unwrap(),
                required: prop["required"].as_bool().unwrap(),
                description: prop["description"].as_str().unwrap().to_owned(),
            })
            .collect()
    }

    fn spec(template: &Value) -> CustomComponentSpec {
        CustomComponentSpec {
            slug: "deploy-status".to_owned(),
            name: "Deploy status".to_owned(),
            description: String::new(),
            props: props(),
            template: template.to_string(),
            sample_data: fixtures()["sample"].to_string(),
            enabled: true,
        }
    }

    #[test]
    fn the_shared_fixtures_split_into_valid_and_refused_templates() {
        let fixtures = fixtures();
        for case in fixtures["valid"].as_array().unwrap() {
            let checked = check_template(&case["template"].to_string(), &props());
            assert!(checked.is_ok(), "{}: {checked:?}", case["name"]);
        }
        for case in fixtures["invalid"].as_array().unwrap() {
            let error = check_template(&case["template"].to_string(), &props()).unwrap_err();
            let expected = case["error"].as_str().unwrap();
            assert!(error.contains(expected), "{}: {error}", case["name"]);
        }
    }

    #[test]
    fn templates_are_bounded_in_size_nodes_and_depth() {
        let wide =
            json!({ "type": "stack", "children": vec![json!({ "type": "divider" }); MAX_NODES] });
        assert!(
            check_template(&wide.to_string(), &[])
                .unwrap_err()
                .contains("at most 200 nodes")
        );
        let mut deep = json!({ "type": "divider" });
        for _ in 0..MAX_DEPTH {
            deep = json!({ "type": "stack", "children": [deep] });
        }
        assert!(
            check_template(&deep.to_string(), &[])
                .unwrap_err()
                .contains("nests at most")
        );
        let big = json!({ "type": "text", "text": "a".repeat(MAX_TEMPLATE_BYTES) });
        assert!(
            check_template(&big.to_string(), &[])
                .unwrap_err()
                .contains("larger than 16 KiB")
        );
    }

    #[test]
    fn data_must_match_the_declared_props() {
        let props = props();
        assert!(check_render_data(&fixtures()["sample"].to_string(), &props).is_ok());
        for (data, error) in [
            (json!([]), "a JSON object"),
            (
                json!({ "status": "ok" }),
                "missing the required prop service",
            ),
            (
                json!({ "service": "api", "status": "ok", "extra": 1 }),
                "extra, which is not a declared prop",
            ),
            (
                json!({ "service": "api", "status": "ok", "progress": "75" }),
                "progress must be number",
            ),
            (
                json!({ "service": "api", "status": "ok", "checks": {} }),
                "checks must be list",
            ),
        ] {
            let refused = check_render_data(&data.to_string(), &props).unwrap_err();
            assert!(refused.contains(error), "{data}: {refused}");
        }
        let huge = json!({ "service": "a".repeat(MAX_DATA_BYTES), "status": "ok" });
        assert!(
            check_render_data(&huge.to_string(), &props)
                .unwrap_err()
                .contains("larger than 24 KiB")
        );
    }

    #[test]
    fn a_spec_needs_a_clean_slug_name_and_props() {
        let template = &fixtures()["valid"][0]["template"];
        let checked = check_spec(spec(template)).unwrap();
        assert_eq!(checked.template, template.to_string());
        for (change, error) in [
            (
                Box::new(|spec: &mut CustomComponentSpec| spec.slug = "Deploy Status".to_owned())
                    as Box<dyn Fn(&mut CustomComponentSpec)>,
                "lowercase letters",
            ),
            (Box::new(|spec| spec.name = " ".to_owned()), "the name has"),
            (
                Box::new(|spec| spec.props.push(spec.props[0].clone())),
                "declared twice",
            ),
            (
                Box::new(|spec| spec.props[0].name = "__proto__".to_owned()),
                "plain name",
            ),
            (
                Box::new(|spec| spec.sample_data = "{\"status\":\"ok\"}".to_owned()),
                "sample data: the data is missing",
            ),
        ] {
            let mut broken = spec(template);
            change(&mut broken);
            let refused = check_spec(broken).unwrap_err();
            assert!(refused.contains(error), "{refused}");
        }
    }

    #[test]
    fn agent_input_keeps_stored_fields_and_never_turns_a_component_back_on() {
        let template = &fixtures()["valid"][0]["template"];
        let mut stored = spec(template);
        stored.enabled = false;
        let input = parse_input(
            "ui_component_save",
            r#"{"slug":"deploy-status","description":"Newer"}"#,
        )
        .unwrap();
        let merged = input.into_spec(Some(&stored)).unwrap();
        assert!(!merged.enabled);
        assert_eq!(
            (merged.description.as_str(), merged.template.as_str()),
            ("Newer", stored.template.as_str())
        );
        assert!(parse_input("ui_component_save", r#"{"slug":"a","enabled":true}"#).is_err());
        let fresh = parse_input(
            "ui_component_save",
            r#"{"slug":"new","name":"New","template":{"type":"divider"}}"#,
        )
        .unwrap()
        .into_spec(None)
        .unwrap();
        assert!(fresh.enabled);
        let component = CustomComponent {
            spec: fresh,
            created_by_bot: Some(BotId(4)),
            created_at_ms: 1,
            updated_at_ms: 2,
        };
        assert_eq!(summary_json(&component, true)["created_by"], json!("bot 4"));
        assert_eq!(
            detail_json(&component, false)["template"],
            json!({ "type": "divider" })
        );
    }
}
