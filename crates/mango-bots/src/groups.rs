use std::fmt::Write as _;

use mango_protocol::bots::{Bot, BotId, ChatMessage, GroupId, GroupSpec, Role};

use crate::context;

pub(crate) const MAX_AGENT_DEPTH: u32 = 4;
pub(crate) const MAX_AGENT_TURNS_PER_USER_MSG: u32 = 2;
pub(crate) const MAX_SUPERVISOR_TURNS_PER_USER_MSG: u32 = 3;
pub(crate) const MAX_PAIR_HANDOFFS_PER_USER_MSG: u32 = 2;
pub(crate) const MAX_AGENT_ROUNDS_BETWEEN_OWNER_MSGS: u32 = 2;
pub(crate) const AGENT_ROUND_REFILL: std::time::Duration = std::time::Duration::from_secs(300);
pub(crate) const HISTORY: u32 = 30;
pub(crate) const HOP_NOTICE: &str = "Automatic agent-to-agent handoffs paused. Reply to continue.";
pub(crate) const NO_REPLY: &str = "[NO_REPLY]";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct Round {
    pub(crate) by: Option<(BotId, u32)>,
    pub(crate) last: bool,
    pub(crate) worker: bool,
    pub(crate) supervised: bool,
}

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

struct Token {
    start: usize,
    end: usize,
    label: String,
    place: String,
    bot: BotId,
}

fn tokens(text: &str) -> Vec<Token> {
    let mut found = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find("[@") {
        let begin = text.len() - rest.len() + start;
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
            found.push(Token {
                start: begin,
                end: text.len() - rest.len(),
                label,
                place: place.to_owned(),
                bot: BotId(id),
            });
        }
    }
    found
}

pub(crate) fn mentions(text: &str) -> Vec<(String, BotId)> {
    tokens(text)
        .into_iter()
        .map(|token| (token.place, token.bot))
        .collect()
}

pub(crate) fn plain_mentions(text: &str) -> String {
    let mut plain = String::with_capacity(text.len());
    let mut copied = 0;
    for token in tokens(text) {
        plain.push_str(&text[copied..token.start]);
        write!(plain, "@{}", token.label).ok();
        copied = token.end;
    }
    plain.push_str(&text[copied..]);
    plain
}

pub(crate) fn triggered(
    spec: &GroupSpec,
    author: Option<BotId>,
    text: &str,
    replied: Option<BotId>,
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
            mentioned.contains(&member.bot)
                || (author.is_none()
                    && (member.reply_without_mention || Some(member.bot) == replied))
        })
        .map(|member| member.bot)
        .collect()
}

pub(crate) fn supervises(spec: &GroupSpec, bot: BotId) -> bool {
    spec.members
        .iter()
        .any(|member| member.bot == bot && member.supervise_agents)
}

pub(crate) fn supervisors(spec: &GroupSpec, author: BotId, woken: &[BotId]) -> Vec<BotId> {
    spec.members
        .iter()
        .filter(|member| {
            member.supervise_agents && member.bot != author && !woken.contains(&member.bot)
        })
        .map(|member| member.bot)
        .collect()
}

pub(crate) fn turn_cap(spec: &GroupSpec, bot: BotId) -> u32 {
    if supervises(spec, bot) {
        MAX_SUPERVISOR_TURNS_PER_USER_MSG
    } else {
        MAX_AGENT_TURNS_PER_USER_MSG
    }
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

pub(crate) fn with_worker_reports(mut prompt: String, reports: &[ChatMessage]) -> String {
    for report in reports {
        let Role::Agent { session, name, .. } = &report.role else {
            continue;
        };
        write!(
            prompt,
            "\n\nWorker report from {name} (#{}): {}\nCondense this report and post only the clear final result for the owner in this group. Do not tag another agent unless escalation is strictly necessary.",
            session.0,
            context::message_text(report).trim()
        )
        .ok();
    }
    prompt
}

pub(crate) fn parse_target(target: &str, place: &str) -> Result<GroupId, String> {
    let target = target.trim();
    let (named, id) = match target.rsplit_once(':') {
        Some((named, id)) => (Some(named), id),
        None => (None, target),
    };
    if named.is_some_and(|named| !named.eq_ignore_ascii_case(place)) {
        return Err(format!("group {target} is not on this machine ({place})"));
    }
    id.trim()
        .parse()
        .map(GroupId)
        .map_err(|_| format!("{target} is not a group address; use place:id from the groups tool"))
}

pub(crate) fn is_no_reply(parts: &[mango_protocol::bots::Part]) -> bool {
    use mango_protocol::bots::Part;
    let rich = parts.iter().any(|part| {
        matches!(
            part,
            Part::Image { .. }
                | Part::StoredImage { .. }
                | Part::Video { .. }
                | Part::File { .. }
                | Part::Ui(_)
                | Part::Generation(_)
        )
    });
    !rich
        && reply_text(parts)
            .trim()
            .trim_matches(['`', '"', '\''])
            .trim()
            .eq_ignore_ascii_case(NO_REPLY)
}

pub(crate) fn prompt(
    group: &GroupSpec,
    members: &[Bot],
    place: &str,
    me: BotId,
    messages: &[ChatMessage],
    fresh: bool,
    round: Round,
) -> String {
    let mut prompt = String::new();
    let own = members
        .iter()
        .find(|bot| bot.id == me)
        .map_or("you", |bot| bot.spec.name.as_str());
    let names = members
        .iter()
        .map(|bot| {
            let you = if bot.id == me { " (you)" } else { "" };
            format!("{}{you}", bot.spec.name)
        })
        .collect::<Vec<_>>()
        .join(", ");
    writeln!(
        prompt,
        "<mango-group>\nYou are {own}, answering in the group chat \"{}\" with the owner and other agents. \
This group chat is separate from your one-to-one chat with the owner: keep your soul, instructions, \
workspace, tools and memory, but answer here for this group.\nMembers: {names}",
        group.name
    )
    .ok();
    let others: Vec<&Bot> = members.iter().filter(|bot| bot.id != me).collect();
    if !others.is_empty() {
        writeln!(
            prompt,
            "Escalation tokens (use ONLY when you strictly need that agent to act or answer an unresolved question):"
        )
        .ok();
        for bot in others {
            writeln!(
                prompt,
                "- {}: {}",
                bot.spec.name,
                mention_token(&bot.spec.name, place, bot.id)
            )
            .ok();
        }
    }
    writeln!(
        prompt,
        "Rules: \"User\" is the owner. Default to NOT tagging any agent. Answer the owner directly using plain names (e.g. \"Bob\"), never escalation tokens.
Confirmations, acknowledgements, thanks, agreements, or status wrap-ups (\"Done\", \"Got it\", \"Sounds good\", \"Confirmed\") must NEVER tag another agent. Post a brief confirmation for the owner with plain names only.
Use an escalation token ONLY when it is 100% necessary for that specific agent to perform a new action or answer a concrete unresolved question you cannot handle yourself. Never tag yourself.
If you were woken and have nothing genuinely new or necessary to add (for example, another agent already answered or merely confirmed), reply with ONLY the exact text {NO_REPLY} and nothing else: nothing will be posted to the group.
Your reply is posted to the group as it is."
    )
    .ok();
    if supervises(group, me) {
        writeln!(
            prompt,
            "You supervise this group: you also wake on other agents' messages without a mention, once every agent working in parallel has finished. Tag an agent only to give it a new task; when the round is done, sum it up for the owner without tagging anyone."
        )
        .ok();
    }
    let supervisors: Vec<&str> = members
        .iter()
        .filter(|bot| bot.id != me && supervises(group, bot.id))
        .map(|bot| bot.spec.name.as_str())
        .collect();
    if !supervisors.is_empty() {
        writeln!(
            prompt,
            "Group supervisor: {}. A supervisor reads every agent message, so post your result without tagging a supervisor back unless you urgently need to escalate.",
            supervisors.join(", ")
        )
        .ok();
    }
    match round.by {
        None if round.worker => {
            writeln!(
                prompt,
                "Triggered by: a worker report from a worker you launched here"
            )
        }
        None => writeln!(prompt, "Triggered by: User"),
        Some((_, handoff)) if round.supervised => writeln!(
            prompt,
            "Triggered by: other agents' messages, without a mention (agent handoff {handoff} of {MAX_AGENT_DEPTH}). Check whether the round needs a next step or a final synthesis for the owner. If the messages are only confirmations or thanks, or need no action, reply with ONLY {NO_REPLY}."
        ),
        Some((agent, handoff)) => {
            let by = members
                .iter()
                .find(|bot| bot.id == agent)
                .map_or("an agent", |bot| bot.spec.name.as_str());
            writeln!(
                prompt,
                "Triggered by: {by} (agent handoff {handoff} of {MAX_AGENT_DEPTH})"
            )
        }
    }
    .ok();
    if round.last {
        writeln!(
            prompt,
            "Final handoff in this round: answer the owner directly and do NOT tag any agent."
        )
        .ok();
    }
    writeln!(prompt, "</mango-group>").ok();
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
        let said = plain_mentions(&context::message_text(message));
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
                    supervise_agents: false,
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
            triggered(&group, None, "hello all", None, "studio"),
            vec![BotId(2)]
        );
        assert!(triggered(&spec(&[(1, false)]), None, "hello", None, "studio").is_empty());
    }

    #[test]
    fn a_user_mention_wakes_the_tagged_member_once_plus_the_auto_repliers() {
        let group = spec(&[(1, false), (2, true), (3, false)]);
        let text = format!("{} and {} look", tag("Ada", 1), tag("Bob", 2));
        assert_eq!(
            triggered(&group, None, &text, None, "studio"),
            vec![BotId(1), BotId(2)]
        );
        let twice = format!("{} {}", tag("Ada", 1), tag("Ada", 1));
        assert_eq!(
            triggered(&group, None, &twice, None, "studio"),
            vec![BotId(1), BotId(2)]
        );
    }

    #[test]
    fn an_agent_message_needs_an_explicit_mention_even_for_auto_repliers() {
        let group = spec(&[(1, true), (2, true)]);
        assert!(
            triggered(
                &group,
                Some(BotId(1)),
                "done, over to anyone",
                None,
                "studio"
            )
            .is_empty()
        );
        let text = format!("{} please review", tag("Bob", 2));
        assert_eq!(
            triggered(&group, Some(BotId(1)), &text, None, "studio"),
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
        assert!(triggered(&group, Some(BotId(1)), &text, None, "studio").is_empty());
        assert_eq!(
            triggered(&group, None, &tag("Ada", 1), None, "Studio"),
            vec![BotId(1)]
        );
    }

    #[test]
    fn replying_to_a_member_wakes_it_without_a_mention_but_only_for_the_owner() {
        let group = spec(&[(1, false), (2, false), (3, true)]);
        assert_eq!(
            triggered(&group, None, "thanks", Some(BotId(1)), "studio"),
            vec![BotId(1), BotId(3)]
        );
        assert_eq!(
            triggered(&group, None, "thanks", Some(BotId(9)), "studio"),
            vec![BotId(3)]
        );
        assert!(triggered(&group, Some(BotId(2)), "thanks", Some(BotId(1)), "studio").is_empty());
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
                orchestrate: true,
                notifications: true,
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
            &spec(&[(1, false), (2, false)]),
            &[bot(1, "Ada"), bot(2, "Bob")],
            "studio",
            BotId(1),
            &messages,
            true,
            Round::default(),
        );
        assert!(prompt.contains("You are Ada"), "{prompt}");
        assert!(prompt.contains("\"Launch\""));
        assert!(prompt.contains("Members: Ada (you), Bob\n"), "{prompt}");
        assert!(prompt.contains("- Bob: [@Bob](agent:studio:2)\n"));
        assert!(!prompt.contains("[@Ada]"));
        assert!(prompt.contains("Triggered by: User"));
        assert!(!prompt.contains("Final handoff"));
        assert!(
            prompt.contains("The group conversation so far:\nUser: plan the launch\nBob: on it")
        );
        assert!(!prompt.contains(HOP_NOTICE));
        let later = super::prompt(
            &spec(&[(1, false)]),
            &[bot(1, "Ada")],
            "studio",
            BotId(1),
            &messages[..1],
            false,
            Round::default(),
        );
        assert!(later.contains("New group messages since your last reply:\nUser: plan the launch"));
    }
    #[test]
    fn history_shows_plain_names_and_the_round_states_who_woke_the_agent() {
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
                orchestrate: true,
                notifications: true,
            },
        };
        let said = ChatMessage {
            id: 1,
            role: Role::Member {
                bot: BotId(1),
                name: "Ada".to_owned(),
                avatar: None,
            },
            parts: vec![Part::Text(format!(
                "{} please pick a codename, thanks {}",
                tag("Bob", 2),
                tag("A]d", 1)
            ))],
            sent_at_ms: 0,
        };
        let members = [bot(1, "Ada"), bot(2, "Bob")];
        let prompt = prompt(
            &spec(&[(1, false), (2, false)]),
            &members,
            "studio",
            BotId(2),
            &[said],
            false,
            Round {
                by: Some((BotId(1), 1)),
                last: true,
                ..Round::default()
            },
        );
        assert!(
            prompt.contains("Ada: @Bob please pick a codename, thanks @A]d"),
            "{prompt}"
        );
        assert!(prompt.contains("Triggered by: Ada (agent handoff 1 of 4)"));
        assert!(prompt.contains("Final handoff in this round"));
        assert!(!prompt.contains("- Bob:"));
        assert!(prompt.contains("- Ada: [@Ada](agent:studio:1)\n"));
    }

    #[test]
    fn supervisors_wake_on_other_agents_messages_unless_they_wrote_or_were_tagged_in_it() {
        let mut group = spec(&[(1, false), (2, false), (3, false)]);
        group.members[0].supervise_agents = true;
        assert!(triggered(&group, Some(BotId(2)), "BTC is up", None, "studio").is_empty());
        assert_eq!(supervisors(&group, BotId(2), &[]), [BotId(1)]);
        assert!(supervisors(&group, BotId(1), &[]).is_empty());
        assert!(supervisors(&group, BotId(2), &[BotId(1)]).is_empty());
        assert!(supervisors(&spec(&[(1, true), (2, false)]), BotId(2), &[]).is_empty());
        assert_eq!(
            turn_cap(&group, BotId(1)),
            MAX_SUPERVISOR_TURNS_PER_USER_MSG
        );
        assert_eq!(turn_cap(&group, BotId(2)), MAX_AGENT_TURNS_PER_USER_MSG);
    }

    #[test]
    fn the_prompt_tells_members_who_supervises_and_lets_a_supervisor_stay_silent() {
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
                orchestrate: true,
                notifications: true,
            },
        };
        let mut group = spec(&[(1, false), (2, false)]);
        group.members[0].supervise_agents = true;
        let members = [bot(1, "Ada"), bot(2, "Bob")];
        let analyst = prompt(
            &group,
            &members,
            "studio",
            BotId(2),
            &[],
            false,
            Round {
                by: Some((BotId(1), 1)),
                ..Round::default()
            },
        );
        assert!(
            analyst.contains("Group supervisor: Ada. A supervisor reads every agent message, so post your result without tagging a supervisor back"),
            "{analyst}"
        );
        assert!(analyst.contains("Triggered by: Ada (agent handoff 1 of 4)"));
        assert!(!analyst.contains("You supervise this group"));
        let supervisor = prompt(
            &group,
            &members,
            "studio",
            BotId(1),
            &[],
            false,
            Round {
                by: Some((BotId(2), 2)),
                supervised: true,
                ..Round::default()
            },
        );
        assert!(
            supervisor.contains("You supervise this group"),
            "{supervisor}"
        );
        assert!(!supervisor.contains("Group supervisor:"));
        assert!(supervisor.contains(
            "Triggered by: other agents' messages, without a mention (agent handoff 2 of 4)."
        ));
        assert!(supervisor.contains("reply with ONLY [NO_REPLY]"));
        let plain = prompt(
            &spec(&[(1, false), (2, false)]),
            &members,
            "studio",
            BotId(2),
            &[],
            false,
            Round::default(),
        );
        assert!(!plain.contains("supervis"), "{plain}");
    }

    #[test]
    fn group_targets_accept_place_id_or_a_bare_id_and_refuse_other_machines() {
        assert_eq!(parse_target("studio:4", "Studio"), Ok(GroupId(4)));
        assert_eq!(parse_target(" 7 ", "studio"), Ok(GroupId(7)));
        assert!(
            parse_target("laptop:4", "studio")
                .unwrap_err()
                .contains("not on this machine")
        );
        assert!(
            parse_target("studio:x", "studio")
                .unwrap_err()
                .contains("not a group address")
        );
    }

    #[test]
    fn only_a_bare_no_reply_marker_counts_as_silence() {
        let text = |value: &str| vec![Part::Text(value.to_owned())];
        assert!(is_no_reply(&text("[NO_REPLY]")));
        assert!(is_no_reply(&text("  `[no_reply]`\n")));
        assert!(is_no_reply(&text("\"[NO_REPLY]\"")));
        assert!(!is_no_reply(&text("[NO_REPLY] but also hi")));
        assert!(!is_no_reply(&text("")));
        let with_image = vec![
            Part::Text("[NO_REPLY]".to_owned()),
            Part::Image {
                mime_type: "image/png".to_owned(),
                name: None,
                data: vec![1],
            },
        ];
        assert!(!is_no_reply(&with_image));
    }

    #[test]
    fn a_quoted_reply_leads_the_message_it_belongs_to_in_the_group_prompt() {
        let quoted = ChatMessage {
            id: 4,
            role: Role::User,
            parts: vec![
                Part::Reply {
                    message_id: 2,
                    author: "Bob".to_owned(),
                    bot: Some(BotId(2)),
                    excerpt: "ship it on Friday".to_owned(),
                },
                Part::Text("why Friday?".to_owned()),
            ],
            sent_at_ms: 0,
        };
        let prompt = prompt(
            &spec(&[]),
            &[],
            "studio",
            BotId(2),
            &[quoted],
            false,
            Round::default(),
        );
        assert!(
            prompt.contains("User: [Replying to Bob: \"ship it on Friday\"]\nwhy Friday?"),
            "{prompt}"
        );
    }
}
