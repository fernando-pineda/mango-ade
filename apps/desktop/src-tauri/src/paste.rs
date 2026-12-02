use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use mango_client::Client;
use mango_files::family::{Files, FilesRequest, FilesResponse, MAX_CHUNK, UploadId};
use mango_protocol::session::SessionId;
use serde::Serialize;
use tauri::{AppHandle, Runtime};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tokio::io::{AsyncRead, AsyncReadExt};

use crate::config::PlaceId;
use crate::files::refused;
use crate::place::{CommandError, Connector};

pub const MAX_CLIPBOARD_TEXT_BYTES: usize = 4 * 1024 * 1024;

#[cfg_attr(target_os = "ios", allow(dead_code))]
pub enum Clipboard {
    Files(Vec<PathBuf>),
    Text(String),
    Image {
        width: u32,
        height: u32,
        rgba: Vec<u8>,
    },
    Empty,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PasteProgress {
    pub name: String,
    pub sent: u64,
    pub total: u64,
}

enum Source {
    File {
        path: PathBuf,
        name: String,
        size: u64,
    },
    Bytes {
        name: String,
        bytes: Vec<u8>,
    },
}

impl Source {
    fn name(&self) -> &str {
        match self {
            Source::File { name, .. } | Source::Bytes { name, .. } => name,
        }
    }

    fn size(&self) -> u64 {
        match self {
            Source::File { size, .. } => *size,
            Source::Bytes { bytes, .. } => bytes.len() as u64,
        }
    }

    async fn reader(&self) -> Result<Box<dyn AsyncRead + Unpin + Send + '_>, CommandError> {
        match self {
            Source::File { path, .. } => Ok(Box::new(
                tokio::fs::File::open(path)
                    .await
                    .map_err(|error| local_error(path, &error))?,
            )),
            Source::Bytes { bytes, .. } => Ok(Box::new(bytes.as_slice())),
        }
    }
}

pub fn validate_clipboard_text(text: &str) -> Result<(), CommandError> {
    if text.len() > MAX_CLIPBOARD_TEXT_BYTES {
        return Err(CommandError::Refused(
            "the clipboard text is too large".to_owned(),
        ));
    }
    Ok(())
}

pub fn normalize_clipboard_text(text: String) -> Option<String> {
    if text.is_empty() { None } else { Some(text) }
}

#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
pub fn is_empty_clipboard_message(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    lower.contains("clipboard is empty")
        || lower.contains("content not available")
        || lower.contains("not available in the requested format")
}

pub fn write_clipboard_text<R: Runtime>(
    app: &AppHandle<R>,
    text: String,
) -> Result<(), CommandError> {
    validate_clipboard_text(&text)?;
    if text.is_empty() {
        app.clipboard().clear().map_err(plugin_unavailable)
    } else {
        app.clipboard().write_text(text).map_err(plugin_unavailable)
    }
}

#[cfg(target_os = "ios")]
pub fn read_clipboard<R: Runtime>(app: &AppHandle<R>) -> Result<Clipboard, CommandError> {
    Ok(match read_clipboard_text(app)? {
        Some(text) => Clipboard::Text(text),
        None => Clipboard::Empty,
    })
}

#[cfg(target_os = "ios")]
pub fn read_clipboard_text<R: Runtime>(app: &AppHandle<R>) -> Result<Option<String>, CommandError> {
    match app.clipboard().read_text() {
        Ok(text) => Ok(normalize_clipboard_text(text)),
        Err(error) if is_empty_clipboard_message(&error.to_string()) => Ok(None),
        Err(error) => Err(plugin_unavailable(error)),
    }
}

#[cfg(not(target_os = "ios"))]
pub fn read_clipboard_text<R: Runtime>(
    _app: &AppHandle<R>,
) -> Result<Option<String>, CommandError> {
    let mut clipboard = arboard::Clipboard::new().map_err(unavailable)?;
    match clipboard.get().text() {
        Ok(text) => Ok(normalize_clipboard_text(text)),
        Err(arboard::Error::ContentNotAvailable) => Ok(None),
        Err(error) => Err(unavailable(error)),
    }
}

#[cfg(not(target_os = "ios"))]
pub fn read_clipboard<R: Runtime>(_app: &AppHandle<R>) -> Result<Clipboard, CommandError> {
    let mut clipboard = arboard::Clipboard::new().map_err(unavailable)?;
    match clipboard.get().file_list() {
        Ok(files) if !files.is_empty() => return Ok(Clipboard::Files(files)),
        Ok(_) | Err(arboard::Error::ContentNotAvailable) => {}
        Err(error) => return Err(unavailable(error)),
    }
    match clipboard.get().text() {
        Ok(text) if !text.is_empty() => return Ok(Clipboard::Text(text)),
        Ok(_) | Err(arboard::Error::ContentNotAvailable) => {}
        Err(error) => return Err(unavailable(error)),
    }
    match clipboard.get().image() {
        Ok(image) => Ok(Clipboard::Image {
            width: u32::try_from(image.width).map_err(|_| too_large())?,
            height: u32::try_from(image.height).map_err(|_| too_large())?,
            rgba: image.bytes.into_owned(),
        }),
        Err(arboard::Error::ContentNotAvailable) => Ok(Clipboard::Empty),
        Err(error) => Err(unavailable(error)),
    }
}

pub async fn paste(
    connector: &Connector,
    place: PlaceId,
    session: SessionId,
    clipboard: Clipboard,
    progress: impl Fn(PasteProgress) + Sync,
) -> Result<String, CommandError> {
    match clipboard {
        Clipboard::Text(text) => Ok(text),
        Clipboard::Empty => Ok(String::new()),
        Clipboard::Files(paths) => paste_files(connector, place, session, paths, progress).await,
        Clipboard::Image {
            width,
            height,
            rgba,
        } => {
            let bytes = tokio::task::spawn_blocking(move || png(width, height, &rgba))
                .await
                .map_err(|error| CommandError::Refused(error.to_string()))??;
            let name = format!("paste-{}.png", unix_ms());
            upload_all(
                connector,
                session,
                vec![Source::Bytes { name, bytes }],
                progress,
            )
            .await
        }
    }
}

pub async fn paste_files(
    connector: &Connector,
    place: PlaceId,
    session: SessionId,
    paths: Vec<PathBuf>,
    progress: impl Fn(PasteProgress) + Sync,
) -> Result<String, CommandError> {
    if place == PlaceId::Local {
        let mut texts = Vec::with_capacity(paths.len());
        for path in &paths {
            tokio::fs::metadata(path)
                .await
                .map_err(|error| local_error(path, &error))?;
            texts.push(printable(path)?);
        }
        return Ok(insertion(texts.into_iter()));
    }
    let mut sources = Vec::with_capacity(paths.len());
    for path in paths {
        let name = printable(&path)?
            .rsplit('/')
            .next()
            .filter(|name| !name.is_empty())
            .ok_or_else(|| {
                CommandError::Refused(format!("{} does not name a file", path.display()))
            })?
            .to_owned();
        let metadata = tokio::fs::metadata(&path)
            .await
            .map_err(|error| local_error(&path, &error))?;
        if !metadata.is_file() {
            return Err(CommandError::Refused(format!(
                "{} is not a file; folders are not uploaded",
                path.display()
            )));
        }
        sources.push(Source::File {
            size: metadata.len(),
            path,
            name,
        });
    }
    upload_all(connector, session, sources, progress).await
}

async fn upload_all(
    connector: &Connector,
    session: SessionId,
    sources: Vec<Source>,
    progress: impl Fn(PasteProgress) + Sync,
) -> Result<String, CommandError> {
    let mut client = connector.connect().await?;
    let mut pasted = Vec::with_capacity(sources.len());
    for source in &sources {
        pasted.push(upload(&mut client, session, source, &progress).await?);
    }
    Ok(insertion(pasted.iter().map(String::as_str)))
}

async fn upload(
    client: &mut Client,
    session: SessionId,
    source: &Source,
    progress: &(impl Fn(PasteProgress) + Sync),
) -> Result<String, CommandError> {
    let begin = FilesRequest::PasteBegin {
        session,
        name: source.name().to_owned(),
        size: source.size(),
    };
    let status = match client.request::<Files>(begin).await? {
        FilesResponse::Upload(status) => status,
        FilesResponse::Error(error) => return Err(refused(&error)),
        _ => return Err(CommandError::Unexpected),
    };
    let committed = match send(client, status.upload, source, progress).await {
        Ok(()) => commit(client, status.upload).await,
        Err(error) => Err(error),
    };
    if let Err(error) = committed {
        abort(client, status.upload).await;
        return Err(error);
    }
    status
        .path
        .into_os_string()
        .into_string()
        .map_err(|_| CommandError::Refused("the pasted path is not UTF-8".to_owned()))
}

async fn send(
    client: &mut Client,
    upload: UploadId,
    source: &Source,
    progress: &(impl Fn(PasteProgress) + Sync),
) -> Result<(), CommandError> {
    let total = source.size();
    let report = |sent| {
        progress(PasteProgress {
            name: source.name().to_owned(),
            sent,
            total,
        })
    };
    let mut reader = source.reader().await?;
    let mut buffer = vec![0; MAX_CHUNK as usize];
    let mut offset = 0;
    report(offset);
    while offset < total {
        let length = (total - offset).min(u64::from(MAX_CHUNK)) as usize;
        reader
            .read_exact(&mut buffer[..length])
            .await
            .map_err(|error| CommandError::Refused(format!("{}: {error}", source.name())))?;
        let request = FilesRequest::UploadChunk {
            upload,
            offset,
            bytes: buffer[..length].to_vec(),
        };
        match client.request::<Files>(request).await? {
            FilesResponse::Upload(accepted) => offset = accepted.received,
            FilesResponse::Error(error) => return Err(refused(&error)),
            _ => return Err(CommandError::Unexpected),
        }
        report(offset);
    }
    Ok(())
}

async fn commit(client: &mut Client, upload: UploadId) -> Result<(), CommandError> {
    match client
        .request::<Files>(FilesRequest::UploadCommit { upload })
        .await?
    {
        FilesResponse::Entry(_) => Ok(()),
        FilesResponse::Error(error) => Err(refused(&error)),
        _ => Err(CommandError::Unexpected),
    }
}

async fn abort(client: &mut Client, upload: UploadId) {
    match client
        .request::<Files>(FilesRequest::UploadAbort { upload })
        .await
    {
        Ok(FilesResponse::Aborted) => {}
        Ok(other) => eprintln!("paste upload {:016x} not aborted: {other:?}", upload.0),
        Err(error) => eprintln!("paste upload {:016x} not aborted: {error}", upload.0),
    }
}

fn printable(path: &Path) -> Result<&str, CommandError> {
    path.to_str()
        .filter(|text| !text.chars().any(char::is_control))
        .ok_or_else(|| {
            CommandError::Refused(format!(
                "{} has a control character or is not UTF-8",
                path.display()
            ))
        })
}

fn insertion<'a>(paths: impl Iterator<Item = &'a str>) -> String {
    paths.map(shell_quote).collect::<Vec<_>>().join(" ")
}

fn shell_quote(text: &str) -> String {
    let plain = !text.is_empty()
        && text
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"@%+=:,./_-".contains(&byte));
    if plain {
        text.to_owned()
    } else {
        format!("'{}'", text.replace('\'', r"'\''"))
    }
}

fn png(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, CommandError> {
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_compression(png::Compression::Fast);
    let mut writer = encoder.write_header().map_err(image_error)?;
    writer.write_image_data(rgba).map_err(image_error)?;
    writer.finish().map_err(image_error)?;
    Ok(bytes)
}

fn unix_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_millis())
}

fn plugin_unavailable(error: tauri_plugin_clipboard_manager::Error) -> CommandError {
    CommandError::Refused(format!("the clipboard is unavailable: {error}"))
}

#[cfg(not(target_os = "ios"))]
fn unavailable(error: arboard::Error) -> CommandError {
    CommandError::Refused(format!("the clipboard is unavailable: {error}"))
}

#[cfg(not(target_os = "ios"))]
fn too_large() -> CommandError {
    CommandError::Refused("the clipboard image is too large".to_owned())
}

fn image_error(error: png::EncodingError) -> CommandError {
    CommandError::Refused(format!("the clipboard image cannot be encoded: {error}"))
}

fn local_error(path: &Path, error: &std::io::Error) -> CommandError {
    CommandError::Refused(format!("{}: {error}", path.display()))
}
