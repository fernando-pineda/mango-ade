use std::fs::DirBuilder;
use std::net::SocketAddr;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use mango_client::Client;
use mango_daemon::{DaemonConfig, DaemonError, Services, serve_until};
use mango_files::FilesService;
use mango_files::family::{Files, FilesRequest, FilesResponse, UploadId};
use mango_transport::{IdentityError, IdentitySource, LocalNode, UserId};
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

const WAIT_STEP: Duration = Duration::from_millis(10);
const WAIT_STEPS: usize = 500;

struct NoNetwork;

impl IdentitySource for NoNetwork {
    async fn local(&self) -> Result<LocalNode, IdentityError> {
        Err(IdentityError::NotRunning("Stopped".to_owned()))
    }

    async fn whois(&self, _peer: SocketAddr) -> Result<Option<UserId>, IdentityError> {
        Ok(None)
    }
}

pub struct TempDir(PathBuf);

impl TempDir {
    pub fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let name = format!(
            "mango-files-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        );
        let path = std::env::temp_dir().join(name);
        DirBuilder::new().mode(0o700).create(&path).unwrap();
        Self(path)
    }

    pub fn path(&self) -> &Path {
        &self.0
    }

    pub fn join(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.0).unwrap();
    }
}

pub struct Daemon {
    socket: PathBuf,
    shutdown: Option<oneshot::Sender<()>>,
    task: Option<JoinHandle<Result<(), DaemonError>>>,
    _dir: TempDir,
}

impl Daemon {
    pub async fn start(state: &Path) -> Self {
        let dir = TempDir::new();
        let socket = dir.join("mango.sock");
        let services = Services::new()
            .with(FilesService::open(state).unwrap())
            .unwrap();
        let (shutdown, stopped) = oneshot::channel();
        let config = DaemonConfig {
            socket: socket.clone(),
            quic_port: None,
        };
        let task = tokio::spawn(serve_until(config, NoNetwork, services, async {
            stopped.await.unwrap();
        }));
        wait_until(|| socket.exists()).await;
        Self {
            socket,
            shutdown: Some(shutdown),
            task: Some(task),
            _dir: dir,
        }
    }

    pub async fn connect(&self) -> FilesClient {
        FilesClient(Client::connect_unix(&self.socket).await.unwrap())
    }

    pub async fn stop(mut self) {
        self.shutdown.take().unwrap().send(()).unwrap();
        self.task.take().unwrap().await.unwrap().unwrap();
    }
}

pub struct FilesClient(Client);

impl FilesClient {
    pub async fn call(&mut self, request: FilesRequest) -> FilesResponse {
        self.0.request::<Files>(request).await.unwrap()
    }
}

pub struct Host {
    pub work: TempDir,
    pub state: TempDir,
    pub daemon: Daemon,
    pub client: FilesClient,
}

impl Host {
    pub async fn start() -> Self {
        let state = TempDir::new();
        let daemon = Daemon::start(state.path()).await;
        let client = daemon.connect().await;
        Self {
            work: TempDir::new(),
            state,
            daemon,
            client,
        }
    }

    pub async fn call(&mut self, request: FilesRequest) -> FilesResponse {
        self.client.call(request).await
    }

    pub async fn assert_still_serving(&mut self) {
        assert_eq!(
            self.call(FilesRequest::Home).await,
            FilesResponse::Home(std::env::home_dir().unwrap())
        );
    }

    pub async fn start_upload(&mut self, path: &Path, size: u64) -> UploadId {
        match self.call(begin(path, size)).await {
            FilesResponse::Upload(status) => status.upload,
            other => panic!("upload begin failed: {other:?}"),
        }
    }

    pub async fn send(&mut self, upload: UploadId, offset: u64, bytes: &[u8]) {
        let response = self.call(chunk(upload, offset, bytes)).await;
        assert!(matches!(response, FilesResponse::Upload(_)), "{response:?}");
    }

    pub async fn reconnect(&mut self) {
        self.client = self.daemon.connect().await;
    }

    pub async fn restart(self) -> Self {
        let Self {
            work,
            state,
            daemon,
            client,
        } = self;
        drop(client);
        daemon.stop().await;
        let daemon = Daemon::start(state.path()).await;
        let client = daemon.connect().await;
        Self {
            work,
            state,
            daemon,
            client,
        }
    }
}

pub fn read(path: &Path, offset: u64, length: u32) -> FilesRequest {
    FilesRequest::Read {
        path: path.to_owned(),
        offset,
        length,
    }
}

pub fn begin(path: &Path, size: u64) -> FilesRequest {
    FilesRequest::UploadBegin {
        path: path.to_owned(),
        size,
    }
}

pub fn chunk(upload: UploadId, offset: u64, bytes: &[u8]) -> FilesRequest {
    FilesRequest::UploadChunk {
        upload,
        offset,
        bytes: bytes.to_vec(),
    }
}

pub async fn wait_until(mut ready: impl FnMut() -> bool) {
    for _ in 0..WAIT_STEPS {
        if ready() {
            return;
        }
        tokio::time::sleep(WAIT_STEP).await;
    }
    panic!("condition not reached");
}
