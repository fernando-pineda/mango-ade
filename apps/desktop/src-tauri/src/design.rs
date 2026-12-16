use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use mango_client::{Client, ClientError};
use mango_design::{Design, DesignEvent, DesignRequest, DesignResponse, JourneyId};
use mango_protocol::{Family, RequestError};
use serde::{Deserialize, Serialize};
use tauri::async_runtime::JoinHandle;
use tauri::http::{Request, Response, StatusCode, Uri, header};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Runtime};

use crate::config::PlaceId;
use crate::place::{CommandError, Connector, Places};

pub const SCHEME: &str = "mangodesign";
const ASSET_TIMEOUT: Duration = Duration::from_secs(20);
const OUTDATED: &str =
    "Mango on this machine is too old for Design; update it from Settings > Updates";
#[cfg(not(target_os = "ios"))]
const MAX_EXPORT_FRAMES: usize = 200;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WatchMessage {
    Event(DesignEvent),
    Closed(String),
}

#[derive(Default)]
pub struct Watches {
    next: AtomicU64,
    running: Arc<Mutex<HashMap<u64, JoinHandle<()>>>>,
}

fn lock(
    running: &Mutex<HashMap<u64, JoinHandle<()>>>,
) -> std::sync::MutexGuard<'_, HashMap<u64, JoinHandle<()>>> {
    running
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl Watches {
    fn running(&self) -> std::sync::MutexGuard<'_, HashMap<u64, JoinHandle<()>>> {
        lock(&self.running)
    }

    pub fn stop(&self, id: u64) {
        if let Some(task) = self.running().remove(&id) {
            task.abort();
        }
    }
}

fn refused(error: ClientError) -> CommandError {
    match error {
        ClientError::Failure(RequestError::UnsupportedFamily(family)) if family == Design::ID => {
            CommandError::Refused(OUTDATED.to_owned())
        }
        ClientError::Failure(RequestError::FamilyVersionMismatch(mismatch))
            if mismatch.family == Design::ID =>
        {
            CommandError::Refused(OUTDATED.to_owned())
        }
        error => CommandError::Client(error),
    }
}

async fn send(client: &mut Client, request: DesignRequest) -> Result<DesignResponse, CommandError> {
    match client.request::<Design>(request).await.map_err(refused)? {
        DesignResponse::Error(error) => Err(CommandError::Refused(error.to_string())),
        response => Ok(response),
    }
}

pub async fn request(
    connector: &Connector,
    request: DesignRequest,
) -> Result<DesignResponse, CommandError> {
    send(&mut connector.connect().await?, request).await
}

async fn forward(
    mut client: Client,
    journey: Option<JourneyId>,
    messages: &Channel<WatchMessage>,
) -> Result<(), CommandError> {
    let (response, mut events) = client
        .request_stream::<Design>(DesignRequest::Watch(journey))
        .await
        .map_err(refused)?;
    if let DesignResponse::Error(error) = response {
        return Err(CommandError::Refused(error.to_string()));
    }
    while let Some(event) = events.next().await {
        messages
            .send(WatchMessage::Event(event?))
            .map_err(|error| CommandError::Refused(format!("the design view closed: {error}")))?;
    }
    Err(CommandError::Refused(
        "the daemon ended the design watch".to_owned(),
    ))
}

pub async fn watch(
    connector: &Connector,
    watches: &Watches,
    journey: Option<JourneyId>,
    messages: Channel<WatchMessage>,
) -> Result<u64, CommandError> {
    let client = connector.connect().await?;
    let id = watches.next.fetch_add(1, Ordering::Relaxed) + 1;
    let running = Arc::clone(&watches.running);
    let mut guard = watches.running();
    let task = tauri::async_runtime::spawn(async move {
        if let Err(error) = forward(client, journey, &messages).await {
            let _ = messages.send(WatchMessage::Closed(error.to_string()));
        }
        lock(&running).remove(&id);
    });
    guard.insert(id, task);
    Ok(id)
}

#[derive(Debug, PartialEq, Eq)]
struct AssetPath {
    place: PlaceId,
    journey: JourneyId,
    asset: String,
}

fn asset_path(uri: &Uri) -> Option<AssetPath> {
    let mut segments = uri.path().strip_prefix("/asset/")?.split('/');
    let place = PlaceId::parse(segments.next()?).ok()?;
    let journey = JourneyId(segments.next()?.parse().ok()?);
    let asset = segments.next()?.to_owned();
    (segments.next().is_none() && mango_design::is_asset_id(&asset)).then_some(AssetPath {
        place,
        journey,
        asset,
    })
}

pub async fn serve<R: Runtime>(app: &AppHandle<R>, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let Some(path) = asset_path(request.uri()) else {
        return status(StatusCode::NOT_FOUND);
    };
    let Ok(connector) = app.state::<Places>().connector(path.place) else {
        return status(StatusCode::NOT_FOUND);
    };
    let fetched = tokio::time::timeout(
        ASSET_TIMEOUT,
        self::request(
            &connector,
            DesignRequest::GetAsset {
                journey: path.journey,
                asset: path.asset,
            },
        ),
    )
    .await;
    match fetched {
        Ok(Ok(DesignResponse::AssetData(data))) => Response::builder()
            .header(header::CONTENT_TYPE, data.asset.mime)
            .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
            .header(
                header::CACHE_CONTROL,
                "private, max-age=31536000, immutable",
            )
            .header(
                header::CONTENT_SECURITY_POLICY,
                "default-src 'none'; sandbox",
            )
            .body(data.bytes)
            .unwrap_or_else(|_| status(StatusCode::INTERNAL_SERVER_ERROR)),
        Ok(Ok(_)) => status(StatusCode::BAD_GATEWAY),
        Ok(Err(_)) => status(StatusCode::NOT_FOUND),
        Err(_) => status(StatusCode::GATEWAY_TIMEOUT),
    }
}

fn status(code: StatusCode) -> Response<Vec<u8>> {
    let mut response = Response::new(Vec::new());
    *response.status_mut() = code;
    response
}

#[derive(Debug, Deserialize)]
pub struct PngFrame {
    name: String,
    data: String,
}

#[cfg_attr(target_os = "ios", allow(dead_code))]
fn file_stem(name: &str) -> String {
    let mut stem = String::with_capacity(name.len());
    for character in name.trim().chars() {
        if character.is_ascii_alphanumeric() || character == '-' || character == '_' {
            stem.push(character.to_ascii_lowercase());
        } else if !stem.ends_with('-') {
            stem.push('-');
        }
    }
    let stem: String = stem.trim_matches('-').chars().take(96).collect();
    if stem.is_empty() {
        "frame".to_owned()
    } else {
        stem
    }
}

#[cfg_attr(target_os = "ios", allow(dead_code))]
fn png_bytes(frame: &PngFrame) -> Result<Vec<u8>, CommandError> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&frame.data)
        .map_err(|_| CommandError::BadInput("frame data is not base64"))?;
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err(CommandError::BadInput("frame data is not a PNG image"));
    }
    Ok(bytes)
}

#[cfg(not(target_os = "ios"))]
fn check_export_count(frames: &[PngFrame]) -> Result<(), CommandError> {
    if frames.is_empty() || frames.len() > MAX_EXPORT_FRAMES {
        return Err(CommandError::BadInput("export 1 to 200 frames at a time"));
    }
    Ok(())
}

#[cfg_attr(target_os = "ios", allow(dead_code))]
fn write_frames(dir: &std::path::Path, frames: &[PngFrame]) -> Result<Vec<String>, CommandError> {
    use std::io::Write;
    let mut saved = Vec::with_capacity(frames.len());
    for frame in frames {
        let bytes = png_bytes(frame)?;
        let stem = file_stem(&frame.name);
        let mut attempt = 0_u32;
        let (path, mut file) = loop {
            let name = if attempt == 0 {
                format!("{stem}.png")
            } else {
                format!("{stem}-{}.png", attempt + 1)
            };
            let path = dir.join(name);
            match std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
            {
                Ok(file) => break (path, file),
                Err(error)
                    if error.kind() == std::io::ErrorKind::AlreadyExists && attempt < 999 =>
                {
                    attempt += 1;
                }
                Err(error) => {
                    return Err(CommandError::Refused(format!(
                        "could not save {}: {error}",
                        path.display()
                    )));
                }
            }
        };
        file.write_all(&bytes)
            .and_then(|()| file.sync_all())
            .map_err(|error| {
                let _ = std::fs::remove_file(&path);
                CommandError::Refused(format!("could not save {}: {error}", path.display()))
            })?;
        saved.push(path.display().to_string());
    }
    Ok(saved)
}

#[cfg(desktop)]
#[tauri::command]
pub async fn design_export_frames_png(
    frames: Vec<PngFrame>,
) -> Result<Option<Vec<String>>, CommandError> {
    check_export_count(&frames)?;
    let Some(folder) = rfd::AsyncFileDialog::new()
        .set_title("Export frames as PNG")
        .pick_folder()
        .await
    else {
        return Ok(None);
    };
    let dir = folder.path().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || write_frames(&dir, &frames))
        .await
        .map_err(|error| CommandError::Refused(error.to_string()))?
        .map(Some)
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn design_export_frames_png(
    app: AppHandle,
    frames: Vec<PngFrame>,
) -> Result<Option<Vec<String>>, CommandError> {
    use tauri_plugin_mango_open::MangoOpenExt;
    check_export_count(&frames)?;
    let dir = crate::open_file::opened_dir(&app)?.join("design");
    let saved = tauri::async_runtime::spawn_blocking(move || {
        let refused = |error: std::io::Error| {
            CommandError::Refused(format!("could not save frames: {error}"))
        };
        match std::fs::remove_dir_all(&dir) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(refused(error)),
        }
        std::fs::create_dir_all(&dir).map_err(refused)?;
        write_frames(&dir, &frames)
    })
    .await
    .map_err(|error| CommandError::Refused(error.to_string()))??;
    let paths: Vec<std::path::PathBuf> = saved.iter().map(std::path::PathBuf::from).collect();
    app.mango_open()
        .share_files(&paths)
        .map_err(|error| CommandError::Refused(error.to_string()))?;
    Ok(None)
}

#[cfg(target_os = "ios")]
#[tauri::command]
pub async fn design_export_frames_png(
    frames: Vec<PngFrame>,
) -> Result<Option<Vec<String>>, CommandError> {
    let _ = frames;
    Err(CommandError::Refused(
        "choosing a folder needs Mango Desktop; share the PNG instead".to_owned(),
    ))
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use base64::Engine;
    use mango_daemon::{DaemonConfig, Services, serve_until};
    use mango_design::DesignService;
    use tokio::sync::oneshot;

    use super::*;
    use crate::test_daemon::NoNetwork;

    fn temp_dir() -> PathBuf {
        use std::fs::DirBuilder;
        use std::os::unix::fs::DirBuilderExt;

        static NEXT: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "mango-design-ipc-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        DirBuilder::new().mode(0o700).create(&dir).unwrap();
        dir
    }

    async fn daemon(services: Services) -> (PathBuf, PathBuf, oneshot::Sender<()>) {
        let dir = temp_dir();
        let socket = dir.join("mango.sock");
        let (stop, stopped) = oneshot::channel();
        let config = DaemonConfig {
            socket: socket.clone(),
            quic_port: None,
        };
        tokio::spawn(async move {
            let _ = serve_until(config, NoNetwork, services, async {
                let _ = stopped.await;
            })
            .await;
        });
        for _ in 0..100 {
            if socket.exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        (dir, socket, stop)
    }

    #[test]
    fn asset_urls_name_a_place_a_journey_and_a_sha256_only() {
        let sha = mango_design::sha256(b"x");
        let uri: Uri = format!("mangodesign://localhost/asset/local/12/{sha}")
            .parse()
            .unwrap();
        assert_eq!(
            asset_path(&uri),
            Some(AssetPath {
                place: PlaceId::parse("local").unwrap(),
                journey: JourneyId(12),
                asset: sha.clone(),
            })
        );
        let windows: Uri = format!("http://mangodesign.localhost/asset/local/12/{sha}")
            .parse()
            .unwrap();
        assert!(asset_path(&windows).is_some());
        for denied in [
            format!("mangodesign://localhost/asset/local/12/{sha}/x"),
            format!("mangodesign://localhost/asset/local/x/{sha}"),
            "mangodesign://localhost/asset/local/12/..%2f..%2fjourneys.sqlite3".to_owned(),
            format!("mangodesign://localhost/frame/local/12/{sha}"),
            format!(
                "mangodesign://localhost/asset/local/12/{}",
                sha.to_uppercase()
            ),
        ] {
            let uri: Uri = denied.parse().unwrap();
            assert_eq!(asset_path(&uri), None, "{denied}");
        }
    }

    #[test]
    fn exported_frames_get_safe_unique_png_names() {
        let dir = temp_dir();
        let png = base64::engine::general_purpose::STANDARD.encode(b"\x89PNG\r\n\x1a\nrest");
        let frame = |name: &str| PngFrame {
            name: name.to_owned(),
            data: png.clone(),
        };
        let saved = write_frames(
            &dir,
            &[
                frame("welcome-light"),
                frame("../../Welcome Light"),
                frame(""),
            ],
        )
        .unwrap();
        let names: Vec<String> = saved
            .iter()
            .map(|path| {
                PathBuf::from(path)
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
        assert_eq!(
            names,
            ["welcome-light.png", "welcome-light-2.png", "frame.png"]
        );
        assert!(
            saved
                .iter()
                .all(|path| PathBuf::from(path).parent() == Some(dir.as_path()))
        );
        assert_eq!(std::fs::read(&saved[0]).unwrap(), b"\x89PNG\r\n\x1a\nrest");
        let jpeg = PngFrame {
            name: "x".to_owned(),
            data: base64::engine::general_purpose::STANDARD.encode([0xff, 0xd8, 0xff]),
        };
        assert!(write_frames(&dir, &[jpeg]).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_old_daemon_without_design_asks_for_an_update_instead_of_failing_the_place() {
        let (dir, socket, stop) = daemon(Services::new()).await;
        let mut client = Client::connect_unix(&socket).await.unwrap();
        match send(&mut client, DesignRequest::ListJourneys).await {
            Err(CommandError::Refused(message)) => assert_eq!(message, OUTDATED),
            other => panic!("{other:?}"),
        }
        drop(client);
        let _ = stop.send(());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn requests_and_errors_cross_the_design_family() {
        let state = temp_dir();
        let services = Services::new()
            .with(DesignService::open(&state.join("design")))
            .unwrap();
        let (dir, socket, stop) = daemon(services).await;
        let mut client = Client::connect_unix(&socket).await.unwrap();
        let listed = send(&mut client, DesignRequest::ListJourneys)
            .await
            .unwrap();
        assert_eq!(
            serde_json::to_value(&listed).unwrap(),
            serde_json::json!({ "journeys": [] })
        );
        match send(&mut client, DesignRequest::GetJourney(JourneyId(999))).await {
            Err(CommandError::Refused(message)) => assert!(message.contains("999"), "{message}"),
            other => panic!("{other:?}"),
        }
        drop(client);
        let _ = stop.send(());
        let _ = std::fs::remove_dir_all(dir);
        let _ = std::fs::remove_dir_all(state);
    }
}
