use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use mango_daemon::{Caller, EventSink, RestartSignal, Service};
use mango_host::tools_update::{
    MAX_TOOLS_BYTES, ScratchDir, TOOLS_ASSET, ToolsEnv, ToolsUpdate, install_tools_tarball,
};
use mango_protocol::update::{Update, UpdateRequest, UpdateResponse};
use serde::Deserialize;
use tokio::sync::Mutex;

const DEFAULT_API_BASE: &str = "https://api.github.com/repos/fernando-pineda/mango-ade";
#[cfg(debug_assertions)]
const UPDATE_API_BASE_ENV: &str = "MANGO_UPDATE_API_BASE";
const CHECKSUMS_ASSET_NAME: &str = "SHA256SUMS.txt";
const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");
const RESTART_DELAY: Duration = Duration::from_millis(80);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const READ_TIMEOUT: Duration = Duration::from_secs(30);
const INSTALL_TIMEOUT: Duration = Duration::from_secs(180);
const TOOLS_TIMEOUT: Duration = Duration::from_secs(150);
const REQUEST_BUDGET: Duration = Duration::from_secs(185);
const MAX_DOWNLOAD_BYTES: u64 = 256 * 1024 * 1024;
const MAX_METADATA_BYTES: u64 = 4 * 1024 * 1024;
const MAX_REDIRECTS: usize = 5;
const ALLOWED_GITHUB_HOSTS: &[&str] = &[
    "github.com",
    "api.github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
];

pub struct UpdateService {
    restart: RestartSignal,
    startup_exe: PathBuf,
    current_version: String,
    install_lock: Mutex<()>,
}

impl UpdateService {
    pub fn new(restart: RestartSignal, startup_exe: PathBuf) -> Self {
        Self {
            restart,
            startup_exe,
            current_version: CURRENT_VERSION.to_owned(),
            install_lock: Mutex::new(()),
        }
    }

    fn schedule_restart(&self) {
        let restart = self.restart.clone();
        tokio::spawn(async move {
            tokio::time::sleep(RESTART_DELAY).await;
            restart.request_exec();
        });
    }

    async fn install(&self, tag: String) -> UpdateResponse {
        if let Err(message) = validate_tag(&tag) {
            return UpdateResponse::Failed { message };
        }
        let to_version = strip_tag_prefix(&tag).to_owned();
        if to_version == self.current_version {
            return UpdateResponse::AlreadyCurrent {
                version: self.current_version.clone(),
            };
        }
        let Ok(_guard) = self.install_lock.try_lock() else {
            return UpdateResponse::Failed {
                message: "an update is already in progress".to_owned(),
            };
        };
        let started = Instant::now();
        match tokio::time::timeout(INSTALL_TIMEOUT, self.install_inner(&tag)).await {
            Ok(Ok(installed)) => {
                update_tools(&installed, tools_budget(started.elapsed())).await;
                self.schedule_restart();
                UpdateResponse::Restarting {
                    from_version: self.current_version.clone(),
                    to_version,
                }
            }
            Ok(Err(message)) => UpdateResponse::Failed { message },
            Err(_) => UpdateResponse::Failed {
                message: "update timed out while downloading or verifying the release".to_owned(),
            },
        }
    }

    async fn install_inner(&self, tag: &str) -> Result<Installed, String> {
        let target = self.target_exe()?;
        let asset_name = platform_daemon_asset()?;
        let custom_base = custom_api_base();
        let api_base = custom_base.as_deref().unwrap_or(DEFAULT_API_BASE);
        let client = http_client(custom_base.as_deref())?;
        let release = fetch_release(&client, api_base, tag).await?;
        let asset = release
            .assets
            .iter()
            .find(|asset| asset.name == asset_name)
            .ok_or_else(|| format!("release {tag} does not include {asset_name}"))?;
        allowed_download_url(&asset.browser_download_url, custom_base.as_deref())?;
        let sums = match release
            .assets
            .iter()
            .find(|candidate| candidate.name == CHECKSUMS_ASSET_NAME)
        {
            Some(sums_asset) => {
                allowed_download_url(&sums_asset.browser_download_url, custom_base.as_deref())?;
                Some(fetch_text(&client, &sums_asset.browser_download_url).await?)
            }
            None => None,
        };
        let expected = match sums.as_deref() {
            Some(sums_text) => find_checksum(Some(sums_text), None, asset_name),
            None => find_checksum(None, release.body.as_deref(), asset_name),
        }
        .ok_or_else(|| format!("release {tag} has no SHA-256 checksum for {asset_name}"))?;
        let parent = target
            .parent()
            .ok_or_else(|| format!("{} has no parent directory", target.display()))?;
        let mut staged = StagedFile::create(parent)?;
        let actual = download_and_hash(
            &client,
            &asset.browser_download_url,
            staged.writer(),
            MAX_DOWNLOAD_BYTES,
        )
        .await?;
        staged.close()?;
        if actual != expected {
            return Err(format!(
                "SHA-256 mismatch for {asset_name}: expected {expected}, got {actual}"
            ));
        }
        std::fs::set_permissions(&staged.path, std::fs::Permissions::from_mode(0o755)).map_err(
            |error| format!("cannot make {} executable: {error}", staged.path.display()),
        )?;
        verify_staged_version(&staged.path, strip_tag_prefix(tag)).await?;
        std::fs::rename(&staged.path, &target).map_err(|error| {
            format!(
                "cannot replace {} with {}: {error}",
                target.display(),
                staged.path.display()
            )
        })?;
        staged.keep = true;
        Ok(Installed {
            client,
            release,
            sums,
            custom_base,
            bin_dir: parent.to_owned(),
        })
    }

    fn target_exe(&self) -> Result<PathBuf, String> {
        let target = self.resolved_exe()?;
        #[cfg(target_os = "macos")]
        if in_app_bundle(&target) {
            return Err(format!(
                "{} belongs to Mango.app; update the macOS app to update the daemon",
                target.display()
            ));
        }
        let parent = target
            .parent()
            .ok_or_else(|| format!("{} has no parent directory", target.display()))?;
        let metadata = std::fs::metadata(parent)
            .map_err(|error| format!("cannot inspect {}: {error}", parent.display()))?;
        if !metadata.is_dir() {
            return Err(format!("{} is not a directory", parent.display()));
        }
        if metadata.permissions().mode() & 0o222 == 0 {
            return Err(format!("{} is not writable", parent.display()));
        }
        Ok(target)
    }

    async fn resolve_restart_exe(&self) -> Result<(PathBuf, String), String> {
        let exe = self.resolved_exe()?;
        let output = tokio::process::Command::new(&exe)
            .arg("--version")
            .output()
            .await
            .map_err(|error| format!("cannot run {} --version: {error}", exe.display()))?;
        if !output.status.success() {
            return Err(format!(
                "{} --version failed: {}",
                exe.display(),
                String::from_utf8_lossy(&output.stderr).trim()
            ));
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        let version = stdout
            .trim()
            .strip_prefix("mango ")
            .map(str::trim)
            .filter(|version| !version.is_empty())
            .ok_or_else(|| {
                format!(
                    "unexpected --version output from {}: {:?}",
                    exe.display(),
                    stdout.trim()
                )
            })?;
        Ok((exe, version.to_owned()))
    }

    fn resolved_exe(&self) -> Result<PathBuf, String> {
        let candidate = if self.startup_exe.is_file() {
            self.startup_exe.clone()
        } else {
            current_exe()?
        };
        let exe = candidate
            .canonicalize()
            .map_err(|error| format!("cannot resolve {}: {error}", candidate.display()))?;
        if !exe.is_file() {
            return Err(format!("{} is not a file", exe.display()));
        }
        Ok(exe)
    }
}

impl Service for UpdateService {
    type Family = Update;

    fn authorize(&self, caller: Caller, _request: &UpdateRequest) -> Result<(), String> {
        match caller {
            Caller::Owner => Ok(()),
            Caller::Session(_) | Caller::Bot(_) => {
                Err("only the owner may update or restart the daemon".to_owned())
            }
        }
    }

    async fn handle(&self, request: UpdateRequest, _events: EventSink<Update>) -> UpdateResponse {
        match request {
            UpdateRequest::Install { tag } => self.install(tag).await,
            UpdateRequest::RestartSelf => match self.resolve_restart_exe().await {
                Ok((_exe, to_version)) => {
                    self.schedule_restart();
                    UpdateResponse::Restarting {
                        from_version: self.current_version.clone(),
                        to_version,
                    }
                }
                Err(message) => UpdateResponse::Failed { message },
            },
        }
    }
}

pub fn validate_tag(tag: &str) -> Result<&str, String> {
    let invalid = || format!("invalid release tag: {tag:?}");
    let rest = tag.strip_prefix('v').ok_or_else(invalid)?;
    if rest.contains("..") {
        return Err(invalid());
    }
    let (core, prerelease) = match rest.split_once('-') {
        Some((core, prerelease)) => (core, Some(prerelease)),
        None => (rest, None),
    };
    if let Some(prerelease) = prerelease
        && (prerelease.is_empty()
            || prerelease.split('.').any(str::is_empty)
            || !prerelease
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'.' || byte == b'-'))
    {
        return Err(invalid());
    }
    let mut parts = core.split('.');
    let major = parts.next().ok_or_else(invalid)?;
    let minor = parts.next().ok_or_else(invalid)?;
    let patch = parts.next().ok_or_else(invalid)?;
    if parts.next().is_some() {
        return Err(invalid());
    }
    for part in [major, minor, patch] {
        if part.is_empty()
            || !part.bytes().all(|byte| byte.is_ascii_digit())
            || (part.len() > 1 && part.starts_with('0'))
        {
            return Err(invalid());
        }
    }
    Ok(tag)
}

pub fn strip_tag_prefix(tag: &str) -> &str {
    tag.strip_prefix('v').unwrap_or(tag)
}

pub fn parse_checksums(text: &str) -> HashMap<String, String> {
    let mut checksums = HashMap::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.starts_with('|') {
            let cells: Vec<&str> = trimmed
                .trim_matches('|')
                .split('|')
                .map(|cell| cell.trim().trim_matches('`').trim())
                .collect();
            if cells.len() >= 2 && is_sha256_hex(cells[1]) && !cells[0].is_empty() {
                checksums.insert(cells[0].to_owned(), cells[1].to_ascii_lowercase());
            }
            continue;
        }
        let mut fields = trimmed.split_whitespace();
        if let (Some(hash), Some(name)) = (fields.next(), fields.next())
            && is_sha256_hex(hash)
        {
            let name = name.strip_prefix('*').unwrap_or(name);
            if !name.is_empty() {
                checksums.insert(name.to_owned(), hash.to_ascii_lowercase());
            }
        }
    }
    checksums
}

pub fn find_checksum(
    sums_txt: Option<&str>,
    release_body: Option<&str>,
    asset_name: &str,
) -> Option<String> {
    if let Some(sums) = sums_txt
        && let Some(hash) = parse_checksums(sums).remove(asset_name)
    {
        return Some(hash);
    }
    if let Some(body) = release_body
        && let Some(hash) = parse_checksums(body).remove(asset_name)
    {
        return Some(hash);
    }
    None
}

pub fn platform_daemon_asset() -> Result<&'static str, String> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("linux", "x86_64") => Ok("mango-linux-x86_64"),
        ("macos", "aarch64") => Ok("mango-macos-aarch64"),
        (os, arch) => Err(format!("no daemon release asset for {os}-{arch}")),
    }
}

fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

#[derive(Deserialize)]
struct GitHubRelease {
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    assets: Vec<GitHubAsset>,
}

#[derive(Deserialize)]
struct GitHubAsset {
    name: String,
    browser_download_url: String,
}

struct Installed {
    client: reqwest::Client,
    release: GitHubRelease,
    sums: Option<String>,
    custom_base: Option<String>,
    bin_dir: PathBuf,
}

fn tools_budget(elapsed: Duration) -> Duration {
    REQUEST_BUDGET.saturating_sub(elapsed).min(TOOLS_TIMEOUT)
}

async fn update_tools(installed: &Installed, budget: Duration) {
    match tokio::time::timeout(budget, install_tools(installed)).await {
        Ok(Ok(update)) if !update.is_empty() => eprintln!("mango: updated {update}"),
        Ok(Ok(_)) => {}
        Ok(Err(error)) => {
            eprintln!("mango: mango-tools and the mango skill stay as they were: {error}")
        }
        Err(_) => eprintln!(
            "mango: mango-tools and the mango skill stay as they were: the update timed out"
        ),
    }
}

async fn install_tools(installed: &Installed) -> Result<ToolsUpdate, String> {
    let env =
        ToolsEnv::from_process(Some(&installed.bin_dir)).map_err(|error| error.to_string())?;
    if !env.wants_update() {
        return Ok(ToolsUpdate::default());
    }
    let asset = installed
        .release
        .assets
        .iter()
        .find(|asset| asset.name == TOOLS_ASSET)
        .ok_or_else(|| format!("the release does not include {TOOLS_ASSET}"))?;
    allowed_download_url(
        &asset.browser_download_url,
        installed.custom_base.as_deref(),
    )?;
    let expected = find_checksum(
        installed.sums.as_deref(),
        installed.release.body.as_deref(),
        TOOLS_ASSET,
    )
    .ok_or_else(|| format!("the release has no SHA-256 checksum for {TOOLS_ASSET}"))?;
    let scratch = ScratchDir::create().map_err(|error| error.to_string())?;
    let tgz = scratch.path().join(TOOLS_ASSET);
    let mut file =
        File::create_new(&tgz).map_err(|error| format!("cannot stage {TOOLS_ASSET}: {error}"))?;
    let actual = download_and_hash(
        &installed.client,
        &asset.browser_download_url,
        &mut file,
        MAX_TOOLS_BYTES,
    )
    .await?;
    if actual != expected {
        return Err(format!(
            "SHA-256 mismatch for {TOOLS_ASSET}: expected {expected}, got {actual}"
        ));
    }
    install_tools_tarball(&tgz, &env)
        .await
        .map_err(|error| error.to_string())
}

fn custom_api_base() -> Option<String> {
    #[cfg(debug_assertions)]
    {
        std::env::var(UPDATE_API_BASE_ENV).ok()
    }
    #[cfg(not(debug_assertions))]
    {
        None
    }
}

fn http_client(custom_api_base: Option<&str>) -> Result<reqwest::Client, String> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let custom_origin = match custom_api_base {
        Some(base) => Some(
            reqwest::Url::parse(base)
                .map_err(|error| format!("invalid update API base {base}: {error}"))?
                .origin(),
        ),
        None => None,
    };
    let policy = reqwest::redirect::Policy::custom(move |attempt| {
        if attempt.previous().len() >= MAX_REDIRECTS {
            return attempt.error("too many redirects");
        }
        let url = attempt.url();
        let allowed = match &custom_origin {
            Some(origin) => url.origin() == *origin,
            None => {
                url.scheme() == "https"
                    && url
                        .host_str()
                        .is_some_and(|host| ALLOWED_GITHUB_HOSTS.contains(&host))
            }
        };
        if allowed {
            attempt.follow()
        } else {
            let blocked = url.to_string();
            attempt.error(format!("redirect to untrusted URL: {blocked}"))
        }
    });
    reqwest::Client::builder()
        .user_agent(format!("mango-updater/{CURRENT_VERSION}"))
        .connect_timeout(CONNECT_TIMEOUT)
        .read_timeout(READ_TIMEOUT)
        .redirect(policy)
        .build()
        .map_err(|error| format!("cannot create the HTTP client: {error}"))
}

async fn fetch_release(
    client: &reqwest::Client,
    api_base: &str,
    tag: &str,
) -> Result<GitHubRelease, String> {
    let url = format!("{}/releases/tags/{tag}", api_base.trim_end_matches('/'));
    let response = client
        .get(&url)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .send()
        .await
        .map_err(|error| format!("cannot fetch release {tag}: {error}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "cannot fetch release {tag}: HTTP {}",
            response.status()
        ));
    }
    response
        .json()
        .await
        .map_err(|error| format!("cannot parse release {tag}: {error}"))
}

async fn fetch_text(client: &reqwest::Client, url: &str) -> Result<String, String> {
    let mut response = client
        .get(url)
        .send()
        .await
        .map_err(|error| format!("cannot download {url}: {error}"))?;
    if !response.status().is_success() {
        return Err(format!("cannot download {url}: HTTP {}", response.status()));
    }
    if response
        .content_length()
        .is_some_and(|len| len > MAX_METADATA_BYTES)
    {
        return Err(format!("{url} exceeds maximum metadata size"));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("cannot read {url}: {error}"))?
    {
        if (bytes.len() as u64).saturating_add(chunk.len() as u64) > MAX_METADATA_BYTES {
            return Err(format!("{url} exceeds maximum metadata size"));
        }
        bytes.extend_from_slice(&chunk);
    }
    String::from_utf8(bytes).map_err(|error| format!("invalid UTF-8 in {url}: {error}"))
}

async fn download_and_hash(
    client: &reqwest::Client,
    url: &str,
    file: &mut File,
    max_bytes: u64,
) -> Result<String, String> {
    let mut response = client
        .get(url)
        .send()
        .await
        .map_err(|error| format!("cannot download {url}: {error}"))?;
    if !response.status().is_success() {
        return Err(format!("cannot download {url}: HTTP {}", response.status()));
    }
    if response.content_length().is_some_and(|len| len > max_bytes) {
        return Err(format!("download from {url} exceeds maximum allowed size"));
    }
    let mut hasher = ring::digest::Context::new(&ring::digest::SHA256);
    let mut written: u64 = 0;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("cannot read {url}: {error}"))?
    {
        written = written.saturating_add(chunk.len() as u64);
        if written > max_bytes {
            return Err(format!("download from {url} exceeds maximum allowed size"));
        }
        file.write_all(&chunk)
            .map_err(|error| format!("cannot write the downloaded update: {error}"))?;
        hasher.update(&chunk);
    }
    Ok(hex_encode(hasher.finish().as_ref()))
}

async fn verify_staged_version(staged: &Path, expected_version: &str) -> Result<(), String> {
    let output = tokio::process::Command::new(staged)
        .arg("--version")
        .output()
        .await
        .map_err(|error| format!("cannot run {} --version: {error}", staged.display()))?;
    if !output.status.success() {
        return Err(format!(
            "{} --version failed: {}",
            staged.display(),
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    let expected = format!("mango {expected_version}");
    let actual = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    if actual != expected {
        return Err(format!(
            "{} reports {actual:?}, expected {expected:?}",
            staged.display()
        ));
    }
    Ok(())
}

fn allowed_download_url(url: &str, custom_api_base: Option<&str>) -> Result<(), String> {
    let parsed =
        reqwest::Url::parse(url).map_err(|error| format!("invalid download URL {url}: {error}"))?;
    if let Some(base) = custom_api_base {
        let base = reqwest::Url::parse(base)
            .map_err(|error| format!("invalid update API base {base}: {error}"))?;
        if parsed.origin() == base.origin() {
            return Ok(());
        }
        return Err(format!("refusing unexpected download URL: {url}"));
    }
    if parsed.scheme() != "https" {
        return Err(format!("refusing non-HTTPS download URL: {url}"));
    }
    let host = parsed.host_str().unwrap_or("");
    if ALLOWED_GITHUB_HOSTS.contains(&host) {
        return Ok(());
    }
    Err(format!("refusing untrusted download host: {host}"))
}

fn current_exe() -> Result<PathBuf, String> {
    let exe = std::env::current_exe()
        .map_err(|error| format!("cannot locate the running mango executable: {error}"))?;
    Ok(strip_deleted_suffix(exe))
}

pub(crate) fn current_exe_canonical() -> io::Result<PathBuf> {
    std::env::current_exe().map(|exe| {
        let exe = strip_deleted_suffix(exe);
        exe.canonicalize().unwrap_or(exe)
    })
}

fn strip_deleted_suffix(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    let Some(base) = text.strip_suffix(" (deleted)") else {
        return path;
    };
    let base = PathBuf::from(base);
    if base.exists() { base } else { path }
}

#[cfg(target_os = "macos")]
fn in_app_bundle(exe: &Path) -> bool {
    exe.ancestors().any(|ancestor| {
        ancestor
            .extension()
            .is_some_and(|extension| extension == "app")
    })
}

struct StagedFile {
    path: PathBuf,
    file: Option<File>,
    keep: bool,
}

impl StagedFile {
    fn create(parent: &Path) -> Result<Self, String> {
        for _ in 0..16 {
            let suffix = mango_daemon::random_hex::<8>()
                .map_err(|error| format!("cannot name the staged update: {error}"))?;
            let path = parent.join(format!(".mango-update-{}-{suffix}", std::process::id()));
            match OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(file) => {
                    return Ok(Self {
                        path,
                        file: Some(file),
                        keep: false,
                    });
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(error) => {
                    return Err(format!(
                        "cannot create the staged update in {}: {error}",
                        parent.display()
                    ));
                }
            }
        }
        Err(format!(
            "cannot create a unique staged update in {}",
            parent.display()
        ))
    }

    fn writer(&mut self) -> &mut File {
        self.file.as_mut().expect("staged update file is open")
    }

    fn close(&mut self) -> Result<(), String> {
        let Some(file) = self.file.take() else {
            return Ok(());
        };
        file.sync_all()
            .map_err(|error| format!("cannot flush {}: {error}", self.path.display()))
    }
}

impl Drop for StagedFile {
    fn drop(&mut self) {
        if !self.keep {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    hex_encode(ring::digest::digest(&ring::digest::SHA256, bytes).as_ref())
}

fn hex_encode(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut encoded = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        let _ = write!(&mut encoded, "{byte:02x}");
    }
    encoded
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use mango_protocol::bots::BotId;
    use mango_protocol::session::SessionId;

    use super::*;

    #[test]
    fn validates_release_tags() {
        for tag in [
            "v0.0.0",
            "v1.4.0",
            "v10.20.30",
            "v2.10.3-rc.1",
            "v1.0.0-alpha-1",
            "v1.0.0-0",
        ] {
            assert_eq!(validate_tag(tag), Ok(tag), "{tag}");
        }
        for tag in [
            "",
            "1.4.0",
            "v01.4.0",
            "v1.04.0",
            "v1.4.0.0",
            "v1.4",
            "v1.4.0-",
            "v1.4.0-..",
            "v1.4.0-alpha..1",
            "v1.4.0-alpha.",
            "v1.4.0/../evil",
            "v1.4.0?foo=bar",
            "v1.4.0#fragment",
            " v1.4.0",
            "v1.4.0 ",
            "https://evil.test/v1.4.0",
            "v1.4.0/evil",
            "v1.4.0-älpha",
        ] {
            assert!(validate_tag(tag).is_err(), "{tag}");
        }
        assert_eq!(strip_tag_prefix("v1.4.0"), "1.4.0");
        assert_eq!(strip_tag_prefix("1.4.0"), "1.4.0");
    }

    #[test]
    fn parses_sha256sums_and_release_tables() {
        let sha_a = "a".repeat(64);
        let sha_b = "B".repeat(64);
        let sums = format!(
            "{sha_a}  mango-linux-x86_64\n{sha_b} *mango-macos-aarch64\n{sha_a} mango-linux-x86_64\nnot-a-hash  ignored\n"
        );
        let parsed = parse_checksums(&sums);
        assert_eq!(parsed.get("mango-linux-x86_64"), Some(&sha_a));
        assert_eq!(parsed.get("mango-macos-aarch64"), Some(&"b".repeat(64)));
        assert!(!parsed.contains_key("ignored"));

        let body = format!(
            "## SHA-256 Checksums\n\n| Asset | SHA-256 |\n| --- | --- |\n| `mango-linux-x86_64` | `{sha_a}` |\n| mango-macos-aarch64 | {sha_b} |\n"
        );
        assert_eq!(
            find_checksum(None, Some(&body), "mango-linux-x86_64"),
            Some(sha_a.clone())
        );
        assert_eq!(
            find_checksum(None, Some(&body), "mango-macos-aarch64"),
            Some("b".repeat(64))
        );
        assert_eq!(
            find_checksum(Some(&sums), Some(&body), "mango-macos-aarch64"),
            Some("b".repeat(64))
        );
        assert_eq!(find_checksum(Some(&sums), None, "missing"), None);
        assert_eq!(find_checksum(None, None, "mango-linux-x86_64"), None);

        let malformed = format!("{}  mango-linux-x86_64\n", "a".repeat(63));
        assert!(parse_checksums(&malformed).is_empty());
        let non_hex = format!("{}  mango-linux-x86_64\n", "g".repeat(64));
        assert!(parse_checksums(&non_hex).is_empty());
    }

    #[test]
    fn the_tools_step_never_outlasts_the_clients_wait_for_the_install() {
        assert_eq!(tools_budget(Duration::from_secs(5)), TOOLS_TIMEOUT);
        assert_eq!(
            tools_budget(Duration::from_secs(100)),
            Duration::from_secs(85)
        );
        assert_eq!(tools_budget(INSTALL_TIMEOUT), Duration::from_secs(5));
        assert_eq!(tools_budget(Duration::from_secs(400)), Duration::ZERO);
    }

    #[test]
    fn only_the_owner_may_update_or_restart() {
        let service = UpdateService::new(RestartSignal::default(), PathBuf::from("/missing"));
        assert_eq!(
            service.authorize(Caller::Owner, &UpdateRequest::RestartSelf),
            Ok(())
        );
        assert_eq!(
            service.authorize(
                Caller::Session(SessionId(1)),
                &UpdateRequest::Install {
                    tag: "v1.4.0".to_owned()
                }
            ),
            Err("only the owner may update or restart the daemon".to_owned())
        );
        assert_eq!(
            service.authorize(Caller::Bot(BotId(2)), &UpdateRequest::RestartSelf),
            Err("only the owner may update or restart the daemon".to_owned())
        );
    }

    #[test]
    fn platform_asset_matches_the_release_workflow() {
        let asset = platform_daemon_asset();
        match (std::env::consts::OS, std::env::consts::ARCH) {
            ("linux", "x86_64") => assert_eq!(asset, Ok("mango-linux-x86_64")),
            ("macos", "aarch64") => assert_eq!(asset, Ok("mango-macos-aarch64")),
            (os, arch) => assert_eq!(
                asset,
                Err(format!("no daemon release asset for {os}-{arch}"))
            ),
        }
    }
}
