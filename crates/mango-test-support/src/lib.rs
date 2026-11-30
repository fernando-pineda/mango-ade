use std::collections::HashSet;
use std::ffi::OsString;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::time::Duration;

use rustix::io::Errno;
use rustix::process::{Signal, getpgid, getsid, kill_process, kill_process_group};
use sysinfo::{
    Pid, Process, ProcessRefreshKind, ProcessStatus, ProcessesToUpdate, System, UpdateKind,
};

const GUARD_DIR: &str = "MANGO_TEST_GUARD_DIR";
const GUARD_SOCKET: &str = "MANGO_TEST_GUARD_SOCKET";
const GUARD_PROGRAM: &str = "MANGO_TEST_GUARD_PROGRAM";
const GUARD_READY: &str = "mango test guard ready";
const GUARD_END: &str = "end";
const SCAN_PAUSE: Duration = Duration::from_millis(20);

fn identity() -> ProcessRefreshKind {
    ProcessRefreshKind::nothing()
        .without_tasks()
        .with_exe(UpdateKind::Always)
        .with_cmd(UpdateKind::Always)
        .with_environ(UpdateKind::Always)
}

fn with_process<T>(pid: u32, read: impl FnOnce(&Process) -> T) -> Option<T> {
    let pid = Pid::from_u32(pid);
    let mut system = System::new().unwrap();
    system.refresh_processes_specifics(ProcessesToUpdate::Some(&[pid]), true, identity());
    system
        .process(pid)
        .filter(|process| is_running(process))
        .map(read)
}

fn is_running(process: &Process) -> bool {
    !matches!(
        process.status(),
        ProcessStatus::Zombie | ProcessStatus::Dead
    )
}

fn raw_pid(pid: u32) -> Option<rustix::process::Pid> {
    i32::try_from(pid)
        .ok()
        .and_then(rustix::process::Pid::from_raw)
}

pub fn is_alive(pid: u32) -> bool {
    with_process(pid, |_| ()).is_some()
}

pub fn parent_pid(pid: u32) -> Option<u32> {
    with_process(pid, Process::parent)
        .flatten()
        .map(Pid::as_u32)
}

pub fn start_time(pid: u32) -> Option<u64> {
    with_process(pid, Process::start_time)
}

pub fn cmdline(pid: u32) -> Vec<OsString> {
    with_process(pid, |process| process.cmd().to_vec()).unwrap_or_default()
}

pub fn carries_socket(pid: u32, socket: &Path) -> bool {
    with_process(pid, |process| has_socket(process, socket)).unwrap_or(false)
}

pub fn group_of(pid: u32) -> Option<u32> {
    let group = getpgid(Some(raw_pid(pid)?)).ok()?;
    Some(group.as_raw_pid().unsigned_abs())
}

pub fn session_of(pid: u32) -> Option<u32> {
    let session = getsid(Some(raw_pid(pid)?)).ok()?;
    Some(session.as_raw_pid().unsigned_abs())
}

fn has_socket(process: &Process, socket: &Path) -> bool {
    let mut entry = OsString::from("MANGO_SOCK=");
    entry.push(socket);
    process.environ().contains(&entry)
}

pub fn signal_if_started_at(pid: u32, start: u64, signal: Signal) {
    let Some(raw) = raw_pid(pid) else {
        return;
    };
    if start_time(pid) == Some(start) {
        report(pid, kill_process(raw, signal));
    }
}

fn report(pid: u32, result: rustix::io::Result<()>) {
    if let Err(error) = result
        && error != Errno::SRCH
    {
        eprintln!("cannot signal process {pid}: {error}");
    }
}

pub struct Owner {
    dir: PathBuf,
    socket: PathBuf,
    program: PathBuf,
    roots: Vec<(u32, u64)>,
}

impl Owner {
    pub fn new(dir: &Path, socket: &Path, program: &Path) -> Self {
        Self {
            dir: dir.to_owned(),
            socket: socket.to_owned(),
            program: program.canonicalize().unwrap(),
            roots: Vec::new(),
        }
    }

    pub fn owns(&self, pid: u32) -> bool {
        let mut system = System::new().unwrap();
        system.refresh_processes_specifics(ProcessesToUpdate::All, true, identity());
        self.owned(&system).contains(&Pid::from_u32(pid))
    }

    fn owned(&self, system: &System) -> HashSet<Pid> {
        let running: Vec<&Process> = system
            .processes()
            .values()
            .filter(|process| is_running(process))
            .collect();
        let mut owned: HashSet<Pid> = running
            .iter()
            .filter(|process| self.owns_process(process))
            .map(|process| process.pid())
            .collect();
        loop {
            let descendants: Vec<Pid> = running
                .iter()
                .filter(|process| {
                    !owned.contains(&process.pid())
                        && process
                            .parent()
                            .is_some_and(|parent| owned.contains(&parent))
                })
                .map(|process| process.pid())
                .collect();
            if descendants.is_empty() {
                owned.remove(&Pid::from_u32(std::process::id()));
                return owned;
            }
            owned.extend(descendants);
        }
    }

    fn owns_process(&self, process: &Process) -> bool {
        self.runs_program_on_dir(process)
            || has_socket(process, &self.socket)
            || self
                .roots
                .contains(&(process.pid().as_u32(), process.start_time()))
    }

    fn runs_program_on_dir(&self, process: &Process) -> bool {
        process.exe() == Some(self.program.as_path())
            && process
                .cmd()
                .iter()
                .skip(1)
                .any(|argument| Path::new(argument).starts_with(&self.dir))
    }

    pub fn end_all(&self) {
        let mut system = System::new().unwrap();
        loop {
            system.refresh_processes_specifics(ProcessesToUpdate::All, true, identity());
            let owned = self.owned(&system);
            if owned.is_empty() {
                return;
            }
            for pid in owned {
                if let Some(process) = system.process(pid) {
                    self.end(process);
                }
            }
            std::thread::sleep(SCAN_PAUSE);
        }
    }

    fn end(&self, process: &Process) {
        let pid = process.pid().as_u32();
        let leads_its_group = group_of(pid) == Some(pid);
        let Some(raw) = raw_pid(pid) else {
            return;
        };
        if start_time(pid) != Some(process.start_time()) {
            return;
        }
        if leads_its_group && has_socket(process, &self.socket) {
            report(pid, kill_process_group(raw, Signal::KILL));
        }
        report(pid, kill_process(raw, Signal::KILL));
    }
}

pub struct Guard {
    child: Child,
    stdin: Option<ChildStdin>,
    _stdout: BufReader<ChildStdout>,
}

impl Guard {
    pub fn start(test: &str, owner: &Owner) -> Self {
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args([test, "--exact", "--ignored", "--nocapture"])
            .env(GUARD_DIR, &owner.dir)
            .env(GUARD_SOCKET, &owner.socket)
            .env(GUARD_PROGRAM, &owner.program)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut stdout = BufReader::new(child.stdout.take().unwrap());
        let mut line = String::new();
        while line.trim_end() != GUARD_READY {
            line.clear();
            assert_ne!(
                stdout.read_line(&mut line).unwrap(),
                0,
                "teardown guard {test} ended before it was ready"
            );
        }
        Self {
            stdin: child.stdin.take(),
            child,
            _stdout: stdout,
        }
    }
}

impl Guard {
    pub fn adopt(&mut self, pid: u32) {
        let start = start_time(pid).unwrap();
        let stdin = self.stdin.as_mut().unwrap();
        writeln!(stdin, "{pid} {start}").unwrap();
    }
}

impl Drop for Guard {
    fn drop(&mut self) {
        if let Some(mut stdin) = self.stdin.take()
            && let Err(error) = writeln!(stdin, "{GUARD_END}")
        {
            eprintln!("teardown guard not told to end: {error}");
        }
        if let Err(error) = self.child.wait() {
            eprintln!("teardown guard not reaped: {error}");
        }
    }
}

pub fn guard() {
    let (Some(dir), Some(socket), Some(program)) = (
        std::env::var_os(GUARD_DIR),
        std::env::var_os(GUARD_SOCKET),
        std::env::var_os(GUARD_PROGRAM),
    ) else {
        return;
    };
    rustix::process::setsid().unwrap();
    println!("{GUARD_READY}");
    let roots = std::io::stdin()
        .lock()
        .lines()
        .map_while(Result::ok)
        .take_while(|line| line != GUARD_END)
        .filter_map(|line| {
            let (pid, start) = line.split_once(' ')?;
            Some((pid.parse().ok()?, start.parse().ok()?))
        })
        .collect();
    Owner {
        dir: dir.into(),
        socket: socket.into(),
        program: program.into(),
        roots,
    }
    .end_all();
}
