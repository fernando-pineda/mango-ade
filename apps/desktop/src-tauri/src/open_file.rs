use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use mango_client::Client;
use mango_files::family::{Files, FilesError, FilesRequest, FilesResponse, MAX_CHUNK};
use tauri::{AppHandle, Manager, Runtime};
use tokio::io::AsyncWriteExt;

use crate::config::PlaceId;
use crate::files::refused;
use crate::place::{CommandError, Connector};

const MIB: u64 = 1024 * 1024;
const MAX_OPEN_BYTES: u64 = 512 * MIB;
const MAX_NAME_BYTES: usize = 200;
const MAX_EXTENSION_BYTES: usize = 16;
const PARTIAL: &str = ".mango-partial";
const FORMAT_CHARACTERS: &[char] = &[
    '\u{061c}', '\u{200b}', '\u{200c}', '\u{200d}', '\u{200e}', '\u{200f}', '\u{202a}', '\u{202b}',
    '\u{202c}', '\u{202d}', '\u{202e}', '\u{2066}', '\u{2067}', '\u{2068}', '\u{2069}', '\u{feff}',
];

static NEXT_PARTIAL: AtomicU64 = AtomicU64::new(0);

pub fn opened_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, CommandError> {
    app.path()
        .app_cache_dir()
        .map(|cache| cache.join("opened"))
        .map_err(|error| CommandError::Refused(error.to_string()))
}

pub async fn forget_opened(dir: PathBuf) {
    match tokio::fs::remove_dir_all(&dir).await {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => eprintln!("opened files were not cleared: {error}"),
    }
}

pub async fn open<R: Runtime>(
    app: &AppHandle<R>,
    connector: Result<Connector, CommandError>,
    place: &PlaceId,
    path: PathBuf,
) -> Result<(), CommandError> {
    if !path.is_absolute() {
        return Err(CommandError::BadInput("the path is not absolute"));
    }
    let local = if place.is_local() {
        local_target(path).await?
    } else {
        download(&connector?, place, path, &opened_dir(app)?, MAX_OPEN_BYTES).await?
    };
    on_device(app, &local)
}

async fn local_target(path: PathBuf) -> Result<PathBuf, CommandError> {
    let metadata = tokio::fs::metadata(&path)
        .await
        .map_err(|error| io_refused(&error))?;
    if metadata.is_file() || metadata.is_dir() {
        Ok(path)
    } else {
        Err(refused(&FilesError::SpecialFile))
    }
}

pub async fn download(
    connector: &Connector,
    place: &PlaceId,
    remote: PathBuf,
    cache: &Path,
    limit: u64,
) -> Result<PathBuf, CommandError> {
    let name =
        local_name(&remote).ok_or(CommandError::BadInput("the path does not name a file"))?;
    let mut client = connector.connect().await?;
    let dir = cache.join(cache_key(place, &remote));
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|error| io_refused(&error))?;
    let partial = dir.join(format!(
        ".{}{PARTIAL}",
        NEXT_PARTIAL.fetch_add(1, Ordering::Relaxed)
    ));
    let fetched = fetch(&mut client, &remote, &partial, limit).await;
    let target = dir.join(name);
    let published = match fetched {
        Ok(()) => tokio::fs::rename(&partial, &target)
            .await
            .map_err(|error| io_refused(&error)),
        Err(error) => Err(error),
    };
    if published.is_err() {
        let _ = tokio::fs::remove_file(&partial).await;
    }
    published.map(|()| target)
}

async fn fetch(
    client: &mut Client,
    source: &Path,
    partial: &Path,
    limit: u64,
) -> Result<(), CommandError> {
    let mut file = tokio::fs::File::create(partial)
        .await
        .map_err(|error| io_refused(&error))?;
    let mut offset = 0;
    loop {
        let request = FilesRequest::Read {
            path: source.to_path_buf(),
            offset,
            length: MAX_CHUNK,
        };
        let chunk = match client.request::<Files>(request).await? {
            FilesResponse::Chunk(chunk) => chunk,
            FilesResponse::Error(error) => return Err(refused(&error)),
            _ => return Err(CommandError::Unexpected),
        };
        if chunk.is_empty() {
            break;
        }
        offset += chunk.len() as u64;
        if offset > limit {
            return Err(CommandError::Refused(format!(
                "the file is larger than {} MiB",
                limit / MIB
            )));
        }
        file.write_all(&chunk)
            .await
            .map_err(|error| io_refused(&error))?;
    }
    file.sync_all().await.map_err(|error| io_refused(&error))
}

fn cache_key(place: &PlaceId, remote: &Path) -> String {
    let mut hasher = DefaultHasher::new();
    place.hash(&mut hasher);
    remote.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

pub fn local_name(remote: &Path) -> Option<String> {
    let Component::Normal(name) = remote.components().next_back()? else {
        return None;
    };
    let cleaned: String = name
        .to_string_lossy()
        .chars()
        .filter(|char| {
            !char.is_control()
                && !FORMAT_CHARACTERS.contains(char)
                && !matches!(char, '/' | '\\' | ':')
        })
        .collect();
    let cleaned = cleaned.trim();
    if cleaned.chars().all(|char| char == '.') || cleaned.ends_with(PARTIAL) {
        return None;
    }
    Some(shortened(cleaned))
}

fn shortened(name: &str) -> String {
    if name.len() <= MAX_NAME_BYTES {
        return name.to_owned();
    }
    let (stem, extension) = match name.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() && extension.len() <= MAX_EXTENSION_BYTES => {
            (stem, format!(".{extension}"))
        }
        _ => (name, String::new()),
    };
    let mut end = MAX_NAME_BYTES - extension.len();
    while !stem.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}{extension}", &stem[..end])
}

fn io_refused(error: &std::io::Error) -> CommandError {
    let reason = match error.kind() {
        std::io::ErrorKind::NotFound => FilesError::NotFound,
        std::io::ErrorKind::PermissionDenied => FilesError::PermissionDenied,
        std::io::ErrorKind::StorageFull => FilesError::StorageFull,
        std::io::ErrorKind::ReadOnlyFilesystem => FilesError::ReadOnly,
        _ => return CommandError::Refused("the file could not be saved on this device".to_owned()),
    };
    refused(&reason)
}

fn on_device<R: Runtime>(app: &AppHandle<R>, path: &Path) -> Result<(), CommandError> {
    #[cfg(not(target_os = "ios"))]
    let opened = {
        use tauri_plugin_opener::OpenerExt;
        app.opener()
            .open_path(path.to_string_lossy(), None::<&str>)
            .map_err(|error| error.to_string())
    };
    #[cfg(target_os = "ios")]
    let opened = {
        use tauri_plugin_mango_open::MangoOpenExt;
        app.mango_open()
            .open_file(path)
            .map_err(|error| error.to_string())
    };
    opened.map_err(|error| {
        eprintln!("opening a file failed: {error}");
        CommandError::Refused("no app on this device opened the file".to_owned())
    })
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::{MAX_NAME_BYTES, local_name};

    #[test]
    fn local_name_keeps_the_base_name_and_extension() {
        assert_eq!(
            local_name(Path::new("/srv/out/report.pdf")).as_deref(),
            Some("report.pdf")
        );
        assert_eq!(
            local_name(Path::new("/home/me/.env")).as_deref(),
            Some(".env")
        );
        assert_eq!(
            local_name(Path::new("/srv/out/dir/")).as_deref(),
            Some("dir")
        );
        assert_eq!(
            local_name(Path::new("/a/b/../c.txt")).as_deref(),
            Some("c.txt")
        );
    }

    #[test]
    fn local_name_drops_control_and_separator_characters() {
        assert_eq!(
            local_name(Path::new("/srv/we\u{1b}[31mird\\na:me\n.png")).as_deref(),
            Some("we[31mirdname.png")
        );
        assert_eq!(
            local_name(Path::new("/srv/invoice\u{202e}fdp.exe")).as_deref(),
            Some("invoicefdp.exe")
        );
    }

    #[test]
    fn local_name_refuses_names_that_escape_or_name_nothing() {
        for path in [
            "/",
            "/srv/..",
            "..",
            ".",
            "/srv/ \u{7}",
            "/srv/...",
            "/srv/.mango-partial",
        ] {
            assert_eq!(local_name(Path::new(path)), None, "{path}");
        }
    }

    #[test]
    fn local_name_shortens_long_names_on_a_char_boundary_keeping_the_extension() {
        let long = format!("/srv/{}.tar.gz", "ü".repeat(150));
        let name = local_name(Path::new(&long)).unwrap();
        assert!(name.len() <= MAX_NAME_BYTES);
        assert!(name.ends_with(".gz"));
        assert!(name.starts_with("üü"));

        let no_extension = format!("/srv/{}", "x".repeat(300));
        assert_eq!(
            local_name(Path::new(&no_extension)).unwrap().len(),
            MAX_NAME_BYTES
        );
    }
}
