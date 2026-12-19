use super::prompt::MAX_APPS;

const BROWSER_WORDS: [&str; 4] = ["browser", "navegador", "webbrowser", "elnavegador"];
const FINDER: &str = "Finder";
const SHOWN: [(&str, &str); 2] = [("FindMy", "Find My"), ("VoiceMemos", "Voice Memos")];
const HANDY: [&str; 5] = [
    "Terminal",
    "Activity Monitor",
    "Screenshot",
    "Disk Utility",
    "Console",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct App {
    pub name: String,
    pub launch: String,
}

impl App {
    pub fn named(name: &str) -> Self {
        Self {
            name: name.to_owned(),
            launch: name.to_owned(),
        }
    }

    pub fn installed(file: &str) -> Self {
        let name = SHOWN
            .iter()
            .find(|(known, _)| *known == file)
            .map_or(file, |(_, shown)| *shown);
        Self {
            name: name.to_owned(),
            launch: file.to_owned(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Installed {
    pub user: Vec<String>,
    pub system: Vec<String>,
    pub utilities: Vec<String>,
}

fn sorted(files: &[String]) -> Vec<&str> {
    let mut sorted: Vec<&str> = files.iter().map(String::as_str).collect();
    sorted.sort_by_key(|file| file.to_lowercase());
    sorted
}

pub fn catalog(installed: &Installed) -> Vec<App> {
    let handy = HANDY
        .iter()
        .copied()
        .filter(|file| installed.utilities.iter().any(|known| known == file));
    let files = [FINDER]
        .into_iter()
        .chain(sorted(&installed.user))
        .chain(handy)
        .chain(sorted(&installed.system))
        .chain(sorted(&installed.utilities));
    let mut apps: Vec<App> = Vec::new();
    for file in files {
        if !apps.iter().any(|known| known.launch == file) {
            apps.push(App::installed(file));
        }
    }
    apps
}

pub trait AppCatalog: Send + Sync + 'static {
    fn apps(&self) -> Vec<App>;
}

fn letters(text: &str) -> String {
    text.chars()
        .filter(|character| character.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

pub fn listed(apps: &[App]) -> Vec<String> {
    apps.iter()
        .take(MAX_APPS)
        .map(|app| app.name.clone())
        .collect()
}

pub fn means_the_browser(spoken: &str) -> bool {
    BROWSER_WORDS.contains(&letters(spoken).as_str())
}

pub fn resolve<'a>(spoken: &str, apps: &'a [App]) -> Option<&'a App> {
    let wanted = letters(spoken);
    if wanted.is_empty() {
        return None;
    }
    let exact = |app: &&App| letters(&app.name) == wanted || letters(&app.launch) == wanted;
    if let Some(found) = apps.iter().find(exact) {
        return Some(found);
    }
    let mut close = apps.iter().filter(|app| {
        let name = letters(&app.name);
        name.starts_with(&wanted) || name.ends_with(&wanted)
    });
    match (close.next(), close.next()) {
        (Some(only), None) => Some(only),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn apps() -> Vec<App> {
        let mut apps: Vec<App> = [
            "Calculator",
            "Google Chrome",
            "Notes",
            "TextEdit",
            "WhatsApp",
        ]
        .iter()
        .map(|name| App::named(name))
        .collect();
        apps.push(App {
            name: "Find My".into(),
            launch: "FindMy".into(),
        });
        apps
    }

    fn found(spoken: &str) -> Option<String> {
        resolve(spoken, &apps()).map(|app| app.launch.clone())
    }

    #[test]
    fn spoken_names_resolve_to_installed_apps() {
        assert_eq!(found("whatsapp").as_deref(), Some("WhatsApp"));
        assert_eq!(found("text edit").as_deref(), Some("TextEdit"));
        assert_eq!(found("chrome").as_deref(), Some("Google Chrome"));
        assert_eq!(found("Find My").as_deref(), Some("FindMy"));
        assert_eq!(found("findmy").as_deref(), Some("FindMy"));
        assert_eq!(found("Photoshop"), None);
        assert_eq!(found(""), None);
    }

    #[test]
    fn the_catalog_starts_with_the_apps_people_ask_for() {
        let files = |names: &[&str]| names.iter().map(|name| (*name).to_owned()).collect();
        let installed = Installed {
            user: files(&["WhatsApp", "zoom.us", "Dia"]),
            system: files(&["Notes", "FindMy", "Calculator"]),
            utilities: files(&["Console", "AirPort Utility", "Terminal"]),
        };
        let apps = catalog(&installed);
        let shown: Vec<&str> = apps.iter().map(|app| app.name.as_str()).collect();
        assert_eq!(
            shown,
            [
                "Finder",
                "Dia",
                "WhatsApp",
                "zoom.us",
                "Terminal",
                "Console",
                "Calculator",
                "Find My",
                "Notes",
                "AirPort Utility"
            ]
        );
        assert_eq!(apps[7].launch, "FindMy");
        assert_eq!(catalog(&Installed::default()), [App::named("Finder")]);
    }

    #[test]
    fn the_prompt_lists_the_first_apps_and_the_browser_has_many_names() {
        let many: Vec<App> = (0..MAX_APPS + 5)
            .map(|index| App::named(&format!("App {index}")))
            .collect();
        assert_eq!(listed(&many).len(), MAX_APPS);
        assert!(means_the_browser("el navegador"));
        assert!(means_the_browser("Browser"));
        assert!(!means_the_browser("Brave Browser"));
    }
}
