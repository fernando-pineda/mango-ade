#![allow(dead_code)]

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

use mango_protocol::bots::BotId;
use serde_json::Value;

pub struct FakeAgent {
    dir: PathBuf,
}

impl FakeAgent {
    pub fn install(dir: &Path) -> Self {
        let agent = dir.join("fake-task-acp");
        std::fs::write(
            &agent,
            FAKE_AGENT.replace("__DIR__", &dir.display().to_string()),
        )
        .unwrap();
        std::fs::set_permissions(&agent, std::fs::Permissions::from_mode(0o755)).unwrap();
        let wrapper = dir.join("fake-mango");
        std::fs::write(&wrapper, FAKE_MANGO).unwrap();
        std::fs::set_permissions(&wrapper, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(
            dir.join("providers.toml"),
            format!(
                "[[provider]]\nid = \"fake\"\nlabel = \"Fake\"\ncommand = \"{}\"\ntransport = \"acp\"\nrestricted = true\nenabled = true\n",
                agent.display()
            ),
        )
        .unwrap();
        Self {
            dir: dir.to_owned(),
        }
    }

    pub fn mango_program(&self) -> PathBuf {
        self.dir.join("fake-mango")
    }

    pub fn providers_file(&self) -> PathBuf {
        self.dir.join("providers.toml")
    }

    pub fn release(&self) {
        std::fs::write(self.dir.join("release"), "").unwrap();
    }

    pub fn prompts(&self) -> Vec<String> {
        self.logged("prompts.jsonl")
            .into_iter()
            .map(|prompt| prompt["text"].as_str().unwrap().to_owned())
            .collect()
    }

    pub fn commands(&self) -> Vec<String> {
        self.logged("prompts.jsonl")
            .into_iter()
            .map(|prompt| prompt["command"].as_str().unwrap().to_owned())
            .collect()
    }

    pub async fn wait_commands(&self, count: usize) -> Vec<String> {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        loop {
            let commands = self.commands();
            if commands.len() >= count {
                return commands;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "only {commands:?} reached the agent"
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    pub async fn key(&self, bot: BotId) -> String {
        let suffix = format!("/workspace/{}", bot.0);
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        loop {
            if let Some(key) = self
                .logged("sessions.jsonl")
                .into_iter()
                .rev()
                .find(|session| {
                    session["cwd"]
                        .as_str()
                        .is_some_and(|cwd| cwd.ends_with(&suffix))
                })
                .and_then(|session| session["key"].as_str().map(str::to_owned))
            {
                return key;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "bot {} never started an agent",
                bot.0
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    fn logged(&self, name: &str) -> Vec<Value> {
        std::fs::read_to_string(self.dir.join(name))
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }
}

const FAKE_MANGO: &str =
    "#!/usr/bin/env python3\nimport os, sys\nos.setsid()\nos.execv(sys.argv[2], sys.argv[2:])\n";

const FAKE_AGENT: &str = r#"#!/usr/bin/env python3
import json, os, sys, time

DIR = r"__DIR__"

def log(name, value):
    with open(os.path.join(DIR, name), "a", encoding="utf-8") as fh:
        fh.write(json.dumps(value) + "\n")

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    method = msg.get("method")
    req_id = msg.get("id")
    if method == "initialize":
        send({"jsonrpc": "2.0", "id": req_id, "result": {"protocolVersion": 1, "agentCapabilities": {}}})
    elif method == "session/new":
        params = msg.get("params") or {}
        key = ""
        for server in params.get("mcpServers", []):
            for item in server.get("env", []):
                if item.get("name") == "MANGO_BOT_KEY":
                    key = item.get("value", "")
        session = f"s-{os.getpid()}"
        log("sessions.jsonl", {"session": session, "cwd": params.get("cwd", ""), "key": key})
        send({"jsonrpc": "2.0", "id": req_id, "result": {"sessionId": session}})
    elif method == "session/prompt":
        session = msg["params"]["sessionId"]
        text = "".join(block.get("text", "") for block in msg["params"]["prompt"])
        lines = [item.strip() for item in text.splitlines() if item.strip()]
        command = lines[-1] if lines else ""
        log("prompts.jsonl", {"session": session, "text": text, "command": command})
        if command == "hold":
            release = os.path.join(DIR, "release")
            deadline = time.time() + 20
            while not os.path.exists(release) and time.time() < deadline:
                time.sleep(0.02)
            if os.path.exists(release):
                os.remove(release)
        if command == "fail":
            send({"jsonrpc": "2.0", "id": req_id, "error": {"code": -32602, "message": "task exploded"}})
            continue
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": session, "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": f"ok: {command}"}}}})
        send({"jsonrpc": "2.0", "id": req_id, "result": {"stopReason": "end_turn"}})
    elif req_id is not None:
        send({"jsonrpc": "2.0", "id": req_id, "result": {}})
"#;
