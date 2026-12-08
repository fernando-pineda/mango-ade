use std::fs::OpenOptions;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

use serde_json::{Value, json};

struct Server {
    _child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: u64,
}

impl Server {
    fn start(config: &Value) -> Self {
        let server = &config["mcpServers"]["mango"];
        let mut command = Command::new(server["command"].as_str().unwrap());
        for arg in server["args"].as_array().unwrap() {
            command.arg(arg.as_str().unwrap());
        }
        let mut child = command
            .env_clear()
            .envs(
                server["env"]
                    .as_object()
                    .unwrap()
                    .iter()
                    .map(|(name, value)| (name, value.as_str().unwrap())),
            )
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut server = Self {
            stdin: child.stdin.take().unwrap(),
            stdout: BufReader::new(child.stdout.take().unwrap()),
            next_id: 0,
            _child: child,
        };
        server.request("initialize", json!({ "protocolVersion": "2025-06-18" }));
        server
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

fn connect<'a>(server: &'a mut Option<Server>, config: &Value) -> &'a mut Server {
    server.get_or_insert_with(|| Server::start(config))
}

fn log(entry: &Value) {
    let dir = PathBuf::from(std::env::var("FAKE_CLI_DIR").unwrap());
    let session = std::env::var("MANGO_SESSION").unwrap_or_default();
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join(format!("{session}.log")))
        .unwrap();
    writeln!(file, "{entry}").unwrap();
}

fn option(args: &[String], flag: &str) -> Option<String> {
    args.iter()
        .position(|arg| arg == flag)
        .and_then(|at| args.get(at + 1))
        .cloned()
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let instructions = option(&args, "--append-system-prompt-file")
        .map(|path| std::fs::read_to_string(path).unwrap())
        .unwrap_or_default();
    let config_path = option(&args, "--mcp-config")
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME")
                .map(|home| PathBuf::from(home).join(".gemini/config/mcp_config.json"))
                .filter(|path| path.exists())
        });
    let config: Value = config_path
        .map(|path| serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap())
        .unwrap_or(Value::Null);
    log(&json!({
        "args": args,
        "instructions": instructions,
        "cwd": std::env::current_dir().unwrap(),
        "secret": std::env::var("FAKE_CLI_SECRET").ok(),
        "home": std::env::var("HOME").ok(),
        "xdg_config": std::env::var("XDG_CONFIG_HOME").ok(),
    }));
    Command::new(std::env::var("FAKE_CLI_MANGO").unwrap())
        .args(["status", "working"])
        .status()
        .unwrap();
    println!("ready\x1b[?2004h");
    let mut server = None;
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { return };
        let line = line.trim_end_matches('\r');
        let reply = if let Some(rest) = line.strip_prefix("tool ") {
            let (name, arguments) = rest.split_once(' ').unwrap_or((rest, "{}"));
            let arguments: Value = serde_json::from_str(arguments).unwrap();
            let reply = connect(&mut server, &config).request(
                "tools/call",
                json!({ "name": name, "arguments": arguments }),
            );
            format!("tool: {}", reply["result"])
        } else if line == "list-tools" {
            let reply = connect(&mut server, &config).request("tools/list", json!({}));
            reply["result"]["tools"]
                .as_array()
                .unwrap()
                .iter()
                .map(|tool| tool["name"].as_str().unwrap())
                .collect::<Vec<_>>()
                .join(",")
        } else {
            log(&json!({ "line": line }));
            continue;
        };
        log(&json!({ "reply": reply }));
        println!("replied");
    }
}
