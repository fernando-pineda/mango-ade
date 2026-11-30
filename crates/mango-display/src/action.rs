use crate::family::{Action, DisplayError, Point};

pub const MAX_SIZE: (u16, u16) = (2560, 1600);
pub const START_SIZE: (u16, u16) = (1280, 800);
const MIN_SIZE: (u16, u16) = (320, 200);
const MAX_REPEAT: u8 = 100;
const MAX_DURATION_MS: u32 = 300_000;

pub fn is_input(action: &Action) -> bool {
    !matches!(
        action,
        Action::Screenshot | Action::CursorPosition | Action::Wait { .. }
    )
}

pub fn inside(point: &Point, width: u16, height: u16) -> Result<(), DisplayError> {
    if point.x < width && point.y < height {
        Ok(())
    } else {
        Err(DisplayError::InvalidAction(format!(
            "coordinate ({}, {}) is outside the {width}x{height} display",
            point.x, point.y
        )))
    }
}

pub fn validate(action: &Action, width: u16, height: u16) -> Result<(), DisplayError> {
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

pub fn fit(width: u16, height: u16) -> (u16, u16) {
    let scale = [
        1.0,
        f64::from(MAX_SIZE.0) / f64::from(width.max(1)),
        f64::from(MAX_SIZE.1) / f64::from(height.max(1)),
    ]
    .into_iter()
    .fold(f64::INFINITY, f64::min);
    let side = |size: u16, min: u16| {
        let scaled = (f64::from(size) * scale).floor() as u16;
        scaled.max(min) & !1
    };
    (side(width, MIN_SIZE.0), side(height, MIN_SIZE.1))
}
