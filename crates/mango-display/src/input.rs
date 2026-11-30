use std::thread;
use std::time::Duration;

use xkeysym::{Keysym, key};

use crate::family::{
    Action, ActionOutput, Click, DisplayError, OwnerInput, Point, PointerButton, Screenshot,
    ScrollDirection,
};
use crate::keys::parse_combo;
use crate::x11::{KeyStroke, Screen, SharedScreen, on_screen};

const MAX_REPEAT: u8 = 100;
const MAX_DURATION_MS: u32 = 300_000;
const TYPING_DELAY: Duration = Duration::from_millis(12);
const CLICK_GAP: Duration = Duration::from_millis(10);
const DRAG_STEPS: i32 = 10;
const LEFT: u8 = 1;
const MIDDLE: u8 = 2;
const RIGHT: u8 = 3;

enum Next {
    Done(ActionOutput),
    Sleep(Duration),
    Release(Held, Duration),
}

pub async fn perform(screen: &SharedScreen, action: Action) -> Result<ActionOutput, DisplayError> {
    let next = on_screen(screen, move |screen| {
        validate(&action, screen.width(), screen.height())?;
        perform_now(screen, action)
    })
    .await?;
    match next {
        Next::Done(output) => Ok(output),
        Next::Sleep(duration) => {
            tokio::time::sleep(duration).await;
            Ok(ActionOutput::Done)
        }
        Next::Release(held, duration) => {
            tokio::time::sleep(duration).await;
            on_screen(screen, move |screen| release_chord(screen, &held)).await?;
            Ok(ActionOutput::Done)
        }
    }
}

pub fn is_input(action: &Action) -> bool {
    !matches!(
        action,
        Action::Screenshot | Action::CursorPosition | Action::Wait { .. }
    )
}

#[derive(Clone, Default)]
pub struct Pressed {
    keys: Vec<(u32, KeyStroke)>,
    buttons: Vec<u8>,
}

pub async fn owner(
    screen: &SharedScreen,
    owner_input: OwnerInput,
    pressed: Pressed,
) -> Result<Pressed, DisplayError> {
    on_screen(screen, move |screen| {
        owner_now(screen, owner_input, pressed)
    })
    .await
}

pub async fn release_all(screen: &SharedScreen, pressed: Pressed) -> Result<(), DisplayError> {
    on_screen(screen, move |screen| {
        for (_, stroke) in pressed.keys.iter().rev() {
            screen.key(stroke.keycode, false)?;
        }
        for button in pressed.buttons {
            screen.button(button, false)?;
        }
        Ok(())
    })
    .await
}

fn owner_now(
    screen: &Screen,
    owner_input: OwnerInput,
    mut pressed: Pressed,
) -> Result<Pressed, DisplayError> {
    match owner_input {
        OwnerInput::PointerMove(point) => {
            inside(&point, screen.width(), screen.height())?;
            screen.move_to(point)?;
        }
        OwnerInput::Button {
            button,
            pressed: down,
        } => {
            let button = pointer_button(button);
            let is_held = pressed.buttons.contains(&button);
            if down && !is_held {
                screen.button(button, true)?;
                pressed.buttons.push(button);
            } else if !down && is_held {
                screen.button(button, false)?;
                pressed.buttons.retain(|held| *held != button);
            }
        }
        OwnerInput::Scroll(direction) => press_button(screen, scroll_button(direction))?,
        OwnerInput::Key {
            keysym,
            pressed: down,
        } => {
            let held = pressed.keys.iter().position(|(sym, _)| *sym == keysym);
            match (down, held) {
                (true, Some(index)) => {
                    press_at_level(screen, keysym, pressed.keys[index].1, &pressed)?;
                }
                (true, None) => {
                    let stroke = owner_stroke(screen, keysym)?;
                    press_at_level(screen, keysym, stroke, &pressed)?;
                    pressed.keys.push((keysym, stroke));
                }
                (false, Some(index)) => {
                    let (_, stroke) = pressed.keys.remove(index);
                    screen.key(stroke.keycode, false)?;
                }
                (false, None) => {}
            }
        }
    }
    Ok(pressed)
}

fn owner_stroke(screen: &Screen, keysym: u32) -> Result<KeyStroke, DisplayError> {
    let keysym = Keysym::new(keysym);
    let unknown = || DisplayError::UnknownKey(format!("{keysym:?}"));
    if keysym == Keysym::NoSymbol {
        return Err(unknown());
    }
    screen.stroke_or_bind(keysym)?.ok_or_else(unknown)
}

fn press_at_level(
    screen: &Screen,
    keysym: u32,
    stroke: KeyStroke,
    pressed: &Pressed,
) -> Result<(), DisplayError> {
    let held_shifts: Vec<u8> = pressed
        .keys
        .iter()
        .filter(|(held, _)| [key::Shift_L, key::Shift_R].contains(held))
        .map(|(_, held)| held.keycode)
        .collect();
    let is_printable = Keysym::new(keysym)
        .key_char()
        .is_some_and(|character| !character.is_control());
    if stroke.shifted && held_shifts.is_empty() {
        let shift = shift_keycode(screen)?;
        screen.key(shift, true)?;
        screen.key(stroke.keycode, true)?;
        return screen.key(shift, false);
    }
    if !stroke.shifted
        && is_printable
        && !held_shifts.is_empty()
        && screen.is_shift_sensitive(stroke.keycode)
    {
        for shift in &held_shifts {
            screen.key(*shift, false)?;
        }
        screen.key(stroke.keycode, true)?;
        for shift in &held_shifts {
            screen.key(*shift, true)?;
        }
        return Ok(());
    }
    screen.key(stroke.keycode, true)
}

fn pointer_button(button: PointerButton) -> u8 {
    match button {
        PointerButton::Left => LEFT,
        PointerButton::Middle => MIDDLE,
        PointerButton::Right => RIGHT,
    }
}

fn inside(point: &Point, width: u16, height: u16) -> Result<(), DisplayError> {
    if point.x < width && point.y < height {
        Ok(())
    } else {
        Err(DisplayError::InvalidAction(format!(
            "coordinate ({}, {}) is outside the {width}x{height} display",
            point.x, point.y
        )))
    }
}

fn validate(action: &Action, width: u16, height: u16) -> Result<(), DisplayError> {
    let inside = |point: &Point| inside(point, width, height);
    match action {
        Action::LeftClick(click)
        | Action::RightClick(click)
        | Action::MiddleClick(click)
        | Action::DoubleClick(click)
        | Action::TripleClick(click) => click.at.as_ref().map_or(Ok(()), inside),
        Action::LeftClickDrag { start, end, .. } => inside(start).and_then(|()| inside(end)),
        Action::MouseMove(point) => inside(point),
        Action::Scroll { amount, at, .. } => {
            if !(1..=MAX_REPEAT).contains(amount) {
                return Err(DisplayError::InvalidAction(format!(
                    "scroll amount must be 1 to {MAX_REPEAT}"
                )));
            }
            at.as_ref().map_or(Ok(()), inside)
        }
        Action::Key { repeat, .. } if !(1..=MAX_REPEAT).contains(repeat) => Err(
            DisplayError::InvalidAction(format!("repeat must be 1 to {MAX_REPEAT}")),
        ),
        Action::HoldKey { duration_ms, .. } | Action::Wait { duration_ms }
            if *duration_ms > MAX_DURATION_MS =>
        {
            Err(DisplayError::InvalidAction(format!(
                "duration must be at most {MAX_DURATION_MS} ms"
            )))
        }
        _ => Ok(()),
    }
}

fn perform_now(screen: &Screen, action: Action) -> Result<Next, DisplayError> {
    match action {
        Action::Screenshot => Ok(Next::Done(ActionOutput::Screenshot(Screenshot {
            width: screen.width(),
            height: screen.height(),
            png: screen.screenshot()?,
        }))),
        Action::CursorPosition => Ok(Next::Done(ActionOutput::CursorPosition(screen.pointer()?))),
        Action::LeftClick(click) => self::click(screen, &click, LEFT, 1),
        Action::RightClick(click) => self::click(screen, &click, RIGHT, 1),
        Action::MiddleClick(click) => self::click(screen, &click, MIDDLE, 1),
        Action::DoubleClick(click) => self::click(screen, &click, LEFT, 2),
        Action::TripleClick(click) => self::click(screen, &click, LEFT, 3),
        Action::LeftClickDrag {
            start,
            end,
            modifiers,
        } => with_modifiers(screen, modifiers.as_deref(), || drag(screen, start, end)),
        Action::MouseMove(point) => done(screen.move_to(point)),
        Action::LeftMouseDown => done(screen.button(LEFT, true)),
        Action::LeftMouseUp => done(screen.button(LEFT, false)),
        Action::Scroll {
            direction,
            amount,
            at,
            modifiers,
        } => with_modifiers(screen, modifiers.as_deref(), || {
            if let Some(point) = at {
                screen.move_to(point)?;
            }
            for _ in 0..amount {
                press_button(screen, scroll_button(direction))?;
            }
            Ok(())
        }),
        Action::Type(text) => done(type_text(screen, &text)),
        Action::Key { combo, repeat } => {
            let keysyms = parse_combo(&combo)?;
            for _ in 0..repeat {
                let held = press_chord(screen, &keysyms)?;
                release_chord(screen, &held)?;
                thread::sleep(TYPING_DELAY);
            }
            done(Ok(()))
        }
        Action::HoldKey { combo, duration_ms } => Ok(Next::Release(
            press_chord(screen, &parse_combo(&combo)?)?,
            Duration::from_millis(duration_ms.into()),
        )),
        Action::Wait { duration_ms } => Ok(Next::Sleep(Duration::from_millis(duration_ms.into()))),
    }
}

fn done(result: Result<(), DisplayError>) -> Result<Next, DisplayError> {
    result.map(|()| Next::Done(ActionOutput::Done))
}

fn click(screen: &Screen, click: &Click, button: u8, count: u8) -> Result<Next, DisplayError> {
    with_modifiers(screen, click.modifiers.as_deref(), || {
        if let Some(point) = click.at {
            screen.move_to(point)?;
        }
        for index in 0..count {
            if index > 0 {
                thread::sleep(CLICK_GAP);
            }
            press_button(screen, button)?;
        }
        Ok(())
    })
}

fn with_modifiers(
    screen: &Screen,
    modifiers: Option<&str>,
    run: impl FnOnce() -> Result<(), DisplayError>,
) -> Result<Next, DisplayError> {
    let keysyms = modifiers.map(parse_combo).transpose()?.unwrap_or_default();
    let held = press_chord(screen, &keysyms)?;
    let result = run();
    release_chord(screen, &held)?;
    done(result)
}

fn press_button(screen: &Screen, button: u8) -> Result<(), DisplayError> {
    screen.button(button, true)?;
    screen.button(button, false)
}

fn scroll_button(direction: ScrollDirection) -> u8 {
    match direction {
        ScrollDirection::Up => 4,
        ScrollDirection::Down => 5,
        ScrollDirection::Left => 6,
        ScrollDirection::Right => 7,
    }
}

fn drag(screen: &Screen, start: Point, end: Point) -> Result<(), DisplayError> {
    screen.move_to(start)?;
    screen.button(LEFT, true)?;
    for step in 1..=DRAG_STEPS {
        screen.move_to(Point {
            x: along(start.x, end.x, step)?,
            y: along(start.y, end.y, step)?,
        })?;
        thread::sleep(CLICK_GAP);
    }
    screen.button(LEFT, false)
}

fn along(from: u16, to: u16, step: i32) -> Result<u16, DisplayError> {
    let from = i32::from(from);
    let point = from + (i32::from(to) - from) * step / DRAG_STEPS;
    u16::try_from(point).map_err(|error| DisplayError::InvalidAction(format!("drag step: {error}")))
}

struct Held {
    keycodes: Vec<u8>,
}

fn press_chord(screen: &Screen, keysyms: &[Keysym]) -> Result<Held, DisplayError> {
    let mut strokes = Vec::with_capacity(keysyms.len());
    for keysym in keysyms {
        let stroke = screen
            .stroke_or_bind(*keysym)?
            .ok_or_else(|| DisplayError::UnknownKey(format!("{keysym:?}")))?;
        strokes.push(stroke);
    }
    let shift = strokes
        .iter()
        .any(|stroke| stroke.shifted)
        .then(|| shift_keycode(screen))
        .transpose()?;
    let mut held = Held {
        keycodes: Vec::new(),
    };
    let mut press = || {
        for stroke in &strokes {
            let keycodes = match (stroke.shifted, shift) {
                (true, Some(shift)) => vec![shift, stroke.keycode],
                _ => vec![stroke.keycode],
            };
            for keycode in keycodes {
                screen.key(keycode, true)?;
                held.keycodes.push(keycode);
            }
        }
        Ok(())
    };
    match press() {
        Ok(()) => Ok(held),
        Err(error) => {
            release_chord(screen, &held)?;
            Err(error)
        }
    }
}

fn release_chord(screen: &Screen, held: &Held) -> Result<(), DisplayError> {
    for keycode in held.keycodes.iter().rev() {
        screen.key(*keycode, false)?;
    }
    Ok(())
}

fn type_text(screen: &Screen, text: &str) -> Result<(), DisplayError> {
    for character in text.chars() {
        let keysym = match character {
            '\n' => Keysym::new(key::Return),
            other => Keysym::from_char(other),
        };
        if keysym == Keysym::NoSymbol {
            return Err(DisplayError::UnmappableText);
        }
        let stroke = screen
            .stroke_or_bind(keysym)?
            .ok_or(DisplayError::UnmappableText)?;
        let shift = stroke.shifted.then(|| shift_keycode(screen)).transpose()?;
        if let Some(shift) = shift {
            screen.key(shift, true)?;
        }
        screen.key(stroke.keycode, true)?;
        screen.key(stroke.keycode, false)?;
        if let Some(shift) = shift {
            screen.key(shift, false)?;
        }
        thread::sleep(TYPING_DELAY);
    }
    Ok(())
}

fn shift_keycode(screen: &Screen) -> Result<u8, DisplayError> {
    screen
        .stroke(Keysym::new(key::Shift_L))
        .map(|stroke| stroke.keycode)
        .ok_or_else(|| DisplayError::UnknownKey("Shift_L".to_owned()))
}
