use std::path::PathBuf;

use mango_daemon::{Evidence, Services};
use mango_host::RunPath;
use mango_protocol::bots::{
    BotId, BrowserStep, Computer, FlowCommand, ImageFormat, PageRequest, PageToolCall,
};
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

    use mango_display::family::{
        Action, ActionOutput, Click, DisplayError, Point, ScrollDirection, Target,
    };
    use mango_display::{DisplayService, Look};
    use mango_protocol::bots::ScrollDirection as BotScroll;

    use super::*;

    const DISPLAY_IDLE: Duration = Duration::from_secs(15 * 60);
    const DEFAULT_SCROLL: u8 = 3;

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
            let Some(displays) = &self.0 else {
                return;
            };
            if let Err(error) = displays.start(Target::Agent(session)).await {
                eprintln!("cannot start the display of session {}: {error}", session.0);
            }
        }

        pub async fn close(&self, session: SessionId) {
            let Some(displays) = &self.0 else {
                return;
            };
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

        pub async fn browser_snapshot(&self, bot: BotId, diff: bool) -> Result<String, String> {
            let look = if diff { Look::Changes } else { Look::Full };
            self.service()?
                .browser_snapshot(Target::Bot(bot), look)
                .await
                .map_err(browser_failed)
        }

        pub async fn browser_act(
            &self,
            bot: BotId,
            steps: Vec<BrowserStep>,
        ) -> Result<String, String> {
            self.service()?.browser_act(Target::Bot(bot), &steps).await
        }

        pub async fn browser_flow(
            &self,
            bot: BotId,
            command: FlowCommand,
        ) -> Result<String, String> {
            self.service()?
                .browser_flow(Target::Bot(bot), &command)
                .await
        }

        pub async fn browser_fetch(
            &self,
            bot: BotId,
            request: PageRequest,
        ) -> Result<String, String> {
            self.service()?
                .browser_fetch(Target::Bot(bot), &request)
                .await
        }

        pub async fn browser_network(
            &self,
            bot: BotId,
            filter: Option<String>,
            id: Option<u32>,
        ) -> Result<String, String> {
            self.service()?
                .browser_network(Target::Bot(bot), filter.as_deref(), id)
                .await
                .map_err(browser_failed)
        }

        pub async fn page_tools(
            &self,
            bot: BotId,
            call: Option<PageToolCall>,
        ) -> Result<String, String> {
            self.service()?
                .page_tools(Target::Bot(bot), call.as_ref())
                .await
        }

        pub async fn capture(&self, bot: BotId, format: ImageFormat) -> Result<Vec<u8>, String> {
            self.service()?
                .shot(Target::Bot(bot), format)
                .await
                .map(|shot| shot.data)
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
            let scale = self
                .service()?
                .shot_scale(Target::Bot(bot))
                .await
                .map_err(|error| error.to_string())?;
            let action = display_action(computer, scale);
            self.service()?
                .act(Target::Bot(bot), action)
                .await
                .map(|_| ())
                .map_err(|error| error.to_string())
        }

        pub async fn close_bot(&self, bot: BotId) {
            let Some(displays) = &self.0 else {
                return;
            };
            if let Err(error) = displays.delete_bot(bot).await {
                eprintln!(
                    "cannot close the display or remove the browser profile of bot {}: {error}",
                    bot.0
                );
            }
        }
    }

    fn display_action(computer: Computer, scale: f64) -> Action {
        let point = |x: u16, y: u16| Point {
            x: scaled(x, scale),
            y: scaled(y, scale),
        };
        let click = |x, y| Click {
            at: Some(point(x, y)),
            modifiers: None,
        };
        match computer {
            Computer::Click { x, y } => Action::LeftClick(click(x, y)),
            Computer::DoubleClick { x, y } => Action::DoubleClick(click(x, y)),
            Computer::RightClick { x, y } => Action::RightClick(click(x, y)),
            Computer::Move { x, y } => Action::MouseMove(point(x, y)),
            Computer::Drag {
                start_x,
                start_y,
                x,
                y,
            } => Action::LeftClickDrag {
                start: point(start_x, start_y),
                end: point(x, y),
                modifiers: None,
            },
            Computer::Type(text) => Action::Type(text),
            Computer::Key(combo) => Action::Key { combo, repeat: 1 },
            Computer::Scroll {
                direction,
                x,
                y,
                amount,
            } => Action::Scroll {
                direction: match direction {
                    BotScroll::Up => ScrollDirection::Up,
                    BotScroll::Down => ScrollDirection::Down,
                    BotScroll::Left => ScrollDirection::Left,
                    BotScroll::Right => ScrollDirection::Right,
                },
                amount: amount.unwrap_or(DEFAULT_SCROLL),
                at: Some(point(x, y)),
                modifiers: None,
            },
            Computer::Wait { ms } => Action::Wait { duration_ms: ms },
        }
    }

    fn scaled(value: u16, scale: f64) -> u16 {
        (f64::from(value) * scale)
            .round()
            .clamp(0.0, f64::from(u16::MAX)) as u16
    }

    fn browser_failed(error: DisplayError) -> String {
        match error {
            DisplayError::NotOpen(_) => {
                "the browser is not open; call browser_open first".to_owned()
            }
            error => error.to_string(),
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

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn computer_coordinates_map_from_the_scaled_screenshot_to_the_display() {
            assert_eq!(
                display_action(Computer::Click { x: 100, y: 50 }, 2.0),
                Action::LeftClick(Click {
                    at: Some(Point { x: 200, y: 100 }),
                    modifiers: None,
                })
            );
            assert_eq!(
                display_action(
                    Computer::Drag {
                        start_x: 10,
                        start_y: 20,
                        x: 30,
                        y: 40,
                    },
                    1.5
                ),
                Action::LeftClickDrag {
                    start: Point { x: 15, y: 30 },
                    end: Point { x: 45, y: 60 },
                    modifiers: None,
                }
            );
            assert_eq!(
                display_action(Computer::RightClick { x: 7, y: 8 }, 1.0),
                Action::RightClick(Click {
                    at: Some(Point { x: 7, y: 8 }),
                    modifiers: None,
                })
            );
            assert_eq!(
                display_action(Computer::DoubleClick { x: 7, y: 8 }, 1.0),
                Action::DoubleClick(Click {
                    at: Some(Point { x: 7, y: 8 }),
                    modifiers: None,
                })
            );
            assert_eq!(
                display_action(Computer::Wait { ms: 300 }, 2.0),
                Action::Wait { duration_ms: 300 }
            );
        }

        #[test]
        fn scroll_uses_the_given_amount_or_three_notches() {
            let scroll = |amount| Computer::Scroll {
                direction: BotScroll::Down,
                x: 1,
                y: 1,
                amount,
            };
            for (amount, expected) in [(None, 3), (Some(12), 12)] {
                assert_eq!(
                    display_action(scroll(amount), 1.0),
                    Action::Scroll {
                        direction: ScrollDirection::Down,
                        amount: expected,
                        at: Some(Point { x: 1, y: 1 }),
                        modifiers: None,
                    }
                );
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

    pub async fn browser_snapshot(&self, _bot: BotId, _diff: bool) -> Result<String, String> {
        Err(NO_DISPLAYS.to_owned())
    }

    pub async fn browser_act(
        &self,
        _bot: BotId,
        _steps: Vec<BrowserStep>,
    ) -> Result<String, String> {
        Err(NO_DISPLAYS.to_owned())
    }

    pub async fn browser_flow(&self, _bot: BotId, _command: FlowCommand) -> Result<String, String> {
        Err(NO_DISPLAYS.to_owned())
    }

    pub async fn browser_fetch(
        &self,
        _bot: BotId,
        _request: PageRequest,
    ) -> Result<String, String> {
        Err(NO_DISPLAYS.to_owned())
    }

    pub async fn browser_network(
        &self,
        _bot: BotId,
        _filter: Option<String>,
        _id: Option<u32>,
    ) -> Result<String, String> {
        Err(NO_DISPLAYS.to_owned())
    }

    pub async fn page_tools(
        &self,
        _bot: BotId,
        _call: Option<PageToolCall>,
    ) -> Result<String, String> {
        Err(NO_DISPLAYS.to_owned())
    }

    pub async fn capture(&self, _bot: BotId, _format: ImageFormat) -> Result<Vec<u8>, String> {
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
