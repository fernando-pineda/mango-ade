use std::collections::HashMap;
use std::ffi::OsString;
use std::io;
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::Stdio;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use mango_daemon::{Evidence, cgroup_of, owner_of_scope, scope_args, scope_unit};
use mango_protocol::bots::BotId;
use rustix::process::{Pid as RawPid, getpgid, getsid};
use sysinfo::{Pid, ProcessRefreshKind, ProcessStatus, ProcessesToUpdate, System};
use tokio::process::Command;

const SCOPE_PREFIX: &str = "mango-bot-";
const PROBE: &str = "probe";
const MAX_ANCESTRY: usize = 256;
const RUNTIME_DIR: &str = "XDG_RUNTIME_DIR";
const SCOPE_VARIABLES: [&str; 2] = ["INVOCATION_ID", RUNTIME_DIR];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Runner {
    Bot(BotId),
    Probe,
}

impl Runner {
    fn evidence(self, pid: u32) -> Evidence {
        match self {
            Self::Bot(bot) => Evidence::Bot(bot),
            Self::Probe => Evidence::Unproven(format!("process {pid} belongs to a model probe")),
        }
    }

    fn described(self) -> String {
        match self {
            Self::Bot(bot) => format!("bot {}", bot.0),
            Self::Probe => "a model probe".to_owned(),
        }
    }

    fn owner(self) -> String {
        match self {
            Self::Bot(bot) => bot.0.to_string(),
            Self::Probe => PROBE.to_owned(),
        }
    }
}

#[derive(Default)]
pub(crate) struct Registry {
    pub running: HashMap<u32, Runner>,
    stopped: HashMap<u32, Runner>,
}

impl Registry {
    pub(crate) fn stop(&mut self, pid: u32) {
        if let Some(runner) = self.running.remove(&pid) {
            self.stopped.insert(pid, runner);
        }
    }
}

#[derive(Clone, Default)]
pub struct Runners(Arc<Mutex<Registry>>);

impl Runners {
    pub(crate) fn lock(&self) -> MutexGuard<'_, Registry> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn examine(&self, pid: u32) -> Option<Evidence> {
        let (running, stopped) = {
            let registry = self.lock();
            (registry.running.clone(), registry.stopped.clone())
        };
        let session = leader(pid, getsid);
        let registered = [session, leader(pid, getpgid)]
            .into_iter()
            .flatten()
            .chain(ancestors(pid))
            .find_map(|candidate| running.get(&candidate));
        if let Some(runner) = registered {
            return Some(runner.evidence(pid));
        }
        if let Some(runner) = session
            .filter(|leader| is_gone(*leader))
            .and_then(|leader| stopped.get(&leader))
        {
            return Some(Evidence::Unproven(format!(
                "process {pid} outlived the agent of {}",
                runner.described()
            )));
        }
        scope_evidence(pid, cgroup_of(pid).as_deref()?, &running)
    }
}

fn is_gone(pid: u32) -> bool {
    let Ok(mut system) = System::new() else {
        return false;
    };
    let pid = Pid::from_u32(pid);
    system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[pid]),
        true,
        ProcessRefreshKind::nothing().without_tasks(),
    );
    system
        .process(pid)
        .is_none_or(|process| process.status() == ProcessStatus::Zombie)
}

fn scope_evidence(pid: u32, cgroup: &str, running: &HashMap<u32, Runner>) -> Option<Evidence> {
    let owner = owner_of_scope(cgroup, SCOPE_PREFIX)?;
    if owner == PROBE {
        return Some(Runner::Probe.evidence(pid));
    }
    let bot = Runner::Bot(BotId(owner.parse().ok()?));
    Some(if running.values().any(|live| *live == bot) {
        bot.evidence(pid)
    } else {
        Evidence::Unproven(format!(
            "process {pid} belongs to bot {owner}, whose agent stopped"
        ))
    })
}

fn leader(pid: u32, of: impl Fn(Option<RawPid>) -> rustix::io::Result<RawPid>) -> Option<u32> {
    let pid = RawPid::from_raw(i32::try_from(pid).ok()?)?;
    u32::try_from(of(Some(pid)).ok()?.as_raw_nonzero().get()).ok()
}

fn ancestors(pid: u32) -> impl Iterator<Item = u32> {
    let mut system = System::new().ok();
    let refresh = ProcessRefreshKind::nothing().without_tasks();
    let mut current = Some(Pid::from_u32(pid));
    std::iter::from_fn(move || {
        let system = system.as_mut()?;
        let pid = current?;
        system.refresh_processes_specifics(ProcessesToUpdate::Some(&[pid]), true, refresh);
        current = system
            .process(pid)?
            .parent()
            .filter(|parent| *parent != pid);
        current.map(Pid::as_u32)
    })
    .take(MAX_ANCESTRY)
}

pub(crate) struct Prepared {
    pub command: Command,
    pub unit: Option<String>,
}

pub(crate) fn prepare(
    mango: &Path,
    program: &Path,
    args: &[String],
    env: Vec<(String, String)>,
    runner: Runner,
    systemd: bool,
) -> Result<Prepared, getrandom::Error> {
    let unit = systemd
        .then(|| scope_unit(SCOPE_PREFIX, runner.owner()))
        .transpose()?;
    let mut command = match &unit {
        Some(unit) => {
            let mut scoped = Command::new("systemd-run");
            scoped.args(scope_args(unit)).arg(mango);
            scoped
        }
        None => Command::new(mango),
    };
    command
        .arg("bot-agent")
        .arg(program)
        .args(args)
        .env_clear()
        .envs(env);
    if unit.is_some()
        && let Some(runtime) = std::env::var_os(RUNTIME_DIR)
    {
        command.env(RUNTIME_DIR, runtime);
    }
    Ok(Prepared { command, unit })
}

pub fn exec_agent(program: &Path, args: &[OsString]) -> io::Error {
    if let Err(error) = rustix::process::setsid() {
        return error.into();
    }
    mango_daemon::deny_shared_writes();
    let mut command = std::process::Command::new(program);
    command.args(args);
    for variable in SCOPE_VARIABLES {
        command.env_remove(variable);
    }
    command.exec()
}

pub(crate) fn stop_scope(unit: String) {
    let Ok(runtime) = tokio::runtime::Handle::try_current() else {
        return;
    };
    let stop = Command::new("systemctl")
        .args(["--user", "stop", "--no-block"])
        .arg(format!("{unit}.scope"))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    match stop {
        Ok(mut child) => {
            runtime.spawn(async move {
                if let Err(error) = child.wait().await {
                    eprintln!("bots cannot wait for stopping {unit}: {error}");
                }
            });
        }
        Err(error) => eprintln!("bots cannot stop {unit}: {error}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const APP: &str = "/user.slice/user-1000.slice/user@1000.service/app.slice";

    #[test]
    fn a_bot_scope_is_that_bot_only_while_its_agent_runs() {
        let running = HashMap::from([(10, Runner::Bot(BotId(7)))]);
        let evidence = |unit: &str| scope_evidence(1, &format!("{APP}/{unit}.scope/x"), &running);
        assert_eq!(
            evidence("mango-bot-7-0a1b2c3d"),
            Some(Evidence::Bot(BotId(7)))
        );
        assert!(matches!(
            evidence("mango-bot-8-0a1b2c3d"),
            Some(Evidence::Unproven(reason)) if reason.contains("whose agent stopped")
        ));
        assert!(matches!(
            evidence("mango-bot-probe-0a1b2c3d"),
            Some(Evidence::Unproven(_))
        ));
        assert_eq!(evidence("mango-session-7-0a1b2c3d"), None);
    }

    #[test]
    fn an_unregistered_process_is_no_runner() {
        assert_eq!(Runners::default().examine(std::process::id()), None);
    }

    #[test]
    fn a_registered_ancestor_names_the_runner() {
        let runners = Runners::default();
        let parent = std::os::unix::process::parent_id();
        runners.lock().running.insert(parent, Runner::Bot(BotId(3)));
        assert_eq!(
            runners.examine(std::process::id()),
            Some(Evidence::Bot(BotId(3)))
        );
        runners.lock().running.insert(parent, Runner::Probe);
        assert!(matches!(
            runners.examine(std::process::id()),
            Some(Evidence::Unproven(_))
        ));
    }

    #[test]
    fn an_agent_starts_through_the_session_leader_wrapper_and_under_systemd_in_its_own_scope() {
        let shown = |systemd| {
            let prepared = prepare(
                Path::new("/bin/mango"),
                Path::new("/bin/agent"),
                &["--acp".to_owned()],
                Vec::new(),
                Runner::Bot(BotId(4)),
                systemd,
            )
            .unwrap();
            let command = prepared.command.as_std();
            let shown: Vec<String> = std::iter::once(command.get_program())
                .chain(command.get_args())
                .map(|part| part.to_string_lossy().into_owned())
                .collect();
            (shown, prepared.unit)
        };
        assert_eq!(
            shown(false),
            (
                vec![
                    "/bin/mango".to_owned(),
                    "bot-agent".to_owned(),
                    "/bin/agent".to_owned(),
                    "--acp".to_owned()
                ],
                None
            )
        );
        let (scoped, unit) = shown(true);
        let unit = unit.unwrap();
        assert!(unit.starts_with("mango-bot-4-"), "{unit}");
        assert_eq!(
            scoped,
            [
                "systemd-run",
                "--user",
                "--scope",
                "--quiet",
                "--collect",
                &format!("--unit={unit}"),
                "--",
                "/bin/mango",
                "bot-agent",
                "/bin/agent",
                "--acp",
            ]
        );
    }
}
