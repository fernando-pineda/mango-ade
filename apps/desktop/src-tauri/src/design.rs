use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use mango_client::{Client, ClientError};
use mango_design::{Design, DesignEvent, DesignRequest, DesignResponse, ProjectId};
use mango_protocol::{Family, RequestError};
use serde::Serialize;
use tauri::async_runtime::JoinHandle;
use tauri::ipc::Channel;

use crate::place::{CommandError, Connector};

#[cfg(desktop)]
const FIGMA_API: &str = "https://api.figma.com/v1/files/";
#[cfg(desktop)]
const FIGMA_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);
#[cfg(desktop)]
const MAX_FIGMA_BYTES: usize = 32 * 1024 * 1024;

const OUTDATED: &str =
    "Mango on this machine is too old for Design; update it from Settings > Updates";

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
    project: Option<ProjectId>,
    messages: &Channel<WatchMessage>,
) -> Result<(), CommandError> {
    let (response, mut events) = client
        .request_stream::<Design>(DesignRequest::Watch(project))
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
    project: Option<ProjectId>,
    messages: Channel<WatchMessage>,
) -> Result<u64, CommandError> {
    let client = connector.connect().await?;
    let id = watches.next.fetch_add(1, Ordering::Relaxed) + 1;
    let running = Arc::clone(&watches.running);
    let mut guard = watches.running();
    let task = tauri::async_runtime::spawn(async move {
        if let Err(error) = forward(client, project, &messages).await {
            let _ = messages.send(WatchMessage::Closed(error.to_string()));
        }
        lock(&running).remove(&id);
    });
    guard.insert(id, task);
    Ok(id)
}

#[cfg(desktop)]
fn figma_url(file: &str, nodes: Option<&str>) -> Result<String, CommandError> {
    if !(8..=64).contains(&file.len()) || !file.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
        return Err(CommandError::Refused(
            "that is not a Figma file key".to_owned(),
        ));
    }
    match nodes.map(str::trim).filter(|ids| !ids.is_empty()) {
        Some(ids)
            if ids.len() <= 512
                && ids
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || b":;,-".contains(&byte)) =>
        {
            Ok(format!("{FIGMA_API}{file}/nodes?ids={ids}&geometry=paths"))
        }
        Some(_) => Err(CommandError::Refused(
            "those are not Figma node ids".to_owned(),
        )),
        None => Ok(format!("{FIGMA_API}{file}?geometry=paths")),
    }
}

#[cfg(mobile)]
#[tauri::command]
pub async fn design_figma_fetch(
    file: String,
    nodes: Option<String>,
    token: String,
) -> Result<String, CommandError> {
    let _ = (file, nodes, token);
    Err(CommandError::Refused(
        "Figma import needs Mango Desktop".to_owned(),
    ))
}

#[cfg(desktop)]
#[tauri::command]
pub async fn design_figma_fetch(
    file: String,
    nodes: Option<String>,
    token: String,
) -> Result<String, CommandError> {
    let url = figma_url(&file, nodes.as_deref())?;
    let token = token.trim();
    if token.is_empty() || token.len() > 256 || !token.bytes().all(|byte| byte.is_ascii_graphic()) {
        return Err(CommandError::Refused(
            "enter a Figma personal access token".to_owned(),
        ));
    }
    let failed =
        |error: reqwest::Error| CommandError::Refused(format!("Figma did not answer: {error}"));
    let client = reqwest::Client::builder()
        .user_agent(format!("mango-desktop/{}", env!("CARGO_PKG_VERSION")))
        .timeout(FIGMA_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(failed)?;
    let mut response = client
        .get(url)
        .header("X-Figma-Token", token)
        .send()
        .await
        .map_err(failed)?;
    let status = response.status();
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(failed)? {
        if body.len() + chunk.len() > MAX_FIGMA_BYTES {
            return Err(CommandError::Refused(
                "the Figma file is larger than 32 MiB; import a frame by its node id".to_owned(),
            ));
        }
        body.extend_from_slice(&chunk);
    }
    let text = String::from_utf8_lossy(&body).into_owned();
    if !status.is_success() {
        return Err(CommandError::Refused(format!(
            "Figma answered {status}: {}",
            text.chars().take(300).collect::<String>()
        )));
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use mango_daemon::{DaemonConfig, Services, serve_until};
    use mango_design::{DesignService, ProjectSpec};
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
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        (dir, socket, stop)
    }

    #[test]
    fn figma_urls_accept_only_keys_and_node_ids() {
        assert_eq!(
            figma_url("AbC123xyz0", None).unwrap(),
            "https://api.figma.com/v1/files/AbC123xyz0?geometry=paths"
        );
        assert_eq!(
            figma_url("AbC123xyz0", Some("1:2,3-4")).unwrap(),
            "https://api.figma.com/v1/files/AbC123xyz0/nodes?ids=1:2,3-4&geometry=paths"
        );
        assert!(figma_url("../../me", None).is_err());
        assert!(figma_url("AbC123xyz0", Some("1:2&x=y")).is_err());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_old_daemon_without_design_asks_for_an_update_instead_of_failing_the_place() {
        let (dir, socket, stop) = daemon(Services::new()).await;
        let mut client = Client::connect_unix(&socket).await.unwrap();
        match send(&mut client, DesignRequest::ListProjects).await {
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
        let created = send(
            &mut client,
            DesignRequest::CreateProject(ProjectSpec {
                name: "Shell".to_owned(),
                description: String::new(),
            }),
        )
        .await
        .unwrap();
        assert!(matches!(created, DesignResponse::Project(ref project) if project.page_count == 1));
        let json = serde_json::to_value(&created).unwrap();
        assert_eq!(json["project"]["pageCount"], 1);
        match send(&mut client, DesignRequest::GetProject(ProjectId(999))).await {
            Err(CommandError::Refused(message)) => assert!(message.contains("999"), "{message}"),
            other => panic!("{other:?}"),
        }
        drop(client);
        let _ = stop.send(());
        let _ = std::fs::remove_dir_all(dir);
        let _ = std::fs::remove_dir_all(state);
    }
}
