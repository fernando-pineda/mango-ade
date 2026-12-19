use std::process::Stdio;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use tokio::process::Command;
use tokio::sync::broadcast;

use crate::driver::{
    AxSnapshot, DesktopDriver, DriverError, DriverEvent, ExecAction, OverlayCommand,
    PermissionKind, Permissions,
};
use crate::frame::{Frame, FrameRing};
use crate::geometry::{DisplayGeometry, Point};
use crate::protocol::MouseButton;

const TAKEOVER_DISTANCE: f64 = 24.0;
const TAKEOVER_POLL: Duration = Duration::from_millis(80);

#[derive(Debug, Default)]
struct X11State {
    ring: Option<FrameRing>,
    seq: u64,
    overlays: Vec<OverlayCommand>,
    agent_active: bool,
    synthetic: Option<Point>,
    acting: u32,
    actions: u64,
}

struct Acting(X11Driver);

impl Drop for Acting {
    fn drop(&mut self) {
        self.0.with(|state| {
            state.acting = state.acting.saturating_sub(1);
            state.actions += 1;
        });
    }
}

fn allowed_url(url: &str) -> bool {
    url.split_once(':').is_some_and(|(scheme, _)| {
        matches!(
            scheme.to_ascii_lowercase().as_str(),
            "http" | "https" | "mailto"
        )
    })
}

#[derive(Debug, Clone)]
pub struct X11Driver {
    display: String,
    max_width: u32,
    state: Arc<Mutex<X11State>>,
    events: broadcast::Sender<DriverEvent>,
}

impl X11Driver {
    pub fn new(display: String) -> Self {
        let driver = Self {
            display,
            max_width: 1280,
            state: Arc::default(),
            events: broadcast::channel(64).0,
        };
        tokio::spawn(watch_takeover(driver.clone()));
        driver
    }

    fn with<T>(&self, apply: impl FnOnce(&mut X11State) -> T) -> T {
        apply(&mut self.state.lock().unwrap_or_else(PoisonError::into_inner))
    }

    pub fn overlays(&self) -> Vec<OverlayCommand> {
        self.with(|state| state.overlays.clone())
    }

    async fn output(&self, program: &str, args: &[String]) -> Result<Vec<u8>, DriverError> {
        let output = Command::new(program)
            .args(args)
            .env("DISPLAY", &self.display)
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .output()
            .await
            .map_err(|error| DriverError::Unavailable(format!("{program}: {error}")))?;
        if !output.status.success() {
            return Err(DriverError::Failed(format!(
                "{program}: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            )));
        }
        Ok(output.stdout)
    }

    async fn xdotool(&self, args: Vec<String>) -> Result<String, DriverError> {
        Ok(String::from_utf8_lossy(&self.output("xdotool", &args).await?).into_owned())
    }

    async fn pointer(&self) -> Result<Point, DriverError> {
        let text = self.xdotool(vec!["getmouselocation".into()]).await?;
        let value = |key: &str| {
            text.split_whitespace()
                .find_map(|part| part.strip_prefix(key))
                .and_then(|value| value.parse::<f64>().ok())
        };
        Ok(Point {
            x: value("x:").unwrap_or_default(),
            y: value("y:").unwrap_or_default(),
        })
    }

    async fn perform(&self, action: &ExecAction) -> Result<(), DriverError> {
        match action {
            ExecAction::Click {
                at,
                button: which,
                count,
                ..
            } => {
                self.move_to(*at).await?;
                self.xdotool(vec![
                    "click".into(),
                    "--repeat".into(),
                    count.to_string(),
                    button(*which).into(),
                ])
                .await?;
            }
            ExecAction::Move { at } => self.move_to(*at).await?,
            ExecAction::Drag { from, to } => {
                self.move_to(*from).await?;
                self.xdotool(vec!["mousedown".into(), "1".into()]).await?;
                self.move_to(*to).await?;
                self.xdotool(vec!["mouseup".into(), "1".into()]).await?;
            }
            ExecAction::Scroll { at, dx, dy } => {
                self.move_to(*at).await?;
                for (amount, positive, negative) in [(*dy, "5", "4"), (*dx, "7", "6")] {
                    let clicks = amount.abs().round().min(50.0) as u32;
                    if clicks > 0 {
                        self.xdotool(vec![
                            "click".into(),
                            "--repeat".into(),
                            clicks.to_string(),
                            if amount > 0.0 { positive } else { negative }.into(),
                        ])
                        .await?;
                    }
                }
            }
            ExecAction::Type { text, .. } => {
                self.xdotool(vec![
                    "type".into(),
                    "--delay".into(),
                    "2".into(),
                    "--".into(),
                    text.clone(),
                ])
                .await?;
            }
            ExecAction::Hotkey { keys } => {
                let combo = keys
                    .iter()
                    .map(|key| x11_key(key))
                    .collect::<Vec<_>>()
                    .join("+");
                self.xdotool(vec!["key".into(), combo]).await?;
            }
            ExecAction::OpenApp { name } => {
                if name.contains('/') || name.contains("..") {
                    return Err(DriverError::Failed(format!("{name} is not an app name")));
                }
                Command::new("gtk-launch")
                    .arg(name)
                    .env("DISPLAY", &self.display)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .map_err(|error| DriverError::Failed(format!("open {name}: {error}")))?;
            }
            ExecAction::Menu { .. } => return Err(DriverError::Unsupported("menu paths on Linux")),
            ExecAction::QuitApp { .. } => {
                return Err(DriverError::Unsupported("quitting apps on Linux"));
            }
            ExecAction::Volume { .. } => {
                return Err(DriverError::Unsupported("volume control on Linux"));
            }
            ExecAction::Brightness { .. } => {
                return Err(DriverError::Unsupported("brightness control on Linux"));
            }
            ExecAction::OpenUrl { url } => {
                if !allowed_url(url) {
                    return Err(DriverError::Failed(
                        "only http, https and mailto links open".into(),
                    ));
                }
                Command::new("xdg-open")
                    .arg(url)
                    .env("DISPLAY", &self.display)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .map_err(|error| DriverError::Failed(format!("open {url}: {error}")))?;
            }
        }
        Ok(())
    }

    async fn move_to(&self, at: Point) -> Result<(), DriverError> {
        self.with(|state| state.synthetic = Some(at));
        self.xdotool(vec![
            "mousemove".into(),
            "--sync".into(),
            format!("{}", at.x.round()),
            format!("{}", at.y.round()),
        ])
        .await
        .map(|_| ())
    }
}

async fn watch_takeover(driver: X11Driver) {
    loop {
        tokio::time::sleep(TAKEOVER_POLL).await;
        if Arc::strong_count(&driver.state) <= 1 {
            return;
        }
        let (active, synthetic, before) = driver.with(|state| {
            (
                state.agent_active,
                state.synthetic,
                (state.acting, state.actions),
            )
        });
        if !active || before.0 > 0 {
            continue;
        }
        let Ok(now) = driver.pointer().await else {
            continue;
        };
        if driver.with(|state| (state.acting, state.actions)) != before {
            continue;
        }
        match synthetic {
            Some(expected)
                if (now.x - expected.x).hypot(now.y - expected.y) > TAKEOVER_DISTANCE =>
            {
                driver.with(|state| state.synthetic = Some(now));
                let _ = driver.events.send(DriverEvent::UserInput { at: now });
            }
            None => driver.with(|state| state.synthetic = Some(now)),
            _ => {}
        }
    }
}

pub fn x11_key(key: &str) -> String {
    match key {
        "cmd" | "ctrl" => "ctrl".to_owned(),
        "alt" => "alt".to_owned(),
        "shift" => "shift".to_owned(),
        "enter" | "return" => "Return".to_owned(),
        "escape" => "Escape".to_owned(),
        "tab" => "Tab".to_owned(),
        "backspace" => "BackSpace".to_owned(),
        "delete" | "forwarddelete" => "Delete".to_owned(),
        "space" => "space".to_owned(),
        "up" => "Up".to_owned(),
        "down" => "Down".to_owned(),
        "left" => "Left".to_owned(),
        "right" => "Right".to_owned(),
        "pageup" => "Prior".to_owned(),
        "pagedown" => "Next".to_owned(),
        "home" => "Home".to_owned(),
        "end" => "End".to_owned(),
        other => other.to_owned(),
    }
}

fn button(button: MouseButton) -> &'static str {
    match button {
        MouseButton::Left => "1",
        MouseButton::Middle => "2",
        MouseButton::Right => "3",
    }
}

#[async_trait::async_trait]
impl DesktopDriver for X11Driver {
    fn name(&self) -> &'static str {
        "x11"
    }

    fn subscribe(&self) -> broadcast::Receiver<DriverEvent> {
        self.events.subscribe()
    }

    async fn frame(&self) -> Result<Frame, DriverError> {
        let jpeg = self
            .output(
                "import",
                &[
                    "-silent".into(),
                    "-window".into(),
                    "root".into(),
                    "-resize".into(),
                    format!("{}x{}>", self.max_width, self.max_width),
                    "-quality".into(),
                    "75".into(),
                    "jpeg:-".into(),
                ],
            )
            .await?;
        let seq = self.with(|state| {
            state.seq += 1;
            state.seq
        });
        let frame =
            Frame::from_jpeg(seq, jpeg).map_err(|error| DriverError::Failed(error.to_string()))?;
        self.with(|state| {
            state
                .ring
                .get_or_insert_with(|| FrameRing::new(4))
                .push(frame.clone());
        });
        Ok(frame)
    }

    async fn display(&self) -> Result<DisplayGeometry, DriverError> {
        let text = self.xdotool(vec!["getdisplaygeometry".into()]).await?;
        let mut parts = text
            .split_whitespace()
            .filter_map(|part| part.parse::<f64>().ok());
        Ok(DisplayGeometry {
            id: 0,
            origin_x: 0.0,
            origin_y: 0.0,
            width: parts.next().unwrap_or(1280.0),
            height: parts.next().unwrap_or(720.0),
            scale: 1.0,
        })
    }

    async fn accessibility(&self) -> Result<AxSnapshot, DriverError> {
        let app = self
            .xdotool(vec!["getactivewindow".into(), "getwindowname".into()])
            .await
            .map(|name| name.trim().to_owned())
            .unwrap_or_default();
        Ok(AxSnapshot {
            app,
            ..AxSnapshot::default()
        })
    }

    async fn execute(&self, action: &ExecAction) -> Result<(), DriverError> {
        self.with(|state| state.acting += 1);
        let _acting = Acting(self.clone());
        self.perform(action).await
    }

    async fn overlay(&self, command: &OverlayCommand) -> Result<(), DriverError> {
        self.with(|state| match command {
            OverlayCommand::Clear | OverlayCommand::Hide => state.overlays.clear(),
            other => state.overlays.push(other.clone()),
        });
        Ok(())
    }

    async fn set_agent_active(&self, active: bool) -> Result<(), DriverError> {
        let pointer = if active {
            self.pointer().await.ok()
        } else {
            None
        };
        self.with(|state| {
            state.agent_active = active;
            state.synthetic = pointer;
        });
        Ok(())
    }

    async fn permissions(&self) -> Permissions {
        Permissions::not_required()
    }

    async fn request_permission(&self, _kind: PermissionKind) -> Result<(), DriverError> {
        Ok(())
    }

    async fn open_permission_settings(&self, _kind: PermissionKind) -> Result<(), DriverError> {
        Err(DriverError::Unsupported("permission settings on Linux"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_web_and_mail_links_open() {
        assert!(allowed_url("https://mail.google.com"));
        assert!(allowed_url("HTTP://example.com"));
        assert!(allowed_url("mailto:ana@example.com"));
        assert!(!allowed_url("file:///etc/passwd"));
        assert!(!allowed_url("/usr/bin/xterm"));
        assert!(!allowed_url("javascript:alert(1)"));
    }

    #[test]
    fn keys_map_to_x11_keysyms() {
        assert_eq!(x11_key("cmd"), "ctrl");
        assert_eq!(x11_key("enter"), "Return");
        assert_eq!(x11_key("pagedown"), "Next");
        assert_eq!(x11_key("l"), "l");
    }
}
