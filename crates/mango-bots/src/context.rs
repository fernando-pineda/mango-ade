use std::fmt::Write;

use mango_protocol::bots::{Bot, ChatMessage, Effort, Model, Part, Role};
use mango_protocol::session::SessionInfo;
use serde_json::{Value, json};

pub(crate) const RECENT_MESSAGES: u32 = 20;
const RECENT_BYTES: usize = 8 * 1024;

pub(crate) fn system_prompt(bot: &Bot) -> String {
    let spec = &bot.spec;
    let mut prompt = format!(
        "You are {} (bot id: {}), a bot in mango, the owner's workspace for coding agents. You \
         talk with the owner in a chat. You act only through the mango tools: list the owner's \
         agents, delegate tasks to them with prompt_agent, read and wait for their terminals, \
         show artifacts in the chat, keep a memory, and use your own browser display. You have \
         no shell and no file access.\n\n\
         Non-blocking delegation: prompt_agent sends the task and returns immediately so you \
         stay free to assist the owner. Do not call wait_agent after delegating unless the owner \
         explicitly asks you to wait. Delegated agents are automatically instructed to report \
         back via `mango report {} \"<message>\"` only on critical events (failures, an opened \
         PR, or blockers), never intermediate progress updates.",
        spec.name, bot.id.0, bot.id.0
    );
    if !spec.soul.trim().is_empty() {
        write!(prompt, "\n\nYour personality:\n{}", spec.soul.trim()).ok();
    }
    if !spec.instructions.trim().is_empty() {
        write!(
            prompt,
            "\n\nThe owner's instructions:\n{}",
            spec.instructions.trim()
        )
        .ok();
    }
    prompt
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

pub(crate) fn with_reports(reports: &[ChatMessage], text: &str) -> String {
    let formatted = conversation(reports);
    if formatted.is_empty() {
        return text.to_owned();
    }
    format!("<mango-reports>\n{formatted}\n</mango-reports>\n\n{text}")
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

fn conversation(recent: &[ChatMessage]) -> String {
    let mut lines: Vec<String> = Vec::new();
    let mut used = 0;
    for message in recent.iter().rev() {
        let said: String = message
            .parts
            .iter()
            .filter_map(|part| match part {
                Part::Text(text) => Some(text.as_str()),
                Part::Reasoning(_) | Part::Tool { .. } => None,
            })
            .collect();
        if said.trim().is_empty() {
            continue;
        }
        let line = match &message.role {
            Role::User => format!("Owner: {}", said.trim()),
            Role::Bot => format!("You: {}", said.trim()),
            Role::Agent { session, name } => {
                format!("Agent {name} (#{}) reported: {}", session.0, said.trim())
            }
        };
        used += line.len();
        if used > RECENT_BYTES {
            break;
        }
        lines.push(line);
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
}
