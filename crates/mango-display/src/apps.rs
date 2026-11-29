use std::collections::HashSet;
use std::env;
use std::io;
use std::path::{Path, PathBuf};

use crate::family::{App, DisplayError};
use crate::files::failed;

const ENTRY_GROUP: &str = "[Desktop Entry]";
const DEFAULT_DATA_DIRS: &str = "/usr/local/share:/usr/share";
const ICON_SIZES: [&str; 7] = [
    "512x512", "256x256", "128x128", "64x64", "48x48", "32x32", "scalable",
];
const ICON_EXTENSIONS: [&str; 2] = ["png", "svg"];
const PIXMAP_EXTENSIONS: [&str; 3] = ["png", "svg", "xpm"];

pub fn list() -> Result<Vec<App>, DisplayError> {
    let data_dirs = data_dirs();
    let mut seen = HashSet::new();
    let mut apps = Vec::new();
    for dir in &data_dirs {
        let applications = dir.join("applications");
        let entries = match std::fs::read_dir(&applications) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(failed(&applications, error)),
        };
        for entry in entries {
            let path = entry.map_err(|error| failed(&applications, error))?.path();
            let Some(id) = desktop_id(&path) else {
                continue;
            };
            if !seen.insert(id.clone()) {
                continue;
            }
            let text = std::fs::read(&path).map_err(|error| failed(&path, error))?;
            if let Some(app) = parse(id, &String::from_utf8_lossy(&text), &data_dirs) {
                apps.push(app);
            }
        }
    }
    apps.sort_by_key(|app| app.name.to_lowercase());
    Ok(apps)
}

pub fn exec_argv(exec: &str) -> Option<Vec<String>> {
    let mut argv = Vec::new();
    let mut current: Option<String> = None;
    let mut chars = exec.chars();
    let mut quoted = false;
    while let Some(character) = chars.next() {
        match character {
            '"' => {
                quoted = !quoted;
                current.get_or_insert_with(String::new);
            }
            '\\' if quoted => current.get_or_insert_with(String::new).push(chars.next()?),
            ' ' | '\t' if !quoted => argv.extend(current.take()),
            '%' => {
                if chars.next()? == '%' {
                    current.get_or_insert_with(String::new).push('%');
                }
            }
            other => current.get_or_insert_with(String::new).push(other),
        }
    }
    if quoted {
        return None;
    }
    argv.extend(current);
    (!argv.is_empty()).then_some(argv)
}

fn data_dirs() -> Vec<PathBuf> {
    let home_data = env::var_os("XDG_DATA_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| env::var_os("HOME").map(|home| Path::new(&home).join(".local/share")));
    let system = env::var_os("XDG_DATA_DIRS")
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| DEFAULT_DATA_DIRS.into());
    home_data
        .into_iter()
        .chain(env::split_paths(&system))
        .collect()
}

fn desktop_id(path: &Path) -> Option<String> {
    let name = path.file_name()?.to_str()?;
    name.ends_with(".desktop").then(|| name.to_owned())
}

fn parse(id: String, text: &str, data_dirs: &[PathBuf]) -> Option<App> {
    let mut in_entry = false;
    let (mut name, mut icon, mut exec) = (None, None, None);
    let mut is_application = false;
    let mut hidden = false;
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') {
            in_entry = line == ENTRY_GROUP;
            continue;
        }
        let Some((key, value)) = line.split_once('=').filter(|_| in_entry) else {
            continue;
        };
        let value = unescape(value.trim());
        match key.trim() {
            "Name" => name = Some(value),
            "Icon" => icon = Some(value),
            "Exec" => exec = Some(value),
            "Type" => is_application = value == "Application",
            "NoDisplay" | "Hidden" => hidden |= value == "true",
            _ => {}
        }
    }
    if !is_application || hidden {
        return None;
    }
    let exec = exec.filter(|exec| exec_argv(exec).is_some())?;
    Some(App {
        id,
        name: name?,
        icon: icon.and_then(|icon| icon_path(&icon, data_dirs)),
        exec,
    })
}

fn unescape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut chars = value.chars();
    while let Some(character) = chars.next() {
        if character != '\\' {
            out.push(character);
            continue;
        }
        match chars.next() {
            Some('s') => out.push(' '),
            Some('n') => out.push('\n'),
            Some('t') => out.push('\t'),
            Some('r') => out.push('\r'),
            Some('\\') => out.push('\\'),
            Some(other) => {
                out.push('\\');
                out.push(other);
            }
            None => out.push('\\'),
        }
    }
    out
}

fn icon_path(icon: &str, data_dirs: &[PathBuf]) -> Option<String> {
    let direct = Path::new(icon);
    if direct.is_absolute() {
        return direct.is_file().then(|| icon.to_owned());
    }
    let themed = data_dirs.iter().flat_map(|dir| {
        ICON_SIZES.iter().flat_map(move |size| {
            ICON_EXTENSIONS.iter().map(move |extension| {
                dir.join(format!("icons/hicolor/{size}/apps/{icon}.{extension}"))
            })
        })
    });
    let pixmaps = data_dirs.iter().flat_map(|dir| {
        PIXMAP_EXTENSIONS
            .iter()
            .map(move |extension| dir.join(format!("pixmaps/{icon}.{extension}")))
    });
    themed
        .chain(pixmaps)
        .find(|candidate| candidate.is_file())
        .map(|path| path.display().to_string())
}
