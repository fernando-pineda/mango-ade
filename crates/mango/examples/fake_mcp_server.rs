use std::io::{BufRead, Write};

use serde_json::{Value, json};

fn send(message: &Value) {
    let mut stdout = std::io::stdout().lock();
    writeln!(stdout, "{message}").unwrap();
    stdout.flush().unwrap();
}

fn tools() -> Value {
    json!([
        {
            "name": "echo",
            "description": "Echo the text back.",
            "inputSchema": { "type": "object", "properties": { "text": { "type": "string" } }, "required": ["text"] },
        },
        {
            "name": "fail",
            "description": "Always fails.",
            "inputSchema": { "type": "object", "properties": {} },
        },
    ])
}

fn call(params: &Value) -> Value {
    let token = std::env::var("FAKE_MCP_TOKEN").is_ok_and(|token| !token.is_empty());
    match params["name"].as_str() {
        Some("echo") => json!({
            "content": [
                { "type": "text", "text": format!("echo: {}", params["arguments"]["text"].as_str().unwrap_or_default()) },
                { "type": "text", "text": format!("token {}", if token { "present" } else { "missing" }) },
            ],
        }),
        Some("fail") => json!({ "isError": true, "content": [{ "type": "text", "text": "boom" }] }),
        _ => json!({ "isError": true, "content": [{ "type": "text", "text": "unknown tool" }] }),
    }
}

fn main() {
    for line in std::io::stdin().lock().lines() {
        let Ok(message) = serde_json::from_str::<Value>(&line.unwrap()) else {
            continue;
        };
        let Some(id) = message.get("id").cloned() else {
            continue;
        };
        let method = message["method"].as_str().unwrap_or_default();
        let result = match method {
            "initialize" => json!({
                "protocolVersion": message["params"]["protocolVersion"],
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "fake-mcp", "version": "0" },
            }),
            "tools/list" => json!({ "tools": tools() }),
            "tools/call" => {
                println!("not json");
                send(
                    &json!({ "jsonrpc": "2.0", "method": "notifications/progress", "params": {} }),
                );
                send(&json!({ "jsonrpc": "2.0", "id": "server-1", "method": "roots/list" }));
                call(&message["params"])
            }
            _ => {
                send(
                    &json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": "unknown method" } }),
                );
                continue;
            }
        };
        send(&json!({ "jsonrpc": "2.0", "id": id, "result": result }));
    }
}
