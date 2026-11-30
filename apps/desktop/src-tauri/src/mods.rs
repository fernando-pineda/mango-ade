use std::path::{Component, Path, PathBuf};

#[cfg(not(target_os = "ios"))]
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::http::{Response, StatusCode, header};

pub const SCHEME: &str = "mod";
const ENTRY: &str = "index.js";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ModEntry {
    pub name: String,
    pub error: Option<String>,
}

pub fn dir(config_file: &Path) -> PathBuf {
    config_file.with_file_name("mods")
}

#[cfg(not(target_os = "ios"))]
pub fn watch(
    config_file: &Path,
    changed: impl Fn() + Send + 'static,
) -> notify::Result<RecommendedWatcher> {
    let mods = dir(config_file);
    std::fs::create_dir_all(&mods)?;
    let config = config_file.to_owned();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
        let Ok(event) = event else {
            return;
        };
        let relevant = !matches!(event.kind, EventKind::Access(_))
            && event
                .paths
                .iter()
                .any(|path| path.starts_with(&mods) || *path == config);
        if relevant {
            changed();
        }
    })?;
    if let Some(folder) = config_file.parent() {
        watcher.watch(folder, RecursiveMode::Recursive)?;
    }
    Ok(watcher)
}

pub fn entries(dir: &Path) -> std::io::Result<Vec<ModEntry>> {
    let read = match std::fs::read_dir(dir) {
        Ok(read) => read,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut entries = Vec::new();
    for entry in read {
        let path = entry?.path();
        let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        if name.starts_with('.') || !path.is_dir() {
            continue;
        }
        let plain = name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
        let error = if !plain {
            Some("the folder name may only use letters, digits, '.', '_' and '-'".to_owned())
        } else if !path.join(ENTRY).is_file() {
            Some(format!("{ENTRY} is missing"))
        } else {
            None
        };
        entries.push(ModEntry {
            name: name.to_owned(),
            error,
        });
    }
    entries.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(entries)
}

pub fn serve(dir: &Path, uri_path: &str) -> Response<Vec<u8>> {
    match read(dir, uri_path) {
        Ok((path, body)) => Response::builder()
            .header(header::CONTENT_TYPE, content_type(&path))
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::CACHE_CONTROL, "no-store")
            .body(body),
        Err(status) => Response::builder().status(status).body(Vec::new()),
    }
    .unwrap_or_else(|_| Response::new(Vec::new()))
}

fn read(dir: &Path, uri_path: &str) -> Result<(PathBuf, Vec<u8>), StatusCode> {
    let relative = mod_file(uri_path).ok_or(StatusCode::BAD_REQUEST)?;
    let root = dir.canonicalize().map_err(|_| StatusCode::NOT_FOUND)?;
    let path = root
        .join(relative)
        .canonicalize()
        .map_err(|_| StatusCode::NOT_FOUND)?;
    if !path.starts_with(&root) {
        return Err(StatusCode::FORBIDDEN);
    }
    let body = std::fs::read(&path).map_err(|_| StatusCode::NOT_FOUND)?;
    Ok((path, body))
}

fn mod_file(uri_path: &str) -> Option<PathBuf> {
    let mut segments = uri_path.trim_start_matches('/').split('/');
    segments.next()?;
    let relative: PathBuf = segments.collect();
    let plain = relative
        .components()
        .all(|component| matches!(component, Component::Normal(_)));
    (plain && relative.components().count() >= 2).then_some(relative)
}

fn content_type(path: &Path) -> &'static str {
    match path.extension().and_then(|extension| extension.to_str()) {
        Some("js" | "mjs") => "text/javascript",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use std::path::{Path, PathBuf};

    use tauri::http::{StatusCode, header};

    use super::{ModEntry, entries, serve};

    struct Folder(PathBuf);

    impl Folder {
        fn new(name: &str) -> Self {
            let path =
                std::env::temp_dir().join(format!("mango-mods-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&path);
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn write(&self, relative: &str, text: &str) -> PathBuf {
            let path = self.0.join(relative);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, text).unwrap();
            path
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn status(dir: &Path, path: &str) -> StatusCode {
        serve(dir, path).status()
    }

    #[test]
    fn a_mod_written_after_start_is_listed_and_served() {
        let root = Folder::new("served");
        let mods = root.0.join("mods");
        assert_eq!(entries(&mods).unwrap(), Vec::new());
        root.write("mods/usage/index.js", "export default () => ({})");
        root.write("mods/usage/lib/parse.js", "export const x = 1");
        root.write("mods/empty/readme.txt", "");
        root.write("mods/.hidden/index.js", "");
        root.write("mods/my mod/index.js", "");
        assert_eq!(
            entries(&mods).unwrap(),
            vec![
                ModEntry {
                    name: "empty".to_owned(),
                    error: Some("index.js is missing".to_owned()),
                },
                ModEntry {
                    name: "my mod".to_owned(),
                    error: Some(
                        "the folder name may only use letters, digits, '.', '_' and '-'".to_owned()
                    ),
                },
                ModEntry {
                    name: "usage".to_owned(),
                    error: None,
                },
            ]
        );
        let response = serve(&mods, "/7/usage/index.js");
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.body(), b"export default () => ({})");
        assert_eq!(response.headers()[header::CONTENT_TYPE], "text/javascript");
        assert_eq!(response.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN], "*");
        assert_eq!(status(&mods, "/7/usage/lib/parse.js"), StatusCode::OK);
    }

    #[test]
    fn paths_outside_the_mods_folder_are_refused() {
        let root = Folder::new("outside");
        let mods = root.0.join("mods");
        root.write("mods/usage/index.js", "");
        root.write("secret.txt", "no");
        assert_eq!(status(&mods, "/1/../secret.txt"), StatusCode::BAD_REQUEST);
        assert_eq!(
            status(&mods, "/1/usage/../../secret.txt"),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(status(&mods, "/1/usage/./index.js"), StatusCode::OK);
        assert_eq!(status(&mods, "/1/usage"), StatusCode::BAD_REQUEST);
        assert_eq!(status(&mods, "/1/usage/missing.js"), StatusCode::NOT_FOUND);
        std::os::unix::fs::symlink(root.0.join("secret.txt"), mods.join("usage/link.js")).unwrap();
        assert_eq!(status(&mods, "/1/usage/link.js"), StatusCode::FORBIDDEN);
    }
}
