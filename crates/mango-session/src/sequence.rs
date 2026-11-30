const MAX_UNFINISHED: usize = 64 * 1024;
const ESC: u8 = 0x1b;
const BEL: u8 = 0x07;
const CAN: u8 = 0x18;
const SUB: u8 = 0x1a;
const OSC: &[u8] = b"\x1b]";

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

    pub(crate) fn track(&mut self, chunk: &[u8], mut on_osc: impl FnMut(&[u8])) {
        for &byte in chunk {
            let executed = matches!(self.state, State::Escape | State::Csi) && is_executed(byte);
            let previous = self.state;
            self.state = next(previous, byte);
            if self.state == State::Ground {
                if ends_osc(previous, byte)
                    && let Some(body) = osc_body(&self.bytes)
                {
                    on_osc(body);
                }
                self.bytes.clear();
            } else if !executed && self.bytes.len() < MAX_UNFINISHED {
                self.bytes.push(byte);
            }
        }
    }
}

fn ends_osc(previous: State, byte: u8) -> bool {
    matches!(
        (previous, byte),
        (State::Osc, BEL) | (State::TextEscape, b'\\')
    )
}

fn osc_body(bytes: &[u8]) -> Option<&[u8]> {
    let start = bytes.windows(OSC.len()).rposition(|window| window == OSC)?;
    let body = &bytes[start + OSC.len()..];
    let body = body.strip_suffix(&[ESC]).unwrap_or(body);
    (!body.contains(&ESC)).then_some(body)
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

#[cfg(test)]
mod tests {
    use super::Unfinished;

    fn completed(chunks: &[&[u8]]) -> Vec<Vec<u8>> {
        let mut unfinished = Unfinished::default();
        let mut bodies = Vec::new();
        for chunk in chunks {
            unfinished.track(chunk, |body| bodies.push(body.to_vec()));
        }
        bodies
    }

    #[test]
    fn bodies_ending_in_bel_or_st_are_reported_also_across_chunks() {
        assert_eq!(
            completed(&[b"a\x1b]0;one\x07b\x1b]7501;st", b"ate=done\x1b", b"\\"]),
            [b"0;one".to_vec(), b"7501;state=done".to_vec()]
        );
    }

    #[test]
    fn cancelled_or_interrupted_sequences_are_not_reported() {
        assert!(
            completed(&[
                b"\x1b]7501;state=working\x18",
                b"\x1b]7501;state=done\x1b[0m"
            ])
            .is_empty()
        );
        assert!(completed(&[b"\x1bP7501;state=done\x1b\\"]).is_empty());
        assert!(completed(&[b"\x1b]7501;state=working:\x1bPjunk\x1b\\"]).is_empty());
    }

    #[test]
    fn an_escape_inside_one_sequence_starts_the_next_one() {
        assert_eq!(
            completed(&[b"\x1b]0;title\x1b]7501;state=working\x07"]),
            [b"7501;state=working".to_vec()]
        );
    }
}
