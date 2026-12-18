use std::path::{Path, PathBuf};

const BOT_SOURCES: &[&str] = &[
    "crates/mango-bots/src",
    "crates/mango/src/bot_host.rs",
    "crates/mango/src/mcp/bot_tools.rs",
    "apps/desktop/src/bots",
    "apps/desktop/src-tauri/src/bots.rs",
];

const NAMED_IN: &[(&str, &str)] = &[
    ("crates/mango-bots/src/tui_model.rs", "opencode"),
    ("crates/mango-bots/src/context.rs", "opencode"),
    ("crates/mango/src/mcp/bot_tools.rs", "opencode"),
];

fn provider_words() -> Vec<String> {
    let bundled: toml::Table = include_str!("../providers.toml").parse().unwrap();
    let mut words = Vec::new();
    for provider in bundled["provider"].as_array().unwrap() {
        let provider = provider.as_table().unwrap();
        words.push(provider["id"].as_str().unwrap().to_owned());
        words.push(provider["command"].as_str().unwrap().to_owned());
        for table in ["env", "vault_env", "meta"] {
            if let Some(entries) = provider.get(table).and_then(toml::Value::as_table) {
                words.extend(entries.keys().cloned());
            }
        }
        if let Some(secrets) = provider.get("vault_env").and_then(toml::Value::as_table) {
            words.extend(
                secrets
                    .values()
                    .map(|name| name.as_str().unwrap().to_owned()),
            );
        }
    }
    words.sort();
    words.dedup();
    words
}

fn files(path: &Path, into: &mut Vec<PathBuf>) {
    if path.is_dir() {
        for entry in std::fs::read_dir(path).unwrap() {
            files(&entry.unwrap().path(), into);
        }
    } else {
        into.push(path.to_owned());
    }
}

fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_' || c == '-'
}

fn mentions(text: &str, word: &str) -> bool {
    let text = text.to_lowercase();
    let word = word.to_lowercase();
    text.match_indices(&word).any(|(at, _)| {
        let before = text[..at].chars().next_back();
        let after = text[at + word.len()..].chars().next();
        !before.is_some_and(is_word_char) && !after.is_some_and(is_word_char)
    })
}

#[test]
fn no_provider_is_named_in_bot_code() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let words = provider_words();
    assert!(words.len() > 4, "{words:?}");
    let mut sources = Vec::new();
    for source in BOT_SOURCES {
        files(&root.join(source), &mut sources);
    }
    assert!(sources.len() > 10, "{sources:?}");
    let mut found = Vec::new();
    for source in &sources {
        let text = std::fs::read_to_string(source).unwrap();
        let code = text.split("#[cfg(test)]").next().unwrap();
        for word in &words {
            let allowed = NAMED_IN
                .iter()
                .any(|(path, named)| source.ends_with(path) && named == word);
            if !allowed && mentions(code, word) {
                found.push(format!("{} names {word}", source.display()));
            }
        }
    }
    assert!(found.is_empty(), "{found:#?}");
}
