use std::fmt::Write;

use mango_protocol::bots::{Bot, ChatMessage, Outcome, Part, SessionOptions};
use mango_protocol::session::SessionInfo;

use crate::context;

const FAST_MODELS: &[&str] = &["haiku", "flash", "mini", "lite", "fast"];
const LOW_EFFORTS: &[&str] = &["low", "minimal"];
const SAID_CHARS: usize = 1500;
const THOUGHT_CHARS: usize = 400;
const TOOL_CHARS: usize = 160;
const MAX_TOOLS: usize = 12;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Classified {
    Answer(String),
    Queue(String),
}

pub(crate) struct Snapshot<'a> {
    pub bot: &'a Bot,
    pub recent: Option<&'a [ChatMessage]>,
    pub request: Option<&'a str>,
    pub parts: &'a [Part],
    pub workers: &'a [SessionInfo],
    pub queued: &'a [String],
    pub text: &'a str,
    pub attachments: &'a [String],
}

pub(crate) fn prompt(snapshot: &Snapshot<'_>) -> String {
    let Snapshot {
        bot,
        recent,
        request,
        parts,
        workers,
        queued,
        text,
        attachments,
    } = snapshot;
    let mut out = format!(
        "<mango-side>\nYou are {name}, the owner's persistent agent. Your persona: {soul}\n\n\
         Your main session is busy with a task and keeps working while you answer. You are its \
         quick side responder: you have no tools and cannot run, read or change anything; you only \
         reply in the chat, in the owner's language, using the context below.\n\n\
         Voice:\n{voice}\n\n\
         Pick one action for the owner's message:\n\
         - answer: only a question that the conversation and the current task shown below already \
         answer completely, with no tool use and no future action, such as how the task is going or \
         what you said earlier. Answer it directly in the present or past tense; never promise to \
         look, check or do anything later. The main session does not see an answer.\n\
         - queue: everything else. Any request to check, verify, look up, inspect or run something, \
         to test whether a command, CLI or tool works or is available, to change or build \
         something, or to do any work at all, even a quick one or one phrased as a question. Reply \
         with one short sentence that it will be done right after the current task, without \
         claiming a result you do not have; the main session does it next with its tools.\n\
         A message that mixes a question and a request is queue. When unsure, pick queue.{forced}\n\n\
         Format: the first line is exactly answer or queue, then a blank line, then your reply to the \
         owner.\n",
        name = bot.spec.name,
        soul = bot.spec.soul.trim(),
        voice = context::VOICE_RULES.join("\n"),
        forced = if attachments.is_empty() {
            ""
        } else {
            " The message has attachments, so pick queue."
        },
    );
    if let Some(recent) = recent {
        let conversation = context::conversation(recent);
        if !conversation.is_empty() {
            let _ = write!(out, "\n<conversation>\n{conversation}\n</conversation>\n");
        }
    }
    out.push_str("\n<current-task>\n");
    if let Some(request) = request.filter(|request| !request.trim().is_empty()) {
        let _ = writeln!(out, "Request: {}", request.trim());
    }
    out.push_str(&progress(parts));
    if !workers.is_empty() {
        let _ = writeln!(out, "Workers: {}", context::agents(workers));
    }
    for item in *queued {
        let _ = writeln!(out, "Queued for after this task: {}", item.trim());
    }
    out.push_str("</current-task>\n</mango-side>\n\n<owner-message>\n");
    out.push_str(text.trim());
    if !attachments.is_empty() {
        let _ = write!(out, "\nAttachments: {}", attachments.join(", "));
    }
    out.push_str("\n</owner-message>");
    out
}

fn progress(parts: &[Part]) -> String {
    let said = parts
        .iter()
        .filter_map(|part| match part {
            Part::Text(text) => Some(text.as_str()),
            _ => None,
        })
        .collect::<String>();
    let thought = parts.iter().rev().find_map(|part| match part {
        Part::Reasoning(text) if !text.trim().is_empty() => Some(text.as_str()),
        _ => None,
    });
    let tools = parts
        .iter()
        .filter_map(|part| match part {
            Part::Tool {
                action, outcome, ..
            } => Some((action, outcome)),
            _ => None,
        })
        .collect::<Vec<_>>();
    let mut out = String::new();
    if !said.trim().is_empty() {
        let _ = writeln!(out, "Said so far: {}", tail(said.trim(), SAID_CHARS));
    }
    if let Some(thought) = thought {
        let _ = writeln!(
            out,
            "Latest thinking: {}",
            tail(thought.trim(), THOUGHT_CHARS)
        );
    }
    let skipped = tools.len().saturating_sub(MAX_TOOLS);
    if skipped > 0 {
        let _ = writeln!(out, "Tool calls: {skipped} earlier ones finished");
    }
    for (action, outcome) in tools.into_iter().skip(skipped) {
        let call = serde_json::to_string(action).unwrap_or_default();
        let status = match outcome {
            None => "running",
            Some(Outcome::Failed(_)) => "failed",
            Some(_) => "done",
        };
        let _ = writeln!(out, "Tool call ({status}): {}", head(&call, TOOL_CHARS));
    }
    if out.is_empty() {
        out.push_str("No progress yet: the task just started.\n");
    }
    out
}

fn tail(text: &str, max_chars: usize) -> String {
    let count = text.chars().count();
    if count <= max_chars {
        return text.to_owned();
    }
    format!(
        "...{}",
        text.chars().skip(count - max_chars).collect::<String>()
    )
}

fn head(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_owned();
    }
    format!("{}...", text.chars().take(max_chars).collect::<String>())
}

pub(crate) fn parse(reply: &str) -> Option<Classified> {
    let reply = reply.trim();
    if reply.is_empty() {
        return None;
    }
    let (first, rest) = reply.split_once('\n').unwrap_or((reply, ""));
    let cleaned = first
        .trim()
        .trim_matches(|c: char| matches!(c, '*' | '`' | '#' | '_' | '[' | ']' | '>' | ' '))
        .to_lowercase();
    let cleaned = cleaned
        .strip_prefix("action")
        .map_or(cleaned.as_str(), |label| {
            label.trim_start_matches([':', ' '])
        });
    for (label, build) in [
        ("answer", Classified::Answer as fn(String) -> Classified),
        ("queue", Classified::Queue),
    ] {
        let Some(after) = cleaned.strip_prefix(label) else {
            continue;
        };
        if after.starts_with(|c: char| c.is_alphanumeric()) {
            continue;
        }
        let inline = first
            .split_once(':')
            .map(|(_, inline)| inline.trim_matches(|c: char| matches!(c, '*' | ' ')))
            .filter(|_| {
                !after
                    .trim_matches(|c: char| matches!(c, '*' | '`' | '_' | ']' | ' '))
                    .is_empty()
            })
            .unwrap_or_default();
        let body = format!("{inline}\n{}", rest.trim()).trim().to_owned();
        return (!body.is_empty()).then(|| build(body));
    }
    Some(Classified::Queue(reply.to_owned()))
}

pub(crate) fn fast_choices(options: &SessionOptions) -> (Option<String>, Option<String>) {
    let tokens = |text: &str| {
        text.to_lowercase()
            .split(|c: char| !c.is_alphanumeric())
            .map(str::to_owned)
            .collect::<Vec<_>>()
    };
    let model = FAST_MODELS.iter().find_map(|keyword| {
        let matching = options
            .models
            .iter()
            .filter(|model| {
                let words = [tokens(&model.id), tokens(&model.name)].concat();
                words.iter().any(|word| word == keyword)
                    && !words.iter().any(|word| word == "image")
            })
            .collect::<Vec<_>>();
        matching
            .iter()
            .find(|model| {
                tokens(&model.id)
                    .iter()
                    .any(|word| LOW_EFFORTS.contains(&word.as_str()))
            })
            .or_else(|| matching.first())
            .map(|model| model.id.clone())
    });
    let effort = LOW_EFFORTS.iter().find_map(|wanted| {
        options
            .efforts
            .iter()
            .find(|effort| effort.id == *wanted)
            .map(|effort| effort.id.clone())
    });
    (model, effort)
}

#[cfg(test)]
mod tests {
    use mango_protocol::bots::{Action, Avatar, BotId, BotSpec, Effort, Model, Role};

    use super::*;

    fn model(id: &str) -> Model {
        Model {
            id: id.to_owned(),
            name: id.to_owned(),
            description: None,
        }
    }

    fn effort(id: &str) -> Effort {
        Effort {
            id: id.to_owned(),
            name: id.to_owned(),
            description: None,
        }
    }

    #[test]
    fn labelled_replies_parse_into_answers_and_queued_acknowledgements() {
        for (reply, expected) in [
            (
                "answer\n\nIt is building now.",
                Some(Classified::Answer("It is building now.".to_owned())),
            ),
            (
                "QUEUE\n\nI'll do that next.",
                Some(Classified::Queue("I'll do that next.".to_owned())),
            ),
            (
                "**Answer**\n\nTwo tests left.",
                Some(Classified::Answer("Two tests left.".to_owned())),
            ),
            (
                "Action: queue\n\nOn it after this.",
                Some(Classified::Queue("On it after this.".to_owned())),
            ),
            (
                "answer: Almost done.",
                Some(Classified::Answer("Almost done.".to_owned())),
            ),
            (
                "[queue]\nNext up.",
                Some(Classified::Queue("Next up.".to_owned())),
            ),
            (
                "Sure, it is going well.",
                Some(Classified::Queue("Sure, it is going well.".to_owned())),
            ),
            (
                "answers are coming",
                Some(Classified::Queue("answers are coming".to_owned())),
            ),
            ("answer\n\n", None),
            ("   ", None),
        ] {
            assert_eq!(parse(reply), expected, "{reply:?}");
        }
    }

    #[test]
    fn the_fastest_offered_model_and_lowest_effort_are_picked_by_whole_words() {
        let options = SessionOptions {
            models: vec![
                model("gemini-4-neon-high"),
                model("gemini-4-flash-high"),
                model("gemini-4-flash-low"),
                model("gemini-4-flash-image"),
            ],
            model: None,
            efforts: vec![effort("high"), effort("minimal"), effort("low")],
            effort: None,
        };
        assert_eq!(
            fast_choices(&options),
            (
                Some("gemini-4-flash-low".to_owned()),
                Some("low".to_owned())
            )
        );
        let none = SessionOptions {
            models: vec![model("gemini-4-neon-high"), model("opus")],
            ..SessionOptions::default()
        };
        assert_eq!(fast_choices(&none), (None, None));
        let haiku = SessionOptions {
            models: vec![
                model("default"),
                model("claude-haiku-4-5"),
                model("gpt-5-mini"),
            ],
            efforts: vec![effort("minimal")],
            ..SessionOptions::default()
        };
        assert_eq!(
            fast_choices(&haiku),
            (
                Some("claude-haiku-4-5".to_owned()),
                Some("minimal".to_owned())
            )
        );
    }

    fn bot() -> Bot {
        Bot {
            id: BotId(1),
            spec: BotSpec {
                name: "Kinal".to_owned(),
                avatar: Avatar {
                    shape: "mug".to_owned(),
                    color: "#000".to_owned(),
                    eyes: None,
                },
                provider: "demo".to_owned(),
                model: None,
                effort: None,
                soul: "Calm builder.".to_owned(),
                instructions: String::new(),
                workspace: None,
                extra_args: String::new(),
            },
        }
    }

    #[test]
    fn the_prompt_carries_the_persona_live_progress_and_the_owner_message_last() {
        let bot = bot();
        let recent = [ChatMessage {
            id: 1,
            role: Role::User,
            parts: vec![Part::Text("build the landing page".to_owned())],
            sent_at_ms: 1,
        }];
        let parts = [
            Part::Reasoning("checking the hero".to_owned()),
            Part::Tool {
                call: 1,
                action: Action::ToolCall {
                    name: "Edit".to_owned(),
                    input: "hero.tsx".to_owned(),
                },
                outcome: None,
            },
            Part::Text("Working on the hero.".to_owned()),
        ];
        let queued = ["make the footer dark".to_owned()];
        let attachments = ["logo.png".to_owned()];
        let text = prompt(&Snapshot {
            bot: &bot,
            recent: Some(&recent),
            request: Some("build the landing page"),
            parts: &parts,
            workers: &[],
            queued: &queued,
            text: "how is it going?",
            attachments: &attachments,
        });
        for expected in [
            "You are Kinal",
            "Calm builder.",
            "Owner: build the landing page",
            "Request: build the landing page",
            "Said so far: Working on the hero.",
            "Latest thinking: checking the hero",
            "Tool call (running): {\"ToolCall\":{\"name\":\"Edit\"",
            "Queued for after this task: make the footer dark",
            "so pick queue",
            context::VOICE_RULES[1],
        ] {
            assert!(text.contains(expected), "{expected} missing from {text}");
        }
        assert!(text.ends_with(
            "<owner-message>\nhow is it going?\nAttachments: logo.png\n</owner-message>"
        ));
        let primed = prompt(&Snapshot {
            recent: None,
            parts: &[],
            queued: &[],
            attachments: &[],
            ..Snapshot {
                bot: &bot,
                recent: None,
                request: None,
                parts: &[],
                workers: &[],
                queued: &[],
                text: "and now?",
                attachments: &[],
            }
        });
        assert!(!primed.contains("<conversation>"));
        assert!(primed.contains("No progress yet"));
        assert!(!primed.contains("so pick queue"));
    }

    #[test]
    fn the_prompt_sends_every_check_or_action_request_to_the_main_session() {
        let bot = bot();
        let text = prompt(&Snapshot {
            bot: &bot,
            recent: None,
            request: Some("refactor"),
            parts: &[],
            workers: &[],
            queued: &[],
            text: "can you check if gh works?",
            attachments: &[],
        });
        for expected in [
            "answer: only a question that the conversation and the current task shown below already answer completely, with no tool use and no future action",
            "never promise to look, check or do anything later",
            "queue: everything else. Any request to check, verify, look up, inspect or run something",
            "to test whether a command, CLI or tool works or is available",
            "even a quick one or one phrased as a question",
            "without claiming a result you do not have",
            "A message that mixes a question and a request is queue. When unsure, pick queue.",
        ] {
            assert!(text.contains(expected), "{expected} missing from {text}");
        }
    }

    #[test]
    fn an_unlabelled_or_ambiguous_reply_defaults_to_the_queue() {
        for reply in [
            "Sure, I will check that right away.",
            "maybe\nanswer later",
            "answering: done",
            "queued up",
        ] {
            assert!(
                matches!(parse(reply), Some(Classified::Queue(_))),
                "{reply:?}: {:?}",
                parse(reply)
            );
        }
    }
}
