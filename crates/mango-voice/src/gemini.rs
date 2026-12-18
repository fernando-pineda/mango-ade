use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};

pub const SEND_TO_AGENT: &str = "send_to_agent";
pub const CHECK_AGENT_STATUS: &str = "check_agent_status";
pub const STOP_AGENT: &str = "stop_agent";
pub const READ_RECENT_MESSAGES: &str = "read_recent_messages";

#[derive(Debug, Clone, PartialEq)]
pub struct FunctionCall {
    pub id: String,
    pub name: String,
    pub args: Value,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ServerMessage {
    SetupComplete,
    Audio(Vec<u8>),
    InputTranscript(String),
    OutputTranscript(String),
    Interrupted,
    TurnComplete,
    ToolCall(Vec<FunctionCall>),
    ToolCancel(Vec<String>),
    GoAway,
    Resumable(String),
}

pub fn setup(model: &str, voice: &str, instruction: &str, resume: Option<&str>) -> String {
    let mut resumption = json!({});
    if let Some(handle) = resume {
        resumption["handle"] = json!(handle);
    }
    json!({
        "setup": {
            "model": format!("models/{model}"),
            "generationConfig": {
                "responseModalities": ["AUDIO"],
                "speechConfig": {
                    "voiceConfig": {"prebuiltVoiceConfig": {"voiceName": voice}}
                }
            },
            "systemInstruction": {"parts": [{"text": instruction}]},
            "tools": [{"functionDeclarations": declarations()}],
            "inputAudioTranscription": {},
            "outputAudioTranscription": {},
            "sessionResumption": resumption,
            "contextWindowCompression": {"slidingWindow": {}}
        }
    })
    .to_string()
}

fn declarations() -> Value {
    json!([
        {
            "name": SEND_TO_AGENT,
            "behavior": "NON_BLOCKING",
            "description": "Send a request to the agent's real chat session. Use it for any real action: code or file work, running commands, starting or checking workers, research, or anything the agent must do. The message appears in the chat as if the owner typed it.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "message": {"type": "STRING", "description": "The full request for the agent, in the owner's words, with every detail they gave."}
                },
                "required": ["message"]
            }
        },
        {
            "name": CHECK_AGENT_STATUS,
            "description": "Check whether the agent is idle or working, which tools it is running now, how many messages wait in its queue, and the latest words of its current reply."
        },
        {
            "name": STOP_AGENT,
            "description": "Stop the agent's current turn. Use it only when the owner asks to stop or cancel what the agent is doing."
        },
        {
            "name": READ_RECENT_MESSAGES,
            "description": "Read the most recent messages of the agent's chat, oldest first.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "limit": {"type": "INTEGER", "description": "How many messages to read, from 1 to 20."}
                }
            }
        }
    ])
}

pub fn audio(pcm: &[u8]) -> String {
    json!({
        "realtimeInput": {
            "audio": {"mimeType": "audio/pcm;rate=16000", "data": STANDARD.encode(pcm)}
        }
    })
    .to_string()
}

pub fn text_turn(text: &str) -> String {
    json!({
        "clientContent": {
            "turns": [{"role": "user", "parts": [{"text": text}]}],
            "turnComplete": true
        }
    })
    .to_string()
}

pub fn tool_response(call: &FunctionCall, response: Value, silent: bool) -> String {
    let mut answer = json!({"id": call.id, "name": call.name, "response": response});
    if silent {
        answer["scheduling"] = json!("SILENT");
    }
    json!({"toolResponse": {"functionResponses": [answer]}}).to_string()
}

pub fn parse(frame: &[u8]) -> Result<Vec<ServerMessage>, String> {
    let value: Value = serde_json::from_slice(frame)
        .map_err(|error| format!("unreadable Gemini Live frame: {error}"))?;
    let mut out = Vec::new();
    if value.get("setupComplete").is_some() {
        out.push(ServerMessage::SetupComplete);
    }
    if let Some(content) = value.get("serverContent") {
        if let Some(parts) = content
            .pointer("/modelTurn/parts")
            .and_then(Value::as_array)
        {
            for data in parts
                .iter()
                .filter_map(|part| part.pointer("/inlineData/data").and_then(Value::as_str))
            {
                out.push(ServerMessage::Audio(STANDARD.decode(data).map_err(
                    |error| format!("unreadable Gemini Live audio: {error}"),
                )?));
            }
        }
        if let Some(text) = transcript(content, "inputTranscription") {
            out.push(ServerMessage::InputTranscript(text));
        }
        if let Some(text) = transcript(content, "outputTranscription") {
            out.push(ServerMessage::OutputTranscript(text));
        }
        if flag(content, "interrupted") {
            out.push(ServerMessage::Interrupted);
        }
        if flag(content, "turnComplete") {
            out.push(ServerMessage::TurnComplete);
        }
    }
    if let Some(calls) = value
        .pointer("/toolCall/functionCalls")
        .and_then(Value::as_array)
    {
        out.push(ServerMessage::ToolCall(
            calls
                .iter()
                .map(|call| FunctionCall {
                    id: text(call, "id"),
                    name: text(call, "name"),
                    args: call.get("args").cloned().unwrap_or_else(|| json!({})),
                })
                .collect(),
        ));
    }
    if let Some(ids) = value
        .pointer("/toolCallCancellation/ids")
        .and_then(Value::as_array)
    {
        out.push(ServerMessage::ToolCancel(
            ids.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect(),
        ));
    }
    if value.get("goAway").is_some() {
        out.push(ServerMessage::GoAway);
    }
    if let Some(update) = value.get("sessionResumptionUpdate")
        && flag(update, "resumable")
        && let Some(handle) = update.get("newHandle").and_then(Value::as_str)
    {
        out.push(ServerMessage::Resumable(handle.to_owned()));
    }
    Ok(out)
}

fn transcript(content: &Value, field: &str) -> Option<String> {
    content
        .get(field)
        .and_then(|value| value.get("text"))
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
}

fn flag(value: &Value, field: &str) -> bool {
    value.get(field).and_then(Value::as_bool).unwrap_or(false)
}

fn text(value: &Value, field: &str) -> String {
    value
        .get(field)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn setup_names_the_model_voice_instruction_tools_and_transcripts() {
        let setup: Value =
            serde_json::from_str(&setup("gemini-live-1", "Kore", "Be brief.", None)).unwrap();
        let setup = &setup["setup"];
        assert_eq!(setup["model"], "models/gemini-live-1");
        assert_eq!(
            setup["generationConfig"]["responseModalities"],
            json!(["AUDIO"])
        );
        assert_eq!(
            setup["generationConfig"]["speechConfig"]["voiceConfig"]["prebuiltVoiceConfig"]["voiceName"],
            "Kore"
        );
        assert_eq!(setup["systemInstruction"]["parts"][0]["text"], "Be brief.");
        assert_eq!(setup["inputAudioTranscription"], json!({}));
        assert_eq!(setup["outputAudioTranscription"], json!({}));
        assert_eq!(setup["sessionResumption"], json!({}));
        let names: Vec<&str> = setup["tools"][0]["functionDeclarations"]
            .as_array()
            .unwrap()
            .iter()
            .map(|tool| tool["name"].as_str().unwrap())
            .collect();
        assert_eq!(
            names,
            [
                SEND_TO_AGENT,
                CHECK_AGENT_STATUS,
                STOP_AGENT,
                READ_RECENT_MESSAGES
            ]
        );
    }

    #[test]
    fn setup_resumes_with_the_last_handle() {
        let setup: Value =
            serde_json::from_str(&setup("gemini-4-live", "Fola", "x", Some("h-1"))).unwrap();
        assert_eq!(setup["setup"]["sessionResumption"]["handle"], "h-1");
    }

    #[test]
    fn client_messages_use_the_live_field_names() {
        let audio: Value = serde_json::from_str(&audio(&[1, 0, 255, 127])).unwrap();
        assert_eq!(
            audio["realtimeInput"]["audio"]["mimeType"],
            "audio/pcm;rate=16000"
        );
        assert_eq!(
            audio["realtimeInput"]["audio"]["data"],
            STANDARD.encode([1, 0, 255, 127])
        );
        let turn: Value = serde_json::from_str(&text_turn("done")).unwrap();
        assert_eq!(turn["clientContent"]["turns"][0]["role"], "user");
        assert_eq!(
            turn["clientContent"]["turns"][0]["parts"][0]["text"],
            "done"
        );
        assert_eq!(turn["clientContent"]["turnComplete"], true);
        let call = FunctionCall {
            id: "c1".to_owned(),
            name: STOP_AGENT.to_owned(),
            args: json!({}),
        };
        let loud: Value =
            serde_json::from_str(&tool_response(&call, json!({"status": "ok"}), false)).unwrap();
        let answer = &loud["toolResponse"]["functionResponses"][0];
        assert_eq!(answer["id"], "c1");
        assert_eq!(answer["name"], STOP_AGENT);
        assert_eq!(answer["response"]["status"], "ok");
        assert!(answer.get("scheduling").is_none());
        let quiet: Value =
            serde_json::from_str(&tool_response(&call, json!({"status": "ok"}), true)).unwrap();
        assert_eq!(
            quiet["toolResponse"]["functionResponses"][0]["scheduling"],
            "SILENT"
        );
    }

    #[test]
    fn server_frames_become_messages_in_order() {
        let pcm = STANDARD.encode([9, 8, 7, 6]);
        let frame = json!({
            "serverContent": {
                "modelTurn": {"parts": [
                    {"inlineData": {"mimeType": "audio/pcm;rate=24000", "data": pcm}},
                    {"text": "ignored"},
                    {"inlineData": {"mimeType": "audio/pcm;rate=24000", "data": pcm}}
                ]},
                "inputTranscription": {"text": "hello"},
                "outputTranscription": {"text": "hi there"},
                "turnComplete": true
            }
        });
        assert_eq!(
            parse(frame.to_string().as_bytes()).unwrap(),
            [
                ServerMessage::Audio(vec![9, 8, 7, 6]),
                ServerMessage::Audio(vec![9, 8, 7, 6]),
                ServerMessage::InputTranscript("hello".to_owned()),
                ServerMessage::OutputTranscript("hi there".to_owned()),
                ServerMessage::TurnComplete,
            ]
        );
        assert_eq!(
            parse(br#"{"setupComplete":{}}"#).unwrap(),
            [ServerMessage::SetupComplete]
        );
        assert_eq!(
            parse(br#"{"serverContent":{"interrupted":true}}"#).unwrap(),
            [ServerMessage::Interrupted]
        );
        assert_eq!(
            parse(br#"{"goAway":{"timeLeft":"50s"}}"#).unwrap(),
            [ServerMessage::GoAway]
        );
        assert_eq!(
            parse(br#"{"sessionResumptionUpdate":{"newHandle":"h2","resumable":true}}"#).unwrap(),
            [ServerMessage::Resumable("h2".to_owned())]
        );
        assert_eq!(
            parse(br#"{"sessionResumptionUpdate":{"newHandle":"h3","resumable":false}}"#).unwrap(),
            []
        );
        assert_eq!(
            parse(br#"{"toolCallCancellation":{"ids":["a","b"]}}"#).unwrap(),
            [ServerMessage::ToolCancel(vec![
                "a".to_owned(),
                "b".to_owned()
            ])]
        );
        assert_eq!(
            parse(br#"{"usageMetadata":{"totalTokenCount":3}}"#).unwrap(),
            []
        );
        assert!(parse(b"not json").is_err());
    }

    #[test]
    fn tool_calls_keep_their_ids_names_and_args() {
        let frame = br#"{"toolCall":{"functionCalls":[
            {"id":"1","name":"send_to_agent","args":{"message":"run the tests"}},
            {"id":"2","name":"check_agent_status"}
        ]}}"#;
        assert_eq!(
            parse(frame).unwrap(),
            [ServerMessage::ToolCall(vec![
                FunctionCall {
                    id: "1".to_owned(),
                    name: SEND_TO_AGENT.to_owned(),
                    args: json!({"message": "run the tests"}),
                },
                FunctionCall {
                    id: "2".to_owned(),
                    name: CHECK_AGENT_STATUS.to_owned(),
                    args: json!({}),
                },
            ])]
        );
    }
}
