use std::fmt::Write as _;

use mango_protocol::bots::{Bot, BotId, ChatMessage, GroupSpec, Role};

use crate::context;

pub(crate) const MAX_AGENT_HOPS: u32 = 8;
pub(crate) const HISTORY: u32 = 30;
pub(crate) const HOP_NOTICE: &str =
    "Agents stopped after 8 replies to each other in a row. Mention one to continue.";

pub(crate) fn mention_token(name: &str, place: &str, bot: BotId) -> String {
    format!(
        "[@{}](agent:{}:{})",
        escape(name, &['\\', '[', ']']),
        escape(place, &['\\', '(', ')']),
        bot.0
    )
}

fn escape(text: &str, special: &[char]) -> String {
    let mut escaped = String::with_capacity(text.len());
    for character in text.chars() {
        if special.contains(&character) {
            escaped.push('\\');
        }
        escaped.push(character);
    }
    escaped
}

fn read_until(rest: &str, end: char, forbidden: char) -> Option<(String, &str)> {
    let mut value = String::new();
    let mut chars = rest.char_indices();
    while let Some((index, character)) = chars.next() {
        match character {
            '\\' => value.push(chars.next()?.1),
            _ if character == end => return Some((value, &rest[index + character.len_utf8()..])),
            _ if character == forbidden => return None,
            _ => value.push(character),
        }
    }
    None
}

pub(crate) fn mentions(text: &str) -> Vec<(String, BotId)> {
    let mut found = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find("[@") {
        rest = &rest[start + 2..];
        let Some((label, after)) = read_until(rest, ']', '\0') else {
            continue;
        };
        let Some(after) = after.strip_prefix("(agent:") else {
            continue;
        };
        let Some((target, after)) = read_until(after, ')', '(') else {
            continue;
        };
        rest = after;
        if label.is_empty() {
            continue;
        }
        if let Some((place, id)) = target.rsplit_once(':')
            && let Ok(id) = id.parse()
        {
            found.push((place.to_owned(), BotId(id)));
        }
    }
    found
}

pub(crate) fn triggered(
    spec: &GroupSpec,
    author: Option<BotId>,
    text: &str,
    place: &str,
) -> Vec<BotId> {
    let mentioned: Vec<BotId> = mentions(text)
        .into_iter()
        .filter(|(target, _)| target.eq_ignore_ascii_case(place))
        .map(|(_, bot)| bot)
        .collect();
    spec.members
        .iter()
        .filter(|member| Some(member.bot) != author)
        .filter(|member| {
            mentioned.contains(&member.bot) || (author.is_none() && member.reply_without_mention)
        })
        .map(|member| member.bot)
        .collect()
}

pub(crate) fn reply_text(parts: &[mango_protocol::bots::Part]) -> String {
    parts
        .iter()
        .filter_map(|part| match part {
            mango_protocol::bots::Part::Text(text) => Some(text.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("")
}

pub(crate) fn prompt(
    name: &str,
    members: &[Bot],
    place: &str,
    me: BotId,
    messages: &[ChatMessage],
    fresh: bool,
) -> String {
    let mut prompt = String::new();
    let own = members
        .iter()
        .find(|bot| bot.id == me)
        .map_or("you", |bot| bot.spec.name.as_str());
    writeln!(
        prompt,
        "<mango-group>\nYou are {own}, answering in the group chat \"{name}\" with the owner and other agents. \
This group chat is separate from your one-to-one chat with the owner: keep your soul, instructions, \
workspace, tools and memory, but answer here for this group.\nMembers:"
    )
    .ok();
    for bot in members {
        let token = mention_token(&bot.spec.name, place, bot.id);
        let you = if bot.id == me { " (you)" } else { "" };
        writeln!(prompt, "- {token}{you}").ok();
    }
    writeln!(
        prompt,
        "Rules: \"User\" is the owner. Another agent sees your message and replies only when you tag it \
with its exact token above, so tag an agent only when you want it to answer, never tag yourself, \
and write names without the token when you only mention someone. Your reply is posted to the group as it is.\n</mango-group>"
    )
    .ok();
    let label = if fresh {
        "The group conversation so far"
    } else {
        "New group messages since your last reply"
    };
    writeln!(prompt, "\n{label}:").ok();
    for message in messages {
        let author = match &message.role {
            Role::Member { name, .. } => name.as_str(),
            Role::Notice => continue,
            _ => "User",
        };
        let said = context::message_text(message);
        let said = said.trim();
        if !said.is_empty() {
            writeln!(prompt, "{author}: {said}").ok();
        }
    }
    prompt.trim_end().to_owned()
}

#[cfg(test)]
mod tests {
    use mango_protocol::bots::{Avatar, BotSpec, GroupMember, Part};

    use super::*;

    fn spec(members: &[(u64, bool)]) -> GroupSpec {
        GroupSpec {
            name: "Launch".to_owned(),
            members: members
                .iter()
                .map(|(bot, reply_without_mention)| GroupMember {
                    bot: BotId(*bot),
                    reply_without_mention: *reply_without_mention,
                })
                .collect(),
        }
    }

    fn tag(name: &str, bot: u64) -> String {
        mention_token(name, "studio", BotId(bot))
    }

    #[test]
    fn a_user_message_without_a_mention_wakes_only_members_that_reply_without_one() {
        let group = spec(&[(1, false), (2, true), (3, false)]);
        assert_eq!(
            triggered(&group, None, "hello all", "studio"),
            vec![BotId(2)]
        );
        assert!(triggered(&spec(&[(1, false)]), None, "hello", "studio").is_empty());
    }

    #[test]
    fn a_user_mention_wakes_the_tagged_member_once_plus_the_auto_repliers() {
        let group = spec(&[(1, false), (2, true), (3, false)]);
        let text = format!("{} and {} look", tag("Ada", 1), tag("Bob", 2));
        assert_eq!(
            triggered(&group, None, &text, "studio"),
            vec![BotId(1), BotId(2)]
        );
        let twice = format!("{} {}", tag("Ada", 1), tag("Ada", 1));
        assert_eq!(
            triggered(&group, None, &twice, "studio"),
            vec![BotId(1), BotId(2)]
        );
    }

    #[test]
    fn an_agent_message_needs_an_explicit_mention_even_for_auto_repliers() {
        let group = spec(&[(1, true), (2, true)]);
        assert!(triggered(&group, Some(BotId(1)), "done, over to anyone", "studio").is_empty());
        let text = format!("{} please review", tag("Bob", 2));
        assert_eq!(
            triggered(&group, Some(BotId(1)), &text, "studio"),
            vec![BotId(2)]
        );
    }

    #[test]
    fn self_mentions_non_members_and_other_machines_never_wake_anyone() {
        let group = spec(&[(1, false), (2, false)]);
        let text = format!(
            "{} {} {}",
            tag("Ada", 1),
            tag("Zed", 9),
            mention_token("Bob", "laptop", BotId(2))
        );
        assert!(triggered(&group, Some(BotId(1)), &text, "studio").is_empty());
        assert_eq!(
            triggered(&group, None, &tag("Ada", 1), "Studio"),
            vec![BotId(1)]
        );
    }

    #[test]
    fn mention_tokens_round_trip_through_escaped_names() {
        let token = mention_token("A]d\\a (ops)", "my(place)", BotId(7));
        assert_eq!(token, "[@A\\]d\\\\a (ops)](agent:my\\(place\\):7)");
        assert_eq!(
            mentions(&format!("hey {token}!")),
            vec![("my(place)".to_owned(), BotId(7))]
        );
        assert!(
            mentions("[@Ada](agent:studio:x) [@](agent:studio:1) [@Ada](https://x)").is_empty()
        );
    }

    #[test]
    fn the_group_prompt_lists_members_with_tokens_and_labels_every_author() {
        let bot = |id: u64, name: &str| Bot {
            id: BotId(id),
            spec: BotSpec {
                name: name.to_owned(),
                avatar: Avatar {
                    shape: "circle".to_owned(),
                    color: "blue".to_owned(),
                    eyes: None,
                },
                provider: "claude".to_owned(),
                model: None,
                effort: None,
                soul: String::new(),
                instructions: String::new(),
                workspace: None,
                extra_args: String::new(),
            },
        };
        let message = |role: Role, text: &str| ChatMessage {
            id: 1,
            role,
            parts: vec![Part::Text(text.to_owned())],
            sent_at_ms: 0,
        };
        let messages = [
            message(Role::User, "plan the launch"),
            message(
                Role::Member {
                    bot: BotId(2),
                    name: "Bob".to_owned(),
                    avatar: None,
                },
                "on it",
            ),
            message(Role::Notice, HOP_NOTICE),
        ];
        let prompt = prompt(
            "Launch",
            &[bot(1, "Ada"), bot(2, "Bob")],
            "studio",
            BotId(1),
            &messages,
            true,
        );
        assert!(prompt.contains("You are Ada"), "{prompt}");
        assert!(prompt.contains("\"Launch\""));
        assert!(prompt.contains("- [@Ada](agent:studio:1) (you)"));
        assert!(prompt.contains("- [@Bob](agent:studio:2)\n"));
        assert!(
            prompt.contains("The group conversation so far:\nUser: plan the launch\nBob: on it")
        );
        assert!(!prompt.contains(HOP_NOTICE));
        let later = super::prompt(
            "Launch",
            &[bot(1, "Ada")],
            "studio",
            BotId(1),
            &messages[..1],
            false,
        );
        assert!(later.contains("New group messages since your last reply:\nUser: plan the launch"));
    }
}
