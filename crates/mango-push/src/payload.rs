use mango_protocol::bots::BotId;
use mango_protocol::session::{AgentState, ReportedStatus, SessionId};
use serde::Serialize;

pub const NOTIFICATION_TITLE: &str = "Mango needs you";
pub const DEFAULT_PLACE: &str = "host";

const MAX_DETAIL_CHARS: usize = 160;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ApsAlert {
    pub title: String,
    pub body: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Aps {
    pub alert: ApsAlert,
    pub sound: &'static str,
    #[serde(rename = "mutable-content")]
    pub mutable_content: u8,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ApnsPayload {
    pub aps: Aps,
    pub kind: &'static str,
    pub place: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bot: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentNotification {
    pub session: SessionId,
    pub parent: Option<SessionId>,
    pub name: String,
    pub cwd: String,
    pub status: ReportedStatus,
    pub mobile_viewing: bool,
}

impl AgentNotification {
    pub fn should_notify(&self) -> bool {
        self.parent.is_none()
            && !self.mobile_viewing
            && matches!(self.status.state, AgentState::Waiting | AgentState::Done)
    }

    pub fn to_apns_payload(&self) -> ApnsPayload {
        let name = trimmed_or(&self.name, "Agent");
        let state_phrase = match self.status.state {
            AgentState::Waiting => "is waiting",
            AgentState::Done => "is done",
            AgentState::Working => "is working",
        };
        let headline = format!("{name} {state_phrase}");
        let detail = self
            .status
            .text
            .as_deref()
            .and_then(compact_snippet)
            .or_else(|| directory_label(&self.cwd, name));
        let body = match detail {
            Some(detail) => format!("{headline}\n{detail}"),
            None => headline,
        };
        ApnsPayload {
            aps: Aps {
                alert: ApsAlert {
                    title: NOTIFICATION_TITLE.to_owned(),
                    body,
                },
                sound: "default",
                mutable_content: 1,
            },
            kind: "agent",
            place: DEFAULT_PLACE.to_owned(),
            session: Some(self.session.0),
            bot: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BotPushEvent {
    Finished { snippet: Option<String> },
    Failed { error: String },
    AgentReport { agent_name: String, text: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BotPushNotification {
    pub bot: BotId,
    pub bot_name: String,
    pub event: BotPushEvent,
}

impl BotPushNotification {
    pub fn to_apns_payload(&self) -> ApnsPayload {
        let fallback = format!("Bot #{}", self.bot.0);
        let name = trimmed_or(&self.bot_name, &fallback);
        let (headline, detail) = match &self.event {
            BotPushEvent::Finished { snippet } => (
                format!("{name} finished"),
                snippet.as_deref().and_then(compact_snippet),
            ),
            BotPushEvent::Failed { error } => (format!("{name} failed"), compact_snippet(error)),
            BotPushEvent::AgentReport { agent_name, text } => {
                let agent = trimmed_or(agent_name, "Agent");
                (
                    format!("{name} · {agent} sent a report"),
                    compact_snippet(text),
                )
            }
        };
        let body = match detail {
            Some(detail) => format!("{headline}\n{detail}"),
            None => headline,
        };
        ApnsPayload {
            aps: Aps {
                alert: ApsAlert {
                    title: NOTIFICATION_TITLE.to_owned(),
                    body,
                },
                sound: "default",
                mutable_content: 1,
            },
            kind: "bot",
            place: DEFAULT_PLACE.to_owned(),
            session: None,
            bot: Some(self.bot.0),
        }
    }
}

fn trimmed_or<'a>(value: &'a str, fallback: &'a str) -> &'a str {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        fallback
    } else {
        trimmed
    }
}

fn directory_label(cwd: &str, session_name: &str) -> Option<String> {
    let trimmed = cwd.trim().trim_end_matches(['/', '\\']);
    if trimmed.is_empty() {
        return None;
    }
    let folder = trimmed
        .rsplit(['/', '\\'])
        .next()
        .filter(|part| !part.is_empty())?;
    if folder.eq_ignore_ascii_case(session_name) {
        return None;
    }
    Some(folder.to_owned())
}

fn compact_snippet(text: &str) -> Option<String> {
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        return None;
    }
    let mut chars = collapsed.chars();
    let snippet: String = chars.by_ref().take(MAX_DETAIL_CHARS).collect();
    if chars.next().is_some() {
        Some(format!("{snippet}..."))
    } else {
        Some(snippet)
    }
}
