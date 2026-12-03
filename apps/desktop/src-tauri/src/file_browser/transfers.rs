use std::collections::{BTreeMap, HashSet};
use std::os::unix::ffi::OsStrExt;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, SystemTime};

use mango_client::{Client, ClientError};
use mango_files::family::{
    Entry, EntryKind, Files, FilesError, FilesRequest, FilesResponse, MAX_CHUNK, UploadId,
    UploadStatus,
};
use serde::Serialize;
use tokio::fs::{File, OpenOptions};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt, SeekFrom};
use tokio::sync::Semaphore;
use tokio::task::AbortHandle;

use crate::config::PlaceId;
use crate::files::refused;
use crate::place::{CommandError, Connector};

pub const RETRY_DELAY: Duration = Duration::from_secs(2);
const PROGRESS_STEPS: u64 = 100;
const PARALLEL_TRANSFERS: usize = 3;
const MAX_LINKS: usize = 40;

pub type PublishTransfer = Arc<dyn Fn(&TransferDto) + Send + Sync>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    Upload,
    Download,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum TransferState {
    Queued,
    Running,
    Interrupted { reason: String },
    Done,
    Failed { reason: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferDto {
    pub id: u64,
    pub place: PlaceId,
    pub direction: Direction,
    pub name: String,
    pub local: String,
    pub remote: String,
    pub transferred: u64,
    pub size: u64,
    pub state: TransferState,
}

enum Leftover {
    Nothing,
    Upload(UploadId),
    Partial(PathBuf),
}

struct Tracked {
    dto: TransferDto,
    connector: Connector,
    task: Option<AbortHandle>,
    leftover: Leftover,
    reserved: Option<PathBuf>,
    published: u64,
}

#[derive(Default)]
struct Board {
    next_id: u64,
    tracked: BTreeMap<u64, Tracked>,
    reserved: HashSet<PathBuf>,
}

impl Board {
    fn forget(&mut self, id: u64) -> Option<Tracked> {
        let tracked = self.tracked.remove(&id)?;
        if let Some(path) = &tracked.reserved {
            self.reserved.remove(path);
        }
        Some(tracked)
    }

    fn release(&mut self, id: u64) {
        let reserved = self
            .tracked
            .get_mut(&id)
            .and_then(|tracked| tracked.reserved.take());
        if let Some(path) = reserved {
            self.reserved.remove(&path);
        }
    }
}

#[derive(Clone)]
pub struct Transfers {
    board: Arc<Mutex<Board>>,
    publish: PublishTransfer,
    slots: Arc<Semaphore>,
}

struct Upload {
    source: PathBuf,
    dir: PathBuf,
    name: String,
    version: Option<(u64, SystemTime)>,
    upload: Option<UploadId>,
    committing: bool,
}

struct Download {
    remote: PathBuf,
    name: String,
    downloads: PathBuf,
    partial: PathBuf,
    version: Option<(u64, i64)>,
}

enum Work {
    Upload(Upload),
    Download(Download),
}

enum Stop {
    Interrupted(String),
    Failed(String),
}

impl From<ClientError> for Stop {
    fn from(error: ClientError) -> Self {
        match error {
            ClientError::Unreachable { .. }
            | ClientError::Quic(_)
            | ClientError::Io(_)
            | ClientError::Closed => Stop::Interrupted(error.to_string()),
            _ => Stop::Failed(error.to_string()),
        }
    }
}

impl From<std::io::Error> for Stop {
    fn from(error: std::io::Error) -> Self {
        Stop::Failed(error.to_string())
    }
}

impl std::fmt::Display for Stop {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Stop::Interrupted(reason) | Stop::Failed(reason) => formatter.write_str(reason),
        }
    }
}

fn rejected(error: &FilesError) -> Stop {
    Stop::Failed(refused(error).to_string())
}

fn unexpected() -> Stop {
    Stop::Failed("the daemon sent an unexpected response".to_owned())
}

impl Transfers {
    pub fn new(publish: PublishTransfer) -> Self {
        Self {
            board: Arc::default(),
            publish,
            slots: Arc::new(Semaphore::new(PARALLEL_TRANSFERS)),
        }
    }

    pub fn list(&self) -> Vec<TransferDto> {
        self.lock()
            .tracked
            .values()
            .map(|tracked| tracked.dto.clone())
            .collect()
    }

    pub async fn upload(
        &self,
        place: PlaceId,
        connector: &Connector,
        sources: Vec<PathBuf>,
        dir: PathBuf,
    ) {
        for source in sources {
            let Some(name) = transfer_name(&source) else {
                let dto = self.blank(place.clone(), Direction::Upload, &source.to_string_lossy());
                self.fail_at_once(connector, dto, "the path does not name a file");
                continue;
            };
            let mut dto = self.blank(place.clone(), Direction::Upload, &name);
            dto.local = source.to_string_lossy().into_owned();
            dto.remote = dir.join(&name).to_string_lossy().into_owned();
            match tokio::fs::metadata(&source).await {
                Ok(metadata) if metadata.is_file() => {
                    dto.size = metadata.len();
                    let upload = Upload {
                        source,
                        dir: dir.clone(),
                        name,
                        version: None,
                        upload: None,
                        committing: false,
                    };
                    self.start(connector, dto, Work::Upload(upload));
                }
                Ok(metadata) if metadata.is_dir() => {
                    self.fail_at_once(connector, dto, "folders are not uploaded");
                }
                Ok(_) => self.fail_at_once(connector, dto, "not a regular file"),
                Err(error) => self.fail_at_once(connector, dto, &error.to_string()),
            }
        }
    }

    pub fn download(
        &self,
        place: PlaceId,
        connector: &Connector,
        remote: PathBuf,
        downloads: PathBuf,
    ) -> Result<(), CommandError> {
        let name = transfer_name(&remote)
            .ok_or(CommandError::BadInput("the path does not name a file"))?;
        let mut dto = self.blank(place, Direction::Download, &name);
        dto.remote = remote.to_string_lossy().into_owned();
        let partial = downloads.join(format!("{name}.{}.mango-download", dto.id));
        dto.local = partial.to_string_lossy().into_owned();
        let download = Download {
            remote,
            name,
            downloads,
            partial,
            version: None,
        };
        self.start(connector, dto, Work::Download(download));
        Ok(())
    }

    pub fn remove(&self, id: u64) {
        let Some(tracked) = self.lock().forget(id) else {
            return;
        };
        if let Some(task) = tracked.task {
            task.abort();
        }
        Self::discard(tracked.connector, tracked.leftover);
    }

    fn blank(&self, place: PlaceId, direction: Direction, name: &str) -> TransferDto {
        let mut board = self.lock();
        board.next_id += 1;
        TransferDto {
            id: board.next_id,
            place,
            direction,
            name: name.to_owned(),
            local: String::new(),
            remote: String::new(),
            transferred: 0,
            size: 0,
            state: TransferState::Queued,
        }
    }

    fn track(&self, connector: &Connector, dto: TransferDto, leftover: Leftover) {
        (self.publish)(&dto);
        let tracked = Tracked {
            dto,
            connector: connector.clone(),
            task: None,
            leftover,
            reserved: None,
            published: 0,
        };
        self.lock().tracked.insert(tracked.dto.id, tracked);
    }

    fn fail_at_once(&self, connector: &Connector, mut dto: TransferDto, reason: &str) {
        dto.state = TransferState::Failed {
            reason: reason.to_owned(),
        };
        self.track(connector, dto, Leftover::Nothing);
    }

    fn start(&self, connector: &Connector, dto: TransferDto, work: Work) {
        let id = dto.id;
        let leftover = match &work {
            Work::Upload(_) => Leftover::Nothing,
            Work::Download(download) => Leftover::Partial(download.partial.clone()),
        };
        self.track(connector, dto, leftover);
        let job = Job {
            id,
            transfers: self.clone(),
            connector: connector.clone(),
        };
        let task = tokio::spawn(job.run(work)).abort_handle();
        if let Some(tracked) = self.lock().tracked.get_mut(&id) {
            tracked.task = Some(task);
        }
    }

    fn discard(connector: Connector, leftover: Leftover) {
        match leftover {
            Leftover::Nothing => {}
            Leftover::Upload(upload) => {
                tokio::spawn(async move {
                    if let Err(error) = abort_upload(&connector, upload).await {
                        eprintln!("upload {} not aborted on the host: {error}", upload.0);
                    }
                });
            }
            Leftover::Partial(partial) => {
                tokio::spawn(async move {
                    if let Err(error) = tokio::fs::remove_file(&partial).await
                        && error.kind() != std::io::ErrorKind::NotFound
                    {
                        eprintln!(
                            "partial download {} not removed: {error}",
                            partial.display()
                        );
                    }
                });
            }
        }
    }

    fn update(&self, id: u64, change: impl FnOnce(&mut Tracked)) {
        let dto = {
            let mut board = self.lock();
            let Some(tracked) = board.tracked.get_mut(&id) else {
                return;
            };
            change(tracked);
            tracked.published = tracked.dto.transferred;
            tracked.dto.clone()
        };
        (self.publish)(&dto);
    }

    fn progress(&self, id: u64, transferred: u64) {
        let dto = {
            let mut board = self.lock();
            let Some(tracked) = board.tracked.get_mut(&id) else {
                return;
            };
            tracked.dto.transferred = transferred;
            let step = (tracked.dto.size / PROGRESS_STEPS).max(u64::from(MAX_CHUNK));
            if transferred < tracked.dto.size
                && transferred - tracked.published.min(transferred) < step
            {
                return;
            }
            tracked.published = transferred;
            tracked.dto.clone()
        };
        (self.publish)(&dto);
    }

    fn reserved(&self, id: u64) -> Option<PathBuf> {
        self.lock().tracked.get(&id)?.reserved.clone()
    }

    async fn reserve_remote(
        &self,
        id: u64,
        client: &mut Client,
        dir: &Path,
        name: &str,
    ) -> Result<PathBuf, Stop> {
        let mut copy = 0;
        loop {
            let path = dir.join(numbered(name, copy));
            copy += 1;
            if self.lock().reserved.contains(&path) || stat(client, path.clone()).await?.is_some() {
                continue;
            }
            let mut guard = self.lock();
            let board = &mut *guard;
            let Some(tracked) = board.tracked.get_mut(&id) else {
                return Err(Stop::Failed("the transfer was removed".to_owned()));
            };
            if board.reserved.insert(path.clone()) {
                tracked.reserved = Some(path.clone());
                return Ok(path);
            }
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Board> {
        self.board.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

struct Job {
    id: u64,
    transfers: Transfers,
    connector: Connector,
}

impl Job {
    async fn run(self, mut work: Work) {
        let _slot = Arc::clone(&self.transfers.slots)
            .acquire_owned()
            .await
            .expect("transfer slots are never closed");
        loop {
            self.set_state(TransferState::Running);
            let attempt = match &mut work {
                Work::Upload(upload) => self.upload(upload).await,
                Work::Download(download) => self.download(download).await,
            };
            match attempt {
                Ok(()) => {
                    self.transfers.update(self.id, |tracked| {
                        tracked.dto.state = TransferState::Done;
                        tracked.leftover = Leftover::Nothing;
                    });
                    self.transfers.lock().release(self.id);
                    return;
                }
                Err(Stop::Failed(reason)) => {
                    let mut leftover = Leftover::Nothing;
                    self.transfers.update(self.id, |tracked| {
                        tracked.dto.state = TransferState::Failed { reason };
                        leftover = std::mem::replace(&mut tracked.leftover, Leftover::Nothing);
                    });
                    Transfers::discard(self.connector.clone(), leftover);
                    self.transfers.lock().release(self.id);
                    return;
                }
                Err(Stop::Interrupted(reason)) => {
                    self.set_state(TransferState::Interrupted { reason });
                    tokio::time::sleep(RETRY_DELAY).await;
                }
            }
        }
    }

    fn set_state(&self, state: TransferState) {
        self.transfers
            .update(self.id, |tracked| tracked.dto.state = state);
    }

    fn progress(&self, transferred: u64) {
        self.transfers.progress(self.id, transferred);
    }

    async fn upload(&self, work: &mut Upload) -> Result<(), Stop> {
        let mut client = self.connector.connect().await?;
        let version = local_version(&work.source).await?;
        if work.version != Some(version) {
            if let Some(stale) = work.upload.take() {
                abort_on(&mut client, stale).await?;
            }
            work.version = Some(version);
            work.committing = false;
            self.transfers
                .update(self.id, |tracked| tracked.dto.size = version.0);
        }
        let size = version.0;
        let resumed = match work.upload {
            Some(upload) => upload_status(&mut client, upload).await?,
            None => None,
        };
        if resumed.is_none() && work.committing {
            if let Some(path) = self.transfers.reserved(self.id)
                && stat(&mut client, path)
                    .await?
                    .is_some_and(|entry| entry.size == size)
            {
                return Ok(());
            }
            work.committing = false;
        }
        let status = match resumed {
            Some(status) => status,
            None => self.begin_upload(&mut client, work).await?,
        };
        let mut file = File::open(&work.source).await?;
        let mut offset = status.received;
        file.seek(SeekFrom::Start(offset)).await?;
        self.progress(offset);
        let mut buffer = vec![0; MAX_CHUNK as usize];
        while offset < size {
            let length = (size - offset).min(u64::from(MAX_CHUNK)) as usize;
            file.read_exact(&mut buffer[..length])
                .await
                .map_err(|error| match error.kind() {
                    std::io::ErrorKind::UnexpectedEof => {
                        Stop::Interrupted("the file changed on the Mac".to_owned())
                    }
                    _ => error.into(),
                })?;
            let request = FilesRequest::UploadChunk {
                upload: status.upload,
                offset,
                bytes: buffer[..length].to_vec(),
            };
            match client.request::<Files>(request).await? {
                FilesResponse::Upload(accepted) => offset = accepted.received,
                FilesResponse::Error(FilesError::OffsetMismatch { received }) => {
                    offset = received;
                    file.seek(SeekFrom::Start(offset)).await?;
                }
                FilesResponse::Error(error) => return Err(rejected(&error)),
                _ => return Err(unexpected()),
            }
            self.progress(offset);
        }
        if local_version(&work.source).await? != version {
            return Err(Stop::Interrupted("the file changed on the Mac".to_owned()));
        }
        if stat(&mut client, status.path.clone()).await?.is_some() {
            return Err(Stop::Failed(format!(
                "{} was created on the host during the upload",
                status.path.display()
            )));
        }
        let commit = FilesRequest::UploadCommit {
            upload: status.upload,
        };
        work.committing = true;
        match client.request::<Files>(commit).await? {
            FilesResponse::Entry(_) => Ok(()),
            FilesResponse::Error(error) => Err(rejected(&error)),
            _ => Err(unexpected()),
        }
    }

    async fn begin_upload(
        &self,
        client: &mut Client,
        work: &mut Upload,
    ) -> Result<UploadStatus, Stop> {
        let path = match self.transfers.reserved(self.id) {
            Some(path) => path,
            None => {
                self.transfers
                    .reserve_remote(self.id, client, &work.dir, &work.name)
                    .await?
            }
        };
        let size = work.version.map_or(0, |(size, _)| size);
        let begin = FilesRequest::UploadBegin {
            path: path.clone(),
            size,
        };
        let status = match client.request::<Files>(begin).await? {
            FilesResponse::Upload(status) => status,
            FilesResponse::Error(error) => return Err(rejected(&error)),
            _ => return Err(unexpected()),
        };
        work.upload = Some(status.upload);
        self.transfers.update(self.id, |tracked| {
            tracked.dto.remote = path.to_string_lossy().into_owned();
            tracked.leftover = Leftover::Upload(status.upload);
        });
        Ok(status)
    }

    async fn download(&self, work: &mut Download) -> Result<(), Stop> {
        let mut client = self.connector.connect().await?;
        let (source, entry) = regular_file(&mut client, work.remote.clone()).await?;
        let version = (entry.size, entry.modified_ms);
        let mut file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(false)
            .open(&work.partial)
            .await?;
        let mut offset = file.metadata().await?.len();
        if work.version != Some(version) || offset > entry.size {
            file.set_len(0).await?;
            offset = 0;
        }
        work.version = Some(version);
        file.seek(SeekFrom::Start(offset)).await?;
        self.transfers.update(self.id, |tracked| {
            tracked.dto.size = entry.size;
            tracked.dto.transferred = offset;
        });
        while offset < entry.size {
            let request = FilesRequest::Read {
                path: source.clone(),
                offset,
                length: (entry.size - offset).min(u64::from(MAX_CHUNK)) as u32,
            };
            let chunk = match client.request::<Files>(request).await? {
                FilesResponse::Chunk(chunk) => chunk,
                FilesResponse::Error(error) => return Err(rejected(&error)),
                _ => return Err(unexpected()),
            };
            if chunk.is_empty() {
                return Err(Stop::Interrupted("the file changed on the host".to_owned()));
            }
            file.write_all(&chunk).await?;
            file.flush().await?;
            offset += chunk.len() as u64;
            self.progress(offset);
        }
        file.sync_all().await?;
        let target = publish_download(&work.partial, &work.downloads, &work.name).await?;
        self.transfers.update(self.id, |tracked| {
            tracked.dto.local = target.to_string_lossy().into_owned();
        });
        Ok(())
    }
}

async fn upload_status(
    client: &mut Client,
    upload: UploadId,
) -> Result<Option<UploadStatus>, Stop> {
    match client
        .request::<Files>(FilesRequest::UploadStatus { upload })
        .await?
    {
        FilesResponse::Upload(status) => Ok(Some(status)),
        FilesResponse::Error(FilesError::UnknownUpload) => Ok(None),
        FilesResponse::Error(error) => Err(rejected(&error)),
        _ => Err(unexpected()),
    }
}

async fn abort_upload(connector: &Connector, upload: UploadId) -> Result<(), Stop> {
    abort_on(&mut connector.connect().await?, upload).await
}

async fn abort_on(client: &mut Client, upload: UploadId) -> Result<(), Stop> {
    match client
        .request::<Files>(FilesRequest::UploadAbort { upload })
        .await?
    {
        FilesResponse::Aborted | FilesResponse::Error(FilesError::UnknownUpload) => Ok(()),
        FilesResponse::Error(error) => Err(rejected(&error)),
        _ => Err(unexpected()),
    }
}

async fn local_version(path: &Path) -> Result<(u64, SystemTime), Stop> {
    let metadata = tokio::fs::metadata(path).await?;
    Ok((metadata.len(), metadata.modified()?))
}

async fn stat(client: &mut Client, path: PathBuf) -> Result<Option<Entry>, Stop> {
    match client.request::<Files>(FilesRequest::Stat { path }).await? {
        FilesResponse::Entry(entry) => Ok(Some(entry)),
        FilesResponse::Error(FilesError::NotFound) => Ok(None),
        FilesResponse::Error(error) => Err(rejected(&error)),
        _ => Err(unexpected()),
    }
}

async fn regular_file(client: &mut Client, mut path: PathBuf) -> Result<(PathBuf, Entry), Stop> {
    for _ in 0..MAX_LINKS {
        let Some(entry) = stat(client, path.clone()).await? else {
            return Err(rejected(&FilesError::NotFound));
        };
        match &entry.kind {
            EntryKind::File => return Ok((path, entry)),
            EntryKind::Symlink { target } => {
                path = path
                    .parent()
                    .map_or_else(|| target.clone(), |dir| dir.join(target));
            }
            EntryKind::Directory => return Err(rejected(&FilesError::IsADirectory)),
            EntryKind::Special => return Err(rejected(&FilesError::SpecialFile)),
        }
    }
    Err(Stop::Failed("too many levels of symbolic links".to_owned()))
}

async fn publish_download(partial: &Path, dir: &Path, name: &str) -> Result<PathBuf, Stop> {
    let mut copy = 0;
    loop {
        let target = dir.join(numbered(name, copy));
        match tokio::fs::hard_link(partial, &target).await {
            Ok(()) => {
                tokio::fs::remove_file(partial).await?;
                return Ok(target);
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => copy += 1,
            Err(error) => return Err(error.into()),
        }
    }
}

pub fn numbered(name: &str, copy: u32) -> String {
    if copy == 0 {
        return name.to_owned();
    }
    match name.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() && !extension.is_empty() => {
            format!("{stem} ({copy}).{extension}")
        }
        _ => format!("{name} ({copy})"),
    }
}

pub fn transfer_name(path: &Path) -> Option<String> {
    let bytes = path.as_os_str().as_bytes();
    if bytes.ends_with(b"/") || bytes.ends_with(b"/.") {
        return None;
    }
    match path.components().next_back()? {
        Component::Normal(name) => Some(name.to_string_lossy().into_owned()),
        _ => None,
    }
}
