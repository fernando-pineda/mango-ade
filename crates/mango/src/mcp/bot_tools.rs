use std::env;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use mango_protocol::bots::{
    Action, Bots, BotsError, BotsRequest, BotsResponse, Computer, Key, MAX_SENT_KEYS, MediaKind,
    MediaSource, Metric, Outcome, ScrollDirection, Tone, UiComponent, UiMedia, present,
};
use mango_protocol::session::SessionId;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use super::tools::{Annotations, CallFuture, Content, READS, Tool, WRITES, object, respond, text};
use crate::command::{CommandError, connect};

const KEY_VARIABLE: &str = "MANGO_BOT_KEY";
const DEFAULT_WAIT_SECONDS: u32 = 120;
const DEFAULT_READ_LINES: u32 = 60;

pub fn tools() -> Vec<Tool> {
    vec![
        Tool {
            name: "agents",
            description: "List your workers: the terminal sessions you created, with id, name, program, directory and reported status.",
            input_schema: || object(json!({}), &[]),
            annotations: READS,
            call: |arguments| act_with(arguments, |_: NoArguments| Ok(Action::Agents)),
        },
        Tool {
            name: "create_agent",
            description: "Launch a new worker directly under you: a terminal session you own, running the coding agent program you choose in a project directory, and return its session id. Workers cannot start sessions of their own. When prompt is provided, it also sends the initial task; the worker reports back via `mango report`. Each bot has a limit of live workers.",
            input_schema: || {
                object(
                    json!({
                        "name": { "type": "string", "minLength": 1, "maxLength": 128, "description": "Display name for the worker: the task in a few words, in the language the owner delegates in." },
                        "program": { "type": "string", "minLength": 1, "description": "Program or executable name to launch in the session." },
                        "args": { "type": "array", "items": { "type": "string" }, "description": "Optional extra CLI arguments passed to the program." },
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
            description: "Delegate a task or prompt to one of your workers' terminals and press Enter. Returns immediately without blocking so you stay free; the worker is instructed to report critical outcomes (failures, opened PR, blockers) back via `mango report`.",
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
            description: "Describe the interactive prompt (workspace trust, permission or login) blocking one of your workers, as JSON: the harness, the prompt kind, its options with the selected one, and the screen excerpt.",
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
            description: "Press keys in one of your workers' terminals to answer an interactive prompt or pick a menu option, for example down then enter to choose the second option. Read the prompt with agent_prompt first. When the screen shows a workspace trust, permission or login prompt, you may answer it, and sending stops at the key that answers it or as soon as the prompt changes, so one call answers at most one prompt. Returns JSON with the keys sent and the prompt still showing.",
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
            description: "Show the owner a composable UI component in the chat, rendered with the app's design system: image (a screenshot or evidence picture), carousel (several images or videos), video, metrics (a row of stat cards), table or callout (a status notice). Media src is an absolute local file path on this machine or an http(s) URL; local files are copied into the chat so the owner sees them on every device. Use it instead of pasting file paths whenever you present visual evidence or structured results.",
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
                object(
                    json!({
                        "kind": { "type": "string", "enum": ["image", "carousel", "video", "metrics", "table", "callout"] },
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
                    }),
                    &["kind"],
                )
            },
            annotations: WRITES,
            call: |arguments| act_with(arguments, render_ui),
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
            name: "screenshot",
            description: "Return a PNG of your own display.",
            input_schema: || object(json!({}), &[]),
            annotations: READS,
            call: |arguments| act_with(arguments, |_: NoArguments| Ok(Action::Screenshot)),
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
            description: "Act on your own display: click or move at x,y (pixels from the top-left of the screenshot), type text, press a key combination such as ctrl+l or Return, or scroll at x,y.",
            input_schema: || {
                object(
                    json!({
                        "action": { "type": "string", "enum": ["click", "move", "type", "key", "scroll"] },
                        "x": { "type": "integer", "minimum": 0 },
                        "y": { "type": "integer", "minimum": 0 },
                        "text": { "type": "string", "description": "Text for type, combination for key." },
                        "direction": { "type": "string", "enum": ["up", "down", "left", "right"] },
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
            description: "List all bots across this machine and connected peer machines, including place:id, name, provider, and status.",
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
        Tool {
            name: "task_list",
            description: "List your tasks on the owner's Kanban board (title, description, status, priority, assigned worker, timestamps) as JSON, optionally only one status.",
            input_schema: || {
                object(
                    json!({
                        "status": { "type": "string", "enum": ["backlog", "in_progress", "review", "done"] },
                    }),
                    &[],
                )
            },
            annotations: READS,
            call: |arguments| {
                act_with(arguments, |args: TaskArgs| {
                    knowledge_action("task_list", &args)
                })
            },
        },
        Tool {
            name: "task_create",
            description: "Add a task to the owner's Kanban board, owned by you. Set worker_session_id when you delegate it to one of your workers so the owner can jump to that worker's terminal.",
            input_schema: || {
                object(
                    json!({
                        "title": { "type": "string", "minLength": 1, "maxLength": 256, "description": "Short task title shown on the owner's board." },
                        "description": { "type": "string", "maxLength": 4096, "description": "Optional details shown on the task card." },
                        "status": { "type": "string", "enum": ["backlog", "in_progress", "review", "done"], "description": "Board column; defaults to backlog." },
                        "priority": { "type": "string", "enum": ["low", "medium", "high"], "description": "Defaults to medium." },
                        "worker_session_id": { "type": "integer", "minimum": 0, "description": "Session id of the worker you delegated the task to (one of yours, from agents)." },
                        "worker_name": { "type": "string", "minLength": 1, "maxLength": 128, "description": "Name shown for the worker; defaults to its session name." },
                        "position": { "type": "integer", "minimum": 0, "description": "0-based place in the column, counting every task on the board in that column; 0 is the top." },
                    }),
                    &["title"],
                )
            },
            annotations: WRITES,
            call: |arguments| {
                act_with(arguments, |args: TaskArgs| {
                    knowledge_action("task_create", &args)
                })
            },
        },
        Tool {
            name: "task_update",
            description: "Change one of your board tasks; omitted fields keep their value. Move it across columns with status, reorder it with position, and assign or unassign its worker.",
            input_schema: || {
                object(
                    json!({
                        "id": { "type": "integer", "minimum": 1, "description": "Task id from task_list." },
                        "title": { "type": "string", "minLength": 1, "maxLength": 256, "description": "Short task title shown on the owner's board." },
                        "description": { "type": "string", "maxLength": 4096, "description": "Optional details shown on the task card." },
                        "status": { "type": "string", "enum": ["backlog", "in_progress", "review", "done"], "description": "Board column." },
                        "priority": { "type": "string", "enum": ["low", "medium", "high"] },
                        "worker_session_id": { "type": ["integer", "null"], "minimum": 0, "description": "Session id of the worker you delegated the task to (one of yours, from agents); null unassigns it." },
                        "worker_name": { "type": "string", "minLength": 1, "maxLength": 128, "description": "Name shown for the worker; defaults to its session name." },
                        "position": { "type": "integer", "minimum": 0, "description": "0-based place in the column, counting every task on the board in that column; 0 is the top." },
                    }),
                    &["id"],
                )
            },
            annotations: WRITES,
            call: |arguments| {
                act_with(arguments, |args: TaskArgs| {
                    knowledge_action("task_update", &args)
                })
            },
        },
        Tool {
            name: "task_delete",
            description: "Delete one of your tasks from the owner's board.",
            input_schema: || {
                object(
                    json!({
                        "id": { "type": "integer", "minimum": 1, "description": "Task id from task_list." },
                    }),
                    &["id"],
                )
            },
            annotations: WRITES,
            call: |arguments| {
                act_with(arguments, |args: TaskArgs| {
                    knowledge_action("task_delete", &args)
                })
            },
        },
    ]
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
    }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Remember {
    text: String,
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
#[serde(rename_all = "lowercase")]
enum ComputerAction {
    Click,
    Move,
    Type,
    Key,
    Scroll,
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
    text: Option<String>,
    direction: Option<Direction>,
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
        ComputerAction::Move => {
            let (x, y) = point()?;
            Computer::Move { x, y }
        }
        ComputerAction::Type => Computer::Type(typed()?),
        ComputerAction::Key => Computer::Key(typed()?),
        ComputerAction::Scroll => {
            let (x, y) = point()?;
            let direction = match arguments.direction {
                Some(Direction::Up) => ScrollDirection::Up,
                Some(Direction::Down) => ScrollDirection::Down,
                Some(Direction::Left) => ScrollDirection::Left,
                Some(Direction::Right) => ScrollDirection::Right,
                None => return Err(CommandError::Refused("direction is required".to_owned())),
            };
            Computer::Scroll { direction, x, y }
        }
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
struct TaskArgs {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    id: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    priority: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    worker_session_id: Option<Option<u64>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    worker_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    position: Option<u32>,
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

    #[test]
    fn task_args_keep_an_explicit_null_worker_apart_from_an_omitted_one() {
        let forward = |input: Value| {
            let args: TaskArgs = serde_json::from_value(input).unwrap();
            match knowledge_action("task_update", &args).unwrap() {
                Action::ToolCall { input, .. } => serde_json::from_str::<Value>(&input).unwrap(),
                other => panic!("expected a tool call, got {other:?}"),
            }
        };
        assert_eq!(
            forward(json!({ "id": 3, "worker_session_id": null })),
            json!({ "id": 3, "worker_session_id": null })
        );
        assert_eq!(forward(json!({ "id": 3 })), json!({ "id": 3 }));
        assert_eq!(
            forward(json!({ "id": 3, "worker_session_id": 8, "position": 0 })),
            json!({ "id": 3, "worker_session_id": 8, "position": 0 })
        );
    }
}
