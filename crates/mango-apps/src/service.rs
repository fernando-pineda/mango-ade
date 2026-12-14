use std::collections::{BTreeMap, HashMap};
use std::io;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};

use mango_daemon::{Caller, EventSink, Service};
use mango_protocol::apps::{AppManifest, Apps, AppsError, AppsEvent, AppsRequest, AppsResponse};
use tokio::sync::{RwLock, broadcast};

use crate::backend::{BackendEnv, Backends, Files, InheritedEnv};
use crate::store::{Store, validate_slug};

const EVENT_BUFFER: usize = 64;
const PUSH_BUFFER: usize = 256;

#[derive(Debug, thiserror::Error)]
#[error("cannot open the apps folder {path}: {source}")]
pub struct OpenError {
    path: String,
    source: io::Error,
}

#[derive(Clone)]
pub struct AppsService {
    shared: Arc<Shared>,
}

struct Shared {
    store: Store,
    manifests: Mutex<BTreeMap<String, mango_protocol::apps::AppManifest>>,
    locks: Mutex<HashMap<String, Arc<RwLock<()>>>>,
    events: broadcast::Sender<AppsEvent>,
    pushes: broadcast::Sender<AppsEvent>,
    backends: Backends,
}

impl AppsService {
    pub fn open(root: &Path) -> Result<Self, OpenError> {
        Self::open_with_env(root, InheritedEnv)
    }

    pub fn open_with_env(root: &Path, env: impl BackendEnv) -> Result<Self, OpenError> {
        let failed = |source| OpenError {
            path: root.display().to_string(),
            source,
        };
        let store = Store::open(root).map_err(failed)?;
        let manifests = store.load_all().map_err(failed)?;
        let events = broadcast::channel(EVENT_BUFFER).0;
        let pushes = broadcast::channel(PUSH_BUFFER).0;
        let backends = Backends::new(
            root.to_owned(),
            Box::new(env),
            events.clone(),
            pushes.clone(),
        );
        let resumed: Vec<AppManifest> = manifests
            .values()
            .filter(|manifest| manifest.has_backend)
            .cloned()
            .collect();
        let service = Self {
            shared: Arc::new(Shared {
                store,
                manifests: Mutex::new(manifests),
                locks: Mutex::new(HashMap::new()),
                events,
                pushes,
                backends,
            }),
        };
        for manifest in resumed {
            service.shared.backends.register(&manifest.slug);
            let service = service.clone();
            tokio::spawn(async move {
                let slug = manifest.slug.clone();
                let lock = service.shared.lock(&slug);
                let _exclusive = lock.write().await;
                let read = slug.clone();
                match service
                    .blocking(move |store| store.backend_files(&read))
                    .await
                {
                    Ok(files) => {
                        service
                            .shared
                            .backends
                            .sync(&slug, manifest.background, files, true)
                            .await;
                    }
                    Err(error) => eprintln!("cannot resume the backend of {slug}: {error}"),
                }
            });
        }
        Ok(service)
    }

    async fn respond(
        &self,
        request: AppsRequest,
        events: EventSink<Apps>,
    ) -> Result<AppsResponse, AppsError> {
        match request {
            AppsRequest::List => Ok(AppsResponse::Apps(
                self.shared.manifests().values().cloned().collect(),
            )),
            AppsRequest::Watch => Ok(self.watch(events)),
            AppsRequest::Get { slug, contents } => self
                .read(&slug.clone(), move |store| {
                    let files = store.files(&slug)?;
                    let contents = if contents {
                        store.contents(&slug)?
                    } else {
                        Vec::new()
                    };
                    Ok((slug, files, contents))
                })
                .await
                .and_then(|(slug, files, contents)| {
                    let manifest = self
                        .shared
                        .manifests()
                        .get(&slug)
                        .cloned()
                        .ok_or(AppsError::UnknownApp(slug))?;
                    Ok(AppsResponse::App {
                        manifest,
                        files,
                        contents,
                    })
                }),
            AppsRequest::File { slug, path } => self
                .read(&slug.clone(), move |store| store.file(&slug, &path))
                .await
                .map(AppsResponse::File),
            AppsRequest::FileRange {
                slug,
                path,
                offset,
                length,
            } => self
                .read(&slug.clone(), move |store| {
                    store.file_range(&slug, &path, offset, length)
                })
                .await
                .map(|(size, generation, data)| AppsResponse::FileRange {
                    size,
                    generation,
                    data,
                }),
            AppsRequest::BeginUpload { size } => {
                let upload = self
                    .blocking(move |store| store.uploads().begin(size))
                    .await?;
                let shared = self.shared.clone();
                let abandoned = upload.clone();
                tokio::spawn(async move {
                    events.closed().await;
                    shared.store.uploads().discard(&[abandoned]);
                });
                Ok(AppsResponse::Upload(upload))
            }
            AppsRequest::UploadChunk {
                upload,
                offset,
                data,
            } => self
                .blocking(move |store| store.uploads().chunk(&upload, offset, &data))
                .await
                .map(|()| AppsResponse::Accepted),
            AppsRequest::DiscardUploads { uploads } => self
                .blocking(move |store| {
                    store.uploads().discard(&uploads);
                    Ok(())
                })
                .await
                .map(|()| AppsResponse::Accepted),
            AppsRequest::KvList { slug } => self
                .read(&slug.clone(), move |store| store.kv_list(&slug))
                .await
                .map(AppsResponse::Kv),
            AppsRequest::KvGet { slug, key } => self
                .read(&slug.clone(), move |store| store.kv_get(&slug, &key))
                .await
                .map(AppsResponse::Value),
            AppsRequest::Create {
                draft,
                created_by_bot,
            } => {
                self.commit(&draft.slug.clone(), move |store| {
                    store.create(draft, created_by_bot)
                })
                .await
            }
            AppsRequest::Update { slug, patch } => {
                self.commit(&slug.clone(), move |store| store.update(&slug, patch))
                    .await
            }
            AppsRequest::Delete { slug } => {
                let removed = slug.clone();
                validate_slug(&removed)?;
                let lock = self.shared.lock(&removed);
                let exclusive = lock.write().await;
                if !self.shared.manifests().contains_key(&removed) {
                    return Err(AppsError::UnknownApp(removed));
                }
                self.shared.backends.remove(&removed).await;
                self.blocking(move |store| store.delete(&slug)).await?;
                drop(exclusive);
                self.shared.manifests().remove(&removed);
                self.shared.locks().remove(&removed);
                let _ = self
                    .shared
                    .events
                    .send(AppsEvent::Removed { slug: removed });
                Ok(AppsResponse::Deleted)
            }
            AppsRequest::KvSet { slug, key, value } => self
                .write(&slug.clone(), move |store| store.kv_set(&slug, key, value))
                .await
                .map(|()| AppsResponse::Stored),
            AppsRequest::KvDelete { slug, key } => self
                .write(&slug.clone(), move |store| store.kv_delete(&slug, &key))
                .await
                .map(|()| AppsResponse::Stored),
            AppsRequest::KvClear { slug } => self
                .write(&slug.clone(), move |store| store.kv_clear(&slug))
                .await
                .map(|()| AppsResponse::Stored),
            AppsRequest::BackendStatus { slug } => {
                self.with_backend(&slug)?;
                Ok(AppsResponse::BackendStatus(
                    self.shared.backends.status(&slug),
                ))
            }
            AppsRequest::BackendLogs { slug } => {
                self.with_backend(&slug)?;
                let (build, runtime) = self.shared.backends.logs(&slug);
                Ok(AppsResponse::BackendLogs { build, runtime })
            }
            AppsRequest::BackendCall {
                slug,
                method,
                params,
            } => {
                self.with_backend(&slug)?;
                self.shared
                    .backends
                    .call(&slug, method, params)
                    .await
                    .map(AppsResponse::BackendResult)
            }
            AppsRequest::BackendRestart { slug } => {
                let manifest = self.with_backend(&slug)?;
                let lock = self.shared.lock(&slug);
                let _exclusive = lock.write().await;
                let read = slug.clone();
                let files = self
                    .blocking(move |store| store.backend_files(&read))
                    .await?;
                self.shared
                    .backends
                    .restart(&slug, files, manifest.background)
                    .await
                    .map(AppsResponse::BackendStatus)
            }
        }
    }

    fn with_backend(&self, slug: &str) -> Result<AppManifest, AppsError> {
        validate_slug(slug)?;
        let manifest = self
            .shared
            .manifests()
            .get(slug)
            .cloned()
            .ok_or_else(|| AppsError::UnknownApp(slug.to_owned()))?;
        if manifest.has_backend {
            Ok(manifest)
        } else {
            Err(AppsError::NoBackend(slug.to_owned()))
        }
    }

    async fn commit(
        &self,
        slug: &str,
        work: impl FnOnce(&Store) -> Result<AppManifest, AppsError> + Send + 'static,
    ) -> Result<AppsResponse, AppsError> {
        validate_slug(slug)?;
        let lock = self.shared.lock(slug);
        let _exclusive = lock.write().await;
        let (manifest, files) = self
            .blocking(move |store| {
                let manifest = work(store)?;
                let files = if manifest.has_backend {
                    store.backend_files(&manifest.slug)?
                } else {
                    Files::new()
                };
                Ok((manifest, files))
            })
            .await?;
        self.shared
            .backends
            .sync(slug, manifest.background, files, false)
            .await;
        Ok(self.changed(manifest))
    }

    fn changed(&self, manifest: mango_protocol::apps::AppManifest) -> AppsResponse {
        self.shared
            .manifests()
            .insert(manifest.slug.clone(), manifest.clone());
        let _ = self
            .shared
            .events
            .send(AppsEvent::Changed(manifest.clone()));
        AppsResponse::Manifest(manifest)
    }

    async fn read<T: Send + 'static>(
        &self,
        slug: &str,
        work: impl FnOnce(&Store) -> Result<T, AppsError> + Send + 'static,
    ) -> Result<T, AppsError> {
        validate_slug(slug)?;
        let lock = self.shared.lock(slug);
        let _shared = lock.read().await;
        self.blocking(work).await
    }

    async fn write<T: Send + 'static>(
        &self,
        slug: &str,
        work: impl FnOnce(&Store) -> Result<T, AppsError> + Send + 'static,
    ) -> Result<T, AppsError> {
        validate_slug(slug)?;
        let lock = self.shared.lock(slug);
        let _exclusive = lock.write().await;
        self.blocking(work).await
    }

    async fn blocking<T: Send + 'static>(
        &self,
        work: impl FnOnce(&Store) -> Result<T, AppsError> + Send + 'static,
    ) -> Result<T, AppsError> {
        let shared = self.shared.clone();
        tokio::task::spawn_blocking(move || work(&shared.store))
            .await
            .map_err(|error| AppsError::Storage(error.to_string()))?
    }

    fn watch(&self, events: EventSink<Apps>) -> AppsResponse {
        let mut receiver = self.shared.events.subscribe();
        let mut pushes = self.shared.pushes.subscribe();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    () = events.closed() => break,
                    pushed = pushes.recv() => match pushed {
                        Ok(event) => {
                            if events.send(event).await.is_err() {
                                break;
                            }
                        }
                        Err(broadcast::error::RecvError::Lagged(_)) => {}
                        Err(broadcast::error::RecvError::Closed) => break,
                    },
                    received = receiver.recv() => match received {
                        Ok(event) => {
                            if events.send(event).await.is_err() {
                                break;
                            }
                        }
                        Err(broadcast::error::RecvError::Lagged(_)) => {
                            if events.send(AppsEvent::Resync).await.is_err() {
                                break;
                            }
                        }
                        Err(broadcast::error::RecvError::Closed) => break,
                    },
                }
            }
        });
        AppsResponse::Watching
    }
}

impl Shared {
    fn locks(&self) -> MutexGuard<'_, HashMap<String, Arc<RwLock<()>>>> {
        self.locks
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn lock(&self, slug: &str) -> Arc<RwLock<()>> {
        self.locks().entry(slug.to_owned()).or_default().clone()
    }

    fn manifests(&self) -> MutexGuard<'_, BTreeMap<String, mango_protocol::apps::AppManifest>> {
        self.manifests
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

impl Service for AppsService {
    type Family = Apps;

    async fn handle(&self, request: AppsRequest, events: EventSink<Apps>) -> AppsResponse {
        self.respond(request, events)
            .await
            .unwrap_or_else(AppsResponse::Error)
    }

    fn authorize(&self, caller: Caller, request: &AppsRequest) -> Result<(), String> {
        let claimed = match request {
            AppsRequest::Create { created_by_bot, .. } => *created_by_bot,
            _ => None,
        };
        let creating = matches!(request, AppsRequest::Create { .. });
        match (caller, claimed) {
            (Caller::Bot(bot), Some(claimed)) if bot == claimed => Ok(()),
            (Caller::Bot(bot), _) if creating => {
                Err(format!("agent {} must create apps as itself", bot.0))
            }
            (Caller::Bot(_), _) | (_, None) => Ok(()),
            (_, Some(claimed)) => Err(format!(
                "only agent {} may create an app as itself",
                claimed.0
            )),
        }
    }
}

#[cfg(test)]
mod tests {
    use mango_protocol::apps::AppDraft;
    use mango_protocol::bots::BotId;
    use mango_protocol::session::SessionId;

    use super::*;

    fn create(created_by_bot: Option<BotId>) -> AppsRequest {
        AppsRequest::Create {
            draft: AppDraft {
                slug: "a".to_owned(),
                name: "A".to_owned(),
                description: String::new(),
                icon: String::new(),
                entry: None,
                tags: Vec::new(),
                files: Vec::new(),
                uploads: Vec::new(),
                background: false,
            },
            created_by_bot,
        }
    }

    #[test]
    fn agents_create_apps_only_as_themselves_and_others_never_claim_an_agent() {
        let dir = std::env::temp_dir().join(format!("mango-apps-authorize-{}", std::process::id()));
        let service = AppsService::open(&dir).unwrap();
        let bot = Caller::Bot(BotId(4));
        assert_eq!(service.authorize(bot, &create(Some(BotId(4)))), Ok(()));
        assert_eq!(
            service.authorize(bot, &create(None)),
            Err("agent 4 must create apps as itself".to_owned())
        );
        assert_eq!(
            service.authorize(bot, &create(Some(BotId(5)))),
            Err("agent 4 must create apps as itself".to_owned())
        );
        assert_eq!(service.authorize(bot, &AppsRequest::List), Ok(()));
        for caller in [Caller::Owner, Caller::Session(SessionId(2))] {
            assert_eq!(service.authorize(caller, &create(None)), Ok(()));
            assert_eq!(
                service.authorize(caller, &create(Some(BotId(4)))),
                Err("only agent 4 may create an app as itself".to_owned())
            );
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
