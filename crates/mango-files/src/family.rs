use std::ffi::OsString;
use std::path::PathBuf;

use mango_protocol::session::SessionId;
use mango_protocol::{Family, FamilyId, NoEvent};
use serde::{Deserialize, Serialize};

pub const MAX_CHUNK: u32 = 1024 * 1024;
pub const MAX_PAGE: u32 = 1000;
pub const PREVIEW_LENGTH: u32 = 64 * 1024;

pub enum Files {}

impl Family for Files {
    const ID: FamilyId = FamilyId::FILES;
    const VERSION: u16 = 1;
    type Request = FilesRequest;
    type Response = FilesResponse;
    type Event = NoEvent;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct UploadId(pub u64);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum FilesRequest {
    Home,
    Stat {
        #[serde(with = "os_bytes")]
        path: PathBuf,
    },
    List {
        #[serde(with = "os_bytes")]
        path: PathBuf,
        #[serde(with = "os_bytes::option")]
        after: Option<OsString>,
        limit: u32,
    },
    Read {
        #[serde(with = "os_bytes")]
        path: PathBuf,
        offset: u64,
        length: u32,
    },
    Preview {
        #[serde(with = "os_bytes")]
        path: PathBuf,
    },
    UploadBegin {
        #[serde(with = "os_bytes")]
        path: PathBuf,
        size: u64,
    },
    UploadChunk {
        upload: UploadId,
        offset: u64,
        #[serde(with = "serde_bytes")]
        bytes: Vec<u8>,
    },
    UploadStatus {
        upload: UploadId,
    },
    UploadCommit {
        upload: UploadId,
    },
    UploadAbort {
        upload: UploadId,
    },
    Paste {
        session: SessionId,
        name: String,
        #[serde(with = "serde_bytes")]
        bytes: Vec<u8>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum FilesResponse {
    Home(#[serde(with = "os_bytes")] PathBuf),
    Entry(Entry),
    Listing(Listing),
    Chunk(#[serde(with = "serde_bytes")] Vec<u8>),
    Preview(Preview),
    Upload(UploadStatus),
    Aborted,
    Pasted(#[serde(with = "os_bytes")] PathBuf),
    Error(FilesError),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    #[serde(with = "os_bytes")]
    pub name: OsString,
    pub kind: EntryKind,
    pub size: u64,
    pub modified_ms: i64,
    pub readable: bool,
    pub writable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum EntryKind {
    File,
    Directory,
    Symlink {
        #[serde(with = "os_bytes")]
        target: PathBuf,
    },
    Special,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Listing {
    pub entries: Vec<Entry>,
    #[serde(with = "os_bytes::option")]
    pub next_after: Option<OsString>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Preview {
    pub kind: PreviewKind,
    pub size: u64,
    #[serde(with = "serde_bytes")]
    pub bytes: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum PreviewKind {
    Text,
    Image,
    Video,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UploadStatus {
    pub upload: UploadId,
    #[serde(with = "os_bytes")]
    pub path: PathBuf,
    pub size: u64,
    pub received: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum FilesError {
    NotAbsolute,
    InvalidName,
    NoHome,
    NotFound,
    PermissionDenied,
    NotADirectory,
    IsADirectory,
    SpecialFile,
    Symlink,
    StorageFull,
    ReadOnly,
    UnknownUpload,
    OffsetMismatch { received: u64 },
    ExceedsSize { size: u64 },
    Incomplete { received: u64, size: u64 },
    Io(String),
}

pub(crate) mod os_bytes {
    use std::ffi::{OsStr, OsString};
    use std::os::unix::ffi::{OsStrExt, OsStringExt};

    use serde::{Deserialize, Deserializer, Serializer};
    use serde_bytes::ByteBuf;

    pub fn serialize<S: Serializer>(
        value: impl AsRef<OsStr>,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        serializer.serialize_bytes(value.as_ref().as_bytes())
    }

    pub fn deserialize<'de, D: Deserializer<'de>, T: From<OsString>>(
        deserializer: D,
    ) -> Result<T, D::Error> {
        let bytes = ByteBuf::deserialize(deserializer)?;
        Ok(OsString::from_vec(bytes.into_vec()).into())
    }

    pub mod option {
        use std::ffi::OsString;
        use std::os::unix::ffi::{OsStrExt, OsStringExt};

        use serde::{Deserialize, Deserializer, Serialize, Serializer};
        use serde_bytes::ByteBuf;

        pub fn serialize<S: Serializer>(
            value: &Option<OsString>,
            serializer: S,
        ) -> Result<S::Ok, S::Error> {
            value
                .as_ref()
                .map(|name| serde_bytes::Bytes::new(name.as_bytes()))
                .serialize(serializer)
        }

        pub fn deserialize<'de, D: Deserializer<'de>>(
            deserializer: D,
        ) -> Result<Option<OsString>, D::Error> {
            let bytes = Option::<ByteBuf>::deserialize(deserializer)?;
            Ok(bytes.map(|bytes| OsString::from_vec(bytes.into_vec())))
        }
    }
}
