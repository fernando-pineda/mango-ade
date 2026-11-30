use std::fmt::Write;

use mango_protocol::bots::{BotSpec, ChatMessage, Model, Part, Role};
use mango_protocol::session::SessionInfo;
use serde_json::{Value, json};

pub(crate) const RECENT_MESSAGES: u32 = 20;
const RECENT_BYTES: usize = 8 * 1024;

pub(crate) fn system_prompt(spec: &BotSpec) -> String {
    let mut prompt = format!(
        "You are {}, a bot in mango, the owner's workspace for coding agents. You talk with the \
         owner in a chat. You act only through the mango tools: list the owner's agents, prompt \
         them, read and wait for their terminals, show artifacts in the chat, keep a memory, and \
         use your own browser display. You have no shell and no file access.",
        spec.name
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
        let speaker = match message.role {
            Role::User => "Owner",
            Role::Bot => "You",
        };
        let line = format!("{speaker}: {}", said.trim());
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
        collect_options(&option["options"], &mut models);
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

fn model_option(session: &Value) -> Option<&Value> {
    session["configOptions"]
        .as_array()?
        .iter()
        .find(|option| option["category"] == "model")
}

fn collect_options(options: &Value, models: &mut Vec<Model>) {
    for option in options.as_array().into_iter().flatten() {
        match (option["value"].as_str(), option["name"].as_str()) {
            (Some(id), Some(name)) => models.push(Model {
                id: id.to_owned(),
                name: name.to_owned(),
            }),
            _ => collect_options(&option["options"], models),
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
