use std::fs::OpenOptions;
use std::path::{Path, PathBuf};
use std::time::Duration;

use std::sync::{Arc, Mutex};
use tokio::sync::mpsc;

use crate::apps;
use crate::chrome::{self, Launch};
use crate::doctor;
use crate::family::{
    Action, ActionOutput, App, DisplayError, DoctorReport, OwnerInput, Surface, Target,
};
use crate::files::failed;
use crate::input;
use crate::state::Record;
use crate::systemd::{self, Slice};
use crate::tools::{self, FFMPEG, XVFB};
use crate::video::Capture;
use crate::x11::{Screen, SharedScreen, on_screen};
use crate::xvfb;

pub use crate::input::Pressed;

const APPS_LOG: &str = "apps.log";
const APP_EXIT_GRACE: Duration = Duration::from_secs(10);
const CAPTURE: [&str; 9] = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostats",
    "-nostdin",
    "-f",
    "x11grab",
    "-framerate",
    "30",
];
const DROP_REPEATS: [&str; 2] = ["-vf", "mpdecimate=hi=64:lo=64:frac=0"];

pub struct Backend {
    instance: String,
}

pub struct Stack {
    number: u32,
    slice: Slice,
    dir: PathBuf,
    screen: SharedScreen,
}

impl Backend {
    pub fn new(instance: &str) -> Self {
        Self {
            instance: instance.to_owned(),
        }
    }

    pub async fn start(
        &self,
        target: Target,
        dir: &Path,
        _profile: &Path,
    ) -> Result<Stack, DisplayError> {
        if target == Target::Desktop {
            return Err(no_desktop());
        }
        tools::require(XVFB)?;
        let slice = Slice::of(&self.instance, target);
        let started = xvfb::start(&slice, dir).await?;
        Ok(Stack::new(started.number, slice, dir, started.screen))
    }

    pub async fn adopt(&self, record: &Record, dir: &Path) -> Result<Stack, DisplayError> {
        let slice = Slice::of(&self.instance, record.target);
        if !slice.runs_xvfb().await? {
            return Err(DisplayError::Failed(format!(
                "{} has no running Xvfb",
                slice.unit()
            )));
        }
        slice.stop_video().await?;
        let screen = xvfb::reconnect(record.number, dir).await?;
        Ok(Stack::new(record.number, slice, dir, screen))
    }

    pub async fn sweep(&self, adopted: &[&Stack]) -> Result<(), DisplayError> {
        let keep: Vec<Slice> = adopted.iter().map(|stack| stack.slice.clone()).collect();
        systemd::sweep(&self.instance, &keep).await
    }

    pub fn running(&self, pid: u32) -> Option<Target> {
        let cgroup = mango_daemon::cgroup_of(pid)?;
        cgroup
            .split('/')
            .find_map(|unit| Slice::target_of(&self.instance, unit))
    }

    pub fn apps(&self) -> Result<Vec<App>, DisplayError> {
        apps::list()
    }

    pub async fn doctor(&self, probe_dir: &Path) -> DoctorReport {
        doctor::report(&self.instance, probe_dir).await
    }

    pub fn ask_desktop_permissions(&self) -> Result<(), DisplayError> {
        Err(no_desktop())
    }
}

fn no_desktop() -> DisplayError {
    DisplayError::Unavailable("this machine has no desktop display".to_owned())
}

impl Stack {
    fn new(number: u32, slice: Slice, dir: &Path, screen: Screen) -> Self {
        Self {
            number,
            slice,
            dir: dir.to_path_buf(),
            screen: Arc::new(Mutex::new(screen)),
        }
    }

    pub fn adoptable_number(&self) -> Option<u32> {
        Some(self.number)
    }

    pub fn surface(&self) -> Surface {
        Surface::Xvfb {
            number: self.number,
            slice: self.slice.unit(),
        }
    }

    pub async fn perform(&self, action: Action) -> Result<ActionOutput, DisplayError> {
        input::perform(&self.screen, action).await
    }

    pub async fn owner_input(
        &self,
        owner_input: OwnerInput,
        pressed: Pressed,
    ) -> Result<Pressed, DisplayError> {
        input::owner(&self.screen, owner_input, pressed).await
    }

    pub async fn release_all(&self, pressed: Pressed) -> Result<(), DisplayError> {
        input::release_all(&self.screen, pressed).await
    }

    pub async fn size(&self) -> Result<(u16, u16), DisplayError> {
        on_screen(&self.screen, |screen| Ok((screen.width(), screen.height()))).await
    }

    pub async fn resize(&self, width: u16, height: u16) -> Result<(), DisplayError> {
        on_screen(&self.screen, move |screen| screen.resize(width, height)).await
    }

    pub fn watch_browser_closes(
        &self,
        all_closed: mpsc::UnboundedSender<()>,
    ) -> Result<(), DisplayError> {
        chrome::watch_windows(self.number, xvfb::xauthority(&self.dir), all_closed)
    }

    pub async fn has_browser(&self) -> Result<bool, DisplayError> {
        Ok(on_screen(&self.screen, Screen::chrome_windows).await? > 0)
    }

    pub async fn open_browser(&self, profile_dir: &Path, url: &str) -> Result<(), DisplayError> {
        let launch = Launch {
            slice: &self.slice,
            number: self.number,
            dir: &self.dir,
            xauthority: &xvfb::xauthority(&self.dir),
            screen: self.screen.clone(),
        };
        chrome::open(launch, profile_dir, url).await
    }

    pub fn launch_app(&self, app: &App) -> Result<(), DisplayError> {
        let id = &app.id;
        let argv =
            apps::exec_argv(&app.exec).ok_or_else(|| DisplayError::UnknownApp(id.clone()))?;
        let program = resolve_program(&argv[0])?;
        let log_path = self.dir.join(APPS_LOG);
        let log = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .map_err(|error| failed(&log_path, error))?;
        let log_err = log.try_clone().map_err(|error| failed(&log_path, error))?;
        self.slice
            .app_command(&program, self.number, &xvfb::xauthority(&self.dir))?
            .args(&argv[1..])
            .stdout(log)
            .stderr(log_err)
            .spawn()
            .map_err(|error| DisplayError::Failed(format!("cannot launch {id}: {error}")))?;
        Ok(())
    }

    pub fn gone(&self) -> Option<std::future::Pending<()>> {
        None
    }

    pub fn capture(&self, run: &str) -> Result<Capture, DisplayError> {
        let mut command = self.slice.video_command(
            &tools::require(FFMPEG)?,
            self.number,
            &xvfb::xauthority(&self.dir),
            run,
        )?;
        command
            .args(CAPTURE)
            .args(["-i", &format!(":{}", self.number)])
            .args(DROP_REPEATS);
        Ok(Capture {
            command,
            feed: None,
        })
    }

    pub async fn teardown(&self) -> Result<(), DisplayError> {
        if let Err(error) = self.ask_windows_to_close().await {
            eprintln!(
                "windows of {} not asked to close: {error}",
                self.slice.unit()
            );
        }
        self.slice.wait_for_apps_to_exit(APP_EXIT_GRACE).await?;
        self.slice.stop().await
    }

    async fn ask_windows_to_close(&self) -> Result<(), DisplayError> {
        let screen = xvfb::reconnect(self.number, &self.dir).await?;
        tokio::task::spawn_blocking(move || screen.ask_windows_to_close())
            .await
            .map_err(|error| DisplayError::Failed(format!("display task failed: {error}")))?
    }
}

fn resolve_program(program: &str) -> Result<PathBuf, DisplayError> {
    if program.contains('/') {
        return Ok(Path::new(program).to_path_buf());
    }
    tools::require(program)
}
