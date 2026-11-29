use std::collections::BTreeMap;
use std::io;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use ring::aead::{Aad, CHACHA20_POLY1305, LessSafeKey, NONCE_LEN, Nonce, UnboundKey};
use ring::rand::{SecureRandom, SystemRandom};
use tokio::io::AsyncWriteExt;

use crate::family::{Entry, VaultError};

const VAULT_FILE: &str = "vault";
const VAULT_TEMP: &str = "vault.tmp";
const KEY_FILE: &str = "vault.key";
const KEY_TEMP: &str = "vault.key.tmp";
const HEADER: &[u8] = b"mango-vault\x01";
const KEY_LEN: usize = 32;
const PRIVATE_FILE_MODE: u32 = 0o600;
const DIR_MODE: u32 = 0o700;
const GROUP_OR_OTHER_BITS: u32 = 0o077;

pub type Entries = BTreeMap<String, Entry>;

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("{}: {source}", path.display())]
    Io { path: PathBuf, source: io::Error },
    #[error("{} is open to group or other users; restrict it to mode 0700", .0.display())]
    DirTooOpen(PathBuf),
    #[error("key file {} is missing while the vault file exists", .0.display())]
    KeyMissing(PathBuf),
    #[error("{} does not hold a {KEY_LEN}-byte key", .0.display())]
    KeyMalformed(PathBuf),
    #[error("{} failed authentication: the file was modified or the key does not match", .0.display())]
    Undecryptable(PathBuf),
    #[error("{}: cannot decode entries: {source}", path.display())]
    Decode {
        path: PathBuf,
        source: postcard::Error,
    },
    #[error("cannot encode entries: {0}")]
    Encode(postcard::Error),
    #[error("the system cryptography failed")]
    Crypto,
}

impl From<StoreError> for VaultError {
    fn from(error: StoreError) -> Self {
        Self::Storage(error.to_string())
    }
}

pub struct Store {
    dir: PathBuf,
}

impl Store {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    pub async fn load(&self) -> Result<Entries, StoreError> {
        if !self.check_dir().await? {
            return Ok(Entries::new());
        }
        let path = self.dir.join(VAULT_FILE);
        let mut sealed = match tokio::fs::read(&path).await {
            Ok(sealed) => sealed,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Entries::new()),
            Err(source) => return Err(StoreError::Io { path, source }),
        };
        let key = self
            .read_key()
            .await?
            .ok_or_else(|| StoreError::KeyMissing(self.dir.join(KEY_FILE)))?;
        let Some(plaintext) = open(&key, &mut sealed) else {
            return Err(StoreError::Undecryptable(path));
        };
        postcard::from_bytes(plaintext).map_err(|source| StoreError::Decode { path, source })
    }

    pub async fn save(&self, entries: &Entries) -> Result<(), StoreError> {
        self.ensure_dir().await?;
        let key = match self.read_key().await? {
            Some(key) => key,
            None => self.create_key().await?,
        };
        let plaintext = postcard::to_allocvec(entries).map_err(StoreError::Encode)?;
        let sealed = seal(&key, plaintext)?;
        let temp = self.dir.join(VAULT_TEMP);
        let path = self.dir.join(VAULT_FILE);
        write_private(&temp, &sealed).await?;
        tokio::fs::rename(&temp, &path)
            .await
            .map_err(|source| StoreError::Io { path, source })?;
        self.sync_dir().await
    }

    async fn ensure_dir(&self) -> Result<(), StoreError> {
        if self.check_dir().await? {
            return Ok(());
        }
        tokio::fs::DirBuilder::new()
            .recursive(true)
            .mode(DIR_MODE)
            .create(&self.dir)
            .await
            .map_err(|source| StoreError::Io {
                path: self.dir.clone(),
                source,
            })
    }

    async fn check_dir(&self) -> Result<bool, StoreError> {
        match tokio::fs::metadata(&self.dir).await {
            Ok(metadata) if metadata.permissions().mode() & GROUP_OR_OTHER_BITS != 0 => {
                Err(StoreError::DirTooOpen(self.dir.clone()))
            }
            Ok(_) => Ok(true),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
            Err(source) => Err(StoreError::Io {
                path: self.dir.clone(),
                source,
            }),
        }
    }

    async fn read_key(&self) -> Result<Option<LessSafeKey>, StoreError> {
        let path = self.dir.join(KEY_FILE);
        match tokio::fs::read(&path).await {
            Ok(bytes) => key_from(&bytes, path).map(Some),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(source) => Err(StoreError::Io { path, source }),
        }
    }

    async fn create_key(&self) -> Result<LessSafeKey, StoreError> {
        let mut bytes = [0; KEY_LEN];
        SystemRandom::new()
            .fill(&mut bytes)
            .map_err(|_| StoreError::Crypto)?;
        let temp = self.dir.join(KEY_TEMP);
        let path = self.dir.join(KEY_FILE);
        write_private(&temp, &bytes).await?;
        let linked = tokio::fs::hard_link(&temp, &path).await;
        tokio::fs::remove_file(&temp)
            .await
            .map_err(|source| StoreError::Io { path: temp, source })?;
        match linked {
            Ok(()) => self.sync_dir().await?,
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(source) => return Err(StoreError::Io { path, source }),
        }
        self.read_key().await?.ok_or(StoreError::KeyMissing(path))
    }

    async fn sync_dir(&self) -> Result<(), StoreError> {
        let failed = |source| StoreError::Io {
            path: self.dir.clone(),
            source,
        };
        tokio::fs::File::open(&self.dir)
            .await
            .map_err(failed)?
            .sync_all()
            .await
            .map_err(failed)
    }
}

fn key_from(bytes: &[u8], path: PathBuf) -> Result<LessSafeKey, StoreError> {
    UnboundKey::new(&CHACHA20_POLY1305, bytes)
        .map(LessSafeKey::new)
        .map_err(|_| StoreError::KeyMalformed(path))
}

fn seal(key: &LessSafeKey, mut plaintext: Vec<u8>) -> Result<Vec<u8>, StoreError> {
    let mut nonce = [0; NONCE_LEN];
    SystemRandom::new()
        .fill(&mut nonce)
        .map_err(|_| StoreError::Crypto)?;
    key.seal_in_place_append_tag(
        Nonce::assume_unique_for_key(nonce),
        Aad::from(HEADER),
        &mut plaintext,
    )
    .map_err(|_| StoreError::Crypto)?;
    Ok([HEADER, &nonce, &plaintext].concat())
}

fn open<'a>(key: &LessSafeKey, sealed: &'a mut [u8]) -> Option<&'a [u8]> {
    let (header, rest) = sealed.split_at_mut_checked(HEADER.len())?;
    if *header != *HEADER {
        return None;
    }
    let (nonce, ciphertext) = rest.split_at_mut_checked(NONCE_LEN)?;
    let nonce = Nonce::try_assume_unique_for_key(nonce).ok()?;
    let plaintext = key
        .open_in_place(nonce, Aad::from(HEADER), ciphertext)
        .ok()?;
    Some(plaintext)
}

async fn write_private(path: &Path, contents: &[u8]) -> Result<(), StoreError> {
    let failed = |source| StoreError::Io {
        path: path.to_owned(),
        source,
    };
    match tokio::fs::remove_file(path).await {
        Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(failed(error)),
        _ => {}
    }
    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(PRIVATE_FILE_MODE)
        .open(path)
        .await
        .map_err(failed)?;
    file.write_all(contents).await.map_err(failed)?;
    file.flush().await.map_err(failed)?;
    file.sync_all().await.map_err(failed)
}
