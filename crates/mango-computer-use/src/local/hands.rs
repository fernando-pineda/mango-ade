use crate::driver::{AxElement, AxSnapshot};
use crate::geometry::{CoordinateSpace, Mapper, NORMALIZED_MAX, Point, Rect};
use crate::protocol::{Action, Annotation, AnnotationKind, MouseButton, Target, TypeMethod};

use super::deeds::Deed;
use super::grammar::Press;
use super::sight;

const WAIT_MS: u64 = 600;
const MODEL_SPAN: f64 = 1000.0;

#[derive(Debug, Clone, Copy)]
pub struct Hands<'a> {
    pub snapshot: &'a AxSnapshot,
    pub mapper: &'a Mapper,
    pub guide: bool,
}

fn click(target: Target, press: Press) -> Action {
    Action::Click {
        target,
        button: if matches!(press, Press::Right) {
            MouseButton::Right
        } else {
            MouseButton::Left
        },
        count: if matches!(press, Press::Double) { 2 } else { 1 },
    }
}

fn typed(text: &str, element: Option<u32>) -> Action {
    Action::Type {
        text: text.to_owned(),
        element,
        method: if text.contains('\n') {
            TypeMethod::Paste
        } else {
            TypeMethod::Auto
        },
    }
}

fn slid(rect: Rect, percent: u32) -> Point {
    let share = f64::from(percent.min(100)) / 100.0;
    if rect.w >= rect.h {
        Point {
            x: rect.x + rect.w * share,
            y: rect.y + rect.h / 2.0,
        }
    } else {
        Point {
            x: rect.x + rect.w / 2.0,
            y: rect.y + rect.h * (1.0 - share),
        }
    }
}

fn circle(target: Target, label: Option<String>) -> Action {
    Action::Annotate(Annotation {
        kind: AnnotationKind::Circle,
        target,
        label: label.filter(|label| !label.trim().is_empty()),
        ..Annotation::default()
    })
}

impl<'a> Hands<'a> {
    fn element(&self, row: usize) -> Option<&'a AxElement> {
        sight::element(self.snapshot, row)
    }

    fn spot(&self, x: u32, y: u32) -> Target {
        let share = |value: u32| f64::from(value).min(MODEL_SPAN) / MODEL_SPAN;
        match self.mapper.space {
            CoordinateSpace::Normalized => {
                Target::at(share(x) * NORMALIZED_MAX, share(y) * NORMALIZED_MAX)
            }
            CoordinateSpace::FramePixels => Target::at(
                share(x) * f64::from(self.mapper.frame_width),
                share(y) * f64::from(self.mapper.frame_height),
            ),
        }
    }

    fn place(&self, at: Point) -> Target {
        let at = self.mapper.from_screen(at);
        Target::at(at.x, at.y)
    }

    fn middle(&self) -> Target {
        let mut shown = self
            .snapshot
            .elements
            .iter()
            .map(|element| element.rect)
            .filter(|rect| rect.w > 0.0 && rect.h > 0.0);
        let Some(first) = shown.next() else {
            return Target::default();
        };
        let (mut left, mut top) = (first.x, first.y);
        let (mut right, mut bottom) = (first.x + first.w, first.y + first.h);
        for rect in shown {
            left = left.min(rect.x);
            top = top.min(rect.y);
            right = right.max(rect.x + rect.w);
            bottom = bottom.max(rect.y + rect.h);
        }
        self.place(Point {
            x: (left + right) / 2.0,
            y: (top + bottom) / 2.0,
        })
    }

    fn drag(&self, from: Point, to: Point) -> Action {
        let (from, to) = (self.mapper.from_screen(from), self.mapper.from_screen(to));
        Action::Drag {
            from_x: from.x,
            from_y: from.y,
            to_x: to.x,
            to_y: to.y,
        }
    }

    fn circled(&self, row: usize, label: Option<String>) -> Option<Action> {
        let element = self.element(row)?;
        Some(circle(
            Target::element(element.id),
            label.or_else(|| Some(element.label.clone())),
        ))
    }

    fn pointed(&self, deed: &Deed) -> Vec<Action> {
        let shown = match deed {
            Deed::Press { row, .. } => [self.circled(*row, None), None],
            Deed::Fill { row, text } => [self.circled(*row, Some(text.clone())), None],
            Deed::Slide { row, percent } => {
                [self.circled(*row, Some(format!("{percent} %"))), None]
            }
            Deed::Drag { from, to } => [self.circled(*from, None), self.circled(*to, None)],
            Deed::PressAt { x, y, .. } => [Some(circle(self.spot(*x, *y), None)), None],
            Deed::DragAt { from, to } => [
                Some(circle(self.spot(from.0, from.1), None)),
                Some(circle(self.spot(to.0, to.1), None)),
            ],
            _ => [None, None],
        };
        shown.into_iter().flatten().collect()
    }

    fn acted(&self, deed: &Deed) -> Option<Action> {
        Some(match deed {
            Deed::Press { row, press } => click(Target::element(self.element(*row)?.id), *press),
            Deed::PressAt { x, y, press } => click(self.spot(*x, *y), *press),
            Deed::Drag { from, to } => self.drag(
                self.element(*from)?.rect.center(),
                self.element(*to)?.rect.center(),
            ),
            Deed::DragAt { from, to } => {
                let (from, to) = (self.spot(from.0, from.1), self.spot(to.0, to.1));
                Action::Drag {
                    from_x: from.x?,
                    from_y: from.y?,
                    to_x: to.x?,
                    to_y: to.y?,
                }
            }
            Deed::Fill { row, text } => typed(text, Some(self.element(*row)?.id)),
            Deed::Slide { row, percent } => click(
                self.place(slid(self.element(*row)?.rect, *percent)),
                Press::Click,
            ),
            Deed::Type(text) => typed(text, None),
            Deed::Keys(keys) => Action::Hotkey { keys: keys.clone() },
            Deed::Scroll { right, down } => Action::Scroll {
                target: self.middle(),
                dx: f64::from(*right),
                dy: f64::from(*down),
            },
            Deed::Open(name) => Action::OpenApp { name: name.clone() },
            Deed::Quit(name) => Action::QuitApp { name: name.clone() },
            Deed::Url(url) => Action::OpenUrl { url: url.clone() },
            Deed::Menu(path) => Action::Menu { path: path.clone() },
            Deed::Volume(percent) => Action::SetVolume { percent: *percent },
            Deed::Brightness(percent) => Action::SetBrightness { percent: *percent },
            Deed::Say(text) => Action::Speak { text: text.clone() },
            Deed::Wait => Action::Wait { ms: WAIT_MS },
        })
    }

    pub fn actions(&self, deed: &Deed) -> Vec<Action> {
        if self.guide && deed.points() {
            self.pointed(deed)
        } else {
            self.acted(deed).into_iter().collect()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geometry::DisplayGeometry;

    fn seen(id: u32, role: &str, label: &str, rect: Rect) -> AxElement {
        AxElement {
            id,
            role: role.into(),
            label: label.into(),
            value: None,
            rect,
            secure: false,
            enabled: true,
            focused: false,
            selected: false,
        }
    }

    fn snapshot() -> AxSnapshot {
        let rect = |x: f64, y: f64, w: f64, h: f64| Rect { x, y, w, h };
        AxSnapshot {
            app: "Music".into(),
            elements: vec![
                seen(31, "button", "Play", rect(100.0, 100.0, 80.0, 40.0)),
                seen(47, "field", "Search", rect(300.0, 100.0, 200.0, 40.0)),
                seen(52, "slider", "Volume", rect(600.0, 400.0, 200.0, 20.0)),
                seen(60, "row", "Hurt", rect(100.0, 500.0, 1000.0, 120.0)),
            ],
            ..AxSnapshot::default()
        }
    }

    fn mapper(space: CoordinateSpace) -> Mapper {
        Mapper {
            display: DisplayGeometry::default(),
            frame_width: 640,
            frame_height: 360,
            space,
        }
    }

    fn done(deed: &Deed, guide: bool) -> Vec<Action> {
        Hands {
            snapshot: &snapshot(),
            mapper: &mapper(CoordinateSpace::Normalized),
            guide,
        }
        .actions(deed)
    }

    fn press(row: usize, press: Press) -> Deed {
        Deed::Press { row, press }
    }

    #[test]
    fn rows_become_clicks_and_text_on_their_elements() {
        assert_eq!(
            done(&press(1, Press::Click), false),
            [Action::Click {
                target: Target::element(31),
                button: MouseButton::Left,
                count: 1
            }]
        );
        assert_eq!(
            done(&press(4, Press::Double), false),
            [Action::Click {
                target: Target::element(60),
                button: MouseButton::Left,
                count: 2
            }]
        );
        assert_eq!(
            done(&press(2, Press::Right), false),
            [Action::Click {
                target: Target::element(47),
                button: MouseButton::Right,
                count: 1
            }]
        );
        let fill = Deed::Fill {
            row: 2,
            text: "Hurt".into(),
        };
        assert_eq!(
            done(&fill, false),
            [Action::Type {
                text: "Hurt".into(),
                element: Some(47),
                method: TypeMethod::Auto
            }]
        );
        assert_eq!(done(&press(9, Press::Click), false), Vec::new());
    }

    #[test]
    fn sliders_and_drags_land_on_the_screen() {
        let slide = Deed::Slide {
            row: 3,
            percent: 25,
        };
        assert_eq!(
            done(&slide, false),
            [Action::Click {
                target: Target::at(508.0, 569.0),
                button: MouseButton::Left,
                count: 1
            }]
        );
        assert_eq!(
            done(&Deed::Drag { from: 1, to: 2 }, false),
            [Action::Drag {
                from_x: 109.0,
                from_y: 167.0,
                to_x: 313.0,
                to_y: 167.0
            }]
        );
    }

    #[test]
    fn points_from_a_picture_follow_the_coordinate_space() {
        let point = Deed::PressAt {
            x: 500,
            y: 250,
            press: Press::Click,
        };
        assert_eq!(
            done(&point, false),
            [Action::Click {
                target: Target::at(500.0, 250.0),
                button: MouseButton::Left,
                count: 1
            }]
        );
        let pixels = Hands {
            snapshot: &snapshot(),
            mapper: &mapper(CoordinateSpace::FramePixels),
            guide: false,
        };
        assert_eq!(
            pixels.actions(&point),
            [Action::Click {
                target: Target::at(320.0, 90.0),
                button: MouseButton::Left,
                count: 1
            }]
        );
    }

    #[test]
    fn everything_else_maps_to_one_action() {
        assert_eq!(
            done(&Deed::Type("hola\nadiós".into()), false),
            [Action::Type {
                text: "hola\nadiós".into(),
                element: None,
                method: TypeMethod::Paste
            }]
        );
        assert_eq!(
            done(&Deed::Keys(vec!["cmd".into(), "f".into()]), false),
            [Action::Hotkey {
                keys: vec!["cmd".into(), "f".into()]
            }]
        );
        let scroll = Deed::Scroll { right: 0, down: 5 };
        assert_eq!(
            done(&scroll, false),
            [Action::Scroll {
                target: Target::at(469.0, 500.0),
                dx: 0.0,
                dy: 5.0
            }]
        );
        assert_eq!(
            done(&Deed::Quit("Music".into()), false),
            [Action::QuitApp {
                name: "Music".into()
            }]
        );
        assert_eq!(
            done(&Deed::Volume(30), false),
            [Action::SetVolume { percent: 30 }]
        );
        assert_eq!(
            done(&Deed::Url("https://youtube.com".into()), false),
            [Action::OpenUrl {
                url: "https://youtube.com".into()
            }]
        );
        assert_eq!(done(&Deed::Wait, false), [Action::Wait { ms: 600 }]);
    }

    #[test]
    fn a_guide_points_instead_of_pressing() {
        let pointed = done(&press(1, Press::Click), true);
        let [Action::Annotate(circle)] = &pointed[..] else {
            panic!("expected one annotation, got {pointed:?}");
        };
        assert_eq!(circle.kind, AnnotationKind::Circle);
        assert_eq!(circle.target, Target::element(31));
        assert_eq!(circle.label.as_deref(), Some("Play"));
        let fill = Deed::Fill {
            row: 2,
            text: "Hurt".into(),
        };
        let filled = done(&fill, true);
        let [Action::Annotate(circle)] = &filled[..] else {
            panic!("expected one annotation, got {filled:?}");
        };
        assert_eq!(circle.label.as_deref(), Some("Hurt"));
        assert_eq!(done(&Deed::Drag { from: 1, to: 2 }, true).len(), 2);
        assert_eq!(
            done(&Deed::Say("Listo".into()), true),
            [Action::Speak {
                text: "Listo".into()
            }]
        );
    }
}
