use mango_protocol::bots::{Avatar, BotId};
use mango_protocol::session::{AgentState, ReportedStatus, SessionId};
use serde::Serialize;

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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bot_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avatar: Option<Avatar>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SilentAps {
    #[serde(rename = "content-available")]
    pub content_available: u8,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct WidgetReloadPayload {
    pub aps: SilentAps,
    pub kind: &'static str,
    pub place: String,
    pub mango_widget_reload: bool,
    pub widget_slug: String,
}

impl WidgetReloadPayload {
    pub fn new(slug: &str) -> Self {
        Self {
            aps: SilentAps {
                content_available: 1,
            },
            kind: "widget",
            place: DEFAULT_PLACE.to_owned(),
            mango_widget_reload: true,
            widget_slug: slug.to_owned(),
        }
    }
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
        let headline = match self.status.state {
            AgentState::Waiting => "Waiting for you",
            AgentState::Done => "Done",
            AgentState::Working => "Working",
        };
        let detail = self
            .status
            .text
            .as_deref()
            .and_then(compact_snippet)
            .or_else(|| directory_label(&self.cwd, name));
        let body = match detail {
            Some(detail) => format!("{headline}\n{detail}"),
            None => headline.to_owned(),
        };
        ApnsPayload {
            aps: Aps {
                alert: ApsAlert {
                    title: name.to_owned(),
                    body,
                },
                sound: "default",
                mutable_content: 1,
            },
            kind: "agent",
            place: DEFAULT_PLACE.to_owned(),
            session: Some(self.session.0),
            bot: None,
            bot_name: None,
            avatar: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BotPushEvent {
    Finished { snippet: Option<String> },
    Failed { error: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BotPushNotification {
    pub bot: BotId,
    pub bot_name: String,
    pub avatar: Avatar,
    pub event: BotPushEvent,
}

impl BotPushNotification {
    pub fn to_apns_payload(&self) -> ApnsPayload {
        let fallback = format!("Bot #{}", self.bot.0);
        let name = trimmed_or(&self.bot_name, &fallback);
        let body = match &self.event {
            BotPushEvent::Finished { snippet } => snippet
                .as_deref()
                .and_then(compact_snippet)
                .unwrap_or_else(|| "Finished".to_owned()),
            BotPushEvent::Failed { error } => match compact_snippet(error) {
                Some(error) => format!("Failed: {error}"),
                None => "Failed".to_owned(),
            },
        };
        ApnsPayload {
            aps: Aps {
                alert: ApsAlert {
                    title: name.to_owned(),
                    body,
                },
                sound: "default",
                mutable_content: 1,
            },
            kind: "bot",
            place: DEFAULT_PLACE.to_owned(),
            session: None,
            bot: Some(self.bot.0),
            bot_name: Some(name.to_owned()),
            avatar: Some(self.avatar.clone()),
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
