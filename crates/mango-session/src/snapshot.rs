use alacritty_terminal::grid::{Dimensions, Grid};
use alacritty_terminal::index::{Column, Line};
use alacritty_terminal::term::cell::{Cell, Flags};
use alacritty_terminal::term::{Config, Term, TermMode};
use alacritty_terminal::vte::ansi::{Color, CursorShape, NamedColor};

const STYLE_FLAGS: Flags = Flags::BOLD
    .union(Flags::DIM)
    .union(Flags::ITALIC)
    .union(Flags::ALL_UNDERLINES)
    .union(Flags::INVERSE)
    .union(Flags::HIDDEN)
    .union(Flags::STRIKEOUT);

const SET_MODES: [(TermMode, &str); 12] = [
    (TermMode::APP_CURSOR, "\x1b[?1h"),
    (TermMode::APP_KEYPAD, "\x1b="),
    (TermMode::BRACKETED_PASTE, "\x1b[?2004h"),
    (TermMode::MOUSE_REPORT_CLICK, "\x1b[?1000h"),
    (TermMode::MOUSE_DRAG, "\x1b[?1002h"),
    (TermMode::MOUSE_MOTION, "\x1b[?1003h"),
    (TermMode::UTF8_MOUSE, "\x1b[?1005h"),
    (TermMode::SGR_MOUSE, "\x1b[?1006h"),
    (TermMode::FOCUS_IN_OUT, "\x1b[?1004h"),
    (TermMode::INSERT, "\x1b[4h"),
    (TermMode::LINE_FEED_NEW_LINE, "\x1b[20h"),
    (TermMode::ORIGIN, "\x1b[?6h"),
];

#[derive(PartialEq)]
struct Pen {
    fg: Color,
    bg: Color,
    flags: Flags,
    underline: Option<Color>,
}

impl Pen {
    fn of(cell: &Cell) -> Self {
        Self {
            fg: cell.fg,
            bg: cell.bg,
            flags: cell.flags & STYLE_FLAGS,
            underline: cell.underline_color(),
        }
    }

    fn write(&self, out: &mut Vec<u8>) {
        out.extend_from_slice(b"\x1b[0");
        for (flag, code) in [
            (Flags::BOLD, "1"),
            (Flags::DIM, "2"),
            (Flags::ITALIC, "3"),
            (Flags::UNDERLINE, "4"),
            (Flags::DOUBLE_UNDERLINE, "4:2"),
            (Flags::UNDERCURL, "4:3"),
            (Flags::DOTTED_UNDERLINE, "4:4"),
            (Flags::DASHED_UNDERLINE, "4:5"),
            (Flags::INVERSE, "7"),
            (Flags::HIDDEN, "8"),
            (Flags::STRIKEOUT, "9"),
        ] {
            if self.flags.contains(flag) {
                write_parts(out, &[";", code]);
            }
        }
        write_color(out, self.fg, 30, 90, "38");
        write_color(out, self.bg, 40, 100, "48");
        if let Some(underline) = self.underline {
            write_extended_color(out, underline, "58");
        }
        out.push(b'm');
    }
}

fn write_parts(out: &mut Vec<u8>, parts: &[&str]) {
    for part in parts {
        out.extend_from_slice(part.as_bytes());
    }
}

fn palette_index(color: NamedColor) -> Option<u8> {
    u8::try_from(color as usize)
        .ok()
        .filter(|index| *index < 16)
}

fn write_color(out: &mut Vec<u8>, color: Color, normal: u8, bright: u8, extended: &str) {
    match color {
        Color::Named(named) => {
            if let Some(index) = palette_index(named) {
                let code = if index < 8 {
                    normal + index
                } else {
                    bright + index - 8
                };
                write_parts(out, &[";", &code.to_string()]);
            }
        }
        _ => write_extended_color(out, color, extended),
    }
}

fn write_extended_color(out: &mut Vec<u8>, color: Color, prefix: &str) {
    match color {
        Color::Named(named) => {
            if let Some(index) = palette_index(named) {
                write_parts(out, &[";", prefix, ";5;", &index.to_string()]);
            }
        }
        Color::Indexed(index) => write_parts(out, &[";", prefix, ";5;", &index.to_string()]),
        Color::Spec(rgb) => {
            let rgb = format!("{};{};{}", rgb.r, rgb.g, rgb.b);
            write_parts(out, &[";", prefix, ";2;", &rgb]);
        }
    }
}

fn move_to(out: &mut Vec<u8>, line: Line, column: Column) {
    let position = format!("\x1b[{};{}H", line.0 + 1, column.0 + 1);
    out.extend_from_slice(position.as_bytes());
}

struct Painter {
    out: Vec<u8>,
    pen: Option<Pen>,
}

impl Painter {
    fn cell(&mut self, cell: &Cell) {
        let pen = Pen::of(cell);
        if self.pen.as_ref() != Some(&pen) {
            pen.write(&mut self.out);
            self.pen = Some(pen);
        }
        let c = if cell.c == '\t' { ' ' } else { cell.c };
        let mut encoded = [0; 4];
        self.out
            .extend_from_slice(c.encode_utf8(&mut encoded).as_bytes());
        for &mark in cell.zerowidth().unwrap_or_default() {
            self.out
                .extend_from_slice(mark.encode_utf8(&mut encoded).as_bytes());
        }
    }

    fn grid(&mut self, grid: &Grid<Cell>) {
        let last = grid.last_column();
        let mut continues_previous = false;
        for row in 0..grid.screen_lines() {
            let line = Line(row as i32);
            let cells = &grid[line];
            let wraps =
                cells[last].flags.contains(Flags::WRAPLINE) && row + 1 < grid.screen_lines();
            if !continues_previous {
                move_to(&mut self.out, line, Column(0));
            }
            let end = if wraps {
                last.0 + 1
            } else {
                (0..=last.0)
                    .rev()
                    .find(|&column| !is_blank(&cells[Column(column)]))
                    .map_or(0, |column| column + 1)
            };
            for column in 0..end {
                let cell = &cells[Column(column)];
                if !cell
                    .flags
                    .intersects(Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER)
                {
                    self.cell(cell);
                }
            }
            continues_previous = wraps;
        }
    }

    fn cursor(&mut self, grid: &Grid<Cell>) {
        let cursor = &grid.cursor;
        if !cursor.input_needs_wrap {
            move_to(&mut self.out, cursor.point.line, cursor.point.column);
            return;
        }
        let mut column = cursor.point.column;
        if grid[cursor.point.line][column]
            .flags
            .contains(Flags::WIDE_CHAR_SPACER)
        {
            column -= 1;
        }
        move_to(&mut self.out, cursor.point.line, column);
        self.cell(&grid[cursor.point.line][column]);
    }

    fn reset_pen(&mut self) {
        self.out.extend_from_slice(b"\x1b[0m");
        self.pen = None;
    }
}

fn is_blank(cell: &Cell) -> bool {
    cell.c == ' '
        && cell.bg == Color::Named(NamedColor::Background)
        && !cell
            .flags
            .intersects(Flags::INVERSE | Flags::ALL_UNDERLINES | Flags::STRIKEOUT)
        && cell.zerowidth().is_none_or(<[char]>::is_empty)
}

pub(crate) fn render<T>(term: &mut Term<T>) -> Vec<u8> {
    let mut painter = Painter {
        out: b"\x1bc".to_vec(),
        pen: None,
    };
    if term.mode().contains(TermMode::ALT_SCREEN) {
        let alternate = term.grid().clone();
        term.swap_alt();
        painter.grid(term.grid());
        painter.reset_pen();
        let primary_cursor = term.grid().cursor.point;
        move_to(&mut painter.out, primary_cursor.line, primary_cursor.column);
        term.swap_alt();
        *term.grid_mut() = alternate;
        painter.out.extend_from_slice(b"\x1b[?1049h");
    }
    painter.grid(term.grid());
    painter.reset_pen();
    write_modes(&mut painter.out, term);
    painter.cursor(term.grid());
    Pen::of(&term.grid().cursor.template).write(&mut painter.out);
    painter.out
}

fn write_modes<T>(out: &mut Vec<u8>, term: &Term<T>) {
    let mode = *term.mode();
    for (flag, sequence) in SET_MODES {
        if mode.contains(flag) {
            out.extend_from_slice(sequence.as_bytes());
        }
    }
    if !mode.contains(TermMode::LINE_WRAP) {
        out.extend_from_slice(b"\x1b[?7l");
    }
    if !mode.contains(TermMode::SHOW_CURSOR) {
        out.extend_from_slice(b"\x1b[?25l");
    }
    let style = term.cursor_style();
    if style != Config::default().default_cursor_style {
        let shape = match style.shape {
            CursorShape::Block | CursorShape::HollowBlock | CursorShape::Hidden => 1,
            CursorShape::Underline => 3,
            CursorShape::Beam => 5,
        };
        let code = if style.blinking { shape } else { shape + 1 };
        out.extend_from_slice(format!("\x1b[{code} q").as_bytes());
    }
}
