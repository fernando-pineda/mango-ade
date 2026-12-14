use serde::{Deserialize, Serialize};

use super::bots::BotId;
pub use super::bots::MAX_TRANSFER_CHUNK_BYTES;
use super::bytes_or_base64;
use super::{Family, FamilyId};

pub enum Apps {}

impl Family for Apps {
    const ID: FamilyId = FamilyId::APPS;
    const VERSION: u16 = 3;
    type Request = AppsRequest;
    type Response = AppsResponse;
    type Event = AppsEvent;
}

pub const MAX_SLUG_LENGTH: usize = 48;
pub const MAX_FILES: usize = 10_000;
pub const MAX_PATH_LENGTH: usize = 200;
pub const MAX_APP_BYTES: u64 = 2 * 1024 * 1024 * 1024;
pub const MAX_INLINE_BYTES: usize = 2 * MAX_TRANSFER_CHUNK_BYTES;
pub const MAX_KEY_BYTES: usize = 256;
pub const MAX_VALUE_BYTES: usize = 256 * 1024;
pub const MAX_KEYS: usize = 1024;
pub const MAX_STORE_BYTES: usize = 4 * 1024 * 1024;
pub const DEFAULT_ENTRY: &str = "index.html";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppManifest {
    pub slug: String,
    pub name: String,
    pub description: String,
    pub icon: String,
    pub entry: String,
    pub tags: Vec<String>,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
    pub created_by_bot: Option<BotId>,
    pub file_count: u32,
    pub total_bytes: u64,
    #[serde(default)]
    pub background: bool,
    #[serde(default)]
    pub has_backend: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum BackendState {
    Building,
    Running,
    Stopped,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BackendStatus {
    pub state: BackendState,
    pub error: Option<String>,
    pub updated_at_ms: u64,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppFile {
    pub path: String,
    #[serde(with = "bytes_or_base64")]
    pub content: Vec<u8>,
}

impl std::fmt::Debug for AppFile {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("AppFile")
            .field("path", &self.path)
            .field("bytes", &self.content.len())
            .finish()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppUpload {
    pub path: String,
    pub upload: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppFileInfo {
    pub path: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppDraft {
    pub slug: String,
    pub name: String,
    pub description: String,
    pub icon: String,
    pub entry: Option<String>,
    pub tags: Vec<String>,
    pub files: Vec<AppFile>,
    pub uploads: Vec<AppUpload>,
    pub background: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppPatch {
    pub name: Option<String>,
    pub description: Option<String>,
    pub icon: Option<String>,
    pub entry: Option<String>,
    pub tags: Option<Vec<String>>,
    pub files: Vec<AppFile>,
    pub uploads: Vec<AppUpload>,
    pub remove: Vec<String>,
    pub replace_files: bool,
    pub background: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KvEntry {
    pub key: String,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum AppsRequest {
    List,
    Get {
        slug: String,
        contents: bool,
    },
    File {
        slug: String,
        path: String,
    },
    Create {
        draft: AppDraft,
        created_by_bot: Option<BotId>,
    },
    Update {
        slug: String,
        patch: AppPatch,
    },
    Delete {
        slug: String,
    },
    KvList {
        slug: String,
    },
    KvGet {
        slug: String,
        key: String,
    },
    KvSet {
        slug: String,
        key: String,
        value: String,
    },
    KvDelete {
        slug: String,
        key: String,
    },
    KvClear {
        slug: String,
    },
    Watch,
    BackendStatus {
        slug: String,
    },
    BackendLogs {
        slug: String,
    },
    BackendCall {
        slug: String,
        method: String,
        params: String,
    },
    BackendRestart {
        slug: String,
    },
    BeginUpload {
        size: u64,
    },
    UploadChunk {
        upload: String,
        offset: u64,
        #[serde(with = "bytes_or_base64")]
        data: Vec<u8>,
    },
    DiscardUploads {
        uploads: Vec<String>,
    },
    FileRange {
        slug: String,
        path: String,
        offset: u64,
        length: u64,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum AppsResponse {
    Apps(Vec<AppManifest>),
    App {
        manifest: AppManifest,
        files: Vec<AppFileInfo>,
        contents: Vec<AppFile>,
    },
    File(AppFile),
    Manifest(AppManifest),
    Deleted,
    Kv(Vec<KvEntry>),
    Value(Option<String>),
    Stored,
    Watching,
    Error(AppsError),
    BackendStatus(BackendStatus),
    BackendLogs {
        build: String,
        runtime: String,
    },
    BackendResult(String),
    Upload(String),
    Accepted,
    FileRange {
        size: u64,
        generation: u64,
        #[serde(with = "bytes_or_base64")]
        data: Vec<u8>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum AppsEvent {
    Changed(AppManifest),
    Removed {
        slug: String,
    },
    Resync,
    BackendStatus {
        slug: String,
        status: BackendStatus,
    },
    BackendEvent {
        slug: String,
        event: String,
        data: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, thiserror::Error)]
pub enum AppsError {
    #[error("no app named {0:?}")]
    UnknownApp(String),
    #[error("an app named {0:?} already exists")]
    AppExists(String),
    #[error("invalid app slug {0:?}: use 1 to 48 lowercase letters, digits and single hyphens")]
    InvalidSlug(String),
    #[error("invalid app file path {0:?}")]
    InvalidPath(String),
    #[error("no file {0:?} in this app")]
    UnknownFile(String),
    #[error("{0}")]
    Invalid(String),
    #[error("{0}")]
    TooLarge(String),
    #[error("app storage failed: {0}")]
    Storage(String),
    #[error("the app {0:?} has no backend")]
    NoBackend(String),
    #[error("{0}")]
    Backend(String),
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest() -> AppManifest {
        AppManifest {
            slug: "habit-tracker".to_owned(),
            name: "Habit tracker".to_owned(),
            description: "Daily habits".to_owned(),
            icon: "✅".to_owned(),
            entry: DEFAULT_ENTRY.to_owned(),
            tags: vec!["personal".to_owned()],
            created_at_ms: 1,
            updated_at_ms: 2,
            created_by_bot: Some(BotId(7)),
            file_count: 2,
            total_bytes: 512,
            background: true,
            has_backend: true,
        }
    }

    fn round_trip<T: Serialize + serde::de::DeserializeOwned + PartialEq + std::fmt::Debug>(
        value: &T,
    ) {
        let bytes = postcard::to_allocvec(value).unwrap();
        assert_eq!(&postcard::from_bytes::<T>(&bytes).unwrap(), value);
    }

    #[test]
    fn apps_requests_responses_and_events_round_trip_postcard() {
        let file = AppFile {
            path: "assets/logo.png".to_owned(),
            content: vec![0, 159, 146, 150, 255],
        };
        for request in [
            AppsRequest::List,
            AppsRequest::Get {
                slug: "a".to_owned(),
                contents: true,
            },
            AppsRequest::File {
                slug: "a".to_owned(),
                path: "index.html".to_owned(),
            },
            AppsRequest::Create {
                draft: AppDraft {
                    slug: "a".to_owned(),
                    name: "A".to_owned(),
                    description: String::new(),
                    icon: String::new(),
                    entry: None,
                    tags: Vec::new(),
                    files: vec![file.clone()],
                    uploads: vec![AppUpload {
                        path: "video.mp4".to_owned(),
                        upload: "u1".to_owned(),
                    }],
                    background: true,
                },
                created_by_bot: Some(BotId(3)),
            },
            AppsRequest::Update {
                slug: "a".to_owned(),
                patch: AppPatch {
                    name: Some("B".to_owned()),
                    files: vec![file.clone()],
                    remove: vec!["old.js".to_owned()],
                    replace_files: true,
                    background: Some(false),
                    ..AppPatch::default()
                },
            },
            AppsRequest::Delete {
                slug: "a".to_owned(),
            },
            AppsRequest::KvList {
                slug: "a".to_owned(),
            },
            AppsRequest::KvGet {
                slug: "a".to_owned(),
                key: "k".to_owned(),
            },
            AppsRequest::KvSet {
                slug: "a".to_owned(),
                key: "k".to_owned(),
                value: "{\"n\":1}".to_owned(),
            },
            AppsRequest::KvDelete {
                slug: "a".to_owned(),
                key: "k".to_owned(),
            },
            AppsRequest::KvClear {
                slug: "a".to_owned(),
            },
            AppsRequest::Watch,
            AppsRequest::BackendStatus {
                slug: "a".to_owned(),
            },
            AppsRequest::BackendLogs {
                slug: "a".to_owned(),
            },
            AppsRequest::BackendCall {
                slug: "a".to_owned(),
                method: "ping".to_owned(),
                params: "{}".to_owned(),
            },
            AppsRequest::BackendRestart {
                slug: "a".to_owned(),
            },
        ] {
            round_trip(&request);
        }
        for response in [
            AppsResponse::Apps(vec![manifest()]),
            AppsResponse::App {
                manifest: manifest(),
                files: vec![AppFileInfo {
                    path: "index.html".to_owned(),
                    bytes: 10,
                }],
                contents: vec![file.clone()],
            },
            AppsResponse::File(file),
            AppsResponse::Manifest(manifest()),
            AppsResponse::Deleted,
            AppsResponse::Kv(vec![KvEntry {
                key: "k".to_owned(),
                value: "1".to_owned(),
            }]),
            AppsResponse::Value(None),
            AppsResponse::Stored,
            AppsResponse::Watching,
            AppsResponse::Error(AppsError::UnknownApp("x".to_owned())),
            AppsResponse::Error(AppsError::Backend("boom".to_owned())),
            AppsResponse::BackendStatus(BackendStatus {
                state: BackendState::Failed,
                error: Some("cargo failed".to_owned()),
                updated_at_ms: 3,
            }),
            AppsResponse::BackendLogs {
                build: "error[E0308]".to_owned(),
                runtime: "started".to_owned(),
            },
            AppsResponse::BackendResult("{\"n\":1}".to_owned()),
        ] {
            round_trip(&response);
        }
        round_trip(&AppsEvent::Changed(manifest()));
        round_trip(&AppsEvent::Removed {
            slug: "a".to_owned(),
        });
        round_trip(&AppsEvent::Resync);
        round_trip(&AppsEvent::BackendStatus {
            slug: "a".to_owned(),
            status: BackendStatus {
                state: BackendState::Running,
                error: None,
                updated_at_ms: 4,
            },
        });
        round_trip(&AppsEvent::BackendEvent {
            slug: "a".to_owned(),
            event: "tick".to_owned(),
            data: "1".to_owned(),
        });
    }

    #[test]
    fn apps_wire_tags_stay_stable() {
        assert_eq!(FamilyId::APPS, FamilyId(11));
        assert_eq!(Apps::VERSION, 3);
        assert_eq!(postcard::to_allocvec(&AppsRequest::List).unwrap(), [0]);
        assert_eq!(postcard::to_allocvec(&AppsRequest::Watch).unwrap(), [11]);
        assert_eq!(postcard::to_allocvec(&AppsResponse::Watching).unwrap(), [8]);
        assert_eq!(
            postcard::to_allocvec(&AppsRequest::BackendRestart {
                slug: String::new()
            })
            .unwrap(),
            [15, 0]
        );
    }

    #[test]
    fn chunked_transfers_are_appended_and_fit_one_frame() {
        for (request, index) in [
            (AppsRequest::BeginUpload { size: 1 << 30 }, 16),
            (
                AppsRequest::UploadChunk {
                    upload: "u1".to_owned(),
                    offset: 4,
                    data: vec![0, 255],
                },
                17,
            ),
            (
                AppsRequest::DiscardUploads {
                    uploads: vec!["u1".to_owned()],
                },
                18,
            ),
            (
                AppsRequest::FileRange {
                    slug: "a".to_owned(),
                    path: "video.mp4".to_owned(),
                    offset: 0,
                    length: 4,
                },
                19,
            ),
        ] {
            assert_eq!(postcard::to_allocvec(&request).unwrap()[0], index);
            round_trip(&request);
        }
        for (response, index) in [
            (AppsResponse::Upload("u1".to_owned()), 13),
            (AppsResponse::Accepted, 14),
            (
                AppsResponse::FileRange {
                    size: 9,
                    generation: 2,
                    data: vec![3],
                },
                15,
            ),
        ] {
            assert_eq!(postcard::to_allocvec(&response).unwrap()[0], index);
            round_trip(&response);
        }
        const { assert!(MAX_INLINE_BYTES + MAX_TRANSFER_CHUNK_BYTES < crate::MAX_FRAME_LENGTH) };
        const { assert!(MAX_FILES * (MAX_PATH_LENGTH + 16) < crate::MAX_FRAME_LENGTH / 2) };
    }
}
