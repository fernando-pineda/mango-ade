use super::apps::{App, means_the_browser, resolve};
use super::grammar::{Combo, Direction, Level, Line, Press};
use super::screen::Screen;

const SCROLL_NOTCHES: i32 = 5;
const FALLBACK_BROWSER: &str = "Safari";
const KEY_NAMES: [(&str, &str); 3] = [
    ("fwddelete", "forwarddelete"),
    ("prevtrack", "previoustrack"),
    ("plus", "="),
];
const ON: [&str; 5] = ["on", "true", "yes", "checked", "1"];
const OFF: [&str; 5] = ["off", "false", "no", "unchecked", "0"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Deed {
    Press { row: usize, press: Press },
    PressAt { x: u32, y: u32, press: Press },
    Drag { from: usize, to: usize },
    DragAt { from: (u32, u32), to: (u32, u32) },
    Fill { row: usize, text: String },
    Slide { row: usize, percent: u32 },
    Type(String),
    Keys(Vec<String>),
    Scroll { right: i32, down: i32 },
    Open(String),
    Quit(String),
    Url(String),
    Menu(Vec<String>),
    Volume(u32),
    Brightness(u32),
    Say(String),
    Wait,
}

impl Deed {
    pub fn points(&self) -> bool {
        matches!(
            self,
            Self::Press { .. }
                | Self::PressAt { .. }
                | Self::Drag { .. }
                | Self::DragAt { .. }
                | Self::Fill { .. }
                | Self::Slide { .. }
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Resolved {
    pub deeds: Vec<Deed>,
    pub follow: Option<Line>,
}

impl Resolved {
    fn one(deed: Deed) -> Self {
        Self {
            deeds: vec![deed],
            follow: None,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Desk<'a> {
    pub screen: &'a Screen,
    pub apps: &'a [App],
    pub browser: Option<&'a str>,
}

fn switched_on(value: &str) -> Option<bool> {
    let value = value.trim().to_lowercase();
    if ON.contains(&value.as_str()) {
        Some(true)
    } else if OFF.contains(&value.as_str()) {
        Some(false)
    } else {
        None
    }
}

fn percent(value: &str) -> Option<u32> {
    let share: f64 = value.trim().trim_end_matches('%').trim_end().parse().ok()?;
    if !share.is_finite() {
        return None;
    }
    format!("{:.0}", share.clamp(0.0, 100.0)).parse().ok()
}

fn keys(combo: &Combo) -> Vec<String> {
    let key = KEY_NAMES
        .iter()
        .find(|(model, _)| *model == combo.key)
        .map_or(combo.key.as_str(), |(_, system)| *system);
    combo
        .modifiers
        .iter()
        .copied()
        .chain([key])
        .map(str::to_owned)
        .collect()
}

fn scroll(way: Direction, times: u32) -> Deed {
    let amount = i32::try_from(times)
        .unwrap_or(1)
        .saturating_mul(SCROLL_NOTCHES);
    match way {
        Direction::Top => Deed::Keys(vec!["home".to_owned()]),
        Direction::Bottom => Deed::Keys(vec!["end".to_owned()]),
        Direction::Up => Deed::Scroll {
            right: 0,
            down: -amount,
        },
        Direction::Down => Deed::Scroll {
            right: 0,
            down: amount,
        },
        Direction::Left => Deed::Scroll {
            right: -amount,
            down: 0,
        },
        Direction::Right => Deed::Scroll {
            right: amount,
            down: 0,
        },
    }
}

impl Desk<'_> {
    fn app(&self, spoken: &str) -> String {
        if means_the_browser(spoken) {
            return self.browser.unwrap_or(FALLBACK_BROWSER).to_owned();
        }
        resolve(spoken, self.apps)
            .map_or_else(|| spoken.trim().to_owned(), |app| app.launch.clone())
    }

    fn set(&self, number: usize, value: &str) -> Option<Resolved> {
        let row = self.screen.row(number)?;
        let press = Deed::Press {
            row: number,
            press: Press::Click,
        };
        Some(match row.role {
            "checkbox" if switched_on(value)? == (row.value == "on") => Resolved::default(),
            "field" | "search" => Resolved::one(Deed::Fill {
                row: number,
                text: value.to_owned(),
            }),
            "slider" => Resolved::one(Deed::Slide {
                row: number,
                percent: percent(value)?,
            }),
            "dropdown" => Resolved {
                deeds: vec![press],
                follow: Some(Line::Do(format!("click {value}"))),
            },
            _ => Resolved::one(press),
        })
    }

    pub fn deeds(&self, line: &Line) -> Option<Resolved> {
        Some(match line {
            Line::Press(press, row) => {
                self.screen.row(*row)?;
                Resolved::one(Deed::Press {
                    row: *row,
                    press: *press,
                })
            }
            Line::PressAt(press, x, y) => Resolved::one(Deed::PressAt {
                x: *x,
                y: *y,
                press: *press,
            }),
            Line::Drag(from, to) => {
                self.screen.row(*from)?;
                self.screen.row(*to)?;
                Resolved::one(Deed::Drag {
                    from: *from,
                    to: *to,
                })
            }
            Line::DragAt(x, y, to_x, to_y) => Resolved::one(Deed::DragAt {
                from: (*x, *y),
                to: (*to_x, *to_y),
            }),
            Line::Set(row, value) => return self.set(*row, value),
            Line::Type(text) => Resolved::one(Deed::Type(text.clone())),
            Line::Key(combo, times) => Resolved {
                deeds: (0..*times).map(|_| Deed::Keys(keys(combo))).collect(),
                follow: None,
            },
            Line::Scroll(way, times) => Resolved::one(scroll(*way, *times)),
            Line::Open(name) => Resolved::one(Deed::Open(self.app(name))),
            Line::Quit(name) => Resolved::one(Deed::Quit(self.app(name))),
            Line::Url(address) => Resolved::one(Deed::Url(address.clone())),
            Line::Menu(path) => Resolved::one(Deed::Menu(path.clone())),
            Line::Level(Level::Volume, share) => Resolved::one(Deed::Volume(*share)),
            Line::Level(Level::Brightness, share) => Resolved::one(Deed::Brightness(*share)),
            Line::Say(text) => Resolved::one(Deed::Say(text.clone())),
            Line::Wait => Resolved::one(Deed::Wait),
            Line::Look
            | Line::Nothing
            | Line::Do(_)
            | Line::Tell(_)
            | Line::Remember(_)
            | Line::Forget(_) => Resolved::default(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::super::screen::Row;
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

    fn screen() -> Screen {
        Screen {
            app: "Notes".into(),
            rows: vec![
                row("button", "Save", ""),
                row("field", "Title", "Draft"),
                row("checkbox", "Dark mode", "off"),
                row("slider", "Volume", "30"),
                row("dropdown", "Font", "Helvetica"),
            ],
            ..Screen::default()
        }
    }

    fn apps() -> Vec<App> {
        vec![
            App::named("Google Chrome"),
            App {
                name: "Find My".into(),
                launch: "FindMy".into(),
            },
        ]
    }

    fn resolved(line: &str) -> Option<Resolved> {
        let (screen, apps) = (screen(), apps());
        Desk {
            screen: &screen,
            apps: &apps,
            browser: Some("Dia"),
        }
        .deeds(&Line::parse(line).expect("a line"))
    }

    fn deeds(line: &str) -> Vec<Deed> {
        resolved(line).expect("a usable line").deeds
    }

    fn click(row: usize) -> Deed {
        Deed::Press {
            row,
            press: Press::Click,
        }
    }

    fn keys(names: &[&str]) -> Deed {
        Deed::Keys(names.iter().map(|name| (*name).to_owned()).collect())
    }

    #[test]
    fn rows_must_be_on_the_screen() {
        assert_eq!(deeds("click 1"), [click(1)]);
        assert_eq!(
            deeds("right 5"),
            [Deed::Press {
                row: 5,
                press: Press::Right
            }]
        );
        assert_eq!(resolved("click 6"), None);
        assert_eq!(deeds("drag 1 5"), [Deed::Drag { from: 1, to: 5 }]);
        assert_eq!(resolved("drag 1 9"), None);
        assert_eq!(
            deeds("double 250 730"),
            [Deed::PressAt {
                x: 250,
                y: 730,
                press: Press::Double
            }]
        );
    }

    #[test]
    fn set_depends_on_what_the_row_is() {
        assert_eq!(deeds("set 3 on"), [click(3)]);
        assert_eq!(deeds("set 3 off"), []);
        assert_eq!(resolved("set 3 maybe"), None);
        assert_eq!(
            deeds("set 2 Lista de compras"),
            [Deed::Fill {
                row: 2,
                text: "Lista de compras".into()
            }]
        );
        assert_eq!(
            deeds("set 4 55%"),
            [Deed::Slide {
                row: 4,
                percent: 55
            }]
        );
        assert_eq!(
            deeds("set 4 250"),
            [Deed::Slide {
                row: 4,
                percent: 100
            }]
        );
        assert_eq!(resolved("set 4 loud"), None);
        assert_eq!(deeds("set 1 anything"), [click(1)]);
        let font = resolved("set 5 Courier").expect("a dropdown");
        assert_eq!(font.deeds, [click(5)]);
        assert_eq!(font.follow, Some(Line::Do("click Courier".into())));
        assert_eq!(resolved("set 9 x"), None);
    }

    #[test]
    fn keys_use_the_names_the_system_knows() {
        assert_eq!(deeds("key shift+cmd+p"), [keys(&["shift", "cmd", "p"])]);
        assert_eq!(deeds("key cmd++"), [keys(&["cmd", "="])]);
        assert_eq!(deeds("key del"), [keys(&["forwarddelete"])]);
        assert_eq!(
            deeds("key prevtrack x2"),
            [keys(&["previoustrack"]), keys(&["previoustrack"])]
        );
        assert_eq!(deeds("key volumeup x3").len(), 3);
    }

    #[test]
    fn scrolling_moves_the_page_or_jumps_to_its_ends() {
        assert_eq!(deeds("scroll down"), [Deed::Scroll { right: 0, down: 5 }]);
        assert_eq!(
            deeds("scroll up x3"),
            [Deed::Scroll {
                right: 0,
                down: -15
            }]
        );
        assert_eq!(deeds("scroll left"), [Deed::Scroll { right: -5, down: 0 }]);
        assert_eq!(deeds("scroll top"), [keys(&["home"])]);
        assert_eq!(deeds("scroll bottom"), [keys(&["end"])]);
    }

    #[test]
    fn apps_open_by_the_name_that_launches_them() {
        assert_eq!(deeds("open chrome"), [Deed::Open("Google Chrome".into())]);
        assert_eq!(deeds("open Find My"), [Deed::Open("FindMy".into())]);
        assert_eq!(deeds("open browser"), [Deed::Open("Dia".into())]);
        assert_eq!(deeds("open Photoshop"), [Deed::Open("Photoshop".into())]);
        assert_eq!(deeds("quit chrome"), [Deed::Quit("Google Chrome".into())]);
        let (screen, apps) = (screen(), apps());
        let desk = Desk {
            screen: &screen,
            apps: &apps,
            browser: None,
        };
        assert_eq!(
            desk.deeds(&Line::Open("navegador".into()))
                .map(|found| found.deeds),
            Some(vec![Deed::Open("Safari".into())])
        );
    }

    #[test]
    fn everything_else_passes_through() {
        assert_eq!(
            deeds("type Hola\\nmundo"),
            [Deed::Type("Hola\nmundo".into())]
        );
        assert_eq!(
            deeds("url youtube.com"),
            [Deed::Url("https://youtube.com".into())]
        );
        assert_eq!(
            deeds("menu File > New"),
            [Deed::Menu(vec!["File".into(), "New".into()])]
        );
        assert_eq!(deeds("volume 40"), [Deed::Volume(40)]);
        assert_eq!(deeds("brightness 100"), [Deed::Brightness(100)]);
        assert_eq!(deeds("say Listo"), [Deed::Say("Listo".into())]);
        assert_eq!(deeds("wait"), [Deed::Wait]);
        assert_eq!(deeds("look"), []);
        assert_eq!(deeds("do abre el buscador"), []);
        assert_eq!(deeds("remember mi jefe: Ana"), []);
    }
}
