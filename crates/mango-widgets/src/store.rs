use std::collections::BTreeMap;
use std::fs;
use std::io::{self, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use mango_protocol::bots::BotId;
use mango_protocol::widgets::{RefreshStatus, Widget, WidgetsError, is_slug};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const FILE: &str = "widget.json";
const DIR_MODE: u32 = 0o700;
const FILE_MODE: u32 = 0o600;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Stored {
    pub slug: String,
    pub spec: Value,
    pub created_by_bot: Option<u64>,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
    pub revision: u64,
    #[serde(default)]
    pub last_refresh_ms: Option<u64>,
    #[serde(default)]
    pub last_error: Option<String>,
}

impl Stored {
    pub fn to_widget(&self) -> Widget {
        Widget {
            slug: self.slug.clone(),
            spec: self.spec.to_string(),
            created_by_bot: self.created_by_bot.map(BotId),
            created_at_ms: self.created_at_ms,
            updated_at_ms: self.updated_at_ms,
            revision: self.revision,
            refresh: RefreshStatus {
                last_refresh_ms: self.last_refresh_ms,
                last_error: self.last_error.clone(),
            },
        }
    }
}

pub struct Store {
    root: PathBuf,
}

impl Store {
    pub fn open(root: &Path) -> io::Result<Self> {
        fs::DirBuilder::new()
            .recursive(true)
            .mode(DIR_MODE)
            .create(root)?;
        for entry in fs::read_dir(root)? {
            let entry = entry?;
            let name = entry.file_name();
            let path = entry.path();
            if name.to_string_lossy().starts_with('.') {
                remove_any(&path)?;
            } else if path.is_dir() {
                for inner in fs::read_dir(&path)? {
                    let inner = inner?;
                    if inner.file_name().to_string_lossy().starts_with('.') {
                        remove_any(&inner.path())?;
                    }
                }
                if !path.join(FILE).exists() {
                    remove_any(&path)?;
                }
            }
        }
        Ok(Self {
            root: root.to_owned(),
        })
    }

    pub fn load_all(&self) -> io::Result<BTreeMap<String, Stored>> {
        let mut widgets = BTreeMap::new();
        for entry in fs::read_dir(&self.root)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if !is_slug(&name) {
                continue;
            }
            let path = entry.path().join(FILE);
            match fs::read(&path).and_then(|bytes| {
                serde_json::from_slice::<Stored>(&bytes).map_err(io::Error::other)
            }) {
                Ok(stored) if stored.slug == name => {
                    widgets.insert(name, stored);
                }
                Ok(_) => self.quarantine(&name, "its slug does not match its folder")?,
                Err(error) => self.quarantine(&name, &error.to_string())?,
            }
        }
        Ok(widgets)
    }

    fn quarantine(&self, name: &str, reason: &str) -> io::Result<()> {
        let aside = self.root.join(format!("{name}.unreadable-{}", suffix()));
        eprintln!(
            "widgets: moving {name} aside to {}: {reason}",
            aside.display()
        );
        fs::rename(self.root.join(name), aside)?;
        sync_dir(&self.root)
    }

    pub fn create(&self, stored: &Stored) -> Result<(), WidgetsError> {
        let dir = self.dir(&stored.slug)?;
        match fs::DirBuilder::new().mode(DIR_MODE).create(&dir) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                return Err(WidgetsError::WidgetExists(stored.slug.clone()));
            }
            Err(error) => return Err(storage(error)),
        }
        let written = self.save(stored);
        if written.is_err() {
            remove_any(&dir).ok();
        }
        written
    }

    pub fn save(&self, stored: &Stored) -> Result<(), WidgetsError> {
        let path = self.dir(&stored.slug)?.join(FILE);
        let bytes = serde_json::to_vec_pretty(stored)
            .map_err(|error| WidgetsError::Storage(error.to_string()))?;
        write_atomic(&path, &bytes).map_err(storage)
    }

    pub fn delete(&self, slug: &str) -> Result<(), WidgetsError> {
        let dir = self.dir(slug)?;
        let doomed = self.root.join(format!(".{slug}.deleted-{}", suffix()));
        fs::rename(&dir, &doomed).map_err(storage)?;
        sync_dir(&self.root).map_err(storage)?;
        remove_any(&doomed).map_err(storage)
    }

    fn dir(&self, slug: &str) -> Result<PathBuf, WidgetsError> {
        validate_slug(slug)?;
        Ok(self.root.join(slug))
    }
}

pub fn validate_slug(slug: &str) -> Result<(), WidgetsError> {
    if is_slug(slug) {
        Ok(())
    } else {
        Err(WidgetsError::InvalidSlug(slug.to_owned()))
    }
}

fn write_atomic(path: &Path, content: &[u8]) -> io::Result<()> {
    let name = path
        .file_name()
        .ok_or_else(|| io::Error::other("a file path has no name"))?
        .to_string_lossy();
    let temp = path.with_file_name(format!(".{name}.tmp-{}", suffix()));
    let written = (|| {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(FILE_MODE)
            .open(&temp)?;
        file.write_all(content)?;
        file.sync_all()?;
        fs::rename(&temp, path)
    })();
    if written.is_err() {
        fs::remove_file(&temp).ok();
    }
    written?;
    match path.parent() {
        Some(parent) => sync_dir(parent),
        None => Ok(()),
    }
}

fn remove_any(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_dir() => fs::remove_dir_all(path),
        Ok(_) => fs::remove_file(path),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

fn sync_dir(dir: &Path) -> io::Result<()> {
    fs::File::open(dir)?.sync_all()
}

fn suffix() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    format!(
        "{}-{}-{}",
        std::process::id(),
        now_ms(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    )
}

fn storage(error: io::Error) -> WidgetsError {
    WidgetsError::Storage(error.to_string())
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| {
            u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX)
        })
}
