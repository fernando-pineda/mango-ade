use std::path::PathBuf;

use mango_daemon::Services;
use mango_host::RunPath;
use mango_protocol::session::{SessionId, TimelineEvent};
use mango_vault::{TypingFailed, Typist, VaultService};
use tokio::sync::mpsc;

use crate::daemon::DaemonCommandError;

pub struct NoDisplay;

impl Typist for NoDisplay {
    async fn type_text(&self, _session: SessionId, _text: &str) -> Result<(), TypingFailed> {
        Err(TypingFailed)
    }
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub use shared::Displays;

#[cfg(any(target_os = "linux", target_os = "macos"))]
mod shared {
    use std::time::Duration;

    use mango_display::DisplayService;
    use mango_display::family::{Action, DisplayError, Target};

    use super::*;

    const DISPLAY_IDLE: Duration = Duration::from_secs(15 * 60);

    #[derive(Clone)]
    pub struct Displays(Option<DisplayService>);

    impl Displays {
        pub fn none() -> Self {
            Self(None)
        }

        pub async fn start(
            services: Services,
            vault_dir: PathBuf,
            state_dir: PathBuf,
            login_path: RunPath,
            timeline: mpsc::UnboundedSender<(SessionId, TimelineEvent)>,
        ) -> Result<(Services, Self), DaemonCommandError> {
            let displays =
                DisplayService::new(state_dir, DISPLAY_IDLE, login_path, timeline.clone()).await?;
            let services = services
                .with(VaultService::new(
                    vault_dir,
                    DisplayTypist(displays.clone()),
                    timeline,
                ))?
                .with(displays.clone())?;
            Ok((services, Self(Some(displays))))
        }

        pub fn agent_running(&self, pid: u32) -> Option<SessionId> {
            self.0.as_ref()?.agent_running(pid)
        }

        pub async fn start_agent(&self, session: SessionId) {
            if cfg!(target_os = "macos") {
                return;
            }
            let Some(displays) = &self.0 else { return };
            if let Err(error) = displays.start(Target::Agent(session)).await {
                eprintln!("cannot start the display of session {}: {error}", session.0);
            }
        }

        pub async fn close(&self, session: SessionId) {
            let Some(displays) = &self.0 else { return };
            match displays.close(Target::Agent(session)).await {
                Ok(()) | Err(DisplayError::NotOpen(_)) => {}
                Err(error) => {
                    eprintln!("cannot close the display of session {}: {error}", session.0)
                }
            }
        }
    }

    struct DisplayTypist(DisplayService);

    impl Typist for DisplayTypist {
        async fn type_text(&self, session: SessionId, text: &str) -> Result<(), TypingFailed> {
            let action = Action::Type(text.to_owned());
            match self.0.act(Target::Agent(session), action).await {
                Ok(_) => Ok(()),
                Err(error) => {
                    eprintln!(
                        "cannot type into the display of session {}: {error}",
                        session.0
                    );
                    Err(TypingFailed)
                }
            }
        }
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
#[derive(Clone)]
pub struct Displays;

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
impl Displays {
    pub fn none() -> Self {
        Self
    }

    pub async fn start(
        services: Services,
        vault_dir: PathBuf,
        _state_dir: PathBuf,
        _login_path: RunPath,
        timeline: mpsc::UnboundedSender<(SessionId, TimelineEvent)>,
    ) -> Result<(Services, Self), DaemonCommandError> {
        Ok((
            services.with(VaultService::new(vault_dir, NoDisplay, timeline))?,
            Self,
        ))
    }

    pub fn agent_running(&self, _pid: u32) -> Option<SessionId> {
        None
    }

    pub async fn start_agent(&self, _session: SessionId) {}

    pub async fn close(&self, _session: SessionId) {}
}
