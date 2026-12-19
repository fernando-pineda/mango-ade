const MODIFIERS: &[&str] = &["fn", "ctrl", "alt", "shift", "cmd"];
const MAX_ELEMENT: u32 = 999;
const MAX_COORDINATE: u32 = 1000;
const MAX_REPEAT: u32 = 50;
const SYMBOL_KEYS: &str = "-,./;'[]\\`";
const NAMED_KEYS: &[&str] = &[
    "return",
    "tab",
    "space",
    "delete",
    "fwddelete",
    "escape",
    "up",
    "down",
    "left",
    "right",
    "home",
    "end",
    "pageup",
    "pagedown",
    "plus",
    "volumeup",
    "volumedown",
    "mute",
    "brightnessup",
    "brightnessdown",
    "playpause",
    "nexttrack",
    "prevtrack",
];
const MODIFIER_ALIASES: &[(&str, &str)] = &[
    ("command", "cmd"),
    ("⌘", "cmd"),
    ("super", "cmd"),
    ("meta", "cmd"),
    ("win", "cmd"),
    ("control", "ctrl"),
    ("⌃", "ctrl"),
    ("option", "alt"),
    ("opt", "alt"),
    ("⌥", "alt"),
    ("⇧", "shift"),
    ("globe", "fn"),
    ("function", "fn"),
];
const KEY_ALIASES: &[(&str, &str)] = &[
    ("enter", "return"),
    ("intro", "return"),
    ("↩", "return"),
    ("esc", "escape"),
    ("backspace", "delete"),
    ("⌫", "delete"),
    ("del", "fwddelete"),
    ("forwarddelete", "fwddelete"),
    ("arrowup", "up"),
    ("arrowdown", "down"),
    ("arrowleft", "left"),
    ("arrowright", "right"),
    ("↑", "up"),
    ("↓", "down"),
    ("←", "left"),
    ("→", "right"),
    ("pgup", "pageup"),
    ("pgdn", "pagedown"),
    ("pgdown", "pagedown"),
    ("spacebar", "space"),
    ("+", "plus"),
    ("=", "plus"),
    ("minus", "-"),
    ("comma", ","),
    ("period", "."),
    ("slash", "/"),
    ("backslash", "\\"),
    ("semicolon", ";"),
    ("volup", "volumeup"),
    ("voldown", "volumedown"),
    ("volumemute", "mute"),
    ("play", "playpause"),
    ("pause", "playpause"),
    ("next", "nexttrack"),
    ("previous", "prevtrack"),
    ("prev", "prevtrack"),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Press {
    Click,
    Double,
    Right,
}

impl Press {
    fn word(self) -> &'static str {
        match self {
            Self::Click => "click",
            Self::Double => "double",
            Self::Right => "right",
        }
    }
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

impl Direction {
    const ALL: [Self; 6] = [
        Self::Up,
        Self::Down,
        Self::Left,
        Self::Right,
        Self::Top,
        Self::Bottom,
    ];

    fn word(self) -> &'static str {
        match self {
            Self::Up => "up",
            Self::Down => "down",
            Self::Left => "left",
            Self::Right => "right",
            Self::Top => "top",
            Self::Bottom => "bottom",
        }
    }

    pub fn is_edge(self) -> bool {
        matches!(self, Self::Top | Self::Bottom)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Level {
    Volume,
    Brightness,
}

impl Level {
    pub fn word(self) -> &'static str {
        match self {
            Self::Volume => "volume",
            Self::Brightness => "brightness",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Combo {
    pub modifiers: Vec<&'static str>,
    pub key: String,
}

impl Combo {
    fn parse(text: &str) -> Option<Self> {
        let lowered = text.trim().to_lowercase().replace(' ', "");
        if lowered.is_empty() {
            return None;
        }
        let parts: Vec<&str> = match lowered.strip_suffix("++") {
            Some(head) => head.split('+').chain(["+"]).collect(),
            None if lowered == "+" => vec!["+"],
            None => lowered.split('+').collect(),
        };
        let (last, held) = parts.split_last()?;
        if parts.iter().any(|part| part.is_empty()) {
            return None;
        }
        let mut pressed: Vec<&'static str> = Vec::new();
        for part in held {
            let name = alias(MODIFIER_ALIASES, part);
            let known = MODIFIERS
                .iter()
                .copied()
                .find(|modifier| *modifier == name)?;
            if pressed.contains(&known) {
                return None;
            }
            pressed.push(known);
        }
        let key = alias(KEY_ALIASES, last);
        let mut characters = key.chars();
        let plain = match (characters.next(), characters.next()) {
            (Some(only), None) => only.is_alphanumeric() || SYMBOL_KEYS.contains(only),
            _ => false,
        };
        if !plain && !NAMED_KEYS.contains(&key) && !function_key(key) {
            return None;
        }
        Some(Self {
            modifiers: MODIFIERS
                .iter()
                .copied()
                .filter(|modifier| pressed.contains(modifier))
                .collect(),
            key: key.to_owned(),
        })
    }

    pub fn render(&self) -> String {
        self.modifiers
            .iter()
            .copied()
            .chain([self.key.as_str()])
            .collect::<Vec<_>>()
            .join("+")
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Line {
    Press(Press, usize),
    PressAt(Press, u32, u32),
    Drag(usize, usize),
    DragAt(u32, u32, u32, u32),
    Set(usize, String),
    Type(String),
    Key(Combo, u32),
    Scroll(Direction, u32),
    Open(String),
    Quit(String),
    Url(String),
    Menu(Vec<String>),
    Level(Level, u32),
    Say(String),
    Tell(String),
    Do(String),
    Remember(String),
    Forget(String),
    Wait,
    Look,
    Nothing,
}

fn alias<'a>(table: &[(&str, &'static str)], word: &'a str) -> &'a str {
    table
        .iter()
        .find(|(from, _)| *from == word)
        .map_or(word, |(_, to)| *to)
}

fn function_key(key: &str) -> bool {
    key.strip_prefix('f')
        .filter(|digits| !digits.starts_with('0'))
        .and_then(|digits| number(digits, 1, 12))
        .is_some()
}

fn number(word: &str, bottom: u32, top: u32) -> Option<u32> {
    if word.is_empty() || word.len() > 4 || !word.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    word.parse()
        .ok()
        .filter(|value| (bottom..=top).contains(value))
}

fn element(word: &str) -> Option<usize> {
    number(word, 1, MAX_ELEMENT).and_then(|value| usize::try_from(value).ok())
}

fn coordinate(word: &str) -> Option<u32> {
    number(word, 0, MAX_COORDINATE)
}

fn times(word: &str) -> Option<u32> {
    let count = word.strip_prefix(['x', 'X'])?;
    number(count, 1, MAX_REPEAT)
}

pub fn unescape(text: &str) -> String {
    text.replace("\\n", "\n").trim().to_owned()
}

pub fn escape(text: &str) -> String {
    text.trim().replace("\r\n", "\n").replace('\n', "\\n")
}

fn press(kind: Press, rest: &str) -> Option<Line> {
    let words: Vec<&str> = rest.split_whitespace().collect();
    match words.as_slice() {
        [target] => Some(Line::Press(kind, element(target)?)),
        [x, y] => Some(Line::PressAt(kind, coordinate(x)?, coordinate(y)?)),
        _ => None,
    }
}

fn drag(rest: &str) -> Option<Line> {
    let words: Vec<&str> = rest.split_whitespace().collect();
    match words.as_slice() {
        [from, to] => {
            let (from, to) = (element(from)?, element(to)?);
            (from != to).then_some(Line::Drag(from, to))
        }
        [x, y, to_x, to_y] => Some(Line::DragAt(
            coordinate(x)?,
            coordinate(y)?,
            coordinate(to_x)?,
            coordinate(to_y)?,
        )),
        _ => None,
    }
}

fn set(rest: &str) -> Option<Line> {
    let (target, value) = rest.split_once(' ')?;
    let value = unescape(value);
    (!value.is_empty()).then_some(Line::Set(element(target)?, value))
}

fn text(build: fn(String) -> Line, rest: &str) -> Option<Line> {
    let text = unescape(rest);
    (!text.is_empty()).then(|| build(text))
}

fn key(rest: &str) -> Option<Line> {
    let words: Vec<&str> = rest.split_whitespace().collect();
    match words.as_slice() {
        [combo] => Some(Line::Key(Combo::parse(combo)?, 1)),
        [combo, count] => Some(Line::Key(Combo::parse(combo)?, times(count)?)),
        _ => None,
    }
}

fn scroll(rest: &str) -> Option<Line> {
    let lowered = rest.to_lowercase();
    let words: Vec<&str> = lowered.split_whitespace().collect();
    let way = |word: &str| Direction::ALL.into_iter().find(|way| way.word() == word);
    match words.as_slice() {
        [direction] => Some(Line::Scroll(way(direction)?, 1)),
        [direction, count] => {
            let direction = way(direction).filter(|way| !way.is_edge())?;
            Some(Line::Scroll(direction, times(count)?))
        }
        _ => None,
    }
}

fn url(rest: &str) -> Option<Line> {
    let address = rest.trim();
    if address.is_empty() || address.contains(' ') || !address.contains('.') {
        return None;
    }
    let address = if address.contains("://") {
        address.to_owned()
    } else {
        format!("https://{address}")
    };
    (address.starts_with("http://") || address.starts_with("https://"))
        .then_some(Line::Url(address))
}

fn menu(rest: &str) -> Option<Line> {
    let path: Vec<String> = rest.split('>').map(|part| part.trim().to_owned()).collect();
    (path.len() >= 2 && path.iter().all(|part| !part.is_empty())).then_some(Line::Menu(path))
}

fn level(what: Level, rest: &str) -> Option<Line> {
    number(rest.trim().trim_end_matches('%'), 0, 100).map(|percent| Line::Level(what, percent))
}

impl Line {
    pub fn parse(line: &str) -> Option<Self> {
        let line = line.trim();
        let (verb, rest) = line.split_once(' ').unwrap_or((line, ""));
        let rest = rest.trim();
        let bare = |line: Self| rest.is_empty().then_some(line);
        match verb {
            "wait" => bare(Self::Wait),
            "look" => bare(Self::Look),
            "none" => bare(Self::Nothing),
            "click" => press(Press::Click, rest),
            "double" => press(Press::Double, rest),
            "right" => press(Press::Right, rest),
            "drag" => drag(rest),
            "set" => set(rest),
            "type" => text(Self::Type, rest),
            "key" => key(rest),
            "scroll" => scroll(rest),
            "open" => text(Self::Open, rest),
            "quit" => text(Self::Quit, rest),
            "url" => url(rest),
            "menu" => menu(rest),
            "volume" => level(Level::Volume, rest),
            "brightness" => level(Level::Brightness, rest),
            "say" => text(Self::Say, rest),
            "tell" => text(Self::Tell, rest),
            "do" => text(Self::Do, rest),
            "remember" => text(Self::Remember, rest),
            "forget" => text(Self::Forget, rest),
            _ => None,
        }
    }

    pub fn render(&self) -> String {
        let repeated = |head: String, count: u32| {
            if count == 1 {
                head
            } else {
                format!("{head} x{count}")
            }
        };
        match self {
            Self::Press(kind, element) => format!("{} {element}", kind.word()),
            Self::PressAt(kind, x, y) => format!("{} {x} {y}", kind.word()),
            Self::Drag(from, to) => format!("drag {from} {to}"),
            Self::DragAt(x, y, to_x, to_y) => format!("drag {x} {y} {to_x} {to_y}"),
            Self::Set(element, value) => format!("set {element} {}", escape(value)),
            Self::Type(text) => format!("type {}", escape(text)),
            Self::Key(combo, count) => repeated(format!("key {}", combo.render()), *count),
            Self::Scroll(way, count) => repeated(format!("scroll {}", way.word()), *count),
            Self::Open(app) => format!("open {app}"),
            Self::Quit(app) => format!("quit {app}"),
            Self::Url(address) => format!("url {address}"),
            Self::Menu(path) => format!("menu {}", path.join(" > ")),
            Self::Level(what, percent) => format!("{} {percent}", what.word()),
            Self::Say(text) => format!("say {}", escape(text)),
            Self::Tell(question) => format!("tell {}", escape(question)),
            Self::Do(step) => format!("do {}", escape(step)),
            Self::Remember(note) => format!("remember {}", escape(note)),
            Self::Forget(note) => format!("forget {}", escape(note)),
            Self::Wait => "wait".to_owned(),
            Self::Look => "look".to_owned(),
            Self::Nothing => "none".to_owned(),
        }
    }

    pub fn fits_a_plan(&self) -> bool {
        !matches!(
            self,
            Self::Press(..)
                | Self::PressAt(..)
                | Self::Drag(..)
                | Self::DragAt(..)
                | Self::Set(..)
                | Self::Look
                | Self::Wait
        )
    }

    pub fn fits_a_step(&self) -> bool {
        !matches!(
            self,
            Self::Do(_) | Self::Tell(_) | Self::Remember(_) | Self::Forget(_)
        )
    }
}

pub fn lines(answer: &str) -> impl Iterator<Item = &str> {
    answer
        .trim()
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn canonical(line: &str) -> Option<String> {
        Line::parse(line).map(|line| line.render())
    }

    #[test]
    fn element_and_picture_actions_parse() {
        assert_eq!(Line::parse("click 9"), Some(Line::Press(Press::Click, 9)));
        assert_eq!(
            Line::parse("double 250 730"),
            Some(Line::PressAt(Press::Double, 250, 730))
        );
        assert_eq!(
            Line::parse("right 120"),
            Some(Line::Press(Press::Right, 120))
        );
        assert_eq!(Line::parse("drag 3 10"), Some(Line::Drag(3, 10)));
        assert_eq!(Line::parse("drag 3 3"), None);
        assert_eq!(
            Line::parse("drag 0 0 1000 1000"),
            Some(Line::DragAt(0, 0, 1000, 1000))
        );
        assert_eq!(Line::parse("set 6 50"), Some(Line::Set(6, "50".into())));
        assert_eq!(Line::parse("click 0"), None);
        assert_eq!(Line::parse("click 1000"), None);
        assert_eq!(Line::parse("click the Send button"), None);
        assert_eq!(Line::parse("Click 4"), None);
    }

    #[test]
    fn keys_come_out_in_one_spelling() {
        assert_eq!(
            canonical("key Command+Shift+P").as_deref(),
            Some("key shift+cmd+p")
        );
        assert_eq!(canonical("key enter").as_deref(), Some("key return"));
        assert_eq!(canonical("key cmd++").as_deref(), Some("key cmd+plus"));
        assert_eq!(canonical("key down x3").as_deref(), Some("key down x3"));
        assert_eq!(
            canonical("key volumeup x1").as_deref(),
            Some("key volumeup")
        );
        assert_eq!(canonical("key cmd+cmd+a"), None);
        assert_eq!(canonical("key hyper+a"), None);
        assert_eq!(canonical("key down 3"), None);
        assert_eq!(canonical("key down x51"), None);
        assert_eq!(canonical("key F11").as_deref(), Some("key f11"));
        assert_eq!(canonical("key f13"), None);
        assert_eq!(
            canonical("key ctrl+⌘+space").as_deref(),
            Some("key ctrl+cmd+space")
        );
    }

    #[test]
    fn plain_actions_parse_and_render_back() {
        assert_eq!(canonical("scroll Down").as_deref(), Some("scroll down"));
        assert_eq!(canonical("scroll up x3").as_deref(), Some("scroll up x3"));
        assert_eq!(canonical("scroll top x3"), None);
        assert_eq!(
            canonical("url youtube.com/results?q=a+b").as_deref(),
            Some("url https://youtube.com/results?q=a+b")
        );
        assert_eq!(canonical("url localhost"), None);
        assert_eq!(canonical("url ftp://files.example.com"), None);
        assert_eq!(
            canonical("menu File >  New Window").as_deref(),
            Some("menu File > New Window")
        );
        assert_eq!(canonical("menu File"), None);
        assert_eq!(canonical("volume 60%").as_deref(), Some("volume 60"));
        assert_eq!(canonical("brightness 101"), None);
        assert_eq!(
            canonical("type Hola\\nmundo ").as_deref(),
            Some("type Hola\\nmundo")
        );
        assert_eq!(
            Line::parse("type Hola\\nmundo"),
            Some(Line::Type("Hola\nmundo".into()))
        );
        assert_eq!(
            canonical("open  Google Chrome").as_deref(),
            Some("open Google Chrome")
        );
        assert_eq!(canonical("none").as_deref(), Some("none"));
        assert_eq!(canonical("none of this"), None);
        assert_eq!(canonical("type"), None);
    }

    #[test]
    fn plans_and_steps_allow_different_lines() {
        let plan = |line: &str| Line::parse(line).is_some_and(|line| line.fits_a_plan());
        let step = |line: &str| Line::parse(line).is_some_and(|line| line.fits_a_step());
        assert!(plan("do abre el buscador") && !step("do abre el buscador"));
        assert!(plan("tell what is the title") && !step("tell what is the title"));
        assert!(plan("remember mi jefe: Ana") && !step("forget mi jefe"));
        assert!(!plan("click 4") && step("click 4"));
        assert!(!plan("look") && step("look"));
        assert!(!plan("wait") && step("wait"));
        assert!(plan("none") && step("none"));
        assert!(plan("say Listo") && step("say Listo"));
    }

    #[test]
    fn answers_split_into_their_lines() {
        assert_eq!(
            lines("\n open Music \n\n key return\n").collect::<Vec<_>>(),
            ["open Music", "key return"]
        );
    }
}
