use mango_protocol::bots::BotId;
use mango_protocol::session::{SessionId, SessionKey};

pub const BOT_TOOLS_ONLY: &str = "a bot may use only its own tools";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Caller {
    Owner,
    Session(SessionId),
    Bot(BotId),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Evidence {
    Session(SessionId),
    Bot(BotId),
    None,
    Unproven(String),
}

pub trait Callers: Send + Sync + 'static {
    fn examine(&self, pid: u32) -> Evidence;
    fn session_with_key(&self, key: &SessionKey) -> Option<SessionId>;
}

pub fn cgroup_of(pid: u32) -> Option<String> {
    let text = std::fs::read_to_string(format!("/proc/{pid}/cgroup")).ok()?;
    text.lines()
        .find_map(|line| line.strip_prefix("0::"))
        .map(str::to_owned)
}
