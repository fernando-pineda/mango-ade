use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use mango_bots::{
    BotNotification, BotNotificationKind, BotsConfig, BotsService, DEFAULT_COMPACT_MIN_MESSAGES,
    FISH_API_KEY_VAULT_ENTRY, Host, VoiceEndpoints,
};
use mango_client::Client;
use mango_daemon::{DaemonConfig, Services, serve_until};
use mango_protocol::bots::{
    Avatar, BotEvent, BotId, BotSpec, Bots, BotsRequest, BotsResponse, Computer, Part, PeerBot,
    Role,
};
use mango_protocol::calls::{
    CallDirection, CallEndReason, CallEvent, CallSpeaker, CallState, Calls, CallsRequest,
    CallsResponse, SttProvider, VoiceProvider, VoiceSettingsUpdate,
};
use mango_protocol::calls_v1::{
    CallsRequestV1, CallsResponseV1, CallsV1, VoiceProviderV1, VoiceSettingsUpdateV1,
};
use mango_protocol::session::{SessionId, SessionInfo};
use mango_transport::{IdentityError, IdentitySource, LocalNode, UserId};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::oneshot;

struct NoNetwork;

impl IdentitySource for NoNetwork {
    async fn local(&self) -> Result<LocalNode, IdentityError> {
        Ok(LocalNode {
            user: UserId(1),
            ipv4: std::net::Ipv4Addr::LOCALHOST,
        })
    }

    async fn whois(&self, _peer: std::net::SocketAddr) -> Result<Option<UserId>, IdentityError> {
        Ok(Some(UserId(1)))
    }
}

#[derive(Default)]
struct TestHostState {
    vault: HashMap<String, String>,
    notifications: Vec<BotNotification>,
}

#[derive(Clone, Default)]
struct TestHost {
    state: Arc<Mutex<TestHostState>>,
}

impl TestHost {
    fn notifications(&self) -> Vec<BotNotification> {
        self.state.lock().unwrap().notifications.clone()
    }

    fn vault_entry(&self, name: &str) -> Option<String> {
        self.state.lock().unwrap().vault.get(name).cloned()
    }
}

impl Host for TestHost {
    async fn agents(&self) -> Result<Vec<SessionInfo>, String> {
        Ok(Vec::new())
    }
    async fn create_agent(
        &self,
        _parent: Option<SessionId>,
        _name: &str,
        _cwd: Option<&str>,
        _command: Vec<String>,
    ) -> Result<SessionInfo, String> {
        Err("unused".to_owned())
    }
    async fn prompt(&self, _agent: SessionId, _text: &str) -> Result<(), String> {
        Err("unused".to_owned())
    }
    async fn read(&self, _agent: SessionId, _lines: u32) -> Result<String, String> {
        Err("unused".to_owned())
    }
    async fn close_agent(&self, _agent: SessionId, _tree: bool) -> Result<Vec<SessionId>, String> {
        Err("unused".to_owned())
    }
    async fn browse(&self, _bot: BotId, _url: &str) -> Result<(), String> {
        Err("unused".to_owned())
    }
    async fn screenshot(&self, _bot: BotId) -> Result<Vec<u8>, String> {
        Err("unused".to_owned())
    }
    async fn open_screen(&self, _bot: BotId) -> Result<Option<Vec<u8>>, String> {
        Ok(None)
    }
    async fn computer(&self, _bot: BotId, _action: Computer) -> Result<(), String> {
        Err("unused".to_owned())
    }
    async fn close_display(&self, _bot: BotId) {}
    async fn password(&self, entry: &str) -> Result<Option<String>, String> {
        Ok(self.state.lock().unwrap().vault.get(entry).cloned())
    }
    async fn set_password(
        &self,
        entry: &str,
        value: Option<&str>,
        _note: &str,
    ) -> Result<(), String> {
        let mut guard = self.state.lock().unwrap();
        match value {
            Some(secret) => {
                guard.vault.insert(entry.to_owned(), secret.to_owned());
            }
            None => {
                guard.vault.remove(entry);
            }
        }
        Ok(())
    }
    async fn login_env(&self) -> Vec<(String, String)> {
        Vec::new()
    }
    async fn read_login_env_again(&self) -> Vec<(String, String)> {
        Vec::new()
    }
    async fn peer_bots(&self) -> Vec<PeerBot> {
        Vec::new()
    }
    fn notify_bot(&self, notification: BotNotification) {
        self.state.lock().unwrap().notifications.push(notification);
    }
}

struct TempDir(PathBuf);

impl TempDir {
    fn new(prefix: &str) -> Self {
        use std::fs::DirBuilder;
        use std::os::unix::fs::DirBuilderExt;
        let dir = std::env::temp_dir().join(format!(
            "mango-voice-test-{prefix}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&dir)
            .unwrap();
        Self(dir)
    }
}

fn write_mango_wrapper(dir: &std::path::Path) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let path = dir.join("mango-wrapper");
    std::fs::write(
        &path,
        "#!/usr/bin/env python3
import os, sys
os.setsid()
os.execv(sys.argv[2], sys.argv[2:])
",
    )
    .unwrap();
    let mut perms = std::fs::metadata(&path).unwrap().permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&path, perms).unwrap();
    path
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn write_acp_script(
    dir: &std::path::Path,
    advertise_system_prompt: bool,
    log_path: &std::path::Path,
) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let caps = if advertise_system_prompt {
        r#"{"sessionCapabilities": {"systemPrompt": {"mode": {"override": {}}}}}"#
    } else {
        r#"{}"#
    };
    let script = format!(
        r#"#!/usr/bin/env python3
import json, sys
log_path = {log:?}
def record(entry):
    with open(log_path, "a") as f:
        f.write(json.dumps(entry) + "\n")
def send(msg):
    sys.stdout.write(json.dumps(msg) + "\n")
    sys.stdout.flush()
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    req = json.loads(line)
    rid = req.get("id")
    method = req.get("method")
    params = req.get("params", {{}})
    if method == "initialize":
        send({{"jsonrpc": "2.0", "id": rid, "result": {{"protocolVersion": 1, "agentCapabilities": {caps}}}}})
    elif method == "session/new":
        record({{"method": "session/new", "systemPrompt": params.get("systemPrompt")}})
        send({{"jsonrpc": "2.0", "id": rid, "result": {{"sessionId": "s-1"}}}})
    elif method == "session/prompt":
        prompt = params.get("prompt", [])
        text = "\n".join(b.get("text", "") for b in prompt if b.get("type") == "text")
        record({{"method": "session/prompt", "text": text}})
        if "<mango-voice-call>" in text:
            reply = "Production looks healthy now. Want me to keep monitoring?"
        else:
            reply = "ack"
        send({{"jsonrpc": "2.0", "method": "session/update", "params": {{"sessionId": "s-1", "update": {{"sessionUpdate": "agent_message_chunk", "content": {{"type": "text", "text": reply}}}}}}}})
        send({{"jsonrpc": "2.0", "id": rid, "result": {{"stopReason": "end_turn"}}}})
"#,
        log = log_path.to_str().unwrap(),
        caps = caps
    );
    let path = dir.join("fake_acp.py");
    std::fs::write(&path, script).unwrap();
    let mut perms = std::fs::metadata(&path).unwrap().permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&path, perms).unwrap();
    path
}

async fn spawn_voice_mock_server() -> (String, tokio::task::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let handle = tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            tokio::spawn(async move {
                let mut buf = vec![0u8; 64 * 1024];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let first_line = req.lines().next().unwrap_or("");
                let (status, content_type, body): (&str, &str, Vec<u8>) = if first_line
                    .starts_with("POST /v1/tts")
                {
                    (
                        "200 OK",
                        "audio/mpeg",
                        vec![0xff, 0xfb, 0x90, 0x64, 0x11, 0x22],
                    )
                } else if first_line.starts_with("POST /v1/asr") {
                    (
                        "200 OK",
                        "application/json",
                        br#"{"text":"How is production looking?"}"#.to_vec(),
                    )
                } else if first_line.starts_with("GET /model") {
                    (
                            "200 OK",
                            "application/json",
                            br#"{"items":[{"_id":"fish-voice-1","title":"Studio Warm","description":"Friendly teammate"}]}"#.to_vec(),
                        )
                } else {
                    ("404 Not Found", "application/json", b"{}".to_vec())
                };
                let resp = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = socket.write_all(resp.as_bytes()).await;
                let _ = socket.write_all(&body).await;
                let _ = socket.shutdown().await;
            });
        }
    });
    (format!("http://{addr}"), handle)
}

#[tokio::test]
async fn compaction_preserves_instructions_soul_call_rules_turn_reminder_and_memory() {
    let temp = TempDir::new("compaction");
    let log_path = temp.0.join("capture.jsonl");
    let script = write_acp_script(&temp.0, true, &log_path);
    let providers_path = temp.0.join("providers.toml");
    std::fs::write(
        &providers_path,
        format!(
            "[[provider]]\nid = \"capture\"\nlabel = \"Capture\"\ncommand = \"{}\"\ntransport = \"acp\"\nrestricted = true\nenabled = true\n",
            script.display()
        ),
    )
    .unwrap();

    let socket = temp.0.join("daemon.sock");
    let host = TestHost::default();
    let bots = BotsService::open(
        BotsConfig {
            state_dir: temp.0.join("bots"),
            providers_file: providers_path,
            mango_program: write_mango_wrapper(&temp.0),
            daemon_socket: socket.clone(),
            composio_base_url: None,
            mcp_home: None,
            task_poll_interval: None,
            compact_after: Duration::from_millis(120),
            compact_min_messages: DEFAULT_COMPACT_MIN_MESSAGES,
        },
        host,
    )
    .unwrap();
    let calls = bots.calls_service();
    let services = Services::new().with(bots).unwrap().with(calls).unwrap();
    let (shutdown_tx, shutdown_rx) = oneshot::channel();
    let server = tokio::spawn(serve_until(
        DaemonConfig {
            socket: socket.clone(),
            quic_port: None,
        },
        NoNetwork,
        services,
        async {
            let _ = shutdown_rx.await;
        },
    ));
    for _ in 0..300 {
        if socket.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(socket.exists(), "daemon socket did not appear");

    let mut client = Client::connect_unix(&socket).await.unwrap();
    let spec = BotSpec {
        name: "DurabilityBot".to_owned(),
        avatar: Avatar {
            shape: "mug".to_owned(),
            color: "#ff6a1a".to_owned(),
        },
        provider: "capture".to_owned(),
        model: None,
        effort: None,
        soul: "Direct senior SRE teammate.".to_owned(),
        instructions: "NEVER deploy on Fridays. Always check Datadog first.".to_owned(),
        turn_reminder: "Keep updates under 3 bullets.".to_owned(),
        calls_enabled: true,
        call_rules: "Call me if checkout 5xx exceeds 1%.".to_owned(),
        voice_id: Some("voice-sre".to_owned()),
        call_cooldown_secs: Some(180),
    };
    let BotsResponse::Bot(bot) = client
        .request::<Bots>(BotsRequest::Create(spec))
        .await
        .unwrap()
    else {
        panic!("expected Bot");
    };
    assert_eq!(
        client
            .request::<Bots>(BotsRequest::SetMemory {
                bot: bot.id,
                memory: vec![
                    "Owner timezone is America/Mexico_City".to_owned(),
                    "Production cluster is prod-us-east-1".to_owned(),
                ],
            })
            .await
            .unwrap(),
        BotsResponse::Accepted
    );

    let mut watch_client = Client::connect_unix(&socket).await.unwrap();
    let (_, mut watch_events) = watch_client
        .request_stream::<Bots>(BotsRequest::Watch)
        .await
        .unwrap();

    for text in ["First turn before idle", "Second turn before idle"] {
        let (_, mut stream) = client
            .request_stream::<Bots>(BotsRequest::Send {
                bot: bot.id,
                text: text.to_owned(),
                images: Vec::new(),
            })
            .await
            .unwrap();
        while let Some(Ok(ev)) = stream.next().await {
            if matches!(ev, BotEvent::Finished | BotEvent::Failed(_)) {
                break;
            }
        }
    }

    let compaction = tokio::time::timeout(Duration::from_secs(5), watch_events.next())
        .await
        .expect("compaction event timeout")
        .unwrap()
        .unwrap();
    match compaction {
        BotEvent::Report { message, .. } => assert_eq!(message.role, Role::Compaction),
        other => panic!("unexpected watch event: {other:?}"),
    }

    let before_entries: usize = std::fs::read_to_string(&log_path).unwrap().lines().count();

    let (_, mut stream) = client
        .request_stream::<Bots>(BotsRequest::Send {
            bot: bot.id,
            text: "Post-compaction question".to_owned(),
            images: Vec::new(),
        })
        .await
        .unwrap();
    while let Some(Ok(ev)) = stream.next().await {
        if matches!(ev, BotEvent::Finished | BotEvent::Failed(_)) {
            break;
        }
    }

    let captured_after: Vec<serde_json::Value> = std::fs::read_to_string(&log_path)
        .unwrap()
        .lines()
        .skip(before_entries)
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    let post_prompt = captured_after
        .iter()
        .find(|entry| entry["method"] == "session/prompt")
        .expect("missing post-compaction session/prompt")["text"]
        .as_str()
        .unwrap();

    assert!(
        post_prompt.contains("Direct senior SRE teammate."),
        "{post_prompt}"
    );
    assert!(
        post_prompt.contains("NEVER deploy on Fridays. Always check Datadog first."),
        "{post_prompt}"
    );
    assert!(
        post_prompt.contains("Call me if checkout 5xx exceeds 1%."),
        "{post_prompt}"
    );
    assert!(
        post_prompt.contains("Keep updates under 3 bullets."),
        "{post_prompt}"
    );
    assert!(
        post_prompt.contains("Owner timezone is America/Mexico_City"),
        "{post_prompt}"
    );
    assert!(
        post_prompt.contains("Production cluster is prod-us-east-1"),
        "{post_prompt}"
    );
    assert!(
        post_prompt
            .contains("Previous conversation summary: Compacted 4 messages after inactivity"),
        "{post_prompt}"
    );

    let BotsResponse::Memory(memory) = client
        .request::<Bots>(BotsRequest::Memory(bot.id))
        .await
        .unwrap()
    else {
        panic!("expected Memory");
    };
    assert_eq!(memory.len(), 2);

    let _ = shutdown_tx.send(());
    let _ = server.await;
}

#[tokio::test]
async fn voice_call_guardrails_lifecycle_audio_turn_and_history_persistence() {
    let temp = TempDir::new("calls");
    let log_path = temp.0.join("capture.jsonl");
    let script = write_acp_script(&temp.0, true, &log_path);
    let providers_path = temp.0.join("providers.toml");
    std::fs::write(
        &providers_path,
        format!(
            "[[provider]]\nid = \"capture\"\nlabel = \"Capture\"\ncommand = \"{}\"\ntransport = \"acp\"\nrestricted = true\nenabled = true\n",
            script.display()
        ),
    )
    .unwrap();

    let (mock_url, mock_handle) = spawn_voice_mock_server().await;
    let socket = temp.0.join("daemon.sock");
    let host = TestHost::default();
    let bots = BotsService::open_with_voice_options(
        BotsConfig {
            state_dir: temp.0.join("bots"),
            providers_file: providers_path,
            mango_program: write_mango_wrapper(&temp.0),
            daemon_socket: socket.clone(),
            composio_base_url: None,
            mcp_home: None,
            task_poll_interval: None,
            compact_after: Duration::from_secs(600),
            compact_min_messages: DEFAULT_COMPACT_MIN_MESSAGES,
        },
        host.clone(),
        VoiceEndpoints {
            fish_base_url: mock_url,
            ..VoiceEndpoints::default()
        },
        Duration::from_secs(45),
    )
    .unwrap();
    let calls = bots.calls_service();
    let bots_for_trigger = bots.clone();
    let services = Services::new().with(bots).unwrap().with(calls).unwrap();
    let (shutdown_tx, shutdown_rx) = oneshot::channel();
    let server = tokio::spawn(serve_until(
        DaemonConfig {
            socket: socket.clone(),
            quic_port: None,
        },
        NoNetwork,
        services,
        async {
            let _ = shutdown_rx.await;
        },
    ));
    for _ in 0..300 {
        if socket.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(socket.exists(), "daemon socket did not appear");

    let mut client = Client::connect_unix(&socket).await.unwrap();

    let BotsResponse::Bot(mut bot) = client
        .request::<Bots>(BotsRequest::Create(BotSpec {
            name: "OpsCallBot".to_owned(),
            avatar: Avatar {
                shape: "mug".to_owned(),
                color: "#22c55e".to_owned(),
            },
            provider: "capture".to_owned(),
            model: None,
            effort: None,
            soul: String::new(),
            instructions: String::new(),
            turn_reminder: String::new(),
            calls_enabled: false,
            call_rules: "Call me if prod is down.".to_owned(),
            voice_id: None,
            call_cooldown_secs: Some(300),
        }))
        .await
        .unwrap()
    else {
        panic!("expected Bot");
    };

    let err = bots_for_trigger
        .start_bot_call(bot.id, "Prod down".to_owned(), "Prod is down.".to_owned())
        .await
        .unwrap_err();
    assert!(err.contains("disabled for this bot"), "{err}");

    bot.spec.calls_enabled = true;
    let BotsResponse::Bot(bot) = client
        .request::<Bots>(BotsRequest::Update {
            bot: bot.id,
            spec: bot.spec.clone(),
        })
        .await
        .unwrap()
    else {
        panic!("expected updated Bot");
    };
    let err = bots_for_trigger
        .start_bot_call(bot.id, "Prod down".to_owned(), "Prod is down.".to_owned())
        .await
        .unwrap_err();
    assert!(err.contains("Settings > Voice"), "{err}");

    let CallsResponse::VoiceSettings(saved) = client
        .request::<Calls>(CallsRequest::SaveVoiceSettings(Box::new(
            VoiceSettingsUpdate {
                enabled: true,
                tts_provider: VoiceProvider::FishAudio,
                stt_provider: SttProvider::Auto,
                fish_voice_id: Some("fish-voice-1".to_owned()),
                fish_model: Some("s2.1-pro".to_owned()),
                elevenlabs_voice_id: None,
                elevenlabs_model: None,
                mistral_voice_id: None,
                mistral_model: None,
                quiet_hours_enabled: false,
                quiet_hours_start: "22:00".to_owned(),
                quiet_hours_end: "08:00".to_owned(),
                max_call_duration_secs: 600,
                default_cooldown_secs: 300,
                fish_api_key: Some("secret-fish-key-123".to_owned()),
                elevenlabs_api_key: None,
                openai_api_key: None,
                mistral_api_key: None,
            },
        )))
        .await
        .unwrap()
    else {
        panic!("expected VoiceSettings");
    };
    assert!(saved.enabled);
    assert!(saved.has_fish_api_key);
    assert_eq!(
        host.vault_entry(FISH_API_KEY_VAULT_ENTRY).as_deref(),
        Some("secret-fish-key-123")
    );

    let CallsResponse::Voices(voices) = client
        .request::<Calls>(CallsRequest::ListVoices {
            provider: VoiceProvider::FishAudio,
        })
        .await
        .unwrap()
    else {
        panic!("expected Voices");
    };
    assert_eq!(voices.len(), 1);
    assert_eq!(voices[0].id, "fish-voice-1");

    let CallsResponse::Audio(sample) = client
        .request::<Calls>(CallsRequest::TestVoice {
            provider: VoiceProvider::FishAudio,
            voice_id: None,
            model: None,
            text: None,
        })
        .await
        .unwrap()
    else {
        panic!("expected Audio");
    };
    assert_eq!(sample.mime_type, "audio/mpeg");
    assert!(!sample.data.is_empty());

    let mut watch_client = Client::connect_unix(&socket).await.unwrap();
    let (watch_resp, mut call_events) = watch_client
        .request_stream::<Calls>(CallsRequest::Watch)
        .await
        .unwrap();
    assert_eq!(watch_resp, CallsResponse::Accepted);

    let ringing_msg = bots_for_trigger
        .start_bot_call(
            bot.id,
            "Deploy failed on prod".to_owned(),
            "**Heads up!** Prod deploy failed. Want me to roll back?".to_owned(),
        )
        .await
        .unwrap();
    assert!(ringing_msg.contains("ringing"), "{ringing_msg}");

    let CallEvent::Updated(ringing_snap) =
        tokio::time::timeout(Duration::from_secs(3), call_events.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
    assert_eq!(ringing_snap.state, CallState::Ringing);
    assert_eq!(ringing_snap.direction, CallDirection::OutboundBot);
    assert_eq!(
        ringing_snap.opening_line,
        "Heads up! Prod deploy failed. Want me to roll back?"
    );

    let call_id = ringing_snap.call_id.clone();
    assert!(host.notifications().iter().any(|n| matches!(
        &n.kind,
        BotNotificationKind::IncomingCall { call_id: cid, .. } if cid == &call_id
    )));

    let busy_err = bots_for_trigger
        .start_bot_call(bot.id, "Second call".to_owned(), "Hi".to_owned())
        .await
        .unwrap_err();
    assert!(busy_err.contains("already in progress"), "{busy_err}");

    let CallsResponse::CallAnswered {
        call: answered,
        opening_audio,
    } = client
        .request::<Calls>(CallsRequest::AnswerCall {
            call_id: call_id.clone(),
        })
        .await
        .unwrap()
    else {
        panic!("expected CallAnswered");
    };
    assert_eq!(answered.state, CallState::Active);
    assert!(opening_audio.is_some());

    let CallsResponse::TurnReply(reply) = client
        .request::<Calls>(CallsRequest::SendAudioTurn {
            call_id: call_id.clone(),
            mime_type: "audio/webm".to_owned(),
            audio: vec![1, 2, 3, 4, 5, 6],
        })
        .await
        .unwrap()
    else {
        panic!("expected TurnReply");
    };
    assert_eq!(reply.user_transcript, "How is production looking?");
    assert_eq!(
        reply.bot_text,
        "Production looks healthy now. Want me to keep monitoring?"
    );
    assert_eq!(reply.audio.mime_type, "audio/mpeg");
    assert!(!reply.audio.data.is_empty());

    let CallsResponse::CallEnded(ended) = client
        .request::<Calls>(CallsRequest::EndCall {
            call_id: call_id.clone(),
        })
        .await
        .unwrap()
    else {
        panic!("expected CallEnded");
    };
    assert_eq!(ended.state, CallState::Ended);
    assert_eq!(ended.end_reason, Some(CallEndReason::EndedByUser));
    assert_eq!(ended.turns.len(), 3);
    assert_eq!(ended.turns[1].speaker, CallSpeaker::User);

    let BotsResponse::History { messages, .. } = client
        .request::<Bots>(BotsRequest::History(bot.id))
        .await
        .unwrap()
    else {
        panic!("expected History");
    };
    let persisted_call = messages.iter().find_map(|msg| match msg.parts.as_slice() {
        [Part::Text(text)]
            if text.contains("Outgoing bot call") && text.contains("Transcript:") =>
        {
            Some(text.as_str())
        }
        _ => None,
    });
    let summary = persisted_call.expect("call transcript not persisted to chat history");
    assert!(summary.contains("How is production looking?"), "{summary}");
    assert!(
        summary.contains("Production looks healthy now."),
        "{summary}"
    );

    let cooldown_err = bots_for_trigger
        .start_bot_call(bot.id, "Another alert".to_owned(), "Check logs.".to_owned())
        .await
        .unwrap_err();
    assert!(cooldown_err.contains("cooldown"), "{cooldown_err}");

    mock_handle.abort();
    let _ = shutdown_tx.send(());
    let _ = server.await;
}

#[tokio::test(flavor = "multi_thread")]
async fn bot_call_decline_and_ring_timeout_transition_and_persist() {
    let temp = TempDir::new("call-decline-timeout");
    let log_path = temp.0.join("acp.log");
    let script = write_acp_script(&temp.0, true, &log_path);
    let providers_path = temp.0.join("providers.toml");
    std::fs::write(
        &providers_path,
        format!(
            r#"[capture]
label = "Capture"
command = ["{}"]
restricted = true
"#,
            script.display()
        ),
    )
    .unwrap();

    let (mock_url, mock_handle) = spawn_voice_mock_server().await;
    let socket = temp.0.join("daemon.sock");
    let host = TestHost::default();
    let bots = BotsService::open_with_voice_options(
        BotsConfig {
            state_dir: temp.0.join("bots"),
            providers_file: providers_path,
            mango_program: write_mango_wrapper(&temp.0),
            daemon_socket: socket.clone(),
            composio_base_url: None,
            mcp_home: None,
            task_poll_interval: None,
            compact_after: Duration::from_secs(600),
            compact_min_messages: DEFAULT_COMPACT_MIN_MESSAGES,
        },
        host,
        VoiceEndpoints {
            fish_base_url: mock_url,
            ..VoiceEndpoints::default()
        },
        Duration::from_millis(120),
    )
    .unwrap();
    let calls = bots.calls_service();
    let bots_for_trigger = bots.clone();
    let services = Services::new().with(bots).unwrap().with(calls).unwrap();
    let (shutdown_tx, shutdown_rx) = oneshot::channel();
    let server = tokio::spawn(serve_until(
        DaemonConfig {
            socket: socket.clone(),
            quic_port: None,
        },
        NoNetwork,
        services,
        async {
            let _ = shutdown_rx.await;
        },
    ));
    for _ in 0..300 {
        if socket.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    let mut client = Client::connect_unix(&socket).await.unwrap();
    let BotsResponse::Bot(bot) = client
        .request::<Bots>(BotsRequest::Create(BotSpec {
            name: "AlertBot".to_owned(),
            avatar: Avatar {
                shape: "circle".to_owned(),
                color: "#ef4444".to_owned(),
            },
            provider: "capture".to_owned(),
            model: None,
            effort: None,
            soul: String::new(),
            instructions: String::new(),
            turn_reminder: String::new(),
            calls_enabled: true,
            call_rules: "Call on alerts".to_owned(),
            voice_id: None,
            call_cooldown_secs: Some(0),
        }))
        .await
        .unwrap()
    else {
        panic!("expected Bot");
    };

    let saved = client
        .request::<Calls>(CallsRequest::SaveVoiceSettings(Box::new(
            VoiceSettingsUpdate {
                enabled: true,
                tts_provider: VoiceProvider::FishAudio,
                stt_provider: SttProvider::Auto,
                fish_voice_id: Some("voice-1".to_owned()),
                fish_model: None,
                elevenlabs_voice_id: None,
                elevenlabs_model: None,
                mistral_voice_id: None,
                mistral_model: None,
                quiet_hours_enabled: false,
                quiet_hours_start: "22:00".to_owned(),
                quiet_hours_end: "08:00".to_owned(),
                max_call_duration_secs: 300,
                default_cooldown_secs: 0,
                fish_api_key: Some("fish-secret-test".to_owned()),
                elevenlabs_api_key: None,
                openai_api_key: None,
                mistral_api_key: None,
            },
        )))
        .await
        .unwrap();
    assert!(matches!(saved, CallsResponse::VoiceSettings(_)));

    let mut watch_client = Client::connect_unix(&socket).await.unwrap();
    let (watch_resp, mut call_events) = watch_client
        .request_stream::<Calls>(CallsRequest::Watch)
        .await
        .unwrap();
    assert_eq!(watch_resp, CallsResponse::Accepted);

    let _ = bots_for_trigger
        .start_bot_call(
            bot.id,
            "Disk full".to_owned(),
            "Hey, disk is full.".to_owned(),
        )
        .await
        .unwrap();

    let CallEvent::Updated(ring1) =
        tokio::time::timeout(Duration::from_secs(2), call_events.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
    assert_eq!(ring1.state, CallState::Ringing);

    let CallsResponse::CallEnded(declined) = client
        .request::<Calls>(CallsRequest::DeclineCall {
            call_id: ring1.call_id.clone(),
        })
        .await
        .unwrap()
    else {
        panic!("expected CallEnded");
    };
    assert_eq!(declined.state, CallState::Ended);
    assert_eq!(declined.end_reason, Some(CallEndReason::Declined));

    let CallEvent::Updated(declined_ev) =
        tokio::time::timeout(Duration::from_secs(2), call_events.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
    assert_eq!(declined_ev.end_reason, Some(CallEndReason::Declined));

    let _ = bots_for_trigger
        .start_bot_call(
            bot.id,
            "Second alert".to_owned(),
            "Checking in on the second alert.".to_owned(),
        )
        .await
        .unwrap();

    let CallEvent::Updated(ring2) =
        tokio::time::timeout(Duration::from_secs(2), call_events.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
    assert_eq!(ring2.state, CallState::Ringing);

    let CallEvent::Updated(missed) =
        tokio::time::timeout(Duration::from_secs(2), call_events.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
    assert_eq!(missed.call_id, ring2.call_id);
    assert_eq!(missed.state, CallState::Ended);
    assert_eq!(missed.end_reason, Some(CallEndReason::Missed));

    let _ = shutdown_tx.send(());
    let _ = server.await;
    mock_handle.abort();
}

#[tokio::test(flavor = "multi_thread")]
async fn quiet_hours_blocks_unsolicited_calls_and_ignores_negated_call_requests() {
    let temp = TempDir::new("call-quiet-hours");
    let log_path = temp.0.join("acp.log");
    let script = write_acp_script(&temp.0, true, &log_path);
    let providers_path = temp.0.join("providers.toml");
    std::fs::write(
        &providers_path,
        format!(
            r#"[capture]
label = "Capture"
command = ["{}"]
restricted = true
"#,
            script.display()
        ),
    )
    .unwrap();

    let (mock_url, mock_handle) = spawn_voice_mock_server().await;
    let socket = temp.0.join("daemon.sock");
    let host = TestHost::default();
    let bots = BotsService::open_with_voice_options(
        BotsConfig {
            state_dir: temp.0.join("bots"),
            providers_file: providers_path,
            mango_program: write_mango_wrapper(&temp.0),
            daemon_socket: socket.clone(),
            composio_base_url: None,
            mcp_home: None,
            task_poll_interval: None,
            compact_after: Duration::from_secs(600),
            compact_min_messages: DEFAULT_COMPACT_MIN_MESSAGES,
        },
        host,
        VoiceEndpoints {
            fish_base_url: mock_url,
            ..VoiceEndpoints::default()
        },
        Duration::from_secs(30),
    )
    .unwrap();
    let calls = bots.calls_service();
    let bots_for_trigger = bots.clone();
    let services = Services::new().with(bots).unwrap().with(calls).unwrap();
    let (shutdown_tx, shutdown_rx) = oneshot::channel();
    let server = tokio::spawn(serve_until(
        DaemonConfig {
            socket: socket.clone(),
            quic_port: None,
        },
        NoNetwork,
        services,
        async {
            let _ = shutdown_rx.await;
        },
    ));
    for _ in 0..300 {
        if socket.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    let mut client = Client::connect_unix(&socket).await.unwrap();
    let BotsResponse::Bot(bot) = client
        .request::<Bots>(BotsRequest::Create(BotSpec {
            name: "QuietBot".to_owned(),
            avatar: Avatar {
                shape: "circle".to_owned(),
                color: "#22c55e".to_owned(),
            },
            provider: "capture".to_owned(),
            model: None,
            effort: None,
            soul: String::new(),
            instructions: String::new(),
            turn_reminder: String::new(),
            calls_enabled: true,
            call_rules: "Call only when asked".to_owned(),
            voice_id: None,
            call_cooldown_secs: Some(0),
        }))
        .await
        .unwrap()
    else {
        panic!("expected Bot");
    };

    let _ = client
        .request::<Calls>(CallsRequest::SaveVoiceSettings(Box::new(
            VoiceSettingsUpdate {
                enabled: true,
                tts_provider: VoiceProvider::FishAudio,
                stt_provider: SttProvider::Auto,
                fish_voice_id: Some("voice-1".to_owned()),
                fish_model: None,
                elevenlabs_voice_id: None,
                elevenlabs_model: None,
                mistral_voice_id: None,
                mistral_model: None,
                quiet_hours_enabled: true,
                quiet_hours_start: "00:00".to_owned(),
                quiet_hours_end: "23:59".to_owned(),
                max_call_duration_secs: 300,
                default_cooldown_secs: 0,
                fish_api_key: Some("fish-secret-test".to_owned()),
                elevenlabs_api_key: None,
                openai_api_key: None,
                mistral_api_key: None,
            },
        )))
        .await
        .unwrap();

    let blocked = bots_for_trigger
        .start_bot_call(
            bot.id,
            "Minor update".to_owned(),
            "Just checking in.".to_owned(),
        )
        .await
        .unwrap_err();
    assert!(blocked.contains("quiet hours"), "{blocked}");

    let (_, mut stream) = client
        .request_stream::<Bots>(BotsRequest::Send {
            bot: bot.id,
            text: "Please don't call me tonight, just send a message.".to_owned(),
            images: Vec::new(),
        })
        .await
        .unwrap();
    while let Some(ev) = stream.next().await {
        if matches!(ev.unwrap(), BotEvent::Finished | BotEvent::Failed(_)) {
            break;
        }
    }

    let still_blocked = bots_for_trigger
        .start_bot_call(
            bot.id,
            "Minor update".to_owned(),
            "Still trying.".to_owned(),
        )
        .await
        .unwrap_err();
    assert!(still_blocked.contains("quiet hours"), "{still_blocked}");

    let (_, mut stream2) = client
        .request_stream::<Bots>(BotsRequest::Send {
            bot: bot.id,
            text: "Actually call me right now.".to_owned(),
            images: Vec::new(),
        })
        .await
        .unwrap();
    while let Some(ev) = stream2.next().await {
        if matches!(ev.unwrap(), BotEvent::Finished | BotEvent::Failed(_)) {
            break;
        }
    }

    let allowed = bots_for_trigger
        .start_bot_call(
            bot.id,
            "Owner requested call".to_owned(),
            "Calling as requested.".to_owned(),
        )
        .await
        .unwrap();
    assert!(allowed.contains("ringing"), "{allowed}");

    let _ = shutdown_tx.send(());
    let _ = server.await;
    mock_handle.abort();
}

#[tokio::test]
async fn single_daemon_serves_calls_v1_and_v2_concurrently_and_preserves_mistral_settings() {
    let temp = TempDir::new("dual-calls");
    let (voice_url, mock_handle) = spawn_voice_mock_server().await;
    let log_path = temp.0.join("capture.jsonl");
    let script = write_acp_script(&temp.0, false, &log_path);
    let providers_path = temp.0.join("providers.toml");
    std::fs::write(
        &providers_path,
        format!(
            "[[provider]]\nid = \"capture\"\nlabel = \"Capture\"\ncommand = \"{}\"\ntransport = \"acp\"\nrestricted = true\nenabled = true\n",
            script.display()
        ),
    )
    .unwrap();

    let socket = temp.0.join("daemon.sock");
    let host = TestHost::default();
    let bots = BotsService::open_with_voice_options(
        BotsConfig {
            state_dir: temp.0.join("bots"),
            providers_file: providers_path,
            mango_program: write_mango_wrapper(&temp.0),
            daemon_socket: socket.clone(),
            composio_base_url: None,
            mcp_home: None,
            task_poll_interval: None,
            compact_after: Duration::from_secs(3600),
            compact_min_messages: DEFAULT_COMPACT_MIN_MESSAGES,
        },
        host,
        VoiceEndpoints {
            fish_base_url: voice_url.clone(),
            elevenlabs_base_url: voice_url.clone(),
            openai_base_url: voice_url.clone(),
            mistral_base_url: voice_url,
        },
        Duration::from_secs(30),
    )
    .unwrap();
    let calls_v2 = bots.calls_service();
    let calls_v1 = bots.calls_v1_service();
    let services = Services::new()
        .with(bots)
        .unwrap()
        .with(calls_v2)
        .unwrap()
        .with(calls_v1)
        .unwrap();
    let (shutdown_tx, shutdown_rx) = oneshot::channel();
    let server = tokio::spawn(serve_until(
        DaemonConfig {
            socket: socket.clone(),
            quic_port: None,
        },
        NoNetwork,
        services,
        async {
            let _ = shutdown_rx.await;
        },
    ));
    tokio::time::sleep(Duration::from_millis(80)).await;

    let mut v2_client = Client::connect_unix(&socket).await.unwrap();
    let mut v1_client = Client::connect_unix(&socket).await.unwrap();

    let saved_v2 = v2_client
        .request::<Calls>(CallsRequest::SaveVoiceSettings(Box::new(
            VoiceSettingsUpdate {
                enabled: true,
                tts_provider: VoiceProvider::Mistral,
                stt_provider: SttProvider::Auto,
                fish_voice_id: Some("fish-1".to_owned()),
                fish_model: Some("s2.1-pro".to_owned()),
                elevenlabs_voice_id: None,
                elevenlabs_model: None,
                mistral_voice_id: Some("en_paul_neutral".to_owned()),
                mistral_model: Some("voxtral-mini-tts-3".to_owned()),
                quiet_hours_enabled: false,
                quiet_hours_start: "22:00".to_owned(),
                quiet_hours_end: "08:00".to_owned(),
                max_call_duration_secs: 600,
                default_cooldown_secs: 300,
                fish_api_key: Some("fish-secret".to_owned()),
                elevenlabs_api_key: None,
                openai_api_key: None,
                mistral_api_key: Some("mistral-secret".to_owned()),
            },
        )))
        .await
        .unwrap();
    let CallsResponse::VoiceSettings(v2_settings) = saved_v2 else {
        panic!("expected v2 VoiceSettings");
    };
    assert_eq!(v2_settings.tts_provider, VoiceProvider::Mistral);
    assert_eq!(
        v2_settings.mistral_voice_id.as_deref(),
        Some("en_paul_neutral")
    );
    assert!(v2_settings.has_mistral_api_key);

    let fetched_v1 = v1_client
        .request::<CallsV1>(CallsRequestV1::GetVoiceSettings)
        .await
        .unwrap();
    let CallsResponseV1::VoiceSettings(v1_settings) = fetched_v1 else {
        panic!("expected v1 VoiceSettings");
    };
    assert!(v1_settings.enabled);
    assert_eq!(v1_settings.fish_voice_id.as_deref(), Some("fish-1"));
    assert!(v1_settings.has_fish_api_key);
    assert!(v1_settings.has_mistral_api_key);

    let updated_v1 = v1_client
        .request::<CallsV1>(CallsRequestV1::SaveVoiceSettings(Box::new(
            VoiceSettingsUpdateV1 {
                enabled: true,
                tts_provider: VoiceProviderV1::FishAudio,
                stt_provider: SttProvider::Auto,
                fish_voice_id: Some("fish-2".to_owned()),
                fish_model: Some("s2.1-pro".to_owned()),
                elevenlabs_voice_id: None,
                elevenlabs_model: None,
                quiet_hours_enabled: true,
                quiet_hours_start: "23:00".to_owned(),
                quiet_hours_end: "07:00".to_owned(),
                max_call_duration_secs: 450,
                default_cooldown_secs: 120,
                fish_api_key: None,
                elevenlabs_api_key: None,
                openai_api_key: None,
                mistral_api_key: None,
            },
        )))
        .await
        .unwrap();
    assert!(matches!(updated_v1, CallsResponseV1::VoiceSettings(_)));

    let reread_v2 = v2_client
        .request::<Calls>(CallsRequest::GetVoiceSettings)
        .await
        .unwrap();
    let CallsResponse::VoiceSettings(after_v1_save) = reread_v2 else {
        panic!("expected v2 VoiceSettings after v1 save");
    };
    assert_eq!(after_v1_save.tts_provider, VoiceProvider::Mistral);
    assert_eq!(after_v1_save.fish_voice_id.as_deref(), Some("fish-2"));
    assert_eq!(
        after_v1_save.mistral_voice_id.as_deref(),
        Some("en_paul_neutral")
    );
    assert_eq!(
        after_v1_save.mistral_model.as_deref(),
        Some("voxtral-mini-tts-3")
    );
    assert!(after_v1_save.has_mistral_api_key);

    let voices_v1 = v1_client
        .request::<CallsV1>(CallsRequestV1::ListVoices {
            provider: VoiceProviderV1::FishAudio,
        })
        .await
        .unwrap();
    let CallsResponseV1::Voices(voices) = voices_v1 else {
        panic!("expected v1 Voices");
    };
    assert_eq!(voices.len(), 1);
    assert_eq!(voices[0].id, "fish-voice-1");

    let _ = shutdown_tx.send(());
    let _ = server.await;
    mock_handle.abort();
}
