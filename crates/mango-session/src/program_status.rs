const STATUS: &[u8] = b"7501;";
const PROMPT: &[u8] = b"133;A";
const MAX_SEQUENCE: usize = 4096;
const OSC_FRAMING: usize = 4;
const MAX_KEY: usize = 16;
const VALUE_LIMITS: [(&[u8], usize); 3] = [(b"app", 32), (b"title", 256), (b"msg", 2732)];

pub(crate) const QUERY_REPLY: &[u8] =
    b"\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ProgramState {
    Idle,
    Working,
    Done,
    Blocked,
    Error,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Signal {
    Query,
    Report(Option<ProgramState>),
    Prompt,
}

pub(crate) fn signal(osc: &[u8]) -> Option<Signal> {
    if let Some(rest) = osc.strip_prefix(PROMPT) {
        return (rest.is_empty() || rest.starts_with(b";")).then_some(Signal::Prompt);
    }
    let body = osc.strip_prefix(STATUS)?;
    if body == b"?" {
        return Some(Signal::Query);
    }
    root_report(body).map(Signal::Report)
}

fn root_report(body: &[u8]) -> Option<Option<ProgramState>> {
    if STATUS.len() + body.len() + OSC_FRAMING > MAX_SEQUENCE {
        return None;
    }
    let mut state = None;
    for (key, value) in body.split(|&byte| byte == b':').filter_map(pair) {
        if key == b"id" {
            return None;
        }
        if !is_valid(key, value) {
            continue;
        }
        if exceeds_limit(key, value) {
            return None;
        }
        if key == b"state" {
            state = Some(value);
        }
    }
    match state? {
        b"clear" => Some(None),
        word => program_state(word).map(Some),
    }
}

fn pair(pair: &[u8]) -> Option<(&[u8], &[u8])> {
    let split = pair.iter().position(|&byte| byte == b'=')?;
    Some((pair[..split].trim_ascii(), pair[split + 1..].trim_ascii()))
}

fn is_valid(key: &[u8], value: &[u8]) -> bool {
    !key.is_empty()
        && key.iter().all(u8::is_ascii_lowercase)
        && value.iter().all(|&byte| is_value_byte(byte))
}

fn is_value_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || b"_.,+/=-".contains(&byte)
}

fn exceeds_limit(key: &[u8], value: &[u8]) -> bool {
    key.len() > MAX_KEY
        || VALUE_LIMITS
            .iter()
            .any(|&(limited, max)| key == limited && value.len() > max)
}

fn program_state(word: &[u8]) -> Option<ProgramState> {
    match word {
        b"idle" => Some(ProgramState::Idle),
        b"working" => Some(ProgramState::Working),
        b"done" => Some(ProgramState::Done),
        b"blocked" => Some(ProgramState::Blocked),
        b"error" => Some(ProgramState::Error),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::{ProgramState, Signal, signal};

    fn root(body: &str) -> Option<Signal> {
        signal(format!("7501;{body}").as_bytes())
    }

    #[test]
    fn query_report_clear_and_prompt_are_recognised() {
        assert_eq!(signal(b"7501;?"), Some(Signal::Query));
        assert_eq!(
            root("state=working:app=agent"),
            Some(Signal::Report(Some(ProgramState::Working)))
        );
        assert_eq!(
            root(" state = blocked "),
            Some(Signal::Report(Some(ProgramState::Blocked)))
        );
        assert_eq!(root("state=clear"), Some(Signal::Report(None)));
        assert_eq!(signal(b"133;A"), Some(Signal::Prompt));
        assert_eq!(signal(b"133;A;cl=m"), Some(Signal::Prompt));
        assert_eq!(signal(b"133;AB"), None);
        assert_eq!(signal(b"133;B"), None);
        assert_eq!(signal(b"0;title"), None);
    }

    #[test]
    fn malformed_reports_leave_the_root_unchanged() {
        assert_eq!(root("state=sleeping"), None);
        assert_eq!(root("state=work ing"), None);
        assert_eq!(root("app=x"), None);
        let done = Some(Signal::Report(Some(ProgramState::Done)));
        assert_eq!(root(&format!("state=done:{}=x", "k".repeat(16))), done);
        assert_eq!(root(&format!("state=done:{}=x", "k".repeat(17))), None);
        assert_eq!(root(&format!("state=done:app={}", "a".repeat(32))), done);
        assert_eq!(root(&format!("state=done:app={}", "a".repeat(33))), None);
        let whole_sequence = "\x1b]7501;state=done:x=\x1b\\".len();
        assert_eq!(
            root(&format!(
                "state=done:x={}",
                "a".repeat(4096 - whole_sequence)
            )),
            done
        );
        assert_eq!(
            root(&format!(
                "state=done:x={}",
                "a".repeat(4097 - whole_sequence)
            )),
            None
        );
        assert_eq!(
            root("state=done:Bad=1:msg=a b"),
            Some(Signal::Report(Some(ProgramState::Done)))
        );
    }

    #[test]
    fn reports_for_child_records_never_touch_the_root() {
        assert_eq!(root("state=working:id=task.1"), None);
        assert_eq!(root("state=clear:id=task.1"), None);
        assert_eq!(root("state=clear:id=task 1"), None);
        assert_eq!(root("state=working:id=a!b"), None);
    }

    #[test]
    fn the_last_duplicate_key_wins() {
        assert_eq!(
            root("state=working:state=done"),
            Some(Signal::Report(Some(ProgramState::Done)))
        );
    }
}
