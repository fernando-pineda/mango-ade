pub const MAX_ROWS: usize = 120;
const MAX_NAME: usize = 60;
const MAX_VALUE: usize = 40;
const ROLES: [&str; 12] = [
    "button", "link", "field", "search", "checkbox", "dropdown", "menuitem", "tab", "slider",
    "row", "text", "image",
];
const PLAIN: [&str; 2] = ["text", "image"];
const UNSEEN: [char; 2] = ['\u{200e}', '\u{202a}'];

fn is_space(character: char) -> bool {
    character.is_whitespace() || ('\u{1c}'..='\u{1f}').contains(&character)
}

pub fn squeezed(text: &str) -> String {
    text.split(is_space)
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn tidy(text: &str, limit: usize) -> String {
    let seen: String = text
        .chars()
        .filter(|character| !UNSEEN.contains(character))
        .collect();
    squeezed(&seen)
        .chars()
        .take(limit)
        .collect::<String>()
        .trim_matches(is_space)
        .to_owned()
}

pub fn role(name: &str) -> &'static str {
    let wanted = name.trim().to_lowercase();
    ROLES
        .iter()
        .copied()
        .find(|known| *known == wanted)
        .unwrap_or("button")
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Row {
    pub role: &'static str,
    pub name: String,
    pub value: String,
    pub focused: bool,
    pub selected: bool,
}

impl Row {
    pub fn line(&self, number: usize) -> String {
        let mut line = format!("{number} {} {}", self.role, tidy(&self.name, MAX_NAME));
        let value = tidy(&self.value, MAX_VALUE);
        if !value.is_empty() && !PLAIN.contains(&self.role) {
            line.push_str(": ");
            line.push_str(&value);
        }
        if self.focused {
            line.push_str(" [focused]");
        }
        if self.selected {
            line.push_str(" [selected]");
        }
        line
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Screen {
    pub app: String,
    pub window: String,
    pub url: String,
    pub rows: Vec<Row>,
}

impl Screen {
    pub fn header(&self) -> Vec<String> {
        let mut lines = vec![format!("App: {}", tidy(&self.app, MAX_NAME))];
        let window = tidy(&self.window, MAX_NAME);
        if !window.is_empty() && window.to_lowercase() != self.app.to_lowercase() {
            lines.push(format!("Window: {window}"));
        }
        if !self.url.is_empty() {
            lines.push(format!("URL: {}", tidy(&self.url, MAX_NAME)));
        }
        lines
    }

    pub fn lines(&self) -> Vec<String> {
        self.rows
            .iter()
            .take(MAX_ROWS)
            .enumerate()
            .map(|(index, row)| row.line(index + 1))
            .collect()
    }

    pub fn row(&self, number: usize) -> Option<&Row> {
        number
            .checked_sub(1)
            .filter(|index| *index < MAX_ROWS)
            .and_then(|index| self.rows.get(index))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(role: &'static str, name: &str, value: &str) -> Row {
        Row {
            role,
            name: name.into(),
            value: value.into(),
            focused: false,
            selected: false,
        }
    }

    #[test]
    fn rows_read_like_the_training_lists() {
        let mut search = row("search", "  Search\u{200e}  the\u{202f}web ", "cats");
        search.focused = true;
        let mut tab = row("tab", "Inbox", "1");
        tab.selected = true;
        assert_eq!(search.line(1), "1 search Search the web: cats [focused]");
        assert_eq!(tab.line(12), "12 tab Inbox: 1 [selected]");
        assert_eq!(row("text", "Total", "42").line(3), "3 text Total");
        assert_eq!(
            row("button", &"x".repeat(80), "").line(4),
            format!("4 button {}", "x".repeat(60))
        );
    }

    #[test]
    fn the_header_leaves_out_what_repeats_or_is_missing() {
        let screen = Screen {
            app: "Music".into(),
            window: "music".into(),
            ..Screen::default()
        };
        assert_eq!(screen.header(), ["App: Music"]);
        let screen = Screen {
            app: "Dia".into(),
            window: "Inbox - Gmail".into(),
            url: "mail.google.com/mail/u/0/".into(),
            rows: vec![row("button", "Compose", "")],
        };
        assert_eq!(
            screen.header(),
            [
                "App: Dia",
                "Window: Inbox - Gmail",
                "URL: mail.google.com/mail/u/0/"
            ]
        );
        assert_eq!(screen.lines(), ["1 button Compose"]);
        assert!(screen.row(1).is_some());
        assert!(screen.row(0).is_none());
        assert!(screen.row(2).is_none());
    }

    #[test]
    fn unknown_roles_become_buttons() {
        assert_eq!(role(" Link "), "link");
        assert_eq!(role("AXGroup"), "button");
    }
}
