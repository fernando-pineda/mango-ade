use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use mango_daemon::{Evidence, cgroup_of};
use mango_protocol::session::{SessionId, SessionKey};
use rustix::process::{Pid as RawPid, getsid};
use sysinfo::{Pid, Process, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

use crate::launch::HolderCommand;
use crate::wire::HolderSpec;

const KEY_BYTES: usize = 32;
const MAX_ANCESTRY: usize = 256;
const MAX_WALKS: usize = 3;
const SCOPE_SUFFIX_BYTES: usize = 4;

fn random_hex<const BYTES: usize>() -> Result<String, getrandom::Error> {
    let mut bytes = [0u8; BYTES];
    getrandom::fill(&mut bytes)?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

pub(crate) fn new_key() -> Result<SessionKey, getrandom::Error> {
    random_hex::<KEY_BYTES>().map(SessionKey)
}

pub(crate) fn key_of(spec: &HolderSpec) -> Option<SessionKey> {
    spec.env
        .iter()
        .rev()
        .find(|(name, _)| name == SessionKey::VARIABLE)
        .map(|(_, value)| SessionKey(value.clone()))
}

pub(crate) struct Holders<'a> {
    pub command: &'a HolderCommand,
    pub sessions_dir: PathBuf,
}

impl Holders<'_> {
    fn session_held_by(&self, process: &Process) -> Option<SessionId> {
        if process.exe()? != self.command.program {
            return None;
        }
        let (dir, args) = process.cmd().get(1..)?.split_last()?;
        if args != self.command.args.as_slice() {
            return None;
        }
        let dir = Path::new(dir);
        if dir.parent()? != self.sessions_dir {
            return None;
        }
        dir.file_name()?.to_str()?.parse().ok().map(SessionId)
    }
}

const SCOPE_PREFIX: &str = "mango-session-";

pub(crate) fn scope_unit(session: SessionId) -> Result<String, getrandom::Error> {
    Ok(format!(
        "{SCOPE_PREFIX}{}-{}",
        session.0,
        random_hex::<SCOPE_SUFFIX_BYTES>()?
    ))
}

fn session_of_scope(cgroup: &str) -> Option<SessionId> {
    cgroup.split('/').find_map(|unit| {
        let (id, _) = unit
            .strip_suffix(".scope")?
            .strip_prefix(SCOPE_PREFIX)?
            .split_once('-')?;
        id.parse().ok().map(SessionId)
    })
}

pub(crate) struct Known<'a> {
    pub roots: HashMap<u32, SessionId>,
    pub ended_roots: HashMap<u32, SessionId>,
    pub listed: HashSet<SessionId>,
    pub holders: Holders<'a>,
}

enum Walk {
    Session(SessionId),
    Top,
    Unproven(String),
}

pub(crate) fn examine(peer: u32, known: &Known) -> Evidence {
    let mut unproven = None;
    for _ in 0..MAX_WALKS {
        match walk(peer, known) {
            Walk::Session(session) => return Evidence::Session(session),
            Walk::Top => {
                unproven = None;
                break;
            }
            Walk::Unproven(reason) => unproven = Some(reason),
        }
    }
    if let Some(session) = posix_session(peer, known) {
        return Evidence::Session(session);
    }
    match cgroup_of(peer).as_deref().and_then(session_of_scope) {
        Some(session) if known.listed.contains(&session) => Evidence::Session(session),
        Some(session) => Evidence::Unproven(format!(
            "process {peer} belongs to session {}, which has ended",
            session.0
        )),
        None if cfg!(target_os = "linux") && !Path::new(&format!("/proc/{peer}")).exists() => {
            Evidence::Unproven(ended_early(peer))
        }
        None => unproven.map_or(Evidence::None, Evidence::Unproven),
    }
}

fn ended_early(pid: impl std::fmt::Display) -> String {
    format!("process {pid} ended before mango could identify the caller")
}

fn walk(peer: u32, known: &Known) -> Walk {
    let mut system = match System::new() {
        Ok(system) => system,
        Err(error) => return Walk::Unproven(format!("cannot read the process table: {error}")),
    };
    let refresh = ProcessRefreshKind::nothing()
        .without_tasks()
        .with_exe(UpdateKind::OnlyIfNotSet)
        .with_cmd(UpdateKind::OnlyIfNotSet);
    let mut current = Pid::from_u32(peer);
    for _ in 0..MAX_ANCESTRY {
        if let Some(session) = known.roots.get(&current.as_u32()) {
            return Walk::Session(*session);
        }
        system.refresh_processes_specifics(ProcessesToUpdate::Some(&[current]), true, refresh);
        let Some(process) = system.process(current) else {
            return Walk::Unproven(ended_early(current));
        };
        if let Some(session) = known.holders.session_held_by(process) {
            return Walk::Session(session);
        }
        match process.parent() {
            Some(parent) if parent != current => current = parent,
            _ => return Walk::Top,
        }
    }
    Walk::Unproven(format!(
        "process {peer} is more than {MAX_ANCESTRY} processes deep"
    ))
}

fn posix_session(peer: u32, known: &Known) -> Option<SessionId> {
    let pid = RawPid::from_raw(i32::try_from(peer).ok()?)?;
    let leader = u32::try_from(getsid(Some(pid)).ok()?.as_raw_nonzero().get()).ok()?;
    if let Some(session) = known.roots.get(&leader) {
        return Some(*session);
    }
    let leader_gone = !Path::new(&format!("/proc/{leader}")).exists();
    known
        .ended_roots
        .get(&leader)
        .copied()
        .filter(|_| leader_gone)
}

#[cfg(test)]
mod tests {
    use super::*;

    const APP: &str = "/user.slice/user-1000.slice/user@1000.service/app.slice";

    #[test]
    fn holder_scope_and_cgroups_below_it_name_its_session() {
        let unit = scope_unit(SessionId(42)).unwrap();
        for cgroup in [
            format!("{APP}/{unit}.scope"),
            format!("{APP}/{unit}.scope/x"),
        ] {
            assert_eq!(session_of_scope(&cgroup), Some(SessionId(42)), "{cgroup}");
        }
    }

    #[test]
    fn a_session_key_set_after_the_login_environment_wins() {
        let spec = HolderSpec {
            command: vec!["cat".to_owned()],
            cwd: PathBuf::from("/"),
            env: vec![
                (SessionKey::VARIABLE.to_owned(), "from-login".to_owned()),
                (SessionKey::VARIABLE.to_owned(), "drawn".to_owned()),
            ],
            cols: 80,
            rows: 24,
        };
        assert_eq!(key_of(&spec), Some(SessionKey("drawn".to_owned())));
    }

    #[test]
    fn other_cgroups_name_no_session() {
        for cgroup in [
            format!("{APP}/run-r1b2c3.scope"),
            format!("{APP}/mango.service"),
            format!("{APP}/mango-session-42-ab12.service"),
            format!("{APP}/mango-session-x-ab12.scope"),
            "/user.slice/user-1000.slice/session-3.scope".to_owned(),
        ] {
            assert_eq!(session_of_scope(&cgroup), None, "{cgroup}");
        }
    }
}
