use std::collections::HashSet;
use std::fmt::Write as _;

use crate::driver::{AxElement, AxSnapshot};
use crate::protocol::OCR_BASE;

const MAX_ELEMENTS: usize = 90;
const MAX_APPS: usize = 24;
const MAX_NAME: usize = 40;
const VALUED_ROLES: &[&str] = &["slider", "checkbox", "dropdown", "field"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RowTarget {
    Element(u32),
    App(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Row {
    pub target: RowTarget,
    pub role: &'static str,
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ScreenList {
    pub text: String,
    pub rows: Vec<Row>,
}

fn role(element: &AxElement) -> &'static str {
    if element.id >= OCR_BASE {
        return "text";
    }
    match element.role.trim_start_matches("AX") {
        "Button" | "DisclosureTriangle" | "Incrementor" | "ColorWell" => "button",
        "Link" => "link",
        "TextField" | "TextArea" | "SecureTextField" | "ComboBox" => "field",
        "SearchField" => "search field",
        "CheckBox" | "RadioButton" => "checkbox",
        "PopUpButton" | "MenuButton" => "dropdown",
        "MenuItem" => "menu item",
        "Tab" => "tab",
        "Slider" => "slider",
        _ => "item",
    }
}

fn tidy(text: &str) -> String {
    let joined = text
        .replace('\u{2026}', "...")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    joined
        .chars()
        .take(MAX_NAME)
        .collect::<String>()
        .trim()
        .to_owned()
}

fn name(element: &AxElement, role: &str) -> String {
    let label = tidy(&element.label);
    if label.is_empty() && matches!(role, "field" | "search field") {
        return "Text".to_owned();
    }
    label
}

fn value(element: &AxElement, role: &str) -> String {
    let raw = element.value.as_deref().unwrap_or_default().trim();
    match role {
        "checkbox" => {
            if matches!(raw, "1" | "true" | "on") {
                "on".to_owned()
            } else {
                "off".to_owned()
            }
        }
        "slider" => match raw.parse::<f64>() {
            Ok(share) if raw.contains('.') && (0.0..=1.0).contains(&share) => {
                format!("{}", (share * 100.0).round())
            }
            Ok(number) => format!("{}", number.round()),
            Err(_) => tidy(raw),
        },
        _ => tidy(raw),
    }
}

impl ScreenList {
    pub fn build(snapshot: &AxSnapshot, apps: &[String]) -> Self {
        let mut rows: Vec<Row> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        for element in snapshot.elements.iter().filter(|element| element.enabled) {
            if rows.len() >= MAX_ELEMENTS {
                break;
            }
            let role = role(element);
            let name = name(element, role);
            if name.is_empty() || !seen.insert(format!("{role} {}", name.to_lowercase())) {
                continue;
            }
            rows.push(Row {
                target: RowTarget::Element(element.id),
                role,
                value: value(element, role),
                name,
            });
        }
        for app in apps.iter().take(MAX_APPS) {
            let name = tidy(app);
            if name.is_empty() || !seen.insert(format!("app {}", name.to_lowercase())) {
                continue;
            }
            rows.push(Row {
                target: RowTarget::App(app.clone()),
                role: "app",
                name,
                value: String::new(),
            });
        }
        let mut text = String::new();
        for (index, row) in rows.iter().enumerate() {
            if index > 0 {
                text.push('\n');
            }
            let _ = write!(text, "{:03} {} {}", index + 1, row.role, row.name);
            if !row.value.is_empty() && VALUED_ROLES.contains(&row.role) {
                let _ = write!(text, " {}", row.value);
            }
        }
        Self { text, rows }
    }

    pub fn row(&self, number: usize) -> Option<&Row> {
        number.checked_sub(1).and_then(|index| self.rows.get(index))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geometry::Rect;

    fn element(id: u32, role: &str, label: &str, value: Option<&str>) -> AxElement {
        AxElement {
            id,
            role: role.into(),
            label: label.into(),
            value: value.map(str::to_owned),
            rect: Rect::default(),
            secure: false,
            enabled: true,
            focused: false,
        }
    }

    #[test]
    fn rows_are_numbered_like_the_training_lists() {
        let snapshot = AxSnapshot {
            elements: vec![
                element(4, "AXButton", "New", None),
                element(7, "AXTextField", "Search", Some("cats")),
                element(8, "AXCheckBox", "Dark mode", Some("0")),
                element(9, "AXSlider", "Volume", Some("0.3")),
                element(11, "AXButton", "New", None),
                element(12, "AXButton", "", None),
                element(13, "AXTextArea", "", None),
                element(OCR_BASE + 1, "OCRText", "Total: 42", None),
            ],
            ..AxSnapshot::default()
        };
        let list = ScreenList::build(&snapshot, &["Firefox".to_owned()]);
        assert_eq!(
            list.text,
            "001 button New\n002 field Search cats\n003 checkbox Dark mode off\n004 slider Volume 30\n005 field Text\n006 text Total: 42\n007 app Firefox"
        );
        assert_eq!(list.row(1).unwrap().target, RowTarget::Element(4));
        assert_eq!(
            list.row(7).unwrap().target,
            RowTarget::App("Firefox".into())
        );
        assert!(list.row(0).is_none());
        assert!(list.row(8).is_none());
    }

    #[test]
    fn disabled_elements_and_long_lists_are_cut() {
        let mut elements: Vec<AxElement> = (0..200)
            .map(|id| element(id, "AXButton", &format!("Button {id}"), None))
            .collect();
        elements[0].enabled = false;
        let snapshot = AxSnapshot {
            elements,
            ..AxSnapshot::default()
        };
        let apps: Vec<String> = (0..40).map(|index| format!("App {index}")).collect();
        let list = ScreenList::build(&snapshot, &apps);
        assert_eq!(list.rows.len(), MAX_ELEMENTS + MAX_APPS);
        assert_eq!(list.rows[0].name, "Button 1");
    }
}
