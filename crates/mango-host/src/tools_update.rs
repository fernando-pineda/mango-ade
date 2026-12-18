use std::ffi::{OsStr, OsString};
use std::fmt;
use std::fs::{self, DirBuilder, File, OpenOptions};
use std::io::{self, Read};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use tokio::process::Command;

use crate::skill;

pub const TOOLS_ASSET: &str = "mango-tools.tgz";
pub const MAX_TOOLS_BYTES: u64 = 32 * 1024 * 1024;
const CLI: &str = "mango";
const SKILL_FILE: &str = "SKILL.md";
const ARCHIVE_TIMEOUT: Duration = Duration::from_secs(30);
const SETUP_TIMEOUT: Duration = Duration::from_secs(60);
const VERSION_TIMEOUT: Duration = Duration::from_secs(10);
const OUTPUT_TAIL: usize = 600;

#[derive(Debug, thiserror::Error)]
pub enum ToolsError {
    #[error(transparent)]
    Io(#[from] io::Error),
    #[error("HOME is not set")]
    NoHome,
    #[error("{} exists and is not a regular file", .0.display())]
    NotAFile(PathBuf),
    #[error("unsafe entry {0:?} in {TOOLS_ASSET}")]
    UnsafeEntry(String),
    #[error("cannot unpack {TOOLS_ASSET}: {0}")]
    Archive(String),
    #[error("bun was not found on PATH, ~/.bun/bin, /opt/homebrew/bin or /usr/local/bin")]
    NoBun,
    #[error("mango-tools setup failed: {0}")]
    Setup(String),
    #[error("mango-tools setup did not finish within {} seconds", .0.as_secs())]
    SetupTimeout(Duration),
    #[error("cannot update the mango skill: {0}")]
    Skill(String),
}

#[derive(Debug, PartialEq, Eq)]
pub enum CliSync {
    Installed,
    Current,
    Foreign(PathBuf),
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct ToolsUpdate {
    pub tools: bool,
    pub skill: bool,
}

impl ToolsUpdate {
    pub fn is_empty(&self) -> bool {
        !self.tools && !self.skill
    }
}

impl fmt::Display for ToolsUpdate {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match (self.tools, self.skill) {
            (true, true) => "mango-tools and the mango skill",
            (true, false) => "mango-tools",
            (false, true) => "the mango skill",
            (false, false) => "nothing",
        })
    }
}

pub struct ScratchDir(PathBuf);

impl ScratchDir {
    pub fn create() -> Result<Self, ToolsError> {
        let suffix = mango_daemon::random_hex::<8>().map_err(io::Error::other)?;
        let path = std::env::temp_dir().join(format!(
            "mango-tools-update-{}-{suffix}",
            std::process::id()
        ));
        DirBuilder::new().mode(0o700).create(&path)?;
        Ok(Self(path))
    }

    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub struct ToolsEnv {
    home: PathBuf,
    config_home: PathBuf,
    bin_dir: PathBuf,
    path: OsString,
    fallback_dirs: Vec<PathBuf>,
    setup_timeout: Duration,
}

impl ToolsEnv {
    pub fn from_process(bin_dir: Option<&Path>) -> Result<Self, ToolsError> {
        let home = non_empty_var("HOME")
            .map(PathBuf::from)
            .ok_or(ToolsError::NoHome)?;
        let config_home =
            non_empty_var("XDG_CONFIG_HOME").map_or_else(|| home.join(".config"), PathBuf::from);
        let path = std::env::var_os("PATH").unwrap_or_default();
        Ok(Self::new(home, config_home, bin_dir, path))
    }

    pub fn new(
        home: PathBuf,
        config_home: PathBuf,
        bin_dir: Option<&Path>,
        path: OsString,
    ) -> Self {
        let local_bin = home.join(".local/bin");
        let fallback_dirs = vec![
            local_bin.clone(),
            home.join(".bun/bin"),
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
        ];
        Self {
            bin_dir: bin_dir.map_or(local_bin, Path::to_owned),
            home,
            config_home,
            path,
            fallback_dirs,
            setup_timeout: SETUP_TIMEOUT,
        }
    }

    pub fn bin_dir(&self) -> &Path {
        &self.bin_dir
    }

    pub fn cli_path(&self) -> PathBuf {
        self.bin_dir.join(CLI)
    }

    pub fn cli_installed(&self) -> bool {
        fs::symlink_metadata(self.cli_path()).is_ok()
    }

    pub fn tools_installed(&self) -> bool {
        fs::read(self.config_home.join("mango-tools/tools.json")).is_ok_and(|text| {
            serde_json::from_slice::<serde_json::Map<String, serde_json::Value>>(&text)
                .is_ok_and(|selection| !selection.is_empty())
        })
    }

    pub fn skill_dir(&self) -> PathBuf {
        self.home.join(".claude/skills/mango")
    }

    pub fn skill_installed(&self) -> bool {
        fs::symlink_metadata(self.skill_dir().join(SKILL_FILE))
            .is_ok_and(|metadata| metadata.is_file())
    }

    pub fn wants_update(&self) -> bool {
        self.tools_installed() || self.skill_installed()
    }

    pub fn find_bun(&self) -> Option<PathBuf> {
        std::env::split_paths(&self.path)
            .chain(self.fallback_dirs.iter().cloned())
            .map(|dir| dir.join("bun"))
            .find(|candidate| is_executable(candidate))
    }

    pub fn enriched_path(&self, bun: &Path) -> Result<OsString, ToolsError> {
        let mut dirs = vec![self.bin_dir.clone()];
        dirs.extend(bun.parent().map(Path::to_owned));
        dirs.extend(self.fallback_dirs.iter().cloned());
        dirs.extend(std::env::split_paths(&self.path));
        let mut unique = Vec::with_capacity(dirs.len());
        for dir in dirs {
            if !unique.contains(&dir) {
                unique.push(dir);
            }
        }
        Ok(std::env::join_paths(unique).map_err(io::Error::other)?)
    }
}

pub fn sync_cli_binary(source: &Path, bin_dir: &Path) -> Result<CliSync, ToolsError> {
    fs::create_dir_all(bin_dir)?;
    let target = bin_dir.join(CLI);
    match fs::symlink_metadata(&target) {
        Ok(metadata) if metadata.file_type().is_symlink() => {
            if let Ok(resolved) = target.canonicalize() {
                if resolved == source.canonicalize()? {
                    return Ok(CliSync::Current);
                }
                if !resolved.starts_with(bin_dir.canonicalize()?) {
                    return Ok(CliSync::Foreign(resolved));
                }
            }
        }
        Ok(metadata) if metadata.is_file() => {
            if target.canonicalize()? == source.canonicalize()? || same_contents(source, &target)? {
                return Ok(CliSync::Current);
            }
        }
        Ok(_) => return Err(ToolsError::NotAFile(target)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    let staged = StagedBinary::named(bin_dir)?;
    staged.fill(source)?;
    fs::rename(&staged.0, &target)?;
    Ok(CliSync::Installed)
}

pub async fn cli_version(binary: &Path) -> Option<String> {
    let output = tokio::time::timeout(
        VERSION_TIMEOUT,
        Command::new(binary)
            .arg("--version")
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8_lossy(&output.stdout)
        .trim()
        .strip_prefix("mango ")
        .map(str::to_owned)
}

pub async fn install_tools_tarball(tgz: &Path, env: &ToolsEnv) -> Result<ToolsUpdate, ToolsError> {
    if !env.wants_update() {
        return Ok(ToolsUpdate::default());
    }
    let stage = ScratchDir::create()?;
    unpack(tgz, stage.path()).await?;
    let package = stage.path().join("package");
    let skill = update_skill(env, &package)?;
    let tools = run_setup(env, &package).await?;
    Ok(ToolsUpdate { tools, skill })
}

struct StagedBinary(PathBuf);

impl StagedBinary {
    fn named(dir: &Path) -> Result<Self, ToolsError> {
        let suffix = mango_daemon::random_hex::<8>().map_err(io::Error::other)?;
        Ok(Self(dir.join(format!(
            ".mango-sync-{}-{suffix}",
            std::process::id()
        ))))
    }

    fn fill(&self, source: &Path) -> Result<(), ToolsError> {
        let mut input = File::open(source)?;
        let mut output = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&self.0)?;
        io::copy(&mut input, &mut output)?;
        output.sync_all()?;
        fs::set_permissions(&self.0, fs::Permissions::from_mode(0o755))?;
        #[cfg(target_os = "macos")]
        let _ = std::process::Command::new("/usr/bin/xattr")
            .args(["-d", "com.apple.quarantine"])
            .arg(&self.0)
            .output();
        Ok(())
    }
}

impl Drop for StagedBinary {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn same_contents(left: &Path, right: &Path) -> io::Result<bool> {
    if fs::metadata(left)?.len() != fs::metadata(right)?.len() {
        return Ok(false);
    }
    let (mut left, mut right) = (File::open(left)?, File::open(right)?);
    let (mut left_chunk, mut right_chunk) = (vec![0_u8; 64 * 1024], vec![0_u8; 64 * 1024]);
    loop {
        let read = left.read(&mut left_chunk)?;
        if read == 0 {
            return Ok(true);
        }
        right.read_exact(&mut right_chunk[..read])?;
        if left_chunk[..read] != right_chunk[..read] {
            return Ok(false);
        }
    }
}

fn non_empty_var(name: &str) -> Option<OsString> {
    std::env::var_os(name).filter(|value| !value.is_empty())
}

fn is_executable(path: &Path) -> bool {
    fs::metadata(path).is_ok_and(|metadata| metadata.is_file() && metadata.mode() & 0o111 != 0)
}

fn safe_entry(name: &str) -> bool {
    let mut components = Path::new(name).components();
    components.next() == Some(Component::Normal(OsStr::new("package")))
        && components.all(|component| matches!(component, Component::Normal(_)))
}

fn plain_entry(listing_line: &str) -> bool {
    listing_line.starts_with(['-', 'd']) && !listing_line.contains(" link to ")
}

async fn unpack(tgz: &Path, into: &Path) -> Result<(), ToolsError> {
    let names = tar(&[OsStr::new("-tzf"), tgz.as_os_str()]).await?;
    if let Some(name) = names.lines().find(|name| !safe_entry(name)) {
        return Err(ToolsError::UnsafeEntry(name.to_owned()));
    }
    let details = tar(&[OsStr::new("-tvzf"), tgz.as_os_str()]).await?;
    if let Some(line) = details.lines().find(|line| !plain_entry(line)) {
        return Err(ToolsError::UnsafeEntry(line.to_owned()));
    }
    tar(&[
        OsStr::new("-xzf"),
        tgz.as_os_str(),
        OsStr::new("-C"),
        into.as_os_str(),
        OsStr::new("--no-same-owner"),
    ])
    .await?;
    check_tree(into)
}

async fn tar(args: &[&OsStr]) -> Result<String, ToolsError> {
    let output = tokio::time::timeout(
        ARCHIVE_TIMEOUT,
        Command::new("tar")
            .args(args)
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| ToolsError::Archive("tar timed out".to_owned()))?
    .map_err(|error| ToolsError::Archive(format!("cannot run tar: {error}")))?;
    if !output.status.success() {
        return Err(ToolsError::Archive(tail(&output.stderr)));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn check_tree(dir: &Path) -> Result<(), ToolsError> {
    for entry in fs::read_dir(dir)? {
        let path = entry?.path();
        let metadata = fs::symlink_metadata(&path)?;
        if metadata.is_dir() {
            check_tree(&path)?;
        } else if !metadata.is_file() || metadata.nlink() > 1 {
            return Err(ToolsError::UnsafeEntry(path.display().to_string()));
        }
    }
    Ok(())
}

fn update_skill(env: &ToolsEnv, package: &Path) -> Result<bool, ToolsError> {
    if !env.skill_installed() {
        return Ok(false);
    }
    let source = package.join("mango-ade/SKILL.md");
    if !fs::symlink_metadata(&source).is_ok_and(|metadata| metadata.is_file()) {
        return Ok(false);
    }
    let dir = env.skill_dir();
    if same_contents(&source, &dir.join(SKILL_FILE))? {
        return Ok(false);
    }
    skill::write(&dir, &fs::read(&source)?)
        .map_err(|error| ToolsError::Skill(error.to_string()))?;
    Ok(true)
}

async fn run_setup(env: &ToolsEnv, package: &Path) -> Result<bool, ToolsError> {
    if !env.tools_installed() {
        return Ok(false);
    }
    let setup = package.join("core/setup.ts");
    if !setup.is_file() {
        return Err(ToolsError::Archive(format!(
            "{TOOLS_ASSET} has no package/core/setup.ts"
        )));
    }
    let bun = env.find_bun().ok_or(ToolsError::NoBun)?;
    let output = tokio::time::timeout(
        env.setup_timeout,
        Command::new(&bun)
            .arg(&setup)
            .env("PATH", env.enriched_path(&bun)?)
            .env("HOME", &env.home)
            .env("XDG_CONFIG_HOME", &env.config_home)
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| ToolsError::SetupTimeout(env.setup_timeout))??;
    if !output.status.success() {
        let report = [output.stderr, output.stdout].concat();
        return Err(ToolsError::Setup(format!(
            "{}: {}",
            output.status,
            tail(&report)
        )));
    }
    Ok(true)
}

fn tail(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let text = text.trim();
    let start = text
        .char_indices()
        .rev()
        .map(|(index, _)| index)
        .find(|index| text.len() - index >= OUTPUT_TAIL)
        .unwrap_or(0);
    text[start..].trim().to_owned()
}

#[cfg(test)]
mod tests {
    use std::ffi::OsString;
    use std::fs;
    use std::os::unix::fs::{PermissionsExt, symlink};
    use std::path::{Path, PathBuf};
    use std::process::Command;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Mutex, MutexGuard, PoisonError};
    use std::time::{Duration, Instant};

    use super::{
        CliSync, ScratchDir, ToolsEnv, ToolsError, ToolsUpdate, cli_version, install_tools_tarball,
        safe_entry, sync_cli_binary,
    };

    static SPAWNS: Mutex<()> = Mutex::new(());

    struct Sandbox(PathBuf, #[allow(dead_code)] MutexGuard<'static, ()>);

    impl Sandbox {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let spawns = SPAWNS.lock().unwrap_or_else(PoisonError::into_inner);
            let path = std::env::temp_dir().join(format!(
                "mango-host-tools-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::SeqCst)
            ));
            fs::create_dir_all(&path).unwrap();
            Self(path, spawns)
        }

        fn join(&self, relative: &str) -> PathBuf {
            self.0.join(relative)
        }

        fn write(&self, relative: &str, contents: &str) -> PathBuf {
            let path = self.join(relative);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, contents).unwrap();
            path
        }

        fn executable(&self, relative: &str, script: &str) -> PathBuf {
            let path = self.write(relative, script);
            fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
            path
        }

        fn env(&self, path: &str) -> ToolsEnv {
            let mut env = ToolsEnv::new(
                self.join("home"),
                self.join("home/.config"),
                Some(&self.join("home/.local/bin")),
                OsString::from(path),
            );
            env.fallback_dirs = vec![self.join("home/.bun/bin")];
            env
        }

        fn install_tools(&self) {
            self.write(
                "home/.config/mango-tools/tools.json",
                r#"{"mango-mem":"on"}"#,
            );
        }

        fn install_skill(&self, contents: &str) -> PathBuf {
            self.write("home/.claude/skills/mango/SKILL.md", contents)
        }

        fn fake_bun(&self, body: &str) -> PathBuf {
            self.executable(
                "fakebin/bun",
                &format!(
                    "#!/bin/sh\nprintf '%s\\n' \"$1\" > {log}/bun-argv\nprintf '%s\\n' \"$PATH\" > {log}/bun-path\nprintf '%s\\n' \"$HOME\" > {log}/bun-home\nif read -r line; then echo open > {log}/bun-stdin; else echo closed > {log}/bun-stdin; fi\n{body}\n",
                    log = self.0.display()
                ),
            )
        }

        fn read(&self, relative: &str) -> String {
            fs::read_to_string(self.join(relative)).unwrap()
        }
    }

    impl Drop for Sandbox {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    enum Entry<'a> {
        File(&'a str, &'a str),
        Symlink(&'a str, &'a str),
        Hardlink(&'a str, &'a str),
    }

    fn octal(value: usize, width: usize) -> Vec<u8> {
        format!("{value:0digits$o}\0", digits = width - 1).into_bytes()
    }

    fn ustar(entries: &[Entry]) -> Vec<u8> {
        let mut archive = Vec::new();
        for entry in entries {
            let (name, link, kind, body) = match entry {
                Entry::File(name, body) => (*name, "", b'0', body.as_bytes()),
                Entry::Symlink(name, target) => (*name, *target, b'2', &[][..]),
                Entry::Hardlink(name, target) => (*name, *target, b'1', &[][..]),
            };
            let mut header = vec![0_u8; 512];
            header[..name.len()].copy_from_slice(name.as_bytes());
            header[100..108].copy_from_slice(&octal(0o644, 8));
            header[108..116].copy_from_slice(&octal(0, 8));
            header[116..124].copy_from_slice(&octal(0, 8));
            header[124..136].copy_from_slice(&octal(body.len(), 12));
            header[136..148].copy_from_slice(&octal(0, 12));
            header[148..156].fill(b' ');
            header[156] = kind;
            header[157..157 + link.len()].copy_from_slice(link.as_bytes());
            header[257..263].copy_from_slice(b"ustar\0");
            header[263..265].copy_from_slice(b"00");
            let checksum: usize = header.iter().map(|byte| usize::from(*byte)).sum();
            header[148..155].copy_from_slice(format!("{checksum:06o}\0").as_bytes());
            archive.extend_from_slice(&header);
            archive.extend_from_slice(body);
            archive.resize(archive.len().div_ceil(512) * 512, 0);
        }
        archive.resize(archive.len() + 1024, 0);
        archive
    }

    fn tgz(sandbox: &Sandbox, name: &str, entries: &[Entry]) -> PathBuf {
        let tar = sandbox.join(&format!("{name}.tar"));
        fs::write(&tar, ustar(entries)).unwrap();
        assert!(
            Command::new("gzip")
                .arg("-f")
                .arg(&tar)
                .status()
                .unwrap()
                .success()
        );
        sandbox.join(&format!("{name}.tar.gz"))
    }

    fn release(sandbox: &Sandbox, skill: &str) -> PathBuf {
        tgz(
            sandbox,
            "release",
            &[
                Entry::File("package/core/setup.ts", "setup"),
                Entry::File("package/mango-ade/SKILL.md", skill),
            ],
        )
    }

    fn block_on<T>(future: impl std::future::Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(future)
    }

    fn running(pid: u32) -> bool {
        let report = Command::new("ps")
            .args(["-o", "stat=", "-p", &pid.to_string()])
            .output()
            .unwrap();
        let state = String::from_utf8_lossy(&report.stdout);
        !state.trim().is_empty() && !state.trim().starts_with('Z')
    }

    #[test]
    fn the_cli_is_installed_into_a_missing_directory_as_an_executable() {
        let sandbox = Sandbox::new();
        let source = sandbox.executable("app/mango", "#!/bin/sh\necho 'mango 2.8.0'\n");
        let bin = sandbox.join("home/.local/bin");

        assert_eq!(sync_cli_binary(&source, &bin).unwrap(), CliSync::Installed);

        let target = bin.join("mango");
        assert_eq!(fs::read(&target).unwrap(), fs::read(&source).unwrap());
        assert_eq!(
            fs::metadata(&target).unwrap().permissions().mode() & 0o777,
            0o755
        );
        assert_eq!(block_on(cli_version(&target)).as_deref(), Some("2.8.0"));
        let names: Vec<_> = fs::read_dir(&bin)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(names, ["mango"]);
    }

    #[test]
    fn a_stale_cli_is_replaced_and_a_current_one_is_left_alone() {
        let sandbox = Sandbox::new();
        let source = sandbox.executable("app/mango", "#!/bin/sh\necho 'mango 2.8.0'\n");
        let target = sandbox.executable("bin/mango", "#!/bin/sh\necho 'mango 2.7.0'\n");

        assert_eq!(
            sync_cli_binary(&source, &sandbox.join("bin")).unwrap(),
            CliSync::Installed
        );
        assert_eq!(fs::read(&target).unwrap(), fs::read(&source).unwrap());
        assert_eq!(
            sync_cli_binary(&source, &sandbox.join("bin")).unwrap(),
            CliSync::Current
        );
        assert_eq!(
            sync_cli_binary(&target, &sandbox.join("bin")).unwrap(),
            CliSync::Current
        );
    }

    #[test]
    fn a_cli_that_is_the_source_itself_is_not_copied_onto_itself() {
        let sandbox = Sandbox::new();
        let source = sandbox.executable("bin/mango", "#!/bin/sh\necho 'mango 2.8.0'\n");

        assert_eq!(
            sync_cli_binary(&source, &sandbox.join("bin")).unwrap(),
            CliSync::Current
        );
        assert_eq!(
            fs::read_to_string(&source).unwrap(),
            "#!/bin/sh\necho 'mango 2.8.0'\n"
        );
    }

    #[test]
    fn a_symlink_to_the_source_is_current_and_one_to_elsewhere_is_never_followed() {
        let sandbox = Sandbox::new();
        let source = sandbox.executable("app/mango", "#!/bin/sh\necho 'mango 2.8.0'\n");
        let elsewhere = sandbox.executable("dev/mango", "#!/bin/sh\necho 'dev build'\n");
        fs::create_dir_all(sandbox.join("bin")).unwrap();
        symlink(&source, sandbox.join("bin/mango")).unwrap();
        assert_eq!(
            sync_cli_binary(&source, &sandbox.join("bin")).unwrap(),
            CliSync::Current
        );

        fs::remove_file(sandbox.join("bin/mango")).unwrap();
        symlink(&elsewhere, sandbox.join("bin/mango")).unwrap();
        assert_eq!(
            sync_cli_binary(&source, &sandbox.join("bin")).unwrap(),
            CliSync::Foreign(elsewhere.canonicalize().unwrap())
        );
        assert_eq!(
            fs::read_to_string(&elsewhere).unwrap(),
            "#!/bin/sh\necho 'dev build'\n"
        );
        assert!(
            fs::symlink_metadata(sandbox.join("bin/mango"))
                .unwrap()
                .file_type()
                .is_symlink()
        );
    }

    #[test]
    fn a_symlink_inside_the_directory_is_replaced_without_touching_what_it_pointed_at() {
        let sandbox = Sandbox::new();
        let source = sandbox.executable("app/mango", "#!/bin/sh\necho 'mango 2.8.0'\n");
        let versioned = sandbox.executable("bin/mango-2.7.0", "old");
        symlink("mango-2.7.0", sandbox.join("bin/mango")).unwrap();

        assert_eq!(
            sync_cli_binary(&source, &sandbox.join("bin")).unwrap(),
            CliSync::Installed
        );

        assert_eq!(fs::read_to_string(&versioned).unwrap(), "old");
        assert!(
            fs::symlink_metadata(sandbox.join("bin/mango"))
                .unwrap()
                .is_file()
        );
        assert_eq!(
            fs::read(sandbox.join("bin/mango")).unwrap(),
            fs::read(&source).unwrap()
        );
    }

    #[test]
    fn a_dangling_symlink_is_replaced_and_a_directory_is_refused() {
        let sandbox = Sandbox::new();
        let source = sandbox.executable("app/mango", "#!/bin/sh\necho 'mango 2.8.0'\n");
        fs::create_dir_all(sandbox.join("bin")).unwrap();
        symlink(sandbox.join("gone"), sandbox.join("bin/mango")).unwrap();
        assert_eq!(
            sync_cli_binary(&source, &sandbox.join("bin")).unwrap(),
            CliSync::Installed
        );

        fs::remove_file(sandbox.join("bin/mango")).unwrap();
        fs::create_dir(sandbox.join("bin/mango")).unwrap();
        assert!(matches!(
            sync_cli_binary(&source, &sandbox.join("bin")),
            Err(ToolsError::NotAFile(_))
        ));
        assert!(sandbox.join("bin/mango").is_dir());
    }

    #[test]
    fn a_missing_source_leaves_no_staged_file_and_keeps_the_installed_cli() {
        let sandbox = Sandbox::new();
        let target = sandbox.executable("bin/mango", "installed");

        assert!(sync_cli_binary(&sandbox.join("nope"), &sandbox.join("bin")).is_err());

        assert_eq!(fs::read_to_string(&target).unwrap(), "installed");
        assert_eq!(fs::read_dir(sandbox.join("bin")).unwrap().count(), 1);
    }

    #[test]
    fn archive_entries_must_stay_inside_the_package_folder() {
        for name in ["package/core/setup.ts", "package/", "package"] {
            assert!(safe_entry(name), "{name}");
        }
        for name in [
            "../evil",
            "package/../evil",
            "/etc/passwd",
            "other/file",
            "./package/a",
            "",
        ] {
            assert!(!safe_entry(name), "{name:?}");
        }
    }

    #[test]
    fn the_scratch_directory_is_private_and_removed_on_drop() {
        let scratch = ScratchDir::create().unwrap();
        let path = scratch.path().to_owned();
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o700
        );
        drop(scratch);
        assert!(!path.exists());
    }

    #[test]
    fn only_a_non_empty_selection_counts_as_installed_tools() {
        let sandbox = Sandbox::new();
        let env = sandbox.env("");
        assert!(!env.tools_installed());
        sandbox.write("home/.config/mango-tools/tools.json", "{}");
        assert!(!env.tools_installed());
        sandbox.write("home/.config/mango-tools/tools.json", "not json");
        assert!(!env.tools_installed());
        sandbox.install_tools();
        assert!(env.tools_installed());
    }

    #[test]
    fn the_skill_counts_only_as_a_regular_file() {
        let sandbox = Sandbox::new();
        let env = sandbox.env("");
        assert!(!env.skill_installed());
        let elsewhere = sandbox.write("elsewhere", "kept");
        fs::create_dir_all(sandbox.join("home/.claude/skills/mango")).unwrap();
        symlink(
            &elsewhere,
            sandbox.join("home/.claude/skills/mango/SKILL.md"),
        )
        .unwrap();
        assert!(!env.skill_installed());
        assert!(!env.wants_update());
    }

    #[test]
    fn bun_is_found_on_path_then_in_the_fallback_directories() {
        let sandbox = Sandbox::new();
        let on_path = sandbox.executable("onpath/bun", "#!/bin/sh\n");
        let fallback = sandbox.executable("home/.bun/bin/bun", "#!/bin/sh\n");
        let on_path_dir = sandbox.join("onpath");
        let env = sandbox.env(on_path_dir.to_str().unwrap());
        assert_eq!(env.find_bun(), Some(on_path));
        assert_eq!(sandbox.env("").find_bun(), Some(fallback));
        fs::remove_file(sandbox.join("home/.bun/bin/bun")).unwrap();
        assert_eq!(sandbox.env("").find_bun(), None);
        sandbox.write("onpath2/bun", "not executable");
        assert_eq!(
            sandbox
                .env(sandbox.join("onpath2").to_str().unwrap())
                .find_bun(),
            None
        );
    }

    #[test]
    fn the_enriched_path_lists_every_launcher_directory_once_before_the_inherited_path() {
        let sandbox = Sandbox::new();
        let bun = sandbox.join("custom/bun");
        let inherited = format!(
            "/usr/bin:{}:/bin",
            sandbox.join("home/.local/bin").display()
        );
        let env = sandbox.env(&inherited);
        let enriched = env.enriched_path(&bun).unwrap();
        let dirs: Vec<PathBuf> = std::env::split_paths(&enriched).collect();
        assert_eq!(
            dirs,
            [
                sandbox.join("home/.local/bin"),
                sandbox.join("custom"),
                sandbox.join("home/.bun/bin"),
                PathBuf::from("/usr/bin"),
                PathBuf::from("/bin"),
            ]
        );
    }

    #[test]
    fn a_release_updates_the_installed_tools_and_the_skill() {
        let sandbox = Sandbox::new();
        sandbox.install_tools();
        let skill = sandbox.install_skill("old skill");
        sandbox.fake_bun("exit 0");
        let archive = release(&sandbox, "new skill");
        let env = sandbox.env(sandbox.join("fakebin").to_str().unwrap());

        let update = block_on(install_tools_tarball(&archive, &env)).unwrap();

        assert_eq!(
            update,
            ToolsUpdate {
                tools: true,
                skill: true
            }
        );
        assert_eq!(fs::read_to_string(&skill).unwrap(), "new skill");
        assert!(
            sandbox
                .read("bun-argv")
                .trim()
                .ends_with("/package/core/setup.ts")
        );
        assert_eq!(
            sandbox.read("bun-home").trim(),
            sandbox.join("home").to_str().unwrap()
        );
        assert_eq!(sandbox.read("bun-stdin").trim(), "closed");
        let path = sandbox.read("bun-path");
        let dirs: Vec<PathBuf> = std::env::split_paths(path.trim()).collect();
        assert_eq!(dirs[0], sandbox.join("home/.local/bin"));
        assert_eq!(dirs[1], sandbox.join("fakebin"));
        assert!(
            !sandbox
                .join("home/.claude/skills/mango/SKILL.md.new")
                .exists()
        );
    }

    #[test]
    fn nothing_is_installed_that_the_user_did_not_have() {
        let sandbox = Sandbox::new();
        sandbox.fake_bun("exit 0");
        let archive = release(&sandbox, "new skill");
        let env = sandbox.env(sandbox.join("fakebin").to_str().unwrap());

        let update = block_on(install_tools_tarball(&archive, &env)).unwrap();

        assert!(update.is_empty());
        assert!(!sandbox.join("bun-argv").exists());
        assert!(!sandbox.join("home").exists());
    }

    #[test]
    fn the_skill_alone_is_updated_when_mango_tools_is_not_installed() {
        let sandbox = Sandbox::new();
        sandbox.install_skill("old skill");
        sandbox.fake_bun("exit 0");
        let archive = release(&sandbox, "new skill");
        let env = sandbox.env(sandbox.join("fakebin").to_str().unwrap());

        let update = block_on(install_tools_tarball(&archive, &env)).unwrap();

        assert_eq!(
            update,
            ToolsUpdate {
                tools: false,
                skill: true
            }
        );
        assert_eq!(
            sandbox.read("home/.claude/skills/mango/SKILL.md"),
            "new skill"
        );
        assert!(!sandbox.join("bun-argv").exists());
    }

    #[test]
    fn a_skill_that_is_already_current_is_not_reported_as_updated() {
        let sandbox = Sandbox::new();
        sandbox.install_skill("same");
        let archive = release(&sandbox, "same");
        let env = sandbox.env("");

        let update = block_on(install_tools_tarball(&archive, &env)).unwrap();

        assert!(update.is_empty());
    }

    #[test]
    fn installed_tools_without_bun_fail_loudly_after_the_skill_is_updated() {
        let sandbox = Sandbox::new();
        sandbox.install_tools();
        sandbox.install_skill("old skill");
        let archive = release(&sandbox, "new skill");
        let env = sandbox.env("");

        let error = block_on(install_tools_tarball(&archive, &env)).unwrap_err();

        assert!(matches!(error, ToolsError::NoBun), "{error}");
        assert_eq!(
            sandbox.read("home/.claude/skills/mango/SKILL.md"),
            "new skill"
        );
    }

    #[test]
    fn a_failing_setup_reports_what_it_printed() {
        let sandbox = Sandbox::new();
        sandbox.install_tools();
        sandbox.fake_bun("echo 'launcher: not on PATH' >&2\nexit 3");
        let archive = release(&sandbox, "skill");
        let env = sandbox.env(sandbox.join("fakebin").to_str().unwrap());

        let error = block_on(install_tools_tarball(&archive, &env)).unwrap_err();

        assert!(
            matches!(&error, ToolsError::Setup(report) if report.contains("launcher: not on PATH") && report.contains('3')),
            "{error}"
        );
    }

    #[test]
    fn a_setup_that_hangs_is_killed_at_the_timeout() {
        let sandbox = Sandbox::new();
        sandbox.install_tools();
        sandbox.fake_bun("echo $$ > \"$(dirname \"$0\")/../pid\"\nexec sleep 30");
        let archive = release(&sandbox, "skill");
        let mut env = sandbox.env(&format!(
            "{}:/usr/bin:/bin",
            sandbox.join("fakebin").display()
        ));
        env.setup_timeout = Duration::from_millis(300);

        let started = Instant::now();
        let error = block_on(install_tools_tarball(&archive, &env)).unwrap_err();

        assert!(matches!(error, ToolsError::SetupTimeout(_)), "{error}");
        assert!(started.elapsed() < Duration::from_secs(10));
        let pid: u32 = sandbox.read("pid").trim().parse().unwrap();
        let mut stopped = false;
        for _ in 0..100 {
            if !running(pid) {
                stopped = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(stopped, "setup process {pid} still runs");
    }

    #[test]
    fn unsafe_archives_are_refused_before_anything_is_extracted_or_run() {
        let sandbox = Sandbox::new();
        sandbox.install_tools();
        sandbox.install_skill("old skill");
        sandbox.fake_bun("exit 0");
        let env = sandbox.env(sandbox.join("fakebin").to_str().unwrap());
        let outside = sandbox.join("outside");
        let escape = format!(
            "package/../../{}",
            outside.file_name().unwrap().to_str().unwrap()
        );
        let archives = [
            (
                "parent",
                tgz(&sandbox, "parent", &[Entry::File(&escape, "x")]),
            ),
            (
                "absolute",
                tgz(&sandbox, "absolute", &[Entry::File("/tmp/mango-evil", "x")]),
            ),
            (
                "elsewhere",
                tgz(
                    &sandbox,
                    "elsewhere",
                    &[Entry::File("evil/core/setup.ts", "x")],
                ),
            ),
            (
                "symlink",
                tgz(
                    &sandbox,
                    "symlink",
                    &[Entry::Symlink("package/link", "/etc")],
                ),
            ),
            (
                "hardlink",
                tgz(
                    &sandbox,
                    "hardlink",
                    &[
                        Entry::File("package/a", "x"),
                        Entry::Hardlink("package/b", "package/a"),
                    ],
                ),
            ),
            (
                "through-symlink",
                tgz(
                    &sandbox,
                    "through",
                    &[
                        Entry::Symlink("package/dir", "../.."),
                        Entry::File("package/dir/pwned", "x"),
                    ],
                ),
            ),
        ];

        for (name, archive) in archives {
            let error = block_on(install_tools_tarball(&archive, &env)).unwrap_err();
            assert!(
                matches!(error, ToolsError::UnsafeEntry(_)),
                "{name}: {error}"
            );
        }

        assert!(!outside.exists());
        assert!(!Path::new("/tmp/mango-evil").exists());
        assert!(!sandbox.join("bun-argv").exists());
        assert_eq!(
            sandbox.read("home/.claude/skills/mango/SKILL.md"),
            "old skill"
        );
    }

    #[test]
    fn an_archive_without_setup_or_a_corrupt_one_is_refused() {
        let sandbox = Sandbox::new();
        sandbox.install_tools();
        sandbox.fake_bun("exit 0");
        let env = sandbox.env(sandbox.join("fakebin").to_str().unwrap());

        let without_setup = tgz(
            &sandbox,
            "bare",
            &[Entry::File("package/mango-ade/SKILL.md", "x")],
        );
        let error = block_on(install_tools_tarball(&without_setup, &env)).unwrap_err();
        assert!(matches!(error, ToolsError::Archive(_)), "{error}");

        let corrupt = sandbox.write("corrupt.tgz", "not an archive");
        let error = block_on(install_tools_tarball(&corrupt, &env)).unwrap_err();
        assert!(matches!(error, ToolsError::Archive(_)), "{error}");
        assert!(!sandbox.join("bun-argv").exists());
    }
}
