pub mod family;
mod machine;
mod run;
mod skill;
#[cfg(not(target_os = "ios"))]
pub mod tools_update;

pub use skill::is_skill_folder;

use std::future::Future;
use std::io;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{Arc, Mutex, PoisonError};

use mango_daemon::{BOT_TOOLS_ONLY, Caller, EventSink, Service};

use crate::family::{Host, HostRequest, HostResponse};
use crate::machine::Machine;

#[derive(Debug, thiserror::Error)]
enum HostError {
    #[error(transparent)]
    Io(#[from] io::Error),
    #[error("cannot read the system state: {0}")]
    System(#[from] sysinfo::Error),
    #[error("skill folder {0} must start with ~/ or /, without ..")]
    Folder(String),
    #[error("HOME is not set for the daemon")]
    NoHome,
    #[error("{} exists and is not a regular file", .0.display())]
    NotAFile(PathBuf),
    #[error("cannot read {0}")]
    Unreadable(&'static str),
    #[error(transparent)]
    Run(#[from] run::RunError),
}

pub type RunPath =
    Arc<dyn Fn() -> Pin<Box<dyn Future<Output = Option<String>> + Send>> + Send + Sync>;

#[derive(Clone, Default)]
pub struct HostService {
    machine: Arc<Mutex<Option<Machine>>>,
    run_path: Option<RunPath>,
}

impl HostService {
    pub fn with_run_path(run_path: RunPath) -> Self {
        Self {
            machine: Arc::default(),
            run_path: Some(run_path),
        }
    }

    async fn path_for(&self, request: &HostRequest) -> Option<String> {
        match (request, &self.run_path) {
            (HostRequest::Run { .. }, Some(run_path)) => run_path().await,
            _ => None,
        }
    }
}

impl Service for HostService {
    type Family = Host;

    async fn handle(&self, request: HostRequest, _events: EventSink<Host>) -> HostResponse {
        let machine = self.machine.clone();
        let run_path = self.path_for(&request).await;
        match tokio::task::spawn_blocking(move || answer(&machine, run_path.as_deref(), request))
            .await
        {
            Ok(Ok(response)) => response,
            Ok(Err(error)) => HostResponse::Error(error.to_string()),
            Err(error) => HostResponse::Error(error.to_string()),
        }
    }

    fn authorize(&self, caller: Caller, request: &HostRequest) -> Result<(), String> {
        match (caller, request) {
            (Caller::Owner, _)
            | (
                Caller::Session(_),
                HostRequest::Stats | HostRequest::Details | HostRequest::SkillStatus { .. },
            ) => Ok(()),
            (Caller::Session(_), HostRequest::Run { .. } | HostRequest::InstallSkill { .. }) => {
                Err("only the owner may run programs or install skills through mango".to_owned())
            }
            (Caller::Bot(_), _) => Err(BOT_TOOLS_ONLY.to_owned()),
        }
    }
}

fn answer(
    machine: &Mutex<Option<Machine>>,
    run_path: Option<&str>,
    request: HostRequest,
) -> Result<HostResponse, HostError> {
    match request {
        HostRequest::Stats => with_machine(machine, Machine::stats).map(HostResponse::Stats),
        HostRequest::Details => with_machine(machine, Machine::details).map(HostResponse::Details),
        HostRequest::SkillStatus { folders } => {
            let home = home()?;
            folders
                .iter()
                .map(|folder| skill::status(&home, folder))
                .collect::<Result<_, _>>()
                .map(HostResponse::Skill)
        }
        HostRequest::InstallSkill { folder } => {
            skill::install(&home()?, &folder).map(|copy| HostResponse::Skill(vec![copy]))
        }
        HostRequest::Run { program, args } => tokio::runtime::Handle::current()
            .block_on(run::run(program, args, run_path, run::RUN_LIMITS))
            .map(HostResponse::Ran)
            .map_err(HostError::from),
    }
}

fn with_machine<T>(
    machine: &Mutex<Option<Machine>>,
    read: impl FnOnce(&mut Machine) -> Result<T, HostError>,
) -> Result<T, HostError> {
    let mut slot = machine.lock().unwrap_or_else(PoisonError::into_inner);
    let machine = match slot.as_mut() {
        Some(machine) => machine,
        None => slot.insert(Machine::open()?),
    };
    read(machine)
}

fn home() -> Result<PathBuf, HostError> {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or(HostError::NoHome)
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicBool, Ordering};

    use mango_daemon::{BOT_TOOLS_ONLY, Caller, Service};
    use mango_protocol::bots::BotId;
    use mango_protocol::session::SessionId;

    use super::{HostError, HostService, answer};
    use crate::family::{HostRequest, HostResponse};

    fn ask(request: HostRequest) -> HostResponse {
        answer(&Mutex::new(None), None, request).unwrap()
    }

    #[test]
    fn a_session_may_read_the_machine_but_not_run_programs_or_install_skills() {
        let host = HostService::default();
        let session = Caller::Session(SessionId(7));
        let refused = "only the owner may run programs or install skills through mango";
        let run = HostRequest::Run {
            program: "true".to_owned(),
            args: Vec::new(),
        };
        let install = HostRequest::InstallSkill {
            folder: "~/.claude/skills".to_owned(),
        };
        assert_eq!(host.authorize(session, &run), Err(refused.to_owned()));
        assert_eq!(host.authorize(session, &install), Err(refused.to_owned()));
        for allowed in [
            HostRequest::Stats,
            HostRequest::Details,
            HostRequest::SkillStatus {
                folders: Vec::new(),
            },
        ] {
            assert_eq!(host.authorize(session, &allowed), Ok(()));
        }
        assert_eq!(host.authorize(Caller::Owner, &run), Ok(()));
    }

    #[test]
    fn a_bot_may_not_use_the_host() {
        let host = HostService::default();
        assert_eq!(
            host.authorize(Caller::Bot(BotId(1)), &HostRequest::Stats),
            Err(BOT_TOOLS_ONLY.to_owned())
        );
    }

    #[test]
    fn stats_answer_on_this_machine() {
        let HostResponse::Stats(stats) = ask(HostRequest::Stats) else {
            panic!("stats expected");
        };
        assert!(stats.cores > 0);
        assert!(stats.cpu_percent <= 100);
        assert!((1..=100).contains(&stats.ram_percent));
        assert!((1..=100).contains(&stats.disk_percent));
    }

    #[test]
    fn cpu_percent_covers_the_whole_machine_when_every_core_is_busy() {
        let busy = AtomicBool::new(true);
        let cores = std::thread::available_parallelism().unwrap().get();
        let stats = std::thread::scope(|scope| {
            for _ in 0..cores {
                scope.spawn(|| {
                    while busy.load(Ordering::Relaxed) {
                        std::hint::spin_loop();
                    }
                });
            }
            let stats = ask(HostRequest::Stats);
            busy.store(false, Ordering::Relaxed);
            stats
        });
        let HostResponse::Stats(stats) = stats else {
            panic!("stats expected");
        };
        let busy_floor = if stats.cores as usize == cores { 50 } else { 0 };
        assert!(
            (busy_floor..=100).contains(&stats.cpu_percent),
            "{} with {cores} of {} cores busy",
            stats.cpu_percent,
            stats.cores
        );
    }

    #[test]
    fn details_answer_on_this_machine() {
        let HostResponse::Details(details) = ask(HostRequest::Details) else {
            panic!("details expected");
        };
        assert!(!details.hostname.is_empty());
        assert!(!details.os.is_empty());
        assert!(details.uptime_secs > 0);
        assert!(details.cores > 0);
        assert!(details.load.iter().all(|load| *load >= 0.0));
        assert!(0 < details.ram_used && details.ram_used <= details.ram_total);
        assert!(0 < details.disk_used && details.disk_used <= details.disk_total);
    }

    #[test]
    fn skill_status_fails_when_one_folder_is_relative() {
        let request = HostRequest::SkillStatus {
            folders: vec![
                "/tmp/mango-host-missing-skill".to_owned(),
                "relative".to_owned(),
            ],
        };
        assert!(matches!(
            answer(&Mutex::new(None), None, request),
            Err(HostError::Folder(folder)) if folder == "relative"
        ));
    }
}
