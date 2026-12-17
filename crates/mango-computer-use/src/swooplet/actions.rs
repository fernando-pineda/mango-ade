use crate::driver::{AxElement, AxSnapshot};
use crate::geometry::{CoordinateSpace, Mapper, NORMALIZED_MAX};
use crate::protocol::{Action, Annotation, AnnotationKind, Mode, MouseButton, Target, TypeMethod};

use super::answer::{Arrangement, Direction, Place, Press, Step};
use super::screen::{Row, RowTarget, ScreenList};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Followup {
    Write,
    Tell,
    Look,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Translated {
    pub actions: Vec<Action>,
    pub then: Option<String>,
    pub followup: Option<Followup>,
}

impl Translated {
    fn actions(actions: Vec<Action>) -> Self {
        Self {
            actions,
            ..Self::default()
        }
    }

    fn followup(followup: Followup) -> Self {
        Self {
            followup: Some(followup),
            ..Self::default()
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Translator<'a> {
    pub list: &'a ScreenList,
    pub snapshot: &'a AxSnapshot,
    pub mapper: &'a Mapper,
    pub mode: Mode,
}

enum Spot<'a> {
    Element(&'a Row, &'a AxElement),
    App(&'a str),
    At(f64, f64),
}

const SHORTCUTS: &[(&str, &str)] = &[
    ("copy", "cmd+c"),
    ("paste", "cmd+v"),
    ("cut", "cmd+x"),
    ("undo", "cmd+z"),
    ("redo", "cmd+shift+z"),
    ("save", "cmd+s"),
    ("selectall", "cmd+a"),
    ("find", "cmd+f"),
    ("newtab", "cmd+t"),
    ("address", "cmd+l"),
    ("closetab", "cmd+w"),
    ("nexttab", "ctrl+tab"),
    ("prevtab", "ctrl+shift+tab"),
    ("back", "cmd+["),
    ("forward", "cmd+]"),
    ("reload", "cmd+r"),
    ("bold", "cmd+b"),
    ("italic", "cmd+i"),
    ("enter", "return"),
];

fn keys(name: &str) -> Vec<String> {
    let combination = SHORTCUTS
        .iter()
        .find(|(known, _)| *known == name)
        .map_or(name, |(_, combination)| combination);
    combination
        .split('+')
        .filter(|key| !key.is_empty())
        .map(|key| match key {
            "control" => "ctrl",
            "command" | "win" | "windows" | "super" => "cmd",
            "option" => "alt",
            "enter" => "return",
            "esc" => "escape",
            other => other,
        })
        .map(str::to_owned)
        .collect()
}

fn hotkey(combination: &str) -> Action {
    Action::Hotkey {
        keys: keys(combination),
    }
}

fn typed(text: &str) -> Action {
    let text = text.replace("\\n", "\n");
    Action::Type {
        method: if text.contains('\n') {
            TypeMethod::Paste
        } else {
            TypeMethod::Auto
        },
        text,
        element: None,
    }
}

pub fn written(text: &str) -> Action {
    Action::Type {
        text: text.to_owned(),
        element: None,
        method: TypeMethod::Paste,
    }
}

fn cell_keys(app: &str) -> &'static str {
    let app = app.to_lowercase();
    if app.contains("excel") {
        "ctrl+g"
    } else if app.contains("libreoffice") || app.contains("calc") {
        "ctrl+shift+t"
    } else {
        "cmd+j"
    }
}

fn switched_on(value: &str) -> bool {
    matches!(
        value.trim().to_lowercase().as_str(),
        "on" | "true" | "yes" | "checked" | "1"
    )
}

impl<'a> Translator<'a> {
    fn point(&self, x: f64, y: f64) -> (f64, f64) {
        match self.mapper.space {
            CoordinateSpace::Normalized => (x * NORMALIZED_MAX, y * NORMALIZED_MAX),
            CoordinateSpace::FramePixels => (
                x * f64::from(self.mapper.frame_width),
                y * f64::from(self.mapper.frame_height),
            ),
        }
    }

    fn spot(&self, place: Place) -> Option<Spot<'a>> {
        match place {
            Place::Fraction(x, y) => {
                let (x, y) = self.point(x, y);
                Some(Spot::At(x, y))
            }
            Place::Row(number) => {
                let row = self.list.row(number)?;
                match &row.target {
                    RowTarget::App(name) => Some(Spot::App(name)),
                    RowTarget::Element(id) => Some(Spot::Element(row, self.snapshot.element(*id)?)),
                }
            }
        }
    }

    fn center(&self, spot: &Spot<'_>) -> Option<(f64, f64)> {
        match spot {
            Spot::At(x, y) => Some((*x, *y)),
            Spot::Element(_, element) => {
                let center = self.mapper.from_screen(element.rect.center());
                Some((center.x, center.y))
            }
            Spot::App(_) => None,
        }
    }

    fn annotate(spot: &Spot<'_>) -> Vec<Action> {
        let (target, label) = match spot {
            Spot::Element(row, element) => (Target::element(element.id), Some(row.name.clone())),
            Spot::At(x, y) => (Target::at(*x, *y), None),
            Spot::App(_) => return Vec::new(),
        };
        vec![Action::Annotate(Annotation {
            kind: AnnotationKind::Circle,
            target,
            label,
            ..Annotation::default()
        })]
    }

    fn press(&self, press: Press, place: Place) -> Vec<Action> {
        let Some(spot) = self.spot(place) else {
            return Vec::new();
        };
        if press == Press::Show || self.mode == Mode::Guide {
            return Self::annotate(&spot);
        }
        let target = match spot {
            Spot::App(name) => {
                return vec![Action::OpenApp {
                    name: name.to_owned(),
                }];
            }
            Spot::Element(_, element) => Target::element(element.id),
            Spot::At(x, y) => Target::at(x, y),
        };
        vec![Action::Click {
            target,
            button: if press == Press::Right {
                MouseButton::Right
            } else {
                MouseButton::Left
            },
            count: if press == Press::Double { 2 } else { 1 },
        }]
    }

    fn drag(&self, from: Place, to: Place) -> Vec<Action> {
        let ends = self
            .spot(from)
            .zip(self.spot(to))
            .and_then(|(from, to)| self.center(&from).zip(self.center(&to)));
        match ends {
            Some(((from_x, from_y), (to_x, to_y))) => vec![Action::Drag {
                from_x,
                from_y,
                to_x,
                to_y,
            }],
            None => Vec::new(),
        }
    }

    fn scroll(way: Direction, amount: u32) -> Action {
        let amount = f64::from(amount);
        let (dx, dy) = match way {
            Direction::Top => return hotkey("cmd+up"),
            Direction::Bottom => return hotkey("cmd+down"),
            Direction::Up => (0.0, -amount),
            Direction::Down => (0.0, amount),
            Direction::Left => (-amount, 0.0),
            Direction::Right => (amount, 0.0),
        };
        Action::Scroll {
            target: Target::default(),
            dx,
            dy,
        }
    }

    fn slide(&self, element: &AxElement, value: &str) -> Vec<Action> {
        let Ok(share) = value.trim().trim_end_matches('%').parse::<f64>() else {
            return Vec::new();
        };
        let share = (share / 100.0).clamp(0.0, 1.0);
        let rect = element.rect;
        let at = if rect.w >= rect.h {
            crate::geometry::Point {
                x: rect.x + rect.w * share,
                y: rect.y + rect.h / 2.0,
            }
        } else {
            crate::geometry::Point {
                x: rect.x + rect.w / 2.0,
                y: rect.y + rect.h * (1.0 - share),
            }
        };
        let at = self.mapper.from_screen(at);
        vec![Action::Click {
            target: Target::at(at.x, at.y),
            button: MouseButton::Left,
            count: 1,
        }]
    }

    fn set(&self, number: usize, value: &str) -> Translated {
        let Some(Spot::Element(row, element)) = self.spot(Place::Row(number)) else {
            return Translated::default();
        };
        let click = || Action::Click {
            target: Target::element(element.id),
            button: MouseButton::Left,
            count: 1,
        };
        match row.role {
            "checkbox" => Translated::actions(if switched_on(value) == switched_on(&row.value) {
                Vec::new()
            } else {
                vec![click()]
            }),
            "field" | "search field" => Translated::actions(vec![Action::Type {
                text: value.to_owned(),
                element: Some(element.id),
                method: TypeMethod::Auto,
            }]),
            "slider" => Translated::actions(self.slide(element, value)),
            "dropdown" => Translated {
                actions: vec![click()],
                then: Some(format!("click {value}")),
                followup: None,
            },
            _ => Translated::actions(vec![click()]),
        }
    }

    fn cell(&self, cell: &str) -> Vec<Action> {
        vec![
            hotkey(cell_keys(&self.snapshot.app)),
            Action::Wait { ms: 300 },
            typed(cell),
            hotkey("return"),
        ]
    }

    fn window(arrangement: Arrangement) -> Action {
        hotkey(match arrangement {
            Arrangement::Left => "fn+ctrl+left",
            Arrangement::Right => "fn+ctrl+right",
            Arrangement::Full => "ctrl+cmd+f",
            Arrangement::Minimize => "cmd+m",
            Arrangement::Close => "cmd+w",
            Arrangement::Next => "cmd+`",
        })
    }

    pub fn translate(&self, step: &Step) -> Translated {
        if self.mode == Mode::Guide && !matches!(step, Step::Press(..) | Step::Tell | Step::Look) {
            return Translated::default();
        }
        match step {
            Step::Press(press, place) => Translated::actions(self.press(*press, *place)),
            Step::Drag(from, to) => Translated::actions(self.drag(*from, *to)),
            Step::Scroll(way, amount) => Translated::actions(vec![Self::scroll(*way, *amount)]),
            Step::Type(text) => Translated::actions(vec![typed(text)]),
            Step::Key(name, times) => {
                Translated::actions((0..*times).map(|_| hotkey(name)).collect())
            }
            Step::Set(number, value) => self.set(*number, value),
            Step::Cell(cell) => Translated::actions(self.cell(cell)),
            Step::Window(arrangement) => Translated::actions(vec![Self::window(*arrangement)]),
            Step::Next(words) => Translated {
                then: Some(words.clone()),
                ..Translated::default()
            },
            Step::Write => Translated::followup(Followup::Write),
            Step::Tell => Translated::followup(Followup::Tell),
            Step::Look => Translated::followup(Followup::Look),
            Step::Wait | Step::Unknown(_) => Translated::default(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geometry::{DisplayGeometry, Rect};
    use crate::swooplet::answer::parse_line;

    fn element(id: u32, role: &str, label: &str, value: Option<&str>) -> AxElement {
        AxElement {
            id,
            role: role.into(),
            label: label.into(),
            value: value.map(str::to_owned),
            rect: Rect {
                x: 100.0,
                y: 200.0,
                w: 200.0,
                h: 20.0,
            },
            secure: false,
            enabled: true,
            focused: false,
        }
    }

    fn screen() -> (ScreenList, AxSnapshot, Mapper) {
        let snapshot = AxSnapshot {
            app: "Notes".into(),
            elements: vec![
                element(40, "AXButton", "Save", None),
                element(41, "AXTextField", "Search", None),
                element(42, "AXCheckBox", "Dark mode", Some("0")),
                element(43, "AXSlider", "Volume", Some("30")),
                element(44, "AXPopUpButton", "Font", Some("Helvetica")),
            ],
            ..AxSnapshot::default()
        };
        let list = ScreenList::build(&snapshot, &["WhatsApp".to_owned()]);
        let mapper = Mapper {
            display: DisplayGeometry {
                width: 1000.0,
                height: 500.0,
                ..DisplayGeometry::default()
            },
            frame_width: 1000,
            frame_height: 500,
            space: CoordinateSpace::Normalized,
        };
        (list, snapshot, mapper)
    }

    fn translate(line: &str, mode: Mode) -> Translated {
        let (list, snapshot, mapper) = screen();
        Translator {
            list: &list,
            snapshot: &snapshot,
            mapper: &mapper,
            mode,
        }
        .translate(&parse_line(line))
    }

    fn act(line: &str) -> Vec<Action> {
        translate(line, Mode::Act).actions
    }

    fn click(target: Target) -> Action {
        Action::Click {
            target,
            button: MouseButton::Left,
            count: 1,
        }
    }

    #[test]
    fn rows_become_element_clicks_and_app_rows_open_the_app() {
        assert_eq!(act("click 001"), vec![click(Target::element(40))]);
        assert_eq!(
            act("double 001"),
            vec![Action::Click {
                target: Target::element(40),
                button: MouseButton::Left,
                count: 2
            }]
        );
        assert_eq!(
            act("click 006"),
            vec![Action::OpenApp {
                name: "WhatsApp".into()
            }]
        );
        assert_eq!(act("click 099"), Vec::new());
    }

    #[test]
    fn picture_positions_land_in_the_planner_coordinate_space() {
        assert_eq!(act("click 250 730"), vec![click(Target::at(250.5, 730.5))]);
        assert_eq!(
            act("drag 001 250 730"),
            Vec::new(),
            "three numbers are not a drag"
        );
        assert_eq!(
            act("drag 001 002"),
            vec![Action::Drag {
                from_x: 200.0,
                from_y: 420.0,
                to_x: 200.0,
                to_y: 420.0
            }]
        );
    }

    #[test]
    fn keys_use_the_mac_shortcuts() {
        assert_eq!(
            act("key save"),
            vec![Action::Hotkey {
                keys: vec!["cmd".into(), "s".into()]
            }]
        );
        assert_eq!(
            act("key down 2"),
            vec![
                Action::Hotkey {
                    keys: vec!["down".into()]
                },
                Action::Hotkey {
                    keys: vec!["down".into()]
                }
            ]
        );
        assert_eq!(
            act("key control+shift+k"),
            vec![Action::Hotkey {
                keys: vec!["ctrl".into(), "shift".into(), "k".into()]
            }]
        );
        assert_eq!(
            act("window full"),
            vec![Action::Hotkey {
                keys: vec!["ctrl".into(), "cmd".into(), "f".into()]
            }]
        );
        assert_eq!(
            act("scroll bottom"),
            vec![Action::Hotkey {
                keys: vec!["cmd".into(), "down".into()]
            }]
        );
        assert_eq!(
            act("scroll up 3"),
            vec![Action::Scroll {
                target: Target::default(),
                dx: 0.0,
                dy: -3.0
            }]
        );
    }

    #[test]
    fn set_depends_on_what_the_row_is() {
        assert_eq!(act("set 003 on"), vec![click(Target::element(42))]);
        assert_eq!(act("set 003 off"), Vec::new());
        assert_eq!(
            act("set 002 cats"),
            vec![Action::Type {
                text: "cats".into(),
                element: Some(41),
                method: TypeMethod::Auto
            }]
        );
        assert_eq!(act("set 004 50"), vec![click(Target::at(200.0, 420.0))]);
        let font = translate("set 005 Courier", Mode::Act);
        assert_eq!(font.actions, vec![click(Target::element(44))]);
        assert_eq!(font.then.as_deref(), Some("click Courier"));
    }

    #[test]
    fn dictated_line_breaks_are_pasted() {
        assert_eq!(
            act("type Hola\\nmundo"),
            vec![Action::Type {
                text: "Hola\nmundo".into(),
                element: None,
                method: TypeMethod::Paste
            }]
        );
    }

    #[test]
    fn guide_mode_points_instead_of_acting() {
        let shown = translate("click 001", Mode::Guide).actions;
        assert!(
            matches!(&shown[..], [Action::Annotate(annotation)] if annotation.target == Target::element(40) && annotation.label.as_deref() == Some("Save"))
        );
        assert_eq!(translate("type hello", Mode::Guide).actions, Vec::new());
        assert_eq!(translate("show 001", Mode::Act).actions, shown);
    }

    #[test]
    fn single_words_ask_for_a_second_round() {
        assert_eq!(
            translate("write", Mode::Act).followup,
            Some(Followup::Write)
        );
        assert_eq!(translate("tell", Mode::Act).followup, Some(Followup::Tell));
        assert_eq!(translate("look", Mode::Act).followup, Some(Followup::Look));
        assert_eq!(
            translate("next type hello", Mode::Act).then.as_deref(),
            Some("type hello")
        );
        assert_eq!(translate("wait", Mode::Act), Translated::default());
    }
}
