#[cfg(any(target_os = "macos", test))]
use std::collections::HashMap;
#[cfg(desktop)]
use std::path::{Path, PathBuf};
#[cfg(desktop)]
use std::sync::OnceLock;

#[cfg(any(target_os = "macos", test))]
use std::fs::File;
#[cfg(target_os = "macos")]
use std::fs::{self, DirBuilder};
#[cfg(target_os = "macos")]
use std::io;
#[cfg(any(target_os = "macos", test))]
use std::io::Write;
#[cfg(target_os = "macos")]
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
#[cfg(target_os = "macos")]
use std::os::unix::process::CommandExt;
#[cfg(target_os = "macos")]
use std::process::Command;
#[cfg(target_os = "macos")]
use std::process::Stdio;
#[cfg(target_os = "macos")]
use std::sync::atomic::{AtomicBool, Ordering};

#[cfg(any(target_os = "macos", test))]
use mango_host::tools_update::{
    CliSync, MAX_TOOLS_BYTES, ScratchDir, TOOLS_ASSET, ToolsEnv, ToolsUpdate, cli_version,
    install_tools_tarball, sync_cli_binary,
};
#[cfg(target_os = "macos")]
use ring::rand::{SecureRandom, SystemRandom};
#[cfg(any(target_os = "macos", test))]
use serde::Deserialize;
#[cfg(desktop)]
use serde::Serialize;
use tauri::AppHandle;
#[cfg(desktop)]
use tauri::Emitter;

#[cfg(target_os = "macos")]
use crate::local_daemon::is_app_translocated;

#[cfg(target_os = "macos")]
const DEFAULT_API_BASE: &str = "https://api.github.com/repos/fernando-pineda/mango-ade";
#[cfg(target_os = "macos")]
const APP_ASSET_NAME: &str = "Mango-macos-aarch64.app.zip";
#[cfg(target_os = "macos")]
const CHECKSUMS_ASSET_NAME: &str = "SHA256SUMS.txt";
#[cfg(target_os = "macos")]
const CONNECT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);
#[cfg(target_os = "macos")]
const READ_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);
#[cfg(target_os = "macos")]
const MAX_APP_DOWNLOAD_BYTES: u64 = 512 * 1024 * 1024;
#[cfg(target_os = "macos")]
const TOOLS_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(150);
#[cfg(target_os = "macos")]
const MAX_REDIRECTS: usize = 5;
#[cfg(any(target_os = "macos", test))]
const ALLOWED_GITHUB_HOSTS: &[&str] = &[
    "github.com",
    "api.github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
];

#[cfg(target_os = "macos")]
static INSTALL_IN_PROGRESS: AtomicBool = AtomicBool::new(false);
#[cfg(desktop)]
static BUNDLED_DAEMON_PATH: OnceLock<PathBuf> = OnceLock::new();

#[cfg(desktop)]
pub fn set_bundled_daemon_path(path: PathBuf) {
    let _ = BUNDLED_DAEMON_PATH.set(path);
}

#[cfg(desktop)]
pub fn bundled_daemon_path() -> Option<&'static Path> {
    BUNDLED_DAEMON_PATH.get().map(PathBuf::as_path)
}

#[cfg(desktop)]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateProgress {
    pub phase: &'static str,
    pub tag: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress_percent: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub downloaded_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Semver {
    major: u64,
    minor: u64,
    patch: u64,
    prerelease: Vec<String>,
}

pub fn validate_tag(tag: &str) -> Result<&str, String> {
    let trimmed = tag.trim();
    if trimmed != tag || trimmed.is_empty() {
        return Err("invalid release tag".to_owned());
    }
    let Some(rest) = trimmed.strip_prefix('v') else {
        return Err(format!("release tag must start with 'v': {tag}"));
    };
    if rest.contains(['/', '\\', '?', '#', ' ', '\t', '\r', '\n']) || rest.contains("..") {
        return Err(format!("invalid release tag: {tag}"));
    }
    parse_semver_core(rest).ok_or_else(|| format!("invalid semantic version tag: {tag}"))?;
    Ok(trimmed)
}

pub fn strip_tag_prefix(tag: &str) -> &str {
    tag.strip_prefix('v').unwrap_or(tag)
}

#[cfg(any(target_os = "macos", test))]
pub fn is_newer_version(candidate: &str, current: &str) -> bool {
    let Some(cand) = parse_semver(candidate) else {
        return false;
    };
    let Some(curr) = parse_semver(current) else {
        return false;
    };
    if cand.major != curr.major {
        return cand.major > curr.major;
    }
    if cand.minor != curr.minor {
        return cand.minor > curr.minor;
    }
    if cand.patch != curr.patch {
        return cand.patch > curr.patch;
    }
    compare_prerelease(&cand.prerelease, &curr.prerelease).is_gt()
}

#[cfg(any(target_os = "macos", test))]
fn parse_semver(raw: &str) -> Option<Semver> {
    let trimmed = raw.trim();
    let without_v = trimmed.strip_prefix('v').unwrap_or(trimmed);
    let without_build = without_v.split('+').next()?;
    parse_semver_core(without_build)
}

fn parse_semver_core(raw: &str) -> Option<Semver> {
    let (core, pre) = match raw.split_once('-') {
        Some((core, pre)) => (core, Some(pre)),
        None => (raw, None),
    };
    let mut parts = core.split('.');
    let major = parse_numeric_id(parts.next()?)?;
    let minor = parse_numeric_id(parts.next()?)?;
    let patch = parse_numeric_id(parts.next()?)?;
    if parts.next().is_some() {
        return None;
    }
    let prerelease = match pre {
        None => Vec::new(),
        Some(pre) => {
            if pre.is_empty() {
                return None;
            }
            let mut ids = Vec::new();
            for part in pre.split('.') {
                if part.is_empty() || !part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                {
                    return None;
                }
                ids.push(part.to_owned());
            }
            ids
        }
    };
    Some(Semver {
        major,
        minor,
        patch,
        prerelease,
    })
}

fn parse_numeric_id(part: &str) -> Option<u64> {
    if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if part.len() > 1 && part.starts_with('0') {
        return None;
    }
    part.parse().ok()
}

#[cfg(any(target_os = "macos", test))]
fn compare_prerelease(a: &[String], b: &[String]) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    match (a.is_empty(), b.is_empty()) {
        (true, true) => return Ordering::Equal,
        (true, false) => return Ordering::Greater,
        (false, true) => return Ordering::Less,
        (false, false) => {}
    }
    for (pa, pb) in a.iter().zip(b.iter()) {
        let na = parse_numeric_id(pa);
        let nb = parse_numeric_id(pb);
        let ord = match (na, nb) {
            (Some(x), Some(y)) => x.cmp(&y),
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (None, None) => pa.cmp(pb),
        };
        if ord != Ordering::Equal {
            return ord;
        }
    }
    a.len().cmp(&b.len())
}

#[cfg(any(target_os = "macos", test))]
pub fn parse_checksums(text: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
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
                map.insert(cells[0].to_owned(), cells[1].to_ascii_lowercase());
            }
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        if let (Some(hash), Some(name)) = (parts.next(), parts.next())
            && is_sha256_hex(hash)
        {
            let clean_name = name.trim_start_matches('*');
            if !clean_name.is_empty() {
                map.insert(clean_name.to_owned(), hash.to_ascii_lowercase());
            }
        }
    }
    map
}

#[cfg(any(target_os = "macos", test))]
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

#[cfg(any(target_os = "macos", test))]
fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

#[cfg(any(target_os = "macos", test))]
pub fn detect_app_bundle(exe: &Path) -> Result<PathBuf, String> {
    if exe
        .components()
        .any(|component| component.as_os_str() == "AppTranslocation")
    {
        return Err(
            "Mango is running from macOS AppTranslocation; move Mango.app to /Applications or ~/Applications and relaunch before updating."
                .to_owned(),
        );
    }
    let parent_macos = exe
        .parent()
        .filter(|dir| dir.file_name().is_some_and(|name| name == "MacOS"));
    let parent_contents = parent_macos
        .and_then(Path::parent)
        .filter(|dir| dir.file_name().is_some_and(|name| name == "Contents"));
    let bundle = parent_contents
        .and_then(Path::parent)
        .filter(|dir| dir.extension().is_some_and(|ext| ext == "app"));
    bundle.map(Path::to_owned).ok_or_else(|| {
        "In-app update requires running Mango from an installed Mango.app bundle.".to_owned()
    })
}

#[cfg(any(target_os = "macos", test))]
pub fn extract_plist_short_version(plist_xml: &str) -> Option<String> {
    let key_tag = "<key>CFBundleShortVersionString</key>";
    let after_key = plist_xml.split_once(key_tag)?.1;
    let after_open = after_key.split_once("<string>")?.1;
    let value = after_open.split_once("</string>")?.0.trim();
    (!value.is_empty()).then(|| value.to_owned())
}

#[cfg(any(target_os = "macos", test))]
pub fn verify_bundle_version(bundle: &Path, expected_tag: &str) -> Result<String, String> {
    let plist_path = bundle.join("Contents").join("Info.plist");
    let expected = strip_tag_prefix(expected_tag);
    if let Ok(content) = std::fs::read_to_string(&plist_path)
        && let Some(found) = extract_plist_short_version(&content)
    {
        if found == expected {
            return Ok(found);
        }
        return Err(format!(
            "Downloaded Mango.app version {found} does not match expected version {expected}."
        ));
    }
    #[cfg(target_os = "macos")]
    {
        let output = Command::new("/usr/libexec/PlistBuddy")
            .args(["-c", "Print :CFBundleShortVersionString"])
            .arg(&plist_path)
            .output()
            .map_err(|error| format!("Cannot read Info.plist version: {error}"))?;
        if !output.status.success() {
            return Err("Downloaded Mango.app is missing CFBundleShortVersionString.".to_owned());
        }
        let found = String::from_utf8_lossy(&output.stdout).trim().to_owned();
        if found == expected {
            return Ok(found);
        }
        Err(format!(
            "Downloaded Mango.app version {found} does not match expected version {expected}."
        ))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err(format!(
            "Cannot read CFBundleShortVersionString from {}.",
            plist_path.display()
        ))
    }
}

#[cfg(test)]
pub fn swap_bundles(target_app: &Path, staged_app: &Path, backup_app: &Path) -> Result<(), String> {
    if !staged_app.exists() {
        return Err(format!(
            "Staged bundle does not exist: {}",
            staged_app.display()
        ));
    }
    if backup_app.exists() {
        let _ = std::fs::remove_dir_all(backup_app);
    }
    std::fs::rename(target_app, backup_app).map_err(|error| {
        format!(
            "Cannot move existing {} aside: {error}",
            target_app.display()
        )
    })?;
    if let Err(error) = std::fs::rename(staged_app, target_app) {
        let _ = std::fs::rename(backup_app, target_app);
        return Err(format!(
            "Cannot install new {} (restored previous bundle): {error}",
            target_app.display()
        ));
    }
    let _ = std::fs::remove_dir_all(backup_app);
    Ok(())
}

#[cfg(any(target_os = "macos", test))]
pub async fn check_bundled_daemon_matches_app(bundled: &Path, app_version: &str) -> bool {
    let Ok(output) = tokio::process::Command::new(bundled)
        .arg("--version")
        .output()
        .await
    else {
        return false;
    };
    if !output.status.success() {
        return false;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    stdout.trim() == format!("mango {app_version}")
}

#[cfg(any(target_os = "macos", test))]
#[derive(Deserialize)]
struct GitHubRelease {
    body: Option<String>,
    assets: Vec<GitHubAsset>,
}

#[cfg(any(target_os = "macos", test))]
#[derive(Deserialize)]
struct GitHubAsset {
    name: String,
    browser_download_url: String,
}

#[cfg(any(target_os = "macos", test))]
fn allowed_download_url(url: &str, custom_api_base: Option<&str>) -> Result<(), String> {
    if let Some(base) = custom_api_base {
        let parsed_base = reqwest::Url::parse(base)
            .map_err(|error| format!("invalid update API base: {error}"))?;
        let parsed_url = reqwest::Url::parse(url)
            .map_err(|error| format!("invalid asset download URL: {error}"))?;
        if parsed_base.origin() == parsed_url.origin() {
            return Ok(());
        }
        return Err(format!("refusing unexpected download URL: {url}"));
    }
    let parsed =
        reqwest::Url::parse(url).map_err(|error| format!("invalid asset download URL: {error}"))?;
    if parsed.scheme() != "https" {
        return Err(format!("refusing non-HTTPS download URL: {url}"));
    }
    let host = parsed.host_str().unwrap_or("");
    if ALLOWED_GITHUB_HOSTS.contains(&host) {
        return Ok(());
    }
    Err(format!("refusing untrusted download host: {host}"))
}

#[cfg(desktop)]
fn emit_progress(app: &AppHandle, progress: AppUpdateProgress) {
    if let Err(error) = app.emit("app-update-progress", &progress) {
        eprintln!("app-update-progress not delivered: {error}");
    }
}

#[cfg(target_os = "macos")]
struct ResetFlag;

#[cfg(target_os = "macos")]
impl Drop for ResetFlag {
    fn drop(&mut self) {
        INSTALL_IN_PROGRESS.store(false, Ordering::SeqCst);
    }
}

#[cfg(target_os = "macos")]
struct CleanupDir(Option<PathBuf>);

#[cfg(target_os = "macos")]
impl Drop for CleanupDir {
    fn drop(&mut self) {
        if let Some(path) = self.0.take() {
            let _ = fs::remove_dir_all(path);
        }
    }
}

#[cfg(target_os = "macos")]
fn make_staging_dir(parent: &Path) -> Result<PathBuf, String> {
    let mut nonce = [0u8; 16];
    SystemRandom::new()
        .fill(&mut nonce)
        .map_err(|_| "Cannot generate random staging directory name.".to_owned())?;
    let pid = std::process::id();
    let suffix = hex_encode(&nonce);
    let dir = parent.join(format!(".mango-app-update-{pid}-{suffix}"));
    DirBuilder::new().mode(0o700).create(&dir).map_err(|error| {
        if error.kind() == io::ErrorKind::PermissionDenied {
            format!(
                "Cannot write to {}; move Mango.app to a writable Applications folder or update permissions.",
                parent.display()
            )
        } else {
            format!(
                "Cannot create update staging directory in {}: {error}",
                parent.display()
            )
        }
    })?;
    Ok(dir)
}

#[cfg(any(target_os = "macos", test))]
fn hex_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

#[cfg(any(target_os = "macos", test))]
async fn download_and_hash(
    client: &reqwest::Client,
    url: &str,
    dest: &Path,
    max_bytes: u64,
    mut progress: impl FnMut(u64, Option<u64>),
) -> Result<String, String> {
    let mut response = client
        .get(url)
        .send()
        .await
        .map_err(|error| format!("Cannot download {url}: {error}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "Download failed with HTTP {}",
            response.status().as_u16()
        ));
    }
    let total = response.content_length();
    if total.is_some_and(|len| len > max_bytes) {
        return Err(format!(
            "Download of {url} exceeds the maximum allowed size."
        ));
    }
    let mut file =
        File::create(dest).map_err(|error| format!("Cannot create {}: {error}", dest.display()))?;
    let mut hasher = ring::digest::Context::new(&ring::digest::SHA256);
    let mut downloaded: u64 = 0;

    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("Download interrupted: {error}"))?
    {
        downloaded = downloaded.saturating_add(chunk.len() as u64);
        if downloaded > max_bytes {
            return Err(format!(
                "Download of {url} exceeds the maximum allowed size."
            ));
        }
        file.write_all(&chunk)
            .map_err(|error| format!("Cannot write {}: {error}", dest.display()))?;
        hasher.update(&chunk);
        progress(downloaded, total);
    }
    file.sync_all()
        .map_err(|error| format!("Cannot flush {}: {error}", dest.display()))?;
    Ok(hex_encode(hasher.finish().as_ref()))
}

#[cfg(any(target_os = "macos", test))]
fn tools_download(
    release: &GitHubRelease,
    sums: Option<&str>,
    custom_base: Option<&str>,
) -> Result<(String, String), String> {
    let asset = release
        .assets
        .iter()
        .find(|entry| entry.name == TOOLS_ASSET)
        .ok_or_else(|| format!("The release does not include {TOOLS_ASSET}."))?;
    allowed_download_url(&asset.browser_download_url, custom_base)?;
    let expected = find_checksum(sums, release.body.as_deref(), TOOLS_ASSET)
        .ok_or_else(|| format!("The release has no SHA-256 checksum for {TOOLS_ASSET}."))?;
    Ok((asset.browser_download_url.clone(), expected))
}

#[cfg(any(target_os = "macos", test))]
async fn install_release_tools(
    client: &reqwest::Client,
    release: &GitHubRelease,
    sums: Option<&str>,
    custom_base: Option<&str>,
    env: &ToolsEnv,
) -> Result<ToolsUpdate, String> {
    if !env.wants_update() {
        return Ok(ToolsUpdate::default());
    }
    let (url, expected) = tools_download(release, sums, custom_base)?;
    let scratch = ScratchDir::create().map_err(|error| error.to_string())?;
    let tgz = scratch.path().join(TOOLS_ASSET);
    let actual = download_and_hash(client, &url, &tgz, MAX_TOOLS_BYTES, |_, _| {}).await?;
    if actual != expected {
        return Err(format!(
            "SHA-256 checksum mismatch for {TOOLS_ASSET} (expected {expected}, got {actual})."
        ));
    }
    install_tools_tarball(&tgz, env)
        .await
        .map_err(|error| error.to_string())
}

#[cfg(any(target_os = "macos", test))]
fn sync_installed_cli(source: &Path, env: &ToolsEnv) -> Result<Option<CliSync>, String> {
    if !env.cli_installed() {
        return Ok(None);
    }
    sync_cli_binary(source, env.bin_dir())
        .map(Some)
        .map_err(|error| error.to_string())
}

#[cfg(any(target_os = "macos", test))]
async fn sync_stale_cli(
    bundled: &Path,
    app_version: &str,
    env: &ToolsEnv,
) -> Result<Option<CliSync>, String> {
    if !env.cli_installed() || !check_bundled_daemon_matches_app(bundled, app_version).await {
        return Ok(None);
    }
    let Some(installed) = cli_version(&env.cli_path()).await else {
        return Ok(None);
    };
    if !is_newer_version(app_version, &installed) {
        return Ok(None);
    }
    sync_installed_cli(bundled, env)
}

#[cfg(target_os = "macos")]
fn log_cli_sync(env: &ToolsEnv, synced: Result<Option<CliSync>, String>) {
    let cli = env.cli_path();
    match synced {
        Ok(Some(CliSync::Installed)) => eprintln!("mango: updated {}", cli.display()),
        Ok(Some(CliSync::Foreign(target))) => eprintln!(
            "mango: left {} alone because it points at {}",
            cli.display(),
            target.display()
        ),
        Ok(Some(CliSync::Current) | None) => {}
        Err(error) => eprintln!("mango: cannot update {}: {error}", cli.display()),
    }
}

#[cfg(target_os = "macos")]
async fn update_cli_and_tools(
    client: &reqwest::Client,
    release: &GitHubRelease,
    sums: Option<&str>,
    custom_base: Option<&str>,
    staged_app: &Path,
) {
    let env = match ToolsEnv::from_process(None) {
        Ok(env) => env,
        Err(error) => {
            eprintln!("mango: cannot update the mango command and mango-tools: {error}");
            return;
        }
    };
    log_cli_sync(
        &env,
        sync_installed_cli(&staged_app.join("Contents/MacOS/mango"), &env),
    );
    match tokio::time::timeout(
        TOOLS_TIMEOUT,
        install_release_tools(client, release, sums, custom_base, &env),
    )
    .await
    {
        Ok(Ok(update)) if !update.is_empty() => eprintln!("mango: updated {update}"),
        Ok(Ok(_)) => {}
        Ok(Err(error)) => {
            eprintln!("mango: mango-tools and the mango skill stay as they were: {error}");
        }
        Err(_) => {
            eprintln!(
                "mango: mango-tools and the mango skill stay as they were: the update timed out"
            );
        }
    }
}

#[cfg(target_os = "macos")]
pub async fn sync_cli_on_launch(bundled: PathBuf) {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    if detect_app_bundle(&exe).is_err() {
        return;
    }
    let env = match ToolsEnv::from_process(None) {
        Ok(env) => env,
        Err(error) => {
            eprintln!("mango: cannot update the mango command: {error}");
            return;
        }
    };
    let synced = sync_stale_cli(&bundled, env!("CARGO_PKG_VERSION"), &env).await;
    log_cli_sync(&env, synced);
}

#[cfg(any(target_os = "macos", test))]
pub fn build_swap_script() -> &'static str {
    r#"#!/bin/sh
set -u
PID="$1"
TARGET="$2"
STAGED="$3"
STAGING_DIR="$4"
BACKUP="${TARGET}.prev.${PID}"

i=0
while kill -0 "$PID" 2>/dev/null; do
  i=$((i + 1))
  if [ "$i" -ge 100 ]; then
    rm -rf "$STAGING_DIR"
    exit 1
  fi
  sleep 0.1
done

rm -rf "$BACKUP"
if mv "$TARGET" "$BACKUP"; then
  if mv "$STAGED" "$TARGET"; then
    rm -rf "$BACKUP"
  else
    mv "$BACKUP" "$TARGET" || true
  fi
fi
rm -rf "$STAGING_DIR"
open -n "$TARGET" || open "$TARGET" || true
"#
}

#[cfg(target_os = "macos")]
fn spawn_swap_helper(
    target_app: &Path,
    staged_app: &Path,
    staging_dir: &Path,
) -> Result<(), String> {
    let script_path = staging_dir.join("swap-and-relaunch.sh");
    fs::write(&script_path, build_swap_script())
        .map_err(|error| format!("Cannot write relaunch helper: {error}"))?;
    fs::set_permissions(&script_path, fs::Permissions::from_mode(0o700))
        .map_err(|error| format!("Cannot mark relaunch helper executable: {error}"))?;
    let pid = std::process::id().to_string();
    Command::new("/bin/sh")
        .arg(&script_path)
        .arg(&pid)
        .arg(target_app)
        .arg(staged_app)
        .arg(staging_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .map_err(|error| format!("Cannot launch update helper: {error}"))?;
    Ok(())
}

#[cfg(target_os = "macos")]
pub async fn install_app_update(app: AppHandle, tag: String) -> Result<(), String> {
    let valid_tag = validate_tag(&tag)?.to_owned();
    if INSTALL_IN_PROGRESS
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("An app update is already in progress.".to_owned());
    }
    let _guard = ResetFlag;

    let result = install_app_update_inner(&app, &valid_tag).await;
    if let Err(ref message) = result {
        emit_progress(
            &app,
            AppUpdateProgress {
                phase: "error",
                tag: valid_tag,
                progress_percent: None,
                downloaded_bytes: None,
                total_bytes: None,
                message: Some(message.clone()),
            },
        );
    }
    result
}

#[cfg(target_os = "macos")]
async fn install_app_update_inner(app: &AppHandle, tag: &str) -> Result<(), String> {
    let exe = std::env::current_exe()
        .map_err(|error| format!("Cannot locate running Mango executable: {error}"))?;
    if is_app_translocated(&exe) {
        return Err(
            "Mango is running from macOS AppTranslocation; move Mango.app to /Applications or ~/Applications and relaunch before updating."
                .to_owned(),
        );
    }
    let target_app = detect_app_bundle(&exe)?;
    let parent_dir = target_app
        .parent()
        .ok_or_else(|| "Cannot determine parent directory of Mango.app.".to_owned())?;

    emit_progress(
        app,
        AppUpdateProgress {
            phase: "downloading",
            tag: tag.to_owned(),
            progress_percent: Some(0),
            downloaded_bytes: Some(0),
            total_bytes: None,
            message: None,
        },
    );

    let _ = rustls::crypto::ring::default_provider().install_default();
    #[cfg(debug_assertions)]
    let custom_base = std::env::var("MANGO_UPDATE_API_BASE").ok();
    #[cfg(not(debug_assertions))]
    let custom_base: Option<String> = None;
    let custom_origin = match custom_base.as_deref() {
        Some(base) => Some(
            reqwest::Url::parse(base)
                .map_err(|error| format!("invalid update API base: {error}"))?
                .origin(),
        ),
        None => None,
    };
    let redirect_policy = reqwest::redirect::Policy::custom(move |attempt| {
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
    let client = reqwest::Client::builder()
        .user_agent(format!("mango-desktop/{}", env!("CARGO_PKG_VERSION")))
        .connect_timeout(CONNECT_TIMEOUT)
        .read_timeout(READ_TIMEOUT)
        .redirect(redirect_policy)
        .build()
        .map_err(|error| format!("Cannot initialize HTTP client: {error}"))?;

    let api_base = custom_base
        .as_deref()
        .unwrap_or(DEFAULT_API_BASE)
        .trim_end_matches('/');
    let release_url = format!("{api_base}/releases/tags/{tag}");

    let response = client
        .get(&release_url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|error| format!("Cannot fetch release metadata: {error}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "GitHub returned HTTP {} for release {tag}.",
            response.status().as_u16()
        ));
    }
    let release: GitHubRelease = response
        .json()
        .await
        .map_err(|error| format!("Cannot parse release metadata: {error}"))?;

    let asset = release
        .assets
        .iter()
        .find(|entry| entry.name == APP_ASSET_NAME)
        .ok_or_else(|| format!("Release {tag} does not include {APP_ASSET_NAME}."))?;
    allowed_download_url(&asset.browser_download_url, custom_base.as_deref())?;

    let sums_text = if let Some(sums_asset) = release
        .assets
        .iter()
        .find(|entry| entry.name == CHECKSUMS_ASSET_NAME)
    {
        allowed_download_url(&sums_asset.browser_download_url, custom_base.as_deref())?;
        let resp = client
            .get(&sums_asset.browser_download_url)
            .send()
            .await
            .map_err(|error| format!("Cannot download {CHECKSUMS_ASSET_NAME}: {error}"))?;
        if !resp.status().is_success() {
            return Err(format!(
                "Cannot download {CHECKSUMS_ASSET_NAME}: HTTP {}.",
                resp.status().as_u16()
            ));
        }
        Some(
            resp.text()
                .await
                .map_err(|error| format!("Cannot read {CHECKSUMS_ASSET_NAME}: {error}"))?,
        )
    } else {
        None
    };

    let expected_sha = match sums_text.as_deref() {
        Some(sums) => find_checksum(Some(sums), None, APP_ASSET_NAME),
        None => find_checksum(None, release.body.as_deref(), APP_ASSET_NAME),
    }
    .ok_or_else(|| format!("Release {tag} is missing a SHA-256 checksum for {APP_ASSET_NAME}."))?;

    let staging_dir = make_staging_dir(parent_dir)?;
    let mut cleanup = CleanupDir(Some(staging_dir.clone()));
    let zip_path = staging_dir.join(APP_ASSET_NAME);

    let mut last_percent: Option<u8> = None;
    let actual_sha = download_and_hash(
        &client,
        &asset.browser_download_url,
        &zip_path,
        MAX_APP_DOWNLOAD_BYTES,
        |downloaded, total| {
            let percent = total.and_then(|len| {
                if len == 0 {
                    None
                } else {
                    Some(((downloaded.saturating_mul(100)) / len).min(100) as u8)
                }
            });
            if percent != last_percent || last_percent.is_none() {
                last_percent = percent;
                emit_progress(
                    app,
                    AppUpdateProgress {
                        phase: "downloading",
                        tag: tag.to_owned(),
                        progress_percent: percent,
                        downloaded_bytes: Some(downloaded),
                        total_bytes: total,
                        message: None,
                    },
                );
            }
        },
    )
    .await?;

    emit_progress(
        app,
        AppUpdateProgress {
            phase: "verifying",
            tag: tag.to_owned(),
            progress_percent: Some(100),
            downloaded_bytes: None,
            total_bytes: None,
            message: None,
        },
    );

    if actual_sha != expected_sha {
        return Err(format!(
            "SHA-256 checksum mismatch for {APP_ASSET_NAME} (expected {expected_sha}, got {actual_sha})."
        ));
    }

    let extract_dir = staging_dir.join("extracted");
    fs::create_dir(&extract_dir)
        .map_err(|error| format!("Cannot create extraction directory: {error}"))?;

    let unzip = tokio::process::Command::new("/usr/bin/ditto")
        .args(["-xk"])
        .arg(&zip_path)
        .arg(&extract_dir)
        .output()
        .await
        .map_err(|error| format!("Cannot run ditto to unpack update: {error}"))?;
    if !unzip.status.success() {
        return Err(format!(
            "Failed to unpack {APP_ASSET_NAME}: {}",
            String::from_utf8_lossy(&unzip.stderr).trim()
        ));
    }

    let staged_app = extract_dir.join("Mango.app");
    if !staged_app.is_dir() {
        return Err("Update archive did not contain Mango.app.".to_owned());
    }

    verify_bundle_version(&staged_app, tag)?;

    let codesign = tokio::process::Command::new("/usr/bin/codesign")
        .args(["--verify", "--deep", "--strict"])
        .arg(&staged_app)
        .output()
        .await
        .map_err(|error| format!("Cannot run codesign verification: {error}"))?;
    if !codesign.status.success() {
        return Err(format!(
            "Downloaded Mango.app failed code signature verification: {}",
            String::from_utf8_lossy(&codesign.stderr).trim()
        ));
    }

    let _ = tokio::process::Command::new("/usr/bin/xattr")
        .args(["-dr", "com.apple.quarantine"])
        .arg(&staged_app)
        .output()
        .await;

    emit_progress(
        app,
        AppUpdateProgress {
            phase: "installing",
            tag: tag.to_owned(),
            progress_percent: None,
            downloaded_bytes: None,
            total_bytes: None,
            message: None,
        },
    );

    update_cli_and_tools(
        &client,
        &release,
        sums_text.as_deref(),
        custom_base.as_deref(),
        &staged_app,
    )
    .await;

    spawn_swap_helper(&target_app, &staged_app, &staging_dir)?;
    cleanup.0 = None;

    emit_progress(
        app,
        AppUpdateProgress {
            phase: "relaunching",
            tag: tag.to_owned(),
            progress_percent: None,
            downloaded_bytes: None,
            total_bytes: None,
            message: None,
        },
    );

    let app_handle = app.clone();
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(120)).await;
        app_handle.exit(0);
    });

    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub async fn install_app_update(app: AppHandle, tag: String) -> Result<(), String> {
    let valid_tag = validate_tag(&tag)?.to_owned();
    let message = if cfg!(target_os = "ios") {
        "iOS app updates are installed through TestFlight or the App Store.".to_owned()
    } else if cfg!(target_os = "android") {
        "Android app updates are installed from a new Mango APK.".to_owned()
    } else {
        "In-app bundle update is only supported in the macOS Mango.app build.".to_owned()
    };
    #[cfg(desktop)]
    emit_progress(
        &app,
        AppUpdateProgress {
            phase: "error",
            tag: valid_tag,
            progress_percent: None,
            downloaded_bytes: None,
            total_bytes: None,
            message: Some(message.clone()),
        },
    );
    #[cfg(mobile)]
    let _ = (app, valid_tag);
    Err(message)
}

#[cfg(test)]
mod tests {
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};

    use std::ffi::OsString;
    use std::io::{Read, Write};
    use std::os::unix::fs::PermissionsExt;
    use std::process::Command;
    use std::sync::{Mutex, MutexGuard, PoisonError};

    use mango_host::tools_update::{CliSync, ToolsEnv, ToolsUpdate};

    use super::{
        GitHubAsset, GitHubRelease, allowed_download_url, build_swap_script, detect_app_bundle,
        download_and_hash, extract_plist_short_version, find_checksum, install_release_tools,
        is_newer_version, parse_checksums, swap_bundles, sync_installed_cli, sync_stale_cli,
        tools_download, validate_tag, verify_bundle_version,
    };

    static SPAWNS: Mutex<()> = Mutex::new(());

    struct TempDir(PathBuf, #[allow(dead_code)] MutexGuard<'static, ()>);

    impl TempDir {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let spawns = SPAWNS.lock().unwrap_or_else(PoisonError::into_inner);
            let path = std::env::temp_dir().join(format!(
                "mango-app-update-test-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::SeqCst)
            ));
            std::fs::create_dir_all(&path).unwrap();
            Self(path, spawns)
        }

        fn write(&self, relative: &str, contents: &str) -> PathBuf {
            let path = self.0.join(relative);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, contents).unwrap();
            path
        }

        fn executable(&self, relative: &str, script: &str) -> PathBuf {
            let path = self.write(relative, script);
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            path
        }

        fn env(&self) -> ToolsEnv {
            ToolsEnv::new(
                self.0.join("home"),
                self.0.join("home/.config"),
                None,
                OsString::from(format!(
                    "{}:/usr/bin:/bin",
                    self.0.join("fakebin").display()
                )),
            )
        }

        fn install_tools_and_skill(&self) -> PathBuf {
            self.write(
                "home/.config/mango-tools/tools.json",
                r#"{"mango-mem":"on"}"#,
            );
            self.write("home/.claude/skills/mango/SKILL.md", "old skill")
        }

        fn fake_bun(&self, outcome: &str) {
            self.executable(
                "fakebin/bun",
                &format!(
                    "#!/bin/sh\necho \"$1\" >> {log}\n{outcome}\n",
                    log = self.0.join("bun.log").display()
                ),
            );
        }

        fn bun_runs(&self) -> String {
            std::fs::read_to_string(self.0.join("bun.log")).unwrap_or_default()
        }

        fn tools_archive(&self, skill: &str) -> Vec<u8> {
            self.write("stage/package/core/setup.ts", "setup");
            self.write("stage/package/mango-ade/SKILL.md", skill);
            let tgz = self.0.join("built.tgz");
            let packed = Command::new("tar")
                .arg("-czf")
                .arg(&tgz)
                .arg("-C")
                .arg(self.0.join("stage"))
                .arg("package")
                .status()
                .unwrap();
            assert!(packed.success());
            std::fs::read(tgz).unwrap()
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn validates_semver_tags_and_rejects_malicious_inputs() {
        assert_eq!(validate_tag("v1.4.0"), Ok("v1.4.0"));
        assert_eq!(validate_tag("v0.0.1"), Ok("v0.0.1"));
        assert_eq!(validate_tag("v2.10.3-rc.1"), Ok("v2.10.3-rc.1"));

        assert!(validate_tag("1.4.0").is_err());
        assert!(validate_tag("v01.4.0").is_err());
        assert!(validate_tag("v1.4").is_err());
        assert!(validate_tag("v1.4.0/../evil").is_err());
        assert!(validate_tag("v1.4.0?foo=bar").is_err());
        assert!(validate_tag("https://evil.test/v1.4.0").is_err());
        assert!(validate_tag(" v1.4.0 ").is_err());
    }

    #[test]
    fn validates_download_hosts_strictly() {
        assert!(
            allowed_download_url(
                "https://github.com/fernando-pineda/mango-ade/releases/download/v1.5.0/Mango-macos-aarch64.app.zip",
                None
            )
            .is_ok()
        );
        assert!(
            allowed_download_url(
                "https://release-assets.githubusercontent.com/something",
                None
            )
            .is_ok()
        );
        assert!(allowed_download_url("http://github.com/file.zip", None).is_err());
        assert!(allowed_download_url("https://evil.example.com/file.zip", None).is_err());
        assert!(
            allowed_download_url(
                "http://127.0.0.1:8080/asset.zip",
                Some("http://127.0.0.1:8080/repos/x/y")
            )
            .is_ok()
        );
        assert!(
            allowed_download_url(
                "http://127.0.0.1:9999/asset.zip",
                Some("http://127.0.0.1:8080/repos/x/y")
            )
            .is_err()
        );
    }

    #[test]
    fn swap_script_never_kills_holders_and_restores_on_failure() {
        let script = build_swap_script();
        assert!(script.contains("mv \"$TARGET\" \"$BACKUP\""));
        assert!(script.contains("mv \"$BACKUP\" \"$TARGET\""));
        assert!(script.contains("open -n \"$TARGET\""));
        assert!(!script.contains("pkill"));
        assert!(!script.contains("killall"));
    }

    #[test]
    fn compares_versions_accurately() {
        assert!(is_newer_version("v1.5.0", "1.4.0"));
        assert!(is_newer_version("1.5.0", "1.4.0"));
        assert!(is_newer_version("1.4.0", "1.4.0-rc.1"));
        assert!(!is_newer_version("v1.4.0", "1.4.0"));
        assert!(!is_newer_version("v1.3.9", "1.4.0"));
    }

    #[test]
    fn parses_sha256sums_and_markdown_tables() {
        let sha_a = "a".repeat(64);
        let sha_b = "B".repeat(64);
        let sums = format!("{sha_a}  mango-linux-x86_64\n{sha_b} *Mango-macos-aarch64.app.zip\n");
        let parsed = parse_checksums(&sums);
        assert_eq!(parsed.get("mango-linux-x86_64"), Some(&sha_a));
        assert_eq!(
            parsed.get("Mango-macos-aarch64.app.zip"),
            Some(&"b".repeat(64))
        );

        let body = format!(
            "## SHA-256 Checksums\n\n| Asset | SHA-256 |\n| --- | --- |\n| `Mango-macos-aarch64.app.zip` | `{sha_a}` |\n"
        );
        assert_eq!(
            find_checksum(None, Some(&body), "Mango-macos-aarch64.app.zip"),
            Some(sha_a.clone())
        );
        assert_eq!(
            find_checksum(Some(&sums), Some(&body), "Mango-macos-aarch64.app.zip"),
            Some("b".repeat(64))
        );
        assert_eq!(find_checksum(None, Some(&body), "missing-asset"), None);
    }

    #[test]
    fn detects_app_bundle_and_refuses_non_bundle_or_translocated_paths() {
        let bundle = detect_app_bundle(Path::new(
            "/Applications/Mango.app/Contents/MacOS/mango-desktop",
        ))
        .unwrap();
        assert_eq!(bundle, PathBuf::from("/Applications/Mango.app"));

        let user_bundle = detect_app_bundle(Path::new(
            "/Users/fernando/Applications/Mango.app/Contents/MacOS/mango-desktop",
        ))
        .unwrap();
        assert_eq!(
            user_bundle,
            PathBuf::from("/Users/fernando/Applications/Mango.app")
        );

        assert!(
            detect_app_bundle(Path::new(
                "/private/var/folders/xx/yy/T/AppTranslocation/1234/d/Mango.app/Contents/MacOS/mango-desktop"
            ))
            .is_err()
        );
        assert!(detect_app_bundle(Path::new("/home/fernando/target/debug/mango-desktop")).is_err());
    }

    #[test]
    fn verifies_info_plist_short_version() {
        let dir = TempDir::new();
        let app = dir.0.join("Mango.app");
        let contents = app.join("Contents");
        std::fs::create_dir_all(&contents).unwrap();
        let plist = r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
    <key>CFBundleName</key>
    <string>Mango</string>
    <key>CFBundleShortVersionString</key>
    <string>1.5.0</string>
</dict>
</plist>"#;
        std::fs::write(contents.join("Info.plist"), plist).unwrap();

        assert_eq!(extract_plist_short_version(plist).as_deref(), Some("1.5.0"));
        assert_eq!(verify_bundle_version(&app, "v1.5.0").unwrap(), "1.5.0");
        assert!(verify_bundle_version(&app, "v1.6.0").is_err());
    }

    #[test]
    fn swaps_bundles_atomically_and_rolls_back_on_error() {
        let dir = TempDir::new();
        let target = dir.0.join("Mango.app");
        let staged = dir.0.join("staged").join("Mango.app");
        let backup = dir.0.join("Mango.app.prev.1");
        std::fs::create_dir_all(&target).unwrap();
        std::fs::write(target.join("version.txt"), "1.4.0").unwrap();
        std::fs::create_dir_all(&staged).unwrap();
        std::fs::write(staged.join("version.txt"), "1.5.0").unwrap();

        swap_bundles(&target, &staged, &backup).unwrap();
        assert_eq!(
            std::fs::read_to_string(target.join("version.txt")).unwrap(),
            "1.5.0"
        );
        assert!(!backup.exists());

        let missing = dir.0.join("missing.app");
        assert!(swap_bundles(&target, &missing, &backup).is_err());
        assert_eq!(
            std::fs::read_to_string(target.join("version.txt")).unwrap(),
            "1.5.0"
        );
    }
    fn serve(files: Vec<(&'static str, Vec<u8>)>) -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut request = [0_u8; 2048];
                let read = stream.read(&mut request).unwrap_or(0);
                let request = String::from_utf8_lossy(&request[..read]);
                let path = request.split_whitespace().nth(1).unwrap_or("/");
                let (status, body) = files
                    .iter()
                    .find(|(route, _)| *route == path)
                    .map_or(("404 Not Found", Vec::new()), |(_, body)| {
                        ("200 OK", body.clone())
                    });
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(&body);
            }
        });
        base
    }

    fn client() -> reqwest::Client {
        let _ = rustls::crypto::ring::default_provider().install_default();
        reqwest::Client::new()
    }

    fn sha256_hex(bytes: &[u8]) -> String {
        ring::digest::digest(&ring::digest::SHA256, bytes)
            .as_ref()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }

    fn release_with_tools(base: &str) -> GitHubRelease {
        GitHubRelease {
            body: None,
            assets: vec![GitHubAsset {
                name: "mango-tools.tgz".to_owned(),
                browser_download_url: format!("{base}/mango-tools.tgz"),
            }],
        }
    }

    #[test]
    fn the_tools_archive_needs_a_trusted_url_and_a_published_checksum() {
        let sums = format!("{}  mango-tools.tgz\n", "a".repeat(64));
        let release = release_with_tools(
            "https://github.com/fernando-pineda/mango-ade/releases/download/v2.8.0",
        );
        assert_eq!(
            tools_download(&release, Some(&sums), None),
            Ok((
                "https://github.com/fernando-pineda/mango-ade/releases/download/v2.8.0/mango-tools.tgz".to_owned(),
                "a".repeat(64)
            ))
        );
        assert!(
            tools_download(&release, None, None)
                .unwrap_err()
                .contains("no SHA-256 checksum")
        );
        let untrusted = release_with_tools("https://evil.example.com");
        assert!(
            tools_download(&untrusted, Some(&sums), None)
                .unwrap_err()
                .contains("untrusted")
        );
        let without = GitHubRelease {
            body: None,
            assets: Vec::new(),
        };
        assert!(
            tools_download(&without, Some(&sums), None)
                .unwrap_err()
                .contains("does not include")
        );
        let in_body = GitHubRelease {
            body: Some(format!("| `mango-tools.tgz` | `{}` |\n", "b".repeat(64))),
            ..release_with_tools("https://github.com/x")
        };
        assert_eq!(
            tools_download(&in_body, None, None).unwrap().1,
            "b".repeat(64)
        );
    }

    #[tokio::test]
    async fn a_download_over_the_cap_is_refused_before_it_is_kept() {
        let dir = TempDir::new();
        let base = serve(vec![("/big", vec![7_u8; 4096])]);

        let capped = download_and_hash(
            &client(),
            &format!("{base}/big"),
            &dir.0.join("big"),
            1024,
            |_, _| {},
        )
        .await;
        assert!(capped.unwrap_err().contains("exceeds the maximum"));

        let mut seen = Vec::new();
        let hash = download_and_hash(
            &client(),
            &format!("{base}/big"),
            &dir.0.join("big"),
            8192,
            |done, total| seen.push((done, total)),
        )
        .await
        .unwrap();
        assert_eq!(hash, sha256_hex(&[7_u8; 4096]));
        assert_eq!(seen.last(), Some(&(4096, Some(4096))));
        assert!(
            download_and_hash(
                &client(),
                &format!("{base}/missing"),
                &dir.0.join("none"),
                8192,
                |_, _| {}
            )
            .await
            .unwrap_err()
            .contains("HTTP 404")
        );
    }

    #[tokio::test]
    async fn a_verified_release_updates_the_installed_tools_and_the_skill() {
        let dir = TempDir::new();
        let skill = dir.install_tools_and_skill();
        dir.fake_bun("exit 0");
        let archive = dir.tools_archive("new skill");
        let sums = format!("{}  mango-tools.tgz\n", sha256_hex(&archive));
        let base = serve(vec![("/mango-tools.tgz", archive)]);

        let update = install_release_tools(
            &client(),
            &release_with_tools(&base),
            Some(&sums),
            Some(&base),
            &dir.env(),
        )
        .await
        .unwrap();

        assert_eq!(
            update,
            ToolsUpdate {
                tools: true,
                skill: true
            }
        );
        assert_eq!(std::fs::read_to_string(skill).unwrap(), "new skill");
        assert!(dir.bun_runs().trim().ends_with("/package/core/setup.ts"));
    }

    #[tokio::test]
    async fn a_checksum_mismatch_leaves_the_tools_and_the_skill_untouched() {
        let dir = TempDir::new();
        let skill = dir.install_tools_and_skill();
        dir.fake_bun("exit 0");
        let archive = dir.tools_archive("new skill");
        let sums = format!("{}  mango-tools.tgz\n", "0".repeat(64));
        let base = serve(vec![("/mango-tools.tgz", archive)]);

        let error = install_release_tools(
            &client(),
            &release_with_tools(&base),
            Some(&sums),
            Some(&base),
            &dir.env(),
        )
        .await
        .unwrap_err();

        assert!(error.contains("SHA-256 checksum mismatch"), "{error}");
        assert_eq!(std::fs::read_to_string(skill).unwrap(), "old skill");
        assert_eq!(dir.bun_runs(), "");
    }

    #[tokio::test]
    async fn a_user_without_tools_or_skill_downloads_nothing() {
        let dir = TempDir::new();
        let without = GitHubRelease {
            body: None,
            assets: Vec::new(),
        };

        let update = install_release_tools(&client(), &without, None, None, &dir.env())
            .await
            .unwrap();

        assert!(update.is_empty());
    }

    #[tokio::test]
    async fn the_cli_follows_the_bundle_only_when_it_is_installed_and_older() {
        let dir = TempDir::new();
        let bundled = dir.executable(
            "Mango.app/Contents/MacOS/mango",
            "#!/bin/sh\necho 'mango 2.8.0'\n",
        );
        let env = dir.env();

        assert_eq!(sync_stale_cli(&bundled, "2.8.0", &env).await, Ok(None));
        assert!(!dir.0.join("home/.local").exists());

        let installed = dir.executable("home/.local/bin/mango", "#!/bin/sh\necho 'mango 2.7.0'\n");
        assert_eq!(sync_stale_cli(&bundled, "2.9.0", &env).await, Ok(None));
        assert_eq!(
            std::fs::read_to_string(&installed).unwrap(),
            "#!/bin/sh\necho 'mango 2.7.0'\n"
        );

        assert_eq!(
            sync_stale_cli(&bundled, "2.8.0", &env).await,
            Ok(Some(CliSync::Installed))
        );
        assert_eq!(
            std::fs::read(&installed).unwrap(),
            std::fs::read(&bundled).unwrap()
        );
        assert_eq!(sync_stale_cli(&bundled, "2.8.0", &env).await, Ok(None));
    }

    #[tokio::test]
    async fn a_newer_or_unreadable_cli_is_never_replaced_by_the_bundle() {
        let dir = TempDir::new();
        let bundled = dir.executable(
            "Mango.app/Contents/MacOS/mango",
            "#!/bin/sh\necho 'mango 2.8.0'\n",
        );
        let env = dir.env();
        let newer = dir.executable("home/.local/bin/mango", "#!/bin/sh\necho 'mango 3.0.0'\n");
        assert_eq!(sync_stale_cli(&bundled, "2.8.0", &env).await, Ok(None));
        assert_eq!(
            std::fs::read_to_string(&newer).unwrap(),
            "#!/bin/sh\necho 'mango 3.0.0'\n"
        );

        std::fs::write(&newer, "#!/bin/sh\nexit 1\n").unwrap();
        assert_eq!(sync_stale_cli(&bundled, "2.8.0", &env).await, Ok(None));
        assert_eq!(
            std::fs::read_to_string(&newer).unwrap(),
            "#!/bin/sh\nexit 1\n"
        );
    }

    #[test]
    fn an_installing_app_updates_an_installed_cli_but_never_creates_one() {
        let dir = TempDir::new();
        let staged = dir.executable(
            "staged/Contents/MacOS/mango",
            "#!/bin/sh\necho 'mango 2.8.0'\n",
        );
        let env = dir.env();

        assert_eq!(sync_installed_cli(&staged, &env), Ok(None));
        assert!(!dir.0.join("home/.local").exists());

        dir.executable("home/.local/bin/mango", "#!/bin/sh\necho 'mango 2.7.0'\n");
        assert_eq!(
            sync_installed_cli(&staged, &env),
            Ok(Some(CliSync::Installed))
        );
        assert_eq!(
            std::fs::read(dir.0.join("home/.local/bin/mango")).unwrap(),
            std::fs::read(&staged).unwrap()
        );
    }
}
