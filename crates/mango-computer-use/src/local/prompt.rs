use super::screen::{Screen, squeezed, tidy};

pub const RULES: &str = r#"You are Mango. You control this Mac for the person talking to it. Answer only with actions, one per line, nothing else.

Actions:
click N, double N, right N, drag N M - N is the number of an element on the screen
set N VALUE - write VALUE in field N, move slider N to 0-100, pick an option of dropdown N, turn checkbox N on or off
type TEXT - type at the cursor
key KEYS - press keys: cmd+c, return, down x3, playpause
scroll up, down, left, right, top or bottom
open APP, quit APP, url ADDRESS, menu A > B
volume 0-100, brightness 0-100
say TEXT - tell the person something short
remember NOTE, forget NOTE - keep or drop a note about the person
wait, look (the element is not in the list, ask for a picture), none (nothing to do)
With a picture, point with click X Y, from 0 to 1000.

With "Said:" make the plan: use "do STEP" for each step that needs the screen and "tell QUESTION" for questions about what is on the screen.
With "Step:" answer with the one action that does the step.
Notes are what the person asked you to remember: they say what their own words mean."#;
pub const MAX_APPS: usize = 80;
pub const MAX_NOTES: usize = 30;
pub const MAX_EARLIER: usize = 2;
const MAX_APP_NAME: usize = 40;
const MAX_NOTE: usize = 100;
const MAX_EARLIER_WORDS: usize = 200;

fn written(text: &&String) -> bool {
    !text.trim().is_empty()
}

pub fn system(apps: &[String], notes: &[String]) -> String {
    let names: Vec<String> = apps
        .iter()
        .take(MAX_APPS)
        .filter(written)
        .map(|app| tidy(app, MAX_APP_NAME))
        .collect();
    let kept: Vec<String> = notes
        .iter()
        .take(MAX_NOTES)
        .filter(written)
        .map(|note| tidy(note, MAX_NOTE))
        .collect();
    let mut context = Vec::new();
    if !names.is_empty() {
        context.push(format!("Apps: {}", names.join(", ")));
    }
    if !kept.is_empty() {
        context.push("Notes:".to_owned());
        context.extend(kept);
    }
    if context.is_empty() {
        RULES.to_owned()
    } else {
        format!("{RULES}\n\n{}", context.join("\n"))
    }
}

pub fn plan(screen: &Screen, said: &str, earlier: &[String]) -> String {
    let recent = &earlier[earlier.len().saturating_sub(MAX_EARLIER)..];
    let mut lines = screen.header();
    lines.extend(
        recent
            .iter()
            .filter(written)
            .map(|words| format!("Earlier: {}", tidy(words, MAX_EARLIER_WORDS))),
    );
    lines.push(format!("Said: {}", squeezed(said)));
    lines.join("\n")
}

pub fn step(screen: &Screen, step: &str) -> String {
    let mut lines = screen.header();
    lines.push("Screen:".to_owned());
    lines.extend(screen.lines());
    lines.push(format!("Step: {}", squeezed(step)));
    lines.join("\n")
}

pub fn sight(screen: &Screen) -> String {
    let mut lines = screen.header();
    lines.push("Screen:".to_owned());
    lines.extend(screen.lines());
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::super::screen::Row;
    use super::*;

    fn screen() -> Screen {
        Screen {
            app: "Dia".into(),
            window: "Inbox".into(),
            url: "mail.google.com".into(),
            rows: vec![Row {
                role: "button",
                name: "Compose".into(),
                value: String::new(),
                focused: false,
                selected: false,
            }],
        }
    }

    #[test]
    fn the_system_prompt_lists_apps_and_notes_after_the_rules() {
        assert_eq!(system(&[], &[]), RULES);
        let apps = ["Music".to_owned(), "  ".to_owned(), "Dia".to_owned()];
        let notes = ["mi jefe: Ana".to_owned()];
        assert_eq!(system(&apps, &[]), format!("{RULES}\n\nApps: Music, Dia"));
        assert_eq!(
            system(&apps, &notes),
            format!("{RULES}\n\nApps: Music, Dia\nNotes:\nmi jefe: Ana")
        );
        assert_eq!(
            system(&[], &notes),
            format!("{RULES}\n\nNotes:\nmi jefe: Ana")
        );
    }

    #[test]
    fn plans_see_the_header_and_the_last_two_things_said() {
        let earlier = ["uno".to_owned(), "dos".to_owned(), "tres".to_owned()];
        assert_eq!(
            plan(&screen(), "  abre   Spotify ", &earlier),
            "App: Dia\nWindow: Inbox\nURL: mail.google.com\nEarlier: dos\nEarlier: tres\nSaid: abre Spotify"
        );
    }

    #[test]
    fn steps_see_the_rows_and_end_with_the_step() {
        assert_eq!(
            step(&screen(), "dale a redactar"),
            "App: Dia\nWindow: Inbox\nURL: mail.google.com\nScreen:\n1 button Compose\nStep: dale a redactar"
        );
        assert!(step(&screen(), "x").starts_with(&sight(&screen())));
    }
}
