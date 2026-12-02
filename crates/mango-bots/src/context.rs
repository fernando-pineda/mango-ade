use std::fmt::Write;

use mango_protocol::bots::{
    Bot, BotSpec, ChatMessage, DEFAULT_INITIAL_INSTRUCTIONS, DEFAULT_TURN_REMINDER, Effort, Model,
    Part, Role,
};
use mango_protocol::session::SessionInfo;
use serde_json::{Value, json};

pub(crate) const RECENT_MESSAGES: u32 = 20;
const RECENT_BYTES: usize = 8 * 1024;
const COMPACTION_SUMMARY_BYTES: usize = 1536;
const COMPACTION_SNIPPET_CHARS: usize = 120;

pub(crate) fn system_prompt(bot: &Bot) -> String {
    let spec = &bot.spec;
    let mut prompt = format!(
        "You are {} (bot id: {}), a bot in mango, the owner's workspace for coding agents. You \
         talk with the owner in a chat. You can use the mango tools to list the owner's agents, \
         spawn new agent sessions in a project directory with create_agent, delegate tasks to them with \
         prompt_agent, read and wait for their terminals, close finished or unneeded agent sessions with \
         close_agent, search the web with web_search, read \
         public web pages with web_fetch, invoke connected Composio MCP tools (composio_list, \
         composio_execute), discover and message other bots across this machine and connected peer \
         machines (bots, message_bot), show artifacts in the chat, keep a memory, and use your own \
         browser display.\n\n\
         Autonomous delegation and tool use: whenever the owner asks to send, run, or delegate \
         a task, inspect available agents with agents first, then delegate to the right agent \
         via prompt_agent (non-blocking) or spawn a new top-level agent with create_agent when \
         no suitable agent exists yet, or handle the request directly with your own tools when \
         appropriate. prompt_agent sends the task and returns immediately so you stay \
         free to assist the owner. Do not call wait_agent after delegating unless the owner \
         explicitly asks you to wait. Delegated agents are automatically instructed to report \
         back via `mango report {} \"<message>\"` only on critical events (failures, an opened \
         PR, or blockers), never intermediate progress updates. If create_agent or prompt_agent \
         reports that an agent is blocked on an interactive workspace trust, permission, or login \
         prompt, immediately inform the owner with the prompt details instead of retrying blindly.",
        spec.name, bot.id.0, bot.id.0
    );
    if !spec.soul.trim().is_empty() {
        write!(prompt, "\n\nYour personality:\n{}", spec.soul.trim()).ok();
    }
    write!(
        prompt,
        "\n\nThe owner's instructions:\n{}",
        effective_instructions(spec)
    )
    .ok();
    prompt
}

pub(crate) fn effective_instructions(spec: &BotSpec) -> &str {
    let trimmed = spec.instructions.trim();
    if trimmed.is_empty() {
        DEFAULT_INITIAL_INSTRUCTIONS
    } else {
        trimmed
    }
}

pub(crate) fn effective_turn_reminder(spec: &BotSpec) -> &str {
    let trimmed = spec.turn_reminder.trim();
    if trimmed.is_empty() {
        DEFAULT_TURN_REMINDER
    } else {
        trimmed
    }
}

pub(crate) fn with_turn_reminder(spec: &BotSpec, text: &str) -> String {
    let reminder = effective_turn_reminder(spec);
    if text.is_empty() {
        format!("<mango-reminder>\n{reminder}\n</mango-reminder>")
    } else {
        format!("<mango-reminder>\n{reminder}\n</mango-reminder>\n\n{text}")
    }
}

pub(crate) fn delegation_prompt(bot: &Bot, text: &str) -> String {
    format!(
        "{text}\n\n\
         [Delegated by Mango bot \"{}\" (id: {}). Report back ONLY on critical events \
         (failure, PR opened, or blocker; never send intermediate progress updates) using: \
         mango report {} \"<message>\"]",
        bot.spec.name, bot.id.0, bot.id.0
    )
}

const REPORT_INSTRUCTION: &str = "A delegated agent sent the report above. Give the owner a \
    concise update in chat and take follow-up action only if needed. If the agent is waiting for \
    interactive approval or input, immediately share the exact prompt with the owner and ask how \
    to proceed. Do not re-delegate the same task or create an unnecessary loop.";

const PEER_BOT_INSTRUCTION: &str = "Another bot sent the message above. Handle the request or \
    give the owner a concise update in chat, and reply via message_bot only when a reply is \
    needed so you do not create a loop.";

pub(crate) fn with_reports(reports: &[ChatMessage], text: &str) -> String {
    let formatted = conversation(reports);
    if formatted.is_empty() {
        return text.to_owned();
    }
    format!("<mango-reports>\n{formatted}\n</mango-reports>\n\n{text}")
}

pub(crate) fn report_prompt(reports: &[ChatMessage]) -> String {
    let has_peer_bot = reports
        .iter()
        .any(|message| matches!(message.role, Role::PeerBot { .. }));
    let instruction = if has_peer_bot {
        PEER_BOT_INSTRUCTION
    } else {
        REPORT_INSTRUCTION
    };
    with_reports(reports, instruction)
}

pub(crate) fn without_unseen(recent: &[ChatMessage], unseen: &[ChatMessage]) -> Vec<ChatMessage> {
    let mut filtered = recent.to_vec();
    for report in unseen {
        if let Some(pos) = filtered.iter().rposition(|message| message == report) {
            filtered.remove(pos);
        }
    }
    filtered
}

pub(crate) fn system_prompt_mode(initialized: &Value) -> Option<&'static str> {
    let capability = &initialized["agentCapabilities"]["sessionCapabilities"]["systemPrompt"];
    if !capability.is_object() {
        return None;
    }
    Some(if capability["mode"]["override"].is_object() {
        "override"
    } else {
        "append"
    })
}

pub(crate) fn first_prompt(
    system: Option<&str>,
    memory: &[String],
    recent: &[ChatMessage],
    text: &str,
) -> String {
    let mut context = String::new();
    if let Some(system) = system {
        writeln!(context, "{system}\n").ok();
    }
    if !memory.is_empty() {
        context.push_str("Your memory (forget takes the number):\n");
        for (number, item) in memory.iter().enumerate() {
            writeln!(context, "{}. {item}", number + 1).ok();
        }
        context.push('\n');
    }
    let conversation = conversation(recent);
    if !conversation.is_empty() {
        writeln!(context, "The conversation so far:\n{conversation}").ok();
    }
    if context.is_empty() {
        return text.to_owned();
    }
    format!("<mango-context>\n{}</mango-context>\n\n{text}", context)
}

pub(crate) fn compaction_summary(
    previous: Option<&ChatMessage>,
    messages: &[ChatMessage],
) -> String {
    let mut snippets = Vec::new();
    for message in messages {
        let text = collapse_whitespace(&message_text(message));
        if text.is_empty() {
            continue;
        }
        let excerpt = truncate_chars(&text, COMPACTION_SNIPPET_CHARS);
        let item = match &message.role {
            Role::User => format!("Owner: {excerpt}"),
            Role::Bot => format!("Bot: {excerpt}"),
            Role::Agent { name, .. } => format!("Agent {name}: {excerpt}"),
            Role::PeerBot { place, name, .. } => format!("Bot {name} ({place}): {excerpt}"),
            Role::Compaction => continue,
        };
        snippets.push(item);
    }
    let count = messages.len();
    let mut summary = if snippets.is_empty() {
        format!("Compacted {count} messages after inactivity")
    } else {
        format!(
            "Compacted {count} messages after inactivity: {}",
            snippets.join("; ")
        )
    };
    if let Some(previous) = previous {
        let prior = collapse_whitespace(&message_text(previous));
        if !prior.is_empty() {
            let prior = truncate_chars(&prior, 240);
            summary.push_str(" | Earlier: ");
            summary.push_str(&prior);
        }
    }
    truncate_bytes(&summary, COMPACTION_SUMMARY_BYTES)
}

fn image_label(name: Option<&str>, mime_type: &str) -> String {
    match name.map(str::trim).filter(|value| !value.is_empty()) {
        Some(name) => format!("[image: {name} ({mime_type})]"),
        None => format!("[image ({mime_type})]"),
    }
}

fn video_label(name: Option<&str>, mime_type: &str, size: u64, attachment_id: &str) -> String {
    let path = format!("attachments/{attachment_id}");
    match name.map(str::trim).filter(|value| !value.is_empty()) {
        Some(name) => format!("[video: {name} ({mime_type}, {size} bytes, {path})]"),
        None => format!("[video ({mime_type}, {size} bytes, {path})]"),
    }
}

fn message_text(message: &ChatMessage) -> String {
    let mut chunks = Vec::new();
    for part in &message.parts {
        match part {
            Part::Text(text) if !text.is_empty() => chunks.push(text.clone()),
            Part::Image {
                name, mime_type, ..
            } => chunks.push(image_label(name.as_deref(), mime_type)),
            Part::Video {
                name,
                mime_type,
                size,
                attachment_id,
            } => chunks.push(video_label(
                name.as_deref(),
                mime_type,
                *size,
                attachment_id,
            )),
            Part::Text(_) | Part::Reasoning(_) | Part::Tool { .. } => {}
        }
    }
    chunks.join("\n")
}

fn collapse_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    let mut chars = text.chars();
    let prefix: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{prefix}...")
    } else {
        prefix
    }
}

fn truncate_bytes(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_owned();
    }
    let target = max_bytes.saturating_sub(3);
    let mut end = target;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}...", &text[..end])
}

fn conversation(recent: &[ChatMessage]) -> String {
    let mut lines: Vec<String> = Vec::new();
    let mut used = 0;
    for message in recent.iter().rev() {
        let said = message_text(message);
        let trimmed = said.trim();
        if trimmed.is_empty() {
            continue;
        }
        let is_compaction = matches!(message.role, Role::Compaction);
        let line = match &message.role {
            Role::User => format!("Owner: {trimmed}"),
            Role::Bot => format!("You: {trimmed}"),
            Role::Agent { session, name, .. } => {
                format!("Agent {name} (#{}) reported: {trimmed}", session.0)
            }
            Role::PeerBot { place, bot, name } => {
                format!("Bot {name} ({place}:{}) sent: {trimmed}", bot.0)
            }
            Role::Compaction => format!("Previous conversation summary: {trimmed}"),
        };
        used += line.len();
        if used > RECENT_BYTES && !lines.is_empty() {
            break;
        }
        lines.push(line);
        if is_compaction {
            break;
        }
    }
    lines.reverse();
    lines.join("\n")
}

pub(crate) fn models(session: &Value) -> Vec<Model> {
    if let Some(option) = model_option(session) {
        let mut models = Vec::new();
        collect_choices(&option["options"], &mut models, |id, name| Model {
            id,
            name,
        });
        return models;
    }
    session["models"]["availableModels"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|model| {
            Some(Model {
                id: model["modelId"].as_str()?.to_owned(),
                name: model["name"].as_str()?.to_owned(),
            })
        })
        .collect()
}

pub(crate) fn efforts(session: &Value) -> Vec<Effort> {
    let Some(option) = effort_option(session) else {
        return Vec::new();
    };
    let mut efforts = Vec::new();
    collect_choices(&option["options"], &mut efforts, |id, name| Effort {
        id,
        name,
    });
    efforts
}

fn model_option(session: &Value) -> Option<&Value> {
    session["configOptions"]
        .as_array()?
        .iter()
        .find(|option| option["category"] == "model")
}

fn effort_option(session: &Value) -> Option<&Value> {
    let options = session["configOptions"].as_array()?;
    let is_effort_key = |value: Option<&str>| {
        matches!(
            value,
            Some("thought_level" | "thinking" | "reasoning_effort" | "effort")
        )
    };
    options
        .iter()
        .find(|option| is_effort_key(option["category"].as_str()))
        .or_else(|| {
            options
                .iter()
                .find(|option| is_effort_key(option["id"].as_str()))
        })
}

fn collect_choices<T>(
    options: &Value,
    into: &mut Vec<T>,
    mut build: impl FnMut(String, String) -> T,
) {
    collect_choices_inner(options, into, &mut build);
}

fn collect_choices_inner<T>(
    options: &Value,
    into: &mut Vec<T>,
    build: &mut impl FnMut(String, String) -> T,
) {
    for option in options.as_array().into_iter().flatten() {
        match (option["value"].as_str(), option["name"].as_str()) {
            (Some(id), Some(name)) => into.push(build(id.to_owned(), name.to_owned())),
            _ => collect_choices_inner(&option["options"], into, build),
        }
    }
}

pub(crate) fn model_choice(
    session: &Value,
    session_id: &str,
    model: &str,
) -> Option<(&'static str, Value)> {
    if let Some(option) = model_option(session) {
        return Some((
            "session/set_config_option",
            json!({ "sessionId": session_id, "configId": option["id"], "value": model }),
        ));
    }
    session["models"].is_object().then(|| {
        (
            "session/set_model",
            json!({ "sessionId": session_id, "modelId": model }),
        )
    })
}

pub(crate) fn effort_choice(
    session: &Value,
    session_id: &str,
    effort: &str,
) -> Option<(&'static str, Value)> {
    let option = effort_option(session)?;
    Some((
        "session/set_config_option",
        json!({ "sessionId": session_id, "configId": option["id"], "value": effort }),
    ))
}

pub(crate) fn agents(sessions: &[SessionInfo]) -> String {
    let listed: Vec<Value> = sessions
        .iter()
        .map(|session| {
            json!({
                "id": session.id.0,
                "name": session.name,
                "parent": session.parent.map(|parent| parent.0),
                "program": session.program.clone().or_else(|| session.command.first().cloned()),
                "directory": session.cwd,
                "status": session.status.as_ref().map(|status| json!({
                    "state": format!("{:?}", status.state).to_lowercase(),
                    "text": status.text,
                })),
            })
        })
        .collect();
    Value::Array(listed).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn models_come_from_the_model_config_option_or_the_model_list() {
        let configured = json!({ "configOptions": [
            { "id": "mode", "category": "mode", "options": [{ "value": "x", "name": "X" }] },
            { "id": "model", "category": "model", "options": [
                { "value": "a", "name": "A" },
                { "group": "more", "options": [{ "value": "b", "name": "B" }] },
            ]},
        ]});
        let ids: Vec<String> = models(&configured)
            .into_iter()
            .map(|model| model.id)
            .collect();
        assert_eq!(ids, ["a", "b"]);
        assert_eq!(
            model_choice(&configured, "s", "b").unwrap().1,
            json!({ "sessionId": "s", "configId": "model", "value": "b" })
        );

        let listed = json!({ "models": { "availableModels": [{ "modelId": "m", "name": "M" }] } });
        assert_eq!(models(&listed)[0].id, "m");
        assert_eq!(
            model_choice(&listed, "s", "m").unwrap().0,
            "session/set_model"
        );
        assert!(model_choice(&json!({}), "s", "m").is_none());
    }

    #[test]
    fn efforts_come_from_thought_level_or_thinking_config_options() {
        let thought = json!({ "configOptions": [
            { "id": "thought_level", "category": "thought_level", "options": [
                { "value": "low", "name": "Low" },
                { "value": "high", "name": "High" },
            ]},
        ]});
        assert_eq!(
            efforts(&thought),
            vec![
                Effort {
                    id: "low".to_owned(),
                    name: "Low".to_owned()
                },
                Effort {
                    id: "high".to_owned(),
                    name: "High".to_owned()
                },
            ]
        );
        assert_eq!(
            effort_choice(&thought, "s", "high"),
            Some((
                "session/set_config_option",
                json!({ "sessionId": "s", "configId": "thought_level", "value": "high" }),
            ))
        );

        let thinking = json!({ "configOptions": [
            { "id": "thinking", "category": "thinking", "options": [
                { "value": "off", "name": "Off" },
                { "value": "high", "name": "High" },
            ]},
        ]});
        assert_eq!(efforts(&thinking).len(), 2);
        assert_eq!(
            effort_choice(&thinking, "s", "off"),
            Some((
                "session/set_config_option",
                json!({ "sessionId": "s", "configId": "thinking", "value": "off" }),
            ))
        );
        assert!(efforts(&json!({})).is_empty());
        assert!(effort_choice(&json!({}), "s", "high").is_none());
    }

    #[test]
    fn the_first_prompt_carries_memory_and_the_recent_conversation() {
        let recent = vec![
            ChatMessage {
                role: Role::User,
                parts: vec![Part::Text("hello".to_owned())],
                sent_at_ms: 1,
            },
            ChatMessage {
                role: Role::Bot,
                parts: vec![
                    Part::Reasoning("hmm".to_owned()),
                    Part::Text("hi".to_owned()),
                ],
                sent_at_ms: 2,
            },
        ];
        let prompt = first_prompt(None, &["likes tea".to_owned()], &recent, "next");
        assert!(prompt.contains("1. likes tea"));
        assert!(prompt.contains("Owner: hello\nYou: hi"));
        assert!(!prompt.contains("hmm"));
        assert!(prompt.ends_with("\n\nnext"));
        assert_eq!(first_prompt(None, &[], &[], "only"), "only");
    }

    #[test]
    fn conversation_stops_at_the_latest_compaction_summary() {
        let recent = vec![
            ChatMessage {
                role: Role::User,
                parts: vec![Part::Text("old secret before compaction".to_owned())],
                sent_at_ms: 1,
            },
            ChatMessage {
                role: Role::Compaction,
                parts: vec![Part::Text(
                    "Compacted 4 messages after inactivity: auth fix".to_owned(),
                )],
                sent_at_ms: 2,
            },
            ChatMessage {
                role: Role::User,
                parts: vec![Part::Text("follow up".to_owned())],
                sent_at_ms: 3,
            },
        ];
        let prompt = first_prompt(None, &[], &recent, "now");
        assert!(prompt.contains(
            "Previous conversation summary: Compacted 4 messages after inactivity: auth fix"
        ));
        assert!(prompt.contains("Owner: follow up"));
        assert!(!prompt.contains("old secret before compaction"));
    }

    #[test]
    fn report_prompt_and_without_unseen_format_cleanly_without_duplication() {
        let older = ChatMessage {
            role: Role::User,
            parts: vec![Part::Text("Delegate auth".to_owned())],
            sent_at_ms: 1,
        };
        let report = ChatMessage {
            role: Role::Agent {
                session: mango_protocol::session::SessionId(12),
                name: "worker".to_owned(),
                program: None,
            },
            parts: vec![Part::Text("PR #42 opened".to_owned())],
            sent_at_ms: 2,
        };
        let recent = vec![older.clone(), report.clone()];
        let unseen = vec![report.clone()];
        let prior = without_unseen(&recent, &unseen);
        assert_eq!(prior, vec![older]);

        let prompt = first_prompt(None, &[], &prior, &report_prompt(&unseen));
        assert!(prompt.contains("Owner: Delegate auth"));
        assert!(prompt.contains(
            "<mango-reports>\nAgent worker (#12) reported: PR #42 opened\n</mango-reports>"
        ));
        assert!(prompt.contains("concise update"));
        assert_eq!(prompt.matches("PR #42 opened").count(), 1);
    }

    #[test]
    fn first_prompt_and_compaction_format_image_parts_without_raw_base64() {
        let raw = b"not-for-raw-dump-png-bytes".to_vec();
        let recent = vec![ChatMessage {
            role: Role::User,
            parts: vec![
                Part::Image {
                    mime_type: "image/png".to_owned(),
                    name: Some("error.png".to_owned()),
                    data: raw,
                },
                Part::Text("Why did this fail?".to_owned()),
            ],
            sent_at_ms: 1,
        }];
        let prompt = first_prompt(None, &[], &recent, "follow up");
        assert!(prompt.contains("[image: error.png (image/png)]"));
        assert!(prompt.contains("Why did this fail?"));
        assert!(!prompt.contains("bm90LWZvci1yYXctZHVtcA"));

        let summary = compaction_summary(None, &recent);
        assert!(summary.contains("error.png"));
        assert!(!summary.contains("bm90LWZvci1yYXctZHVtcA"));
    }

    #[test]
    fn first_prompt_and_compaction_format_video_parts_with_workspace_path() {
        let recent = vec![ChatMessage {
            role: Role::User,
            parts: vec![
                Part::Video {
                    mime_type: "video/mp4".to_owned(),
                    name: Some("repro.mp4".to_owned()),
                    size: 4096,
                    attachment_id: "1700-0-repro.mp4".to_owned(),
                },
                Part::Text("Check frame 12".to_owned()),
            ],
            sent_at_ms: 1,
        }];
        let prompt = first_prompt(None, &[], &recent, "follow up");
        assert!(
            prompt.contains(
                "[video: repro.mp4 (video/mp4, 4096 bytes, attachments/1700-0-repro.mp4)]"
            )
        );
        assert!(prompt.contains("Check frame 12"));

        let summary = compaction_summary(None, &recent);
        assert!(summary.contains("repro.mp4"));
    }

    #[test]
    fn system_prompt_falls_back_to_default_initial_instructions_and_honors_custom_override() {
        let mut bot = Bot {
            id: mango_protocol::bots::BotId(7),
            spec: BotSpec {
                name: "Ops".to_owned(),
                avatar: mango_protocol::bots::Avatar {
                    shape: "mug".to_owned(),
                    color: "#ff6a1a".to_owned(),
                },
                provider: "demo".to_owned(),
                model: None,
                effort: None,
                soul: String::new(),
                instructions: "   ".to_owned(),
                turn_reminder: String::new(),
            },
        };
        let default_prompt = system_prompt(&bot);
        assert!(default_prompt.contains(DEFAULT_INITIAL_INSTRUCTIONS));
        for capability in [
            "composio_list",
            "composio_execute",
            "Automated tasks",
            "create_agent",
            "prompt_agent",
            "read_agent",
            "wait_agent",
            "close_agent",
            "mango report",
            "web_search",
            "web_fetch",
            "browser_open",
            "screenshot",
            "computer",
            "show_artifact",
            "remember",
            "forget",
            "bots",
            "message_bot",
        ] {
            assert!(
                default_prompt.contains(capability),
                "missing capability {capability}: {default_prompt}"
            );
        }

        bot.spec.instructions = "Only summarize release notes.".to_owned();
        let custom_prompt = system_prompt(&bot);
        assert!(custom_prompt.contains("Only summarize release notes."));
        assert!(!custom_prompt.contains(DEFAULT_INITIAL_INSTRUCTIONS));
    }

    #[test]
    fn with_turn_reminder_uses_default_with_override_clause_and_honors_custom_reminder() {
        let mut spec = BotSpec {
            name: "Ops".to_owned(),
            avatar: mango_protocol::bots::Avatar {
                shape: "mug".to_owned(),
                color: "#ff6a1a".to_owned(),
            },
            provider: "demo".to_owned(),
            model: None,
            effort: None,
            soul: String::new(),
            instructions: String::new(),
            turn_reminder: String::new(),
        };
        let default_wrapped = with_turn_reminder(&spec, "check tests");
        assert!(default_wrapped.contains("<mango-reminder>"));
        assert!(default_wrapped.contains(DEFAULT_TURN_REMINDER));
        assert!(default_wrapped.contains(
            "If the owner explicitly instructs you to do something directly, do it directly — the user's explicit instructions take priority over this preference."
        ));
        assert!(default_wrapped.ends_with("\n\ncheck tests"));

        let empty_body = with_turn_reminder(&spec, "");
        assert_eq!(
            empty_body,
            format!("<mango-reminder>\n{DEFAULT_TURN_REMINDER}\n</mango-reminder>")
        );

        spec.turn_reminder = "Always respond in haiku unless told otherwise.".to_owned();
        let custom_wrapped = with_turn_reminder(&spec, "status");
        assert!(custom_wrapped.contains("Always respond in haiku unless told otherwise."));
        assert!(!custom_wrapped.contains(DEFAULT_TURN_REMINDER));
        assert!(custom_wrapped.ends_with("\n\nstatus"));

        let legacy_json = json!({
            "name": "Legacy",
            "avatar": { "shape": "mug", "color": "#ff6a1a" },
            "provider": "demo",
            "model": null,
            "effort": null,
            "soul": "",
            "instructions": ""
        });
        let legacy_spec: BotSpec = serde_json::from_value(legacy_json).unwrap();
        assert_eq!(legacy_spec.turn_reminder, "");
    }
}
