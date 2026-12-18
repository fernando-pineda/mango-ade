use std::env;

use mango_protocol::bots::BotId;
use mango_protocol::widgets::{Widget, Widgets, WidgetsRequest, WidgetsResponse};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use super::tools::{Annotations, Content, READS, Tool, WRITES, object, respond, text};
use crate::command::{CommandError, connect};

const BOT_ID_VARIABLE: &str = "MANGO_BOT_ID";

const CREATE_DESCRIPTION: &str = "Create a Mango Home Screen widget: a native iPhone and iPad widget (WidgetKit, iOS 17+) the owner adds from the Home Screen gallery (Mango > Widgets > Edit Widget > pick it), also shown live in the Apps tab on desktop and mobile. Buttons and toggles work right on the Home Screen. After creating it, show it in chat with render_ui kind widget and its slug. A widget spec is JSON: title (required), description, icon (SF Symbol name), supported_sizes (subset of small, medium, large; default all), theme {background: color or {colors: [2-4 colors], direction: vertical|horizontal|diagonal}, surface, text, secondary, accent}, layout (a node, required), layouts {small, medium, large} per-size overrides, data (object you fill), state (object the owner changes by tapping), source (optional live data) and url (tap target: https, tel, mailto or mango:// link). Colors are #RGB, #RRGGBB, #RRGGBBAA or accent, text, secondary, surface, background, white, black, clear, red, orange, yellow, green, mint, teal, cyan, blue, indigo, purple, pink, brown, gray. Nodes have a type: vstack/hstack {children, spacing, align start|center|end, padding}, zstack {children, align}, grid {children, columns 1-6, spacing}, spacer {min}, divider {color}, box {child, padding, radius, background, border {color, width}, clip, expand}, text {content, size, weight regular|medium|semibold|bold|heavy|black, design default|rounded|monospaced|serif, color, align, max_lines, tabular}, timer {target ISO-8601, style timer|relative|date|time, size, weight, design, color} (ticks live on the Home Screen), icon {name SF Symbol, size, color}, badge {label, tone neutral|accent|success|warning|danger, color, background}, progress {value 0..1, style bar|ring, color, track_color, label, size}, bar_chart {values, labels, color, show_labels, height}, sparkline {values, color, fill, height, line_width}, dot_grid {total, filled, states, columns, dot_size, spacing, color, empty_color, colors {state: color}}, button {label, icon, child, style filled|tinted|bordered|plain, color, action}, toggle {label, state_key, color, action}, repeat {items path, child, limit, direction vertical|horizontal, spacing}. Any node takes when {path, equals, not} to show it conditionally, or when {path, equals_path} to compare two paths such as {path: index, equals_path: now.weekday} inside a repeat. Strings interpolate {{state.x}}, {{data.x.y}}, {{data.list.length}}, {{now.x}}, and inside repeat {{item.x}} and {{index}}; numbers and chart values also take a path such as data.counts or a {{template}}. Actions: increment {path, delta, min, max}, set_state {path, value}, toggle_state {path} (state paths such as score.home or tasks.{{index}}.done), open_url {url https/http/tel/mailto}, open_bot {bot_id (default: you), prompt, auto_send} to open your chat with a drafted prompt, open_app {slug} to open a Mango App, refresh. Sources: {type: app_backend, app_slug, method, params, interval_secs >= 60, pick} calls a Mango App's Rust backend, {type: http, url, method GET|POST, headers, vault_headers {Header: vault entry} (https only; redirects stay on the same origin), body, interval_secs >= 60, pick} fetches JSON; the answer (or its pick path) becomes data. Clock: now.date (YYYY-MM-DD), now.year, now.month 1-12, now.day 1-31, now.weekday 0-6 (Monday 0, like a repeat index), now.weekday_name, now.weekday_short, now.month_name, now.month_short, now.hour 0-23 and now.days_in_month, in timezone (IANA name such as America/Mexico_City; default the viewing device's zone, or this machine's zone when reset is set). Periodic reset: reset {every: day|week|month (on the 1st), week_start monday..sunday (week only, default monday), at HH:MM (default 00:00), state {top-level state keys set when each period starts; null removes one; other keys stay}} resets the state by itself on every device and the daemon, so daily, weekly and monthly trackers need no scheduled task; Mango fills reset.upcoming and reset.last_at. Limits: 200 nodes, 12 levels, 64 KiB layout, 256 KiB data and state, 100 widgets.";

pub fn tools() -> Vec<Tool> {
    vec![
        Tool {
            name: "widget_list",
            description: "List the Mango Home Screen widgets on this machine (slug, title, description, icon, sizes, creator, revision, data source and last refresh) as JSON. The owner adds them to the iPhone or iPad Home Screen from the Mango Widgets gallery and sees them in the Widgets section of the Apps tab on desktop and mobile.",
            input_schema: || object(json!({}), &[]),
            annotations: READS,
            call: |arguments| Box::pin(respond(arguments, |_: NoArguments| list())),
        },
        Tool {
            name: "widget_get",
            description: "Read one Mango widget: its full spec with data and state, creator, revision and last refresh status.",
            input_schema: || object(json!({ "slug": slug_schema() }), &["slug"]),
            annotations: READS,
            call: |arguments| Box::pin(respond(arguments, get)),
        },
        Tool {
            name: "widget_create",
            description: CREATE_DESCRIPTION,
            input_schema: || {
                object(
                    json!({
                        "slug": slug_schema(),
                        "spec": { "type": "object", "description": "The widget spec; see the tool description." },
                    }),
                    &["slug", "spec"],
                )
            },
            annotations: WRITES,
            call: |arguments| Box::pin(respond(arguments, create)),
        },
        Tool {
            name: "widget_update",
            description: "Change a Mango widget: patch replaces the given top-level spec fields (title, layout, layouts, theme, supported_sizes, data, state, source, url...) and a null removes an optional field. Its Home Screen copies update on the owner's devices.",
            input_schema: || {
                object(
                    json!({
                        "slug": slug_schema(),
                        "patch": { "type": "object", "description": "Top-level spec fields to replace." },
                    }),
                    &["slug", "patch"],
                )
            },
            annotations: WRITES,
            call: |arguments| Box::pin(respond(arguments, update)),
        },
        Tool {
            name: "widget_set_data",
            description: "Replace a Mango widget's data object, or merge its top-level keys with merge true. Use it from scheduled tasks to keep a widget fresh; the owner's Home Screen reloads.",
            input_schema: || {
                object(
                    json!({
                        "slug": slug_schema(),
                        "data": { "type": "object" },
                        "merge": { "type": "boolean", "default": false },
                    }),
                    &["slug", "data"],
                )
            },
            annotations: WRITES,
            call: |arguments| Box::pin(respond(arguments, set_data)),
        },
        Tool {
            name: "widget_delete",
            description: "Delete a Mango widget. Its Home Screen copies show an empty placeholder until the owner picks another.",
            input_schema: || object(json!({ "slug": slug_schema() }), &["slug"]),
            annotations: Annotations {
                destructive_hint: true,
                ..WRITES
            },
            call: |arguments| Box::pin(respond(arguments, delete)),
        },
    ]
}

fn slug_schema() -> Value {
    json!({ "type": "string", "pattern": "^[a-z0-9]+(-[a-z0-9]+)*$", "maxLength": 48, "description": "Lowercase id such as next-meeting." })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NoArguments {}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SlugArguments {
    slug: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateArguments {
    slug: String,
    spec: Map<String, Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UpdateArguments {
    slug: String,
    patch: Map<String, Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DataArguments {
    slug: String,
    data: Map<String, Value>,
    merge: Option<bool>,
}

fn creator() -> Result<Option<BotId>, CommandError> {
    env::var(BOT_ID_VARIABLE)
        .ok()
        .map(|value| {
            value.parse().map(BotId).map_err(|_| {
                CommandError::Refused(format!("{BOT_ID_VARIABLE} is not a bot id: {value:?}"))
            })
        })
        .transpose()
}

async fn request(request: WidgetsRequest) -> Result<WidgetsResponse, CommandError> {
    match connect().await?.request::<Widgets>(request).await? {
        WidgetsResponse::Error(error) => Err(CommandError::Refused(error.to_string())),
        response => Ok(response),
    }
}

async fn widget(body: WidgetsRequest) -> Result<Widget, CommandError> {
    match request(body).await? {
        WidgetsResponse::Widget(widget) => Ok(widget),
        other => Err(CommandError::Refused(format!(
            "unexpected answer {other:?}"
        ))),
    }
}

pub async fn title(slug: &str) -> Result<String, CommandError> {
    let widget = widget(WidgetsRequest::Get {
        slug: slug.to_owned(),
    })
    .await?;
    Ok(spec_of(&widget)["title"]
        .as_str()
        .unwrap_or(slug)
        .to_owned())
}

fn spec_of(widget: &Widget) -> Value {
    serde_json::from_str(&widget.spec).unwrap_or(Value::Null)
}

fn summary(widget: &Widget) -> Value {
    let spec = spec_of(widget);
    json!({
        "slug": widget.slug,
        "title": spec["title"],
        "description": spec["description"],
        "icon": spec["icon"],
        "supported_sizes": spec["supported_sizes"],
        "source": spec["source"]["type"].as_str().unwrap_or("manual"),
        "created_by_bot": widget.created_by_bot.map(|bot| bot.0),
        "revision": widget.revision,
        "updated_at_ms": widget.updated_at_ms,
        "last_refresh_ms": widget.refresh.last_refresh_ms,
        "last_error": widget.refresh.last_error,
    })
}

fn detail(widget: &Widget) -> Vec<Content> {
    let mut value = summary(widget);
    value["spec"] = spec_of(widget);
    text(value.to_string())
}

async fn list() -> Result<Vec<Content>, CommandError> {
    match request(WidgetsRequest::List).await? {
        WidgetsResponse::Widgets(widgets) => Ok(text(
            Value::Array(widgets.iter().map(summary).collect()).to_string(),
        )),
        other => Err(CommandError::Refused(format!(
            "unexpected answer {other:?}"
        ))),
    }
}

async fn get(arguments: SlugArguments) -> Result<Vec<Content>, CommandError> {
    Ok(detail(
        &widget(WidgetsRequest::Get {
            slug: arguments.slug,
        })
        .await?,
    ))
}

fn create_request(arguments: CreateArguments, creator: Option<BotId>) -> WidgetsRequest {
    WidgetsRequest::Create {
        slug: arguments.slug,
        spec: Value::Object(arguments.spec).to_string(),
        created_by_bot: creator,
    }
}

async fn create(arguments: CreateArguments) -> Result<Vec<Content>, CommandError> {
    let created = widget(create_request(arguments, creator()?)).await?;
    let mut answer = summary(&created);
    answer["render"] = json!(format!(
        "render_ui with kind widget and slug {}",
        created.slug
    ));
    Ok(text(answer.to_string()))
}

async fn update(arguments: UpdateArguments) -> Result<Vec<Content>, CommandError> {
    Ok(detail(
        &widget(WidgetsRequest::Update {
            slug: arguments.slug,
            patch: Value::Object(arguments.patch).to_string(),
        })
        .await?,
    ))
}

async fn set_data(arguments: DataArguments) -> Result<Vec<Content>, CommandError> {
    let updated = widget(WidgetsRequest::SetData {
        slug: arguments.slug,
        data: Value::Object(arguments.data).to_string(),
        merge: arguments.merge.unwrap_or(false),
    })
    .await?;
    Ok(text(summary(&updated).to_string()))
}

async fn delete(arguments: SlugArguments) -> Result<Vec<Content>, CommandError> {
    let slug = arguments.slug;
    match request(WidgetsRequest::Delete { slug: slug.clone() }).await? {
        WidgetsResponse::Deleted => Ok(text(format!("Deleted widget {slug}."))),
        other => Err(CommandError::Refused(format!(
            "unexpected answer {other:?}"
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn create_sends_the_spec_as_json_and_claims_the_bot() {
        let arguments: CreateArguments = serde_json::from_value(json!({
            "slug": "scoreboard",
            "spec": { "title": "Score", "layout": { "type": "text", "content": "{{state.home}}" } },
        }))
        .unwrap();
        let WidgetsRequest::Create {
            slug,
            spec,
            created_by_bot,
        } = create_request(arguments, Some(BotId(3)))
        else {
            panic!("expected a create request");
        };
        assert_eq!(slug, "scoreboard");
        assert_eq!(created_by_bot, Some(BotId(3)));
        assert_eq!(
            serde_json::from_str::<Value>(&spec).unwrap()["layout"]["content"],
            "{{state.home}}"
        );
        assert!(
            serde_json::from_value::<CreateArguments>(
                json!({ "slug": "a", "spec": {}, "extra": 1 })
            )
            .is_err()
        );
    }

    #[test]
    fn summaries_name_the_source_and_refresh_status() {
        let widget = Widget {
            slug: "signups".to_owned(),
            spec: json!({ "title": "Signups", "source": { "type": "http" } }).to_string(),
            created_by_bot: Some(BotId(2)),
            created_at_ms: 1,
            updated_at_ms: 2,
            revision: 4,
            refresh: mango_protocol::widgets::RefreshStatus {
                last_refresh_ms: Some(5),
                last_error: None,
            },
        };
        let value = summary(&widget);
        assert_eq!(value["title"], "Signups");
        assert_eq!(value["source"], "http");
        assert_eq!(value["created_by_bot"], 2);
        assert_eq!(value["last_refresh_ms"], 5);
    }
}
