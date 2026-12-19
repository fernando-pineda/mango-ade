use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use mango_computer_use::local::apps::{App, AppCatalog, Installed, catalog};
use mango_computer_use::local::notes::Notebook;
use mango_computer_use::local::server::ModelFiles;

const REFRESH: Duration = Duration::from_secs(60);
const SERVER_NAME: &str = "llama-server";
const SERVER_FOLDERS: [&str; 2] = ["/opt/homebrew/bin", "/usr/local/bin"];
const MODEL_PREFIX: &str = "mango-live";
const SUPPORT: &str = "Library/Application Support/Mango";
const MODELS: &str = "live-models";
const NOTES: &str = "live-notes.txt";

#[derive(Debug, Clone, thiserror::Error, PartialEq, Eq)]
pub enum LocateError {
    #[error("llama-server was not found. Run brew install llama.cpp")]
    NoServer,
    #[error("{0} is not a file")]
    ServerGone(String),
    #[error("the local model (a mango-live .gguf file) was not found in {0}")]
    NoModel(String),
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

fn support() -> PathBuf {
    home().unwrap_or_default().join(SUPPORT)
}

fn entries(folder: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(folder)
        .map(|found| found.flatten().map(|entry| entry.path()).collect())
        .unwrap_or_default()
}

fn is_model(path: &Path) -> bool {
    let named = path.file_name().is_some_and(|name| {
        name.to_string_lossy()
            .to_lowercase()
            .starts_with(MODEL_PREFIX)
    });
    named
        && path
            .extension()
            .is_some_and(|extension| extension == "gguf")
}

fn size(path: &Path) -> u64 {
    std::fs::metadata(path).map_or(u64::MAX, |meta| meta.len())
}

fn version(path: &Path) -> u32 {
    path.file_name()
        .and_then(|name| {
            name.to_string_lossy()
                .to_lowercase()
                .strip_prefix(MODEL_PREFIX)
                .map(str::to_owned)
        })
        .and_then(|rest| {
            let digits: String = rest
                .trim_start_matches(['-', '_'])
                .strip_prefix('v')?
                .chars()
                .take_while(char::is_ascii_digit)
                .collect();
            digits.parse().ok()
        })
        .unwrap_or(0)
}

fn model_in(folder: &Path) -> Option<PathBuf> {
    entries(folder)
        .into_iter()
        .filter(|path| is_model(path))
        .min_by_key(|path| (std::cmp::Reverse(version(path)), size(path), path.clone()))
}

pub fn locate(search: &ModelSearch) -> Result<ModelFiles, LocateError> {
    let server = match &search.server {
        Some(chosen) if chosen.is_file() => chosen.clone(),
        Some(chosen) => return Err(LocateError::ServerGone(chosen.display().to_string())),
        None => SERVER_FOLDERS
            .iter()
            .map(|folder| Path::new(folder).join(SERVER_NAME))
            .find(|path| path.is_file())
            .ok_or(LocateError::NoServer)?,
    };
    let folder = search
        .folder
        .clone()
        .unwrap_or_else(|| support().join(MODELS));
    let model =
        model_in(&folder).ok_or_else(|| LocateError::NoModel(folder.display().to_string()))?;
    Ok(ModelFiles { server, model })
}

fn is_app(path: &Path) -> bool {
    path.extension().is_some_and(|extension| extension == "app")
}

fn found_in(folders: &[PathBuf]) -> Vec<PathBuf> {
    folders.iter().flat_map(|folder| entries(folder)).collect()
}

fn with_subfolders(found: Vec<PathBuf>) -> Vec<PathBuf> {
    let inner: Vec<PathBuf> = found
        .iter()
        .filter(|path| !is_app(path) && path.is_dir())
        .flat_map(|folder| entries(folder))
        .collect();
    found.into_iter().chain(inner).collect()
}

fn app_names(found: &[PathBuf]) -> Vec<String> {
    found
        .iter()
        .filter(|path| is_app(path))
        .filter_map(|path| path.file_stem()?.to_str().map(str::to_owned))
        .collect()
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct AppFolders {
    pub user: Vec<PathBuf>,
    pub system: Vec<PathBuf>,
    pub utilities: Vec<PathBuf>,
}

impl AppFolders {
    pub fn standard() -> Self {
        let own = home().map(|home| home.join("Applications"));
        Self {
            user: std::iter::once(PathBuf::from("/Applications"))
                .chain(own)
                .collect(),
            system: vec![PathBuf::from("/System/Applications")],
            utilities: vec![PathBuf::from("/System/Applications/Utilities")],
        }
    }

    fn installed(&self) -> Installed {
        Installed {
            user: app_names(&with_subfolders(found_in(&self.user))),
            system: app_names(&found_in(&self.system)),
            utilities: app_names(&found_in(&self.utilities)),
        }
    }
}

#[derive(Debug, Default)]
pub struct InstalledApps {
    folders: AppFolders,
    known: Mutex<Option<(Instant, Vec<App>)>>,
}

impl InstalledApps {
    pub fn new(folders: AppFolders) -> Self {
        Self {
            folders,
            known: Mutex::default(),
        }
    }

    pub fn standard() -> Self {
        Self::new(AppFolders::standard())
    }
}

impl AppCatalog for InstalledApps {
    fn apps(&self) -> Vec<App> {
        let mut known = self.known.lock().unwrap_or_else(PoisonError::into_inner);
        match known.as_ref() {
            Some((at, apps)) if at.elapsed() < REFRESH => apps.clone(),
            _ => {
                let apps = catalog(&self.folders.installed());
                *known = Some((Instant::now(), apps.clone()));
                apps
            }
        }
    }
}

#[derive(Debug)]
pub struct NotesFile {
    path: PathBuf,
}

impl NotesFile {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    pub fn standard() -> Self {
        Self::new(support().join(NOTES))
    }

    fn write(&self, notes: &[String]) -> std::io::Result<()> {
        if let Some(folder) = self.path.parent() {
            std::fs::create_dir_all(folder)?;
        }
        let draft = self.path.with_extension("tmp");
        std::fs::write(&draft, notes.join("\n"))?;
        std::fs::rename(&draft, &self.path)
    }
}

impl Notebook for NotesFile {
    fn notes(&self) -> Vec<String> {
        std::fs::read_to_string(&self.path)
            .map(|text| {
                text.lines()
                    .map(str::trim)
                    .filter(|note| !note.is_empty())
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default()
    }

    fn keep(&self, notes: Vec<String>) {
        if let Err(error) = self.write(&notes) {
            eprintln!("Live Control notes not saved: {error}");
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
    fn the_newest_mango_live_version_wins_over_a_smaller_older_one() {
        let folder = folder("versions");
        std::fs::write(folder.join("mango-live-v1-Q4_K_M.gguf"), vec![0; 32]).unwrap();
        std::fs::write(folder.join("mango-live-v2-Q8_0.gguf"), vec![0; 96]).unwrap();
        std::fs::write(folder.join("mango-live-v2-Q4_K_M.gguf"), vec![0; 48]).unwrap();
        std::fs::write(folder.join("mango-live.gguf"), vec![0; 16]).unwrap();
        assert_eq!(
            model_in(&folder),
            Some(folder.join("mango-live-v2-Q4_K_M.gguf"))
        );
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn the_smallest_mango_live_weights_are_picked() {
        let folder = folder("weights");
        std::fs::write(folder.join("mango-live-v1-Q8_0.gguf"), vec![0; 64]).unwrap();
        std::fs::write(folder.join("mango-live-v1-Q4_K_M.gguf"), vec![0; 32]).unwrap();
        std::fs::write(folder.join("LFM3-VL-2B-QAD-Q4_0.gguf"), vec![0; 8]).unwrap();
        std::fs::write(folder.join("LICENSE"), "text").unwrap();
        let search = ModelSearch {
            server: Some(PathBuf::from("/bin/sh")),
            folder: Some(folder.clone()),
        };
        assert_eq!(
            locate(&search),
            Ok(ModelFiles {
                server: PathBuf::from("/bin/sh"),
                model: folder.join("mango-live-v1-Q4_K_M.gguf"),
            })
        );
        std::fs::remove_file(folder.join("mango-live-v1-Q4_K_M.gguf")).unwrap();
        std::fs::remove_file(folder.join("mango-live-v1-Q8_0.gguf")).unwrap();
        assert_eq!(
            locate(&search),
            Err(LocateError::NoModel(folder.display().to_string()))
        );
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
    fn installed_apps_are_listed_with_the_ones_one_folder_down() {
        let root = folder("apps");
        for app in [
            "user/Notes.app",
            "user/Calculator.app",
            "user/Suite/Inner.app",
            "user/Suite/Deep/Hidden.app",
            "system/Mail.app",
            "utilities/Terminal.app",
            "utilities/Console.app",
        ] {
            std::fs::create_dir_all(root.join(app)).unwrap();
        }
        std::fs::write(root.join("user/notes.txt"), "text").unwrap();
        let apps = InstalledApps::new(AppFolders {
            user: vec![root.join("user"), root.join("missing")],
            system: vec![root.join("system")],
            utilities: vec![root.join("utilities")],
        });
        let names: Vec<String> = apps.apps().into_iter().map(|app| app.name).collect();
        assert_eq!(
            names,
            [
                "Finder",
                "Calculator",
                "Inner",
                "Notes",
                "Terminal",
                "Console",
                "Mail"
            ]
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn notes_are_kept_in_a_file_one_per_line() {
        let folder = folder("notes");
        let notes = NotesFile::new(folder.join("deep/live-notes.txt"));
        assert!(notes.notes().is_empty());
        notes.keep(vec!["mi jefe: Laura Ortiz".into(), "wifi: casa".into()]);
        assert_eq!(notes.notes(), ["mi jefe: Laura Ortiz", "wifi: casa"]);
        assert_eq!(
            std::fs::read_to_string(folder.join("deep/live-notes.txt")).unwrap(),
            "mi jefe: Laura Ortiz\nwifi: casa"
        );
        notes.keep(Vec::new());
        assert!(notes.notes().is_empty());
        std::fs::remove_dir_all(folder).unwrap();
    }
}
