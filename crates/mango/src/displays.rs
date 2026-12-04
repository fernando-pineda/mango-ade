use std::path::PathBuf;

use mango_daemon::{Evidence, Services};
use mango_host::RunPath;
use mango_protocol::bots::{BotId, Computer};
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
    use mango_display::family::{
        Action, ActionOutput, Click, DisplayError, Point, ScrollDirection, Target,
    };
    use mango_protocol::bots::ScrollDirection as BotScroll;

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
            bot_profiles: PathBuf,
            login_path: RunPath,
            timeline: mpsc::UnboundedSender<(SessionId, TimelineEvent)>,
            browser_opened: mpsc::UnboundedSender<SessionId>,
        ) -> Result<(Services, Self), DaemonCommandError> {
            let displays = DisplayService::new(
                state_dir,
                bot_profiles,
                DISPLAY_IDLE,
                login_path,
                timeline.clone(),
                browser_opened,
            )
            .await?;
            let services = services
                .with(VaultService::new(
                    vault_dir,
                    DisplayTypist(displays.clone()),
                    timeline,
                ))?
                .with(displays.clone())?;
            Ok((services, Self(Some(displays))))
        }

        pub fn running(&self, pid: u32) -> Option<Evidence> {
            match self.0.as_ref()?.running(pid)? {
                Target::Agent(session) => Some(Evidence::Session(session)),
                Target::Bot(bot) => Some(Evidence::Bot(bot)),
                Target::Owner => None,
            }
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

    impl Displays {
        fn service(&self) -> Result<&DisplayService, String> {
            self.0
                .as_ref()
                .ok_or_else(|| "this Host runs without displays".to_owned())
        }

        pub async fn browse(&self, bot: BotId, url: &str) -> Result<(), String> {
            self.service()?
                .open_url(Target::Bot(bot), url, None)
                .await
                .map_err(|error| error.to_string())
        }

        pub async fn screenshot(&self, bot: BotId) -> Result<Vec<u8>, String> {
            match self
                .service()?
                .act(Target::Bot(bot), Action::Screenshot)
                .await
                .map_err(|error| error.to_string())?
            {
                ActionOutput::Screenshot(screenshot) => Ok(screenshot.png),
                other => Err(format!("the display answered {other:?} to a screenshot")),
            }
        }

        pub async fn open_screen(&self, bot: BotId) -> Result<Option<Vec<u8>>, String> {
            if !self.service()?.is_open(Target::Bot(bot)).await {
                return Ok(None);
            }
            self.screenshot(bot).await.map(Some)
        }

        pub async fn computer(&self, bot: BotId, computer: Computer) -> Result<(), String> {
            let at = |x, y| Some(Point { x, y });
            let action = match computer {
                Computer::Click { x, y } => Action::LeftClick(Click {
                    at: at(x, y),
                    modifiers: None,
                }),
                Computer::Move { x, y } => Action::MouseMove(Point { x, y }),
                Computer::Type(text) => Action::Type(text),
                Computer::Key(combo) => Action::Key { combo, repeat: 1 },
                Computer::Scroll { direction, x, y } => Action::Scroll {
                    direction: match direction {
                        BotScroll::Up => ScrollDirection::Up,
                        BotScroll::Down => ScrollDirection::Down,
                        BotScroll::Left => ScrollDirection::Left,
                        BotScroll::Right => ScrollDirection::Right,
                    },
                    amount: 3,
                    at: at(x, y),
                    modifiers: None,
                },
            };
            self.service()?
                .act(Target::Bot(bot), action)
                .await
                .map(|_| ())
                .map_err(|error| error.to_string())
        }

        pub async fn close_bot(&self, bot: BotId) {
            let Some(displays) = &self.0 else { return };
            if let Err(error) = displays.delete_bot(bot).await {
                eprintln!(
                    "cannot close the display or remove the browser profile of bot {}: {error}",
                    bot.0
                );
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
        _bot_profiles: PathBuf,
        _login_path: RunPath,
        timeline: mpsc::UnboundedSender<(SessionId, TimelineEvent)>,
        _browser_opened: mpsc::UnboundedSender<SessionId>,
    ) -> Result<(Services, Self), DaemonCommandError> {
        Ok((
            services.with(VaultService::new(vault_dir, NoDisplay, timeline))?,
            Self,
        ))
    }

    pub fn running(&self, _pid: u32) -> Option<Evidence> {
        None
    }

    pub async fn start_agent(&self, _session: SessionId) {}

    pub async fn close(&self, _session: SessionId) {}

    pub async fn browse(&self, _bot: BotId, _url: &str) -> Result<(), String> {
        Err(NO_DISPLAYS.to_owned())
    }

    pub async fn screenshot(&self, _bot: BotId) -> Result<Vec<u8>, String> {
        Err(NO_DISPLAYS.to_owned())
    }

    pub async fn open_screen(&self, _bot: BotId) -> Result<Option<Vec<u8>>, String> {
        Ok(None)
    }

    pub async fn computer(&self, _bot: BotId, _computer: Computer) -> Result<(), String> {
        Err(NO_DISPLAYS.to_owned())
    }

    pub async fn close_bot(&self, _bot: BotId) {}
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
const NO_DISPLAYS: &str = "displays run only on a Linux or macOS Host";
