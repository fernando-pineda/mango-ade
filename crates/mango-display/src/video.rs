use std::fs::OpenOptions;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::{broadcast, oneshot};
use tokio::task::JoinHandle;

use crate::family::{DisplayError, VideoFrame};
use crate::files::{self, failed};
use crate::flv::FlvReader;
use crate::stack::Stack;

const VIDEO_LOG: &str = "video.log";
const GOP_FRAMES: usize = 60;
const FRAME_BACKLOG: usize = 2 * GOP_FRAMES + 4;
const RUN_NAME_BYTES: usize = 4;
const ENCODE: [&str; 28] = [
    "-fps_mode",
    "passthrough",
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-tune",
    "zerolatency",
    "-crf",
    "23",
    "-maxrate",
    "12M",
    "-bufsize",
    "4M",
    "-force_key_frames",
    "expr:gte(t,n_forced)",
    "-pix_fmt",
    "yuv420p",
    "-threads",
    "4",
    "-flush_packets",
    "1",
    "-flvflags",
    "no_duration_filesize",
    "-f",
    "flv",
    "-an",
    "-",
];

pub type SharedFrame = Arc<VideoFrame>;

pub struct Video {
    state: Arc<Mutex<State>>,
}

struct State {
    generation: u64,
    run: u64,
    phase: Phase,
}

enum Phase {
    Idle,
    Running(Running),
    Closed,
}

struct Running {
    watchers: usize,
    gop: Vec<SharedFrame>,
    frames: broadcast::Sender<SharedFrame>,
    encoder: Option<EncoderRun>,
}

struct EncoderRun {
    task: JoinHandle<()>,
    stop: oneshot::Sender<()>,
}

pub struct Subscription {
    pub generation: u64,
    pub gop: Vec<SharedFrame>,
    pub frames: broadcast::Receiver<SharedFrame>,
}

pub type Feed = Box<dyn FnOnce(ChildStdin) -> JoinHandle<()> + Send>;

pub struct Capture {
    pub command: Command,
    pub feed: Option<Feed>,
}

impl Video {
    pub fn new() -> Self {
        Self {
            state: Arc::new(Mutex::new(State {
                generation: 0,
                run: 0,
                phase: Phase::Idle,
            })),
        }
    }

    pub fn subscribe(
        &self,
        stack: &Stack,
        dir: &Path,
    ) -> Result<Option<Subscription>, DisplayError> {
        let mut state = self.lock();
        if matches!(state.phase, Phase::Idle) {
            let (frames, _) = broadcast::channel(FRAME_BACKLOG);
            let encoder = self.spawn_encoder(&mut state, stack, dir, frames.clone())?;
            state.phase = Phase::Running(Running {
                watchers: 0,
                gop: Vec::new(),
                frames,
                encoder: Some(encoder),
            });
            state.generation += 1;
        }
        let generation = state.generation;
        let Phase::Running(running) = &mut state.phase else {
            return Ok(None);
        };
        running.watchers += 1;
        Ok(Some(Subscription {
            generation,
            gop: running.gop.clone(),
            frames: running.frames.subscribe(),
        }))
    }

    pub fn leave(&self, generation: u64) {
        let mut state = self.lock();
        if state.generation != generation {
            return;
        }
        if let Phase::Running(running) = &mut state.phase {
            running.watchers -= 1;
            if running.watchers == 0 {
                state.phase = Phase::Idle;
            }
        }
    }

    pub async fn close(&self) {
        let phase = std::mem::replace(&mut self.lock().phase, Phase::Closed);
        if let Phase::Running(Running {
            encoder: Some(EncoderRun { task, stop }),
            ..
        }) = phase
        {
            drop(stop);
            if let Err(error) = task.await {
                eprintln!("video encoder task failed: {error}");
            }
        }
    }

    pub fn pause(&self) {
        let mut state = self.lock();
        state.run += 1;
        if let Phase::Running(running) = &mut state.phase {
            running.encoder = None;
            running.gop.clear();
        }
    }

    pub fn resume(&self, stack: &Stack, dir: &Path) -> Result<(), DisplayError> {
        let mut state = self.lock();
        let frames = match &state.phase {
            Phase::Running(Running {
                frames,
                encoder: None,
                ..
            }) => frames.clone(),
            _ => return Ok(()),
        };
        match self.spawn_encoder(&mut state, stack, dir, frames) {
            Ok(encoder) => {
                if let Phase::Running(running) = &mut state.phase {
                    running.encoder = Some(encoder);
                }
                Ok(())
            }
            Err(error) => {
                state.phase = Phase::Idle;
                Err(error)
            }
        }
    }

    fn spawn_encoder(
        &self,
        state: &mut State,
        stack: &Stack,
        dir: &Path,
        frames: broadcast::Sender<SharedFrame>,
    ) -> Result<EncoderRun, DisplayError> {
        let log_path = dir.join(VIDEO_LOG);
        let log = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .map_err(|error| failed(&log_path, error))?;
        let run_name: String = files::random_bytes(RUN_NAME_BYTES)?
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        let Capture { mut command, feed } = stack.capture(&run_name)?;
        if feed.is_some() {
            command.stdin(Stdio::piped());
        }
        let mut child = command
            .args(["-g", &GOP_FRAMES.to_string()])
            .args(ENCODE)
            .stdout(Stdio::piped())
            .stderr(log)
            .kill_on_drop(true)
            .spawn()
            .map_err(|error| DisplayError::Failed(format!("cannot start ffmpeg: {error}")))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| DisplayError::Failed("ffmpeg has no stdout".to_owned()))?;
        let feeder = match (feed, child.stdin.take()) {
            (Some(feed), Some(stdin)) => Some(feed(stdin)),
            _ => None,
        };
        state.run += 1;
        let (stop, stopped) = oneshot::channel();
        let task = tokio::spawn(encode(
            Encoder {
                state: self.state.clone(),
                run: state.run,
                child,
                frames,
                log_path,
                feeder,
            },
            stdout,
            stopped,
        ));
        Ok(EncoderRun { task, stop })
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        lock(&self.state)
    }
}

struct Encoder {
    state: Arc<Mutex<State>>,
    run: u64,
    child: Child,
    frames: broadcast::Sender<SharedFrame>,
    log_path: PathBuf,
    feeder: Option<JoinHandle<()>>,
}

async fn encode(mut encoder: Encoder, stdout: ChildStdout, stopped: oneshot::Receiver<()>) {
    let failure = tokio::select! {
        _ = stopped => None,
        error = pump(&encoder, stdout) => Some(error),
    };
    if let Some(feeder) = &encoder.feeder {
        feeder.abort();
    }
    if let Err(error) = encoder.child.kill().await {
        eprintln!("ffmpeg not stopped: {error}");
    }
    let Some(error) = failure else {
        return;
    };
    eprintln!(
        "video encoder stopped: {error}: {}",
        files::log_tail(&encoder.log_path)
    );
    let mut state = lock(&encoder.state);
    if state.run == encoder.run && matches!(state.phase, Phase::Running(_)) {
        state.phase = Phase::Idle;
    }
}

async fn pump(encoder: &Encoder, stdout: ChildStdout) -> DisplayError {
    let mut reader = match FlvReader::open(stdout).await {
        Ok(reader) => reader,
        Err(error) => return error,
    };
    loop {
        match reader.next_frame().await {
            Ok(frame) => publish(encoder, Arc::new(frame)),
            Err(error) => return error,
        }
    }
}

fn publish(encoder: &Encoder, frame: SharedFrame) {
    let mut state = lock(&encoder.state);
    if state.run != encoder.run {
        return;
    }
    let Phase::Running(running) = &mut state.phase else {
        return;
    };
    if frame.key {
        running.gop.clear();
    }
    running.gop.push(frame.clone());
    if encoder.frames.send(frame).is_err() {
        eprintln!("video frame produced with no watcher");
    }
}

fn lock(state: &Mutex<State>) -> MutexGuard<'_, State> {
    state.lock().unwrap_or_else(PoisonError::into_inner)
}
