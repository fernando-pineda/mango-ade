use std::ffi::{OsStr, OsString};
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::fd::OwnedFd;
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;
use std::time::Duration;

use rustix::fs::{Mode, OFlags};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

use crate::dir::SessionDir;

const POLL: Duration = Duration::from_secs(1);
const SHEBANG_LIMIT: u64 = 128;

pub(crate) fn watch(master: OwnedFd, dir: SessionDir) -> Result<(), sysinfo::Error> {
    let mut foreground = Foreground {
        master,
        system: System::new()?,
        program: None,
    };
    std::thread::spawn(move || {
        loop {
            if foreground.refresh()
                && let Err(error) = write_program(&dir, foreground.program.as_deref())
            {
                eprintln!("cannot record the foreground program: {error}");
            }
            std::thread::sleep(POLL);
        }
    });
    Ok(())
}

pub(crate) fn read_program(dir: &SessionDir) -> Option<String> {
    match fs::read_to_string(dir.program()) {
        Ok(program) => Some(program),
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        Err(error) => {
            eprintln!("cannot read {}: {error}", dir.program().display());
            None
        }
    }
}

struct Foreground {
    master: OwnedFd,
    system: System,
    program: Option<String>,
}

impl Foreground {
    fn refresh(&mut self) -> bool {
        let program = rustix::termios::tcgetpgrp(&self.master)
            .ok()
            .and_then(|group| u32::try_from(group.as_raw_pid()).ok())
            .and_then(|group| self.name_of(Pid::from_u32(group)));
        let changed = program != self.program;
        self.program = program;
        changed
    }

    fn name_of(&mut self, pid: Pid) -> Option<String> {
        self.system.refresh_processes_specifics(
            ProcessesToUpdate::Some(&[pid]),
            true,
            ProcessRefreshKind::nothing()
                .without_tasks()
                .with_cmd(UpdateKind::Always),
        );
        let process = self.system.process(pid)?;
        program_name(process.cmd(), process.name())
    }
}

fn write_program(dir: &SessionDir, program: Option<&str>) -> io::Result<()> {
    let path = dir.program();
    let Some(program) = program else {
        return match fs::remove_file(&path) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        };
    };
    let staged = dir.path().join("program.new");
    let mut file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&staged)?;
    file.write_all(program.as_bytes())?;
    file.sync_all()?;
    fs::rename(&staged, &path)
}

fn program_name(args: &[OsString], name: &OsStr) -> Option<String> {
    let first = args.first().map_or(name, OsString::as_os_str);
    let program = text(Path::new(first).file_name()?)?;
    let program = program.strip_prefix('-').unwrap_or(program);
    match args.get(1).map(Path::new) {
        Some(script) if runs_script(script, program) => {
            text(script.file_stem()?).map(str::to_owned)
        }
        _ => Some(program.to_owned()),
    }
}

fn text(name: &OsStr) -> Option<&str> {
    name.to_str().filter(|name| !name.is_empty())
}

fn runs_script(path: &Path, program: &str) -> bool {
    path.is_absolute() && interpreter(path).is_some_and(|interpreter| interpreter == program)
}

fn interpreter(path: &Path) -> Option<String> {
    if !path.metadata().ok()?.is_file() {
        return None;
    }
    let flags = OFlags::RDONLY | OFlags::NONBLOCK | OFlags::NOCTTY | OFlags::CLOEXEC;
    let file = File::from(rustix::fs::open(path, flags, Mode::empty()).ok()?);
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut line = String::new();
    BufReader::new(file.take(SHEBANG_LIMIT))
        .read_line(&mut line)
        .ok()?;
    let mut words = line.strip_prefix("#!")?.split_whitespace();
    let command = text(Path::new(words.next()?).file_name()?)?;
    let interpreter = if command == "env" {
        words.find(|word| !word.starts_with('-'))?
    } else {
        command
    };
    Some(interpreter.to_owned())
}

#[cfg(test)]
mod tests {
    use std::ffi::{OsStr, OsString};

    use super::program_name;

    fn name(args: &[&str]) -> Option<String> {
        let args: Vec<OsString> = args.iter().map(OsString::from).collect();
        program_name(&args, OsStr::new("fallback"))
    }

    #[test]
    fn a_login_shell_is_named_without_its_dash() {
        assert_eq!(name(&["-zsh"]).as_deref(), Some("zsh"));
    }

    #[test]
    fn only_the_program_file_name_leaves_the_command_line() {
        assert_eq!(
            name(&["/usr/bin/sleep", "30", "--token=secret"]).as_deref(),
            Some("sleep")
        );
    }

    #[test]
    fn a_relative_file_argument_is_never_opened() {
        assert_eq!(name(&["sh", "Cargo.toml"]).as_deref(), Some("sh"));
    }

    #[test]
    fn a_script_is_named_only_when_its_shebang_names_the_program() {
        let dir = std::env::temp_dir().join(format!("mango-shebang-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let script = |file: &str, shebang: &str| {
            let path = dir.join(file);
            std::fs::write(&path, format!("{shebang}\necho hi\n")).unwrap();
            path.display().to_string()
        };
        let direct = script("direct.py", "#!/usr/bin/python3");
        let through_env = script("env.py", "#!/usr/bin/env -S python3 -u");
        let other = script("other.sh", "#!/bin/bash");
        let plain = script("plain.txt", "python3 is not a shebang");
        let named = [
            name(&["python3", &direct]),
            name(&["/usr/bin/python3", &through_env]),
            name(&["sh", &other]),
            name(&["python", &direct]),
            name(&["python3", &plain]),
        ];
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(
            named.map(Option::unwrap),
            ["direct", "env", "sh", "python", "python3"]
        );
    }

    #[test]
    fn a_process_without_arguments_uses_its_process_name() {
        assert_eq!(name(&[]).as_deref(), Some("fallback"));
    }
}
