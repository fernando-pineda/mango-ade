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
    #[serde(rename = "interruption-level", skip_serializing_if = "Option::is_none")]
    pub interruption_level: Option<&'static str>,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bot_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub call_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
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
                interruption_level: None,
            },
            kind: "agent",
            place: DEFAULT_PLACE.to_owned(),
            session: Some(self.session.0),
            bot: None,
            bot_name: None,
            call_id: None,
            reason: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BotPushEvent {
    Finished { snippet: Option<String> },
    Failed { error: String },
    AgentReport { agent_name: String, text: String },
    IncomingCall { call_id: String, reason: String },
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
            BotPushEvent::IncomingCall { call_id, reason } => {
                let clean_reason = compact_snippet(reason);
                let body = clean_reason
                    .clone()
                    .unwrap_or_else(|| "Incoming voice call".to_owned());
                return ApnsPayload {
                    aps: Aps {
                        alert: ApsAlert {
                            title: format!("{name} is calling"),
                            body,
                        },
                        sound: "default",
                        mutable_content: 1,
                        interruption_level: Some("time-sensitive"),
                    },
                    kind: "call",
                    place: DEFAULT_PLACE.to_owned(),
                    session: None,
                    bot: Some(self.bot.0),
                    bot_name: Some(name.to_owned()),
                    call_id: Some(call_id.clone()),
                    reason: clean_reason,
                };
            }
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
                interruption_level: None,
            },
            kind: "bot",
            place: DEFAULT_PLACE.to_owned(),
            session: None,
            bot: Some(self.bot.0),
            bot_name: None,
            call_id: None,
            reason: None,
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn incoming_call_payload_sets_time_sensitive_and_call_fields() {
        let payload = BotPushNotification {
            bot: BotId(7),
            bot_name: "Ops Bot".to_owned(),
            event: BotPushEvent::IncomingCall {
                call_id: "call-42".to_owned(),
                reason: "Production API error rate spiked".to_owned(),
            },
        }
        .to_apns_payload();

        let json = serde_json::to_value(&payload).unwrap();
        assert_eq!(json["kind"], "call");
        assert_eq!(json["bot"], 7);
        assert_eq!(json["bot_name"], "Ops Bot");
        assert_eq!(json["call_id"], "call-42");
        assert_eq!(json["reason"], "Production API error rate spiked");
        assert_eq!(json["aps"]["alert"]["title"], "Ops Bot is calling");
        assert_eq!(json["aps"]["interruption-level"], "time-sensitive");
    }
}
