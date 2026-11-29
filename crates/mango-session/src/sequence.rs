const MAX_UNFINISHED: usize = 64 * 1024;
const ESC: u8 = 0x1b;
const BEL: u8 = 0x07;
const CAN: u8 = 0x18;
const SUB: u8 = 0x1a;

#[derive(Clone, Copy, PartialEq)]
enum State {
    Ground,
    Escape,
    Csi,
    Osc,
    Text,
    TextEscape,
    Utf8(u8),
}

pub(crate) struct Unfinished {
    state: State,
    bytes: Vec<u8>,
}

impl Default for Unfinished {
    fn default() -> Self {
        Self {
            state: State::Ground,
            bytes: Vec::new(),
        }
    }
}

impl Unfinished {
    pub(crate) fn bytes(&self) -> &[u8] {
        &self.bytes
    }

    pub(crate) fn track(&mut self, chunk: &[u8]) {
        for &byte in chunk {
            let executed = matches!(self.state, State::Escape | State::Csi) && is_executed(byte);
            self.state = next(self.state, byte);
            if self.state == State::Ground {
                self.bytes.clear();
            } else if !executed && self.bytes.len() < MAX_UNFINISHED {
                self.bytes.push(byte);
            }
        }
    }
}

fn is_executed(byte: u8) -> bool {
    byte < 0x20 && !matches!(byte, ESC | CAN | SUB)
}

fn next(state: State, byte: u8) -> State {
    match state {
        State::Ground => match byte {
            ESC => State::Escape,
            0xc2..=0xdf => State::Utf8(1),
            0xe0..=0xef => State::Utf8(2),
            0xf0..=0xf4 => State::Utf8(3),
            _ => State::Ground,
        },
        State::Escape => match byte {
            ESC => State::Escape,
            b'[' => State::Csi,
            b']' => State::Osc,
            b'P' | b'X' | b'^' | b'_' => State::Text,
            CAN | SUB => State::Ground,
            byte if byte < 0x30 => State::Escape,
            _ => State::Ground,
        },
        State::Csi => match byte {
            ESC => State::Escape,
            CAN | SUB | 0x40..=0x7e => State::Ground,
            _ => State::Csi,
        },
        State::Osc => match byte {
            ESC => State::TextEscape,
            BEL | CAN | SUB => State::Ground,
            _ => State::Osc,
        },
        State::Text => match byte {
            ESC => State::TextEscape,
            CAN | SUB => State::Ground,
            _ => State::Text,
        },
        State::TextEscape => match byte {
            b'\\' => State::Ground,
            _ => next(State::Escape, byte),
        },
        State::Utf8(left) => match byte {
            0x80..=0xbf if left > 1 => State::Utf8(left - 1),
            0x80..=0xbf => State::Ground,
            _ => next(State::Ground, byte),
        },
    }
}
