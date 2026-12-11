use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::process::Stdio;

use mango_protocol::session::SessionId;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::command::CommandError;
use crate::layout::{self, Direction};
use crate::status::{self, State};
use crate::{inbox, read, secret, send, session};

pub type CallFuture = Pin<Box<dyn Future<Output = CallResult> + Send>>;

pub struct Tool {
    pub name: &'static str,
    pub description: &'static str,
    pub input_schema: fn() -> Value,
    pub annotations: Annotations,
    pub call: fn(Map<String, Value>) -> CallFuture,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Annotations {
    pub read_only_hint: bool,
    pub destructive_hint: bool,
    pub idempotent_hint: bool,
    pub open_world_hint: bool,
}

pub const READS: Annotations = Annotations {
    read_only_hint: true,
    destructive_hint: false,
    idempotent_hint: true,
    open_world_hint: false,
};
pub const WRITES: Annotations = Annotations {
    read_only_hint: false,
    destructive_hint: false,
    idempotent_hint: false,
    open_world_hint: false,
};

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Content {
    Text {
        text: String,
    },
    Image {
        data: String,
        #[serde(rename = "mimeType")]
        mime_type: &'static str,
    },
}

#[derive(Serialize)]
pub struct CallResult {
    content: Vec<Content>,
    #[serde(rename = "isError")]
    is_error: bool,
}

pub fn list(table: fn() -> Vec<Tool>) -> Vec<Value> {
    table()
        .iter()
        .map(|tool| {
            json!({
                "name": tool.name,
                "description": tool.description,
                "inputSchema": (tool.input_schema)(),
                "annotations": tool.annotations,
            })
        })
        .collect()
}

pub fn find(table: fn() -> Vec<Tool>, name: &str) -> Option<Tool> {
    table().into_iter().find(|tool| tool.name == name)
}

pub async fn respond<A, F>(arguments: Map<String, Value>, run: impl FnOnce(A) -> F) -> CallResult
where
    A: DeserializeOwned,
    F: Future<Output = Result<Vec<Content>, CommandError>>,
{
    let arguments = match serde_json::from_value::<A>(Value::Object(arguments)) {
        Ok(arguments) => arguments,
        Err(error) => return failure(format!("invalid arguments: {error}")),
    };
    match run(arguments).await {
        Ok(content) => CallResult {
            content,
            is_error: false,
        },
        Err(error) => failure(error.to_string()),
    }
}

fn failure(text: String) -> CallResult {
    CallResult {
        content: vec![Content::Text { text }],
        is_error: true,
    }
}

pub fn text(text: impl Into<String>) -> Vec<Content> {
    vec![Content::Text { text: text.into() }]
}

fn json_text(value: &impl Serialize) -> Result<Vec<Content>, CommandError> {
    Ok(text(serde_json::to_string(value)?))
}

pub fn tools() -> Vec<Tool> {
    let mut tools = vec![
        Tool {
            name: "session_new",
            description: "Start a terminal session running a command. Inside a session the new session is your child unless parent names another one. Returns the new session.",
            input_schema: || {
                object(
                    json!({
                        "name": { "type": "string", "maxLength": 128, "description": "Name shown in the sidebar." },
                        "command": { "type": "array", "items": { "type": "string" }, "minItems": 1, "description": "Program and its arguments." },
                        "cwd": { "type": "string", "description": "Working directory; defaults to the server's directory." },
                        "parent": { "type": "integer", "minimum": 0, "description": "Parent session id; defaults to your own session." },
                    }),
                    &["name", "command"],
                )
            },
            annotations: WRITES,
            call: |arguments| Box::pin(respond(arguments, session_new)),
        },
        Tool {
            name: "session_list",
            description: "List every session with its id, parent, name, directory, command and state.",
            input_schema: || object(json!({}), &[]),
            annotations: READS,
            call: |arguments| Box::pin(respond(arguments, session_list)),
        },
        Tool {
            name: "session_close",
            description: "Close a session; with tree, also every session below it. Returns the closed session ids.",
            input_schema: || {
                object(
                    json!({
                        "session": { "type": "integer", "minimum": 0 },
                        "tree": { "type": "boolean", "default": false },
                    }),
                    &["session"],
                )
            },
            annotations: Annotations {
                destructive_hint: true,
                idempotent_hint: true,
                ..WRITES
            },
            call: |arguments| Box::pin(respond(arguments, session_close)),
        },
        Tool {
            name: "session_rename",
            description: "Rename a session; the name is trimmed and needs visible text, at most 128 characters and no control characters.",
            input_schema: || {
                object(
                    json!({
                        "session": { "type": "integer", "minimum": 0 },
                        "name": { "type": "string", "maxLength": 128, "description": "Name shown in the sidebar." },
                    }),
                    &["session", "name"],
                )
            },
            annotations: Annotations {
                idempotent_hint: true,
                ..WRITES
            },
            call: |arguments| Box::pin(respond(arguments, session_rename)),
        },
        Tool {
            name: "status",
            description: "Report your state to the owner: working when you start, waiting when you need input, done with a short result when you finish.",
            input_schema: || {
                object(
                    json!({
                        "state": { "type": "string", "enum": ["working", "waiting", "done"] },
                        "text": { "type": "string" },
                    }),
                    &["state"],
                )
            },
            annotations: Annotations {
                idempotent_hint: true,
                ..WRITES
            },
            call: |arguments| Box::pin(respond(arguments, report_status)),
        },
        Tool {
            name: "send",
            description: "Store a message in a session's inbox; with tree, in the inbox of the session and every session below it. Returns the message ids.",
            input_schema: || {
                object(
                    json!({
                        "session": { "type": "integer", "minimum": 0 },
                        "text": { "type": "string" },
                        "tree": { "type": "boolean", "default": false },
                    }),
                    &["session", "text"],
                )
            },
            annotations: WRITES,
            call: |arguments| Box::pin(respond(arguments, send_message)),
        },
        Tool {
            name: "inbox",
            description: "Return your unread messages once and mark them read; wait blocks until one arrives. last returns your last n sent or received messages without marking anything.",
            input_schema: || {
                object(
                    json!({
                        "wait": { "type": "boolean", "default": false },
                        "last": { "type": "integer", "minimum": 1 },
                    }),
                    &[],
                )
            },
            annotations: WRITES,
            call: |arguments| Box::pin(respond(arguments, read_inbox)),
        },
        Tool {
            name: "read",
            description: "Return the last lines of a session's terminal.",
            input_schema: || {
                object(
                    json!({
                        "session": { "type": "integer", "minimum": 0 },
                        "last": { "type": "integer", "minimum": 1 },
                    }),
                    &["session", "last"],
                )
            },
            annotations: READS,
            call: |arguments| Box::pin(respond(arguments, read_terminal)),
        },
        Tool {
            name: "layout_split",
            description: "Ask the desktop app to open a session next to your own pane, to the right or below. Does nothing when your pane is not on screen.",
            input_schema: || {
                object(
                    json!({
                        "session": { "type": "integer", "minimum": 0 },
                        "direction": { "type": "string", "enum": ["right", "down"] },
                    }),
                    &["session", "direction"],
                )
            },
            annotations: WRITES,
            call: |arguments| Box::pin(respond(arguments, split_layout)),
        },
        Tool {
            name: "secret_list",
            description: "List vault entries (name, user, note). Passwords are never returned.",
            input_schema: || object(json!({}), &[]),
            annotations: READS,
            call: |arguments| Box::pin(respond(arguments, secret_list)),
        },
        Tool {
            name: "secret_fill",
            description: "Type a vault entry's user, Tab and password into your display where the focused field is. Does not press Enter and never returns the value.",
            input_schema: || object(json!({ "name": { "type": "string" } }), &["name"]),
            annotations: WRITES,
            call: |arguments| Box::pin(respond(arguments, secret_fill)),
        },
        Tool {
            name: "secret_run",
            description: "Run a command with vault passwords in environment variables and return its exit code and output. Every password is replaced by [secret] in the output.",
            input_schema: || {
                object(
                    json!({
                        "env": { "type": "array", "items": { "type": "string", "pattern": "^[^=]+=.+$" }, "minItems": 1, "description": "VAR=<entry name> bindings." },
                        "command": { "type": "array", "items": { "type": "string" }, "minItems": 1, "description": "Program and its arguments." },
                    }),
                    &["env", "command"],
                )
            },
            annotations: Annotations {
                destructive_hint: true,
                open_world_hint: true,
                ..WRITES
            },
            call: |arguments| Box::pin(respond(arguments, secret_run)),
        },
    ];
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    tools.extend(super::computer::tools());
    tools.extend(super::design_tools::tools());
    tools
}

pub fn object(properties: Value, required: &[&str]) -> Value {
    json!({
        "type": "object",
        "properties": properties,
        "required": required,
        "additionalProperties": false,
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NoArguments {}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SessionNew {
    name: String,
    command: Vec<String>,
    cwd: Option<PathBuf>,
    parent: Option<SessionId>,
}

async fn session_new(arguments: SessionNew) -> Result<Vec<Content>, CommandError> {
    json_text(
        &session::create(
            arguments.parent,
            arguments.name,
            arguments.cwd,
            arguments.command,
        )
        .await?,
    )
}

async fn session_list(_: NoArguments) -> Result<Vec<Content>, CommandError> {
    json_text(&session::list().await?)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SessionClose {
    session: SessionId,
    #[serde(default)]
    tree: bool,
}

async fn session_close(arguments: SessionClose) -> Result<Vec<Content>, CommandError> {
    json_text(&session::close(arguments.session, arguments.tree).await?)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SessionRename {
    session: SessionId,
    name: String,
}

async fn session_rename(arguments: SessionRename) -> Result<Vec<Content>, CommandError> {
    session::rename(arguments.session, arguments.name).await?;
    Ok(text("renamed"))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Status {
    state: State,
    text: Option<String>,
}

async fn report_status(arguments: Status) -> Result<Vec<Content>, CommandError> {
    status::report(arguments.state, arguments.text).await?;
    Ok(text("reported"))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SendMessage {
    session: SessionId,
    text: String,
    #[serde(default)]
    tree: bool,
}

async fn send_message(arguments: SendMessage) -> Result<Vec<Content>, CommandError> {
    json_text(&send::send(arguments.session, arguments.tree, arguments.text).await?)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Inbox {
    #[serde(default)]
    wait: bool,
    last: Option<u32>,
}

async fn read_inbox(arguments: Inbox) -> Result<Vec<Content>, CommandError> {
    if arguments.wait && arguments.last.is_some() {
        return Err(CommandError::Refused(
            "wait and last cannot be used together".to_owned(),
        ));
    }
    let (_, messages) = inbox::messages(arguments.last, arguments.wait).await?;
    json_text(&messages)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Read {
    session: SessionId,
    last: u32,
}

async fn read_terminal(arguments: Read) -> Result<Vec<Content>, CommandError> {
    Ok(text(read::read(arguments.session, arguments.last).await?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LayoutSplit {
    session: SessionId,
    direction: Direction,
}

async fn split_layout(arguments: LayoutSplit) -> Result<Vec<Content>, CommandError> {
    layout::split(arguments.session, arguments.direction).await?;
    Ok(text("requested"))
}

async fn secret_list(_: NoArguments) -> Result<Vec<Content>, CommandError> {
    json_text(&secret::list().await?)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SecretFill {
    name: String,
}

async fn secret_fill(arguments: SecretFill) -> Result<Vec<Content>, CommandError> {
    secret::fill(arguments.name).await?;
    Ok(text("filled"))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SecretRun {
    env: Vec<String>,
    command: Vec<String>,
}

#[derive(Serialize)]
struct RunOutput {
    exit_code: Option<i32>,
    stdout: String,
    stderr: String,
}

async fn secret_run(arguments: SecretRun) -> Result<Vec<Content>, CommandError> {
    let bindings = arguments
        .env
        .iter()
        .map(|binding| secret::parse_binding(binding))
        .collect::<Result<Vec<_>, _>>()
        .map_err(CommandError::Refused)?;
    let Some((program, args)) = arguments.command.split_first() else {
        return Err(CommandError::Refused("the command is empty".to_owned()));
    };
    let variables = secret::reveal_all(bindings).await?;
    let output = tokio::process::Command::new(program)
        .args(args)
        .envs(
            variables
                .iter()
                .map(|(variable, password)| (variable, password.expose())),
        )
        .stdin(Stdio::null())
        .kill_on_drop(true)
        .output()
        .await
        .map_err(|source| CommandError::Exec {
            program: program.clone(),
            source,
        })?;
    let mut passwords: Vec<&str> = variables
        .iter()
        .map(|(_, password)| password.expose())
        .filter(|password| !password.is_empty())
        .collect();
    passwords.sort_by_key(|password| std::cmp::Reverse(password.len()));
    let redact = |bytes: &[u8]| {
        passwords.iter().fold(
            String::from_utf8_lossy(bytes).into_owned(),
            |output, password| output.replace(password, "[secret]"),
        )
    };
    json_text(&RunOutput {
        exit_code: output.status.code(),
        stdout: redact(&output.stdout),
        stderr: redact(&output.stderr),
    })
}
