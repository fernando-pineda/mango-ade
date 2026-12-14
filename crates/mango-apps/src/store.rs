use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{self, Write};
use std::os::unix::fs::{DirBuilderExt, FileExt, OpenOptionsExt};

use rustix::fs::OFlags;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use mango_daemon::random_hex;
use mango_protocol::apps::{
    AppDraft, AppFile, AppFileInfo, AppManifest, AppPatch, AppsError, DEFAULT_ENTRY, KvEntry,
    MAX_APP_BYTES, MAX_FILES, MAX_INLINE_BYTES, MAX_KEY_BYTES, MAX_KEYS, MAX_PATH_LENGTH,
    MAX_SLUG_LENGTH, MAX_STORE_BYTES, MAX_TRANSFER_CHUNK_BYTES, MAX_VALUE_BYTES,
};
use mango_protocol::bots::BotId;

use crate::uploads::{Staged, Uploads};

const MANIFEST: &str = "manifest.json";
const FILES_PREFIX: &str = "files-";
const KV: &str = "store.json";
const UPLOADS: &str = ".uploads";
pub const CARGO_TARGET: &str = ".cargo-target";
pub const BACKEND_PREFIX: &str = "backend/";
const BACKEND_MANIFEST: &str = "backend/Cargo.toml";
const DIR_MODE: u32 = 0o700;
const FILE_MODE: u32 = 0o600;
const MAX_NAME_CHARS: usize = 80;
const MAX_DESCRIPTION_CHARS: usize = 500;
const MAX_ICON_CHARS: usize = 16;
const MAX_TAGS: usize = 16;
const MAX_TAG_CHARS: usize = 32;
const MAX_PATH_DEPTH: usize = 8;
const TEXT_EXTENSIONS: &[&str] = &[
    "html", "htm", "js", "mjs", "css", "json", "svg", "txt", "md", "map", "csv", "xml", "rs",
    "toml", "lock",
];

pub struct Store {
    root: PathBuf,
    uploads: Uploads,
}

struct Opened {
    path: String,
    file: fs::File,
    size: u64,
    generation: u64,
}

impl Opened {
    fn read_all(mut self) -> Result<AppFile, AppsError> {
        let mut content = Vec::with_capacity(self.size as usize);
        io::Read::read_to_end(&mut self.file, &mut content).map_err(storage)?;
        Ok(AppFile {
            path: self.path,
            content,
        })
    }
}

enum Incoming<'a> {
    Inline(Vec<u8>),
    Staged(&'a Staged),
}

impl Incoming<'_> {
    fn bytes(&self) -> u64 {
        match self {
            Self::Inline(content) => content.len() as u64,
            Self::Staged(staged) => staged.bytes,
        }
    }
}

#[derive(Serialize, Deserialize)]
struct Stored {
    generation: u64,
    manifest: AppManifest,
}

impl Store {
    pub fn open(root: &Path) -> io::Result<Self> {
        fs::DirBuilder::new()
            .recursive(true)
            .mode(DIR_MODE)
            .create(root)?;
        for entry in fs::read_dir(root)? {
            let path = entry?.path();
            let stray = path.file_name().is_some_and(|name| {
                let name = name.to_string_lossy();
                name.starts_with('.') && name != CARGO_TARGET
            });
            if stray && let Err(error) = remove_any(&path) {
                eprintln!("cannot remove {}: {error}", path.display());
            }
        }
        Ok(Self {
            root: root.to_owned(),
            uploads: Uploads::new(root.join(UPLOADS)),
        })
    }

    pub fn uploads(&self) -> &Uploads {
        &self.uploads
    }

    pub fn load_all(&self) -> io::Result<BTreeMap<String, AppManifest>> {
        let mut apps = BTreeMap::new();
        for entry in fs::read_dir(&self.root)? {
            let name = entry?.file_name().to_string_lossy().into_owned();
            if validate_slug(&name).is_err() {
                continue;
            }
            match self.stored(&name) {
                Ok(stored) => {
                    tidy(&self.root.join(&name), stored.generation);
                    apps.insert(name, stored.manifest);
                }
                Err(error) => eprintln!("app {name:?} skipped: {error}"),
            }
        }
        Ok(apps)
    }

    pub fn create(
        &self,
        draft: AppDraft,
        created_by_bot: Option<BotId>,
    ) -> Result<AppManifest, AppsError> {
        let staged = self.uploads.claim(draft.uploads)?;
        validate_slug(&draft.slug)?;
        let dir = self.root.join(&draft.slug);
        if fs::symlink_metadata(&dir).is_ok() {
            return Err(AppsError::AppExists(draft.slug));
        }
        let files = validate_files(draft.files, &staged.0)?;
        let entry = validate_entry(draft.entry.as_deref().unwrap_or(DEFAULT_ENTRY), &files)?;
        let now = now_ms();
        let mut manifest = AppManifest {
            slug: draft.slug,
            name: String::new(),
            description: String::new(),
            icon: String::new(),
            entry,
            tags: Vec::new(),
            created_at_ms: now,
            updated_at_ms: now,
            created_by_bot,
            file_count: 0,
            total_bytes: 0,
            background: draft.background,
            has_backend: files.contains_key(BACKEND_MANIFEST),
        };
        apply_metadata(
            &mut manifest,
            Some(draft.name),
            Some(draft.description),
            Some(draft.icon),
            Some(draft.tags),
        )?;
        count(&mut manifest, files.values().map(Incoming::bytes));
        let staging = self.staging(&manifest.slug)?;
        let stored = Stored {
            generation: 1,
            manifest,
        };
        let staged = (|| {
            write_tree(&staging.join(files_dir_name(stored.generation)), &files)?;
            write_json(&staging.join(MANIFEST), &stored)?;
            fs::rename(&staging, &dir)
        })();
        if let Err(error) = staged {
            remove_any(&staging).ok();
            return Err(storage(error));
        }
        sync_dir(&self.root).map_err(storage)?;
        Ok(stored.manifest)
    }

    pub fn update(&self, slug: &str, patch: AppPatch) -> Result<AppManifest, AppsError> {
        let staged = self.uploads.claim(patch.uploads)?;
        let dir = self.app_dir(slug)?;
        let Stored {
            generation,
            mut manifest,
        } = self.stored(slug).map_err(storage)?;
        apply_metadata(
            &mut manifest,
            patch.name,
            patch.description,
            patch.icon,
            patch.tags,
        )?;
        let upserts = validate_files(patch.files, &staged.0)?;
        let removed = patch
            .remove
            .iter()
            .map(|path| validate_path(path))
            .collect::<Result<BTreeSet<_>, _>>()?;
        if let Some(path) = removed.iter().find(|path| upserts.contains_key(*path)) {
            return Err(AppsError::Invalid(format!(
                "{path:?} is both removed and given"
            )));
        }
        let current = dir.join(files_dir_name(generation));
        let kept: Vec<String> = if patch.replace_files {
            Vec::new()
        } else {
            list_tree(&current)
                .map_err(storage)?
                .into_iter()
                .map(|info| info.path)
                .collect()
        };
        for path in &removed {
            if !kept.contains(path) && !upserts.contains_key(path) {
                return Err(AppsError::UnknownFile(path.clone()));
            }
        }
        let mut sizes: BTreeMap<String, u64> = BTreeMap::new();
        for path in kept.iter().filter(|path| !removed.contains(*path)) {
            let metadata = fs::symlink_metadata(current.join(path)).map_err(storage)?;
            sizes.insert(path.clone(), metadata.len());
        }
        for (path, content) in &upserts {
            sizes.insert(path.clone(), content.bytes());
        }
        check_unique(sizes.keys())?;
        check_nesting(sizes.keys())?;
        check_totals(sizes.len(), sizes.values().sum())?;
        let entry = validate_path(&patch.entry.unwrap_or_else(|| manifest.entry.clone()))?;
        if !sizes.contains_key(&entry) {
            return Err(AppsError::Invalid(format!(
                "the entry file {entry:?} is not part of the app"
            )));
        }
        validate_entry_kind(&entry)?;
        manifest.entry = entry;
        manifest.has_backend = sizes.contains_key(BACKEND_MANIFEST);
        if let Some(background) = patch.background {
            manifest.background = background;
        }
        count(&mut manifest, sizes.values().copied());
        manifest.updated_at_ms = now_ms().max(manifest.updated_at_ms + 1);
        let next = Stored {
            generation: generation + 1,
            manifest,
        };
        let staging = dir.join(format!(
            ".{}.tmp-{}",
            files_dir_name(next.generation),
            suffix().map_err(storage)?
        ));
        let built = (|| {
            make_dir(&staging)?;
            for path in sizes.keys().filter(|path| !upserts.contains_key(*path)) {
                link_file(&current, &staging, path)?;
            }
            for (path, content) in &upserts {
                place_file(&staging, path, content)?;
            }
            sync_tree(&staging)?;
            fs::rename(&staging, dir.join(files_dir_name(next.generation)))?;
            sync_dir(&dir)?;
            write_json(&dir.join(MANIFEST), &next)
        })();
        if let Err(error) = built {
            remove_any(&staging).ok();
            remove_any(&dir.join(files_dir_name(next.generation))).ok();
            return Err(storage(error));
        }
        tidy(&dir, next.generation);
        Ok(next.manifest)
    }

    pub fn delete(&self, slug: &str) -> Result<(), AppsError> {
        let dir = self.app_dir(slug)?;
        let doomed = self
            .root
            .join(format!(".{slug}.deleted-{}", suffix().map_err(storage)?));
        fs::rename(&dir, &doomed).map_err(storage)?;
        if let Err(error) = remove_any(&doomed).and_then(|()| sync_dir(&self.root)) {
            eprintln!("cannot remove {}: {error}", doomed.display());
        }
        Ok(())
    }

    pub fn files(&self, slug: &str) -> Result<Vec<AppFileInfo>, AppsError> {
        list_tree(&self.files_dir(slug)?).map_err(storage)
    }

    pub fn contents(&self, slug: &str) -> Result<Vec<AppFile>, AppsError> {
        let mut budget = MAX_INLINE_BYTES as u64;
        self.files(slug)?
            .into_iter()
            .filter(|info| {
                let fits = info.bytes <= budget;
                if fits {
                    budget -= info.bytes;
                }
                fits
            })
            .map(|info| self.open_file(slug, &info.path).and_then(Opened::read_all))
            .collect()
    }

    pub fn file(&self, slug: &str, path: &str) -> Result<AppFile, AppsError> {
        let opened = self.open_file(slug, path)?;
        if opened.size > MAX_INLINE_BYTES as u64 {
            return Err(AppsError::TooLarge(format!(
                "{:?} has {} bytes; read it in ranges of at most {MAX_TRANSFER_CHUNK_BYTES} bytes",
                opened.path, opened.size
            )));
        }
        opened.read_all()
    }

    pub fn file_range(
        &self,
        slug: &str,
        path: &str,
        offset: u64,
        length: u64,
    ) -> Result<(u64, u64, Vec<u8>), AppsError> {
        if length == 0 || length > MAX_TRANSFER_CHUNK_BYTES as u64 {
            return Err(AppsError::Invalid(format!(
                "read between 1 and {MAX_TRANSFER_CHUNK_BYTES} bytes per file range"
            )));
        }
        let opened = self.open_file(slug, path)?;
        let mut data = vec![0; length.min(opened.size.saturating_sub(offset)) as usize];
        opened
            .file
            .read_exact_at(&mut data, offset)
            .map_err(storage)?;
        Ok((opened.size, opened.generation, data))
    }

    pub fn backend_files(&self, slug: &str) -> Result<BTreeMap<String, Vec<u8>>, AppsError> {
        self.files(slug)?
            .into_iter()
            .filter_map(|info| {
                let relative = info.path.strip_prefix(BACKEND_PREFIX)?.to_owned();
                Some(
                    self.open_file(slug, &info.path)
                        .and_then(Opened::read_all)
                        .map(|file| (relative, file.content)),
                )
            })
            .collect()
    }

    fn open_file(&self, slug: &str, path: &str) -> Result<Opened, AppsError> {
        let path = validate_path(path)?;
        let (generation, dir) = self.generation_dir(slug)?;
        let full = no_symlinks(&dir, &path)?;
        let opened = fs::OpenOptions::new()
            .read(true)
            .custom_flags(OFlags::NOFOLLOW.bits() as i32)
            .open(&full)
            .and_then(|file| file.metadata().map(|metadata| (file, metadata)));
        match opened {
            Ok((file, metadata)) if metadata.is_file() => Ok(Opened {
                path,
                file,
                size: metadata.len(),
                generation,
            }),
            Ok(_) => Err(AppsError::UnknownFile(path)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                Err(AppsError::UnknownFile(path))
            }
            Err(error) if error.raw_os_error() == Some(rustix::io::Errno::LOOP.raw_os_error()) => {
                Err(AppsError::InvalidPath(path))
            }
            Err(error) => Err(storage(error)),
        }
    }

    pub fn kv_list(&self, slug: &str) -> Result<Vec<KvEntry>, AppsError> {
        Ok(self
            .kv(slug)?
            .into_iter()
            .map(|(key, value)| KvEntry { key, value })
            .collect())
    }

    pub fn kv_get(&self, slug: &str, key: &str) -> Result<Option<String>, AppsError> {
        Ok(self.kv(slug)?.remove(key))
    }

    pub fn kv_set(&self, slug: &str, key: String, value: String) -> Result<(), AppsError> {
        validate_key(&key)?;
        if value.len() > MAX_VALUE_BYTES {
            return Err(AppsError::TooLarge(format!(
                "a stored value may be at most {MAX_VALUE_BYTES} bytes"
            )));
        }
        serde_json::from_str::<serde::de::IgnoredAny>(&value)
            .map_err(|_| AppsError::Invalid("a stored value must be JSON text".to_owned()))?;
        let mut kv = self.kv(slug)?;
        kv.insert(key, value);
        if kv.len() > MAX_KEYS {
            return Err(AppsError::TooLarge(format!(
                "an app may store at most {MAX_KEYS} keys"
            )));
        }
        let total: usize = kv.iter().map(|(key, value)| key.len() + value.len()).sum();
        if total > MAX_STORE_BYTES {
            return Err(AppsError::TooLarge(format!(
                "an app may store at most {MAX_STORE_BYTES} bytes"
            )));
        }
        self.save_kv(slug, &kv)
    }

    pub fn kv_delete(&self, slug: &str, key: &str) -> Result<(), AppsError> {
        let mut kv = self.kv(slug)?;
        if kv.remove(key).is_some() {
            self.save_kv(slug, &kv)?;
        }
        Ok(())
    }

    pub fn kv_clear(&self, slug: &str) -> Result<(), AppsError> {
        self.save_kv(slug, &BTreeMap::new())
    }

    fn kv(&self, slug: &str) -> Result<BTreeMap<String, String>, AppsError> {
        let path = self.app_dir(slug)?.join(KV);
        match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map_err(|error| AppsError::Storage(format!("{}: {error}", path.display()))),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(BTreeMap::new()),
            Err(error) => Err(storage(error)),
        }
    }

    fn save_kv(&self, slug: &str, kv: &BTreeMap<String, String>) -> Result<(), AppsError> {
        let dir = self.app_dir(slug)?;
        write_json(&dir.join(KV), kv).map_err(storage)
    }

    fn stored(&self, slug: &str) -> io::Result<Stored> {
        let bytes = read_no_follow(&self.root.join(slug).join(MANIFEST))?;
        serde_json::from_slice(&bytes).map_err(io::Error::other)
    }

    fn files_dir(&self, slug: &str) -> Result<PathBuf, AppsError> {
        Ok(self.generation_dir(slug)?.1)
    }

    fn generation_dir(&self, slug: &str) -> Result<(u64, PathBuf), AppsError> {
        let dir = self.app_dir(slug)?;
        let generation = self.stored(slug).map_err(storage)?.generation;
        Ok((generation, dir.join(files_dir_name(generation))))
    }

    fn app_dir(&self, slug: &str) -> Result<PathBuf, AppsError> {
        validate_slug(slug)?;
        let dir = self.root.join(slug);
        match fs::symlink_metadata(&dir) {
            Ok(metadata) if metadata.is_dir() => Ok(dir),
            Ok(_) => Err(AppsError::InvalidPath(slug.to_owned())),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                Err(AppsError::UnknownApp(slug.to_owned()))
            }
            Err(error) => Err(storage(error)),
        }
    }

    fn staging(&self, slug: &str) -> Result<PathBuf, AppsError> {
        Ok(self
            .root
            .join(format!(".{slug}.tmp-{}", suffix().map_err(storage)?)))
    }
}

pub fn validate_slug(slug: &str) -> Result<(), AppsError> {
    let valid = !slug.is_empty()
        && slug.len() <= MAX_SLUG_LENGTH
        && slug.split('-').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
        });
    if valid {
        Ok(())
    } else {
        Err(AppsError::InvalidSlug(slug.to_owned()))
    }
}

pub fn validate_path(path: &str) -> Result<String, AppsError> {
    let invalid = || AppsError::InvalidPath(path.to_owned());
    if path.is_empty() || path.len() > MAX_PATH_LENGTH {
        return Err(invalid());
    }
    let segments: Vec<&str> = path.split('/').collect();
    if segments.len() > MAX_PATH_DEPTH {
        return Err(invalid());
    }
    for segment in &segments {
        let plain = !segment.is_empty()
            && !segment.starts_with('.')
            && segment
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'));
        if !plain {
            return Err(invalid());
        }
    }
    Ok(path.to_owned())
}

fn validate_key(key: &str) -> Result<(), AppsError> {
    if key.is_empty() || key.len() > MAX_KEY_BYTES || key.chars().any(char::is_control) {
        return Err(AppsError::Invalid(format!(
            "a storage key must be 1 to {MAX_KEY_BYTES} bytes without control characters"
        )));
    }
    Ok(())
}

fn validate_files(
    files: Vec<AppFile>,
    staged: &[Staged],
) -> Result<BTreeMap<String, Incoming<'_>>, AppsError> {
    let incoming = files
        .into_iter()
        .map(|file| (file.path, Incoming::Inline(file.content)))
        .chain(
            staged
                .iter()
                .map(|staged| (staged.path.clone(), Incoming::Staged(staged))),
        );
    let mut validated = BTreeMap::new();
    for (path, content) in incoming {
        let path = validate_path(&path)?;
        if is_text(&path) {
            let utf8 = match &content {
                Incoming::Inline(bytes) => std::str::from_utf8(bytes).is_ok(),
                Incoming::Staged(staged) => utf8_file(&staged.file).map_err(storage)?,
            };
            if !utf8 {
                return Err(AppsError::Invalid(format!("{path:?} is not valid UTF-8")));
            }
        }
        if validated.insert(path.clone(), content).is_some() {
            return Err(AppsError::Invalid(format!("{path:?} is listed twice")));
        }
    }
    check_unique(validated.keys())?;
    check_nesting(validated.keys())?;
    check_totals(
        validated.len(),
        validated.values().map(Incoming::bytes).sum(),
    )?;
    Ok(validated)
}

fn check_unique<'a>(paths: impl Iterator<Item = &'a String>) -> Result<(), AppsError> {
    let mut seen = BTreeSet::new();
    for path in paths {
        if !seen.insert(path.to_lowercase()) {
            return Err(AppsError::Invalid(format!(
                "{path:?} differs from another file only by letter case"
            )));
        }
    }
    Ok(())
}

fn check_nesting<'a>(paths: impl Iterator<Item = &'a String> + Clone) -> Result<(), AppsError> {
    let files: BTreeSet<&str> = paths.clone().map(String::as_str).collect();
    let clash = paths
        .flat_map(|path| path.match_indices('/').map(|(index, _)| &path[..index]))
        .find(|folder| files.contains(folder));
    match clash {
        Some(folder) => Err(AppsError::InvalidPath(folder.to_owned())),
        None => Ok(()),
    }
}

fn check_totals(files: usize, bytes: u64) -> Result<(), AppsError> {
    if files > MAX_FILES {
        return Err(AppsError::TooLarge(format!(
            "an app may hold at most {MAX_FILES} files"
        )));
    }
    if bytes > MAX_APP_BYTES {
        return Err(AppsError::TooLarge(format!(
            "an app may hold at most {MAX_APP_BYTES} bytes"
        )));
    }
    Ok(())
}

fn validate_entry(entry: &str, files: &BTreeMap<String, Incoming>) -> Result<String, AppsError> {
    let entry = validate_path(entry)?;
    if !files.contains_key(&entry) {
        return Err(AppsError::Invalid(format!(
            "the entry file {entry:?} is not part of the app"
        )));
    }
    validate_entry_kind(&entry)?;
    Ok(entry)
}

fn validate_entry_kind(entry: &str) -> Result<(), AppsError> {
    if entry.ends_with(".html") || entry.ends_with(".htm") {
        Ok(())
    } else {
        Err(AppsError::Invalid(format!(
            "the entry file {entry:?} must be an HTML file"
        )))
    }
}

fn apply_metadata(
    manifest: &mut AppManifest,
    name: Option<String>,
    description: Option<String>,
    icon: Option<String>,
    tags: Option<Vec<String>>,
) -> Result<(), AppsError> {
    if let Some(name) = name {
        let name = name.trim().to_owned();
        if name.is_empty() || name.chars().count() > MAX_NAME_CHARS {
            return Err(AppsError::Invalid(format!(
                "an app name must be 1 to {MAX_NAME_CHARS} characters"
            )));
        }
        manifest.name = name;
    }
    if let Some(description) = description {
        if description.chars().count() > MAX_DESCRIPTION_CHARS {
            return Err(AppsError::Invalid(format!(
                "an app description may be at most {MAX_DESCRIPTION_CHARS} characters"
            )));
        }
        manifest.description = description.trim().to_owned();
    }
    if let Some(icon) = icon {
        if icon.chars().count() > MAX_ICON_CHARS {
            return Err(AppsError::Invalid(format!(
                "an app icon may be at most {MAX_ICON_CHARS} characters"
            )));
        }
        manifest.icon = icon.trim().to_owned();
    }
    if let Some(tags) = tags {
        if tags.len() > MAX_TAGS
            || tags
                .iter()
                .any(|tag| tag.trim().is_empty() || tag.chars().count() > MAX_TAG_CHARS)
        {
            return Err(AppsError::Invalid(format!(
                "an app may have at most {MAX_TAGS} tags of 1 to {MAX_TAG_CHARS} characters"
            )));
        }
        manifest.tags = tags.into_iter().map(|tag| tag.trim().to_owned()).collect();
    }
    Ok(())
}

fn count(manifest: &mut AppManifest, sizes: impl Iterator<Item = u64>) {
    let (files, bytes) = sizes.fold((0u32, 0u64), |(files, bytes), size| {
        (files + 1, bytes + size)
    });
    manifest.file_count = files;
    manifest.total_bytes = bytes;
}

fn is_text(path: &str) -> bool {
    path.rsplit_once('.').is_some_and(|(_, extension)| {
        TEXT_EXTENSIONS.contains(&extension.to_ascii_lowercase().as_str())
    })
}

fn no_symlinks(base: &Path, relative: &str) -> Result<PathBuf, AppsError> {
    let mut current = base.to_owned();
    for segment in relative.split('/') {
        current.push(segment);
        match fs::symlink_metadata(&current) {
            Ok(metadata) if metadata.file_type().is_symlink() => {
                return Err(AppsError::InvalidPath(relative.to_owned()));
            }
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => break,
            Err(error) => return Err(storage(error)),
        }
    }
    Ok(base.join(relative))
}

fn write_tree(dir: &Path, files: &BTreeMap<String, Incoming>) -> io::Result<()> {
    make_dir(dir)?;
    for (path, content) in files {
        place_file(dir, path, content)?;
    }
    sync_tree(dir)
}

fn sync_tree(dir: &Path) -> io::Result<()> {
    let mut pending = vec![dir.to_owned()];
    while let Some(current) = pending.pop() {
        for entry in fs::read_dir(&current)? {
            let entry = entry?;
            let kind = entry.file_type()?;
            if kind.is_dir() {
                pending.push(entry.path());
            } else if kind.is_file() {
                fs::OpenOptions::new()
                    .read(true)
                    .custom_flags(OFlags::NOFOLLOW.bits() as i32)
                    .open(entry.path())?
                    .sync_all()?;
            }
        }
        sync_dir(&current)?;
    }
    Ok(())
}

fn place_file(base: &Path, relative: &str, content: &Incoming) -> io::Result<()> {
    let target = prepare_target(base, relative)?;
    match content {
        Incoming::Inline(bytes) => {
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(FILE_MODE)
                .custom_flags(OFlags::NOFOLLOW.bits() as i32)
                .open(&target)?;
            file.write_all(bytes)
        }
        Incoming::Staged(staged) => fs::rename(&staged.file, &target),
    }
}

fn link_file(from: &Path, to: &Path, relative: &str) -> io::Result<()> {
    let source =
        no_symlinks(from, relative).map_err(|error| io::Error::other(error.to_string()))?;
    if !fs::symlink_metadata(&source)?.is_file() {
        return Err(io::Error::other(format!(
            "{relative} is not a regular file"
        )));
    }
    let target = prepare_target(to, relative)?;
    fs::hard_link(&source, &target).or_else(|_| fs::copy(&source, &target).map(drop))
}

fn utf8_file(path: &Path) -> io::Result<bool> {
    let mut file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(OFlags::NOFOLLOW.bits() as i32)
        .open(path)?;
    let mut buffer = vec![0; 64 * 1024];
    let mut carried = 0;
    loop {
        let read = io::Read::read(&mut file, &mut buffer[carried..])?;
        if read == 0 {
            return Ok(carried == 0);
        }
        let end = carried + read;
        carried = match std::str::from_utf8(&buffer[..end]) {
            Ok(_) => 0,
            Err(error) if error.error_len().is_none() => {
                buffer.copy_within(error.valid_up_to()..end, 0);
                end - error.valid_up_to()
            }
            Err(_) => return Ok(false),
        };
    }
}

fn prepare_target(base: &Path, relative: &str) -> io::Result<PathBuf> {
    let target =
        no_symlinks(base, relative).map_err(|error| io::Error::other(error.to_string()))?;
    if let Some(parent) = target.parent() {
        make_dir(parent)?;
    }
    Ok(target)
}

fn write_json(path: &Path, value: &impl serde::Serialize) -> io::Result<()> {
    write_atomic(
        path,
        &serde_json::to_vec_pretty(value).map_err(io::Error::other)?,
    )
}

fn write_atomic(path: &Path, content: &[u8]) -> io::Result<()> {
    let name = path
        .file_name()
        .ok_or_else(|| io::Error::other("a file path has no name"))?
        .to_string_lossy();
    let temp = path.with_file_name(format!(".{name}.tmp-{}", suffix()?));
    let written = (|| {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(FILE_MODE)
            .custom_flags(OFlags::NOFOLLOW.bits() as i32)
            .open(&temp)?;
        file.write_all(content)?;
        file.sync_all()?;
        fs::rename(&temp, path)
    })();
    if written.is_err() {
        fs::remove_file(&temp).ok();
    }
    written?;
    if let Some(parent) = path.parent() {
        sync_dir(parent)?;
    }
    Ok(())
}

fn list_tree(dir: &Path) -> io::Result<Vec<AppFileInfo>> {
    let mut files = Vec::new();
    let mut pending = vec![(dir.to_owned(), String::new())];
    while let Some((current, prefix)) = pending.pop() {
        let read = match fs::read_dir(&current) {
            Ok(read) => read,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        };
        for entry in read {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') {
                continue;
            }
            let path = format!("{prefix}{name}");
            let file_type = entry.file_type()?;
            if file_type.is_dir() {
                pending.push((entry.path(), format!("{path}/")));
            } else if file_type.is_file() {
                files.push(AppFileInfo {
                    path,
                    bytes: entry.metadata()?.len(),
                });
            }
        }
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(files)
}

fn files_dir_name(generation: u64) -> String {
    format!("{FILES_PREFIX}{generation}")
}

fn tidy(app: &Path, generation: u64) {
    if let Err(error) = collect_garbage(app, generation) {
        eprintln!("cannot tidy {}: {error}", app.display());
    }
}

fn collect_garbage(app: &Path, generation: u64) -> io::Result<()> {
    let current = files_dir_name(generation);
    for entry in fs::read_dir(app)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let stale_files = name.starts_with(FILES_PREFIX) && name != current;
        if stale_files || name.starts_with('.') {
            remove_any(&entry.path())?;
        }
    }
    sync_dir(app)
}

fn read_no_follow(path: &Path) -> io::Result<Vec<u8>> {
    let mut file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(OFlags::NOFOLLOW.bits() as i32)
        .open(path)?;
    let mut content = Vec::new();
    io::Read::read_to_end(&mut file, &mut content)?;
    Ok(content)
}

fn make_dir(dir: &Path) -> io::Result<()> {
    fs::DirBuilder::new()
        .recursive(true)
        .mode(DIR_MODE)
        .create(dir)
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

fn suffix() -> io::Result<String> {
    random_hex::<8>().map_err(io::Error::other)
}

fn storage(error: io::Error) -> AppsError {
    AppsError::Storage(error.to_string())
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as u64)
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::{MetadataExt, symlink};
    use std::sync::atomic::{AtomicU64, Ordering};

    use mango_protocol::apps::AppUpload;

    use super::*;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let path = std::env::temp_dir().join(format!(
                "mango-apps-store-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::SeqCst)
            ));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).ok();
        }
    }

    fn file(path: &str, content: &str) -> AppFile {
        AppFile {
            path: path.to_owned(),
            content: content.as_bytes().to_vec(),
        }
    }

    fn draft(slug: &str, files: Vec<AppFile>) -> AppDraft {
        AppDraft {
            slug: slug.to_owned(),
            name: "Counter".to_owned(),
            description: "Counts".to_owned(),
            icon: "🔢".to_owned(),
            entry: None,
            tags: vec!["tools".to_owned()],
            files,
            uploads: Vec::new(),
            background: false,
        }
    }

    fn leftovers(dir: &Path) -> Vec<String> {
        let mut found = Vec::new();
        let mut pending = vec![dir.to_owned()];
        while let Some(current) = pending.pop() {
            for entry in fs::read_dir(current).unwrap() {
                let entry = entry.unwrap();
                let name = entry.file_name().to_string_lossy().into_owned();
                if name.starts_with('.') {
                    found.push(entry.path().display().to_string());
                }
                if entry.file_type().unwrap().is_dir() {
                    pending.push(entry.path());
                }
            }
        }
        found
    }

    #[test]
    fn create_read_update_and_delete_an_app_across_reopen() {
        let dir = TempDir::new();
        let store = Store::open(&dir.0).unwrap();
        let created = store
            .create(
                draft(
                    "counter",
                    vec![
                        file("index.html", "<h1>hi</h1><script src=\"app.js\"></script>"),
                        file("app.js", "console.log(1)"),
                        AppFile {
                            path: "assets/logo.png".to_owned(),
                            content: vec![0x89, 0x50, 0xff, 0x00],
                        },
                    ],
                ),
                Some(BotId(4)),
            )
            .unwrap();
        assert_eq!(created.entry, "index.html");
        assert_eq!(created.file_count, 3);
        assert_eq!(created.created_by_bot, Some(BotId(4)));
        assert_eq!(
            store.file("counter", "app.js").unwrap().content,
            b"console.log(1)"
        );
        assert_eq!(
            store
                .files("counter")
                .unwrap()
                .into_iter()
                .map(|info| info.path)
                .collect::<Vec<_>>(),
            ["app.js", "assets/logo.png", "index.html"]
        );
        assert!(matches!(
            store.create(draft("counter", vec![file("index.html", "x")]), None),
            Err(AppsError::AppExists(_))
        ));

        let updated = store
            .update(
                "counter",
                AppPatch {
                    name: Some("Clicker".to_owned()),
                    files: vec![file("app.js", "console.log(2)")],
                    remove: vec!["assets/logo.png".to_owned()],
                    ..AppPatch::default()
                },
            )
            .unwrap();
        assert_eq!(updated.name, "Clicker");
        assert_eq!(updated.file_count, 2);
        assert!(updated.updated_at_ms > created.updated_at_ms);
        assert!(!dir.0.join("counter/files-2/assets").exists());
        assert!(!dir.0.join("counter/files-1").exists());
        assert_eq!(leftovers(&dir.0), Vec::<String>::new());

        let reopened = Store::open(&dir.0).unwrap();
        assert_eq!(reopened.load_all().unwrap()["counter"], updated);
        assert_eq!(
            reopened.file("counter", "app.js").unwrap().content,
            b"console.log(2)"
        );

        let replaced = reopened
            .update(
                "counter",
                AppPatch {
                    files: vec![file("main.html", "<p>new</p>")],
                    entry: Some("main.html".to_owned()),
                    replace_files: true,
                    ..AppPatch::default()
                },
            )
            .unwrap();
        assert_eq!(replaced.entry, "main.html");
        assert_eq!(replaced.file_count, 1);
        assert!(matches!(
            reopened.file("counter", "app.js"),
            Err(AppsError::UnknownFile(_))
        ));
        assert_eq!(leftovers(&dir.0), Vec::<String>::new());

        assert!(matches!(
            reopened.update(
                "counter",
                AppPatch {
                    files: vec![file("MAIN.html", "x")],
                    ..AppPatch::default()
                },
            ),
            Err(AppsError::Invalid(_))
        ));
        assert!(matches!(
            reopened.update(
                "counter",
                AppPatch {
                    files: vec![file("main.html/inner.js", "x")],
                    ..AppPatch::default()
                },
            ),
            Err(AppsError::InvalidPath(_))
        ));
        reopened.delete("counter").unwrap();
        assert!(reopened.load_all().unwrap().is_empty());
        assert!(matches!(
            reopened.delete("counter"),
            Err(AppsError::UnknownApp(_))
        ));
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 0);
    }

    #[test]
    fn backend_sources_are_text_flag_the_app_and_survive_reopen() {
        let dir = TempDir::new();
        fs::create_dir_all(dir.0.join(CARGO_TARGET).join("release")).unwrap();
        let store = Store::open(&dir.0).unwrap();
        assert!(dir.0.join(CARGO_TARGET).join("release").is_dir());
        let created = store
            .create(
                AppDraft {
                    background: true,
                    ..draft(
                        "feed",
                        vec![
                            file("index.html", "x"),
                            file("backend/Cargo.toml", "[package]"),
                            file("backend/Cargo.lock", "version = 4"),
                            file("backend/src/main.rs", "fn main() {}"),
                        ],
                    )
                },
                None,
            )
            .unwrap();
        assert!(created.has_backend);
        assert!(created.background);
        assert_eq!(
            store
                .backend_files("feed")
                .unwrap()
                .into_keys()
                .collect::<Vec<_>>(),
            ["Cargo.lock", "Cargo.toml", "src/main.rs"]
        );
        assert!(matches!(
            store.update(
                "feed",
                AppPatch {
                    files: vec![AppFile {
                        path: "backend/src/main.rs".to_owned(),
                        content: vec![0xff],
                    }],
                    ..AppPatch::default()
                },
            ),
            Err(AppsError::Invalid(_))
        ));
        let frontend = store
            .update(
                "feed",
                AppPatch {
                    files: vec![file("index.html", "y")],
                    background: Some(false),
                    ..AppPatch::default()
                },
            )
            .unwrap();
        assert!(frontend.has_backend);
        assert!(!frontend.background);
        let removed = store
            .update(
                "feed",
                AppPatch {
                    remove: vec!["backend/Cargo.toml".to_owned()],
                    ..AppPatch::default()
                },
            )
            .unwrap();
        assert!(!removed.has_backend);

        let mut saved: serde_json::Value =
            serde_json::from_slice(&fs::read(dir.0.join("feed/manifest.json")).unwrap()).unwrap();
        let manifest = saved["manifest"].as_object_mut().unwrap();
        manifest.remove("background");
        manifest.remove("has_backend");
        fs::write(
            dir.0.join("feed/manifest.json"),
            serde_json::to_vec(&saved).unwrap(),
        )
        .unwrap();
        let reopened = Store::open(&dir.0).unwrap().load_all().unwrap();
        assert!(!reopened["feed"].background);
        assert!(!reopened["feed"].has_backend);
    }

    fn upload(store: &Store, content: &[u8]) -> String {
        let id = store.uploads().begin(content.len() as u64).unwrap();
        for (index, chunk) in content.chunks(MAX_TRANSFER_CHUNK_BYTES).enumerate() {
            store
                .uploads()
                .chunk(&id, (index * MAX_TRANSFER_CHUNK_BYTES) as u64, chunk)
                .unwrap();
        }
        id
    }

    fn staged(path: &str, upload: String) -> AppUpload {
        AppUpload {
            path: path.to_owned(),
            upload,
        }
    }

    fn read_ranges(store: &Store, slug: &str, path: &str) -> Vec<u8> {
        let mut content = Vec::new();
        loop {
            let (size, _, data) = store
                .file_range(
                    slug,
                    path,
                    content.len() as u64,
                    MAX_TRANSFER_CHUNK_BYTES as u64,
                )
                .unwrap();
            content.extend(data);
            if content.len() as u64 == size {
                return content;
            }
        }
    }

    #[test]
    fn large_bundles_with_many_files_and_staged_binaries_keep_their_bytes() {
        let dir = TempDir::new();
        let store = Store::open(&dir.0).unwrap();
        let binary: Vec<u8> = (0..MAX_INLINE_BYTES + 3 * MAX_TRANSFER_CHUNK_BYTES + 7)
            .map(|index| (index % 251) as u8)
            .collect();
        let script = "x".repeat(5 * 1024 * 1024);
        let mut files = vec![file("index.html", "<p>big</p>"), file("app.js", &script)];
        files.extend((0..300).map(|index| file(&format!("assets/a{index}.css"), "a{}")));
        let created = store
            .create(
                AppDraft {
                    uploads: vec![staged("media/model.wasm", upload(&store, &binary))],
                    ..draft("big", files)
                },
                None,
            )
            .unwrap();
        assert_eq!(created.file_count, 303);
        assert_eq!(
            created.total_bytes,
            (binary.len() + script.len() + 10 + 300 * 3) as u64
        );
        assert_eq!(
            store.file("big", "app.js").unwrap().content.len(),
            script.len()
        );
        assert!(matches!(
            store.file("big", "media/model.wasm"),
            Err(AppsError::TooLarge(_))
        ));
        assert_eq!(read_ranges(&store, "big", "media/model.wasm"), binary);
        assert!(matches!(
            store.file_range("big", "app.js", 0, MAX_TRANSFER_CHUNK_BYTES as u64 + 1),
            Err(AppsError::Invalid(_))
        ));
        assert_eq!(
            store
                .file_range("big", "app.js", script.len() as u64 + 1, 1)
                .unwrap(),
            (script.len() as u64, 1, Vec::new())
        );
        let inlined: Vec<String> = store
            .contents("big")
            .unwrap()
            .into_iter()
            .map(|file| file.path)
            .collect();
        assert!(inlined.contains(&"app.js".to_owned()));
        assert!(!inlined.contains(&"media/model.wasm".to_owned()));
        assert_eq!(inlined.len(), 302);

        let before = fs::metadata(dir.0.join("big/files-1/media/model.wasm"))
            .unwrap()
            .ino();
        store
            .update(
                "big",
                AppPatch {
                    files: vec![file("index.html", "<p>v2</p>")],
                    ..AppPatch::default()
                },
            )
            .unwrap();
        let after = fs::metadata(dir.0.join("big/files-2/media/model.wasm")).unwrap();
        assert_eq!(after.ino(), before);
        assert_eq!(store.file_range("big", "app.js", 0, 1).unwrap().1, 2);
        assert_eq!(read_ranges(&store, "big", "media/model.wasm"), binary);
        assert_eq!(fs::read_dir(dir.0.join(UPLOADS)).unwrap().count(), 0);
        assert_eq!(
            fs::read_dir(dir.0.join("big"))
                .unwrap()
                .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
                .filter(|name| name.starts_with(FILES_PREFIX))
                .collect::<Vec<_>>(),
            ["files-2"]
        );
    }

    #[test]
    fn uploads_must_be_complete_known_and_valid_and_are_consumed_on_refusal() {
        let dir = TempDir::new();
        let store = Store::open(&dir.0).unwrap();
        let partial = store.uploads().begin(10).unwrap();
        store.uploads().chunk(&partial, 0, b"12345").unwrap();
        assert!(matches!(
            store.uploads().chunk(&partial, 7, b"x"),
            Err(AppsError::Invalid(_))
        ));
        assert!(matches!(
            store.uploads().chunk(&partial, 5, b"too long!!!"),
            Err(AppsError::Invalid(_))
        ));
        assert!(matches!(
            store.uploads().begin(MAX_APP_BYTES + 1),
            Err(AppsError::TooLarge(_))
        ));
        let entry = || draft("app", vec![file("index.html", "x")]);
        for uploads in [
            vec![staged("a.bin", partial)],
            vec![staged("a.bin", "missing".to_owned())],
            vec![staged("app.js", upload(&store, &[0xff, 0xfe]))],
            vec![staged("../a.bin", upload(&store, b"1"))],
            vec![staged("index.html", upload(&store, b"dupe"))],
        ] {
            assert!(
                store
                    .create(AppDraft { uploads, ..entry() }, None,)
                    .is_err()
            );
        }
        assert_eq!(fs::read_dir(dir.0.join(UPLOADS)).unwrap().count(), 0);
        let discarded = upload(&store, b"bytes");
        store.uploads().discard(std::slice::from_ref(&discarded));
        assert!(matches!(
            store.create(
                AppDraft {
                    uploads: vec![staged("a.bin", discarded)],
                    ..entry()
                },
                None,
            ),
            Err(AppsError::Invalid(_))
        ));
        store.create(entry(), None).unwrap();
        assert!(matches!(
            store.update(
                "app",
                AppPatch {
                    files: vec![file("index.html", "y")],
                    remove: vec!["index.html".to_owned()],
                    ..AppPatch::default()
                },
            ),
            Err(AppsError::Invalid(_))
        ));
        let first = store.uploads().begin(MAX_APP_BYTES).unwrap();
        let second = store.uploads().begin(MAX_APP_BYTES).unwrap();
        assert!(matches!(
            store.uploads().begin(1),
            Err(AppsError::TooLarge(_))
        ));
        store.uploads().discard(&[first, second]);
        store.uploads().begin(1).unwrap();
        assert_eq!(fs::read_dir(dir.0.join(UPLOADS)).unwrap().count(), 1);
        Store::open(&dir.0).unwrap();
        assert!(!dir.0.join(UPLOADS).exists());
        assert!(check_totals(MAX_FILES + 1, 0).is_err());
        assert!(check_totals(MAX_FILES, MAX_APP_BYTES + 1).is_err());
        check_totals(MAX_FILES, MAX_APP_BYTES).unwrap();
    }

    #[test]
    fn staged_text_is_checked_as_utf8_across_read_boundaries() {
        let dir = TempDir::new();
        let store = Store::open(&dir.0).unwrap();
        let mut text = "a".repeat(64 * 1024 - 1).into_bytes();
        text.extend("é€😀\n".repeat(30_000).as_bytes());
        let mut broken = text.clone();
        broken.insert(64 * 1024 + 1, 0xff);
        let mut truncated = text.clone();
        truncated.extend([0xf0, 0x9f]);
        for (content, valid) in [(text, true), (broken, false), (truncated, false)] {
            let created = store.create(
                AppDraft {
                    uploads: vec![staged("app.js", upload(&store, &content))],
                    ..draft("utf8", vec![file("index.html", "x")])
                },
                None,
            );
            assert_eq!(created.is_ok(), valid);
            if valid {
                assert_eq!(read_ranges(&store, "utf8", "app.js"), content);
                store.delete("utf8").unwrap();
            }
        }
    }

    #[test]
    fn slugs_and_paths_reject_traversal_and_odd_names() {
        for slug in [
            "",
            "Upper",
            "a_b",
            "-a",
            "a-",
            "a--b",
            "../x",
            "a/b",
            &"a".repeat(49),
        ] {
            assert!(validate_slug(slug).is_err(), "{slug:?}");
        }
        for slug in ["a", "habit-tracker", "x1-2y"] {
            validate_slug(slug).unwrap();
        }
        for path in [
            "",
            "../etc/passwd",
            "a/../b",
            "/abs",
            "a//b",
            ".hidden",
            "a/.git/x",
            "a\\b",
            "sp ace.js",
            "a/b/c/d/e/f/g/h/i.js",
        ] {
            assert!(validate_path(path).is_err(), "{path:?}");
        }
        for path in ["index.html", "assets/img/logo-2.png", "a_b.min.js"] {
            validate_path(path).unwrap();
        }
    }

    #[test]
    fn invalid_drafts_are_refused_without_leaving_files() {
        let dir = TempDir::new();
        let store = Store::open(&dir.0).unwrap();
        let refusals = [
            draft("no-entry", vec![file("app.js", "1")]),
            draft(
                "bad-path",
                vec![file("index.html", "x"), file("../x.js", "1")],
            ),
            draft(
                "dupe",
                vec![file("index.html", "x"), file("index.html", "y")],
            ),
            draft(
                "collide",
                vec![file("index.html", "x"), file("a", "1"), file("a/b.js", "2")],
            ),
            draft(
                "case-dupe",
                vec![
                    file("index.html", "x"),
                    file("App.js", "1"),
                    file("app.js", "2"),
                ],
            ),
            draft(
                "not-utf8",
                vec![AppFile {
                    path: "index.html".to_owned(),
                    content: vec![0xff, 0xfe],
                }],
            ),
            draft(
                "too-many",
                (0..=MAX_FILES)
                    .map(|index| file(&format!("f{index}.html"), "x"))
                    .collect(),
            ),
            AppDraft {
                name: "   ".to_owned(),
                ..draft("blank-name", vec![file("index.html", "x")])
            },
            AppDraft {
                entry: Some("app.js".to_owned()),
                ..draft(
                    "js-entry",
                    vec![file("index.html", "x"), file("app.js", "1")],
                )
            },
        ];
        for refused in refusals {
            let slug = refused.slug.clone();
            assert!(store.create(refused, None).is_err(), "{slug}");
        }
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 0);
    }

    #[test]
    fn symlinks_inside_an_app_are_never_followed() {
        let dir = TempDir::new();
        let outside = TempDir::new();
        fs::write(outside.0.join("secret.txt"), "secret").unwrap();
        let store = Store::open(&dir.0).unwrap();
        store
            .create(draft("app", vec![file("index.html", "x")]), None)
            .unwrap();
        symlink(&outside.0, dir.0.join("app/files-1/escape")).unwrap();
        symlink(
            outside.0.join("secret.txt"),
            dir.0.join("app/files-1/leak.txt"),
        )
        .unwrap();
        assert!(matches!(
            store.file("app", "escape/secret.txt"),
            Err(AppsError::InvalidPath(_))
        ));
        assert!(matches!(
            store.file("app", "leak.txt"),
            Err(AppsError::InvalidPath(_))
        ));
        let updated = store
            .update(
                "app",
                AppPatch {
                    files: vec![file("escape/evil.js", "1")],
                    ..AppPatch::default()
                },
            )
            .unwrap();
        assert_eq!(updated.file_count, 2);
        assert!(!outside.0.join("evil.js").exists());
        assert!(!dir.0.join("app/files-2/leak.txt").exists());
        assert!(dir.0.join("app/files-2/escape").is_dir());
        assert!(
            !store
                .files("app")
                .unwrap()
                .iter()
                .any(|info| info.path.contains("secret"))
        );
        fs::remove_dir_all(dir.0.join("app")).unwrap();
        symlink(&outside.0, dir.0.join("app")).unwrap();
        assert!(matches!(
            store.file("app", "secret.txt"),
            Err(AppsError::InvalidPath(_))
        ));
    }

    #[test]
    fn key_value_storage_persists_and_enforces_limits() {
        let dir = TempDir::new();
        let store = Store::open(&dir.0).unwrap();
        store
            .create(draft("kv", vec![file("index.html", "x")]), None)
            .unwrap();
        store
            .kv_set("kv", "count".to_owned(), "3".to_owned())
            .unwrap();
        store
            .kv_set("kv", "todo".to_owned(), "{\"done\":false}".to_owned())
            .unwrap();
        let reopened = Store::open(&dir.0).unwrap();
        assert_eq!(
            reopened.kv_get("kv", "count").unwrap(),
            Some("3".to_owned())
        );
        assert_eq!(
            reopened
                .kv_list("kv")
                .unwrap()
                .into_iter()
                .map(|entry| entry.key)
                .collect::<Vec<_>>(),
            ["count", "todo"]
        );
        reopened.kv_delete("kv", "count").unwrap();
        assert_eq!(reopened.kv_get("kv", "count").unwrap(), None);
        assert!(matches!(
            reopened.kv_set("kv", "bad".to_owned(), "not json".to_owned()),
            Err(AppsError::Invalid(_))
        ));
        assert!(matches!(
            reopened.kv_set("kv", String::new(), "1".to_owned()),
            Err(AppsError::Invalid(_))
        ));
        assert!(matches!(
            reopened.kv_set(
                "kv",
                "big".to_owned(),
                format!("\"{}\"", "a".repeat(MAX_VALUE_BYTES))
            ),
            Err(AppsError::TooLarge(_))
        ));
        assert!(matches!(
            reopened.kv_set("missing", "k".to_owned(), "1".to_owned()),
            Err(AppsError::UnknownApp(_))
        ));
        reopened.kv_clear("kv").unwrap();
        assert!(reopened.kv_list("kv").unwrap().is_empty());
        assert_eq!(leftovers(&dir.0), Vec::<String>::new());
    }

    #[test]
    fn open_removes_interrupted_staging_and_stale_generations() {
        let dir = TempDir::new();
        let store = Store::open(&dir.0).unwrap();
        store
            .create(draft("app", vec![file("index.html", "x")]), None)
            .unwrap();
        fs::create_dir_all(dir.0.join(".other.tmp-1/files-1")).unwrap();
        fs::write(dir.0.join(".stray.tmp-2"), "x").unwrap();
        fs::create_dir_all(dir.0.join("app/files-2")).unwrap();
        fs::create_dir_all(dir.0.join("app/.files-3.tmp-ab")).unwrap();
        let reopened = Store::open(&dir.0).unwrap();
        assert_eq!(reopened.load_all().unwrap().len(), 1);
        let mut names: Vec<String> = fs::read_dir(dir.0.join("app"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        assert_eq!(names, ["files-1", "manifest.json"]);
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1);
        assert_eq!(reopened.file("app", "index.html").unwrap().content, b"x");
    }
}
