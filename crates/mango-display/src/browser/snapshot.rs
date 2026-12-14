use std::collections::HashMap;
use std::fmt::Write;

use serde::Deserialize;

const MAX_CHARS: usize = 3200;

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct View {
    pub url: String,
    pub title: String,
    pub visible: bool,
    pub scroll: i64,
    pub height: i64,
    pub viewport: (u32, u32),
    pub above: u32,
    pub below: u32,
    pub items: Vec<Item>,
    pub hidden: u32,
    pub next: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Item {
    #[serde(rename = "ref")]
    pub id: String,
    pub role: String,
    pub name: String,
    pub value: Option<String>,
    #[serde(rename = "type")]
    pub kind: Option<String>,
    #[serde(default)]
    pub checked: bool,
    pub expanded: Option<bool>,
    #[serde(default)]
    pub disabled: bool,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub focused: bool,
    pub level: Option<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tabs {
    pub active: usize,
    pub titles: Vec<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Snapshot {
    pub view: View,
    pub tabs: Option<Tabs>,
    pub tools: Vec<String>,
}

pub fn full(snapshot: &Snapshot) -> String {
    let mut text = header(snapshot);
    let mut listed = 0;
    for item in &snapshot.view.items {
        let line = line(item);
        if text.len() + line.len() + 1 > MAX_CHARS {
            break;
        }
        text.push('\n');
        text.push_str(&line);
        listed += 1;
    }
    let unlisted = snapshot.view.items.len() - listed + snapshot.view.hidden as usize;
    if snapshot.view.items.is_empty() {
        text.push_str("\nno interactive elements in view");
    }
    if unlisted > 0 {
        let _ = write!(
            text,
            "\n… {unlisted} more elements in view not listed; use extract or scroll"
        );
    }
    text
}

pub fn changes(before: &Snapshot, after: &Snapshot) -> String {
    let old: HashMap<&str, &Item> = before
        .view
        .items
        .iter()
        .map(|item| (item.id.as_str(), item))
        .collect();
    let new: HashMap<&str, &Item> = after
        .view
        .items
        .iter()
        .map(|item| (item.id.as_str(), item))
        .collect();
    let mut lines = Vec::new();
    for item in &after.view.items {
        match old.get(item.id.as_str()) {
            None => lines.push(format!("+ {}", line(item))),
            Some(previous) if *previous != item => lines.push(format!("~ {}", line(item))),
            Some(_) => {}
        }
    }
    for item in &before.view.items {
        if !new.contains_key(item.id.as_str()) {
            lines.push(format!("- {}", line(item)));
        }
    }
    if lines.len() > after.view.items.len() {
        return full(after);
    }
    let mut text = String::new();
    if (&before.view.url, &before.view.title) != (&after.view.url, &after.view.title) {
        text.push_str(&page_line(&after.view));
        text.push('\n');
    }
    if before.tabs != after.tabs
        && let Some(tabs) = tabs_line(after)
    {
        text.push_str(&tabs);
        text.push('\n');
    }
    if before.tools != after.tools
        && let Some(tools) = tools_line(after)
    {
        text.push_str(&tools);
        text.push('\n');
    }
    if (before.view.scroll, before.view.height) != (after.view.scroll, after.view.height) {
        text.push_str(&scroll_line(&after.view));
        text.push('\n');
    }
    if lines.is_empty() {
        text.push_str("no changes in view");
        return text;
    }
    let mut listed = 0;
    for line in &lines {
        if text.len() + line.len() + 1 > MAX_CHARS {
            break;
        }
        text.push_str(line);
        text.push('\n');
        listed += 1;
    }
    if listed < lines.len() {
        let _ = write!(
            text,
            "… {} more changes; take a full browser_snapshot",
            lines.len() - listed
        );
    }
    text.trim_end().to_owned()
}

fn header(snapshot: &Snapshot) -> String {
    let mut text = page_line(&snapshot.view);
    if let Some(tabs) = tabs_line(snapshot) {
        text.push('\n');
        text.push_str(&tabs);
    }
    if let Some(tools) = tools_line(snapshot) {
        text.push('\n');
        text.push_str(&tools);
    }
    text.push('\n');
    text.push_str(&scroll_line(&snapshot.view));
    text
}

fn tools_line(snapshot: &Snapshot) -> Option<String> {
    if snapshot.tools.is_empty() {
        return None;
    }
    let names: Vec<String> = snapshot
        .tools
        .iter()
        .take(12)
        .map(|name| cut(name, 40))
        .collect();
    let more = snapshot.tools.len() - names.len();
    Some(format!(
        "page tools: {}{}; call them with browser_page_tools",
        names.join(", "),
        if more > 0 {
            format!(" and {more} more")
        } else {
            String::new()
        }
    ))
}

fn page_line(view: &View) -> String {
    let title = if view.title.trim().is_empty() {
        "untitled"
    } else {
        view.title.trim()
    };
    format!("page: {} | {}", cut(title, 120), view.url)
}

fn tabs_line(snapshot: &Snapshot) -> Option<String> {
    let tabs = snapshot
        .tabs
        .as_ref()
        .filter(|tabs| tabs.titles.len() > 1)?;
    let titles: Vec<String> = tabs
        .titles
        .iter()
        .enumerate()
        .map(|(index, title)| {
            let marker = if index == tabs.active { "*" } else { "" };
            format!("[{}{marker}] {}", index + 1, cut(title, 40))
        })
        .collect();
    Some(format!("tabs: {}", titles.join(" · ")))
}

fn scroll_line(view: &View) -> String {
    let bottom = (view.height - i64::from(view.viewport.1)).max(0);
    let mut text = format!(
        "view: {}x{}, scrolled {} of {bottom} px",
        view.viewport.0, view.viewport.1, view.scroll
    );
    if view.above > 0 {
        let _ = write!(text, ", {} above", elements(view.above));
    }
    if view.below > 0 {
        let _ = write!(
            text,
            ", {} below (scroll down for more)",
            elements(view.below)
        );
    }
    text
}

fn elements(count: u32) -> String {
    if count == 1 {
        "1 element".to_owned()
    } else {
        format!("{count} elements")
    }
}

fn line(item: &Item) -> String {
    let mut text = format!("{} {}", item.id, item.role);
    if let Some(level) = item.level {
        let _ = write!(text, " {level}");
    }
    if let Some(kind) = &item.kind {
        let _ = write!(text, " [{kind}]");
    }
    if !item.name.is_empty() {
        let _ = write!(text, " {:?}", item.name);
    }
    if let Some(value) = item.value.as_ref().filter(|value| !value.is_empty()) {
        let _ = write!(text, " = {value:?}");
    }
    for (flag, label) in [
        (item.checked, "checked"),
        (item.expanded == Some(true), "expanded"),
        (item.expanded == Some(false), "collapsed"),
        (item.disabled, "disabled"),
        (item.required, "required"),
        (item.focused, "focused"),
    ] {
        if flag {
            text.push(' ');
            text.push_str(label);
        }
    }
    text
}

fn cut(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_owned();
    }
    let kept: String = text.chars().take(max - 1).collect();
    format!("{kept}…")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(id: &str, role: &str, name: &str) -> Item {
        Item {
            id: id.to_owned(),
            role: role.to_owned(),
            name: name.to_owned(),
            value: None,
            kind: None,
            checked: false,
            expanded: None,
            disabled: false,
            required: false,
            focused: false,
            level: None,
        }
    }

    fn snapshot(items: Vec<Item>) -> Snapshot {
        Snapshot {
            view: View {
                url: "https://example.com/form".to_owned(),
                title: "Sign up".to_owned(),
                visible: true,
                scroll: 0,
                height: 2000,
                viewport: (1280, 720),
                above: 0,
                below: 4,
                items,
                hidden: 0,
                next: 0,
            },
            tabs: None,
            tools: Vec::new(),
        }
    }

    #[test]
    fn a_full_snapshot_lists_page_view_and_element_states() {
        let mut email = item("e2", "textbox", "Email");
        email.value = Some("a@b.c".to_owned());
        email.required = true;
        email.focused = true;
        let mut remember = item("e3", "checkbox", "Remember me");
        remember.checked = true;
        let mut submit = item("e4", "button", "Create account");
        submit.disabled = true;
        let mut title = item("e1", "heading", "Sign up");
        title.level = Some(1);
        let mut shot = snapshot(vec![title, email, remember, submit]);
        shot.tabs = Some(Tabs {
            active: 0,
            titles: vec!["Sign up".to_owned(), "Docs".to_owned()],
        });
        shot.tools = vec!["search_flights".to_owned(), "book".to_owned()];
        assert_eq!(
            full(&shot),
            "page: Sign up | https://example.com/form\n\
             tabs: [1*] Sign up · [2] Docs\n\
             page tools: search_flights, book; call them with browser_page_tools\n\
             view: 1280x720, scrolled 0 of 1280 px, 4 elements below (scroll down for more)\n\
             e1 heading 1 \"Sign up\"\n\
             e2 textbox \"Email\" = \"a@b.c\" required focused\n\
             e3 checkbox \"Remember me\" checked\n\
             e4 button \"Create account\" disabled"
        );
    }

    #[test]
    fn a_full_snapshot_stays_under_the_character_cap() {
        let items: Vec<Item> = (1..=400)
            .map(|index| item(&format!("e{index}"), "link", &"long link text ".repeat(4)))
            .collect();
        let text = full(&snapshot(items));
        assert!(text.len() <= MAX_CHARS + 80, "{}", text.len());
        assert!(text.ends_with("more elements in view not listed; use extract or scroll"));
        assert!(text.contains("e1 link"));
    }

    #[test]
    fn changes_list_only_added_changed_and_removed_elements() {
        let before = snapshot(vec![
            item("e1", "textbox", "Email"),
            item("e2", "button", "Next"),
            item("e3", "link", "Help"),
        ]);
        let mut typed = item("e1", "textbox", "Email");
        typed.value = Some("a@b.c".to_owned());
        let after = snapshot(vec![
            typed,
            item("e3", "link", "Help"),
            item("e9", "button", "Submit"),
        ]);
        assert_eq!(
            changes(&before, &after),
            "~ e1 textbox \"Email\" = \"a@b.c\"\n+ e9 button \"Submit\"\n- e2 button \"Next\""
        );
        assert_eq!(changes(&after, &after), "no changes in view");
    }

    #[test]
    fn changes_report_a_new_url_and_fall_back_to_full_when_larger() {
        let before = snapshot(vec![item("e1", "link", "A")]);
        let mut after = snapshot(vec![item("e1", "link", "A"), item("e2", "link", "B")]);
        after.view.url = "https://example.com/next".to_owned();
        assert_eq!(
            changes(&before, &after),
            "page: Sign up | https://example.com/next\n+ e2 link \"B\""
        );
        let mut tooled = after.clone();
        tooled.tools = vec!["search".to_owned()];
        assert_eq!(
            changes(&after, &tooled),
            "page tools: search; call them with browser_page_tools\nno changes in view"
        );
        let replaced = snapshot(vec![item("e7", "link", "C")]);
        assert_eq!(changes(&after, &replaced), full(&replaced));
    }
}
