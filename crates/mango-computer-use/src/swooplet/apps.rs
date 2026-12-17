pub trait AppCatalog: Send + Sync + 'static {
    fn names(&self) -> Vec<String>;
}

fn letters(text: &str) -> String {
    text.chars()
        .filter(|character| character.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

pub fn resolve(spoken: &str, names: &[String]) -> Option<String> {
    let wanted = letters(spoken);
    if wanted.is_empty() {
        return None;
    }
    if let Some(exact) = names.iter().find(|name| letters(name) == wanted) {
        return Some(exact.clone());
    }
    let mut close = names.iter().filter(|name| {
        let name = letters(name);
        name.starts_with(&wanted) || name.ends_with(&wanted)
    });
    match (close.next(), close.next()) {
        (Some(only), None) => Some(only.clone()),
        _ => None,
    }
}

pub fn shortlist(names: &[String], words: &str, front: &str, limit: usize) -> Vec<String> {
    let spoken = letters(words);
    let front = letters(front);
    let mut ranked: Vec<(u8, &String)> = names
        .iter()
        .filter(|name| letters(name) != front)
        .map(|name| (u8::from(!spoken.contains(&letters(name))), name))
        .collect();
    ranked.sort_by_key(|(rank, _)| *rank);
    ranked
        .into_iter()
        .take(limit)
        .map(|(_, name)| name.clone())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names() -> Vec<String> {
        [
            "Calculator",
            "Google Chrome",
            "Notes",
            "TextEdit",
            "WhatsApp",
        ]
        .iter()
        .map(|name| (*name).to_owned())
        .collect()
    }

    #[test]
    fn spoken_names_resolve_to_installed_apps() {
        assert_eq!(resolve("whatsapp", &names()).as_deref(), Some("WhatsApp"));
        assert_eq!(resolve("text edit", &names()).as_deref(), Some("TextEdit"));
        assert_eq!(
            resolve("chrome", &names()).as_deref(),
            Some("Google Chrome")
        );
        assert_eq!(resolve("Photoshop", &names()), None);
        assert_eq!(resolve("", &names()), None);
    }

    #[test]
    fn named_apps_lead_the_shortlist_and_the_front_app_is_left_out() {
        assert_eq!(
            shortlist(&names(), "open whatsapp and say hi", "Notes", 3),
            ["WhatsApp", "Calculator", "Google Chrome"]
        );
    }
}
