use std::future::Future;
use std::path::Path;
use std::pin::Pin;

use tokio::sync::mpsc;

use crate::desktop;
use crate::family::{
    Action, ActionOutput, App, DisplayError, DoctorReport, OwnerInput, Surface, Target,
};
use crate::headless;
use crate::state::Record;
use crate::video::Capture;

pub use crate::page_input::Pressed;

pub struct Backend(headless::Backend);

pub enum Stack {
    Page(headless::Stack),
    Desktop(desktop::Stack),
}

impl Backend {
    pub fn new(instance: &str) -> Self {
        Self(headless::Backend::new(instance))
    }

    pub async fn start(
        &self,
        target: Target,
        dir: &Path,
        profile: &Path,
    ) -> Result<Stack, DisplayError> {
        match target {
            Target::Desktop => desktop::Stack::start(dir).map(Stack::Desktop),
            Target::Owner | Target::Agent(_) | Target::Bot(_) => {
                self.0.start(target, dir, profile).await.map(Stack::Page)
            }
        }
    }

    pub async fn adopt(&self, record: &Record, dir: &Path) -> Result<Stack, DisplayError> {
        self.0.adopt(record, dir).await.map(Stack::Page)
    }

    pub async fn sweep(&self, _adopted: &[&Stack]) -> Result<(), DisplayError> {
        Ok(())
    }

    pub fn running(&self, pid: u32) -> Option<Target> {
        self.0.running(pid)
    }

    pub fn apps(&self) -> Result<Vec<App>, DisplayError> {
        self.0.apps()
    }

    pub async fn doctor(&self, probe_dir: &Path) -> DoctorReport {
        let mut report = self.0.doctor(probe_dir).await;
        report.checks.extend(desktop::doctor_checks());
        report
    }

    pub fn ask_desktop_permissions(&self) -> Result<(), DisplayError> {
        desktop::ask_permissions();
        Ok(())
    }
}

impl Stack {
    pub fn adoptable_number(&self) -> Option<u32> {
        None
    }

    pub fn surface(&self) -> Surface {
        match self {
            Self::Page(page) => page.surface(),
            Self::Desktop(_) => Surface::Desktop,
        }
    }

    pub async fn perform(&self, action: Action) -> Result<ActionOutput, DisplayError> {
        match self {
            Self::Page(page) => page.perform(action).await,
            Self::Desktop(desktop) => desktop.perform(action).await,
        }
    }

    pub async fn owner_input(
        &self,
        owner_input: OwnerInput,
        pressed: Pressed,
    ) -> Result<Pressed, DisplayError> {
        match self {
            Self::Page(page) => page.owner_input(owner_input, pressed).await,
            Self::Desktop(desktop) => desktop.owner_input(owner_input, pressed),
        }
    }

    pub async fn release_all(&self, pressed: Pressed) -> Result<(), DisplayError> {
        match self {
            Self::Page(page) => page.release_all(pressed).await,
            Self::Desktop(desktop) => desktop.release_all(pressed),
        }
    }

    pub async fn has_browser(&self) -> Result<bool, DisplayError> {
        match self {
            Self::Page(page) => page.has_browser().await,
            Self::Desktop(_) => Ok(false),
        }
    }

    pub async fn size(&self) -> Result<(u16, u16), DisplayError> {
        match self {
            Self::Page(page) => page.size().await,
            Self::Desktop(desktop) => Ok(desktop.size()),
        }
    }

    pub async fn resize(&self, width: u16, height: u16) -> Result<(), DisplayError> {
        match self {
            Self::Page(page) => page.resize(width, height).await,
            Self::Desktop(_) => Ok(()),
        }
    }

    pub fn watch_browser_closes(
        &self,
        all_closed: mpsc::UnboundedSender<()>,
    ) -> Result<(), DisplayError> {
        match self {
            Self::Page(page) => page.watch_browser_closes(all_closed),
            Self::Desktop(_) => Ok(()),
        }
    }

    pub async fn open_browser(&self, profile_dir: &Path, url: &str) -> Result<(), DisplayError> {
        match self {
            Self::Page(page) => page.open_browser(profile_dir, url).await,
            Self::Desktop(desktop) => desktop.open_url(url).await,
        }
    }

    pub fn launch_app(&self, app: &App) -> Result<(), DisplayError> {
        match self {
            Self::Page(page) => page.launch_app(app),
            Self::Desktop(_) => Err(DisplayError::InvalidAction(
                "apps are not launched on the desktop".to_owned(),
            )),
        }
    }

    pub fn gone(&self) -> Option<Pin<Box<dyn Future<Output = ()> + Send + 'static>>> {
        match self {
            Self::Page(page) => page
                .gone()
                .map(|gone| Box::pin(gone) as Pin<Box<dyn Future<Output = ()> + Send>>),
            Self::Desktop(_) => None,
        }
    }

    pub fn capture(&self, run: &str) -> Result<Capture, DisplayError> {
        match self {
            Self::Page(page) => page.capture(run),
            Self::Desktop(desktop) => desktop.capture(),
        }
    }

    pub async fn teardown(&self) -> Result<(), DisplayError> {
        match self {
            Self::Page(page) => page.teardown().await,
            Self::Desktop(_) => Ok(()),
        }
    }
}
