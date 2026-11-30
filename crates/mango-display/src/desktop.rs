use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use core_graphics::access::ScreenCaptureAccess;
use core_graphics::display::CGDisplay;
use core_graphics::event::{
    CGEvent, CGEventFlags, CGEventTapLocation, CGEventType, CGKeyCode, CGMouseButton, EventField,
    ScrollEventUnit,
};
use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
use core_graphics::geometry::CGPoint;
use macos_accessibility_client::accessibility;
use tokio::process::Command;
use xkeysym::{Keysym, key};

use crate::action::validate;
use crate::family::{
    Action, ActionOutput, Check, Click, DisplayError, DoctorCheck, OwnerInput, Point,
    PointerButton, SCREEN_RECORDING_CHECK, Screenshot, ScrollDirection,
};
use crate::files::failed;
use crate::keys::parse_combo;
use crate::page_input::{DRAG_STEPS, Pressed, SHIFTED, UNSHIFTED, between};
use crate::tools::{self, FFMPEG};
use crate::video::Capture;

const SCREENCAPTURE: &str = "/usr/sbin/screencapture";
const OPEN: &str = "/usr/bin/open";
const SCREEN: &str = "Capture screen 0:none";
const CAPTURE: [&str; 11] = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostats",
    "-nostdin",
    "-f",
    "avfoundation",
    "-capture_cursor",
    "1",
    "-framerate",
    "30",
];
const SCREEN_RECORDING_FIX: &str = "allow the app that runs mango (Mango, or the terminal that started `mango daemon`) in System Settings > Privacy & Security > Screen Recording, or run `mango doctor --ask-permissions`";
const ACCESSIBILITY_FIX: &str = "allow the app that runs mango (Mango, or the terminal that started `mango daemon`) in System Settings > Privacy & Security > Accessibility, or run `mango doctor --ask-permissions`";
const CLICK_GAP: Duration = Duration::from_millis(30);
const TEXT_CHUNK: usize = 20;
const DOUBLE_CLICK: Duration = Duration::from_millis(500);
const CLICK_SLOP: u16 = 4;

pub struct Stack {
    dir: PathBuf,
    shots: AtomicU64,
    left_held: AtomicBool,
    last_click: Mutex<Option<LastClick>>,
}

#[derive(Clone, Copy)]
struct LastClick {
    button: PointerButton,
    at: Point,
    when: Instant,
    count: i64,
}

impl Stack {
    pub fn start(dir: &Path) -> Result<Self, DisplayError> {
        tools::require(FFMPEG)?;
        Ok(Self {
            dir: dir.to_path_buf(),
            shots: AtomicU64::new(0),
            left_held: AtomicBool::new(false),
            last_click: Mutex::new(None),
        })
    }

    pub fn size(&self) -> (u16, u16) {
        let bounds = CGDisplay::main().bounds();
        (even(bounds.size.width), even(bounds.size.height))
    }

    pub async fn perform(&self, action: Action) -> Result<ActionOutput, DisplayError> {
        let size = self.size();
        validate(&action, size.0, size.1)?;
        if matches!(action, Action::Screenshot) {
            screen_recording()?;
            return self.screenshot(size).await.map(ActionOutput::Screenshot);
        }
        if let Action::Wait { duration_ms } = action {
            tokio::time::sleep(Duration::from_millis(duration_ms.into())).await;
            return Ok(ActionOutput::Done);
        }
        accessibility_trusted()?;
        match action {
            Action::CursorPosition => return Ok(ActionOutput::CursorPosition(cursor()?)),
            Action::LeftClick(click) => press(click, PointerButton::Left, 1).await?,
            Action::RightClick(click) => press(click, PointerButton::Right, 1).await?,
            Action::MiddleClick(click) => press(click, PointerButton::Middle, 1).await?,
            Action::DoubleClick(click) => press(click, PointerButton::Left, 2).await?,
            Action::TripleClick(click) => press(click, PointerButton::Left, 3).await?,
            Action::LeftClickDrag {
                start,
                end,
                modifiers,
            } => drag(start, end, modifier_flags(modifiers.as_deref())?).await?,
            Action::MouseMove(point) => {
                let kind = if self.left_held.load(Ordering::SeqCst) {
                    CGEventType::LeftMouseDragged
                } else {
                    CGEventType::MouseMoved
                };
                mouse(kind, point, PointerButton::Left, 0, CGEventFlags::empty())?;
            }
            Action::LeftMouseDown | Action::LeftMouseUp => {
                let down = matches!(action, Action::LeftMouseDown);
                mouse(
                    button_event(PointerButton::Left, down),
                    cursor()?,
                    PointerButton::Left,
                    1,
                    CGEventFlags::empty(),
                )?;
                self.left_held.store(down, Ordering::SeqCst);
            }
            Action::Scroll {
                direction,
                amount,
                at,
                modifiers,
            } => {
                let flags = modifier_flags(modifiers.as_deref())?;
                if let Some(at) = at {
                    mouse(CGEventType::MouseMoved, at, PointerButton::Left, 0, flags)?;
                }
                for _ in 0..amount {
                    wheel(direction, flags)?;
                }
            }
            Action::Type(text) => type_text(&text)?,
            Action::Key { combo, repeat } => match printable(&parse_combo(&combo)?) {
                Some(character) => {
                    for _ in 0..repeat {
                        post_text(&character.to_string())?;
                    }
                }
                None => {
                    let chord = chord(&combo)?;
                    for _ in 0..repeat {
                        send_chord(&chord, true)?;
                        send_chord(&chord, false)?;
                    }
                }
            },
            Action::HoldKey { combo, duration_ms } => {
                let chord = chord(&combo)?;
                send_chord(&chord, true)?;
                tokio::time::sleep(Duration::from_millis(duration_ms.into())).await;
                send_chord(&chord, false)?;
            }
            Action::Screenshot | Action::Wait { .. } => {}
        }
        Ok(ActionOutput::Done)
    }

    pub fn owner_input(
        &self,
        owner_input: OwnerInput,
        mut pressed: Pressed,
    ) -> Result<Pressed, DisplayError> {
        accessibility_trusted()?;
        let flags = held_flags(&pressed.keys);
        match owner_input {
            OwnerInput::PointerMove(point) => {
                let (width, height) = self.size();
                crate::action::inside(&point, width, height)?;
                let (kind, button) = match pressed.buttons.last() {
                    Some(button) => (dragged(*button), *button),
                    None => (CGEventType::MouseMoved, PointerButton::Left),
                };
                mouse(kind, point, button, 0, flags)?;
            }
            OwnerInput::Button {
                button,
                pressed: down,
            } => {
                pressed.buttons.retain(|held| *held != button);
                if down {
                    pressed.buttons.push(button);
                }
                let at = cursor()?;
                let clicks = self.click_count(button, at, down);
                mouse(button_event(button, down), at, button, clicks, flags)?;
            }
            OwnerInput::Scroll(direction) => wheel(direction, flags)?,
            OwnerInput::Key {
                keysym,
                pressed: down,
            } => {
                let keysym = Keysym::new(keysym);
                let position = key_code(keysym);
                let held = position.and_then(|(code, _)| {
                    pressed
                        .keys
                        .iter()
                        .copied()
                        .find(|key| key_code(*key).is_some_and(|(at, _)| at == code))
                });
                match (named_code(keysym), position, held) {
                    (Some(code), _, _) => {
                        pressed.keys.retain(|key| *key != keysym);
                        if down {
                            pressed.keys.push(keysym);
                        }
                        keyboard(code, down, held_flags(&pressed.keys))?;
                    }
                    (None, Some((code, shift)), Some(held)) if !down => {
                        pressed.keys.retain(|key| *key != held);
                        keyboard(code, false, held_flags(&pressed.keys) | shift)?;
                    }
                    (None, Some((code, shift)), held) if down && flags.intersects(SHORTCUT) => {
                        if held.is_none() {
                            pressed.keys.push(keysym);
                        }
                        keyboard(code, true, flags | shift)?;
                    }
                    _ if down && !flags.intersects(SHORTCUT) => {
                        if let Some(character) = keysym.key_char() {
                            post_text(&character.to_string())?;
                        }
                    }
                    _ => {}
                }
            }
        }
        Ok(pressed)
    }

    fn click_count(&self, button: PointerButton, at: Point, down: bool) -> i64 {
        let mut last = self
            .last_click
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let now = Instant::now();
        let count = match *last {
            Some(click) if !down && click.button == button => click.count,
            Some(click)
                if down
                    && click.button == button
                    && now.duration_since(click.when) <= DOUBLE_CLICK
                    && click.at.x.abs_diff(at.x) <= CLICK_SLOP
                    && click.at.y.abs_diff(at.y) <= CLICK_SLOP =>
            {
                click.count + 1
            }
            _ => 1,
        };
        *last = Some(LastClick {
            button,
            at,
            when: now,
            count,
        });
        count
    }

    pub fn release_all(&self, mut pressed: Pressed) -> Result<(), DisplayError> {
        while let Some(keysym) = pressed.keys.pop() {
            if let Some((code, _)) = key_code(keysym) {
                keyboard(code, false, held_flags(&pressed.keys))?;
            }
        }
        while let Some(button) = pressed.buttons.pop() {
            mouse(
                button_event(button, false),
                cursor()?,
                button,
                1,
                CGEventFlags::empty(),
            )?;
        }
        Ok(())
    }

    pub async fn open_url(&self, url: &str) -> Result<(), DisplayError> {
        let status = Command::new(OPEN)
            .arg(url)
            .status()
            .await
            .map_err(|error| DisplayError::Failed(format!("cannot run open: {error}")))?;
        if status.success() {
            Ok(())
        } else {
            Err(DisplayError::Failed(format!("open {url}: {status}")))
        }
    }

    pub fn capture(&self) -> Result<Capture, DisplayError> {
        screen_recording()?;
        let (width, height) = self.size();
        let mut command = Command::new(tools::require(FFMPEG)?);
        command
            .args(CAPTURE)
            .args(["-i", SCREEN])
            .args(["-vf", &format!("scale={width}:{height}")]);
        Ok(Capture {
            command,
            feed: None,
        })
    }

    async fn screenshot(&self, (width, height): (u16, u16)) -> Result<Screenshot, DisplayError> {
        let shot = self.shots.fetch_add(1, Ordering::SeqCst);
        let full = self.dir.join(format!("screen-{shot}.png"));
        let scaled = self.dir.join(format!("screenshot-{shot}.png"));
        let png = scaled_png(&full, &scaled, width, height).await;
        for path in [&full, &scaled] {
            match std::fs::remove_file(path) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(failed(path, error)),
            }
        }
        Ok(Screenshot {
            width,
            height,
            png: png?,
        })
    }
}

pub fn doctor_checks() -> Vec<DoctorCheck> {
    vec![
        DoctorCheck::new(
            SCREEN_RECORDING_CHECK,
            permission(ScreenCaptureAccess.preflight()),
            SCREEN_RECORDING_FIX,
        ),
        DoctorCheck::new(
            "accessibility",
            permission(accessibility::application_is_trusted()),
            ACCESSIBILITY_FIX,
        ),
    ]
}

fn permission(granted: bool) -> Check {
    if granted {
        Check::Ok
    } else {
        Check::Missing("not allowed".to_owned())
    }
}

pub fn ask_permissions() {
    if !ScreenCaptureAccess.preflight() {
        ScreenCaptureAccess.request();
    }
    if !accessibility::application_is_trusted() {
        accessibility::application_is_trusted_with_prompt();
    }
}

fn screen_recording() -> Result<(), DisplayError> {
    if ScreenCaptureAccess.preflight() {
        Ok(())
    } else {
        Err(DisplayError::Unavailable(format!(
            "Screen Recording is off: {SCREEN_RECORDING_FIX}"
        )))
    }
}

fn accessibility_trusted() -> Result<(), DisplayError> {
    if accessibility::application_is_trusted() {
        Ok(())
    } else {
        Err(DisplayError::Unavailable(format!(
            "Accessibility is off: {ACCESSIBILITY_FIX}"
        )))
    }
}

async fn scaled_png(
    full: &Path,
    scaled: &Path,
    width: u16,
    height: u16,
) -> Result<Vec<u8>, DisplayError> {
    run(Command::new(SCREENCAPTURE)
        .args(["-x", "-m", "-t", "png"])
        .arg(full))
    .await?;
    run(Command::new(tools::require(FFMPEG)?)
        .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i"])
        .arg(full)
        .args(["-vf", &format!("scale={width}:{height}")])
        .arg(scaled))
    .await?;
    std::fs::read(scaled).map_err(|error| failed(scaled, error))
}

async fn run(command: &mut Command) -> Result<(), DisplayError> {
    let output = command
        .output()
        .await
        .map_err(|error| DisplayError::Failed(format!("cannot take a screenshot: {error}")))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(DisplayError::Failed(format!(
            "screenshot failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        )))
    }
}

fn even(points: f64) -> u16 {
    let points = points.clamp(0.0, f64::from(u16::MAX)) as u16;
    points - points % 2
}

fn source() -> Result<CGEventSource, DisplayError> {
    CGEventSource::new(CGEventSourceStateID::HIDSystemState)
        .map_err(|()| DisplayError::Failed("cannot create an input event source".to_owned()))
}

fn no_event() -> DisplayError {
    DisplayError::Failed("cannot create an input event".to_owned())
}

fn cursor() -> Result<Point, DisplayError> {
    let location = CGEvent::new(source()?).map_err(|()| no_event())?.location();
    Ok(Point {
        x: location.x.clamp(0.0, f64::from(u16::MAX)) as u16,
        y: location.y.clamp(0.0, f64::from(u16::MAX)) as u16,
    })
}

fn mouse(
    kind: CGEventType,
    at: Point,
    button: PointerButton,
    clicks: i64,
    flags: CGEventFlags,
) -> Result<(), DisplayError> {
    let point = CGPoint::new(f64::from(at.x), f64::from(at.y));
    let event = CGEvent::new_mouse_event(source()?, kind, point, mouse_button(button))
        .map_err(|()| no_event())?;
    if clicks > 0 {
        event.set_integer_value_field(EventField::MOUSE_EVENT_CLICK_STATE, clicks);
    }
    event.set_flags(flags);
    event.post(CGEventTapLocation::HID);
    Ok(())
}

async fn press(click: Click, button: PointerButton, count: i64) -> Result<(), DisplayError> {
    let flags = modifier_flags(click.modifiers.as_deref())?;
    let at = match click.at {
        Some(at) => at,
        None => cursor()?,
    };
    mouse(CGEventType::MouseMoved, at, button, 0, flags)?;
    for clicks in 1..=count {
        mouse(button_event(button, true), at, button, clicks, flags)?;
        mouse(button_event(button, false), at, button, clicks, flags)?;
        tokio::time::sleep(CLICK_GAP).await;
    }
    Ok(())
}

async fn drag(start: Point, end: Point, flags: CGEventFlags) -> Result<(), DisplayError> {
    let left = PointerButton::Left;
    mouse(CGEventType::MouseMoved, start, left, 0, flags)?;
    mouse(CGEventType::LeftMouseDown, start, left, 1, flags)?;
    for step in 1..=DRAG_STEPS {
        let at = Point {
            x: between(start.x, end.x, step),
            y: between(start.y, end.y, step),
        };
        mouse(CGEventType::LeftMouseDragged, at, left, 0, flags)?;
        tokio::time::sleep(CLICK_GAP).await;
    }
    mouse(CGEventType::LeftMouseUp, end, left, 1, flags)
}

fn wheel(direction: ScrollDirection, flags: CGEventFlags) -> Result<(), DisplayError> {
    let (vertical, horizontal) = match direction {
        ScrollDirection::Up => (1, 0),
        ScrollDirection::Down => (-1, 0),
        ScrollDirection::Left => (0, 1),
        ScrollDirection::Right => (0, -1),
    };
    let event =
        CGEvent::new_scroll_event(source()?, ScrollEventUnit::LINE, 2, vertical, horizontal, 0)
            .map_err(|()| no_event())?;
    event.set_flags(flags);
    event.post(CGEventTapLocation::HID);
    Ok(())
}

fn keyboard(code: CGKeyCode, down: bool, flags: CGEventFlags) -> Result<(), DisplayError> {
    let event = CGEvent::new_keyboard_event(source()?, code, down).map_err(|()| no_event())?;
    event.set_flags(flags);
    event.post(CGEventTapLocation::HID);
    Ok(())
}

fn type_text(text: &str) -> Result<(), DisplayError> {
    for piece in text_pieces(text) {
        match piece {
            Piece::Key(code) => {
                keyboard(code, true, CGEventFlags::empty())?;
                keyboard(code, false, CGEventFlags::empty())?;
            }
            Piece::Text(run) => post_text(&run)?,
        }
    }
    Ok(())
}

fn post_text(text: &str) -> Result<(), DisplayError> {
    for down in [true, false] {
        let event = CGEvent::new_keyboard_event(source()?, 0, down).map_err(|()| no_event())?;
        event.set_flags(CGEventFlags::empty());
        event.set_string(text);
        event.post(CGEventTapLocation::HID);
    }
    Ok(())
}

fn printable(keysyms: &[Keysym]) -> Option<char> {
    match keysyms {
        [keysym] if named_code(*keysym).is_none() => keysym.key_char(),
        _ => None,
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Piece {
    Key(CGKeyCode),
    Text(String),
}

fn text_pieces(text: &str) -> Vec<Piece> {
    let mut pieces = Vec::new();
    let mut run = String::new();
    let mut units = 0;
    for character in text.chars() {
        let key = match character {
            '\t' => Some(KEY_TAB),
            '\n' => Some(KEY_RETURN),
            _ => None,
        };
        if (key.is_some() || units + character.len_utf16() > TEXT_CHUNK) && !run.is_empty() {
            pieces.push(Piece::Text(std::mem::take(&mut run)));
            units = 0;
        }
        match key {
            Some(code) => pieces.push(Piece::Key(code)),
            None => {
                units += character.len_utf16();
                run.push(character);
            }
        }
    }
    if !run.is_empty() {
        pieces.push(Piece::Text(run));
    }
    pieces
}

fn chord(combo: &str) -> Result<Vec<(CGKeyCode, CGEventFlags)>, DisplayError> {
    parse_combo(combo)?
        .into_iter()
        .map(|keysym| key_code(keysym).ok_or_else(|| DisplayError::UnknownKey(combo.to_owned())))
        .collect()
}

fn send_chord(chord: &[(CGKeyCode, CGEventFlags)], down: bool) -> Result<(), DisplayError> {
    if down {
        for (index, (code, _)) in chord.iter().enumerate() {
            keyboard(*code, true, chord_flags(&chord[..=index]))?;
        }
    } else {
        for (index, (code, _)) in chord.iter().enumerate().rev() {
            keyboard(*code, false, chord_flags(&chord[..index]))?;
        }
    }
    Ok(())
}

fn chord_flags(held: &[(CGKeyCode, CGEventFlags)]) -> CGEventFlags {
    held.iter()
        .fold(CGEventFlags::empty(), |flags, (code, shift)| {
            flags | modifier_flag(*code) | *shift
        })
}

fn modifier_flags(combo: Option<&str>) -> Result<CGEventFlags, DisplayError> {
    let Some(combo) = combo else {
        return Ok(CGEventFlags::empty());
    };
    Ok(chord(combo)?
        .iter()
        .fold(CGEventFlags::empty(), |flags, (code, _)| {
            flags | modifier_flag(*code)
        }))
}

fn held_flags(keys: &[Keysym]) -> CGEventFlags {
    keys.iter()
        .filter_map(|keysym| key_code(*keysym))
        .fold(CGEventFlags::empty(), |flags, (code, _)| {
            flags | modifier_flag(code)
        })
}

fn modifier_flag(code: CGKeyCode) -> CGEventFlags {
    match code {
        KEY_SHIFT | KEY_RIGHT_SHIFT => CGEventFlags::CGEventFlagShift,
        KEY_CONTROL | KEY_RIGHT_CONTROL => CGEventFlags::CGEventFlagControl,
        KEY_OPTION | KEY_RIGHT_OPTION => CGEventFlags::CGEventFlagAlternate,
        KEY_COMMAND | KEY_RIGHT_COMMAND => CGEventFlags::CGEventFlagCommand,
        _ => CGEventFlags::empty(),
    }
}

fn mouse_button(button: PointerButton) -> CGMouseButton {
    match button {
        PointerButton::Left => CGMouseButton::Left,
        PointerButton::Right => CGMouseButton::Right,
        PointerButton::Middle => CGMouseButton::Center,
    }
}

fn button_event(button: PointerButton, down: bool) -> CGEventType {
    match (button, down) {
        (PointerButton::Left, true) => CGEventType::LeftMouseDown,
        (PointerButton::Left, false) => CGEventType::LeftMouseUp,
        (PointerButton::Right, true) => CGEventType::RightMouseDown,
        (PointerButton::Right, false) => CGEventType::RightMouseUp,
        (PointerButton::Middle, true) => CGEventType::OtherMouseDown,
        (PointerButton::Middle, false) => CGEventType::OtherMouseUp,
    }
}

fn dragged(button: PointerButton) -> CGEventType {
    match button {
        PointerButton::Left => CGEventType::LeftMouseDragged,
        PointerButton::Right => CGEventType::RightMouseDragged,
        PointerButton::Middle => CGEventType::OtherMouseDragged,
    }
}

const SHORTCUT: CGEventFlags =
    CGEventFlags::CGEventFlagCommand.union(CGEventFlags::CGEventFlagControl);
const KEY_RETURN: CGKeyCode = 36;
const KEY_TAB: CGKeyCode = 48;
const KEY_COMMAND: CGKeyCode = 55;
const KEY_SHIFT: CGKeyCode = 56;
const KEY_OPTION: CGKeyCode = 58;
const KEY_CONTROL: CGKeyCode = 59;
const KEY_RIGHT_COMMAND: CGKeyCode = 54;
const KEY_RIGHT_SHIFT: CGKeyCode = 60;
const KEY_RIGHT_OPTION: CGKeyCode = 61;
const KEY_RIGHT_CONTROL: CGKeyCode = 62;

const CHARACTERS: &[(char, CGKeyCode)] = &[
    ('a', 0),
    ('s', 1),
    ('d', 2),
    ('f', 3),
    ('h', 4),
    ('g', 5),
    ('z', 6),
    ('x', 7),
    ('c', 8),
    ('v', 9),
    ('b', 11),
    ('q', 12),
    ('w', 13),
    ('e', 14),
    ('r', 15),
    ('y', 16),
    ('t', 17),
    ('1', 18),
    ('2', 19),
    ('3', 20),
    ('4', 21),
    ('6', 22),
    ('5', 23),
    ('=', 24),
    ('9', 25),
    ('7', 26),
    ('-', 27),
    ('8', 28),
    ('0', 29),
    (']', 30),
    ('o', 31),
    ('u', 32),
    ('[', 33),
    ('i', 34),
    ('p', 35),
    ('l', 37),
    ('j', 38),
    ('\'', 39),
    ('k', 40),
    (';', 41),
    ('\\', 42),
    (',', 43),
    ('/', 44),
    ('n', 45),
    ('m', 46),
    ('.', 47),
    (' ', 49),
    ('`', 50),
];

const NAMED: &[(u32, CGKeyCode)] = &[
    (key::Return, KEY_RETURN),
    (key::KP_Enter, 76),
    (key::Tab, KEY_TAB),
    (key::ISO_Left_Tab, KEY_TAB),
    (key::BackSpace, 51),
    (key::Escape, 53),
    (key::Delete, 117),
    (key::Home, 115),
    (key::End, 119),
    (key::Page_Up, 116),
    (key::Page_Down, 121),
    (key::Left, 123),
    (key::Right, 124),
    (key::Down, 125),
    (key::Up, 126),
    (key::Help, 114),
    (key::Caps_Lock, 57),
    (key::Shift_L, KEY_SHIFT),
    (key::Shift_R, KEY_RIGHT_SHIFT),
    (key::Control_L, KEY_CONTROL),
    (key::Control_R, KEY_RIGHT_CONTROL),
    (key::Alt_L, KEY_OPTION),
    (key::Alt_R, KEY_RIGHT_OPTION),
    (key::Meta_L, KEY_COMMAND),
    (key::Meta_R, KEY_RIGHT_COMMAND),
    (key::Super_L, KEY_COMMAND),
    (key::Super_R, KEY_RIGHT_COMMAND),
    (key::F1, 122),
    (key::F2, 120),
    (key::F3, 99),
    (key::F4, 118),
    (key::F5, 96),
    (key::F6, 97),
    (key::F7, 98),
    (key::F8, 100),
    (key::F9, 101),
    (key::F10, 109),
    (key::F11, 103),
    (key::F12, 111),
];

fn named_code(keysym: Keysym) -> Option<CGKeyCode> {
    NAMED
        .iter()
        .find(|(raw, _)| *raw == keysym.raw())
        .map(|(_, code)| *code)
}

fn key_code(keysym: Keysym) -> Option<(CGKeyCode, CGEventFlags)> {
    if let Some(code) = named_code(keysym) {
        return Some((code, CGEventFlags::empty()));
    }
    let character = char::from_u32(keysym.raw()).filter(char::is_ascii)?;
    let (unshifted, shift) = if character.is_ascii_uppercase() {
        (character.to_ascii_lowercase(), true)
    } else if let Some(index) = SHIFTED.find(character) {
        (UNSHIFTED.chars().nth(index)?, true)
    } else {
        (character, false)
    };
    let (_, code) = CHARACTERS.iter().find(|(known, _)| *known == unshifted)?;
    let flags = if shift {
        CGEventFlags::CGEventFlagShift
    } else {
        CGEventFlags::empty()
    };
    Some((*code, flags))
}
