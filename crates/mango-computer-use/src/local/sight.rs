use crate::driver::{AxElement, AxSnapshot};

use super::screen::{MAX_ROWS, Row, Screen, role};

fn row(element: &AxElement) -> Row {
    let value = element
        .value
        .as_deref()
        .filter(|_| !element.secure)
        .unwrap_or_default();
    Row {
        role: role(&element.role),
        name: element.label.clone(),
        value: value.to_owned(),
        focused: element.focused,
        selected: element.selected,
    }
}

pub fn screen(snapshot: &AxSnapshot) -> Screen {
    Screen {
        app: snapshot.app.clone(),
        window: snapshot.window.clone().unwrap_or_default(),
        url: snapshot.url.clone().unwrap_or_default(),
        rows: snapshot.elements.iter().take(MAX_ROWS).map(row).collect(),
    }
}

pub fn element(snapshot: &AxSnapshot, number: usize) -> Option<&AxElement> {
    number
        .checked_sub(1)
        .filter(|index| *index < MAX_ROWS)
        .and_then(|index| snapshot.elements.get(index))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geometry::Rect;

    fn seen(id: u32, role: &str, label: &str, value: Option<&str>) -> AxElement {
        AxElement {
            id,
            role: role.into(),
            label: label.into(),
            value: value.map(str::to_owned),
            rect: Rect::default(),
            secure: false,
            enabled: true,
            focused: false,
            selected: false,
        }
    }

    fn snapshot() -> AxSnapshot {
        AxSnapshot {
            app: "Dia".into(),
            window: Some("Inbox".into()),
            url: Some("mail.google.com/mail".into()),
            elements: vec![
                seen(41, "link", "Inbox", None),
                AxElement {
                    secure: true,
                    focused: true,
                    ..seen(7, "field", "Password", Some("hunter2"))
                },
                AxElement {
                    selected: true,
                    ..seen(12, "AXOutline", "Drafts", Some("3"))
                },
            ],
            ..AxSnapshot::default()
        }
    }

    #[test]
    fn rows_follow_the_elements_one_by_one() {
        let screen = screen(&snapshot());
        assert_eq!(
            screen.header(),
            ["App: Dia", "Window: Inbox", "URL: mail.google.com/mail"]
        );
        assert_eq!(
            screen.lines(),
            [
                "1 link Inbox",
                "2 field Password [focused]",
                "3 button Drafts: 3 [selected]"
            ]
        );
    }

    #[test]
    fn a_row_number_finds_its_element() {
        let snapshot = snapshot();
        assert_eq!(element(&snapshot, 1).map(|found| found.id), Some(41));
        assert_eq!(element(&snapshot, 3).map(|found| found.id), Some(12));
        assert_eq!(element(&snapshot, 0), None);
        assert_eq!(element(&snapshot, 4), None);
    }
}
