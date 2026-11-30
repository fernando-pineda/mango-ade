use std::collections::{HashMap, HashSet};
use std::io;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use rustix::io::Errno;
use rustix::process::{Signal, WaitId, WaitIdOptions, waitid};
use sysinfo::{Pid, Process, ProcessRefreshKind, ProcessStatus, ProcessesToUpdate, System};

const GRACE: Duration = Duration::from_secs(2);
const KILL_WAIT: Duration = Duration::from_secs(1);
const POLL: Duration = Duration::from_millis(50);
const FIRST_SIGNALS: [Signal; 3] = [Signal::HUP, Signal::TERM, Signal::CONT];

pub(crate) struct SessionProcesses {
    holder: Pid,
    leader: Pid,
    scope: Option<PathBuf>,
}

impl SessionProcesses {
    pub(crate) fn new(leader: u32, scope: Option<PathBuf>) -> Self {
        Self {
            holder: Pid::from_u32(std::process::id()),
            leader: Pid::from_u32(leader),
            scope,
        }
    }

    fn leader_ended(&self) -> bool {
        let Ok(leader) = raw_pid(self.leader) else {
            return false;
        };
        matches!(
            waitid(
                WaitId::Pid(leader),
                WaitIdOptions::EXITED | WaitIdOptions::NOWAIT | WaitIdOptions::NOHANG,
            ),
            Ok(Some(status)) if status.exited() || status.killed() || status.dumped()
        )
    }

    fn scoped(&self) -> HashSet<Pid> {
        let Some(scope) = &self.scope else {
            return HashSet::new();
        };
        match std::fs::read_to_string(scope.join("cgroup.procs")) {
            Ok(procs) => procs
                .lines()
                .filter_map(|line| line.parse().ok())
                .map(Pid::from_u32)
                .collect(),
            Err(error) => {
                eprintln!("cannot list the processes of {}: {error}", scope.display());
                HashSet::new()
            }
        }
    }
}

#[cfg(target_os = "linux")]
pub(crate) fn own_scope() -> io::Result<Option<PathBuf>> {
    let cgroup = std::fs::read_to_string("/proc/self/cgroup")?;
    let Some(path) = cgroup
        .strip_suffix('\n')
        .and_then(|line| line.strip_prefix("0::/"))
        .filter(|path| !path.contains('\n'))
    else {
        return Ok(None);
    };
    let scope = PathBuf::from("/sys/fs/cgroup").join(path);
    let procs = std::fs::read_to_string(scope.join("cgroup.procs"))?;
    Ok((procs.trim() == std::process::id().to_string()).then_some(scope))
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn own_scope() -> io::Result<Option<PathBuf>> {
    Ok(None)
}

pub(crate) fn close(session: &SessionProcesses) -> Result<(), sysinfo::Error> {
    let mut sweep = Sweep {
        session,
        system: System::new()?,
        known: HashMap::new(),
    };
    let members = sweep.members();
    sweep.signal(&members, &FIRST_SIGNALS);
    if sweep.wait_until_gone(GRACE) {
        return Ok(());
    }
    let members = sweep.members();
    sweep.signal(&members, &[Signal::KILL]);
    if !sweep.wait_until_gone(KILL_WAIT) {
        let left: Vec<String> = sweep
            .members()
            .iter()
            .map(|(pid, _)| pid.to_string())
            .collect();
        eprintln!("session processes survived SIGKILL: {}", left.join(", "));
    }
    Ok(())
}

struct Sweep<'a> {
    session: &'a SessionProcesses,
    system: System,
    known: HashMap<Pid, u64>,
}

impl Sweep<'_> {
    fn members(&mut self) -> Vec<(Pid, u64)> {
        self.system.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing().without_tasks(),
        );
        let scoped = self.session.scoped();
        let leader_ended = self.session.leader_ended();
        let found: Vec<(Pid, u64)> = self
            .system
            .processes()
            .values()
            .filter(|process| process.pid() != self.session.holder && is_running(process))
            .filter(|process| !(leader_ended && process.pid() == self.session.leader))
            .filter(|process| {
                self.known.get(&process.pid()) == Some(&process.start_time())
                    || process.session_id() == Some(self.session.leader)
                    || scoped.contains(&process.pid())
                    || self.descends_from_holder(process)
            })
            .map(|process| (process.pid(), process.start_time()))
            .collect();
        self.known.extend(found.iter().copied());
        found
    }

    fn descends_from_holder(&self, process: &Process) -> bool {
        std::iter::successors(process.parent(), |pid| {
            self.system.process(*pid).and_then(Process::parent)
        })
        .take(self.system.processes().len())
        .any(|pid| pid == self.session.holder)
    }

    fn wait_until_gone(&mut self, limit: Duration) -> bool {
        let deadline = Instant::now() + limit;
        loop {
            if self.members().is_empty() {
                return true;
            }
            if Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(POLL);
        }
    }

    fn signal(&mut self, members: &[(Pid, u64)], signals: &[Signal]) {
        for &(pid, start) in members {
            for &signal in signals {
                if let Err(error) = self.send(pid, start, signal) {
                    eprintln!("cannot signal session process {pid}: {error}");
                }
            }
        }
    }

    fn is_same_process(&mut self, pid: Pid, start: u64) -> bool {
        self.system.refresh_processes_specifics(
            ProcessesToUpdate::Some(&[pid]),
            true,
            ProcessRefreshKind::nothing().without_tasks(),
        );
        self.system
            .process(pid)
            .is_some_and(|process| process.start_time() == start && is_running(process))
    }

    #[cfg(target_os = "linux")]
    fn send(&mut self, pid: Pid, start: u64, signal: Signal) -> io::Result<()> {
        use rustix::process::{PidfdFlags, pidfd_open, pidfd_send_signal};
        let pidfd = match pidfd_open(raw_pid(pid)?, PidfdFlags::empty()) {
            Ok(pidfd) => pidfd,
            Err(Errno::SRCH) => return Ok(()),
            Err(error) => return Err(error.into()),
        };
        if !self.is_same_process(pid, start) {
            return Ok(());
        }
        ignore_gone(pidfd_send_signal(&pidfd, signal))
    }

    #[cfg(not(target_os = "linux"))]
    fn send(&mut self, pid: Pid, start: u64, signal: Signal) -> io::Result<()> {
        if !self.is_same_process(pid, start) {
            return Ok(());
        }
        ignore_gone(rustix::process::kill_process(raw_pid(pid)?, signal))
    }
}

fn is_running(process: &Process) -> bool {
    !matches!(
        process.status(),
        ProcessStatus::Zombie | ProcessStatus::Dead
    )
}

fn raw_pid(pid: Pid) -> io::Result<rustix::process::Pid> {
    i32::try_from(pid.as_u32())
        .ok()
        .and_then(rustix::process::Pid::from_raw)
        .ok_or_else(|| io::Error::other(format!("pid {pid} is out of range")))
}

fn ignore_gone(sent: Result<(), Errno>) -> io::Result<()> {
    match sent {
        Ok(()) | Err(Errno::SRCH) => Ok(()),
        Err(error) => Err(error.into()),
    }
}
