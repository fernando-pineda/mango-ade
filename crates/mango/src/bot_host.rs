use std::path::PathBuf;
use std::sync::Arc;

use mango_bots::{BotNotification, BotNotificationKind, Host, NewWorker};
use mango_daemon::{EventSink, Service};
use mango_protocol::bots::{BlockingPrompt, BotId, Computer, Key, KeysSent, PeerBot, PromptKind};
use mango_protocol::session::SessionError;
use mango_protocol::session::{OwnedSession, SessionId, SessionInfo};
use mango_push::{BotPushEvent, BotPushNotification, PushService};
use mango_session::{KeysError, PasteError, SessionService, TrustError};
use mango_transport::{IdentitySource, TailscaleCli};
use mango_vault::{
    Entry, EntryChange, Password, TypingFailed, Typist, VaultError, VaultRequest, VaultResponse,
    VaultService,
};

use crate::command::CommandError;
use crate::displays::Displays;
use crate::peers::PeerDirectory;

pub struct BotHost<I = TailscaleCli> {
    pub sessions: SessionService,
    pub displays: Displays,
    pub vault_dir: PathBuf,
    pub vault_write_lock: Arc<tokio::sync::Mutex<()>>,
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

    async fn set_password(
        &self,
        entry: &str,
        value: Option<&str>,
        note: &str,
    ) -> Result<(), String> {
        let _guard = self.vault_write_lock.lock().await;
        upsert_vault_password(&self.vault_dir, entry, value, note).await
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
            BotNotificationKind::IncomingCall { call_id, reason } => {
                BotPushEvent::IncomingCall { call_id, reason }
            }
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

async fn upsert_vault_password(
    vault_dir: &std::path::Path,
    entry: &str,
    value: Option<&str>,
    note: &str,
) -> Result<(), String> {
    struct NoopTypist;
    impl Typist for NoopTypist {
        async fn type_text(&self, _session: SessionId, _text: &str) -> Result<(), TypingFailed> {
            Err(TypingFailed)
        }
    }
    let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
    let vault = VaultService::new(vault_dir.to_path_buf(), NoopTypist, tx);
    let secret = value.map(str::trim).filter(|v| !v.is_empty());
    match secret {
        Some(secret_value) => {
            let updated = vault
                .handle(
                    VaultRequest::Update {
                        name: entry.to_owned(),
                        change: EntryChange {
                            name: entry.to_owned(),
                            user: String::new(),
                            password: Some(Password::new(secret_value.to_owned())),
                            note: note.to_owned(),
                        },
                    },
                    EventSink::detached(),
                )
                .await;
            match updated {
                VaultResponse::Stored => Ok(()),
                VaultResponse::Error(VaultError::UnknownEntry(_)) => {
                    match vault
                        .handle(
                            VaultRequest::Add(Entry {
                                name: entry.to_owned(),
                                user: String::new(),
                                password: Password::new(secret_value.to_owned()),
                                note: note.to_owned(),
                            }),
                            EventSink::detached(),
                        )
                        .await
                    {
                        VaultResponse::Stored => Ok(()),
                        VaultResponse::Error(error) => Err(error.to_string()),
                        other => Err(format!("unexpected vault response: {other:?}")),
                    }
                }
                VaultResponse::Error(error) => Err(error.to_string()),
                other => Err(format!("unexpected vault response: {other:?}")),
            }
        }
        None => match vault
            .handle(
                VaultRequest::Delete {
                    name: entry.to_owned(),
                },
                EventSink::detached(),
            )
            .await
        {
            VaultResponse::Deleted | VaultResponse::Error(VaultError::UnknownEntry(_)) => Ok(()),
            VaultResponse::Error(error) => Err(error.to_string()),
            other => Err(format!("unexpected vault response: {other:?}")),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn upsert_vault_password_adds_updates_and_deletes_real_vault_entry() {
        let dir = std::env::temp_dir().join(format!(
            "mango-bot-host-vault-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            std::fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(&dir)
                .unwrap();
        }
        #[cfg(not(unix))]
        std::fs::create_dir_all(&dir).unwrap();

        upsert_vault_password(&dir, "VOICE_FISH_API_KEY", Some("sk-first"), "Fish key")
            .await
            .unwrap();
        let read1 = mango_vault::read_password(&dir, "VOICE_FISH_API_KEY")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(read1.expose(), "sk-first");

        upsert_vault_password(&dir, "VOICE_FISH_API_KEY", Some("sk-second"), "Fish key")
            .await
            .unwrap();
        let read2 = mango_vault::read_password(&dir, "VOICE_FISH_API_KEY")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(read2.expose(), "sk-second");

        upsert_vault_password(&dir, "VOICE_FISH_API_KEY", None, "Fish key")
            .await
            .unwrap();
        assert!(
            mango_vault::read_password(&dir, "VOICE_FISH_API_KEY")
                .await
                .unwrap()
                .is_none()
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
