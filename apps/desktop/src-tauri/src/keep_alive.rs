use std::collections::HashSet;
use std::io;
use std::path::PathBuf;
use std::process::{Command, Stdio};
#[cfg(target_os = "macos")]
use std::sync::Condvar;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use serde::Serialize;

use crate::config::PlaceId;
#[cfg(any(target_os = "macos", target_os = "linux", test))]
use process::Process;

#[derive(Clone)]
pub struct KeepAlive {
    state: Arc<Mutex<KeepAliveState>>,
    awake: Arc<Mutex<Awake>>,
}

impl Default for KeepAlive {
    fn default() -> Self {
        let marker = crate::config::config_path()
            .ok()
            .map(|config| config.with_file_name(MARKER));
        Self::with_system(Arc::new(Native { marker }), start)
    }
}

#[derive(Default)]
struct KeepAliveState {
    streams: usize,
    replying_places: HashSet<PlaceId>,
    #[cfg(target_os = "macos")]
    activity: Option<Arc<(Mutex<bool>, Condvar)>>,
}

pub struct KeepAliveGuard {
    keep_alive: KeepAlive,
}

impl KeepAlive {
    fn with_system(system: Arc<dyn System>, start: Start) -> Self {
        Self {
            state: Arc::default(),
            awake: Arc::new(Mutex::new(Awake {
                system,
                start,
                session: None,
                busy: false,
            })),
        }
    }

    pub fn keep_awake_status(&self) -> KeepAwakeStatus {
        lock(&self.awake).status(None)
    }

    pub fn set_keep_awake(&self, active: bool) -> KeepAwakeStatus {
        let (system, start, session) = {
            let mut awake = lock(&self.awake);
            if awake.busy || awake.session.is_some() == active {
                return awake.status(None);
            }
            awake.busy = true;
            (awake.system.clone(), awake.start, awake.session.take())
        };
        let (session, issue) = match session {
            None => match start(&system) {
                Ok(session) => (Some(session), None),
                Err(issue) => (None, Some(issue)),
            },
            Some(mut session) => match session.release(true) {
                Ok(()) => (None, None),
                Err(issue) => (Some(session), Some(issue)),
            },
        };
        let mut awake = lock(&self.awake);
        awake.busy = false;
        awake.session = session;
        awake.status(issue)
    }

    pub fn restore_stale_keep_awake(&self) {
        let system = {
            let mut awake = lock(&self.awake);
            if awake.busy || awake.session.is_some() || !stale_marker(awake.system.as_ref()) {
                return;
            }
            awake.busy = true;
            awake.system.clone()
        };
        if system.run(SUDO, &SUDO_RESTORE).is_ok_and(|ran| ran.success)
            || sleep_disabled_now(system.as_ref()) == Some(false)
        {
            system.mark(false);
        }
        lock(&self.awake).busy = false;
    }

    pub fn shutdown_manual_keep_awake(&self) {
        let session = lock(&self.awake).session.take();
        drop(session);
    }

    pub fn acquire(&self) -> KeepAliveGuard {
        let mut state = lock(&self.state);
        state.streams += 1;
        sync_activity(&mut state);
        KeepAliveGuard {
            keep_alive: self.clone(),
        }
    }

    pub fn set_place_replying(&self, place: PlaceId, replying: bool) {
        let mut state = lock(&self.state);
        if replying {
            state.replying_places.insert(place);
        } else {
            state.replying_places.remove(&place);
        }
        sync_activity(&mut state);
    }

    #[cfg(test)]
    fn lock_busy(&self) -> bool {
        lock(&self.awake).busy
    }

    #[cfg(test)]
    pub fn is_active(&self) -> bool {
        is_state_active(&lock(&self.state))
    }
}

impl Drop for KeepAliveGuard {
    fn drop(&mut self) {
        let mut state = lock(&self.keep_alive.state);
        state.streams = state.streams.saturating_sub(1);
        sync_activity(&mut state);
    }
}

#[cfg(any(target_os = "macos", test))]
fn is_state_active(state: &KeepAliveState) -> bool {
    state.streams > 0 || !state.replying_places.is_empty()
}

#[cfg(target_os = "macos")]
fn sync_activity(state: &mut KeepAliveState) {
    if is_state_active(state) {
        if state.activity.is_none() {
            state.activity = Some(start_macos_activity());
        }
    } else if let Some(signal) = state.activity.take() {
        let (flag, ready) = &*signal;
        *lock(flag) = true;
        ready.notify_all();
    }
}

#[cfg(not(target_os = "macos"))]
fn sync_activity(_state: &mut KeepAliveState) {}

#[cfg(target_os = "macos")]
fn start_macos_activity() -> Arc<(Mutex<bool>, Condvar)> {
    use block2::StackBlock;
    use objc2_foundation::{NSActivityOptions, NSProcessInfo, NSString};

    let signal = Arc::new((Mutex::new(false), Condvar::new()));
    let worker_signal = signal.clone();
    let _ = std::thread::Builder::new()
        .name("mango-keep-alive".to_owned())
        .spawn(move || {
            let options = NSActivityOptions::UserInitiatedAllowingIdleSystemSleep
                | NSActivityOptions::LatencyCritical;
            let reason = NSString::from_str("Mango active bot execution");
            let block = StackBlock::new(move || {
                let (flag, ready) = &*worker_signal;
                let mut done = lock(flag);
                while !*done {
                    done = ready.wait(done).unwrap_or_else(PoisonError::into_inner);
                }
            });
            NSProcessInfo::processInfo()
                .performActivityWithOptions_reason_usingBlock(options, &reason, &block);
        });
    signal
}

#[derive(Debug, PartialEq, Eq, Serialize, thiserror::Error)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum KeepAwakeIssue {
    #[error("authorization was cancelled")]
    Cancelled,
    #[error("{message}")]
    Failed { message: String },
}

fn failed(message: impl std::fmt::Display) -> KeepAwakeIssue {
    KeepAwakeIssue::Failed {
        message: message.to_string(),
    }
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeepAwakeStatus {
    supported: bool,
    active: bool,
    issue: Option<KeepAwakeIssue>,
}

const SUPPORTED: bool = cfg!(any(target_os = "macos", target_os = "linux"));
const MARKER: &str = "keep-awake-sleep-disabled";
const RESTORE_TIMEOUT: Duration = Duration::from_secs(3);

const SUDO: &str = "/usr/bin/sudo";
const PMSET: &str = "/usr/bin/pmset";
const OSASCRIPT: &str = "/usr/bin/osascript";
const KILL: &str = "/bin/kill";
const SUDO_RESTORE: [&str; 5] = ["-n", PMSET, "-a", "disablesleep", "0"];
const RESTORE_SCRIPT: &str = "/usr/bin/pmset -a disablesleep 0";
const RESTORE_PROMPT: &str = "Mango needs your permission to let this Mac sleep again.";
#[cfg(any(target_os = "macos", test))]
const CAFFEINATE: &str = "/usr/bin/caffeinate";
#[cfg(any(target_os = "macos", test))]
const SH: &str = "/bin/sh";
#[cfg(any(target_os = "macos", test))]
const ID: &str = "/usr/bin/id";
#[cfg(any(target_os = "macos", test))]
const SUDO_DISABLE: [&str; 5] = ["-n", PMSET, "-a", "disablesleep", "1"];
#[cfg(any(target_os = "macos", test))]
const WATCHDOG: &str = "trap '' HUP INT TERM; exec 2>/dev/null; /bin/cat >/dev/null; exec /usr/bin/sudo -n /usr/bin/pmset -a disablesleep 0";
#[cfg(any(target_os = "macos", test))]
const SUDOERS_FILE: &str = "/etc/sudoers.d/mango-keep-awake";
#[cfg(any(target_os = "macos", test))]
const ENABLE_PROMPT: &str =
    "Mango needs your permission once to keep this Mac awake with the lid closed and on battery.";
#[cfg(any(target_os = "linux", test))]
const SYSTEMD_INHIBIT: &str = "systemd-inhibit";
#[cfg(any(target_os = "linux", test))]
const INHIBIT_ARGS: [&str; 5] = [
    "--what=idle:sleep:handle-lid-switch",
    "--who=Mango",
    "--why=Mango Keep Awake",
    "--mode=block",
    "cat",
];

struct Ran {
    success: bool,
    stdout: String,
    stderr: String,
}

trait System: Send + Sync {
    fn run(&self, program: &str, args: &[&str]) -> io::Result<Ran>;
    #[cfg(any(target_os = "macos", target_os = "linux", test))]
    fn hold(&self, program: &str, args: &[&str]) -> io::Result<Box<dyn Held>>;
    fn mark(&self, sleep_disabled: bool);
    fn marked(&self) -> Option<u32>;
}

trait Held: Send {
    fn stop(self: Box<Self>);
    fn finish(self: Box<Self>, timeout: Duration) -> Option<bool>;
}

type Start = fn(&Arc<dyn System>) -> Result<Session, KeepAwakeIssue>;

struct Awake {
    system: Arc<dyn System>,
    start: Start,
    session: Option<Session>,
    busy: bool,
}

impl Awake {
    fn status(&self, issue: Option<KeepAwakeIssue>) -> KeepAwakeStatus {
        KeepAwakeStatus {
            supported: SUPPORTED,
            active: self.session.is_some(),
            issue,
        }
    }
}

struct Session {
    system: Arc<dyn System>,
    holder: Option<Box<dyn Held>>,
    watchdog: Option<Box<dyn Held>>,
    sleep_disabled: bool,
}

impl Session {
    #[cfg(any(target_os = "macos", target_os = "linux", test))]
    fn new(system: &Arc<dyn System>) -> Self {
        Self {
            system: system.clone(),
            holder: None,
            watchdog: None,
            sleep_disabled: false,
        }
    }

    fn release(&mut self, interactive: bool) -> Result<(), KeepAwakeIssue> {
        if let Some(holder) = self.holder.take() {
            holder.stop();
        }
        let restored = match self.watchdog.take() {
            Some(watchdog) => watchdog.finish(RESTORE_TIMEOUT) == Some(true),
            None => {
                !self.sleep_disabled
                    || self
                        .system
                        .run(SUDO, &SUDO_RESTORE)
                        .is_ok_and(|ran| ran.success)
            }
        };
        if !restored && self.sleep_disabled {
            if !interactive {
                return Err(failed("sleep is still disabled"));
            }
            if sleep_disabled_now(self.system.as_ref()) != Some(false) {
                admin(self.system.as_ref(), RESTORE_SCRIPT, RESTORE_PROMPT)?;
            }
        }
        if self.sleep_disabled {
            self.system.mark(false);
            self.sleep_disabled = false;
        }
        Ok(())
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        if let Err(issue) = self.release(false) {
            eprintln!("keep awake not fully released: {issue}");
        }
    }
}

fn start(system: &Arc<dyn System>) -> Result<Session, KeepAwakeIssue> {
    #[cfg(target_os = "macos")]
    return start_macos(system);
    #[cfg(target_os = "linux")]
    return start_linux(system);
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = system;
        Err(failed("keep awake is not supported on this device"))
    }
}

#[cfg(any(target_os = "macos", test))]
fn start_macos(system: &Arc<dyn System>) -> Result<Session, KeepAwakeIssue> {
    let pid = std::process::id().to_string();
    let already_disabled =
        sleep_disabled_now(system.as_ref()) == Some(true) && !stale_marker(system.as_ref());
    let mut session = Session::new(system);
    session.holder = Some(
        system
            .hold(CAFFEINATE, &["-dimsu", "-w", &pid])
            .map_err(|error| failed(format!("caffeinate did not start: {error}")))?,
    );
    if already_disabled {
        return Ok(session);
    }
    session.watchdog = Some(
        system
            .hold(SH, &["-c", WATCHDOG])
            .map_err(|error| failed(format!("sleep restore guard did not start: {error}")))?,
    );
    let disable = || system.run(SUDO, &SUDO_DISABLE).is_ok_and(|ran| ran.success);
    if !disable() {
        let user = system
            .run(ID, &["-un"])
            .map_err(|error| failed(format!("user name unavailable: {error}")))?;
        let rule = sudoers_rule(user.stdout.trim())?;
        admin(system.as_ref(), &install_script(&rule), ENABLE_PROMPT)?;
        if !disable() {
            return Err(failed("sleep could not be disabled"));
        }
    }
    session.sleep_disabled = true;
    system.mark(true);
    Ok(session)
}

#[cfg(any(target_os = "linux", test))]
fn start_linux(system: &Arc<dyn System>) -> Result<Session, KeepAwakeIssue> {
    let mut session = Session::new(system);
    session.holder = Some(
        system
            .hold(SYSTEMD_INHIBIT, &INHIBIT_ARGS)
            .map_err(|error| failed(format!("systemd-inhibit is unavailable: {error}")))?,
    );
    Ok(session)
}

#[cfg(any(target_os = "macos", test))]
fn valid_user(user: &str) -> bool {
    let sudoers_alias = user.starts_with(|first: char| first.is_ascii_uppercase())
        && user
            .chars()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_');
    (1..=64).contains(&user.len())
        && user.starts_with(|first: char| first.is_ascii_alphanumeric() || first == '_')
        && user
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        && !sudoers_alias
}

#[cfg(any(target_os = "macos", test))]
fn sudoers_rule(user: &str) -> Result<String, KeepAwakeIssue> {
    if !valid_user(user) {
        return Err(failed(format!("unsupported user name {user:?}")));
    }
    Ok(format!(
        "{user} ALL=(root) NOPASSWD: {PMSET} -a disablesleep 0, {PMSET} -a disablesleep 1"
    ))
}

#[cfg(any(target_os = "macos", test))]
fn install_script(rule: &str) -> String {
    format!(
        "t=$(/usr/bin/mktemp /etc/sudoers.d/.mango-keep-awake.XXXXXX) || exit 1; \
         {{ /usr/bin/printf '%s\\n' '{rule}' > \"$t\" && /usr/sbin/chown root:wheel \"$t\" \
         && /bin/chmod 0440 \"$t\" && /usr/sbin/visudo -cf \"$t\" >/dev/null \
         && /bin/mv -f \"$t\" {SUDOERS_FILE}; }} || {{ /bin/rm -f \"$t\"; exit 1; }}"
    )
}

fn applescript_string(text: &str) -> String {
    format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""))
}

fn admin(system: &dyn System, script: &str, prompt: &str) -> Result<(), KeepAwakeIssue> {
    let source = format!(
        "do shell script {} with prompt {} with administrator privileges",
        applescript_string(script),
        applescript_string(prompt)
    );
    match system.run(OSASCRIPT, &["-e", &source]) {
        Ok(ran) if ran.success => Ok(()),
        Ok(ran) if ran.stderr.contains("(-128)") => Err(KeepAwakeIssue::Cancelled),
        Ok(ran) => Err(failed(ran.stderr.trim())),
        Err(error) => Err(failed(error)),
    }
}

fn stale_marker(system: &dyn System) -> bool {
    system.marked().is_some_and(|owner| {
        owner == 0
            || owner == std::process::id()
            || !system
                .run(KILL, &["-0", &owner.to_string()])
                .is_ok_and(|ran| ran.success)
    })
}

fn sleep_disabled_now(system: &dyn System) -> Option<bool> {
    let ran = system.run(PMSET, &["-g"]).ok()?;
    parse_sleep_disabled(&ran.stdout)
}

fn parse_sleep_disabled(pmset: &str) -> Option<bool> {
    pmset.lines().find_map(|line| {
        let mut words = line.split_whitespace();
        (words.next() == Some("SleepDisabled")).then(|| words.next() == Some("1"))
    })
}

struct Native {
    marker: Option<PathBuf>,
}

impl System for Native {
    fn run(&self, program: &str, args: &[&str]) -> io::Result<Ran> {
        let output = Command::new(program)
            .args(args)
            .stdin(Stdio::null())
            .output()?;
        Ok(Ran {
            success: output.status.success(),
            stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
        })
    }

    #[cfg(any(target_os = "macos", target_os = "linux", test))]
    fn hold(&self, program: &str, args: &[&str]) -> io::Result<Box<dyn Held>> {
        Ok(Box::new(Process::spawn(program, args)?))
    }

    fn mark(&self, sleep_disabled: bool) {
        let Some(marker) = &self.marker else {
            return;
        };
        let result = if sleep_disabled {
            marker
                .parent()
                .map_or(Ok(()), std::fs::create_dir_all)
                .and_then(|()| std::fs::write(marker, std::process::id().to_string()))
        } else {
            std::fs::remove_file(marker).or_else(|error| match error.kind() {
                io::ErrorKind::NotFound => Ok(()),
                _ => Err(error),
            })
        };
        if let Err(error) = result {
            eprintln!(
                "keep awake marker {} not updated: {error}",
                marker.display()
            );
        }
    }

    fn marked(&self) -> Option<u32> {
        let owner = std::fs::read_to_string(self.marker.as_ref()?).ok()?;
        Some(owner.trim().parse().unwrap_or(0))
    }
}

#[cfg(any(target_os = "macos", target_os = "linux", test))]
mod process {
    use std::io::{self, Read};
    use std::os::unix::process::CommandExt;
    use std::process::{Child, Command, ExitStatus, Stdio};
    use std::time::{Duration, Instant};

    use super::Held;

    const SETTLE: Duration = Duration::from_millis(if cfg!(test) { 30 } else { 200 });
    const POLL: Duration = Duration::from_millis(10);

    pub(super) struct Process(pub(super) Child);

    impl Process {
        pub(super) fn spawn(program: &str, args: &[&str]) -> io::Result<Self> {
            let mut child = Command::new(program)
                .args(args)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .process_group(0)
                .spawn()?;
            if let Some(status) = wait_until(&mut child, Instant::now() + SETTLE) {
                let mut reason = String::new();
                if let Some(mut stderr) = child.stderr.take() {
                    stderr.read_to_string(&mut reason)?;
                }
                return Err(io::Error::other(format!(
                    "{program} exited early ({status}) {}",
                    reason.trim()
                )));
            }
            Ok(Self(child))
        }
    }

    impl Held for Process {
        fn stop(self: Box<Self>) {
            let Process(mut child) = *self;
            drop(child.stdin.take());
            let _ = child.kill();
            let _ = child.wait();
        }

        fn finish(self: Box<Self>, timeout: Duration) -> Option<bool> {
            let Process(mut child) = *self;
            drop(child.stdin.take());
            let status = wait_until(&mut child, Instant::now() + timeout);
            if status.is_none() {
                std::thread::spawn(move || child.wait());
            }
            status.map(|status| status.success())
        }
    }

    fn wait_until(child: &mut Child, deadline: Instant) -> Option<ExitStatus> {
        loop {
            match child.try_wait() {
                Ok(Some(status)) => return Some(status),
                Ok(None) if Instant::now() < deadline => std::thread::sleep(POLL),
                _ => return None,
            }
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    use std::io;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use super::{
        ENABLE_PROMPT, Held, KeepAlive, KeepAwakeIssue, KeepAwakeStatus, Ran, SUPPORTED, System,
        applescript_string, install_script, parse_sleep_disabled, start_linux, start_macos,
        sudoers_rule, valid_user,
    };
    use crate::config::PlaceId;

    #[test]
    fn guard_and_replying_places_drive_keep_alive_state() {
        let keep_alive = KeepAlive::default();
        assert!(!keep_alive.is_active());

        let first = keep_alive.acquire();
        let second = keep_alive.acquire();
        assert!(keep_alive.is_active());

        drop(first);
        assert!(keep_alive.is_active());

        keep_alive.set_place_replying(PlaceId::local(), true);
        drop(second);
        assert!(keep_alive.is_active());

        keep_alive.set_place_replying(PlaceId::local(), false);
        assert!(!keep_alive.is_active());
    }

    #[derive(Default)]
    struct Fake {
        log: Mutex<Vec<String>>,
        scripts: Mutex<Vec<String>>,
        disabled: Mutex<bool>,
        marked: Mutex<Option<u32>>,
        alive: Vec<u32>,
        rule: Mutex<bool>,
        needs_rule: bool,
        rule_ignored: bool,
        restore_fails: bool,
        missing: Vec<&'static str>,
        osascript_error: Option<&'static str>,
        user: Option<&'static str>,
        during_start: Mutex<Option<Box<dyn FnOnce() + Send>>>,
    }

    impl Fake {
        fn calls(&self) -> Vec<String> {
            self.log.lock().unwrap().clone()
        }

        fn since(&self, start: usize) -> Vec<String> {
            self.calls()[start..].to_vec()
        }

        fn push(&self, call: String) {
            self.log.lock().unwrap().push(call);
        }

        fn sudo_allowed(&self) -> bool {
            !self.needs_rule || (*self.rule.lock().unwrap() && !self.rule_ignored)
        }
    }

    struct FakeHeld {
        name: String,
        fake: Arc<Fake>,
    }

    impl Held for FakeHeld {
        fn stop(self: Box<Self>) {
            self.fake.push(format!("stop {}", self.name));
        }

        fn finish(self: Box<Self>, _timeout: Duration) -> Option<bool> {
            self.fake.push(format!("finish {}", self.name));
            let restored = !self.fake.restore_fails && self.fake.sudo_allowed();
            if restored {
                *self.fake.disabled.lock().unwrap() = false;
            }
            Some(restored)
        }
    }

    struct Shared(Arc<Fake>);

    fn line(program: &str, args: &[&str]) -> String {
        std::iter::once(program)
            .chain(args.iter().copied())
            .collect::<Vec<_>>()
            .join(" ")
    }

    impl System for Shared {
        fn run(&self, program: &str, args: &[&str]) -> io::Result<Ran> {
            let fake = &self.0;
            let command = line(program, args);
            let mut stdout = String::new();
            let mut stderr = String::new();
            let success = if program == "/usr/bin/osascript" {
                fake.push("run osascript".to_owned());
                fake.scripts.lock().unwrap().push(args[1].to_owned());
                if let Some(error) = fake.osascript_error {
                    stderr = error.to_owned();
                    false
                } else if args[1].contains("disablesleep 0\" with prompt") {
                    *fake.disabled.lock().unwrap() = false;
                    true
                } else {
                    *fake.rule.lock().unwrap() = true;
                    true
                }
            } else {
                fake.push(format!("run {command}"));
                match command.as_str() {
                    "/usr/bin/pmset -g" => {
                        let during_start = fake.during_start.lock().unwrap().take();
                        if let Some(during_start) = during_start {
                            during_start();
                        }
                        let disabled = u8::from(*fake.disabled.lock().unwrap());
                        stdout =
                            format!("System-wide power settings:\n SleepDisabled\t\t{disabled}\n");
                        true
                    }
                    _ if command.starts_with("/bin/kill -0 ") => fake
                        .alive
                        .iter()
                        .any(|pid| command.ends_with(&format!(" {pid}"))),
                    "/usr/bin/id -un" => {
                        stdout = format!("{}\n", fake.user.unwrap_or("fernando"));
                        true
                    }
                    "/usr/bin/sudo -n /usr/bin/pmset -a disablesleep 1" if fake.sudo_allowed() => {
                        *fake.disabled.lock().unwrap() = true;
                        true
                    }
                    "/usr/bin/sudo -n /usr/bin/pmset -a disablesleep 0"
                        if fake.sudo_allowed() && !fake.restore_fails =>
                    {
                        *fake.disabled.lock().unwrap() = false;
                        true
                    }
                    _ => false,
                }
            };
            Ok(Ran {
                success,
                stdout,
                stderr,
            })
        }

        fn hold(&self, program: &str, args: &[&str]) -> io::Result<Box<dyn Held>> {
            self.0.push(format!("hold {}", line(program, args)));
            if self.0.missing.contains(&program) {
                return Err(io::Error::from(io::ErrorKind::NotFound));
            }
            Ok(Box::new(FakeHeld {
                name: program.to_owned(),
                fake: self.0.clone(),
            }))
        }

        fn mark(&self, sleep_disabled: bool) {
            self.0.push(format!("mark {sleep_disabled}"));
            *self.0.marked.lock().unwrap() = sleep_disabled.then(std::process::id);
        }

        fn marked(&self) -> Option<u32> {
            *self.0.marked.lock().unwrap()
        }
    }

    fn system(fake: Fake) -> (Arc<Fake>, Arc<dyn System>) {
        let fake = Arc::new(fake);
        (fake.clone(), Arc::new(Shared(fake)))
    }

    fn keep_alive(fake: Fake) -> (Arc<Fake>, KeepAlive) {
        let (fake, system) = system(fake);
        (fake, KeepAlive::with_system(system, start_macos))
    }

    const PMSET_G: &str = "run /usr/bin/pmset -g";
    const DISABLE: &str = "run /usr/bin/sudo -n /usr/bin/pmset -a disablesleep 1";
    const RESTORE: &str = "run /usr/bin/sudo -n /usr/bin/pmset -a disablesleep 0";
    const WATCHDOG: &str = "hold /bin/sh -c trap '' HUP INT TERM; exec 2>/dev/null; /bin/cat >/dev/null; exec /usr/bin/sudo -n /usr/bin/pmset -a disablesleep 0";
    const RELEASED: [&str; 3] = ["stop /usr/bin/caffeinate", "finish /bin/sh", "mark false"];

    fn caffeinate() -> String {
        format!("hold /usr/bin/caffeinate -dimsu -w {}", std::process::id())
    }

    fn enabled(rest: &[&str]) -> Vec<String> {
        [PMSET_G.to_owned(), caffeinate(), WATCHDOG.to_owned()]
            .into_iter()
            .chain(rest.iter().map(|call| (*call).to_owned()))
            .collect()
    }

    #[test]
    fn manual_keep_awake_and_bot_keep_alive_are_orthogonal() {
        let (_, keep_alive) = keep_alive(Fake::default());
        let guard = keep_alive.acquire();
        keep_alive.set_place_replying(PlaceId::local(), true);
        assert!(!keep_alive.keep_awake_status().active);

        let on = keep_alive.set_keep_awake(true);
        assert!(on.active);
        assert!(on.issue.is_none());
        assert!(keep_alive.is_active());

        assert!(!keep_alive.set_keep_awake(false).active);
        assert!(keep_alive.is_active());

        keep_alive.set_keep_awake(true);
        drop(guard);
        keep_alive.set_place_replying(PlaceId::local(), false);
        assert!(!keep_alive.is_active());
        assert!(keep_alive.keep_awake_status().active);
    }

    #[test]
    fn macos_enables_with_passwordless_sudo_and_restores_on_toggle_off() {
        let (fake, keep_alive) = keep_alive(Fake::default());
        assert!(keep_alive.set_keep_awake(true).active);
        assert_eq!(fake.calls(), enabled(&[DISABLE, "mark true"]));
        assert!(*fake.disabled.lock().unwrap());
        assert!(keep_alive.set_keep_awake(true).active);
        assert_eq!(fake.calls().len(), 5);

        let off = keep_alive.set_keep_awake(false);
        assert_eq!(
            off,
            KeepAwakeStatus {
                supported: SUPPORTED,
                active: false,
                issue: None,
            }
        );
        assert_eq!(fake.since(5), RELEASED);
        assert!(!*fake.disabled.lock().unwrap());
        assert!(fake.marked.lock().unwrap().is_none());
    }

    #[test]
    fn a_toggle_in_flight_neither_blocks_status_nor_starts_twice() {
        let (fake, keep_alive) = keep_alive(Fake::default());
        let seen = Arc::new(Mutex::new(Vec::new()));
        let (nested, record) = (keep_alive.clone(), seen.clone());
        *fake.during_start.lock().unwrap() = Some(Box::new(move || {
            let mut record = record.lock().unwrap();
            record.push(nested.keep_awake_status().active);
            record.push(nested.set_keep_awake(true).active);
            record.push(nested.set_keep_awake(false).active);
        }));
        assert!(keep_alive.set_keep_awake(true).active);
        assert_eq!(*seen.lock().unwrap(), [false, false, false]);
        assert_eq!(fake.calls(), enabled(&[DISABLE, "mark true"]));
    }

    #[test]
    fn macos_installs_the_sudoers_rule_once_then_disables_sleep_itself() {
        let (fake, keep_alive) = keep_alive(Fake {
            needs_rule: true,
            ..Fake::default()
        });
        assert!(keep_alive.set_keep_awake(true).active);
        assert_eq!(
            fake.calls(),
            enabled(&[
                DISABLE,
                "run /usr/bin/id -un",
                "run osascript",
                DISABLE,
                "mark true"
            ])
        );
        let script = fake.scripts.lock().unwrap()[0].clone();
        assert!(script.starts_with(
            "do shell script \"t=$(/usr/bin/mktemp /etc/sudoers.d/.mango-keep-awake.XXXXXX)"
        ));
        assert!(script.contains("/usr/bin/printf '%s\\\\n' 'fernando ALL=(root) NOPASSWD: "));
        assert!(script.contains("/usr/sbin/visudo -cf \\\"$t\\\""));
        assert!(script.ends_with(&format!(
            "/bin/rm -f \\\"$t\\\"; exit 1; }}\" with prompt \"{ENABLE_PROMPT}\" with administrator privileges"
        )));
        assert!(!script.contains("; /usr/bin/pmset"));

        keep_alive.set_keep_awake(false);
        keep_alive.set_keep_awake(true);
        assert_eq!(fake.scripts.lock().unwrap().len(), 1);
    }

    #[test]
    fn macos_rolls_back_when_the_admin_prompt_is_cancelled() {
        let (fake, keep_alive) = keep_alive(Fake {
            needs_rule: true,
            osascript_error: Some("execution error: User canceled. (-128)"),
            ..Fake::default()
        });
        let status = keep_alive.set_keep_awake(true);
        assert_eq!(
            status,
            KeepAwakeStatus {
                supported: SUPPORTED,
                active: false,
                issue: Some(KeepAwakeIssue::Cancelled),
            }
        );
        assert_eq!(
            fake.calls(),
            enabled(&[
                DISABLE,
                "run /usr/bin/id -un",
                "run osascript",
                "stop /usr/bin/caffeinate",
                "finish /bin/sh",
            ])
        );
        assert!(!*fake.disabled.lock().unwrap());
        assert!(fake.marked.lock().unwrap().is_none());
    }

    #[test]
    fn macos_reports_a_rule_that_sudo_ignores() {
        let (fake, keep_alive) = keep_alive(Fake {
            needs_rule: true,
            rule_ignored: true,
            ..Fake::default()
        });
        let status = keep_alive.set_keep_awake(true);
        assert!(!status.active);
        assert_eq!(
            status.issue.map(|issue| issue.to_string()).as_deref(),
            Some("sleep could not be disabled")
        );
        assert_eq!(
            fake.since(fake.calls().len() - 2),
            ["stop /usr/bin/caffeinate", "finish /bin/sh"]
        );
    }

    #[test]
    fn macos_refuses_a_user_name_it_cannot_put_in_sudoers() {
        let (fake, keep_alive) = keep_alive(Fake {
            needs_rule: true,
            user: Some("root ALL=(ALL) ALL"),
            ..Fake::default()
        });
        let status = keep_alive.set_keep_awake(true);
        assert!(matches!(status.issue, Some(KeepAwakeIssue::Failed { .. })));
        assert!(!status.active);
        assert!(fake.scripts.lock().unwrap().is_empty());
        assert_eq!(
            fake.since(fake.calls().len() - 2),
            ["stop /usr/bin/caffeinate", "finish /bin/sh"]
        );
    }

    #[test]
    fn macos_rolls_back_caffeinate_when_the_restore_guard_cannot_start() {
        let (fake, system) = system(Fake {
            missing: vec!["/bin/sh"],
            ..Fake::default()
        });
        assert!(start_macos(&system).is_err());
        assert_eq!(fake.calls(), enabled(&["stop /usr/bin/caffeinate"]));
    }

    #[test]
    fn macos_leaves_a_sleep_setting_it_did_not_make() {
        let (fake, keep_alive) = keep_alive(Fake::default());
        *fake.disabled.lock().unwrap() = true;
        assert!(keep_alive.set_keep_awake(true).active);
        assert!(!keep_alive.set_keep_awake(false).active);
        assert_eq!(
            fake.calls(),
            [
                PMSET_G.to_owned(),
                caffeinate(),
                "stop /usr/bin/caffeinate".to_owned()
            ]
        );
        assert!(*fake.disabled.lock().unwrap());
    }

    #[test]
    fn toggle_off_asks_for_admin_only_when_sleep_is_still_disabled() {
        let (fake, keep_alive) = keep_alive(Fake {
            restore_fails: true,
            ..Fake::default()
        });
        keep_alive.set_keep_awake(true);
        let off = keep_alive.set_keep_awake(false);
        assert!(!off.active);
        assert!(off.issue.is_none());
        assert_eq!(
            fake.since(5),
            [
                "stop /usr/bin/caffeinate",
                "finish /bin/sh",
                PMSET_G,
                "run osascript",
                "mark false",
            ]
        );
        assert_eq!(
            fake.scripts.lock().unwrap()[0],
            "do shell script \"/usr/bin/pmset -a disablesleep 0\" with prompt \"Mango needs your permission to let this Mac sleep again.\" with administrator privileges"
        );
        assert!(!*fake.disabled.lock().unwrap());
    }

    #[test]
    fn toggle_off_skips_the_prompt_when_sleep_is_already_enabled() {
        let (fake, system) = system(Fake {
            restore_fails: true,
            ..Fake::default()
        });
        let mut session = start_macos(&system).unwrap();
        *fake.disabled.lock().unwrap() = false;
        session.release(true).unwrap();
        assert!(!fake.calls().contains(&"run osascript".to_owned()));
        assert!(fake.marked.lock().unwrap().is_none());
    }

    #[test]
    fn toggle_off_stays_on_and_retries_when_restoring_sleep_is_cancelled() {
        let (fake, keep_alive) = keep_alive(Fake {
            restore_fails: true,
            osascript_error: Some("execution error: User canceled. (-128)"),
            ..Fake::default()
        });
        assert!(keep_alive.set_keep_awake(true).active);
        let off = keep_alive.set_keep_awake(false);
        assert!(off.active);
        assert_eq!(off.issue, Some(KeepAwakeIssue::Cancelled));

        let calls = fake.calls().len();
        assert_eq!(
            keep_alive.set_keep_awake(false).issue,
            Some(KeepAwakeIssue::Cancelled)
        );
        assert_eq!(fake.since(calls), [RESTORE, PMSET_G, "run osascript"]);

        keep_alive.shutdown_manual_keep_awake();
        assert_eq!(fake.calls().last().unwrap(), RESTORE);
        assert!(!keep_alive.keep_awake_status().active);
        assert!(fake.marked.lock().unwrap().is_some());
    }

    #[test]
    fn shutdown_restores_sleep_without_prompting() {
        let (fake, keep_alive) = keep_alive(Fake::default());
        keep_alive.set_keep_awake(true);
        keep_alive.shutdown_manual_keep_awake();
        assert_eq!(fake.since(5), RELEASED);
        assert!(!keep_alive.keep_awake_status().active);
        assert!(!*fake.disabled.lock().unwrap());
    }

    #[test]
    fn dropping_a_session_never_prompts() {
        let (fake, system) = system(Fake {
            restore_fails: true,
            ..Fake::default()
        });
        drop(start_macos(&system).unwrap());
        assert_eq!(
            fake.since(5),
            ["stop /usr/bin/caffeinate", "finish /bin/sh"]
        );
        assert!(fake.marked.lock().unwrap().is_some());
    }

    #[test]
    fn restores_sleep_left_disabled_by_an_earlier_run() {
        let (fake, keep_alive) = keep_alive(Fake::default());
        keep_alive.restore_stale_keep_awake();
        assert!(fake.calls().is_empty());

        *fake.marked.lock().unwrap() = Some(1);
        *fake.disabled.lock().unwrap() = true;
        keep_alive.restore_stale_keep_awake();
        assert_eq!(fake.calls(), ["run /bin/kill -0 1", RESTORE, "mark false"]);
        assert!(!*fake.disabled.lock().unwrap());
        assert!(!keep_alive.lock_busy());

        keep_alive.set_keep_awake(true);
        let calls = fake.calls().len();
        keep_alive.restore_stale_keep_awake();
        assert_eq!(fake.calls().len(), calls);
    }

    #[test]
    fn leaves_sleep_disabled_by_another_running_instance() {
        let (fake, keep_alive) = keep_alive(Fake {
            alive: vec![4242],
            ..Fake::default()
        });
        *fake.marked.lock().unwrap() = Some(4242);
        *fake.disabled.lock().unwrap() = true;
        keep_alive.restore_stale_keep_awake();
        assert_eq!(fake.calls(), ["run /bin/kill -0 4242"]);
        assert!(*fake.disabled.lock().unwrap());
    }

    #[test]
    fn takes_over_sleep_it_left_disabled_after_a_crash() {
        let (fake, keep_alive) = keep_alive(Fake {
            restore_fails: true,
            ..Fake::default()
        });
        *fake.marked.lock().unwrap() = Some(1);
        *fake.disabled.lock().unwrap() = true;
        assert!(keep_alive.set_keep_awake(true).active);
        assert!(fake.calls().contains(&WATCHDOG.to_owned()));
        keep_alive.set_keep_awake(false);
        assert!(fake.calls().contains(&"run osascript".to_owned()));
        assert!(!*fake.disabled.lock().unwrap());
    }

    #[test]
    fn linux_holds_a_systemd_inhibitor_and_releases_it() {
        let (fake, system) = system(Fake::default());
        drop(start_linux(&system).unwrap());
        assert_eq!(
            fake.calls(),
            [
                "hold systemd-inhibit --what=idle:sleep:handle-lid-switch --who=Mango --why=Mango Keep Awake --mode=block cat",
                "stop systemd-inhibit",
            ]
        );
    }

    #[test]
    fn linux_reports_a_missing_systemd_inhibit() {
        let (_, system) = system(Fake {
            missing: vec!["systemd-inhibit"],
            ..Fake::default()
        });
        let error = start_linux(&system).err().unwrap();
        assert!(
            error
                .to_string()
                .starts_with("systemd-inhibit is unavailable")
        );
    }

    #[test]
    fn validates_user_names_before_writing_sudoers() {
        for user in [
            "fernando",
            "jane.doe",
            "_mbsetupuser",
            "a-b_c.1",
            "Fernando",
        ] {
            assert!(valid_user(user), "{user}");
        }
        for user in [
            "",
            " ",
            "fer nando",
            "fer\"nando",
            "fer'nando",
            "fer;id",
            "fer$(id)",
            "fer`id`",
            "fer\\n",
            "fer\nroot",
            "-root",
            ".hidden",
            "ALL",
            "ADMINS",
            "%admin",
            "#0",
            "ñandu",
            "fer,root",
            "fer:x",
            "fer=1",
            "fer(root)",
            "fer/../x",
        ] {
            assert!(!valid_user(user), "{user:?}");
            assert!(sudoers_rule(user).is_err(), "{user:?}");
        }
        assert!(!valid_user(&"a".repeat(65)));
        assert_eq!(
            sudoers_rule("fernando").unwrap(),
            "fernando ALL=(root) NOPASSWD: /usr/bin/pmset -a disablesleep 0, /usr/bin/pmset -a disablesleep 1"
        );
    }

    #[test]
    fn install_script_validates_and_moves_the_rule_atomically() {
        let script = install_script(&sudoers_rule("fernando").unwrap());
        let steps = [
            "/usr/bin/mktemp /etc/sudoers.d/.mango-keep-awake.XXXXXX",
            "/usr/bin/printf '%s\\n' 'fernando ALL=(root) NOPASSWD: /usr/bin/pmset -a disablesleep 0, /usr/bin/pmset -a disablesleep 1' > \"$t\"",
            "/usr/sbin/chown root:wheel \"$t\"",
            "/bin/chmod 0440 \"$t\"",
            "/usr/sbin/visudo -cf \"$t\"",
            "/bin/mv -f \"$t\" /etc/sudoers.d/mango-keep-awake;",
            "/bin/rm -f \"$t\"; exit 1; }",
        ];
        let positions = steps.map(|step| script.find(step).unwrap_or_else(|| panic!("{step}")));
        assert!(positions.is_sorted());
        assert!(script.ends_with("exit 1; }"));
    }

    #[test]
    fn applescript_strings_escape_quotes_and_backslashes() {
        assert_eq!(applescript_string(r#"a "b" \n"#), r#""a \"b\" \\n""#);
    }

    #[test]
    fn parses_sleep_disabled_from_pmset() {
        let on = "System-wide power settings:\n SleepDisabled\t\t1\nCurrently in use:\n sleep 1\n";
        let off = "System-wide power settings:\n SleepDisabled\t\t0\nCurrently in use:\n";
        assert_eq!(parse_sleep_disabled(on), Some(true));
        assert_eq!(parse_sleep_disabled(off), Some(false));
        assert_eq!(parse_sleep_disabled("Currently in use:\n sleep 1\n"), None);
    }

    #[cfg(target_os = "linux")]
    mod native {
        use std::path::Path;
        use std::sync::Arc;
        use std::time::Duration;

        use super::super::{Held, Native, Process, Session, System, WATCHDOG};

        fn gone(pid: u32) -> bool {
            !Path::new(&format!("/proc/{pid}")).exists()
        }

        fn group(pid: u32) -> Option<u32> {
            let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
            stat.rsplit(')')
                .next()?
                .split_whitespace()
                .nth(2)?
                .parse()
                .ok()
        }

        #[test]
        fn processes_are_stopped_and_reaped() {
            let held = Process::spawn("cat", &[]).unwrap();
            let pid = held.0.id();
            assert_eq!(group(pid), Some(pid));
            Box::new(held).stop();
            assert!(gone(pid));

            let exits = |code: &str| {
                Box::new(
                    Process::spawn("sh", &["-c", &format!("cat >/dev/null; exit {code}")]).unwrap(),
                )
                .finish(Duration::from_secs(5))
            };
            assert_eq!(exits("0"), Some(true));
            assert_eq!(exits("3"), Some(false));

            let stuck = Process::spawn("sh", &["-c", "cat >/dev/null; exec sleep 1"]).unwrap();
            assert_eq!(Box::new(stuck).finish(Duration::from_millis(10)), None);

            let early = Process::spawn("sh", &["-c", "echo denied >&2; exit 1"]);
            assert!(early.err().unwrap().to_string().ends_with("denied"));
            assert!(Process::spawn("/nonexistent/mango-keep-awake", &[]).is_err());
        }

        #[test]
        fn the_watchdog_ignores_signals_and_restores_on_eof() {
            let dir = std::env::temp_dir().join(format!("mango-keep-awake-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            let restored = dir.join("restored");
            let ready = dir.join("ready");
            let script = WATCHDOG
                .replace(
                    "/usr/bin/sudo -n /usr/bin/pmset -a disablesleep 0",
                    &format!("touch {}", restored.display()),
                )
                .replace(
                    "exec 2>/dev/null;",
                    &format!("exec 2>/dev/null; touch {};", ready.display()),
                );
            let watchdog = Process::spawn("sh", &["-c", &script]).unwrap();
            let pid = watchdog.0.id();
            while !ready.exists() {
                std::thread::yield_now();
            }
            for signal in ["-HUP", "-INT", "-TERM"] {
                let sent = std::process::Command::new("kill")
                    .args([signal, "--", &format!("-{pid}")])
                    .status()
                    .unwrap();
                assert!(sent.success());
            }
            assert!(!gone(pid));
            assert!(!restored.exists());
            assert_eq!(
                Box::new(watchdog).finish(Duration::from_secs(5)),
                Some(true)
            );
            assert!(restored.exists());
            std::fs::remove_dir_all(dir).unwrap();
        }

        #[test]
        fn a_real_session_releases_its_processes_on_drop() {
            let system: Arc<dyn System> = Arc::new(Native { marker: None });
            let mut session = Session::new(&system);
            let holder = Process::spawn("sleep", &["30"]).unwrap();
            let pid = holder.0.id();
            session.holder = Some(Box::new(holder));
            drop(session);
            assert!(gone(pid));
        }
    }
}
