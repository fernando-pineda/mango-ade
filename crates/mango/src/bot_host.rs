use std::path::PathBuf;
use std::sync::Arc;

use mango_bots::{BotNotification, BotNotificationKind, Host, NewWorker};
use mango_protocol::bots::{BlockingPrompt, BotId, Computer, Key, KeysSent, PeerBot, PromptKind};
use mango_protocol::session::SessionError;
use mango_protocol::session::{OwnedSession, SessionId, SessionInfo};
use mango_push::{BotPushEvent, BotPushNotification, PushService};
use mango_session::{KeysError, PasteError, SessionService, TrustError};
use mango_transport::{IdentitySource, TailscaleCli};

use crate::command::CommandError;
use crate::displays::Displays;
use crate::peers::PeerDirectory;

pub struct BotHost<I = TailscaleCli> {
    pub sessions: SessionService,
    pub displays: Displays,
    pub vault_dir: PathBuf,
    pub peers: Arc<PeerDirectory<I>>,
    pub push: PushService,
}

impl<I: IdentitySource> Host for BotHost<I> {
    async fn agents(&self) -> Result<Vec<OwnedSession>, String> {
        self.sessions.infos().map_err(describe)
    }

    async fn create_agent(&self, bot: BotId, worker: NewWorker) -> Result<SessionInfo, String> {
        if let Some(dir) = worker.cwd.as_deref() {
            let meta = tokio::fs::metadata(dir)
                .await
                .map_err(|_| format!("working directory does not exist: {dir}"))?;
            if !meta.is_dir() {
                return Err(format!("working directory is not a directory: {dir}"));
            }
        }
        self.sessions
            .create_worker(bot, worker.name, worker.cwd, worker.command, worker.gh_user)
            .await
            .map_err(describe)
    }

    async fn close_agent(&self, agent: SessionId, tree: bool) -> Result<Vec<SessionId>, String> {
        self.sessions
            .close_session(agent, tree)
            .await
            .map_err(describe)
    }

    async fn rename_agent(&self, agent: SessionId, name: &str) -> Result<(), String> {
        self.sessions.rename_worker(agent, name).map_err(describe)
    }

    async fn agent_prompt(&self, agent: SessionId) -> Result<Option<BlockingPrompt>, String> {
        self.sessions.blocking_prompt(agent).await.map_err(describe)
    }

    async fn send_keys(
        &self,
        agent: SessionId,
        keys: &[Key],
        may_answer: &[PromptKind],
    ) -> Result<KeysSent, String> {
        self.sessions
            .send_keys(agent, keys, may_answer)
            .await
            .map_err(|error| match error {
                KeysError::Session(error) => describe(error),
                KeysError::NotAllowed(prompt) => format!(
                    "session {} shows a {} prompt and the owner has not allowed you to answer that kind; no key was sent. Ask the owner to respond in the terminal or to allow it in your bot settings.\nPrompt: {}",
                    agent.0,
                    prompt.kind.label(),
                    serde_json::json!(prompt)
                ),
            })
    }

    async fn accept_trust(&self, agent: SessionId) -> Result<Option<BlockingPrompt>, String> {
        self.sessions
            .accept_trust(agent)
            .await
            .map_err(|error| match error {
                TrustError::Session(error) => describe(error),
                TrustError::Skipped(reason) => reason,
            })
    }

    async fn default_agent_cwd(&self) -> Option<PathBuf> {
        std::env::current_dir().ok()
    }

    async fn prompt(&self, agent: SessionId, text: &str) -> Result<(), String> {
        self.sessions
            .paste_and_enter(agent, text.to_owned())
            .await
            .map_err(|error| match error {
                PasteError::Session(error) => describe(error),
                PasteError::NotReporting => format!(
                    "session {} is not running a recognized agent and has not reported a status with `mango status`; bots prompt only agents",
                    agent.0
                ),
                PasteError::Outdated => {
                    "this agent started before bots could prompt it; restart the agent first"
                        .to_owned()
                }
                PasteError::NotReading => {
                    "the agent is not reading its input; nothing was typed".to_owned()
                }
                PasteError::BlockedByPrompt(prompt) => format!(
                    "session {} is blocked on an interactive {} prompt; the prompt was not delivered. Answer it with send_keys if the owner allowed you that kind of prompt, otherwise ask the owner to respond in the terminal.\nPrompt: {}\nTerminal screen:\n{}",
                    agent.0,
                    prompt.kind.label(),
                    serde_json::json!(prompt),
                    prompt.excerpt
                ),
            })
    }

    async fn read(&self, agent: SessionId, lines: u32) -> Result<String, String> {
        self.sessions
            .last_lines(agent, lines)
            .await
            .map_err(describe)
    }

    async fn browse(&self, bot: BotId, url: &str) -> Result<(), String> {
        self.displays.browse(bot, url).await
    }

    async fn screenshot(&self, bot: BotId) -> Result<Vec<u8>, String> {
        self.displays.screenshot(bot).await
    }

    async fn open_screen(&self, bot: BotId) -> Result<Option<Vec<u8>>, String> {
        self.displays.open_screen(bot).await
    }

    async fn computer(&self, bot: BotId, action: Computer) -> Result<(), String> {
        self.displays.computer(bot, action).await
    }

    async fn close_display(&self, bot: BotId) {
        self.displays.close_bot(bot).await;
    }

    async fn login_env(&self) -> Vec<(String, String)> {
        self.sessions.login_env().await
    }

    async fn read_login_env_again(&self) -> Vec<(String, String)> {
        self.sessions.read_login_env_again().await
    }

    async fn password(&self, entry: &str) -> Result<Option<String>, String> {
        mango_vault::read_password(&self.vault_dir, entry)
            .await
            .map(|password| password.map(|password| password.expose().to_owned()))
            .map_err(|error| error.to_string())
    }

    async fn place_name(&self) -> String {
        self.peers.place_name()
    }

    async fn peer_bots(&self) -> Vec<PeerBot> {
        self.peers.peer_bots().await
    }

    async fn send_peer_bot_message(
        &self,
        place: &str,
        bot: BotId,
        from_place: &str,
        from_bot: BotId,
        from_name: &str,
        message: &str,
    ) -> Result<(), String> {
        self.peers
            .send_peer_bot_message(place, bot, from_place, from_bot, from_name, message)
            .await
    }

    fn notify_bot(&self, notification: BotNotification) {
        let event = match notification.kind {
            BotNotificationKind::Finished { snippet } => BotPushEvent::Finished { snippet },
            BotNotificationKind::Failed { error } => BotPushEvent::Failed { error },
            BotNotificationKind::AgentReport {
                agent_name, text, ..
            } => BotPushEvent::AgentReport { agent_name, text },
        };
        self.push.notify_bot(BotPushNotification {
            bot: notification.bot,
            bot_name: notification.bot_name,
            event,
        });
    }
}

fn describe(error: SessionError) -> String {
    CommandError::from(error).to_string()
}
