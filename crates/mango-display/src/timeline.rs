use url::Url;

use crate::family::{Action, Click, Point, ScrollDirection};

const LIMIT: usize = 200;

pub(crate) fn opened(url: &str) -> String {
    let shown = match Url::parse(url) {
        Ok(parsed) => match parsed.host_str() {
            Some(host) => {
                let port = parsed
                    .port()
                    .map(|port| format!(":{port}"))
                    .unwrap_or_default();
                format!("open {}://{host}{port}{}", parsed.scheme(), parsed.path())
            }
            None => format!("open {} URL", parsed.scheme()),
        },
        Err(_) => "open a URL".to_owned(),
    };
    shown.chars().take(LIMIT).collect()
}

pub(crate) fn describe(action: &Action) -> String {
    match action {
        Action::Screenshot => "take a screenshot".to_owned(),
        Action::LeftClick(click) => clicked("left click", click),
        Action::RightClick(click) => clicked("right click", click),
        Action::MiddleClick(click) => clicked("middle click", click),
        Action::DoubleClick(click) => clicked("double click", click),
        Action::TripleClick(click) => clicked("triple click", click),
        Action::LeftClickDrag { start, end, .. } => {
            format!("drag from {} to {}", point(*start), point(*end))
        }
        Action::MouseMove(to) => format!("move the pointer to {}", point(*to)),
        Action::LeftMouseDown => "press the left button".to_owned(),
        Action::LeftMouseUp => "release the left button".to_owned(),
        Action::CursorPosition => "read the pointer position".to_owned(),
        Action::Scroll {
            direction, amount, ..
        } => format!("scroll {} {amount}", direction_name(*direction)),
        Action::Type(text) => format!("type {} characters", text.chars().count()),
        Action::Key { combo, repeat: 1 } => format!("press {combo}"),
        Action::Key { combo, repeat } => format!("press {combo} {repeat} times"),
        Action::HoldKey { combo, duration_ms } => format!("hold {combo} for {duration_ms} ms"),
        Action::Wait { duration_ms } => format!("wait {duration_ms} ms"),
    }
}

fn clicked(kind: &str, click: &Click) -> String {
    match click.at {
        Some(at) => format!("{kind} at {}", point(at)),
        None => kind.to_owned(),
    }
}

fn point(at: Point) -> String {
    format!("{},{}", at.x, at.y)
}

fn direction_name(direction: ScrollDirection) -> &'static str {
    match direction {
        ScrollDirection::Up => "up",
        ScrollDirection::Down => "down",
        ScrollDirection::Left => "left",
        ScrollDirection::Right => "right",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_opened_url_keeps_only_its_scheme_host_and_path() {
        assert_eq!(
            opened("https://me:pa55@example.com/login/callback?code=s3cret#token=t0k"),
            "open https://example.com/login/callback"
        );
        assert_eq!(
            opened("https://example.com:8443"),
            "open https://example.com:8443/"
        );
        assert_eq!(opened("data:text/html,<p>hello</p>"), "open data URL");
        assert_eq!(opened("example.com"), "open a URL");
        assert_eq!(
            opened("example.com/cb?code=S3CRET&redirect_uri=https://app.example/x"),
            "open a URL"
        );
        assert_eq!(
            opened("app.example/reset?token=S3CRET&t=12:30"),
            "open a URL"
        );
        assert_eq!(
            opened(r#"data:text/html,<a href="https://x.example/reset?token=S3CRET">"#),
            "open data URL"
        );
        assert_eq!(
            opened("javascript:fetch('https://x.example/?t=S3CRET')"),
            "open javascript URL"
        );
        let long = format!("https://example.com/{}", "a".repeat(100_000));
        assert_eq!(opened(&long).chars().count(), LIMIT);
    }
}
