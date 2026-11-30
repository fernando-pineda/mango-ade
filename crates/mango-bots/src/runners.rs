use std::collections::HashMap;
use std::ffi::OsString;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use mango_daemon::{Evidence, cgroup_of};
use mango_protocol::bots::BotId;
use rustix::process::{Pid as RawPid, getpgid};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
use tokio::process::Command;

const SCOPE_PREFIX: &str = "mango-bot-";
const PROBE: &str = "probe";
const SCOPE_SUFFIX_BYTES: usize = 4;
const MAX_ANCESTRY: usize = 256;
const RUNTIME_DIR: &str = "XDG_RUNTIME_DIR";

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
}

#[derive(Clone, Default)]
pub struct Runners(Arc<Mutex<HashMap<u32, Runner>>>);

impl Runners {
    pub(crate) fn lock(&self) -> MutexGuard<'_, HashMap<u32, Runner>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn examine(&self, pid: u32) -> Option<Evidence> {
        let running = self.lock().clone();
        if let Some(runner) = cgroup_of(pid).as_deref().and_then(runner_of_scope) {
            return Some(match runner {
                Runner::Bot(bot) if !running.values().any(|live| *live == runner) => {
                    Evidence::Unproven(format!(
                        "process {pid} belongs to bot {}, whose agent stopped",
                        bot.0
                    ))
                }
                runner => runner.evidence(pid),
            });
        }
        let group = RawPid::from_raw(i32::try_from(pid).ok()?)
            .and_then(|pid| getpgid(Some(pid)).ok())
            .and_then(|group| u32::try_from(group.as_raw_nonzero().get()).ok());
        group
            .and_then(|group| running.get(&group))
            .or_else(|| ancestors(pid).find_map(|ancestor| running.get(&ancestor)))
            .map(|runner| runner.evidence(pid))
    }
}

pub(crate) fn command(
    program: &Path,
    args: &[String],
    env: Vec<(String, String)>,
    runner: Runner,
) -> Command {
    let unit = std::env::var_os("INVOCATION_ID").and_then(|_| scope_unit(runner));
    let mut command = match &unit {
        Some(unit) => {
            let mut scoped = Command::new("systemd-run");
            scoped
                .args(["--user", "--scope", "--quiet", "--collect"])
                .arg(unit)
                .arg("--")
                .arg(program);
            scoped
        }
        None => Command::new(program),
    };
    command.args(args).env_clear().envs(env);
    if unit.is_some()
        && let Some(runtime) = std::env::var_os(RUNTIME_DIR)
    {
        command.env(RUNTIME_DIR, runtime);
    }
    command
}

fn scope_unit(runner: Runner) -> Option<OsString> {
    let mut bytes = [0_u8; SCOPE_SUFFIX_BYTES];
    getrandom::fill(&mut bytes).ok()?;
    let suffix: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    let owner = match runner {
        Runner::Bot(bot) => bot.0.to_string(),
        Runner::Probe => PROBE.to_owned(),
    };
    Some(format!("--unit={SCOPE_PREFIX}{owner}-{suffix}").into())
}

fn runner_of_scope(cgroup: &str) -> Option<Runner> {
    cgroup.split('/').find_map(|unit| {
        let (owner, _) = unit
            .strip_suffix(".scope")?
            .strip_prefix(SCOPE_PREFIX)?
            .split_once('-')?;
        if owner == PROBE {
            return Some(Runner::Probe);
        }
        owner.parse().ok().map(|bot| Runner::Bot(BotId(bot)))
    })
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

#[cfg(test)]
mod tests {
    use super::*;

    const APP: &str = "/user.slice/user-1000.slice/user@1000.service/app.slice";

    #[test]
    fn bot_scopes_name_their_runner() {
        for (cgroup, runner) in [
            (
                format!("{APP}/mango-bot-7-0a1b2c3d.scope"),
                Some(Runner::Bot(BotId(7))),
            ),
            (
                format!("{APP}/mango-bot-7-0a1b2c3d.scope/x"),
                Some(Runner::Bot(BotId(7))),
            ),
            (
                format!("{APP}/mango-bot-probe-0a1b2c3d.scope"),
                Some(Runner::Probe),
            ),
            (format!("{APP}/mango-session-7-0a1b2c3d.scope"), None),
            (format!("{APP}/mango.service"), None),
        ] {
            assert_eq!(runner_of_scope(&cgroup), runner, "{cgroup}");
        }
    }

    #[test]
    fn an_unregistered_process_is_no_runner() {
        assert_eq!(Runners::default().examine(std::process::id()), None);
    }

    #[test]
    fn a_registered_ancestor_names_the_runner() {
        let runners = Runners::default();
        let parent = std::os::unix::process::parent_id();
        runners.lock().insert(parent, Runner::Bot(BotId(3)));
        assert_eq!(
            runners.examine(std::process::id()),
            Some(Evidence::Bot(BotId(3)))
        );
        runners.lock().insert(parent, Runner::Probe);
        assert!(matches!(
            runners.examine(std::process::id()),
            Some(Evidence::Unproven(_))
        ));
    }
}
