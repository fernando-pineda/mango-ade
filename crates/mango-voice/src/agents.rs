use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;

use mango_client::Client;
use mango_protocol::bots::{
    Action, BotEvent, BotId, Bots, BotsError, BotsRequest, BotsResponse, ChatMessage, Part,
    QueuedMessage, Role,
};
use serde::Serialize;
use serde_json::Value;
use tokio::sync::{mpsc, oneshot};

pub type Answer<'a, T> = Pin<Box<dyn Future<Output = Result<T, String>> + Send + 'a>>;

const SNIPPET_CHARS: usize = 600;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Profile {
    pub name: String,
    pub soul: String,
    pub recent: Vec<Line>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Line {
    pub from: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Status {
    pub replying: bool,
    pub running_tools: Vec<String>,
    pub queued: usize,
    pub latest: Option<String>,
}

pub trait Agents: Send + Sync + 'static {
    fn profile(&self, bot: BotId) -> Answer<'_, Profile>;
    fn send(&self, bot: BotId, text: String) -> Answer<'_, ()>;
    fn status(&self, bot: BotId) -> Answer<'_, Status>;
    fn stop(&self, bot: BotId) -> Answer<'_, ()>;
    fn withdraw(&self, bot: BotId, text: String) -> Answer<'_, bool>;
    fn recent(&self, bot: BotId, limit: usize) -> Answer<'_, Vec<Line>>;
    fn replies(&self, bot: BotId) -> Answer<'_, mpsc::Receiver<String>>;
}

pub struct DaemonAgents {
    socket: PathBuf,
}

impl DaemonAgents {
    pub fn new(socket: PathBuf) -> Self {
        Self { socket }
    }

    async fn request(&self, request: BotsRequest) -> Result<BotsResponse, String> {
        let mut client = self.connect().await?;
        match client
            .request::<Bots>(request)
            .await
            .map_err(|error| error.to_string())?
        {
            BotsResponse::Error(error) => Err(describe(error)),
            response => Ok(response),
        }
    }

    async fn connect(&self) -> Result<Client, String> {
        Client::connect_unix(&self.socket)
            .await
            .map_err(|error| error.to_string())
    }

    async fn history(&self, bot: BotId) -> Result<History, String> {
        match self.request(BotsRequest::History(bot)).await? {
            BotsResponse::History {
                messages,
                replying,
                queue,
                ..
            } => Ok(History {
                messages,
                replying,
                queue,
            }),
            other => Err(format!("unexpected answer {other:?}")),
        }
    }
}

struct History {
    messages: Vec<ChatMessage>,
    replying: Option<Vec<Part>>,
    queue: Vec<QueuedMessage>,
}

impl Agents for DaemonAgents {
    fn profile(&self, bot: BotId) -> Answer<'_, Profile> {
        Box::pin(async move {
            let BotsResponse::Bots(bots) = self.request(BotsRequest::List).await? else {
                return Err("unexpected answer to the agent list".to_owned());
            };
            let listed = bots
                .into_iter()
                .find(|listed| listed.bot.id == bot)
                .ok_or_else(|| "this agent no longer exists".to_owned())?;
            let history = self.history(bot).await?;
            Ok(Profile {
                name: listed.bot.spec.name,
                soul: listed.bot.spec.soul,
                recent: lines(&history.messages, 12),
            })
        })
    }

    fn send(&self, bot: BotId, text: String) -> Answer<'_, ()> {
        Box::pin(async move {
            self.request(BotsRequest::Queue {
                bot,
                text,
                images: Vec::new(),
                videos: Vec::new(),
                files: Vec::new(),
                reply_to: None,
            })
            .await
            .map(drop)
        })
    }

    fn status(&self, bot: BotId) -> Answer<'_, Status> {
        Box::pin(async move { Ok(status(&self.history(bot).await?)) })
    }

    fn stop(&self, bot: BotId) -> Answer<'_, ()> {
        Box::pin(async move { self.request(BotsRequest::Stop(bot)).await.map(drop) })
    }

    fn withdraw(&self, bot: BotId, text: String) -> Answer<'_, bool> {
        Box::pin(async move {
            let queued = self.history(bot).await?.queue;
            match queued.iter().rev().find(|queued| queued.text == text) {
                Some(queued) => self
                    .request(BotsRequest::Unqueue { bot, id: queued.id })
                    .await
                    .map(|_| true),
                None => Ok(false),
            }
        })
    }

    fn recent(&self, bot: BotId, limit: usize) -> Answer<'_, Vec<Line>> {
        Box::pin(async move { Ok(lines(&self.history(bot).await?.messages, limit)) })
    }

    fn replies(&self, bot: BotId) -> Answer<'_, mpsc::Receiver<String>> {
        Box::pin(async move {
            let client = self.connect().await?;
            let (sender, receiver) = mpsc::channel(16);
            let (ready, watching) = oneshot::channel();
            tokio::spawn(forward_replies(client, bot, sender, ready));
            watching
                .await
                .map_err(|_| "the agent watch ended before starting".to_owned())??;
            Ok(receiver)
        })
    }
}

async fn forward_replies(
    mut client: Client,
    bot: BotId,
    sender: mpsc::Sender<String>,
    ready: oneshot::Sender<Result<(), String>>,
) {
    let mut events = match client.request_stream::<Bots>(BotsRequest::Watch).await {
        Ok((_, events)) => {
            let _ = ready.send(Ok(()));
            events
        }
        Err(error) => {
            let _ = ready.send(Err(error.to_string()));
            return;
        }
    };
    loop {
        let event = tokio::select! {
            () = sender.closed() => return,
            event = events.next() => event,
        };
        match event {
            Some(Ok(BotEvent::Message { bot: from, message }))
                if from == bot && matches!(message.role, Role::Bot | Role::SideReply) =>
            {
                let text = message_text(&message.parts);
                if !text.is_empty() && sender.send(text).await.is_err() {
                    return;
                }
            }
            Some(Ok(_)) => {}
            Some(Err(_)) | None => return,
        }
    }
}

fn status(history: &History) -> Status {
    let parts = history.replying.as_deref().unwrap_or_default();
    Status {
        replying: history.replying.is_some(),
        running_tools: parts
            .iter()
            .filter_map(|part| match part {
                Part::Tool {
                    action,
                    outcome: None,
                    ..
                } => Some(action_name(action)),
                _ => None,
            })
            .collect(),
        queued: history.queue.len(),
        latest: Some(tail(&message_text(parts), SNIPPET_CHARS)).filter(|text| !text.is_empty()),
    }
}

pub fn lines(messages: &[ChatMessage], limit: usize) -> Vec<Line> {
    let mut out: Vec<Line> = messages
        .iter()
        .rev()
        .filter_map(|message| {
            let from = speaker(&message.role)?;
            let text = message_text(&message.parts);
            (!text.is_empty()).then(|| Line {
                from,
                text: tail(&text, SNIPPET_CHARS),
            })
        })
        .take(limit)
        .collect();
    out.reverse();
    out
}

fn speaker(role: &Role) -> Option<String> {
    Some(match role {
        Role::User | Role::SideAsk => "owner".to_owned(),
        Role::Bot | Role::SideReply => "agent".to_owned(),
        Role::Agent { name, .. } => format!("worker {name}"),
        Role::PeerBot { name, place, .. } => format!("agent {name} on {place}"),
        Role::Member { name, .. } => format!("agent {name}"),
        Role::Task { name, .. } => format!("scheduled task {name}"),
        Role::Compaction | Role::Clear | Role::Notice => return None,
    })
}

pub fn message_text(parts: &[Part]) -> String {
    parts
        .iter()
        .filter_map(|part| match part {
            Part::Text(text) => Some(text.trim()),
            _ => None,
        })
        .filter(|text| !text.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

fn action_name(action: &Action) -> String {
    match (action, serde_json::to_value(action)) {
        (Action::ToolCall { name, .. }, _) => name.clone(),
        (_, Ok(Value::String(variant))) => variant,
        (_, Ok(Value::Object(fields))) => fields.keys().next().cloned().unwrap_or_default(),
        _ => String::new(),
    }
}

fn describe(error: BotsError) -> String {
    match error {
        BotsError::NotFound(_) => "this agent no longer exists".to_owned(),
        BotsError::UnknownProvider(provider) => {
            format!("the agent's provider {provider} is unknown")
        }
        BotsError::Unusable { provider, reason } => format!("{provider} cannot run: {reason}"),
        BotsError::Busy(_) => "the agent is busy with another reply".to_owned(),
        BotsError::Agent(reason) | BotsError::Refused(reason) | BotsError::Storage(reason) => {
            reason
        }
    }
}

pub fn tail(text: &str, max: usize) -> String {
    let count = text.chars().count();
    if count <= max {
        return text.to_owned();
    }
    let kept: String = text.chars().skip(count - max).collect();
    format!("…{kept}")
}

#[cfg(test)]
mod tests {
    use mango_protocol::session::SessionId;

    use super::*;

    fn queued(id: u64) -> QueuedMessage {
        QueuedMessage {
            id,
            text: String::new(),
            attachments: Vec::new(),
            queued_at_ms: 0,
        }
    }

    fn message(role: Role, text: &str) -> ChatMessage {
        ChatMessage {
            id: 1,
            role,
            parts: vec![Part::Text(text.to_owned())],
            sent_at_ms: 0,
        }
    }

    #[test]
    fn lines_keep_the_latest_messages_oldest_first_and_skip_markers() {
        let messages = [
            message(Role::User, "one"),
            message(Role::Compaction, "summary"),
            message(Role::Bot, "two"),
            message(
                Role::Agent {
                    session: SessionId(3),
                    name: "fix-ci".to_owned(),
                    program: None,
                },
                "three",
            ),
            message(Role::Bot, "  "),
        ];
        assert_eq!(
            lines(&messages, 2),
            [
                Line {
                    from: "agent".to_owned(),
                    text: "two".to_owned()
                },
                Line {
                    from: "worker fix-ci".to_owned(),
                    text: "three".to_owned()
                },
            ]
        );
    }

    #[test]
    fn status_lists_running_tools_queue_and_reply_tail() {
        let history = History {
            messages: Vec::new(),
            replying: Some(vec![
                Part::Text("Looking".to_owned()),
                Part::Tool {
                    call: 1,
                    action: Action::WebSearch {
                        query: "q".to_owned(),
                        max_results: 3,
                    },
                    outcome: None,
                },
                Part::Tool {
                    call: 2,
                    action: Action::ToolCall {
                        name: "Bash".to_owned(),
                        input: String::new(),
                    },
                    outcome: None,
                },
                Part::Text("into it".to_owned()),
            ]),
            queue: vec![queued(1), queued(2)],
        };
        assert_eq!(
            status(&history),
            Status {
                replying: true,
                running_tools: vec!["WebSearch".to_owned(), "Bash".to_owned()],
                queued: 2,
                latest: Some("Looking\ninto it".to_owned()),
            }
        );
        let idle = History {
            messages: Vec::new(),
            replying: None,
            queue: Vec::new(),
        };
        assert_eq!(
            status(&idle),
            Status {
                replying: false,
                running_tools: Vec::new(),
                queued: 0,
                latest: None,
            }
        );
    }

    #[test]
    fn tail_keeps_the_end_of_long_text() {
        assert_eq!(tail("abc", 5), "abc");
        assert_eq!(tail("abcdef", 3), "…def");
    }
}
