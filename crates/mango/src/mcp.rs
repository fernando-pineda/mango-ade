mod bot_tools;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod computer;
mod tools;

use std::collections::HashMap;
use std::io;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::mpsc::{self, UnboundedSender};
use tokio::task::{AbortHandle, JoinSet};

use crate::command::CommandError;

const PROTOCOL_VERSIONS: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const PARSE_ERROR: i32 = -32700;
const INVALID_REQUEST: i32 = -32600;
const METHOD_NOT_FOUND: i32 = -32601;
const INVALID_PARAMS: i32 = -32602;

#[derive(Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(untagged)]
enum Id {
    Number(i64),
    Text(String),
}

#[derive(Deserialize)]
struct Message {
    id: Option<Id>,
    method: String,
    #[serde(default)]
    params: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InitializeParams {
    protocol_version: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CancelledParams {
    request_id: Id,
}

#[derive(Deserialize)]
struct CallParams {
    name: String,
    #[serde(default)]
    arguments: Map<String, Value>,
}

struct Server {
    table: fn() -> Vec<tools::Tool>,
    replies: UnboundedSender<Value>,
    calls: JoinSet<Id>,
    running: HashMap<Id, AbortHandle>,
}

pub async fn run() -> Result<(), CommandError> {
    serve(tools::tools).await
}

pub fn bot_tool_names() -> Vec<String> {
    bot_tools::tools()
        .into_iter()
        .map(|tool| tool.name.to_owned())
        .collect()
}

pub async fn run_bot_tools() -> Result<(), CommandError> {
    serve(bot_tools::tools).await
}

async fn serve(table: fn() -> Vec<tools::Tool>) -> Result<(), CommandError> {
    let (replies, outgoing) = mpsc::unbounded_channel();
    let writer = tokio::spawn(write_replies(outgoing));
    let mut server = Server {
        table,
        replies,
        calls: JoinSet::new(),
        running: HashMap::new(),
    };
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    while let Some(line) = lines.next_line().await.map_err(|source| CommandError::Io {
        action: "read stdin",
        source,
    })? {
        server.forget_finished();
        if !line.trim().is_empty() {
            server.handle(&line);
        }
    }
    server.calls.shutdown().await;
    drop(server);
    writer
        .await
        .map_err(|error| CommandError::Io {
            action: "write stdout",
            source: io::Error::other(error),
        })?
        .map_err(|source| CommandError::Io {
            action: "write stdout",
            source,
        })
}

async fn write_replies(mut outgoing: mpsc::UnboundedReceiver<Value>) -> io::Result<()> {
    let mut stdout = tokio::io::stdout();
    while let Some(reply) = outgoing.recv().await {
        let mut line = reply.to_string();
        line.push('\n');
        stdout.write_all(line.as_bytes()).await?;
        stdout.flush().await?;
    }
    Ok(())
}

impl Server {
    fn forget_finished(&mut self) {
        while let Some(finished) = self.calls.try_join_next() {
            match finished {
                Ok(id) => {
                    self.running.remove(&id);
                }
                Err(error) if error.is_cancelled() => {}
                Err(error) => std::panic::resume_unwind(error.into_panic()),
            }
        }
    }

    fn handle(&mut self, line: &str) {
        let value: Value = match serde_json::from_str(line) {
            Ok(value) => value,
            Err(error) => return self.fail(None, PARSE_ERROR, error.to_string()),
        };
        let message: Message = match serde_json::from_value(value) {
            Ok(message) => message,
            Err(error) => return self.fail(None, INVALID_REQUEST, error.to_string()),
        };
        let Some(id) = message.id else {
            if message.method == "notifications/cancelled" {
                self.cancel(message.params);
            }
            return;
        };
        match message.method.as_str() {
            "initialize" => self.initialize(id, message.params),
            "ping" => self.reply(id, json!({})),
            "tools/list" => self.reply(id, json!({ "tools": tools::list(self.table) })),
            "tools/call" => self.call(id, message.params),
            method => self.fail(
                Some(id),
                METHOD_NOT_FOUND,
                format!("Method not found: {method}"),
            ),
        }
    }

    fn initialize(&self, id: Id, params: Value) {
        let requested = match serde_json::from_value::<InitializeParams>(params) {
            Ok(params) => params.protocol_version,
            Err(error) => return self.fail(Some(id), INVALID_PARAMS, error.to_string()),
        };
        let version = PROTOCOL_VERSIONS
            .into_iter()
            .find(|version| *version == requested)
            .unwrap_or(PROTOCOL_VERSIONS[0]);
        self.reply(
            id,
            json!({
                "protocolVersion": version,
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "mango", "version": env!("CARGO_PKG_VERSION") },
            }),
        );
    }

    fn call(&mut self, id: Id, params: Value) {
        let params = match serde_json::from_value::<CallParams>(params) {
            Ok(params) => params,
            Err(error) => return self.fail(Some(id), INVALID_PARAMS, error.to_string()),
        };
        let Some(tool) = tools::find(self.table, &params.name) else {
            return self.fail(
                Some(id),
                INVALID_PARAMS,
                format!("Unknown tool: {}", params.name),
            );
        };
        let replies = self.replies.clone();
        let call_id = id.clone();
        let handle = self.calls.spawn(async move {
            let result = (tool.call)(params.arguments).await;
            send(
                &replies,
                json!({ "jsonrpc": "2.0", "id": call_id, "result": result }),
            );
            call_id
        });
        self.running.insert(id, handle);
    }

    fn cancel(&mut self, params: Value) {
        if let Ok(params) = serde_json::from_value::<CancelledParams>(params)
            && let Some(handle) = self.running.remove(&params.request_id)
        {
            handle.abort();
        }
    }

    fn reply(&self, id: Id, result: Value) {
        send(
            &self.replies,
            json!({ "jsonrpc": "2.0", "id": id, "result": result }),
        );
    }

    fn fail(&self, id: Option<Id>, code: i32, message: String) {
        send(
            &self.replies,
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": code, "message": message },
            }),
        );
    }
}

fn send(replies: &UnboundedSender<Value>, reply: Value) {
    if replies.send(reply).is_err() {
        eprintln!("mango: the MCP reply writer stopped; dropping a reply");
    }
}
