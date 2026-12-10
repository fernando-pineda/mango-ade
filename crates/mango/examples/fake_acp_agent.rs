use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::mpsc;

use mango_protocol::bots::{Bots, BotsRequest};
use serde_json::{Value, json};

const SIGNED_IN_FILE: &str = "FAKE_ACP_SIGNED_IN";

fn signed_out() -> bool {
    std::env::var_os(SIGNED_IN_FILE).is_some_and(|file| !Path::new(&file).exists())
}

struct Tools {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: u64,
}

impl Tools {
    fn start(server: &Value) -> Self {
        Self::start_with(server, None)
    }

    fn start_with(server: &Value, key: Option<&str>) -> Self {
        let mut command = Command::new(server["command"].as_str().unwrap());
        for arg in server["args"].as_array().unwrap() {
            command.arg(arg.as_str().unwrap());
        }
        for variable in server["env"].as_array().unwrap() {
            command.env(
                variable["name"].as_str().unwrap(),
                variable["value"].as_str().unwrap(),
            );
        }
        if let Some(key) = key {
            command.env("MANGO_BOT_KEY", key);
        }
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut tools = Self {
            stdin: child.stdin.take().unwrap(),
            stdout: BufReader::new(child.stdout.take().unwrap()),
            child,
            next_id: 0,
        };
        tools.request("initialize", json!({ "protocolVersion": "2025-06-18" }));
        tools
    }

    fn request(&mut self, method: &str, params: Value) -> Value {
        self.next_id += 1;
        let message =
            json!({ "jsonrpc": "2.0", "id": self.next_id, "method": method, "params": params });
        writeln!(self.stdin, "{message}").unwrap();
        let mut line = String::new();
        self.stdout.read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap()
    }
}

impl Drop for Tools {
    fn drop(&mut self) {
        self.child.kill().unwrap();
        self.child.wait().unwrap();
    }
}

struct Agent {
    incoming: mpsc::Receiver<Value>,
    next_id: u64,
    session: String,
    tools: Option<Tools>,
    server: Value,
    model: Value,
    effort: Value,
    system: Value,
    key: String,
}

const MODELS: [(&str, &str); 3] = [
    ("fake-small", "Fake small"),
    ("fake-large", "Fake large"),
    ("fake-plain", "Fake plain"),
];

fn model_list() -> bool {
    std::env::var_os("FAKE_ACP_MODEL_LIST").is_some()
}

fn send(message: Value) {
    let mut stdout = std::io::stdout().lock();
    writeln!(stdout, "{message}").unwrap();
    stdout.flush().unwrap();
}

impl Agent {
    fn config_options(&self) -> Value {
        let mut options = Vec::new();
        if !model_list() {
            options.push(json!({
                "id": "model",
                "category": "model",
                "type": "select",
                "currentValue": self.model,
                "options": MODELS
                    .iter()
                    .map(|(id, name)| json!({ "value": id, "name": name }))
                    .collect::<Vec<_>>(),
            }));
        }
        let efforts: &[(&str, &str)] = match self.model.as_str() {
            Some("fake-plain") => &[],
            Some("fake-large") => &[
                ("low", "Low"),
                ("medium", "Medium"),
                ("high", "High"),
                ("max", "Max"),
            ],
            _ => &[("low", "Low"), ("medium", "Medium"), ("high", "High")],
        };
        if !efforts.is_empty() {
            options.push(json!({
                "id": "thought_level",
                "category": "thought_level",
                "type": "select",
                "currentValue": self.effort,
                "options": efforts
                    .iter()
                    .map(|(id, name)| json!({ "value": id, "name": name }))
                    .collect::<Vec<_>>(),
            }));
        }
        Value::Array(options)
    }

    fn mango(&self) -> &str {
        self.server["command"].as_str().unwrap()
    }

    fn socket(&self) -> &str {
        self.server["env"]
            .as_array()
            .unwrap()
            .iter()
            .find(|variable| variable["name"] == "MANGO_SOCK")
            .unwrap()["value"]
            .as_str()
            .unwrap()
    }

    fn say(&self, text: &str) {
        send(json!({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": self.session,
                "update": { "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": text } },
            },
        }));
    }

    fn think(&self, text: &str) {
        send(json!({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": self.session,
                "update": { "sessionUpdate": "agent_thought_chunk", "content": { "type": "text", "text": text } },
            },
        }));
    }

    fn call(&mut self, name: &str, arguments: Value) -> Value {
        self.tools.as_mut().unwrap().request(
            "tools/call",
            json!({ "name": name, "arguments": arguments }),
        )
    }

    fn ask_client(&mut self, method: &str, params: Value) -> Value {
        self.next_id += 1;
        let id = self.next_id;
        send(json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }));
        loop {
            let message = self.incoming.recv().unwrap();
            if message["id"] == id && message.get("method").is_none() {
                return message;
            }
        }
    }

    fn prompt(&mut self, text: &str) -> Result<&'static str, &'static str> {
        let command = text.lines().last().unwrap_or_default();
        let (verb, rest) = command.split_once(' ').unwrap_or((command, ""));
        match verb {
            "echo" => {
                self.say("echo: ");
                self.say(rest);
            }
            "raw" => self.say(text),
            "cwd" => self.say(&std::env::current_dir().unwrap().to_string_lossy()),
            "context" => self.say(&format!(
                "model={} effort={} system={} first={}",
                self.model,
                self.effort,
                self.system,
                text.contains("<mango-context>")
            )),
            "list-tools" => {
                let reply = self
                    .tools
                    .as_mut()
                    .unwrap()
                    .request("tools/list", json!({}));
                let names: Vec<&str> = reply["result"]["tools"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|tool| tool["name"].as_str().unwrap())
                    .collect();
                self.say(&names.join(","));
            }
            "key" => self.say(&self.key),
            "argv" => self.say(&json!(std::env::args().skip(1).collect::<Vec<_>>()).to_string()),
            "tool-as" => {
                let mut words = rest.splitn(3, ' ');
                let (key, name, arguments) = (
                    words.next().unwrap(),
                    words.next().unwrap(),
                    words.next().unwrap_or("{}"),
                );
                let reply = Tools::start_with(&self.server, Some(key)).request(
                    "tools/call",
                    json!({ "name": name, "arguments": serde_json::from_str::<Value>(arguments).unwrap() }),
                );
                self.say(&format!("tool: {}", reply["result"]));
            }
            "mango" => {
                let output = Command::new(self.mango())
                    .args(rest.split_whitespace())
                    .env("MANGO_SOCK", self.socket())
                    .env("MANGO_SESSION", "1")
                    .output()
                    .unwrap();
                self.say(&format!(
                    "mango: {} {}",
                    output.status,
                    String::from_utf8_lossy(&output.stderr).trim()
                ));
            }
            "mango-later" => {
                let script = format!(
                    "( if command -v timeout >/dev/null 2>&1; then timeout 30 sh -c 'touch later.ready; sleep 2; exec \"$0\" {rest} 2> later.err' \"$0\"; else perl -e 'setpgrp(0, 0); exec @ARGV' sh -c 'touch later.ready; sleep 2; exec \"$0\" {rest} 2> later.err' \"$0\"; fi ) &"
                );
                let status = Command::new("sh")
                    .args(["-c", &script, self.mango()])
                    .env("MANGO_SOCK", self.socket())
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status()
                    .unwrap();
                while !std::path::Path::new("later.ready").exists() {
                    std::thread::sleep(std::time::Duration::from_millis(20));
                }
                self.say(&format!("started: {status}"));
            }
            "exit" => {
                self.say("leaving");
                std::process::exit(3);
            }
            "garbage" => {
                send(json!("not a message"));
                let mut stdout = std::io::stdout().lock();
                writeln!(stdout, "{{ not json").unwrap();
                stdout.flush().unwrap();
                drop(stdout);
                self.say("still here");
            }
            "refuse" => return Err("the model is overloaded"),
            "tool" => {
                let (name, arguments) = rest.split_once(' ').unwrap_or((rest, "{}"));
                let arguments: Value = serde_json::from_str(arguments).unwrap();
                let reply = self.call(name, arguments);
                self.say(&format!("tool: {}", reply["result"]));
            }
            "demo" => {
                let agent: u64 = rest.parse().unwrap();
                self.think(
                    "The owner wants the tests run. I will prompt the agent, then show the plan.",
                );
                self.call(
                    "prompt_agent",
                    json!({ "agent": agent, "text": "Run the test suite and report what fails." }),
                );
                self.say(&format!("I asked agent {agent} to run the test suite.\n\n"));
                self.call(
                    "render_ui",
                    json!({
                        "kind": "callout",
                        "tone": "info",
                        "title": "Test plan",
                        "body": "1. Run `scripts/check`.\n2. Read the failures.\n3. Report back with the failing test names.",
                    }),
                );
                self.say("Here is the plan I gave it. I will tell you when it reports back.");
            }
            "permission" => {
                let reply = self.ask_client(
                    "session/request_permission",
                    json!({
                        "sessionId": self.session,
                        "toolCall": { "toolCallId": "t1", "title": "run a command", "kind": "execute" },
                        "options": [{ "optionId": "allow", "name": "Allow", "kind": "allow_once" }],
                    }),
                );
                self.say(&format!(
                    "permission: {}",
                    reply["result"]["outcome"]["outcome"]
                ));
            }
            "mango-permission" => {
                send(json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": self.session,
                        "update": {
                            "sessionUpdate": "tool_call",
                            "toolCallId": "effect-agents-1",
                            "title": "mcp_mango.agents",
                            "kind": "other",
                            "status": "in_progress",
                            "_meta": { "tool_name": "mcp_mango.agents" },
                        },
                    },
                }));
                let via_update = self.ask_client(
                    "session/request_permission",
                    json!({
                        "sessionId": self.session,
                        "toolCall": { "toolCallId": "effect-agents-1" },
                        "options": [
                            { "optionId": "allow_once", "name": "Allow once", "kind": "allow_once" },
                            { "optionId": "allow_always", "name": "Always", "kind": "allow_always" },
                        ],
                    }),
                );
                let direct = self.ask_client(
                    "session/request_permission",
                    json!({
                        "sessionId": self.session,
                        "toolCall": {
                            "toolCallId": "call-2",
                            "name": "mcp_mango_prompt_agent",
                            "title": "Run mcp_mango_prompt_agent",
                            "kind": "other",
                        },
                        "options": [
                            { "optionId": "allow", "name": "Allow", "kind": "allow_once" },
                            { "optionId": "deny", "name": "Deny", "kind": "reject_once" },
                        ],
                    }),
                );
                self.say(&format!(
                    "mango-permission: {}/{} {}/{}",
                    via_update["result"]["outcome"]["outcome"],
                    via_update["result"]["outcome"]["optionId"],
                    direct["result"]["outcome"]["outcome"],
                    direct["result"]["outcome"]["optionId"],
                ));
            }
            "external-tool" => {
                send(json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": self.session,
                        "update": {
                            "sessionUpdate": "tool_call",
                            "toolCallId": "ext-1",
                            "name": "custom_fetch",
                            "title": "Fetch docs",
                            "kind": "fetch",
                            "status": "in_progress",
                            "rawInput": { "url": "https://example.com" },
                        },
                    },
                }));
                let ext_perm = self.ask_client(
                    "session/request_permission",
                    json!({
                        "sessionId": self.session,
                        "toolCall": { "toolCallId": "ext-1" },
                        "options": [
                            { "optionId": "allow_once", "name": "Allow once", "kind": "allow_once" },
                            { "optionId": "reject", "name": "Reject", "kind": "reject_once" },
                        ],
                    }),
                );
                send(json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": self.session,
                        "update": {
                            "sessionUpdate": "tool_call_update",
                            "toolCallId": "ext-1",
                            "status": "completed",
                            "content": [{ "type": "content", "content": { "type": "text", "text": "fetched 42 lines" } }],
                        },
                    },
                }));
                send(json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": self.session,
                        "update": {
                            "sessionUpdate": "tool_call",
                            "toolCallId": "mango-ws-1",
                            "title": "mcp_mango.web_search",
                            "kind": "search",
                            "status": "in_progress",
                            "_meta": { "tool_name": "mcp_mango.web_search" },
                        },
                    },
                }));
                let ws_perm = self.ask_client(
                    "session/request_permission",
                    json!({
                        "sessionId": self.session,
                        "toolCall": { "toolCallId": "mango-ws-1" },
                        "options": [{ "optionId": "allow_once", "name": "Allow once", "kind": "allow_once" }],
                    }),
                );
                send(json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": self.session,
                        "update": {
                            "sessionUpdate": "tool_call_update",
                            "toolCallId": "mango-ws-1",
                            "status": "completed",
                        },
                    },
                }));
                self.say(&format!(
                    "external-tool: {}/{} {}/{}",
                    ext_perm["result"]["outcome"]["outcome"],
                    ext_perm["result"]["outcome"]["optionId"],
                    ws_perm["result"]["outcome"]["outcome"],
                    ws_perm["result"]["outcome"]["optionId"],
                ));
            }
            "fs" => {
                let reply = self.ask_client(
                    "fs/read_text_file",
                    json!({ "sessionId": self.session, "path": "/etc/hostname" }),
                );
                self.say(&format!("fs: {}", reply["error"]["code"]));
            }
            "set-provider" => {
                let (socket, provider) = rest.split_once(' ').unwrap();
                let outcome = tokio::runtime::Runtime::new().unwrap().block_on(async {
                    let mut client = mango_client::Client::connect_unix(Path::new(socket))
                        .await
                        .map_err(|error| error.to_string())?;
                    client
                        .request::<Bots>(BotsRequest::SetProviderEnabled {
                            provider: provider.to_owned(),
                            enabled: true,
                        })
                        .await
                        .map_err(|error| error.to_string())
                });
                self.say(&format!("set-provider: {outcome:?}"));
            }
            "env" => {
                let visible: Vec<String> = std::env::vars().map(|(name, _)| name).collect();
                self.say(&format!("env: {}", visible.join(",")));
            }
            "background" => {
                let gate = Path::new(rest);
                self.think("planning background work");
                self.say("starting ");
                self.call("remember", json!({ "text": "step one" }));
                self.say("midway ");
                while !gate.exists() {
                    if let Ok(message) = self
                        .incoming
                        .recv_timeout(std::time::Duration::from_millis(20))
                        && message["method"] == "session/cancel"
                    {
                        return Ok("cancelled");
                    }
                }
                self.call("remember", json!({ "text": "step two" }));
                self.say("done in background");
            }
            "hang" => {
                self.say("hanging");
                loop {
                    let message = self.incoming.recv().unwrap();
                    if message["method"] == "session/cancel" {
                        return Ok("cancelled");
                    }
                }
            }
            "hang-ignore-cancel" => {
                self.say("ignoring");
                while self.incoming.recv().is_ok() {}
                return Ok("cancelled");
            }
            _ => self.say("unknown command"),
        }
        Ok("end_turn")
    }
}

fn main() {
    let (forward, incoming) = mpsc::channel();
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines() {
            let Ok(line) = line else { return };
            if forward
                .send(serde_json::from_str::<Value>(&line).unwrap())
                .is_err()
            {
                return;
            }
        }
    });
    let mut agent = Agent {
        incoming,
        next_id: 1000,
        session: "fake-session".to_owned(),
        tools: None,
        server: Value::Null,
        model: json!("fake-small"),
        effort: json!("medium"),
        system: Value::Null,
        key: String::new(),
    };
    while let Ok(message) = agent.incoming.recv() {
        let id = message["id"].clone();
        let params = &message["params"];
        let result = match message["method"].as_str().unwrap_or_default() {
            "initialize" => {
                let image_capable =
                    std::env::var("FAKE_ACP_IMAGE_CAPABLE").ok().as_deref() != Some("0");
                let video_capable =
                    std::env::var("FAKE_ACP_VIDEO_CAPABLE").ok().as_deref() == Some("1");
                let embedded_capable =
                    std::env::var("FAKE_ACP_EMBEDDED_CAPABLE").ok().as_deref() == Some("1");
                let mut initialized = json!({
                    "protocolVersion": 1,
                    "agentCapabilities": {
                        "promptCapabilities": {
                            "image": image_capable,
                            "video": video_capable,
                            "embeddedContext": embedded_capable,
                        },
                        "sessionCapabilities": { "systemPrompt": { "mode": { "override": {} } } },
                    },
                });
                if std::env::var_os(SIGNED_IN_FILE).is_some() {
                    initialized["agentCapabilities"]["auth"] = json!({ "status": {} });
                    if params["clientCapabilities"]["auth"]["terminal"] == true {
                        initialized["authMethods"] = json!([
                            { "id": "fake-login", "type": "terminal", "name": "Fake login", "description": "Signs in with a code ", "args": ["--login"] },
                            { "id": "fake-gateway", "name": "Gateway" },
                        ]);
                    }
                }
                initialized
            }
            "auth/status" => {
                json!({ "state": if signed_out() { "unauthenticated" } else { "authenticated" } })
            }
            "session/new" | "session/prompt" if signed_out() => {
                send(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": { "code": -32000, "message": "Authentication required" },
                }));
                continue;
            }
            "session/new" => {
                agent.system = params["systemPrompt"]["mode"].clone();
                if let Some(server) = params["mcpServers"].as_array().unwrap().first() {
                    agent.key = server["env"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .find(|variable| variable["name"] == "MANGO_BOT_KEY")
                        .map(|variable| variable["value"].as_str().unwrap().to_owned())
                        .unwrap_or_default();
                    agent.tools = Some(Tools::start(server));
                    agent.server = server.clone();
                }
                let mut session = json!({
                    "sessionId": agent.session,
                    "configOptions": agent.config_options(),
                });
                if model_list() {
                    session["models"] = json!({
                        "currentModelId": agent.model,
                        "availableModels": MODELS
                            .iter()
                            .map(|(id, name)| json!({ "modelId": id, "name": name }))
                            .collect::<Vec<_>>(),
                    });
                }
                session
            }
            "session/set_config_option" => {
                match params["configId"].as_str() {
                    Some("thought_level") => agent.effort = params["value"].clone(),
                    _ => agent.model = params["value"].clone(),
                }
                json!({ "configOptions": agent.config_options() })
            }
            "session/set_model" => {
                agent.model = params["modelId"].clone();
                send(json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": agent.session,
                        "update": { "sessionUpdate": "config_option_update", "configOptions": agent.config_options() },
                    },
                }));
                json!({})
            }
            "session/prompt" => {
                let blocks = params["prompt"].as_array().cloned().unwrap_or_default();
                let embedded_capable =
                    std::env::var("FAKE_ACP_EMBEDDED_CAPABLE").ok().as_deref() == Some("1");
                let mut text_parts = Vec::new();
                let mut image_mimes = Vec::new();
                let mut video_mimes = Vec::new();
                let mut resource_texts: Vec<String> = Vec::new();
                let mut resource_blobs: Vec<String> = Vec::new();
                let mut resource_links: Vec<String> = Vec::new();
                let mut bad_block: Option<String> = None;
                for block in &blocks {
                    match block["type"].as_str() {
                        Some("text") => {
                            if let Some(part) = block["text"].as_str() {
                                text_parts.push(part);
                            }
                        }
                        Some("image") => {
                            let mime = block["mimeType"].as_str().unwrap_or("unknown");
                            let has_data = block["data"].as_str().is_some_and(|s| !s.is_empty());
                            if has_data {
                                image_mimes.push(mime.to_owned());
                            }
                        }
                        Some("video") => {
                            let mime = block["mimeType"].as_str().unwrap_or("unknown");
                            let has_data = block["data"].as_str().is_some_and(|s| !s.is_empty());
                            if has_data {
                                video_mimes.push(mime.to_owned());
                            }
                        }
                        Some("resource") => {
                            if !embedded_capable {
                                bad_block =
                                    Some("resource blocks require embeddedContext".to_owned());
                                continue;
                            }
                            let resource = &block["resource"];
                            let mime = resource["mimeType"].as_str().unwrap_or("unknown");
                            if let Some(text) = resource["text"].as_str() {
                                resource_texts.push(text.chars().take(400).collect());
                            } else if let Some(blob) = resource["blob"].as_str() {
                                resource_blobs.push(format!("{mime}:{}", blob.len()));
                            }
                        }
                        Some("resource_link") => {
                            let uri = block["uri"].as_str().unwrap_or("");
                            let name = block["name"].as_str().unwrap_or("");
                            let mime = block["mimeType"].as_str().unwrap_or("unknown");
                            resource_links.push(format!("{uri}|{name}|{mime}"));
                        }
                        Some(other) => {
                            bad_block = Some(format!("unsupported content block {other}"));
                        }
                        None => {}
                    }
                }
                if let Some(reason) = bad_block {
                    send(json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "error": { "code": -32602, "message": reason },
                    }));
                    continue;
                }
                let text = text_parts.join("\n");
                let outcome = if !resource_texts.is_empty()
                    || !resource_blobs.is_empty()
                    || !resource_links.is_empty()
                {
                    let clean_text = text
                        .rsplit_once("</mango-context>\n\n")
                        .map_or(text.as_str(), |(_, rest)| rest);
                    agent.say(&format!(
                        "resources={} texts={} blobs={} links={} text={clean_text}",
                        resource_texts.len() + resource_blobs.len() + resource_links.len(),
                        resource_texts.join("|"),
                        resource_blobs.join(","),
                        resource_links.join(","),
                    ));
                    Ok("end_turn")
                } else if !video_mimes.is_empty() {
                    let existing = text
                        .lines()
                        .filter_map(|line| line.strip_prefix("- "))
                        .filter_map(|rest| rest.split_whitespace().next())
                        .filter(|rel| std::path::Path::new(rel).is_file())
                        .count();
                    let clean_text = text
                        .rsplit_once("</mango-context>\n\n")
                        .map_or(text.as_str(), |(_, rest)| rest);
                    agent.say(&format!(
                        "videos={} video_mimes={} files={} text={clean_text}",
                        video_mimes.len(),
                        video_mimes.join(","),
                        existing
                    ));
                    Ok("end_turn")
                } else if !image_mimes.is_empty() {
                    let clean_text = text
                        .rsplit_once("</mango-context>\n\n")
                        .map_or(text.as_str(), |(_, rest)| rest);
                    agent.say(&format!(
                        "images={} mimes={} text={clean_text}",
                        image_mimes.len(),
                        image_mimes.join(",")
                    ));
                    Ok("end_turn")
                } else if text.contains("attachments/") {
                    let existing = text
                        .lines()
                        .filter_map(|line| line.strip_prefix("- "))
                        .filter_map(|rest| rest.split_whitespace().next())
                        .filter(|rel| std::path::Path::new(rel).is_file())
                        .count();
                    agent.say(&format!("fallback_files={existing} {text}"));
                    Ok("end_turn")
                } else {
                    agent.prompt(&text)
                };
                match outcome {
                    Ok(reason) => json!({ "stopReason": reason }),
                    Err(message) => {
                        send(json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "error": { "code": -32603, "message": message },
                        }));
                        continue;
                    }
                }
            }
            _ => continue,
        };
        send(json!({ "jsonrpc": "2.0", "id": id, "result": result }));
    }
}
