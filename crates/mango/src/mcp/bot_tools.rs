use std::collections::BTreeMap;
use std::env;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use mango_protocol::bots::{
    Action, Bots, BotsError, BotsRequest, BotsResponse, BrowserStep, BrowserWait, Computer,
    FlowCommand, ImageFormat, Key, MAX_SENT_KEYS, MediaKind, MediaSource, Metric, Outcome,
    PageRequest, PageToolCall, ScrollDirection, Tone, UiChartKind, UiComponent, UiDesignOption,
    UiMedia, UiNumber, UiOption, UiOptionPreview, UiPlace, UiQuestion, UiSelect, UiSeries, UiSky,
    UiWeather, UiWeatherCondition, UiWeatherDay, UiWeatherHour,
};
use mango_protocol::session::SessionId;
use mango_protocol::widgets::WidgetSize;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use super::tools::{Annotations, CallFuture, Content, READS, Tool, WRITES, object, respond, text};
use crate::command::{CommandError, connect};

const KEY_VARIABLE: &str = "MANGO_BOT_KEY";
const DEFAULT_WAIT_SECONDS: u32 = 120;
const DEFAULT_READ_LINES: u32 = 60;
const MAX_COMPUTER_WAIT_MS: u32 = 10_000;
const COMPONENT_SAVE_DESCRIPTION: &str = "Save a reusable custom Generative UI component: create one, or update one you created (omitted fields keep their value). The template is a JSON node tree drawn with the app's design system in light and dark mode; it never runs code. Nodes: stack {direction: vertical|horizontal, gap: none|sm|md|lg, align: start|center|end|stretch|between, wrap, children}, card {title, subtitle, children}, text {text, style: title|heading|body|caption|mono, tone}, badge {text, tone}, metric {label, value, delta, tone}, progress {value, max (default 100), label}, fields {items: [{label, value}] or one binding}, table {columns, rows: [[cells]] or one binding to a list of rows}, image {src: https URL, alt}, divider, link {label, href: https URL}, button {label, send, style: primary|secondary} (the owner confirms, then send comes back to you as a chat message), each {items: one binding to a list, as: a name (default item), children}. tone is default, muted, accent, info, success, warning, danger or one binding. Any node takes when: one binding, drawn only when truthy. Strings bind data with {{prop}}, {{prop.field}}, {{item.field}} inside each and {{$index}}; a binding starts with a declared prop or an each name. Limits: 200 nodes, 12 levels, 3 nested each, 16 KiB template, 24 KiB render data.";

pub fn tools() -> Vec<Tool> {
    let mut tools = vec![
        Tool {
            name: "agents",
            description: "List your workers: the terminal sessions you created, with id, name, program, directory and reported status.",
            input_schema: || object(json!({}), &[]),
            annotations: READS,
            call: |arguments| act_with(arguments, |_: NoArguments| Ok(Action::Agents)),
        },
        Tool {
            name: "create_agent",
            description: "Launch a new worker directly under you: a terminal session you own, running the coding agent program you choose in a project directory, and return its session id. Workers cannot start sessions of their own. When prompt is provided, it also sends the initial task; the worker reports back via `mango report`. Each bot has a limit of live workers. To open the interactive OpenCode TUI on a specific model and variant, pass program `opencode` and args `[\"--model\", \"provider/model#variant\"]` (the variant is optional): Mango pre-creates the session on that model and opens the full TUI on it. Never use `opencode run`, which is headless.",
            input_schema: || {
                object(
                    json!({
                        "name": { "type": "string", "minLength": 1, "maxLength": 128, "description": "Display name for the worker: the task in a few words, in the language the owner delegates in." },
                        "program": { "type": "string", "minLength": 1, "description": "Program or executable name to launch in the session." },
                        "args": { "type": "array", "items": { "type": "string" }, "description": "Optional extra CLI arguments passed to the program. For `opencode`, `--model provider/model#variant` selects the model and variant of the interactive TUI; it cannot be combined with --session, --continue or --standalone." },
                        "dir": { "type": "string", "description": "Working directory for the worker (alias: cwd). Pass an explicit project directory; defaults to your project folder, else the daemon's project directory if not $HOME or /." },
                        "cwd": { "type": "string", "description": "Alias for dir: working directory for the agent." },
                        "prompt": { "type": "string", "minLength": 1, "description": "Optional initial task/prompt to send immediately after creation." },
                        "trust": { "type": "boolean", "description": "Accept the coding agent's workspace trust prompt for this worker's folder so it starts without waiting on it. Defaults to true; pass false to leave the prompt for you to read and answer. Only folders owned by the owner and not writable by others are accepted, and login or permission prompts are never answered this way." },
                        "gh_user": { "type": "string", "minLength": 1, "maxLength": 39, "description": "Optional GitHub login the worker acts as. The worker gets GH_TOKEN for that account from `gh auth token --user`, so gh and git use it without switching the machine's active account. The account must already be signed in with gh." },
                    }),
                    &["name", "program"],
                )
            },
            annotations: WRITES,
            call: |arguments| act_with(arguments, create_agent),
        },
        Tool {
            name: "prompt_agent",
            description: "Delegate a task or prompt to one of your workers' terminals and press Enter. Returns immediately without blocking so you stay free; the worker is instructed to report findings, owner decisions, investigation results, deliverables, opened PRs, failures, blockers and questions back via `mango report`, and never intermediate progress updates.",
            input_schema: || {
                object(
                    json!({
                        "agent": { "type": "integer", "minimum": 0 },
                        "text": { "type": "string", "minLength": 1 },
                    }),
                    &["agent", "text"],
                )
            },
            annotations: WRITES,
            call: |arguments| {
                act_with(arguments, |prompt: PromptAgent| {
                    Ok(Action::Prompt {
                        agent: prompt.agent,
                        text: prompt.text,
                    })
                })
            },
        },
        Tool {
            name: "read_agent",
            description: "Return the last lines of one of your workers' terminals.",
            input_schema: || {
                object(
                    json!({
                        "agent": { "type": "integer", "minimum": 0 },
                        "lines": { "type": "integer", "minimum": 1, "maximum": 500, "default": DEFAULT_READ_LINES },
                    }),
                    &["agent"],
                )
            },
            annotations: READS,
            call: |arguments| {
                act_with(arguments, |read: ReadAgent| {
                    Ok(Action::Read {
                        agent: read.agent,
                        lines: read.lines.unwrap_or(DEFAULT_READ_LINES),
                    })
                })
            },
        },
        Tool {
            name: "wait_agent",
            description: "Wait until one of your workers' terminals has been quiet for 5 seconds, at most seconds, then return its last lines.",
            input_schema: || {
                object(
                    json!({
                        "agent": { "type": "integer", "minimum": 0 },
                        "seconds": { "type": "integer", "minimum": 1, "maximum": 300, "default": DEFAULT_WAIT_SECONDS },
                    }),
                    &["agent"],
                )
            },
            annotations: READS,
            call: |arguments| {
                act_with(arguments, |wait: WaitAgent| {
                    Ok(Action::Wait {
                        agent: wait.agent,
                        seconds: wait.seconds.unwrap_or(DEFAULT_WAIT_SECONDS),
                    })
                })
            },
        },
        Tool {
            name: "close_agent",
            description: "Close one of your workers by id (and by default its descendant child sessions).",
            input_schema: || {
                object(
                    json!({
                        "agent": { "type": "integer", "minimum": 0, "description": "Session id of the worker to close." },
                        "tree": { "type": "boolean", "default": true, "description": "Also close descendant child sessions (default: true)." },
                    }),
                    &["agent"],
                )
            },
            annotations: Annotations {
                destructive_hint: true,
                ..WRITES
            },
            call: |arguments| {
                act_with(arguments, |close: CloseAgent| {
                    Ok(Action::CloseAgent {
                        agent: close.agent,
                        tree: close.tree.unwrap_or(true),
                    })
                })
            },
        },
        Tool {
            name: "rename_agent",
            description: "Rename one of your workers. Use a short name for its task, in the language the owner delegates in.",
            input_schema: || {
                object(
                    json!({
                        "agent": { "type": "integer", "minimum": 0, "description": "Session id of the worker to rename." },
                        "name": { "type": "string", "minLength": 1, "maxLength": 128, "description": "New display name: the task in a few words, in the owner's language." },
                    }),
                    &["agent", "name"],
                )
            },
            annotations: WRITES,
            call: |arguments| {
                act_with(arguments, |rename: RenameAgent| {
                    Ok(Action::RenameAgent {
                        agent: rename.agent,
                        name: rename.name,
                    })
                })
            },
        },
        Tool {
            name: "agent_prompt",
            description: "Describe the interactive prompt (workspace trust, permission, login or a question/choice menu) blocking one of your workers, as JSON: the harness, the prompt kind, its options with the selected one, and the screen excerpt.",
            input_schema: || {
                object(
                    json!({
                        "agent": { "type": "integer", "minimum": 0, "description": "Session id of the worker to inspect." },
                    }),
                    &["agent"],
                )
            },
            annotations: READS,
            call: |arguments| {
                act_with(arguments, |prompt: AgentPrompt| {
                    Ok(Action::AgentPrompt {
                        agent: prompt.agent,
                    })
                })
            },
        },
        Tool {
            name: "send_keys",
            description: "Press keys in one of your workers' terminals to answer an interactive prompt or pick a menu option, for example down then enter to choose the second option. Read the prompt with agent_prompt first. When the screen shows a workspace trust, permission, login or question/choice prompt, you may answer it, and sending stops at the key that answers it or as soon as the prompt changes, so one call answers at most one prompt. Returns JSON with the keys sent and the prompt still showing.",
            input_schema: || {
                object(
                    json!({
                        "agent": { "type": "integer", "minimum": 0, "description": "Session id of the worker." },
                        "keys": { "type": "array", "minItems": 1, "maxItems": MAX_SENT_KEYS, "items": { "type": "string", "enum": Key::NAMES }, "description": "Keys to press, in order." },
                    }),
                    &["agent", "keys"],
                )
            },
            annotations: WRITES,
            call: |arguments| {
                act_with(arguments, |send: SendKeys| {
                    let keys = send
                        .keys
                        .iter()
                        .map(|name| {
                            Key::parse(name).ok_or_else(|| {
                                CommandError::Refused(format!(
                                    "\"{name}\" is not an allowed key; allowed keys: {}",
                                    Key::NAMES.join(", ")
                                ))
                            })
                        })
                        .collect::<Result<Vec<_>, CommandError>>()?;
                    Ok(Action::SendKeys {
                        agent: send.agent,
                        keys,
                    })
                })
            },
        },
        Tool {
            name: "render_ui",
            description: "Show the owner a Generative UI card in the chat, rendered with the app's design system. One card per call, by kind: image (a screenshot or evidence picture), carousel (several images or videos), video, metrics (stat cards), table, chart (area: trends over labels; bar: per-label comparison, a second series draws as a line; ranked: one series as a sorted breakdown), progress (multi-step task status), callout (a status notice), weather (a forecast card), places_map (places on a map), questionnaire (questions the owner answers in the card; their answers come back as a chat message), custom (a saved custom component by slug, with data for its props), widget (a live preview of a Mango Home Screen widget by slug, with an optional size, plus the hint to add it on the Home Screen) or ui_options (2 to 4 design options side by side, each a pure HTML + Tailwind mockup or an image; the owner picks one and the choice comes back as a chat message). Media src and place photos are absolute local file paths on this machine or http(s) URLs; local files are copied into the chat so the owner sees them on every device.",
            input_schema: || {
                let media = json!({
                    "type": "object",
                    "properties": {
                        "src": { "type": "string", "minLength": 1, "description": "Absolute local file path or http(s) URL." },
                        "alt": { "type": "string", "description": "Short description of the media." },
                        "title": { "type": "string" },
                        "caption": { "type": "string" },
                        "kind": { "type": "string", "enum": ["image", "video"], "description": "Defaults to image." },
                    },
                    "required": ["src"],
                    "additionalProperties": false,
                });
                let series = json!({
                    "type": "array",
                    "minItems": 1,
                    "description": "chart: one value per label in each series.",
                    "items": {
                        "type": "object",
                        "properties": { "label": { "type": "string" }, "values": { "type": "array", "items": { "type": "number" } } },
                        "required": ["label", "values"],
                        "additionalProperties": false,
                    },
                });
                let forecast = json!({
                    "type": "object",
                    "description": "weather: temperatures in °C, wind in km/h, precipitation and humidity in %.",
                    "properties": {
                        "sky": { "type": "string", "enum": ["sunny", "cloudy", "rain", "snow", "storm", "fog"] },
                        "place": { "type": "string" },
                        "time": { "type": "string", "description": "When the reading was taken, such as Monday 15:32." },
                        "temperature": { "type": "number" },
                        "summary": { "type": "string", "description": "A few words, such as Mostly sunny." },
                        "high": { "type": "number" },
                        "low": { "type": "number" },
                        "precipitation": { "type": "integer", "minimum": 0, "maximum": 100 },
                        "humidity": { "type": "integer", "minimum": 0, "maximum": 100 },
                        "wind": { "type": "number" },
                        "days": { "type": "array", "minItems": 1, "maxItems": 7, "items": {
                            "type": "object",
                            "properties": { "day": { "type": "string", "description": "Short name, such as Mon." }, "name": { "type": "string" }, "condition": { "type": "string", "enum": ["sunny", "partly-cloudy", "cloudy", "rain", "storm", "snow", "fog"] }, "high": { "type": "number" }, "low": { "type": "number" } },
                            "required": ["day", "condition", "high", "low"],
                            "additionalProperties": false,
                        } },
                        "hours": { "type": "array", "minItems": 2, "description": "Today's readings, such as every 3 hours from 0 to 24.", "items": {
                            "type": "object",
                            "properties": { "hour": { "type": "integer", "minimum": 0, "maximum": 24 }, "temperature": { "type": "number" }, "precipitation": { "type": "integer", "minimum": 0, "maximum": 100 }, "wind": { "type": "number" } },
                            "required": ["hour", "temperature"],
                            "additionalProperties": false,
                        } },
                    },
                    "required": ["sky", "place", "time", "temperature", "summary", "high", "low", "days", "hours"],
                    "additionalProperties": false,
                });
                let places = json!({
                    "type": "array",
                    "minItems": 1,
                    "description": "places_map: the places to pin.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "name": { "type": "string" },
                            "lat": { "type": "number" },
                            "lng": { "type": "number" },
                            "address": { "type": "string" },
                            "category": { "type": "string" },
                            "rating": { "type": "number", "minimum": 0, "maximum": 5 },
                            "description": { "type": "string" },
                            "url": { "type": "string" },
                            "photo": { "type": "string", "description": "Absolute local file path or http(s) URL." },
                        },
                        "required": ["name", "lat", "lng"],
                        "additionalProperties": false,
                    },
                });
                let questions = json!({
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 10,
                    "description": "questionnaire: one question per step.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": { "type": "string" },
                            "question": { "type": "string" },
                            "select": { "type": "string", "enum": ["single", "multiple"], "description": "Defaults to single." },
                            "options": { "type": "array", "items": {
                                "type": "object",
                                "properties": { "value": { "type": "string" }, "label": { "type": "string" }, "description": { "type": "string" } },
                                "required": ["label"],
                                "additionalProperties": false,
                            } },
                            "other": { "type": "boolean", "description": "Adds a free-text Other row." },
                        },
                        "required": ["question", "options"],
                        "additionalProperties": false,
                    },
                });
                let options = json!({
                    "type": "array",
                    "minItems": 2,
                    "maxItems": 4,
                    "description": "ui_options: 2 to 4 distinct design options shown in two columns. Give each either html or image.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": { "type": "string", "minLength": 1, "description": "Unique id, such as option-a." },
                            "title": { "type": "string", "minLength": 1, "description": "Short option name." },
                            "description": { "type": "string", "description": "One line on the idea or its tradeoff." },
                            "html": { "type": "string", "minLength": 1, "maxLength": 65536, "description": "Body markup styled only with Tailwind CSS v4 classes (dark: variants, arbitrary values and mango-* theme colors work). No scripts, event handlers or external stylesheets; images only as https or data URLs." },
                            "height": { "type": "integer", "minimum": 120, "maximum": 1600, "description": "html: preview height in px, default 320." },
                            "image": {
                                "type": "object",
                                "properties": {
                                    "src": { "type": "string", "minLength": 1, "description": "Absolute local file path or http(s) URL." },
                                    "alt": { "type": "string" },
                                },
                                "required": ["src"],
                                "additionalProperties": false,
                            },
                        },
                        "required": ["id", "title"],
                        "additionalProperties": false,
                    },
                });
                object(
                    json!({
                        "kind": { "type": "string", "enum": ["image", "carousel", "video", "metrics", "table", "chart", "progress", "callout", "weather", "places_map", "questionnaire", "custom", "widget", "ui_options"] },
                        "title": { "type": "string", "description": "Optional heading (required for callout)." },
                        "src": { "type": "string", "minLength": 1, "description": "image and video: absolute local file path or http(s) URL." },
                        "alt": { "type": "string", "description": "image and video: short description of the media." },
                        "caption": { "type": "string", "description": "image and video: caption under the media." },
                        "poster": { "type": "string", "description": "video: optional poster image path or URL." },
                        "items": {
                            "type": "array",
                            "minItems": 1,
                            "description": "carousel: media items ({ src, alt, title, caption, kind }); metrics: stat cards ({ label, value, delta, tone }).",
                            "items": { "anyOf": [media, {
                                "type": "object",
                                "properties": {
                                    "label": { "type": "string", "minLength": 1 },
                                    "value": { "type": ["string", "number"] },
                                    "delta": { "type": "string", "description": "Change shown beside the value, such as +12%." },
                                    "tone": { "type": "string", "enum": ["neutral", "info", "success", "warning", "danger"] },
                                },
                                "required": ["label", "value"],
                                "additionalProperties": false,
                            }] },
                        },
                        "columns": { "type": "array", "items": { "type": "string" }, "description": "table: column headers." },
                        "rows": { "type": "array", "items": { "type": "array", "items": { "type": ["string", "number", "boolean", "null"] } }, "description": "table: rows of cells, one per column." },
                        "tone": { "type": "string", "enum": ["info", "success", "warning", "danger"], "description": "callout: severity." },
                        "body": { "type": "string", "description": "callout: the notice text." },
                        "chart": { "type": "string", "enum": ["area", "bar", "ranked"], "description": "chart: area (up to 6 series), bar (1 or 2 series) or ranked (1 series)." },
                        "labels": { "type": "array", "minItems": 1, "items": { "type": "string" }, "description": "chart: x axis labels or ranked row names." },
                        "series": series,
                        "steps": { "type": "array", "minItems": 1, "items": { "type": "string" }, "description": "progress: ordered step labels." },
                        "completed": { "type": "integer", "minimum": 0, "description": "progress: how many steps are done." },
                        "forecast": forecast,
                        "places": places,
                        "questions": questions,
                        "component": { "type": "string", "minLength": 1, "description": "custom: the slug of a saved custom component (ui_component_list)." },
                        "data": { "type": "object", "description": "custom: values for the component's props." },
                        "slug": { "type": "string", "minLength": 1, "description": "widget: the slug of a Mango widget (widget_list)." },
                        "size": { "type": "string", "enum": ["small", "medium", "large"], "description": "widget: preview size, default the widget's first supported size." },
                        "prompt": { "type": "string", "description": "ui_options: what the owner is choosing, shown under the title." },
                        "options": options,
                    }),
                    &["kind"],
                )
            },
            annotations: WRITES,
            call: |arguments| {
                Box::pin(respond(arguments, |input: RenderUi| async move {
                    let mut action = render_ui(input)?;
                    if let Action::RenderUi(UiComponent::Widget { slug, title, .. }) = &mut action {
                        *title = super::widget_tools::title(slug).await?;
                    }
                    act(action).await
                }))
            },
        },
        Tool {
            name: "ui_component_list",
            description: "List the saved custom Generative UI components on this machine (slug, name, description, props, enabled, who created them and whether you may edit them) as JSON. Render one with render_ui kind custom.",
            input_schema: || object(json!({}), &[]),
            annotations: READS,
            call: |arguments| {
                act_with(arguments, |_: NoArguments| {
                    knowledge_action("ui_component_list", &json!({}))
                })
            },
        },
        Tool {
            name: "ui_component_get",
            description: "Read one custom Generative UI component with its props, template and sample data as JSON.",
            input_schema: || {
                object(
                    json!({ "slug": { "type": "string", "minLength": 1 } }),
                    &["slug"],
                )
            },
            annotations: READS,
            call: |arguments| {
                act_with(arguments, |args: ComponentSlugArgs| {
                    knowledge_action("ui_component_get", &args)
                })
            },
        },
        Tool {
            name: "ui_component_save",
            description: COMPONENT_SAVE_DESCRIPTION,
            input_schema: || {
                let props = json!({
                    "type": "array",
                    "maxItems": 30,
                    "description": "The data the component takes; render_ui data must match them.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "name": { "type": "string", "pattern": "^[A-Za-z_][A-Za-z0-9_]*$" },
                            "kind": { "type": "string", "enum": ["text", "number", "boolean", "list", "object"] },
                            "required": { "type": "boolean" },
                            "description": { "type": "string" },
                        },
                        "required": ["name", "kind"],
                        "additionalProperties": false,
                    },
                });
                object(
                    json!({
                        "slug": { "type": "string", "pattern": "^[a-z0-9][a-z0-9-]{0,47}$", "description": "Stable id, such as deploy-status." },
                        "name": { "type": "string", "minLength": 1, "maxLength": 80, "description": "Name shown to the owner." },
                        "description": { "type": "string", "maxLength": 500, "description": "When to use it." },
                        "props": props,
                        "template": { "type": "object", "description": "Root node, such as {\"type\": \"card\", \"title\": \"{{service}} deploy\", \"children\": [...]}." },
                        "sample_data": { "type": "object", "description": "Example data the owner previews it with in Settings." },
                    }),
                    &["slug"],
                )
            },
            annotations: WRITES,
            call: |arguments| {
                act_with(arguments, |args: ComponentSaveArgs| {
                    knowledge_action("ui_component_save", &args)
                })
            },
        },
        Tool {
            name: "ui_component_delete",
            description: "Delete a custom Generative UI component you created, unless the owner turned it off. Cards already shown in chats keep rendering.",
            input_schema: || {
                object(
                    json!({ "slug": { "type": "string", "minLength": 1 } }),
                    &["slug"],
                )
            },
            annotations: WRITES,
            call: |arguments| {
                act_with(arguments, |args: ComponentSlugArgs| {
                    knowledge_action("ui_component_delete", &args)
                })
            },
        },
        Tool {
            name: "publish_image",
            description: "Show an image you generated or edited in the owner's chat and image gallery when your tool saved it to a file instead of returning it. One image per call; images your tools already return to the chat need no call.",
            input_schema: || {
                object(
                    json!({
                        "path": { "type": "string", "minLength": 1, "description": "Absolute path of the PNG, JPEG, WebP or GIF file on this machine." },
                        "prompt": { "type": "string", "description": "The prompt the image was made from." },
                    }),
                    &["path"],
                )
            },
            annotations: WRITES,
            call: |arguments| {
                act_with(arguments, |image: PublishImage| {
                    Ok(Action::PublishImage {
                        path: image.path,
                        prompt: image.prompt.filter(|prompt| !prompt.trim().is_empty()),
                    })
                })
            },
        },
        Tool {
            name: "remember",
            description: "Keep a short fact in your memory; it is given back to you in later conversations.",
            input_schema: || {
                object(
                    json!({ "text": { "type": "string", "minLength": 1 } }),
                    &["text"],
                )
            },
            annotations: WRITES,
            call: |arguments| {
                act_with(arguments, |memory: Remember| {
                    Ok(Action::Remember(memory.text))
                })
            },
        },
        Tool {
            name: "forget",
            description: "Drop an item from your memory by its number.",
            input_schema: || {
                object(
                    json!({ "number": { "type": "integer", "minimum": 1 } }),
                    &["number"],
                )
            },
            annotations: Annotations {
                destructive_hint: true,
                ..WRITES
            },
            call: |arguments| {
                act_with(arguments, |forget: Forget| {
                    Ok(Action::Forget(forget.number))
                })
            },
        },
        Tool {
            name: "browser_open",
            description: "Open a public http or https address in Chrome on your own display.",
            input_schema: || object(json!({ "url": { "type": "string" } }), &["url"]),
            annotations: Annotations {
                open_world_hint: true,
                ..WRITES
            },
            call: |arguments| act_with(arguments, |open: BrowserOpen| Ok(Action::Browse(open.url))),
        },
        Tool {
            name: "browser_snapshot",
            description: "Read the page open in your own browser in milliseconds: its URL, title, tabs, scroll position and the interactive elements in view as refs (e12) with role, name, value and state. With diff true, list only the elements that were added (+), changed (~) or removed (-) since your last snapshot of this page. Prefer this over screenshot.",
            input_schema: || {
                object(
                    json!({
                        "diff": { "type": "boolean", "description": "Only what changed since your last snapshot of this page." },
                    }),
                    &[],
                )
            },
            annotations: READS,
            call: |arguments| {
                act_with(arguments, |snapshot: BrowserSnapshot| {
                    Ok(Action::BrowserSnapshot {
                        diff: snapshot.diff.unwrap_or(false),
                    })
                })
            },
        },
        Tool {
            name: "browser_act",
            description: "Act on the page in your own browser: give steps, an ordered batch that runs in one call in milliseconds, or a single step's fields directly. Steps use element refs from browser_snapshot or browser_open. Actions: click, double_click, hover (ref); fill (ref, value: clears and sets a text field); type (text, optional ref); select (ref, value: option value or label); press (key such as Enter, Tab, Escape, ctrl+a); scroll (direction, amount, optional ref); wait (exactly one of text, selector, ref to go away, idle true or ms; timeout_ms up to 15000); extract (ref or selector, or nothing for the whole page's text); navigate (url); back; forward; reload; tab_new (optional url); tab_switch (index from 1); tab_close (optional index). The batch stops at the first failing step and answers with the step, the reason and a fresh snapshot; on success it answers with the time taken, extracted text and what changed on the page.",
            input_schema: || {
                let step = step_schema();
                let mut properties = step.as_object().cloned().unwrap_or_default();
                properties.insert("steps".to_owned(), steps_schema());
                object(Value::Object(properties), &[])
            },
            annotations: Annotations {
                destructive_hint: true,
                open_world_hint: true,
                ..WRITES
            },
            call: |arguments| act_with(arguments, browser_act),
        },
        Tool {
            name: "browser_flow",
            description: "Save and replay multi-step browser tasks for the current site with no model calls. save runs steps (same fields as browser_act) once and records each element by its role, name, label and other stable signals; fill, type and select values may hold {{name}} placeholders filled from params. run replays a saved flow in milliseconds with new params, heals small page changes and saves the healed elements; navigate steps stay on the current site and passwords must be {{params}}, never literal values; if a step no longer matches, it stops with the step, the reason and a fresh snapshot so you can finish with browser_act. list shows this site's flows; delete removes one.",
            input_schema: || {
                object(
                    json!({
                        "action": { "type": "string", "enum": ["save", "run", "list", "delete"] },
                        "name": { "type": "string", "minLength": 1, "maxLength": 64 },
                        "steps": steps_schema(),
                        "params": { "type": "object", "additionalProperties": { "type": "string" }, "description": "Values for {{name}} placeholders." },
                    }),
                    &["action"],
                )
            },
            annotations: Annotations {
                destructive_hint: true,
                open_world_hint: true,
                ..WRITES
            },
            call: |arguments| act_with(arguments, browser_flow),
        },
        Tool {
            name: "browser_fetch",
            description: "Send an HTTP request from the page open in your own browser, with its signed-in cookies, for the same site's API: faster than clicking through the UI. url is absolute and must be on the current page's origin. Answers with the status, main headers and up to 32 KB of the body.",
            input_schema: || {
                object(
                    json!({
                        "url": { "type": "string", "minLength": 1 },
                        "method": { "type": "string", "enum": ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] },
                        "headers": { "type": "object", "additionalProperties": { "type": "string" } },
                        "body": { "type": "string", "maxLength": 65536 },
                        "timeout_ms": { "type": "integer", "minimum": 1, "maximum": 15000 },
                    }),
                    &["url"],
                )
            },
            annotations: Annotations {
                destructive_hint: true,
                open_world_hint: true,
                ..WRITES
            },
            call: |arguments| act_with(arguments, browser_fetch),
        },
        Tool {
            name: "browser_network",
            description: "List the recent XHR and fetch requests of the page in your own browser (newest last, up to 50 kept per tab) with method, status, type, time and short previews; credentials, cookies and secret fields are redacted. filter matches the URL or method; id shows one request's headers and its full body.",
            input_schema: || {
                object(
                    json!({
                        "filter": { "type": "string" },
                        "id": { "type": "integer", "minimum": 1 },
                    }),
                    &[],
                )
            },
            annotations: READS,
            call: |arguments| {
                act_with(arguments, |network: BrowserNetwork| {
                    Ok(Action::BrowserNetwork {
                        filter: network.filter,
                        id: network.id,
                    })
                })
            },
        },
        Tool {
            name: "browser_page_tools",
            description: "Use the WebMCP tools the page in your own browser offers (browser_snapshot lists them as page tools). Without name, list them with descriptions and input schemas; with name and input, call one directly at page speed.",
            input_schema: || {
                object(
                    json!({
                        "name": { "type": "string", "minLength": 1 },
                        "input": { "type": "object" },
                    }),
                    &[],
                )
            },
            annotations: Annotations {
                destructive_hint: true,
                open_world_hint: true,
                ..WRITES
            },
            call: |arguments| act_with(arguments, page_tools),
        },
        Tool {
            name: "screenshot",
            description: "Capture your own display as an image, JPEG by default (fast to read), webp for a smaller lossless image or png. Displays larger than 1568 px are scaled down, and computer coordinates use this image's pixels. Use it for canvas, PDFs, CAPTCHAs and visual checks; read pages with browser_snapshot.",
            input_schema: || {
                object(
                    json!({ "format": { "type": "string", "enum": ["jpeg", "png", "webp"] } }),
                    &[],
                )
            },
            annotations: READS,
            call: |arguments| {
                act_with(arguments, |capture: Capture| {
                    Ok(Action::Capture(match capture.format {
                        Some(Format::Png) => ImageFormat::Png,
                        Some(Format::Webp) => ImageFormat::Webp,
                        Some(Format::Jpeg) | None => ImageFormat::Jpeg,
                    }))
                })
            },
        },
        Tool {
            name: "web_search",
            description: "Search the public web and return titles, URLs, and snippets.",
            input_schema: || {
                object(
                    json!({
                        "query": { "type": "string", "minLength": 1 },
                        "max_results": { "type": "integer", "minimum": 1, "maximum": 10 },
                    }),
                    &["query"],
                )
            },
            annotations: Annotations {
                open_world_hint: true,
                ..READS
            },
            call: |arguments| {
                act_with(arguments, |search: WebSearch| {
                    Ok(Action::WebSearch {
                        query: search.query,
                        max_results: search.max_results.unwrap_or(5),
                    })
                })
            },
        },
        Tool {
            name: "web_fetch",
            description: "Fetch a public http or https web page and return its readable text.",
            input_schema: || {
                object(
                    json!({ "url": { "type": "string", "minLength": 1 } }),
                    &["url"],
                )
            },
            annotations: Annotations {
                open_world_hint: true,
                ..READS
            },
            call: |arguments| {
                act_with(arguments, |fetch: WebFetch| {
                    Ok(Action::WebFetch { url: fetch.url })
                })
            },
        },
        Tool {
            name: "computer",
            description: "Act on your own display by pixels, for what browser_act cannot reach: click, double_click, right_click or move at x,y (pixels from the top-left of the screenshot), drag from start_x,start_y to x,y, type text, press a key combination such as ctrl+l or Return, scroll at x,y by scroll_amount notches (3 by default), or wait ms milliseconds.",
            input_schema: || {
                object(
                    json!({
                        "action": { "type": "string", "enum": ["click", "double_click", "right_click", "move", "drag", "type", "key", "scroll", "wait"] },
                        "x": { "type": "integer", "minimum": 0 },
                        "y": { "type": "integer", "minimum": 0 },
                        "start_x": { "type": "integer", "minimum": 0, "description": "Where drag starts." },
                        "start_y": { "type": "integer", "minimum": 0, "description": "Where drag starts." },
                        "text": { "type": "string", "description": "Text for type, combination for key." },
                        "direction": { "type": "string", "enum": ["up", "down", "left", "right"] },
                        "scroll_amount": { "type": "integer", "minimum": 1, "maximum": 100 },
                        "ms": { "type": "integer", "minimum": 1, "maximum": 10000, "description": "Milliseconds for wait." },
                    }),
                    &["action"],
                )
            },
            annotations: Annotations {
                destructive_hint: true,
                open_world_hint: true,
                ..WRITES
            },
            call: |arguments| act_with(arguments, computer),
        },
        Tool {
            name: "bots",
            description: "List all bots across this machine and connected peer machines, including place:id, name, provider, status and folder (folder_id and folder_name, null at the root), plus the folders on this machine.",
            input_schema: || object(json!({}), &[]),
            annotations: Annotations {
                open_world_hint: true,
                ..READS
            },
            call: |arguments| act_with(arguments, |_: NoArguments| Ok(Action::Bots)),
        },
        Tool {
            name: "message_bot",
            description: "Send a message to another bot on this machine or a connected peer machine. Target may be place:id (e.g. vps:1), place:name, local id, or a unique bot name.",
            input_schema: || {
                object(
                    json!({
                        "target": { "type": "string", "minLength": 1, "description": "Target bot address: place:id (e.g. vps:1), place:name, local id, or unique bot name." },
                        "text": { "type": "string", "minLength": 1, "description": "Message text to deliver to the target bot." },
                    }),
                    &["target", "text"],
                )
            },
            annotations: Annotations {
                open_world_hint: true,
                ..WRITES
            },
            call: |arguments| {
                act_with(arguments, |message: MessageBotArguments| {
                    Ok(Action::MessageBot {
                        target: message.target,
                        text: message.text,
                    })
                })
            },
        },
        Tool {
            name: "groups",
            description: "List the group chats on this machine that you belong to as JSON: id, target (place:id), name, folder_id and folder_name (null at the root) and the member agents (id, name).",
            input_schema: || object(json!({}), &[]),
            annotations: READS,
            call: |arguments| {
                act_with(arguments, |_: NoArguments| {
                    knowledge_action("groups", &json!({}))
                })
            },
        },
        Tool {
            name: "message_group",
            description: "Post a message to a group chat you belong to, as yourself. Target is place:id (from groups or a [@Name](group:place:id) mention) or the numeric id. Other members only answer when you tag them with their exact [@Name](agent:place:id) token, except the group's supervisors, who read every agent message; never tag an agent just to confirm, thank or report back.",
            input_schema: || {
                object(
                    json!({
                        "target": { "type": "string", "minLength": 1, "description": "Group address: place:id (e.g. local:4) or the numeric group id." },
                        "text": { "type": "string", "minLength": 1, "description": "Message text to post to the group." },
                    }),
                    &["target", "text"],
                )
            },
            annotations: WRITES,
            call: |arguments| {
                act_with(arguments, |message: MessageGroupArguments| {
                    knowledge_action("message_group", &message)
                })
            },
        },
        Tool {
            name: "manage_bot",
            description: "Create, change or delete an agent on this machine, or edit an agent's memory. It applies right away, so use it only when the owner asks. update and the memory actions default to yourself when bot is omitted; update changes only the fields you pass. A provider or extra_args change resets the model and effort unless you pass them. An agent cannot delete itself. Returns the agent as JSON.",
            input_schema: || {
                object(
                    json!({
                        "action": { "type": "string", "enum": ["create", "update", "delete", "add_memory", "update_memory", "delete_memory"] },
                        "bot": { "type": ["integer", "string"], "description": "Agent id or place:id on this machine (from bots). Defaults to yourself for update and memory actions." },
                        "name": { "type": "string", "minLength": 1 },
                        "provider": { "type": "string", "minLength": 1, "description": "Provider id, required for create." },
                        "model": { "type": "string" },
                        "effort": { "type": "string" },
                        "soul": { "type": "string", "description": "Personality." },
                        "instructions": { "type": "string" },
                        "workspace": { "type": "string", "description": "Absolute project folder; an empty string clears it." },
                        "extra_args": { "type": "string" },
                        "orchestrate": { "type": "boolean", "description": "true: the agent delegates work to workers; false: it does the work itself." },
                        "notifications": { "type": "boolean", "description": "true: the owner is notified (desktop and push) when the agent finishes a reply; false: never." },
                        "avatar": {
                            "type": "object",
                            "properties": {
                                "shape": { "type": "string" },
                                "color": { "type": "string", "description": "Hex color such as #ff9d4a." },
                                "eyes": { "type": "string" },
                            },
                            "additionalProperties": false,
                        },
                        "folder": { "type": ["integer", "string"], "description": "Folder id, place:id, or \"root\"." },
                        "text": { "type": "string", "minLength": 1, "description": "Memory text for add_memory and update_memory." },
                        "index": { "type": "integer", "minimum": 1, "description": "1-based memory item for update_memory and delete_memory." },
                    }),
                    &["action"],
                )
            },
            annotations: Annotations {
                destructive_hint: true,
                ..WRITES
            },
            call: |arguments| {
                act_with(arguments, |args: Map<String, Value>| {
                    knowledge_action("manage_bot", &args)
                })
            },
        },
        Tool {
            name: "manage_folder",
            description: "Create, rename or delete a folder on this machine, or move an agent or a group into a folder or back to the root. Deleting a folder moves its agents and groups back to the root, never deletes them. It applies right away, so use it only when the owner asks.",
            input_schema: || {
                object(
                    json!({
                        "action": { "type": "string", "enum": ["create", "rename", "delete", "move_bot", "move_group"] },
                        "folder": { "type": ["integer", "string"], "description": "Folder id or place:id; \"root\" for move_bot and move_group moves to the root." },
                        "name": { "type": "string", "minLength": 1, "description": "Folder name for create and rename." },
                        "bot": { "type": ["integer", "string"], "description": "Agent id or place:id for move_bot." },
                        "group": { "type": ["integer", "string"], "description": "Group id or place:id for move_group." },
                    }),
                    &["action"],
                )
            },
            annotations: Annotations {
                destructive_hint: true,
                ..WRITES
            },
            call: |arguments| {
                act_with(arguments, |args: Map<String, Value>| {
                    knowledge_action("manage_folder", &args)
                })
            },
        },
        Tool {
            name: "manage_group",
            description: "Create, change or delete a group chat on this machine. members replaces the member list; add_members and remove_members change it. reply_without_mention lets a member answer the owner without being tagged. supervise_agents makes a member the group's supervisor: it wakes on other agents' messages without being tagged, once every agent working in parallel has finished, to decide the next step or sum up for the owner. It applies right away, so use it only when the owner asks.",
            input_schema: || {
                let member = json!({
                    "type": "object",
                    "properties": {
                        "bot": { "type": ["integer", "string"], "description": "Agent id or place:id." },
                        "reply_without_mention": { "type": "boolean" },
                        "supervise_agents": { "type": "boolean" },
                    },
                    "required": ["bot"],
                    "additionalProperties": false,
                });
                object(
                    json!({
                        "action": { "type": "string", "enum": ["create", "update", "delete"] },
                        "group": { "type": ["integer", "string"], "description": "Group id or place:id for update and delete." },
                        "name": { "type": "string", "minLength": 1 },
                        "members": { "type": "array", "items": member },
                        "add_members": { "type": "array", "items": member },
                        "remove_members": { "type": "array", "items": { "type": ["integer", "string"] } },
                        "folder": { "type": ["integer", "string"], "description": "Folder id, place:id, or \"root\"." },
                    }),
                    &["action"],
                )
            },
            annotations: Annotations {
                destructive_hint: true,
                ..WRITES
            },
            call: |arguments| {
                act_with(arguments, |args: Map<String, Value>| {
                    knowledge_action("manage_group", &args)
                })
            },
        },
        Tool {
            name: "knowledge_for",
            description: "Look up project knowledge (memory and wiki) relevant to a file or directory before delegating work, and pass the relevant parts in the worker brief. Returns {\"memory\": [...], \"wiki\": [...]} as JSON.",
            input_schema: || {
                object(
                    json!({
                        "path": { "type": "string", "minLength": 1, "description": "Absolute file or directory path to look up knowledge for. Defaults to your project folder." },
                    }),
                    &[],
                )
            },
            annotations: READS,
            call: |arguments| {
                act_with(arguments, |args: KnowledgeFor| {
                    knowledge_action("knowledge_for", &args)
                })
            },
        },
        Tool {
            name: "knowledge_search",
            description: "Search project knowledge (memory and wiki) by query. Returns {\"memory\": [...], \"wiki\": [...]} as JSON.",
            input_schema: || {
                object(
                    json!({
                        "query": { "type": "string", "minLength": 1 },
                        "path": { "type": "string", "minLength": 1, "description": "Absolute project directory to scope the search to. Defaults to your project folder." },
                    }),
                    &["query"],
                )
            },
            annotations: READS,
            call: |arguments| {
                act_with(arguments, |args: KnowledgeSearch| {
                    knowledge_action("knowledge_search", &args)
                })
            },
        },
        Tool {
            name: "knowledge_get",
            description: "Fetch one knowledge entry by id. Prefix the id with \"memory:\" or \"wiki:\" to pick a store; without a prefix memory is tried first, then the wiki.",
            input_schema: || {
                object(
                    json!({
                        "id": { "type": "string", "minLength": 1, "description": "Entry id, optionally prefixed with memory: or wiki:." },
                        "path": { "type": "string", "minLength": 1, "description": "Absolute project directory to scope the lookup to. Defaults to your project folder." },
                    }),
                    &["id"],
                )
            },
            annotations: READS,
            call: |arguments| {
                act_with(arguments, |args: KnowledgeGet| {
                    knowledge_action("knowledge_get", &args)
                })
            },
        },
        Tool {
            name: "knowledge_save",
            description: "Save a knowledge entry: owner decisions and corrections go to the memory (kind \"memory\"), lessons and E2E outcomes go to the wiki (kind \"wiki\"). The body is markdown.",
            input_schema: || {
                object(
                    json!({
                        "kind": { "type": "string", "enum": ["memory", "wiki"] },
                        "id": { "type": "string", "minLength": 1, "description": "Entry id, flat or nested (deploy/vps)." },
                        "description": { "type": "string", "description": "One-line summary of the entry." },
                        "paths": { "type": "array", "items": { "type": "string" }, "description": "Optional globs relative to the repository root the entry applies to." },
                        "body": { "type": "string", "minLength": 1, "description": "Markdown body of the entry." },
                        "path": { "type": "string", "minLength": 1, "description": "Absolute project directory to save into. Defaults to your project folder." },
                    }),
                    &["kind", "id", "body"],
                )
            },
            annotations: WRITES,
            call: |arguments| {
                act_with(arguments, |args: KnowledgeSave| {
                    knowledge_action("knowledge_save", &args)
                })
            },
        },
        Tool {
            name: "schedule_list",
            description: "List your scheduled tasks with their schedule, next run and last status and output, as JSON.",
            input_schema: || object(json!({}), &[]),
            annotations: READS,
            call: |arguments| {
                act_with(arguments, |args: ScheduleArgs| {
                    knowledge_action("schedule_list", &args)
                })
            },
        },
        Tool {
            name: "schedule_create",
            description: "Create a scheduled task: the daemon starts a turn of yours with the prompt on schedule, even when nobody is chatting. Give at most one of cron, every_seconds or manual; without one the task runs only on demand.",
            input_schema: || {
                object(
                    json!({
                        "name": { "type": "string", "minLength": 1, "description": "Short task name shown to the owner." },
                        "prompt": { "type": "string", "minLength": 1, "description": "What to do when the task runs; it starts a turn of yours with this text." },
                        "cron": { "type": "string", "minLength": 1, "description": "Five-field cron in the owner's local time, for example \"30 9 * * mon-fri\"." },
                        "every_seconds": { "type": "integer", "minimum": 60, "maximum": 31622400, "description": "Run every this many seconds." },
                        "manual": { "type": "boolean", "const": true, "description": "Run only on demand." },
                        "enabled": { "type": "boolean" },
                    }),
                    &["name", "prompt"],
                )
            },
            annotations: WRITES,
            call: |arguments| {
                act_with(arguments, |args: ScheduleArgs| {
                    knowledge_action("schedule_create", &args)
                })
            },
        },
        Tool {
            name: "schedule_update",
            description: "Change a scheduled task; omitted fields keep their value. Give at most one of cron, every_seconds or manual.",
            input_schema: || {
                object(
                    json!({
                        "id": { "type": "integer", "minimum": 1, "description": "Task id from schedule_list." },
                        "name": { "type": "string", "minLength": 1, "description": "Short task name shown to the owner." },
                        "prompt": { "type": "string", "minLength": 1, "description": "What to do when the task runs; it starts a turn of yours with this text." },
                        "cron": { "type": "string", "minLength": 1, "description": "Five-field cron in the owner's local time, for example \"30 9 * * mon-fri\"." },
                        "every_seconds": { "type": "integer", "minimum": 60, "maximum": 31622400, "description": "Run every this many seconds." },
                        "manual": { "type": "boolean", "const": true, "description": "Run only on demand." },
                        "enabled": { "type": "boolean" },
                    }),
                    &["id"],
                )
            },
            annotations: WRITES,
            call: |arguments| {
                act_with(arguments, |args: ScheduleArgs| {
                    knowledge_action("schedule_update", &args)
                })
            },
        },
        Tool {
            name: "schedule_delete",
            description: "Delete a scheduled task.",
            input_schema: || {
                object(
                    json!({
                        "id": { "type": "integer", "minimum": 1, "description": "Task id from schedule_list." },
                    }),
                    &["id"],
                )
            },
            annotations: WRITES,
            call: |arguments| {
                act_with(arguments, |args: ScheduleArgs| {
                    knowledge_action("schedule_delete", &args)
                })
            },
        },
        Tool {
            name: "schedule_run",
            description: "Run a scheduled task now. It starts after your current turn ends.",
            input_schema: || {
                object(
                    json!({
                        "id": { "type": "integer", "minimum": 1, "description": "Task id from schedule_list." },
                    }),
                    &["id"],
                )
            },
            annotations: WRITES,
            call: |arguments| {
                act_with(arguments, |args: ScheduleArgs| {
                    knowledge_action("schedule_run", &args)
                })
            },
        },
    ];
    tools.extend(super::app_tools::tools());
    tools.extend(super::widget_tools::tools());
    tools.extend(super::design_tools::tools());
    tools
}

fn act_with<A>(
    arguments: Map<String, Value>,
    action: fn(A) -> Result<Action, CommandError>,
) -> CallFuture
where
    A: for<'de> Deserialize<'de> + Send + 'static,
{
    Box::pin(respond(arguments, move |arguments: A| async move {
        act(action(arguments)?).await
    }))
}

async fn act(action: Action) -> Result<Vec<Content>, CommandError> {
    let key = env::var(KEY_VARIABLE)
        .map_err(|_| CommandError::Refused(format!("{KEY_VARIABLE} is not set")))?;
    let mut client = connect().await?;
    match client
        .request::<Bots>(BotsRequest::Act { key, action })
        .await?
    {
        BotsResponse::Acted(Outcome::Text(said)) => Ok(text(said)),
        BotsResponse::Acted(Outcome::Image { png }) => Ok(vec![Content::Image {
            data: STANDARD.encode(png),
            mime_type: "image/png",
        }]),
        BotsResponse::Acted(Outcome::Picture { format, data }) => Ok(vec![Content::Image {
            data: STANDARD.encode(data),
            mime_type: format.mime_type(),
        }]),
        BotsResponse::Acted(Outcome::Failed(reason)) => Err(CommandError::Refused(reason)),
        BotsResponse::Error(BotsError::Refused(reason)) => Err(CommandError::Refused(reason)),
        other => Err(CommandError::Refused(format!(
            "unexpected answer {other:?}"
        ))),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NoArguments {}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PromptAgent {
    agent: SessionId,
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReadAgent {
    agent: SessionId,
    lines: Option<u32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WaitAgent {
    agent: SessionId,
    seconds: Option<u32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CloseAgent {
    agent: SessionId,
    tree: Option<bool>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AgentPrompt {
    agent: SessionId,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SendKeys {
    agent: SessionId,
    keys: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RenameAgent {
    agent: SessionId,
    name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum MediaKindArg {
    Image,
    Video,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MediaArg {
    src: String,
    alt: Option<String>,
    title: Option<String>,
    caption: Option<String>,
    kind: Option<MediaKindArg>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum ToneArg {
    Neutral,
    Info,
    Success,
    Warning,
    Danger,
}

impl From<ToneArg> for Tone {
    fn from(tone: ToneArg) -> Self {
        match tone {
            ToneArg::Neutral => Self::Neutral,
            ToneArg::Info => Self::Info,
            ToneArg::Success => Self::Success,
            ToneArg::Warning => Self::Warning,
            ToneArg::Danger => Self::Danger,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MetricArg {
    label: String,
    value: Value,
    delta: Option<String>,
    tone: Option<ToneArg>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum SkyArg {
    Sunny,
    Cloudy,
    Rain,
    Snow,
    Storm,
    Fog,
}

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
enum ConditionArg {
    Sunny,
    PartlyCloudy,
    Cloudy,
    Rain,
    Storm,
    Snow,
    Fog,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DayArg {
    day: String,
    name: Option<String>,
    condition: ConditionArg,
    high: f64,
    low: f64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct HourArg {
    hour: u8,
    temperature: f64,
    precipitation: Option<u8>,
    wind: Option<f64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ForecastArg {
    sky: SkyArg,
    place: String,
    time: String,
    temperature: f64,
    summary: String,
    high: f64,
    low: f64,
    precipitation: Option<u8>,
    humidity: Option<u8>,
    wind: Option<f64>,
    days: Vec<DayArg>,
    hours: Vec<HourArg>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PlaceArg {
    name: String,
    lat: f64,
    lng: f64,
    address: Option<String>,
    category: Option<String>,
    rating: Option<f64>,
    description: Option<String>,
    url: Option<String>,
    photo: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum SelectArg {
    Single,
    Multiple,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OptionArg {
    value: Option<String>,
    label: String,
    description: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct QuestionArg {
    id: Option<String>,
    question: String,
    select: Option<SelectArg>,
    options: Vec<OptionArg>,
    other: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum ChartArg {
    Area,
    Bar,
    Ranked,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SeriesArg {
    label: String,
    values: Vec<f64>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum RenderUi {
    Image {
        src: String,
        alt: Option<String>,
        title: Option<String>,
        caption: Option<String>,
    },
    Carousel {
        title: Option<String>,
        items: Vec<MediaArg>,
    },
    Video {
        src: String,
        alt: Option<String>,
        title: Option<String>,
        caption: Option<String>,
        poster: Option<String>,
    },
    Metrics {
        title: Option<String>,
        items: Vec<MetricArg>,
    },
    Table {
        title: Option<String>,
        columns: Vec<String>,
        rows: Vec<Vec<Value>>,
    },
    Callout {
        tone: ToneArg,
        title: String,
        body: String,
    },
    Weather {
        forecast: ForecastArg,
    },
    #[serde(rename = "places_map")]
    PlacesMap {
        title: Option<String>,
        places: Vec<PlaceArg>,
    },
    Questionnaire {
        title: Option<String>,
        questions: Vec<QuestionArg>,
    },
    Chart {
        chart: ChartArg,
        title: Option<String>,
        labels: Vec<String>,
        series: Vec<SeriesArg>,
    },
    Progress {
        title: Option<String>,
        steps: Vec<String>,
        completed: Option<u32>,
    },
    Custom {
        component: String,
        data: Option<Map<String, Value>>,
    },
    Widget {
        slug: String,
        size: Option<WidgetSize>,
    },
    #[serde(rename = "ui_options")]
    UiOptions {
        title: Option<String>,
        prompt: Option<String>,
        options: Vec<DesignOptionArg>,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DesignOptionArg {
    id: String,
    title: String,
    description: Option<String>,
    html: Option<String>,
    height: Option<u32>,
    image: Option<OptionImageArg>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OptionImageArg {
    src: String,
    alt: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ComponentSlugArgs {
    slug: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ComponentSaveArgs {
    slug: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    props: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    template: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sample_data: Option<Value>,
}

fn weather(forecast: ForecastArg) -> UiWeather {
    UiWeather {
        sky: match forecast.sky {
            SkyArg::Sunny => UiSky::Sunny,
            SkyArg::Cloudy => UiSky::Cloudy,
            SkyArg::Rain => UiSky::Rain,
            SkyArg::Snow => UiSky::Snow,
            SkyArg::Storm => UiSky::Storm,
            SkyArg::Fog => UiSky::Fog,
        },
        place: forecast.place,
        time: forecast.time,
        temperature: UiNumber(forecast.temperature),
        summary: forecast.summary,
        high: UiNumber(forecast.high),
        low: UiNumber(forecast.low),
        precipitation: forecast.precipitation.unwrap_or_default(),
        humidity: forecast.humidity.unwrap_or_default(),
        wind: UiNumber(forecast.wind.unwrap_or_default()),
        days: forecast
            .days
            .into_iter()
            .map(|day| UiWeatherDay {
                name: day.name.unwrap_or_else(|| day.day.clone()),
                day: day.day,
                condition: match day.condition {
                    ConditionArg::Sunny => UiWeatherCondition::Sunny,
                    ConditionArg::PartlyCloudy => UiWeatherCondition::PartlyCloudy,
                    ConditionArg::Cloudy => UiWeatherCondition::Cloudy,
                    ConditionArg::Rain => UiWeatherCondition::Rain,
                    ConditionArg::Storm => UiWeatherCondition::Storm,
                    ConditionArg::Snow => UiWeatherCondition::Snow,
                    ConditionArg::Fog => UiWeatherCondition::Fog,
                },
                high: UiNumber(day.high),
                low: UiNumber(day.low),
            })
            .collect(),
        hours: forecast
            .hours
            .into_iter()
            .map(|hour| UiWeatherHour {
                hour: hour.hour,
                temperature: UiNumber(hour.temperature),
                precipitation: hour.precipitation.unwrap_or_default(),
                wind: UiNumber(hour.wind.unwrap_or_default()),
            })
            .collect(),
    }
}

fn question(index: usize, question: QuestionArg) -> UiQuestion {
    UiQuestion {
        id: question.id.unwrap_or_else(|| format!("q{}", index + 1)),
        question: question.question,
        select: match question.select {
            Some(SelectArg::Multiple) => UiSelect::Multiple,
            Some(SelectArg::Single) | None => UiSelect::Single,
        },
        options: question
            .options
            .into_iter()
            .map(|option| UiOption {
                value: option.value.unwrap_or_else(|| option.label.clone()),
                label: option.label,
                description: option.description,
            })
            .collect(),
        other: question.other.unwrap_or_default(),
    }
}

fn media_source(src: String) -> MediaSource {
    if src.starts_with("http://") || src.starts_with("https://") {
        MediaSource::Url(src)
    } else {
        MediaSource::Path(src)
    }
}

fn media(
    kind: MediaKind,
    src: String,
    alt: Option<String>,
    title: Option<String>,
    caption: Option<String>,
) -> UiMedia {
    UiMedia {
        kind,
        source: media_source(src),
        alt: alt.unwrap_or_default(),
        title,
        caption,
    }
}

fn cell(value: Value) -> String {
    match value {
        Value::String(text) => text,
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn render_ui(input: RenderUi) -> Result<Action, CommandError> {
    Ok(Action::RenderUi(match input {
        RenderUi::Image {
            src,
            alt,
            title,
            caption,
        } => UiComponent::Image {
            media: media(MediaKind::Image, src, alt, title, caption),
        },
        RenderUi::Carousel { title, items } => UiComponent::Carousel {
            title,
            items: items
                .into_iter()
                .map(|item| {
                    let kind = match item.kind {
                        Some(MediaKindArg::Video) => MediaKind::Video,
                        Some(MediaKindArg::Image) | None => MediaKind::Image,
                    };
                    media(kind, item.src, item.alt, item.title, item.caption)
                })
                .collect(),
        },
        RenderUi::Video {
            src,
            alt,
            title,
            caption,
            poster,
        } => UiComponent::Video {
            media: media(MediaKind::Video, src, alt, title, caption),
            poster: poster.map(media_source),
        },
        RenderUi::Metrics { title, items } => UiComponent::Metrics {
            title,
            items: items
                .into_iter()
                .map(|item| Metric {
                    label: item.label,
                    value: cell(item.value),
                    delta: item.delta,
                    tone: item.tone.map(Tone::from),
                })
                .collect(),
        },
        RenderUi::Table {
            title,
            columns,
            rows,
        } => UiComponent::Table {
            title,
            columns,
            rows: rows
                .into_iter()
                .map(|row| row.into_iter().map(cell).collect())
                .collect(),
        },
        RenderUi::Callout { tone, title, body } => UiComponent::Callout {
            tone: tone.into(),
            title,
            body,
        },
        RenderUi::Weather { forecast } => UiComponent::Weather {
            forecast: weather(forecast),
        },
        RenderUi::PlacesMap { title, places } => UiComponent::PlacesMap {
            title,
            places: places
                .into_iter()
                .map(|place| UiPlace {
                    name: place.name,
                    lat: UiNumber(place.lat),
                    lng: UiNumber(place.lng),
                    address: place.address,
                    category: place.category,
                    rating: place.rating.map(UiNumber),
                    description: place.description,
                    url: place.url,
                    photo: place.photo.map(media_source),
                })
                .collect(),
        },
        RenderUi::Questionnaire { title, questions } => UiComponent::Questionnaire {
            title,
            questions: questions
                .into_iter()
                .enumerate()
                .map(|(index, item)| question(index, item))
                .collect(),
        },
        RenderUi::Chart {
            chart,
            title,
            labels,
            series,
        } => UiComponent::Chart {
            chart: match chart {
                ChartArg::Area => UiChartKind::Area,
                ChartArg::Bar => UiChartKind::Bar,
                ChartArg::Ranked => UiChartKind::Ranked,
            },
            title,
            labels,
            series: series
                .into_iter()
                .map(|item| UiSeries {
                    label: item.label,
                    values: item.values.into_iter().map(UiNumber).collect(),
                })
                .collect(),
        },
        RenderUi::Progress {
            title,
            steps,
            completed,
        } => UiComponent::Progress {
            title,
            steps,
            completed: completed.unwrap_or_default(),
        },
        RenderUi::Custom { component, data } => UiComponent::Custom {
            slug: component,
            name: String::new(),
            format: 0,
            template: String::new(),
            data: Value::Object(data.unwrap_or_default()).to_string(),
        },
        RenderUi::Widget { slug, size } => UiComponent::Widget {
            slug,
            title: String::new(),
            size,
        },
        RenderUi::UiOptions {
            title,
            prompt,
            options,
        } => UiComponent::UiOptions {
            title,
            prompt,
            options: options
                .into_iter()
                .map(design_option)
                .collect::<Result<_, _>>()?,
        },
    }))
}

fn design_option(option: DesignOptionArg) -> Result<UiDesignOption, CommandError> {
    let preview = match (option.html, option.image) {
        (Some(html), None) => UiOptionPreview::Html {
            html,
            height: option.height,
        },
        (None, Some(image)) if option.height.is_none() => UiOptionPreview::Image {
            media: media(MediaKind::Image, image.src, image.alt, None, None),
        },
        _ => {
            return Err(CommandError::Refused(format!(
                "ui_options option {:?} needs either html (with an optional height) or image",
                option.id
            )));
        }
    };
    Ok(UiDesignOption {
        id: option.id,
        title: option.title,
        description: option.description,
        preview,
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Remember {
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PublishImage {
    path: String,
    prompt: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Forget {
    number: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BrowserOpen {
    url: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WebSearch {
    query: String,
    max_results: Option<u32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WebFetch {
    url: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BrowserSnapshot {
    diff: Option<bool>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Capture {
    format: Option<Format>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Format {
    Jpeg,
    Png,
    Webp,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BrowserNetwork {
    filter: Option<String>,
    id: Option<u32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FlowArguments {
    action: FlowAction,
    name: Option<String>,
    steps: Option<Vec<StepArguments>>,
    #[serde(default)]
    params: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum FlowAction {
    Save,
    Run,
    List,
    Delete,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FetchArguments {
    url: String,
    method: Option<String>,
    #[serde(default)]
    headers: BTreeMap<String, String>,
    body: Option<String>,
    timeout_ms: Option<u32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PageToolArguments {
    name: Option<String>,
    input: Option<Map<String, Value>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StepArguments {
    action: StepAction,
    #[serde(rename = "ref")]
    element: Option<String>,
    value: Option<String>,
    text: Option<String>,
    key: Option<String>,
    direction: Option<Direction>,
    amount: Option<u8>,
    selector: Option<String>,
    idle: Option<bool>,
    ms: Option<u32>,
    timeout_ms: Option<u32>,
    url: Option<String>,
    index: Option<u32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum StepAction {
    Click,
    DoubleClick,
    Hover,
    Fill,
    Type,
    Select,
    Press,
    Scroll,
    Wait,
    Extract,
    Navigate,
    Back,
    Forward,
    Reload,
    TabNew,
    TabSwitch,
    TabClose,
}

fn browser_act(arguments: Map<String, Value>) -> Result<Action, CommandError> {
    let refused = |error: serde_json::Error| CommandError::Refused(error.to_string());
    let steps: Vec<StepArguments> = match arguments.get("steps") {
        Some(_) if arguments.len() > 1 => {
            return Err(CommandError::Refused(
                "give steps or the fields of a single step, not both".to_owned(),
            ));
        }
        Some(steps) => serde_json::from_value(steps.clone()).map_err(refused)?,
        None => vec![serde_json::from_value(Value::Object(arguments)).map_err(refused)?],
    };
    steps_from(steps).map(Action::BrowserAct)
}

fn step_schema() -> Value {
    json!({
        "action": { "type": "string", "enum": ["click", "double_click", "hover", "fill", "type", "select", "press", "scroll", "wait", "extract", "navigate", "back", "forward", "reload", "tab_new", "tab_switch", "tab_close"] },
        "ref": { "type": "string", "description": "Element ref from browser_snapshot, such as e12." },
        "value": { "type": "string", "description": "Text for fill (dates as YYYY-MM-DD, times as HH:MM, sliders as a number); option value or label for select." },
        "text": { "type": "string", "description": "Text for type; text to wait for." },
        "key": { "type": "string", "description": "Key or combination for press." },
        "direction": { "type": "string", "enum": ["up", "down", "left", "right"] },
        "amount": { "type": "integer", "minimum": 1, "maximum": 20, "description": "Wheel notches for scroll, 5 by default." },
        "selector": { "type": "string", "description": "CSS selector for wait or extract." },
        "idle": { "type": "boolean", "description": "For wait: until the page stops changing." },
        "ms": { "type": "integer", "minimum": 1, "maximum": 10000, "description": "For wait: a fixed pause." },
        "timeout_ms": { "type": "integer", "minimum": 1, "maximum": 15000 },
        "url": { "type": "string" },
        "index": { "type": "integer", "minimum": 1, "description": "Tab number from 1." },
    })
}

fn steps_schema() -> Value {
    json!({
        "type": "array",
        "minItems": 1,
        "maxItems": 25,
        "items": { "type": "object", "properties": step_schema(), "required": ["action"], "additionalProperties": false },
    })
}

fn steps_from(steps: Vec<StepArguments>) -> Result<Vec<BrowserStep>, CommandError> {
    steps
        .into_iter()
        .enumerate()
        .map(|(index, step)| {
            browser_step(step)
                .map_err(|reason| CommandError::Refused(format!("step {}: {reason}", index + 1)))
        })
        .collect()
}

fn browser_flow(arguments: Map<String, Value>) -> Result<Action, CommandError> {
    let flow: FlowArguments = serde_json::from_value(Value::Object(arguments))
        .map_err(|error| CommandError::Refused(error.to_string()))?;
    let name = || {
        flow.name
            .clone()
            .ok_or_else(|| CommandError::Refused("this action needs name".to_owned()))
    };
    let command = match flow.action {
        FlowAction::Save => FlowCommand::Save {
            name: name()?,
            steps: steps_from(
                flow.steps
                    .ok_or_else(|| CommandError::Refused("save needs steps".to_owned()))?,
            )?,
            params: flow.params,
        },
        FlowAction::Run => FlowCommand::Run {
            name: name()?,
            params: flow.params,
        },
        FlowAction::List => FlowCommand::List,
        FlowAction::Delete => FlowCommand::Delete { name: name()? },
    };
    Ok(Action::BrowserFlow(command))
}

fn browser_fetch(arguments: Map<String, Value>) -> Result<Action, CommandError> {
    let fetch: FetchArguments = serde_json::from_value(Value::Object(arguments))
        .map_err(|error| CommandError::Refused(error.to_string()))?;
    Ok(Action::BrowserFetch(PageRequest {
        method: fetch.method.unwrap_or_else(|| "GET".to_owned()),
        url: fetch.url,
        headers: fetch.headers.into_iter().collect(),
        body: fetch.body,
        timeout_ms: fetch.timeout_ms,
    }))
}

fn page_tools(arguments: Map<String, Value>) -> Result<Action, CommandError> {
    let tools: PageToolArguments = serde_json::from_value(Value::Object(arguments))
        .map_err(|error| CommandError::Refused(error.to_string()))?;
    match (tools.name, tools.input) {
        (None, Some(_)) => Err(CommandError::Refused(
            "input needs the tool's name".to_owned(),
        )),
        (None, None) => Ok(Action::PageTools(None)),
        (Some(name), input) => Ok(Action::PageTools(Some(PageToolCall {
            name,
            input: Value::Object(input.unwrap_or_default()).to_string(),
        }))),
    }
}

fn browser_step(step: StepArguments) -> Result<BrowserStep, String> {
    let needs = |field: Option<String>, name: &str, action: &str| {
        field.ok_or_else(|| format!("{action} needs {name}"))
    };
    let element = |element: Option<String>, action: &str| {
        needs(
            element,
            "ref, an element ref from browser_snapshot such as e12",
            action,
        )
    };
    Ok(match step.action {
        StepAction::Click => BrowserStep::Click {
            element: element(step.element, "click")?,
        },
        StepAction::DoubleClick => BrowserStep::DoubleClick {
            element: element(step.element, "double_click")?,
        },
        StepAction::Hover => BrowserStep::Hover {
            element: element(step.element, "hover")?,
        },
        StepAction::Fill => BrowserStep::Fill {
            element: element(step.element, "fill")?,
            value: needs(step.value, "value", "fill")?,
        },
        StepAction::Type => BrowserStep::Type {
            element: step.element,
            text: needs(step.text, "text", "type")?,
        },
        StepAction::Select => BrowserStep::Select {
            element: element(step.element, "select")?,
            value: needs(step.value, "value", "select")?,
        },
        StepAction::Press => BrowserStep::Press {
            key: needs(step.key, "key", "press")?,
        },
        StepAction::Scroll => BrowserStep::Scroll {
            direction: scroll_direction(step.direction.ok_or("scroll needs direction")?),
            amount: step.amount,
            element: step.element,
        },
        StepAction::Wait => BrowserStep::Wait {
            until: match (step.text, step.selector, step.element, step.idle, step.ms) {
                (Some(text), None, None, None, None) => BrowserWait::Text(text),
                (None, Some(selector), None, None, None) => BrowserWait::Selector(selector),
                (None, None, Some(element), None, None) => BrowserWait::ElementGone(element),
                (None, None, None, Some(true), None) => BrowserWait::Idle,
                (None, None, None, None, Some(ms)) => BrowserWait::Ms(ms),
                _ => {
                    return Err(
                        "wait needs exactly one of text, selector, ref (to go away), idle or ms"
                            .to_owned(),
                    );
                }
            },
            timeout_ms: step.timeout_ms,
        },
        StepAction::Extract => BrowserStep::Extract {
            element: step.element,
            selector: step.selector,
        },
        StepAction::Navigate => BrowserStep::Navigate {
            url: needs(step.url, "url", "navigate")?,
        },
        StepAction::Back => BrowserStep::Back,
        StepAction::Forward => BrowserStep::Forward,
        StepAction::Reload => BrowserStep::Reload,
        StepAction::TabNew => BrowserStep::TabNew { url: step.url },
        StepAction::TabSwitch => BrowserStep::TabSwitch {
            index: step.index.ok_or("tab_switch needs index")?,
        },
        StepAction::TabClose => BrowserStep::TabClose { index: step.index },
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum ComputerAction {
    Click,
    DoubleClick,
    RightClick,
    Move,
    Drag,
    Type,
    Key,
    Scroll,
    Wait,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Direction {
    Up,
    Down,
    Left,
    Right,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ComputerArguments {
    action: ComputerAction,
    x: Option<u16>,
    y: Option<u16>,
    start_x: Option<u16>,
    start_y: Option<u16>,
    text: Option<String>,
    direction: Option<Direction>,
    scroll_amount: Option<u8>,
    ms: Option<u32>,
}

fn scroll_direction(direction: Direction) -> ScrollDirection {
    match direction {
        Direction::Up => ScrollDirection::Up,
        Direction::Down => ScrollDirection::Down,
        Direction::Left => ScrollDirection::Left,
        Direction::Right => ScrollDirection::Right,
    }
}

fn computer(arguments: ComputerArguments) -> Result<Action, CommandError> {
    let point = || match (arguments.x, arguments.y) {
        (Some(x), Some(y)) => Ok((x, y)),
        _ => Err(CommandError::Refused("x and y are required".to_owned())),
    };
    let typed = || {
        arguments
            .text
            .clone()
            .ok_or_else(|| CommandError::Refused("text is required".to_owned()))
    };
    let computer = match arguments.action {
        ComputerAction::Click => {
            let (x, y) = point()?;
            Computer::Click { x, y }
        }
        ComputerAction::DoubleClick => {
            let (x, y) = point()?;
            Computer::DoubleClick { x, y }
        }
        ComputerAction::RightClick => {
            let (x, y) = point()?;
            Computer::RightClick { x, y }
        }
        ComputerAction::Move => {
            let (x, y) = point()?;
            Computer::Move { x, y }
        }
        ComputerAction::Drag => {
            let (x, y) = point()?;
            let (Some(start_x), Some(start_y)) = (arguments.start_x, arguments.start_y) else {
                return Err(CommandError::Refused(
                    "start_x and start_y are required".to_owned(),
                ));
            };
            Computer::Drag {
                start_x,
                start_y,
                x,
                y,
            }
        }
        ComputerAction::Type => Computer::Type(typed()?),
        ComputerAction::Key => Computer::Key(typed()?),
        ComputerAction::Scroll => {
            let (x, y) = point()?;
            let direction = arguments
                .direction
                .map(scroll_direction)
                .ok_or_else(|| CommandError::Refused("direction is required".to_owned()))?;
            Computer::Scroll {
                direction,
                x,
                y,
                amount: arguments.scroll_amount,
            }
        }
        ComputerAction::Wait => Computer::Wait {
            ms: arguments
                .ms
                .filter(|ms| (1..=MAX_COMPUTER_WAIT_MS).contains(ms))
                .ok_or_else(|| {
                    CommandError::Refused(format!(
                        "ms from 1 to {MAX_COMPUTER_WAIT_MS} is required"
                    ))
                })?,
        },
    };
    Ok(Action::Computer(computer))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateAgentArguments {
    name: String,
    program: String,
    args: Option<Vec<String>>,
    dir: Option<String>,
    cwd: Option<String>,
    prompt: Option<String>,
    gh_user: Option<String>,
    trust: Option<bool>,
}

fn create_agent(arguments: CreateAgentArguments) -> Result<Action, CommandError> {
    let cwd = match (arguments.dir, arguments.cwd) {
        (Some(_), Some(_)) => {
            return Err(CommandError::Refused(
                "specify either dir or cwd, not both".to_owned(),
            ));
        }
        (dir, cwd) => dir.or(cwd),
    };
    Ok(Action::CreateAgent {
        name: arguments.name,
        program: arguments.program,
        args: arguments.args.unwrap_or_default(),
        cwd,
        parent: None,
        prompt: arguments.prompt,
        gh_user: arguments.gh_user,
        trust: arguments.trust,
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MessageBotArguments {
    target: String,
    text: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct KnowledgeFor {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    path: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct KnowledgeSearch {
    query: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    path: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct KnowledgeGet {
    id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    path: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct KnowledgeSave {
    kind: String,
    id: String,
    description: Option<String>,
    paths: Option<Vec<String>>,
    body: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    path: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ScheduleArgs {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    id: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    prompt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cron: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    every_seconds: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    manual: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    enabled: Option<bool>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct MessageGroupArguments {
    target: String,
    text: String,
}

fn knowledge_action(tool: &str, args: &impl Serialize) -> Result<Action, CommandError> {
    let input =
        serde_json::to_string(args).map_err(|error| CommandError::Refused(error.to_string()))?;
    Ok(Action::ToolCall {
        name: tool.to_owned(),
        input,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn arguments(input: Value) -> Map<String, Value> {
        input.as_object().cloned().unwrap()
    }

    #[test]
    fn browser_act_takes_a_batch_or_a_single_step() {
        let batch = browser_act(arguments(json!({
            "steps": [
                { "action": "fill", "ref": "e2", "value": "a@b.c" },
                { "action": "select", "ref": "e4", "value": "Canada" },
                { "action": "click", "ref": "e6" },
                { "action": "wait", "text": "Saved", "timeout_ms": 2000 },
                { "action": "wait", "ref": "e9" },
                { "action": "scroll", "direction": "down", "amount": 2 },
                { "action": "tab_close" },
            ],
        })))
        .unwrap();
        assert_eq!(
            batch,
            Action::BrowserAct(vec![
                BrowserStep::Fill {
                    element: "e2".to_owned(),
                    value: "a@b.c".to_owned(),
                },
                BrowserStep::Select {
                    element: "e4".to_owned(),
                    value: "Canada".to_owned(),
                },
                BrowserStep::Click {
                    element: "e6".to_owned(),
                },
                BrowserStep::Wait {
                    until: BrowserWait::Text("Saved".to_owned()),
                    timeout_ms: Some(2000),
                },
                BrowserStep::Wait {
                    until: BrowserWait::ElementGone("e9".to_owned()),
                    timeout_ms: None,
                },
                BrowserStep::Scroll {
                    direction: ScrollDirection::Down,
                    amount: Some(2),
                    element: None,
                },
                BrowserStep::TabClose { index: None },
            ])
        );
        assert_eq!(
            browser_act(arguments(json!({ "action": "press", "key": "Enter" }))).unwrap(),
            Action::BrowserAct(vec![BrowserStep::Press {
                key: "Enter".to_owned(),
            }])
        );
    }

    #[test]
    fn browser_act_names_what_a_step_misses() {
        let refused = |input: Value| match browser_act(arguments(input)) {
            Err(CommandError::Refused(reason)) => reason,
            other => panic!("expected a refusal, got {other:?}"),
        };
        assert_eq!(
            refused(json!({ "steps": [{ "action": "back" }, { "action": "fill", "ref": "e2" }] })),
            "step 2: fill needs value"
        );
        assert_eq!(
            refused(json!({ "action": "wait", "text": "a", "ms": 5 })),
            "step 1: wait needs exactly one of text, selector, ref (to go away), idle or ms"
        );
        assert_eq!(
            refused(json!({ "steps": [], "action": "back" })),
            "give steps or the fields of a single step, not both"
        );
        assert!(refused(json!({ "action": "click", "target": "e1" })).contains("unknown field"));
    }

    #[test]
    fn browser_flow_saves_runs_lists_and_deletes_with_params() {
        let saved = browser_flow(arguments(json!({
            "action": "save",
            "name": "search",
            "steps": [{ "action": "fill", "ref": "e2", "value": "{{query}}" }, { "action": "press", "key": "Enter" }],
            "params": { "query": "lamp" },
        })))
        .unwrap();
        assert_eq!(
            saved,
            Action::BrowserFlow(FlowCommand::Save {
                name: "search".to_owned(),
                steps: vec![
                    BrowserStep::Fill {
                        element: "e2".to_owned(),
                        value: "{{query}}".to_owned(),
                    },
                    BrowserStep::Press {
                        key: "Enter".to_owned(),
                    },
                ],
                params: BTreeMap::from([("query".to_owned(), "lamp".to_owned())]),
            })
        );
        assert_eq!(
            browser_flow(arguments(
                json!({ "action": "run", "name": "search", "params": { "query": "desk" } })
            ))
            .unwrap(),
            Action::BrowserFlow(FlowCommand::Run {
                name: "search".to_owned(),
                params: BTreeMap::from([("query".to_owned(), "desk".to_owned())]),
            })
        );
        assert_eq!(
            browser_flow(arguments(json!({ "action": "list" }))).unwrap(),
            Action::BrowserFlow(FlowCommand::List)
        );
        let refused = |input: Value| match browser_flow(arguments(input)) {
            Err(CommandError::Refused(reason)) => reason,
            other => panic!("expected a refusal, got {other:?}"),
        };
        assert_eq!(
            refused(json!({ "action": "delete" })),
            "this action needs name"
        );
        assert_eq!(
            refused(json!({ "action": "save", "name": "x" })),
            "save needs steps"
        );
        assert_eq!(
            refused(json!({ "action": "save", "name": "x", "steps": [{ "action": "click" }] })),
            "step 1: click needs ref, an element ref from browser_snapshot such as e12"
        );
    }

    #[test]
    fn browser_fetch_network_and_page_tools_parse_their_arguments() {
        assert_eq!(
            browser_fetch(arguments(json!({ "url": "https://a.example/api", "headers": { "Accept": "application/json" } }))).unwrap(),
            Action::BrowserFetch(PageRequest {
                method: "GET".to_owned(),
                url: "https://a.example/api".to_owned(),
                headers: vec![("Accept".to_owned(), "application/json".to_owned())],
                body: None,
                timeout_ms: None,
            })
        );
        assert!(
            matches!(browser_fetch(arguments(json!({ "url": "x", "cookies": "a" }))), Err(CommandError::Refused(reason)) if reason.contains("unknown field"))
        );
        assert_eq!(
            page_tools(arguments(json!({}))).unwrap(),
            Action::PageTools(None)
        );
        assert_eq!(
            page_tools(arguments(
                json!({ "name": "search", "input": { "q": "x" } })
            ))
            .unwrap(),
            Action::PageTools(Some(PageToolCall {
                name: "search".to_owned(),
                input: "{\"q\":\"x\"}".to_owned(),
            }))
        );
        assert!(
            matches!(page_tools(arguments(json!({ "input": {} }))), Err(CommandError::Refused(reason)) if reason == "input needs the tool's name")
        );
        let screenshot = tools()
            .into_iter()
            .find(|tool| tool.name == "screenshot")
            .unwrap();
        assert_eq!(
            (screenshot.input_schema)()["properties"]["format"]["enum"],
            json!(["jpeg", "png", "webp"])
        );
    }

    #[test]
    fn computer_keeps_old_arguments_and_adds_drag_double_click_and_wait() {
        let parse = |input: Value| computer(serde_json::from_value(input).unwrap());
        assert_eq!(
            parse(json!({ "action": "scroll", "x": 1, "y": 2, "direction": "up" })).unwrap(),
            Action::Computer(Computer::Scroll {
                direction: ScrollDirection::Up,
                x: 1,
                y: 2,
                amount: None,
            })
        );
        assert_eq!(
            parse(json!({ "action": "scroll", "x": 1, "y": 2, "direction": "down", "scroll_amount": 9 }))
                .unwrap(),
            Action::Computer(Computer::Scroll {
                direction: ScrollDirection::Down,
                x: 1,
                y: 2,
                amount: Some(9),
            })
        );
        assert_eq!(
            parse(json!({ "action": "drag", "start_x": 1, "start_y": 2, "x": 3, "y": 4 })).unwrap(),
            Action::Computer(Computer::Drag {
                start_x: 1,
                start_y: 2,
                x: 3,
                y: 4,
            })
        );
        assert_eq!(
            parse(json!({ "action": "double_click", "x": 5, "y": 6 })).unwrap(),
            Action::Computer(Computer::DoubleClick { x: 5, y: 6 })
        );
        assert_eq!(
            parse(json!({ "action": "right_click", "x": 5, "y": 6 })).unwrap(),
            Action::Computer(Computer::RightClick { x: 5, y: 6 })
        );
        assert_eq!(
            parse(json!({ "action": "wait", "ms": 250 })).unwrap(),
            Action::Computer(Computer::Wait { ms: 250 })
        );
        assert!(parse(json!({ "action": "wait", "ms": 60000 })).is_err());
        assert!(parse(json!({ "action": "drag", "x": 3, "y": 4 })).is_err());
    }

    #[test]
    fn render_ui_parses_the_generative_ui_kinds_with_their_defaults() {
        let parse = |input: Value| {
            let Action::RenderUi(component) =
                render_ui(serde_json::from_value(input).unwrap()).unwrap()
            else {
                panic!("expected render_ui");
            };
            component
        };
        let UiComponent::PlacesMap { places, .. } = parse(json!({
            "kind": "places_map",
            "places": [{ "name": "Cafe", "lat": 59.9, "lng": 10.7, "photo": "/tmp/cafe.jpg" }],
        })) else {
            panic!("expected a map");
        };
        assert_eq!(
            places[0].photo,
            Some(MediaSource::Path("/tmp/cafe.jpg".to_owned()))
        );
        assert_eq!(places[0].lat, UiNumber(59.9));

        let UiComponent::Questionnaire { questions, .. } = parse(json!({
            "kind": "questionnaire",
            "questions": [{ "question": "Which?", "options": [{ "label": "API" }], "other": true }],
        })) else {
            panic!("expected a questionnaire");
        };
        assert_eq!(questions[0].id, "q1");
        assert_eq!(questions[0].select, UiSelect::Single);
        assert_eq!(questions[0].options[0].value, "API");
        assert!(questions[0].other);

        let UiComponent::Weather { forecast } = parse(json!({
            "kind": "weather",
            "forecast": {
                "sky": "rain", "place": "Oslo", "time": "Mon 9:00", "temperature": 3.5,
                "summary": "Drizzle", "high": 5, "low": 1,
                "days": [{ "day": "Mon", "condition": "partly-cloudy", "high": 5, "low": 1 }],
                "hours": [{ "hour": 0, "temperature": 2 }, { "hour": 24, "temperature": 3 }],
            },
        })) else {
            panic!("expected weather");
        };
        assert_eq!(forecast.sky, UiSky::Rain);
        assert_eq!(forecast.days[0].name, "Mon");
        assert_eq!(forecast.days[0].condition, UiWeatherCondition::PartlyCloudy);

        assert_eq!(
            parse(json!({
                "kind": "chart", "chart": "ranked", "labels": ["a", "b"],
                "series": [{ "label": "Hits", "values": [3, 1.5] }],
            })),
            UiComponent::Chart {
                chart: UiChartKind::Ranked,
                title: None,
                labels: vec!["a".to_owned(), "b".to_owned()],
                series: vec![UiSeries {
                    label: "Hits".to_owned(),
                    values: vec![UiNumber(3.0), UiNumber(1.5)],
                }],
            }
        );
        assert_eq!(
            parse(
                json!({ "kind": "custom", "component": "deploy-status", "data": { "service": "api" } })
            ),
            UiComponent::Custom {
                slug: "deploy-status".to_owned(),
                name: String::new(),
                format: 0,
                template: String::new(),
                data: r#"{"service":"api"}"#.to_owned(),
            }
        );
        assert_eq!(
            parse(json!({ "kind": "widget", "slug": "pickleball", "size": "small" })),
            UiComponent::Widget {
                slug: "pickleball".to_owned(),
                title: String::new(),
                size: Some(WidgetSize::Small),
            }
        );
        assert_eq!(
            parse(json!({
                "kind": "ui_options", "title": "Sidebar",
                "options": [
                    { "id": "a", "title": "Compact", "html": "<div class=\"flex\">A</div>", "height": 240 },
                    { "id": "b", "title": "Photo", "description": "Moodboard", "image": { "src": "/tmp/b.png" } },
                ],
            })),
            UiComponent::UiOptions {
                title: Some("Sidebar".to_owned()),
                prompt: None,
                options: vec![
                    UiDesignOption {
                        id: "a".to_owned(),
                        title: "Compact".to_owned(),
                        description: None,
                        preview: UiOptionPreview::Html {
                            html: r#"<div class="flex">A</div>"#.to_owned(),
                            height: Some(240),
                        },
                    },
                    UiDesignOption {
                        id: "b".to_owned(),
                        title: "Photo".to_owned(),
                        description: Some("Moodboard".to_owned()),
                        preview: UiOptionPreview::Image {
                            media: UiMedia {
                                kind: MediaKind::Image,
                                source: MediaSource::Path("/tmp/b.png".to_owned()),
                                alt: String::new(),
                                title: None,
                                caption: None,
                            },
                        },
                    },
                ],
            }
        );
        for broken in [
            json!({ "id": "a", "title": "Both", "html": "<p>a</p>", "image": { "src": "/tmp/a.png" } }),
            json!({ "id": "a", "title": "Neither" }),
            json!({ "id": "a", "title": "Sized image", "height": 200, "image": { "src": "/tmp/a.png" } }),
        ] {
            let input = json!({ "kind": "ui_options", "options": [broken, { "id": "b", "title": "B", "html": "<p>b</p>" }] });
            assert!(render_ui(serde_json::from_value(input).unwrap()).is_err());
        }
        assert_eq!(
            parse(json!({ "kind": "progress", "steps": ["Build", "Ship"] })),
            UiComponent::Progress {
                title: None,
                steps: vec!["Build".to_owned(), "Ship".to_owned()],
                completed: 0,
            }
        );
    }
}
