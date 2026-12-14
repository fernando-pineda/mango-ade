use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::Deserialize;
use serde_json::{Value, json};
use xkeysym::{Keysym, key};

use crate::action::validate;
use crate::cdp::Cdp;
#[cfg(target_os = "macos")]
use crate::family::OwnerInput;
use crate::family::{
    Action, ActionOutput, Click, DisplayError, Point, PointerButton, Screenshot, ScrollDirection,
};
use crate::keys::parse_combo;

const DRAG_STEPS: u16 = 10;
const SCROLL_STEP: f64 = 100.0;
const SCREENSHOT_SETTLE: Duration = Duration::from_secs(2);
const SCREENSHOT_RETRY: Duration = Duration::from_millis(200);
const ALT: u32 = 1;
const CONTROL: u32 = 2;
const META: u32 = 4;
const SHIFT: u32 = 8;
const UNSHIFTED: &str = "`1234567890-=[]\\;',./";
const SHIFTED: &str = "~!@#$%^&*()_+{}|:\"<>?";

#[derive(Clone)]
pub struct Page {
    pub cdp: Cdp,
    pub session: String,
    pub target_id: String,
}

pub struct Pointer(Mutex<PointerState>);

#[derive(Clone, Copy)]
struct PointerState {
    at: Point,
    buttons: u32,
}

#[cfg(target_os = "macos")]
#[derive(Clone, Default)]
pub struct Pressed {
    keys: Vec<Keysym>,
    buttons: Vec<PointerButton>,
}

struct KeyEvent {
    key: String,
    code: String,
    virtual_code: u32,
    text: Option<String>,
    modifier: u32,
}

#[derive(Deserialize)]
struct Captured {
    data: String,
}

impl Pointer {
    pub fn new() -> Self {
        Self(Mutex::new(PointerState {
            at: Point { x: 0, y: 0 },
            buttons: 0,
        }))
    }

    fn state(&self) -> std::sync::MutexGuard<'_, PointerState> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn get(&self) -> Point {
        self.state().at
    }

    fn set(&self, point: Point) {
        self.state().at = point;
    }

    fn buttons(&self) -> u32 {
        self.state().buttons
    }

    fn set_buttons(&self, buttons: u32) {
        self.state().buttons = buttons;
    }
}

impl Page {
    pub async fn send(&self, method: &str, params: Value) -> Result<(), DisplayError> {
        self.cdp
            .call::<Value>(Some(&self.session), method, params)
            .await
            .map(|_| ())
    }

    async fn mouse(
        &self,
        kind: &str,
        at: Point,
        button: Option<PointerButton>,
        buttons: u32,
        clicks: u32,
        modifiers: u32,
    ) -> Result<(), DisplayError> {
        self.send(
            "Input.dispatchMouseEvent",
            json!({
                "type": kind,
                "x": at.x,
                "y": at.y,
                "button": button.map_or("none", button_name),
                "buttons": buttons,
                "clickCount": clicks,
                "modifiers": modifiers,
            }),
        )
        .await
    }

    async fn key(
        &self,
        down: bool,
        event: &KeyEvent,
        modifiers: u32,
        text_blocked_by: u32,
    ) -> Result<(), DisplayError> {
        let printable = event.text.is_some() && modifiers & text_blocked_by == 0;
        let kind = match (down, printable) {
            (true, true) => "keyDown",
            (true, false) => "rawKeyDown",
            (false, _) => "keyUp",
        };
        let mut params = json!({
            "type": kind,
            "key": event.key,
            "code": event.code,
            "windowsVirtualKeyCode": event.virtual_code,
            "modifiers": modifiers,
        });
        if down && printable {
            params["text"] = json!(event.text);
        }
        if let Some(command) = down.then(|| editing_command(event, modifiers)).flatten() {
            params["commands"] = json!([command]);
        }
        self.send("Input.dispatchKeyEvent", params).await
    }

    pub async fn screenshot(
        &self,
        (width, height): (u16, u16),
    ) -> Result<Screenshot, DisplayError> {
        let deadline = tokio::time::Instant::now() + SCREENSHOT_SETTLE;
        let captured: Captured = loop {
            let captured = self
                .cdp
                .call(
                    Some(&self.session),
                    "Page.captureScreenshot",
                    json!({ "format": "png" }),
                )
                .await;
            match captured {
                Err(_) if tokio::time::Instant::now() < deadline => {
                    tokio::time::sleep(SCREENSHOT_RETRY).await;
                }
                other => break other?,
            }
        };
        let png = STANDARD
            .decode(captured.data)
            .map_err(|error| DisplayError::Failed(format!("screenshot: {error}")))?;
        Ok(Screenshot { width, height, png })
    }
}

pub async fn perform(
    page: &Page,
    pointer: &Pointer,
    action: Action,
    size: (u16, u16),
) -> Result<ActionOutput, DisplayError> {
    validate(&action, size.0, size.1)?;
    match action {
        Action::Screenshot => return page.screenshot(size).await.map(ActionOutput::Screenshot),
        Action::CursorPosition => return Ok(ActionOutput::CursorPosition(pointer.get())),
        Action::LeftClick(click) => press(page, pointer, click, PointerButton::Left, 1).await?,
        Action::RightClick(click) => press(page, pointer, click, PointerButton::Right, 1).await?,
        Action::MiddleClick(click) => press(page, pointer, click, PointerButton::Middle, 1).await?,
        Action::DoubleClick(click) => press(page, pointer, click, PointerButton::Left, 2).await?,
        Action::TripleClick(click) => press(page, pointer, click, PointerButton::Left, 3).await?,
        Action::LeftClickDrag {
            start,
            end,
            modifiers,
        } => {
            drag(
                page,
                pointer,
                start,
                end,
                modifier_mask(modifiers.as_deref())?,
            )
            .await?
        }
        Action::MouseMove(point) => move_to(page, pointer, point, pointer.buttons(), 0).await?,
        Action::LeftMouseDown => {
            let left = button_bit(PointerButton::Left);
            pointer.set_buttons(left);
            page.mouse(
                "mousePressed",
                pointer.get(),
                Some(PointerButton::Left),
                left,
                1,
                0,
            )
            .await?
        }
        Action::LeftMouseUp => {
            pointer.set_buttons(0);
            page.mouse(
                "mouseReleased",
                pointer.get(),
                Some(PointerButton::Left),
                0,
                1,
                0,
            )
            .await?
        }
        Action::Scroll {
            direction,
            amount,
            at,
            modifiers,
        } => {
            let modifiers = modifier_mask(modifiers.as_deref())?;
            if let Some(at) = at {
                move_to(page, pointer, at, 0, modifiers).await?;
            }
            for _ in 0..amount {
                wheel(page, pointer.get(), direction, modifiers).await?;
            }
        }
        Action::Type(text) => type_text(page, &text).await?,
        Action::Key { combo, repeat } => {
            let chord = chord(&combo)?;
            for _ in 0..repeat {
                press_chord(page, &chord).await?;
                release_chord(page, &chord).await?;
            }
        }
        Action::HoldKey { combo, duration_ms } => {
            let chord = chord(&combo)?;
            press_chord(page, &chord).await?;
            tokio::time::sleep(Duration::from_millis(duration_ms.into())).await;
            release_chord(page, &chord).await?;
        }
        Action::Wait { duration_ms } => {
            tokio::time::sleep(Duration::from_millis(duration_ms.into())).await
        }
    }
    Ok(ActionOutput::Done)
}

#[cfg(target_os = "macos")]
pub async fn owner(
    page: &Page,
    pointer: &Pointer,
    owner_input: OwnerInput,
    mut pressed: Pressed,
    (width, height): (u16, u16),
) -> Result<Pressed, DisplayError> {
    let modifiers = pressed.modifiers();
    match owner_input {
        OwnerInput::PointerMove(point) => {
            crate::action::inside(&point, width, height)?;
            move_to(page, pointer, point, pressed.buttons(), modifiers).await?;
        }
        OwnerInput::Button {
            button,
            pressed: down,
        } => {
            pressed.buttons.retain(|held| *held != button);
            if down {
                pressed.buttons.push(button);
            }
            let kind = if down {
                "mousePressed"
            } else {
                "mouseReleased"
            };
            page.mouse(
                kind,
                pointer.get(),
                Some(button),
                pressed.buttons(),
                1,
                modifiers,
            )
            .await?;
        }
        OwnerInput::Scroll(direction) => wheel(page, pointer.get(), direction, modifiers).await?,
        OwnerInput::Key {
            keysym,
            pressed: down,
        } => {
            let keysym = Keysym::new(keysym);
            let event = key_event(keysym)
                .ok_or_else(|| DisplayError::UnknownKey(format!("keysym {:#x}", keysym.raw())))?;
            pressed.keys.retain(|held| *held != keysym);
            if down {
                pressed.keys.push(keysym);
            }
            page.key(down, &event, pressed.modifiers(), CONTROL | META)
                .await?;
        }
        OwnerInput::Text(text) => insert_text(page, &text).await?,
    }
    Ok(pressed)
}

#[cfg(target_os = "macos")]
pub async fn release_all(
    page: &Page,
    pointer: &Pointer,
    mut pressed: Pressed,
) -> Result<(), DisplayError> {
    while let Some(keysym) = pressed.keys.pop() {
        if let Some(event) = key_event(keysym) {
            page.key(false, &event, pressed.modifiers(), CONTROL | META)
                .await?;
        }
    }
    while let Some(button) = pressed.buttons.pop() {
        page.mouse(
            "mouseReleased",
            pointer.get(),
            Some(button),
            pressed.buttons(),
            1,
            0,
        )
        .await?;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
impl Pressed {
    fn modifiers(&self) -> u32 {
        self.keys
            .iter()
            .filter_map(|keysym| key_event(*keysym))
            .fold(0, |mask, event| mask | event.modifier)
    }

    fn buttons(&self) -> u32 {
        self.buttons
            .iter()
            .fold(0, |mask, button| mask | button_bit(*button))
    }
}

pub async fn taps(page: &Page, keys: &[String]) -> Result<(), DisplayError> {
    let mut events = Vec::new();
    for key in keys {
        let keysym = match chord(key)?.as_slice() {
            [keysym] => *keysym,
            _ => {
                return Err(DisplayError::InvalidAction(format!(
                    "{key} is not a single key"
                )));
            }
        };
        events.push(key_event(keysym).ok_or_else(|| DisplayError::UnknownKey(key.clone()))?);
    }
    let sent = events.iter().flat_map(|event| {
        [
            page.key(true, event, 0, CONTROL | ALT | META),
            page.key(false, event, 0, CONTROL | ALT | META),
        ]
    });
    futures_util::future::try_join_all(sent).await.map(drop)
}

async fn press(
    page: &Page,
    pointer: &Pointer,
    click: Click,
    button: PointerButton,
    count: u32,
) -> Result<(), DisplayError> {
    let modifiers = modifier_mask(click.modifiers.as_deref())?;
    if let Some(at) = click.at {
        move_to(page, pointer, at, 0, modifiers).await?;
    }
    let at = pointer.get();
    let mut sent = Vec::new();
    for clicks in 1..=count {
        sent.push(page.mouse(
            "mousePressed",
            at,
            Some(button),
            button_bit(button),
            clicks,
            modifiers,
        ));
        sent.push(page.mouse("mouseReleased", at, Some(button), 0, clicks, modifiers));
    }
    futures_util::future::try_join_all(sent).await.map(drop)
}

async fn drag(
    page: &Page,
    pointer: &Pointer,
    start: Point,
    end: Point,
    modifiers: u32,
) -> Result<(), DisplayError> {
    let left = button_bit(PointerButton::Left);
    move_to(page, pointer, start, 0, modifiers).await?;
    page.mouse(
        "mousePressed",
        start,
        Some(PointerButton::Left),
        left,
        1,
        modifiers,
    )
    .await?;
    for step in 1..=DRAG_STEPS {
        let at = Point {
            x: between(start.x, end.x, step),
            y: between(start.y, end.y, step),
        };
        move_to(page, pointer, at, left, modifiers).await?;
    }
    page.mouse(
        "mouseReleased",
        end,
        Some(PointerButton::Left),
        0,
        1,
        modifiers,
    )
    .await
}

fn between(from: u16, to: u16, step: u16) -> u16 {
    let from = i32::from(from);
    let travelled = (i32::from(to) - from) * i32::from(step) / i32::from(DRAG_STEPS);
    u16::try_from(from + travelled).unwrap_or(to)
}

async fn move_to(
    page: &Page,
    pointer: &Pointer,
    at: Point,
    buttons: u32,
    modifiers: u32,
) -> Result<(), DisplayError> {
    page.mouse(
        "mouseMoved",
        at,
        held_button(buttons),
        buttons,
        0,
        modifiers,
    )
    .await?;
    pointer.set(at);
    Ok(())
}

async fn wheel(
    page: &Page,
    at: Point,
    direction: ScrollDirection,
    modifiers: u32,
) -> Result<(), DisplayError> {
    let (delta_x, delta_y) = match direction {
        ScrollDirection::Up => (0.0, -SCROLL_STEP),
        ScrollDirection::Down => (0.0, SCROLL_STEP),
        ScrollDirection::Left => (-SCROLL_STEP, 0.0),
        ScrollDirection::Right => (SCROLL_STEP, 0.0),
    };
    page.send(
        "Input.dispatchMouseEvent",
        json!({
            "type": "mouseWheel",
            "x": at.x,
            "y": at.y,
            "deltaX": delta_x,
            "deltaY": delta_y,
            "modifiers": modifiers,
        }),
    )
    .await
}

async fn type_text(page: &Page, text: &str) -> Result<(), DisplayError> {
    let mut run = String::new();
    let mut chars = text.chars().peekable();
    while let Some(character) = chars.next() {
        let special = match character {
            '\t' => key::Tab,
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                key::Return
            }
            '\n' => key::Return,
            other => {
                run.push(other);
                continue;
            }
        };
        insert(page, &mut run).await?;
        let chord = [Keysym::new(special)];
        press_chord(page, &chord).await?;
        release_chord(page, &chord).await?;
    }
    insert(page, &mut run).await
}

#[cfg(target_os = "macos")]
async fn insert_text(page: &Page, text: &str) -> Result<(), DisplayError> {
    if text.is_empty() {
        return Ok(());
    }
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    page.send("Input.insertText", json!({ "text": normalized }))
        .await
}

async fn insert(page: &Page, run: &mut String) -> Result<(), DisplayError> {
    if run.is_empty() {
        return Ok(());
    }
    page.send("Input.insertText", json!({ "text": run }))
        .await?;
    run.clear();
    Ok(())
}

fn chord(combo: &str) -> Result<Vec<Keysym>, DisplayError> {
    let keysyms = parse_combo(combo)?;
    for keysym in &keysyms {
        if key_event(*keysym).is_none() {
            return Err(DisplayError::UnknownKey(combo.to_owned()));
        }
    }
    Ok(keysyms)
}

fn modifier_mask(combo: Option<&str>) -> Result<u32, DisplayError> {
    let Some(combo) = combo else { return Ok(0) };
    Ok(chord(combo)?
        .into_iter()
        .filter_map(key_event)
        .fold(0, |mask, event| mask | event.modifier))
}

async fn press_chord(page: &Page, chord: &[Keysym]) -> Result<(), DisplayError> {
    let mut modifiers = 0;
    for event in chord.iter().filter_map(|keysym| key_event(*keysym)) {
        modifiers |= event.modifier;
        page.key(
            true,
            &shift(event, modifiers),
            modifiers,
            CONTROL | ALT | META,
        )
        .await?;
    }
    Ok(())
}

async fn release_chord(page: &Page, chord: &[Keysym]) -> Result<(), DisplayError> {
    let events: Vec<KeyEvent> = chord
        .iter()
        .filter_map(|keysym| key_event(*keysym))
        .collect();
    let mut modifiers = events.iter().fold(0, |mask, event| mask | event.modifier);
    for event in events.into_iter().rev() {
        let event = shift(event, modifiers);
        modifiers &= !event.modifier;
        page.key(false, &event, modifiers, CONTROL | ALT | META)
            .await?;
    }
    Ok(())
}

fn shift(event: KeyEvent, modifiers: u32) -> KeyEvent {
    let shifted = (modifiers & SHIFT != 0)
        .then(|| event.text.as_deref().and_then(shifted))
        .flatten();
    match shifted {
        Some(character) => KeyEvent {
            key: character.clone(),
            text: Some(character),
            ..event
        },
        None => event,
    }
}

fn button_name(button: PointerButton) -> &'static str {
    match button {
        PointerButton::Left => "left",
        PointerButton::Middle => "middle",
        PointerButton::Right => "right",
    }
}

fn held_button(buttons: u32) -> Option<PointerButton> {
    [
        PointerButton::Left,
        PointerButton::Right,
        PointerButton::Middle,
    ]
    .into_iter()
    .find(|button| buttons & button_bit(*button) != 0)
}

fn shifted(text: &str) -> Option<String> {
    let mut characters = text.chars();
    let (Some(character), None) = (characters.next(), characters.next()) else {
        return None;
    };
    if character.is_ascii_lowercase() {
        return Some(character.to_ascii_uppercase().to_string());
    }
    let index = UNSHIFTED.find(character)?;
    SHIFTED[index..].chars().next().map(String::from)
}

fn editing_command(event: &KeyEvent, modifiers: u32) -> Option<&'static str> {
    if modifiers & (CONTROL | META) == 0 || modifiers & ALT != 0 {
        return None;
    }
    let undo = if modifiers & SHIFT != 0 {
        "redo"
    } else {
        "undo"
    };
    match event.code.as_str() {
        "KeyA" => Some("selectAll"),
        "KeyC" => Some("copy"),
        "KeyV" => Some("paste"),
        "KeyX" => Some("cut"),
        "KeyZ" => Some(undo),
        "KeyY" => Some("redo"),
        _ => None,
    }
}

fn ascii_symbol_code(character: char) -> Option<(&'static str, u32)> {
    Some(match character {
        '!' => ("Digit1", 49),
        '@' => ("Digit2", 50),
        '#' => ("Digit3", 51),
        '$' => ("Digit4", 52),
        '%' => ("Digit5", 53),
        '^' => ("Digit6", 54),
        '&' => ("Digit7", 55),
        '*' => ("Digit8", 56),
        '(' => ("Digit9", 57),
        ')' => ("Digit0", 48),
        '-' | '_' => ("Minus", 189),
        '=' | '+' => ("Equal", 187),
        '[' | '{' => ("BracketLeft", 219),
        ']' | '}' => ("BracketRight", 221),
        '\\' | '|' => ("Backslash", 220),
        ';' | ':' => ("Semicolon", 186),
        '\'' | '"' => ("Quote", 222),
        '`' | '~' => ("Backquote", 192),
        ',' | '<' => ("Comma", 188),
        '.' | '>' => ("Period", 190),
        '/' | '?' => ("Slash", 191),
        _ => return None,
    })
}

fn button_bit(button: PointerButton) -> u32 {
    match button {
        PointerButton::Left => 1,
        PointerButton::Right => 2,
        PointerButton::Middle => 4,
    }
}

fn key_event(keysym: Keysym) -> Option<KeyEvent> {
    if let Some(named) = named_key(keysym) {
        return Some(named);
    }
    let character = keysym.key_char()?;
    let upper = character.to_ascii_uppercase();
    let (code, virtual_code) = if upper.is_ascii_uppercase() {
        (format!("Key{upper}"), u32::from(upper))
    } else if character.is_ascii_digit() {
        (format!("Digit{character}"), u32::from(character))
    } else if let Some((code, virtual_code)) = ascii_symbol_code(character) {
        (code.to_owned(), virtual_code)
    } else {
        (String::new(), 0)
    };
    Some(KeyEvent {
        key: character.to_string(),
        code,
        virtual_code,
        text: Some(character.to_string()),
        modifier: 0,
    })
}

fn named_key(keysym: Keysym) -> Option<KeyEvent> {
    let (key_name, code, virtual_code, text, modifier) = match keysym.raw() {
        key::Return | key::KP_Enter => ("Enter", "Enter", 13, Some("\r"), 0),
        key::Tab => ("Tab", "Tab", 9, None, 0),
        key::BackSpace => ("Backspace", "Backspace", 8, None, 0),
        key::Escape => ("Escape", "Escape", 27, None, 0),
        key::Delete => ("Delete", "Delete", 46, None, 0),
        key::Insert => ("Insert", "Insert", 45, None, 0),
        key::Home => ("Home", "Home", 36, None, 0),
        key::End => ("End", "End", 35, None, 0),
        key::Page_Up => ("PageUp", "PageUp", 33, None, 0),
        key::Page_Down => ("PageDown", "PageDown", 34, None, 0),
        key::Left => ("ArrowLeft", "ArrowLeft", 37, None, 0),
        key::Up => ("ArrowUp", "ArrowUp", 38, None, 0),
        key::Right => ("ArrowRight", "ArrowRight", 39, None, 0),
        key::Down => ("ArrowDown", "ArrowDown", 40, None, 0),
        key::space => (" ", "Space", 32, Some(" "), 0),
        key::Shift_L => ("Shift", "ShiftLeft", 16, None, SHIFT),
        key::Shift_R => ("Shift", "ShiftRight", 16, None, SHIFT),
        key::Control_L => ("Control", "ControlLeft", 17, None, CONTROL),
        key::Control_R => ("Control", "ControlRight", 17, None, CONTROL),
        key::Alt_L => ("Alt", "AltLeft", 18, None, ALT),
        key::Alt_R => ("Alt", "AltRight", 18, None, ALT),
        key::Super_L | key::Meta_L => ("Meta", "MetaLeft", 91, None, META),
        key::Super_R | key::Meta_R => ("Meta", "MetaRight", 92, None, META),
        raw @ key::F1..=key::F12 => {
            let number = raw - key::F1 + 1;
            return Some(KeyEvent {
                key: format!("F{number}"),
                code: format!("F{number}"),
                virtual_code: 111 + number,
                text: None,
                modifier: 0,
            });
        }
        _ => return None,
    };
    Some(KeyEvent {
        key: key_name.to_owned(),
        code: code.to_owned(),
        virtual_code,
        text: text.map(str::to_owned),
        modifier,
    })
}
