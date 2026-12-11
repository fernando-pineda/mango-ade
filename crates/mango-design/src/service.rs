use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use mango_daemon::{Caller, EventSink, Service};
use tokio::sync::broadcast;

use crate::document::{Breakpoint, NodeOp};
use crate::family::{
    AssetData, Design, DesignError, DesignEvent, DesignRequest, DesignResponse, NewPage, ProjectId,
};
use crate::repo::Repo;
use crate::store::{self, Store};

const EVENT_CAPACITY: usize = 256;
const AUTO_SNAPSHOT_EVERY_MS: u64 = 30 * 60 * 1000;
const HANDOVER_SNAPSHOT_GAP_MS: u64 = 5 * 60 * 1000;
const MAX_OPS_BYTES: usize = 8 * 1024 * 1024;
const MAX_EVENT_OPS_BYTES: usize = 256 * 1024;
pub const AGENT_ORIGIN: &str = "agent";

pub struct DesignService {
    state: Arc<State>,
}

struct State {
    store: Result<Store, DesignError>,
    git: PathBuf,
    gh: PathBuf,
    events: broadcast::Sender<DesignEvent>,
    agent_edited: Mutex<HashMap<ProjectId, bool>>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|elapsed| u64::try_from(elapsed.as_millis()).ok())
        .unwrap_or_default()
}

impl DesignService {
    pub fn open(dir: &Path) -> Self {
        let store = Store::open(dir);
        if let Err(error) = &store {
            eprintln!("mango design is unavailable: {error}");
        }
        let (events, _) = broadcast::channel(EVENT_CAPACITY);
        Self {
            state: Arc::new(State {
                store,
                git: PathBuf::from("git"),
                gh: PathBuf::from("gh"),
                events,
                agent_edited: Mutex::new(HashMap::new()),
            }),
        }
    }

    pub fn with_gh(mut self, program: PathBuf) -> Self {
        if let Some(state) = Arc::get_mut(&mut self.state) {
            state.gh = program;
        }
        self
    }

    async fn blocking<T: Send + 'static>(
        &self,
        work: impl FnOnce(&State) -> Result<T, DesignError> + Send + 'static,
    ) -> Result<T, DesignError> {
        let state = self.state.clone();
        tokio::task::spawn_blocking(move || work(&state))
            .await
            .map_err(|error| DesignError::Storage(error.to_string()))?
    }

    async fn linked(&self, project: ProjectId) -> Result<Option<Repo>, DesignError> {
        let link = self
            .blocking(move |state| state.store()?.repo(project))
            .await?;
        link.map(|(path, dir)| Repo::open(&path, &dir, &self.state.git, &self.state.gh))
            .transpose()
    }

    async fn repo(&self, project: ProjectId) -> Result<Repo, DesignError> {
        self.linked(project).await?.ok_or_else(|| {
            DesignError::Invalid("link a Git repository to this project first".to_owned())
        })
    }

    async fn repo_status(
        &self,
        repo: &Repo,
        project: ProjectId,
    ) -> Result<DesignResponse, DesignError> {
        let status = repo.status().await?;
        self.state.emit(DesignEvent::RepoChanged(project));
        Ok(DesignResponse::Repo(Some(status)))
    }

    async fn handle_repo(&self, request: DesignRequest) -> Result<DesignResponse, DesignError> {
        match request {
            DesignRequest::GetRepo(project) => match self.linked(project).await? {
                Some(repo) => Ok(DesignResponse::Repo(Some(repo.status().await?))),
                None => Ok(DesignResponse::Repo(None)),
            },
            DesignRequest::LinkRepo { project, path, dir } => {
                let repo = Repo::link(&path, &dir, &self.state.git, &self.state.gh).await?;
                let (root, folder) = (repo.root(), repo.dir());
                self.blocking(move |state| state.store()?.link_repo(project, &root, &folder))
                    .await?;
                self.repo_status(&repo, project).await
            }
            DesignRequest::UnlinkRepo(project) => {
                self.blocking(move |state| state.store()?.unlink_repo(project))
                    .await?;
                self.state.emit(DesignEvent::RepoChanged(project));
                Ok(DesignResponse::Repo(None))
            }
            DesignRequest::ListRepoFiles(project) => Ok(DesignResponse::RepoFiles(
                self.repo(project).await?.files().await?,
            )),
            DesignRequest::ReadRepoFile { project, path } => Ok(DesignResponse::RepoFile(
                self.repo(project).await?.read(&path).await?,
            )),
            DesignRequest::WriteRepoFiles { project, files } => {
                let repo = self.repo(project).await?;
                repo.write(files).await?;
                self.repo_status(&repo, project).await
            }
            DesignRequest::SwitchBranch {
                project,
                branch,
                create,
            } => {
                let repo = self.repo(project).await?;
                repo.switch(&branch, create).await?;
                self.repo_status(&repo, project).await
            }
            DesignRequest::CommitRepo { project, message } => {
                let repo = self.repo(project).await?;
                repo.commit(&message).await?;
                self.repo_status(&repo, project).await
            }
            DesignRequest::PushRepo(project) => {
                let repo = self.repo(project).await?;
                repo.push().await?;
                self.repo_status(&repo, project).await
            }
            DesignRequest::CreatePullRequest {
                project,
                title,
                body,
                base,
            } => {
                let url = self
                    .repo(project)
                    .await?
                    .pull_request(&title, &body, &base)
                    .await?;
                Ok(DesignResponse::PullRequest(url))
            }
            _ => Err(DesignError::Invalid("not a repository request".to_owned())),
        }
    }

    fn watch(&self, project: Option<ProjectId>, events: EventSink<Design>) -> DesignResponse {
        let mut receiver = self.state.events.subscribe();
        tokio::spawn(async move {
            loop {
                let event = tokio::select! {
                    () = events.closed() => return,
                    received = receiver.recv() => match received {
                        Ok(event) if event.concerns(project) => event,
                        Ok(_) => continue,
                        Err(broadcast::error::RecvError::Lagged(_)) => DesignEvent::Resync,
                        Err(broadcast::error::RecvError::Closed) => return,
                    },
                };
                if events.send(event).await.is_err() {
                    return;
                }
            }
        });
        DesignResponse::Done
    }
}

impl Service for DesignService {
    type Family = Design;

    async fn handle(&self, request: DesignRequest, events: EventSink<Design>) -> DesignResponse {
        if let DesignRequest::Watch(project) = request {
            return self.watch(project, events);
        }
        if request.repo_project().is_some() {
            return self
                .handle_repo(request)
                .await
                .unwrap_or_else(DesignResponse::Error);
        }
        let state = self.state.clone();
        match tokio::task::spawn_blocking(move || state.respond(request)).await {
            Ok(response) => response,
            Err(error) => DesignResponse::Error(DesignError::Storage(error.to_string())),
        }
    }

    fn authorize(&self, caller: Caller, request: &DesignRequest) -> Result<(), String> {
        match (caller, request) {
            (Caller::Owner, _) => Ok(()),
            (_, DesignRequest::DeleteProject(_)) => {
                Err("only the owner may delete a design project".to_owned())
            }
            (_, request) if request.owner_only() => {
                Err("only the owner may change a linked repository".to_owned())
            }
            _ => Ok(()),
        }
    }
}

impl State {
    fn store(&self) -> Result<&Store, DesignError> {
        self.store.as_ref().map_err(Clone::clone)
    }

    fn emit(&self, event: DesignEvent) {
        let _ = self.events.send(event);
    }

    fn project_changed(&self, project: ProjectId) -> Result<(), DesignError> {
        self.emit(DesignEvent::ProjectChanged(self.store()?.project(project)?));
        Ok(())
    }

    fn respond(&self, request: DesignRequest) -> DesignResponse {
        self.dispatch(request).unwrap_or_else(DesignResponse::Error)
    }

    fn dispatch(&self, request: DesignRequest) -> Result<DesignResponse, DesignError> {
        let store = self.store()?;
        let now = now_ms();
        Ok(match request {
            DesignRequest::ListProjects => DesignResponse::Projects(store.projects()?),
            DesignRequest::GetProject(project) => DesignResponse::Detail(store.detail(project)?),
            DesignRequest::CreateProject(spec) => {
                let project = store.create_project(spec, now)?;
                let frame = store::starter_frame("desktop", "Desktop", Breakpoint::Desktop);
                store.create_pages(
                    project.id,
                    vec![NewPage {
                        name: "Page 1".to_owned(),
                        index: None,
                        nodes: store::encode_nodes(&[frame])?,
                        placed: true,
                    }],
                    now,
                )?;
                let project = store.project(project.id)?;
                self.emit(DesignEvent::ProjectChanged(project.clone()));
                DesignResponse::Project(project)
            }
            DesignRequest::UpdateProject { project, patch } => {
                let project = store.update_project(project, patch, now)?;
                self.emit(DesignEvent::ProjectChanged(project.clone()));
                DesignResponse::Project(project)
            }
            DesignRequest::DeleteProject(project) => {
                store.delete_project(project)?;
                self.emit(DesignEvent::ProjectDeleted(project));
                DesignResponse::Done
            }
            DesignRequest::GetPages { project, pages } => {
                DesignResponse::Pages(store.pages(project, &pages)?)
            }
            DesignRequest::CreatePages { project, pages } => {
                let reorders = pages.iter().any(|page| page.index.is_some());
                let created = store.create_pages(project, pages, now)?;
                for page in &created {
                    self.emit(DesignEvent::PageChanged {
                        project,
                        page: page.clone(),
                    });
                }
                if reorders {
                    self.emit(DesignEvent::PagesReordered {
                        project,
                        order: store
                            .detail(project)?
                            .pages
                            .into_iter()
                            .map(|page| page.id)
                            .collect(),
                    });
                }
                self.project_changed(project)?;
                DesignResponse::Summaries(created)
            }
            DesignRequest::RenamePage {
                project,
                page,
                name,
            } => {
                let summary = store.rename_page(project, page, &name, now)?;
                self.emit(DesignEvent::PageChanged {
                    project,
                    page: summary.clone(),
                });
                DesignResponse::Summary(summary)
            }
            DesignRequest::MovePage {
                project,
                page,
                index,
            } => {
                let order = store.move_page(project, page, index, now)?;
                self.emit(DesignEvent::PagesReordered { project, order });
                DesignResponse::Done
            }
            DesignRequest::DeletePage { project, page } => {
                let name = store
                    .detail(project)?
                    .pages
                    .into_iter()
                    .find(|summary| summary.id == page)
                    .ok_or(DesignError::UnknownPage(page))?
                    .name;
                store.create_version(project, &format!("Before deleting {name}"), true, now)?;
                store.delete_page(project, page, now)?;
                self.emit(DesignEvent::VersionsChanged(project));
                self.emit(DesignEvent::PageDeleted { project, page });
                self.project_changed(project)?;
                DesignResponse::Done
            }
            DesignRequest::MutateNodes {
                project,
                page,
                origin,
                expected_revision,
                ops,
            } => {
                if ops.len() > MAX_OPS_BYTES {
                    return Err(DesignError::Limit(
                        "send at most 8 MiB of node changes at once".to_owned(),
                    ));
                }
                let parsed: Vec<NodeOp> = serde_json::from_str(&ops)
                    .map_err(|error| DesignError::Invalid(format!("ops: {error}")))?;
                let normalized = serde_json::to_string(&parsed)
                    .map_err(|error| DesignError::Storage(error.to_string()))?;
                self.auto_snapshot(store, project, &origin, now)?;
                let mutation = store.mutate(project, page, expected_revision, parsed, now)?;
                self.emit(DesignEvent::NodesChanged {
                    project,
                    page: mutation.summary.clone(),
                    origin,
                    ops: (normalized.len() <= MAX_EVENT_OPS_BYTES).then_some(normalized),
                });
                DesignResponse::Summary(mutation.summary)
            }
            DesignRequest::ListLibrary(project) => DesignResponse::Library(store.library(project)?),
            DesignRequest::SaveLibraryItem {
                project,
                name,
                category,
                nodes,
            } => {
                let item = store.save_library_item(project, &name, &category, &nodes, now)?;
                self.emit(DesignEvent::LibraryChanged(project));
                DesignResponse::LibraryItem(item)
            }
            DesignRequest::DeleteLibraryItem { project, item } => {
                store.delete_library_item(project, item)?;
                self.emit(DesignEvent::LibraryChanged(project));
                DesignResponse::Done
            }
            DesignRequest::ListAssets(project) => DesignResponse::Assets(store.assets(project)?),
            DesignRequest::AddAsset {
                project,
                name,
                bytes,
            } => {
                let asset = store.add_asset(project, &name, &bytes, now)?;
                self.emit(DesignEvent::AssetsChanged(project));
                DesignResponse::Asset(asset)
            }
            DesignRequest::GetAsset { project, asset } => {
                let (asset, bytes) = store.asset(project, asset)?;
                DesignResponse::AssetData(AssetData { asset, bytes })
            }
            DesignRequest::DeleteAsset { project, asset } => {
                store.delete_asset(project, asset)?;
                self.emit(DesignEvent::AssetsChanged(project));
                DesignResponse::Done
            }
            DesignRequest::ListVersions(project) => {
                DesignResponse::Versions(store.versions(project)?)
            }
            DesignRequest::CreateVersion { project, name } => {
                let version = store.create_version(project, &name, false, now)?;
                self.emit(DesignEvent::VersionsChanged(project));
                DesignResponse::Version(version)
            }
            DesignRequest::RestoreVersion { project, version } => {
                let safety = store.restore_version(project, version, now)?;
                self.agent_edited
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .remove(&project);
                self.emit(DesignEvent::Restored(project));
                self.emit(DesignEvent::VersionsChanged(project));
                self.project_changed(project)?;
                DesignResponse::Version(safety)
            }
            DesignRequest::Watch(_) => DesignResponse::Done,
            _ => {
                return Err(DesignError::Invalid(
                    "repository requests are async".to_owned(),
                ));
            }
        })
    }

    fn auto_snapshot(
        &self,
        store: &Store,
        project: ProjectId,
        origin: &str,
        now: u64,
    ) -> Result<(), DesignError> {
        let agent = origin == AGENT_ORIGIN;
        let previous = self
            .agent_edited
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(project, agent);
        let age = store
            .latest_version_ms(project)?
            .map(|latest| now.saturating_sub(latest));
        let handover = agent
            && previous != Some(true)
            && age.is_none_or(|age| age >= HANDOVER_SNAPSHOT_GAP_MS);
        let stale = age.is_none_or(|age| age >= AUTO_SNAPSHOT_EVERY_MS);
        if handover || stale {
            let name = if handover {
                "Before agent edits"
            } else {
                "Auto-save"
            };
            store.create_version(project, name, true, now)?;
            self.emit(DesignEvent::VersionsChanged(project));
        }
        Ok(())
    }
}
