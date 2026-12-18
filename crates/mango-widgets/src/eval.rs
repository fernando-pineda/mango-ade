use mango_protocol::widgets::WidgetsError;
use serde_json::{Map, Number, Value};

use crate::schema::{Action, Condition};

const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Effect {
    Changed,
    Unchanged,
    Refresh,
}

pub struct Scope<'a> {
    pub state: &'a Value,
    pub data: &'a Value,
    pub item: Option<&'a Value>,
    pub index: Option<usize>,
    pub now: &'a Value,
}

pub fn lookup<'a>(scope: &'a Scope<'a>, path: &str) -> Option<Value> {
    let mut segments = path.trim().split('.');
    let root = match segments.next()? {
        "state" => scope.state,
        "data" => scope.data,
        "item" => scope.item?,
        "now" => scope.now,
        "index" => return scope.index.map(|index| Value::from(index as u64)),
        _ => return None,
    };
    let mut current = root;
    let mut rest = segments.peekable();
    while let Some(segment) = rest.next() {
        if segment == "length" && rest.peek().is_none() {
            return match current {
                Value::Array(items) => Some(Value::from(items.len() as u64)),
                Value::String(text) => Some(Value::from(text.chars().count() as u64)),
                _ => child(current, segment).cloned(),
            };
        }
        current = child(current, segment)?;
    }
    Some(current.clone())
}

fn child<'a>(value: &'a Value, segment: &str) -> Option<&'a Value> {
    match value {
        Value::Object(map) => map.get(segment),
        Value::Array(items) => list_index(segment).and_then(|at| items.get(at)),
        _ => None,
    }
}

pub fn display(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Number(number) => number
            .as_f64()
            .map(format_number)
            .unwrap_or_else(|| number.to_string()),
        Value::Bool(flag) => flag.to_string(),
        Value::Null | Value::Array(_) | Value::Object(_) => String::new(),
    }
}

pub fn format_number(number: f64) -> String {
    let magnitude = number.abs();
    if number.fract() == 0.0 && magnitude <= MAX_SAFE_INTEGER {
        format!("{}", number as i64)
    } else if magnitude >= 1e21 || (magnitude != 0.0 && magnitude < 1e-6) {
        let text = format!("{number:e}");
        match text.split_once('e') {
            Some((mantissa, exponent)) if !exponent.starts_with('-') => {
                format!("{mantissa}e+{exponent}")
            }
            _ => text,
        }
    } else {
        format!("{number}")
    }
}

fn list_index(segment: &str) -> Option<usize> {
    if segment.is_empty() || !segment.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    segment.parse().ok()
}

pub fn render(template: &str, scope: &Scope<'_>) -> String {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        match after.find("}}") {
            Some(end) => {
                if let Some(value) = lookup(scope, &after[..end]) {
                    out.push_str(&display(&value));
                }
                rest = &after[end + 2..];
            }
            None => {
                out.push_str(&rest[start..]);
                rest = "";
            }
        }
    }
    out.push_str(rest);
    out
}

pub fn visible(condition: &Condition, scope: &Scope<'_>) -> bool {
    let value = lookup(scope, &condition.path);
    let shown = match (&condition.equals_path, &condition.equals) {
        (Some(other), _) => match (value, lookup(scope, other)) {
            (Some(left), Some(right)) => same(&left, &right),
            _ => false,
        },
        (None, Some(expected)) => same(value.as_ref().unwrap_or(&Value::Null), expected),
        (None, None) => truthy(value.as_ref()),
    };
    shown != condition.not
}

fn same(left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Number(left), Value::Number(right)) => left.as_f64() == right.as_f64(),
        (Value::Array(left), Value::Array(right)) => {
            left.len() == right.len() && left.iter().zip(right).all(|(a, b)| same(a, b))
        }
        (Value::Object(left), Value::Object(right)) => {
            left.len() == right.len()
                && left
                    .iter()
                    .all(|(key, value)| right.get(key).is_some_and(|other| same(value, other)))
        }
        _ => left == right,
    }
}

pub fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(flag)) => *flag,
        Some(Value::Number(number)) => number.as_f64().is_some_and(|value| value != 0.0),
        Some(Value::String(text)) => !text.is_empty(),
        Some(Value::Array(items)) => !items.is_empty(),
        Some(Value::Object(_)) => true,
    }
}

pub fn state_path(path: &str) -> Vec<&str> {
    let trimmed = path.trim();
    trimmed
        .strip_prefix("state.")
        .unwrap_or(trimmed)
        .split('.')
        .collect()
}

pub fn apply(state: &mut Value, action: &Action) -> Result<Effect, WidgetsError> {
    match action {
        Action::Increment {
            path,
            delta,
            min,
            max,
        } => {
            let segments = state_path(path);
            let current = match get(state, &segments) {
                None | Some(Value::Null) => 0.0,
                Some(Value::Number(number)) => number.as_f64().unwrap_or(0.0),
                Some(_) => {
                    return Err(WidgetsError::Invalid(format!(
                        "state {path:?} is not a number"
                    )));
                }
            };
            let mut next = current + delta;
            if let Some(min) = min {
                next = next.max(*min);
            }
            if let Some(max) = max {
                next = next.min(*max);
            }
            set(state, &segments, number_value(next))?;
            Ok(Effect::Changed)
        }
        Action::SetState { path, value } => {
            set(state, &state_path(path), value.clone())?;
            Ok(Effect::Changed)
        }
        Action::ToggleState { path } => {
            let segments = state_path(path);
            let current = match get(state, &segments) {
                None | Some(Value::Null) => false,
                Some(Value::Bool(flag)) => *flag,
                Some(_) => {
                    return Err(WidgetsError::Invalid(format!(
                        "state {path:?} is not true or false"
                    )));
                }
            };
            set(state, &segments, Value::Bool(!current))?;
            Ok(Effect::Changed)
        }
        Action::Refresh => Ok(Effect::Refresh),
        Action::OpenUrl { .. } | Action::OpenBot { .. } | Action::OpenApp { .. } => {
            Ok(Effect::Unchanged)
        }
    }
}

pub fn number_value(number: f64) -> Value {
    if number.fract() == 0.0 && number.abs() <= MAX_SAFE_INTEGER {
        Value::from(number as i64)
    } else {
        Number::from_f64(number).map_or(Value::Null, Value::Number)
    }
}

fn get<'a>(value: &'a Value, segments: &[&str]) -> Option<&'a Value> {
    segments
        .iter()
        .try_fold(value, |current, segment| child(current, segment))
}

fn set(root: &mut Value, segments: &[&str], value: Value) -> Result<(), WidgetsError> {
    if !root.is_object() {
        *root = Value::Object(Map::new());
    }
    let (last, parents) = segments
        .split_last()
        .ok_or_else(|| WidgetsError::Invalid("empty state path".to_owned()))?;
    let mut current = root;
    for segment in parents {
        current = match current {
            Value::Object(map) => map
                .entry((*segment).to_owned())
                .or_insert_with(|| Value::Object(Map::new())),
            Value::Array(items) => index(items, segment)?,
            _ => {
                return Err(WidgetsError::Invalid(format!(
                    "state path segment {segment:?} is inside a value that is not an object or a list"
                )));
            }
        };
    }
    match current {
        Value::Object(map) => {
            map.insert((*last).to_owned(), value);
        }
        Value::Array(items) => *index(items, last)? = value,
        _ => {
            return Err(WidgetsError::Invalid(format!(
                "state path segment {last:?} is inside a value that is not an object or a list"
            )));
        }
    }
    Ok(())
}

fn index<'a>(items: &'a mut [Value], segment: &str) -> Result<&'a mut Value, WidgetsError> {
    let length = items.len();
    list_index(segment)
        .and_then(|at| items.get_mut(at))
        .ok_or_else(|| {
            WidgetsError::Invalid(format!(
                "state list index {segment:?} is out of range (length {length})"
            ))
        })
}

pub fn merge_top(target: &mut Value, patch: Value) -> Result<(), WidgetsError> {
    let Value::Object(patch) = patch else {
        return Err(WidgetsError::Invalid(
            "the change must be a JSON object".to_owned(),
        ));
    };
    merge_object(target, patch);
    Ok(())
}

pub fn merge_object(target: &mut Value, patch: Map<String, Value>) {
    if !target.is_object() {
        *target = Value::Object(Map::new());
    }
    if let Value::Object(map) = target {
        for (key, value) in patch {
            if value.is_null() {
                map.remove(&key);
            } else {
                map.insert(key, value);
            }
        }
    }
}

pub fn pick(value: Value, path: Option<&str>) -> Result<Value, String> {
    let Some(path) = path else {
        return Ok(value);
    };
    get(&value, &path.split('.').collect::<Vec<_>>())
        .cloned()
        .ok_or_else(|| format!("the response has no {path:?}"))
}
