use std::fmt::Write;

use serde::Deserialize;
use serde_json::{Value, json};

use super::network::cut;
use crate::family::DisplayError;
use crate::page_input::Page;

const PAGE_TOOLS: &str = include_str!("page_tools.js");
const GROUP: &str = "page-tools";
const MAX_ANSWER: usize = 16 * 1024;
const MAX_SCHEMA: usize = 600;

#[derive(Deserialize)]
struct Tool {
    name: String,
    description: String,
    input: String,
    read_only: bool,
}

#[derive(Deserialize)]
struct Remote {
    result: RemoteObject,
    #[serde(rename = "exceptionDetails")]
    exception: Option<Value>,
}

#[derive(Deserialize)]
struct RemoteObject {
    #[serde(rename = "objectId")]
    id: Option<String>,
    value: Option<Value>,
}

#[derive(Deserialize)]
struct Properties {
    result: Vec<Property>,
}

#[derive(Deserialize)]
struct Property {
    name: String,
    value: Option<RemoteObject>,
}

pub fn isolated(name: Option<&str>, input: &str) -> String {
    format!(
        "({PAGE_TOOLS})(document.modelContext ?? navigator.modelContext, {}, {})",
        json!(name),
        json!(input)
    )
}

pub async fn main_world(
    page: &Page,
    name: Option<&str>,
    input: &str,
) -> Result<Option<Value>, DisplayError> {
    let found = own_model_context(page, name, input).await;
    let _ = page
        .cdp
        .call::<Value>(
            Some(&page.session),
            "Runtime.releaseObjectGroup",
            json!({ "objectGroup": GROUP }),
        )
        .await;
    found
}

async fn own_model_context(
    page: &Page,
    name: Option<&str>,
    input: &str,
) -> Result<Option<Value>, DisplayError> {
    let document: Remote = page
        .cdp
        .call(
            Some(&page.session),
            "Runtime.evaluate",
            json!({ "expression": "document", "objectGroup": GROUP, "silent": true }),
        )
        .await?;
    let Some(document) = document.result.id else {
        return Ok(None);
    };
    let properties: Properties = page
        .cdp
        .call(
            Some(&page.session),
            "Runtime.getProperties",
            json!({ "objectId": document, "ownProperties": true }),
        )
        .await?;
    let Some(context) = properties
        .result
        .into_iter()
        .find(|property| property.name == "modelContext")
        .and_then(|property| property.value)
        .and_then(|value| value.id)
    else {
        return Ok(None);
    };
    let called: Remote = page
        .cdp
        .call(
            Some(&page.session),
            "Runtime.callFunctionOn",
            json!({
                "functionDeclaration": format!("function (name, input) {{ return ({PAGE_TOOLS})(this, name, input); }}"),
                "objectId": context,
                "arguments": [{ "value": name }, { "value": input }],
                "awaitPromise": true,
                "returnByValue": true,
                "silent": true,
            }),
        )
        .await?;
    if let Some(exception) = called.exception {
        let text = exception["exception"]["description"]
            .as_str()
            .or_else(|| exception["text"].as_str())
            .unwrap_or("the page tool failed");
        let first = text.lines().next().unwrap_or_default();
        return Err(DisplayError::Failed(
            first.strip_prefix("Error: ").unwrap_or(first).to_owned(),
        ));
    }
    Ok(called.result.value.filter(|value| !value.is_null()))
}

fn tools(listed: &Value) -> Vec<Tool> {
    serde_json::from_value(listed.clone()).unwrap_or_default()
}

pub fn names(listed: &Value) -> Vec<String> {
    tools(listed).into_iter().map(|tool| tool.name).collect()
}

pub fn describe(listed: &Value) -> String {
    let tools = tools(listed);
    if tools.is_empty() {
        return "this page exposes WebMCP but has no tools right now".to_owned();
    }
    let mut text = format!(
        "{} page tools (call one with name and a JSON input):",
        tools.len()
    );
    for tool in tools {
        let _ = write!(text, "\n{}", tool.name);
        if tool.read_only {
            text.push_str(" (read-only)");
        }
        if !tool.description.is_empty() {
            let _ = write!(text, ": {}", cut(&tool.description, 300));
        }
        let _ = write!(text, "\n  input: {}", cut(&tool.input, MAX_SCHEMA));
    }
    text
}

pub fn answer(answered: &Value) -> String {
    let text = answered.get(0).and_then(Value::as_str).unwrap_or_default();
    cut(text, MAX_ANSWER)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tools_are_listed_with_their_schema_and_names_for_the_snapshot() {
        let listed = json!([
            { "name": "search_flights", "description": "Find flights", "input": "{\"type\":\"object\"}", "read_only": true },
            { "name": "book", "description": "", "input": "{}", "read_only": false },
        ]);
        assert_eq!(names(&listed), ["search_flights", "book"]);
        assert_eq!(
            describe(&listed),
            "2 page tools (call one with name and a JSON input):\nsearch_flights (read-only): Find flights\n  input: {\"type\":\"object\"}\nbook\n  input: {}"
        );
        assert_eq!(
            describe(&json!([])),
            "this page exposes WebMCP but has no tools right now"
        );
        assert_eq!(answer(&json!(["{\"ok\":true}"])), "{\"ok\":true}");
    }

    #[test]
    fn the_isolated_probe_reads_native_model_context_only() {
        let probe = isolated(Some("book"), "{\"id\":1}");
        assert!(
            probe.starts_with("(async (context, name, input) =>"),
            "{probe}"
        );
        assert!(
            probe.ends_with(
                ")(document.modelContext ?? navigator.modelContext, \"book\", \"{\\\"id\\\":1}\")"
            ),
            "{probe}"
        );
        assert!(isolated(None, "").ends_with(", null, \"\")"));
    }
}
