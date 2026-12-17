#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Press {
    Click,
    Double,
    Right,
    Show,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Place {
    Row(usize),
    Fraction(f64, f64),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Direction {
    Up,
    Down,
    Left,
    Right,
    Top,
    Bottom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Arrangement {
    Left,
    Right,
    Full,
    Minimize,
    Close,
    Next,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Step {
    Press(Press, Place),
    Drag(Place, Place),
    Scroll(Direction, u32),
    Type(String),
    Key(String, u32),
    Set(usize, String),
    Cell(String),
    Window(Arrangement),
    Next(String),
    Write,
    Tell,
    Look,
    Wait,
    Unknown(String),
}

impl Step {
    pub fn stands_alone(&self) -> bool {
        matches!(
            self,
            Self::Scroll(..) | Self::Type(_) | Self::Key(..) | Self::Cell(_) | Self::Window(_)
        )
    }
}

const MAX_LINES: usize = 24;
const DEFAULT_SCROLL: u32 = 5;
const MAX_SCROLL: u32 = 60;
const MAX_REPEAT: u32 = 50;

fn row(word: &str) -> Option<usize> {
    (word.len() == 3 && word.bytes().all(|byte| byte.is_ascii_digit()))
        .then(|| word.parse().ok())
        .flatten()
}

fn fraction(x: usize, y: usize) -> Place {
    Place::Fraction((x as f64 + 0.5) / 1000.0, (y as f64 + 0.5) / 1000.0)
}

fn cell(text: &str) -> bool {
    let reference = |part: &str| {
        let letters = part
            .bytes()
            .take_while(|byte| byte.is_ascii_alphabetic())
            .count();
        let digits = &part[letters..];
        (1..=3).contains(&letters)
            && digits.len() <= 7
            && digits.bytes().all(|byte| byte.is_ascii_digit())
    };
    let mut parts = text.split(':');
    match (parts.next(), parts.next(), parts.next()) {
        (Some(first), second, None) => reference(first) && second.is_none_or(reference),
        _ => false,
    }
}

fn press(verb: &str) -> Option<Press> {
    Some(match verb {
        "click" => Press::Click,
        "double" => Press::Double,
        "right" => Press::Right,
        "show" => Press::Show,
        _ => return None,
    })
}

fn direction(word: &str) -> Option<Direction> {
    Some(match word {
        "up" => Direction::Up,
        "down" => Direction::Down,
        "left" => Direction::Left,
        "right" => Direction::Right,
        "top" => Direction::Top,
        "bottom" => Direction::Bottom,
        _ => return None,
    })
}

fn arrangement(word: &str) -> Option<Arrangement> {
    Some(match word {
        "left" => Arrangement::Left,
        "right" => Arrangement::Right,
        "full" => Arrangement::Full,
        "minimize" => Arrangement::Minimize,
        "close" => Arrangement::Close,
        "next" => Arrangement::Next,
        _ => return None,
    })
}

fn scroll(words: &[&str]) -> Option<Step> {
    match words {
        [way] => {
            let way = direction(way)?;
            let amount = match way {
                Direction::Top | Direction::Bottom => 0,
                _ => DEFAULT_SCROLL,
            };
            Some(Step::Scroll(way, amount))
        }
        [way, amount] => {
            let way =
                direction(way).filter(|way| !matches!(way, Direction::Top | Direction::Bottom))?;
            Some(Step::Scroll(
                way,
                amount.parse::<u32>().ok()?.min(MAX_SCROLL),
            ))
        }
        _ => None,
    }
}

fn key(words: &[&str]) -> Option<Step> {
    match words {
        [name] => Some(Step::Key(name.to_lowercase(), 1)),
        [name, times] => Some(Step::Key(
            name.to_lowercase(),
            times.parse::<u32>().ok()?.clamp(1, MAX_REPEAT),
        )),
        _ => None,
    }
}

pub fn parse_line(line: &str) -> Step {
    let line = line.trim();
    let (verb, rest) = line.split_once(' ').unwrap_or((line, ""));
    let rest = rest.trim();
    let words: Vec<&str> = rest.split_whitespace().collect();
    let rows: Option<Vec<usize>> = words.iter().map(|word| row(word)).collect();
    let rows = rows.as_deref();
    let step = match verb {
        "drag" => match rows {
            Some([from, to]) => Some(Step::Drag(Place::Row(*from), Place::Row(*to))),
            Some([x, y, to_x, to_y]) => Some(Step::Drag(fraction(*x, *y), fraction(*to_x, *to_y))),
            _ => None,
        },
        "scroll" => scroll(&words),
        "type" => (!rest.is_empty()).then(|| Step::Type(rest.to_owned())),
        "key" => key(&words),
        "set" => rest.split_once(' ').and_then(|(target, value)| {
            let value = value.trim();
            (!value.is_empty()).then_some(Step::Set(row(target)?, value.to_owned()))
        }),
        "cell" => cell(rest).then(|| Step::Cell(rest.to_uppercase())),
        "window" => arrangement(rest).map(Step::Window),
        "next" => (!rest.is_empty()).then(|| Step::Next(rest.to_owned())),
        "write" => rest.is_empty().then_some(Step::Write),
        "tell" => rest.is_empty().then_some(Step::Tell),
        "look" => rest.is_empty().then_some(Step::Look),
        "wait" => rest.is_empty().then_some(Step::Wait),
        other => press(other).and_then(|press| match rows {
            Some([target]) => Some(Step::Press(press, Place::Row(*target))),
            Some([x, y]) => Some(Step::Press(press, fraction(*x, *y))),
            _ => None,
        }),
    };
    step.unwrap_or_else(|| Step::Unknown(line.to_owned()))
}

pub fn parse(answer: &str) -> Vec<Step> {
    answer
        .lines()
        .filter(|line| !line.trim().is_empty())
        .take(MAX_LINES)
        .map(parse_line)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rows_points_and_plain_actions_parse() {
        assert_eq!(
            parse("click 009\ntype hello to Birdie"),
            vec![
                Step::Press(Press::Click, Place::Row(9)),
                Step::Type("hello to Birdie".into())
            ]
        );
        assert_eq!(
            parse_line("double 250 730"),
            Step::Press(Press::Double, Place::Fraction(0.2505, 0.7305))
        );
        assert_eq!(parse_line("set 006 50"), Step::Set(6, "50".into()));
        assert_eq!(parse_line("scroll down"), Step::Scroll(Direction::Down, 5));
        assert_eq!(parse_line("scroll top"), Step::Scroll(Direction::Top, 0));
        assert_eq!(parse_line("scroll up 900"), Step::Scroll(Direction::Up, 60));
        assert_eq!(parse_line("key Down 3"), Step::Key("down".into(), 3));
        assert_eq!(parse_line("window full"), Step::Window(Arrangement::Full));
        assert_eq!(parse_line("cell b5"), Step::Cell("B5".into()));
        assert_eq!(
            parse_line("next write a poem about the moon"),
            Step::Next("write a poem about the moon".into())
        );
        assert_eq!(
            parse_line("drag 003 010"),
            Step::Drag(Place::Row(3), Place::Row(10))
        );
    }

    #[test]
    fn single_words_and_nonsense_are_told_apart() {
        assert_eq!(parse_line("write"), Step::Write);
        assert_eq!(parse_line("tell"), Step::Tell);
        assert_eq!(parse_line("look"), Step::Look);
        assert_eq!(parse_line("wait"), Step::Wait);
        assert_eq!(parse_line("click 12"), Step::Unknown("click 12".into()));
        assert_eq!(
            parse_line("click the Send button"),
            Step::Unknown("click the Send button".into())
        );
        assert_eq!(
            parse_line("scroll top 4"),
            Step::Unknown("scroll top 4".into())
        );
        assert_eq!(parse_line("cell hello"), Step::Unknown("cell hello".into()));
    }

    #[test]
    fn only_actions_that_need_no_screen_stand_alone() {
        assert!(parse_line("key copy").stands_alone());
        assert!(parse_line("type hola mundo").stands_alone());
        assert!(!parse_line("click 004").stands_alone());
        assert!(!parse_line("write").stands_alone());
        assert!(!parse_line("wait").stands_alone());
    }
}
