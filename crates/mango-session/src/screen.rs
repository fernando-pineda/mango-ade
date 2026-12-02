use std::sync::{Arc, Mutex, PoisonError};

use alacritty_terminal::event::{Event, EventListener};
use alacritty_terminal::grid::Dimensions;
use alacritty_terminal::index::{Column, Line, Point};
use alacritty_terminal::term::cell::Flags;
use alacritty_terminal::term::{Config, Term, TermMode};
use alacritty_terminal::vte::ansi::Processor;
use mango_protocol::session::Snapshot;

use crate::sequence::Unfinished;
use crate::snapshot::render;

const HISTORY_LINES: usize = 1000;

#[derive(Clone, Default)]
pub(crate) struct Replies(Arc<Mutex<Vec<u8>>>);

impl Replies {
    fn take(&self) -> Vec<u8> {
        std::mem::take(&mut *self.0.lock().unwrap_or_else(PoisonError::into_inner))
    }
}

impl EventListener for Replies {
    fn send_event(&self, event: Event) {
        if let Event::PtyWrite(text) = event {
            self.0
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .extend_from_slice(text.as_bytes());
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) struct Size {
    pub cols: u16,
    pub rows: u16,
}

impl Dimensions for Size {
    fn total_lines(&self) -> usize {
        self.screen_lines()
    }

    fn screen_lines(&self) -> usize {
        self.rows.into()
    }

    fn columns(&self) -> usize {
        self.cols.into()
    }
}

pub(crate) struct Screen {
    term: Term<Replies>,
    parser: Processor,
    replies: Replies,
    unfinished: Unfinished,
    size: Size,
}

impl Screen {
    pub(crate) fn new(size: Size) -> Self {
        let replies = Replies::default();
        let config = Config {
            scrolling_history: HISTORY_LINES,
            ..Config::default()
        };
        Self {
            term: Term::new(config, &size, replies.clone()),
            parser: Processor::new(),
            replies,
            unfinished: Unfinished::default(),
            size,
        }
    }

    pub(crate) fn feed(&mut self, bytes: &[u8], on_osc: impl FnMut(&[u8])) -> Vec<u8> {
        self.parser.advance(&mut self.term, bytes);
        if self.parser.sync_timeout().sync_timeout().is_some() {
            self.parser.stop_sync(&mut self.term);
        }
        self.unfinished.track(bytes, on_osc);
        self.replies.take()
    }

    pub(crate) fn size(&self) -> Size {
        self.size
    }

    pub(crate) fn paste_bytes(&self, text: &str) -> Vec<u8> {
        let text: String = text
            .chars()
            .filter_map(|character| match character {
                '\n' => Some('\r'),
                '\t' => Some('\t'),
                character if character.is_control() => None,
                character => Some(character),
            })
            .collect();
        if self.term.mode().contains(TermMode::BRACKETED_PASTE) {
            format!("\x1b[200~{text}\x1b[201~").into_bytes()
        } else {
            text.into_bytes()
        }
    }

    pub(crate) fn resize(&mut self, size: Size) {
        self.term.resize(Size {
            cols: size.cols,
            rows: size.rows,
        });
        self.size = size;
    }

    pub(crate) fn snapshot(&mut self, offset: u64) -> Snapshot {
        let mut screen = render(&mut self.term);
        screen.extend_from_slice(self.unfinished.bytes());
        Snapshot {
            cols: self.size.cols,
            rows: self.size.rows,
            offset,
            screen,
        }
    }

    pub(crate) fn last_lines(&self, count: u32) -> String {
        let grid = self.term.grid();
        let top = grid.topmost_line();
        let Some(end) = (top.0..=grid.bottommost_line().0)
            .rev()
            .map(Line)
            .find(|&line| !grid[line].is_clear())
        else {
            return String::new();
        };
        if count == 0 {
            return String::new();
        }
        let wraps = |line: Line| {
            grid[line][grid.last_column()]
                .flags
                .contains(Flags::WRAPLINE)
        };
        let mut start = end;
        let mut lines = 1;
        while start > top {
            let above = start - 1;
            if !wraps(above) {
                if lines == count {
                    break;
                }
                lines += 1;
            }
            start = above;
        }
        self.term.bounds_to_string(
            Point::new(start, Column(0)),
            Point::new(end, grid.last_column()),
        )
    }
}

#[cfg(test)]
mod paste_tests {
    use super::*;

    #[test]
    fn a_paste_is_bracketed_only_when_the_program_asked_for_it() {
        let mut screen = Screen::new(Size { cols: 80, rows: 24 });
        assert_eq!(screen.paste_bytes("a\nb\x1b[201~c"), b"a\rb[201~c");
        screen.feed(b"\x1b[?2004h", |_| {});
        assert_eq!(screen.paste_bytes("a\nb"), b"\x1b[200~a\rb\x1b[201~");
    }

    #[test]
    fn osc52_sequences_are_not_answered_by_holder_or_replayed_in_snapshots() {
        let mut screen = Screen::new(Size { cols: 80, rows: 24 });
        assert!(screen.feed(b"\x1b]52;c;SGVsbG8=\x07", |_| {}).is_empty());
        assert!(screen.feed(b"\x1b]52;c;?\x07", |_| {}).is_empty());
        assert!(screen.feed(b"\x1b]52;c;?\x1b\\", |_| {}).is_empty());
        let snapshot = screen.snapshot(0);
        assert!(
            !snapshot.screen.windows(4).any(|w| w == b"]52;"),
            "snapshot must not replay historical OSC 52 sequences"
        );
    }
}
