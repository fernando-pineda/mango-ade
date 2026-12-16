use std::collections::BTreeSet;
use std::env;
use std::fs;
use std::io::Read;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

use clap::{Args, Subcommand};
use mango_client::apps::{read_file, send};
use mango_protocol::apps::{
    AppDraft, AppFile, AppManifest, AppPatch, AppsRequest, AppsResponse, MAX_APP_BYTES, MAX_FILES,
};
use mango_protocol::bots::BotId;
use rustix::fs::OFlags;
use serde_json::{Value, json};

use crate::command::{CommandError, connect, print_json};

const BOT_ID_VARIABLE: &str = "MANGO_BOT_ID";
const SKIPPED_FOLDERS: &[&str] = &["node_modules", "target"];
const CHUNK_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Subcommand)]
pub enum AppCommand {
    List {
        #[arg(long)]
        json: bool,
    },
    Get {
        slug: String,
        #[arg(long, value_name = "DIR")]
        out: Option<PathBuf>,
        #[arg(long)]
        json: bool,
    },
    Create(CreateArgs),
    Update(UpdateArgs),
    Delete {
        slug: String,
    },
    BackendCall {
        slug: String,
        method: String,
        #[arg(default_value = "{}")]
        params: String,
    },
    BackendRestart {
        slug: String,
    },
}

#[derive(Args)]
pub struct Bundle {
    #[arg(long, value_name = "DIR")]
    dir: Option<PathBuf>,
    #[arg(long = "file", value_name = "APP_PATH=DISK_PATH", value_parser = parse_file)]
    files: Vec<(String, PathBuf)>,
}

#[derive(Args)]
pub struct CreateArgs {
    slug: String,
    #[arg(long)]
    name: String,
    #[arg(long)]
    description: Option<String>,
    #[arg(long)]
    icon: Option<String>,
    #[arg(long)]
    entry: Option<String>,
    #[arg(long = "tag")]
    tags: Vec<String>,
    #[arg(long)]
    background: bool,
    #[command(flatten)]
    bundle: Bundle,
    #[arg(long)]
    json: bool,
}

#[derive(Args)]
pub struct UpdateArgs {
    slug: String,
    #[arg(long)]
    name: Option<String>,
    #[arg(long)]
    description: Option<String>,
    #[arg(long)]
    icon: Option<String>,
    #[arg(long)]
    entry: Option<String>,
    #[arg(long = "tag")]
    tags: Vec<String>,
    #[arg(long, value_name = "BOOL", num_args = 0..=1, default_missing_value = "true")]
    background: Option<bool>,
    #[command(flatten)]
    bundle: Bundle,
    #[arg(long)]
    replace_files: bool,
    #[arg(long, value_name = "APP_PATH")]
    remove: Vec<String>,
    #[arg(long)]
    json: bool,
}

fn parse_file(value: &str) -> Result<(String, PathBuf), String> {
    match value.split_once('=') {
        Some((path, disk)) if !path.is_empty() && !disk.is_empty() => {
            Ok((path.to_owned(), PathBuf::from(disk)))
        }
        _ => Err(format!("expected APP_PATH=DISK_PATH, got {value:?}")),
    }
}

pub async fn run(command: AppCommand) -> Result<(), CommandError> {
    match command {
        AppCommand::List { json } => {
            let apps = match request(AppsRequest::List).await? {
                AppsResponse::Apps(apps) => apps,
                _ => return Err(CommandError::UnexpectedReply),
            };
            if json {
                return print_json(&apps);
            }
            for app in &apps {
                println!(
                    "{}\t{}\t{} files\t{} bytes",
                    app.slug, app.name, app.file_count, app.total_bytes
                );
            }
            Ok(())
        }
        AppCommand::Get { slug, out, json } => get(slug, out, json).await,
        AppCommand::Create(args) => {
            let files = bundle_files(args.bundle)?;
            let created = request(AppsRequest::Create {
                draft: AppDraft {
                    slug: args.slug,
                    name: args.name,
                    description: args.description.unwrap_or_default(),
                    icon: args.icon.unwrap_or_default(),
                    entry: args.entry,
                    tags: args.tags,
                    files,
                    uploads: Vec::new(),
                    background: args.background,
                },
                created_by_bot: creator()?,
            })
            .await?;
            print_manifest("Created", created, args.json)
        }
        AppCommand::Update(args) => {
            let files = bundle_files(args.bundle)?;
            let updated = request(AppsRequest::Update {
                slug: args.slug,
                patch: AppPatch {
                    name: args.name,
                    description: args.description,
                    icon: args.icon,
                    entry: args.entry,
                    tags: (!args.tags.is_empty()).then_some(args.tags),
                    files,
                    uploads: Vec::new(),
                    remove: args.remove,
                    replace_files: args.replace_files,
                    background: args.background,
                },
            })
            .await?;
            print_manifest("Updated", updated, args.json)
        }
        AppCommand::Delete { slug } => {
            match request(AppsRequest::Delete { slug: slug.clone() }).await? {
                AppsResponse::Deleted => {
                    println!("Deleted app {slug}.");
                    Ok(())
                }
                _ => Err(CommandError::UnexpectedReply),
            }
        }
        AppCommand::BackendCall {
            slug,
            method,
            params,
        } => {
            serde_json::from_str::<Value>(&params)
                .map_err(|error| CommandError::Refused(format!("params is not JSON: {error}")))?;
            match request(AppsRequest::BackendCall {
                slug,
                method,
                params,
            })
            .await?
            {
                AppsResponse::BackendResult(result) => {
                    println!("{result}");
                    Ok(())
                }
                _ => Err(CommandError::UnexpectedReply),
            }
        }
        AppCommand::BackendRestart { slug } => {
            match request(AppsRequest::BackendRestart { slug }).await? {
                AppsResponse::BackendStatus(status) => print_json(&status),
                _ => Err(CommandError::UnexpectedReply),
            }
        }
    }
}

fn bundle_files(bundle: Bundle) -> Result<Vec<AppFile>, CommandError> {
    let picked = bundle
        .files
        .into_iter()
        .map(|(path, disk)| {
            Ok(AppFile {
                path,
                content: read_source(&disk)?,
            })
        })
        .collect::<Result<Vec<_>, CommandError>>()?;
    with_folder(picked, bundle.dir.as_deref())
}

pub fn with_folder(
    given: Vec<AppFile>,
    folder: Option<&Path>,
) -> Result<Vec<AppFile>, CommandError> {
    let read = folder.map(read_bundle).transpose()?.unwrap_or_default();
    let files: Vec<AppFile> = given.into_iter().chain(read).collect();
    let mut seen = BTreeSet::new();
    for file in &files {
        valid_path(&file.path)?;
        if !seen.insert(file.path.as_str()) {
            return Err(CommandError::Refused(format!(
                "{} is given more than once; each app path must come from one source",
                file.path
            )));
        }
    }
    Ok(files)
}

pub fn read_bundle(root: &Path) -> Result<Vec<AppFile>, CommandError> {
    let unreadable = |source| CommandError::Io {
        action: "read the app folder",
        source,
    };
    if !fs::metadata(root).map_err(unreadable)?.is_dir() {
        return Err(CommandError::Refused(format!(
            "{} is not a folder",
            root.display()
        )));
    }
    let mut files = Vec::new();
    let mut bytes = 0;
    let mut pending = vec![(root.to_owned(), String::new())];
    while let Some((folder, prefix)) = pending.pop() {
        for entry in fs::read_dir(&folder).map_err(unreadable)? {
            let entry = entry.map_err(unreadable)?;
            let disk = entry.path();
            let Ok(name) = entry.file_name().into_string() else {
                return Err(CommandError::Refused(format!(
                    "{} has a name that is not UTF-8",
                    disk.display()
                )));
            };
            if name.starts_with('.') {
                continue;
            }
            let kind = entry.file_type().map_err(unreadable)?;
            if kind.is_dir() {
                if !SKIPPED_FOLDERS.contains(&name.as_str()) {
                    pending.push((disk, format!("{prefix}{name}/")));
                }
                continue;
            }
            if kind.is_symlink() || !kind.is_file() {
                return Err(not_regular(&disk));
            }
            let path = format!("{prefix}{name}");
            valid_path(&path)?;
            bytes += entry.metadata().map_err(unreadable)?.len();
            if files.len() >= MAX_FILES || bytes > MAX_APP_BYTES {
                return Err(CommandError::Refused(format!(
                    "{} holds more than {MAX_FILES} files or {MAX_APP_BYTES} bytes",
                    root.display()
                )));
            }
            files.push(AppFile {
                path,
                content: read_source(&disk)?,
            });
        }
    }
    if files.is_empty() {
        return Err(CommandError::Refused(format!(
            "{} has no app files",
            root.display()
        )));
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(files)
}

pub fn read_source(path: &Path) -> Result<Vec<u8>, CommandError> {
    let unreadable = |source| CommandError::Io {
        action: "read an app file",
        source,
    };
    let opened = fs::OpenOptions::new()
        .read(true)
        .custom_flags((OFlags::NOFOLLOW | OFlags::NONBLOCK).bits() as i32)
        .open(path);
    let mut file = match opened {
        Ok(file) => file,
        Err(error) if error.raw_os_error() == Some(rustix::io::Errno::LOOP.raw_os_error()) => {
            return Err(not_regular(path));
        }
        Err(error) => return Err(unreadable(error)),
    };
    let metadata = file.metadata().map_err(unreadable)?;
    if !metadata.is_file() {
        return Err(not_regular(path));
    }
    if metadata.len() > MAX_APP_BYTES {
        return Err(CommandError::Refused(format!(
            "{} is larger than an app may be ({MAX_APP_BYTES} bytes)",
            path.display()
        )));
    }
    let mut content = Vec::with_capacity(metadata.len() as usize);
    file.read_to_end(&mut content).map_err(unreadable)?;
    Ok(content)
}

fn valid_path(path: &str) -> Result<(), CommandError> {
    mango_apps::validate_path(path)
        .map(drop)
        .map_err(|error| CommandError::Refused(error.to_string()))
}

fn not_regular(path: &Path) -> CommandError {
    CommandError::Refused(format!(
        "{} is not a regular file; symbolic links and special files are refused",
        path.display()
    ))
}

pub fn creator() -> Result<Option<BotId>, CommandError> {
    env::var(BOT_ID_VARIABLE)
        .ok()
        .map(|value| {
            value.parse().map(BotId).map_err(|_| {
                CommandError::Refused(format!("{BOT_ID_VARIABLE} is not a bot id: {value:?}"))
            })
        })
        .transpose()
}

pub async fn request(request: AppsRequest) -> Result<AppsResponse, CommandError> {
    match send(&mut connect().await?, request).await? {
        AppsResponse::Error(error) => Err(CommandError::Refused(error.to_string())),
        response => Ok(response),
    }
}

fn print_manifest(verb: &str, response: AppsResponse, json: bool) -> Result<(), CommandError> {
    let AppsResponse::Manifest(manifest) = response else {
        return Err(CommandError::UnexpectedReply);
    };
    if json {
        return print_json(&manifest);
    }
    println!(
        "{verb} app {} ({} files, {} bytes).",
        manifest.slug, manifest.file_count, manifest.total_bytes
    );
    Ok(())
}

async fn get(slug: String, out: Option<PathBuf>, json: bool) -> Result<(), CommandError> {
    let (manifest, files) = match request(AppsRequest::Get {
        slug: slug.clone(),
        contents: false,
    })
    .await?
    {
        AppsResponse::App {
            manifest, files, ..
        } => (manifest, files),
        _ => return Err(CommandError::UnexpectedReply),
    };
    if let Some(out) = out {
        export(&slug, &out, files.iter().map(|info| info.path.as_str())).await?;
        if !json {
            println!("Wrote {} files to {}.", files.len(), out.display());
            return Ok(());
        }
    }
    if json {
        return print_json(&json!({ "manifest": manifest, "files": files }));
    }
    print_summary(&manifest);
    for info in &files {
        println!("{}\t{}", info.path, info.bytes);
    }
    Ok(())
}

fn print_summary(manifest: &AppManifest) {
    println!(
        "{} {}\t{}\tentry {}\t{} files\t{} bytes",
        manifest.icon,
        manifest.name,
        manifest.slug,
        manifest.entry,
        manifest.file_count,
        manifest.total_bytes
    );
}

async fn export<'a>(
    slug: &str,
    out: &Path,
    paths: impl Iterator<Item = &'a str>,
) -> Result<(), CommandError> {
    let occupied = fs::read_dir(out).is_ok_and(|mut entries| entries.next().is_some());
    if occupied {
        return Err(CommandError::Refused(format!(
            "{} is not empty; export into a new or empty folder",
            out.display()
        )));
    }
    let mut client = connect().await?;
    for path in paths {
        valid_path(path)?;
        let content = match read_file(&mut client, slug, path, CHUNK_TIMEOUT).await? {
            AppsResponse::File(file) => file.content,
            AppsResponse::Error(error) => return Err(CommandError::Refused(error.to_string())),
            _ => return Err(CommandError::UnexpectedReply),
        };
        let target = out.join(path);
        let written = target
            .parent()
            .map_or(Ok(()), fs::create_dir_all)
            .and_then(|()| fs::write(&target, content));
        written.map_err(|source| CommandError::Write {
            path: target,
            source,
        })?;
    }
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use std::os::unix::fs::symlink;
    use std::sync::atomic::{AtomicU64, Ordering};

    use super::*;

    pub(crate) struct Scratch(pub PathBuf);

    impl Scratch {
        pub(crate) fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let path = std::env::temp_dir().join(format!(
                "mango-app-sources-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::SeqCst)
            ));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        pub(crate) fn put(&self, relative: &str, content: &[u8]) -> PathBuf {
            let path = self.0.join(relative);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, content).unwrap();
            path
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).ok();
        }
    }

    fn paths(files: &[AppFile]) -> Vec<&str> {
        files.iter().map(|file| file.path.as_str()).collect()
    }

    #[test]
    fn a_folder_becomes_exact_app_files_without_junk() {
        let scratch = Scratch::new();
        let png = [0x89, b'P', b'N', b'G', 0, 0xff, 0xfe, 0x0a];
        scratch.put("index.html", b"<p>hi</p>");
        scratch.put("assets/logo.png", &png);
        scratch.put("backend/Cargo.toml", b"[package]");
        scratch.put("backend/src/main.rs", b"fn main() {}");
        scratch.put("backend/target/release/app", b"binary");
        scratch.put("node_modules/react/index.js", b"x");
        scratch.put("assets/node_modules/x.js", b"x");
        scratch.put(".git/HEAD", b"ref");
        scratch.put(".env", b"SECRET=1");
        scratch.put("assets/.DS_Store", b"x");
        let files = read_bundle(&scratch.0).unwrap();
        assert_eq!(
            paths(&files),
            [
                "assets/logo.png",
                "backend/Cargo.toml",
                "backend/src/main.rs",
                "index.html"
            ]
        );
        assert_eq!(files[0].content, png);
    }

    #[test]
    fn symlinks_special_files_and_empty_folders_are_refused() {
        let scratch = Scratch::new();
        let outside = Scratch::new();
        let secret = outside.put("secret.txt", b"secret");
        scratch.put("index.html", b"x");
        symlink(&secret, scratch.0.join("leak.txt")).unwrap();
        let refused = read_bundle(&scratch.0).unwrap_err().to_string();
        assert!(refused.contains("leak.txt"), "{refused}");
        fs::remove_file(scratch.0.join("leak.txt")).unwrap();
        symlink(&outside.0, scratch.0.join("escape")).unwrap();
        assert!(read_bundle(&scratch.0).is_err());
        assert!(read_source(&scratch.0.join("escape")).is_err());
        assert!(read_source(&scratch.0).is_err());
        fs::remove_file(scratch.0.join("escape")).unwrap();
        assert_eq!(read_source(&secret).unwrap(), b"secret");
        let fifo = scratch.0.join("pipe");
        std::process::Command::new("mkfifo")
            .arg(&fifo)
            .status()
            .unwrap();
        assert!(read_source(&fifo).is_err());
        assert!(read_bundle(&scratch.0).is_err());
        fs::remove_file(&fifo).unwrap();
        scratch.put("logo@2x.png", b"x");
        let odd = read_bundle(&scratch.0).unwrap_err().to_string();
        assert!(odd.contains("logo@2x.png"), "{odd}");
        let empty = Scratch::new();
        empty.put(".hidden", b"x");
        assert!(read_bundle(&empty.0).is_err());
        assert!(read_bundle(&secret).is_err());
        assert!(read_bundle(&empty.0.join("missing")).is_err());
    }

    #[test]
    fn a_path_from_two_sources_is_refused() {
        let scratch = Scratch::new();
        scratch.put("index.html", b"x");
        scratch.put("app.js", b"1");
        let given = vec![AppFile {
            path: "extra.js".to_owned(),
            content: b"2".to_vec(),
        }];
        assert_eq!(
            paths(&with_folder(given, Some(&scratch.0)).unwrap()),
            ["extra.js", "app.js", "index.html"]
        );
        let clash = vec![AppFile {
            path: "app.js".to_owned(),
            content: b"2".to_vec(),
        }];
        assert!(with_folder(clash, Some(&scratch.0)).is_err());
        assert_eq!(
            parse_file("a/b.js=/tmp/x=y").unwrap(),
            ("a/b.js".to_owned(), PathBuf::from("/tmp/x=y"))
        );
        assert!(parse_file("a.js").is_err());
        assert!(parse_file("=x").is_err());
    }
}
