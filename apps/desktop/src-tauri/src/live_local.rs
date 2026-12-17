use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use mango_computer_use::swooplet::apps::AppCatalog;
use mango_computer_use::swooplet::server::ModelFiles;

const REFRESH: Duration = Duration::from_secs(60);
const SERVER_NAME: &str = "llama-server";
const SWOOPLET_APP: &str = "/Applications/Swooplet.app/Contents/Resources";

#[derive(Debug, Clone, thiserror::Error, PartialEq, Eq)]
pub enum LocateError {
    #[error(
        "llama-server was not found. Install Swooplet, run brew install llama.cpp, or choose the file in Settings"
    )]
    NoServer,
    #[error("{0} is not a file")]
    ServerGone(String),
    #[error("the Swooplet model (.gguf) was not found in {0}")]
    NoModel(String),
    #[error(
        "the part of the Swooplet model that sees and hears (mmproj .gguf) was not found in {0}"
    )]
    NoProjector(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ModelSearch {
    pub server: Option<PathBuf>,
    pub folder: Option<PathBuf>,
}

impl ModelSearch {
    pub fn chosen(server: &str, folder: &str) -> Self {
        let path = |text: &str| {
            Some(text.trim())
                .filter(|text| !text.is_empty())
                .map(PathBuf::from)
        };
        Self {
            server: path(server),
            folder: path(folder),
        }
    }
}

fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

fn server_candidates() -> Vec<PathBuf> {
    vec![
        Path::new(SWOOPLET_APP).join("engine").join(SERVER_NAME),
        Path::new("/opt/homebrew/bin").join(SERVER_NAME),
        Path::new("/usr/local/bin").join(SERVER_NAME),
    ]
}

fn folder_candidates() -> Vec<PathBuf> {
    let mut folders = vec![Path::new(SWOOPLET_APP).join("models")];
    if let Some(home) = home() {
        folders.push(home.join("Documents/swooplet/models"));
    }
    folders
}

fn weights(folder: &Path) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(folder)
        .map(|entries| {
            entries
                .flatten()
                .map(|entry| entry.path())
                .filter(|path| {
                    path.extension()
                        .is_some_and(|extension| extension == "gguf")
                })
                .collect()
        })
        .unwrap_or_default();
    files.sort_by_key(|path| std::fs::metadata(path).map_or(u64::MAX, |meta| meta.len()));
    files
}

fn is_projector(path: &Path) -> bool {
    path.file_name()
        .is_some_and(|name| name.to_string_lossy().contains("mmproj"))
}

fn in_folder(server: PathBuf, folder: &Path) -> Result<ModelFiles, LocateError> {
    let files = weights(folder);
    let shown = folder.display().to_string();
    Ok(ModelFiles {
        server,
        model: files
            .iter()
            .find(|path| !is_projector(path))
            .cloned()
            .ok_or_else(|| LocateError::NoModel(shown.clone()))?,
        projector: files
            .iter()
            .find(|path| is_projector(path))
            .cloned()
            .ok_or(LocateError::NoProjector(shown))?,
    })
}

pub fn locate(search: &ModelSearch) -> Result<ModelFiles, LocateError> {
    let server = match &search.server {
        Some(chosen) if chosen.is_file() => chosen.clone(),
        Some(chosen) => return Err(LocateError::ServerGone(chosen.display().to_string())),
        None => server_candidates()
            .into_iter()
            .find(|path| path.is_file())
            .ok_or(LocateError::NoServer)?,
    };
    match &search.folder {
        Some(folder) => in_folder(server, folder),
        None => {
            let folders = folder_candidates();
            folders
                .iter()
                .find_map(|folder| in_folder(server.clone(), folder).ok())
                .ok_or_else(|| {
                    LocateError::NoModel(
                        folders
                            .iter()
                            .map(|folder| folder.display().to_string())
                            .collect::<Vec<_>>()
                            .join(" or "),
                    )
                })
        }
    }
}

#[derive(Debug, Default)]
pub struct InstalledApps {
    roots: Vec<PathBuf>,
    known: Mutex<Option<(Instant, Vec<String>)>>,
}

impl InstalledApps {
    pub fn new(roots: Vec<PathBuf>) -> Self {
        Self {
            roots,
            known: Mutex::default(),
        }
    }

    pub fn system() -> Self {
        let mut roots: Vec<PathBuf> = [
            "/Applications",
            "/Applications/Utilities",
            "/System/Applications",
            "/System/Applications/Utilities",
        ]
        .iter()
        .map(PathBuf::from)
        .collect();
        if let Some(home) = home() {
            roots.push(home.join("Applications"));
        }
        Self::new(roots)
    }

    fn scan(&self) -> Vec<String> {
        let mut names: Vec<String> = self
            .roots
            .iter()
            .filter_map(|root| std::fs::read_dir(root).ok())
            .flat_map(|entries| entries.flatten())
            .map(|entry| entry.path())
            .filter(|path| path.extension().is_some_and(|extension| extension == "app"))
            .filter_map(|path| path.file_stem()?.to_str().map(str::to_owned))
            .collect();
        names.sort_by_key(|name| name.to_lowercase());
        names.dedup();
        names
    }
}

impl AppCatalog for InstalledApps {
    fn names(&self) -> Vec<String> {
        let mut known = self
            .known
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        match known.as_ref() {
            Some((at, names)) if at.elapsed() < REFRESH => names.clone(),
            _ => {
                let names = self.scan();
                *known = Some((Instant::now(), names.clone()));
                names
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("mango-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        folder
    }

    #[test]
    fn the_smallest_weights_and_the_projector_are_picked() {
        let folder = folder("weights");
        std::fs::write(folder.join("Swooplet.Q8.gguf"), vec![0; 64]).unwrap();
        std::fs::write(folder.join("Swooplet.Q4.gguf"), vec![0; 32]).unwrap();
        std::fs::write(folder.join("Swooplet.mmproj-Q4.gguf"), vec![0; 8]).unwrap();
        std::fs::write(folder.join("LICENSE"), "text").unwrap();
        let search = ModelSearch {
            server: Some(PathBuf::from("/bin/sh")),
            folder: Some(folder.clone()),
        };
        let files = locate(&search).unwrap();
        assert_eq!(files.server, PathBuf::from("/bin/sh"));
        assert_eq!(files.model, folder.join("Swooplet.Q4.gguf"));
        assert_eq!(files.projector, folder.join("Swooplet.mmproj-Q4.gguf"));
        std::fs::remove_file(folder.join("Swooplet.mmproj-Q4.gguf")).unwrap();
        assert!(matches!(locate(&search), Err(LocateError::NoProjector(_))));
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_chosen_server_that_is_gone_is_reported() {
        let search = ModelSearch::chosen(" /nonexistent/llama-server ", "");
        assert_eq!(search.folder, None);
        assert_eq!(
            locate(&search),
            Err(LocateError::ServerGone("/nonexistent/llama-server".into()))
        );
    }

    #[test]
    fn installed_apps_are_read_from_the_given_folders() {
        let root = folder("apps");
        std::fs::create_dir_all(root.join("Notes.app")).unwrap();
        std::fs::create_dir_all(root.join("Calculator.app")).unwrap();
        std::fs::create_dir_all(root.join("not-an-app")).unwrap();
        let apps = InstalledApps::new(vec![root.clone(), root.join("missing")]);
        assert_eq!(apps.names(), ["Calculator", "Notes"]);
        std::fs::remove_dir_all(root).unwrap();
    }
}
