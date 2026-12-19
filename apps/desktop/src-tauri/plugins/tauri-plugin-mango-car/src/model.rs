use serde::{Deserialize, Serialize};

use crate::{Error, Result};

pub const VERSION: u32 = 1;
pub const MAX_AGENTS: usize = 48;
pub const MAX_CHANNELS: usize = 24;
pub const MAX_NAME_CHARS: usize = 48;
pub const MAX_SUBTITLE_CHARS: usize = 80;
pub const MAX_REPLY_CHARS: usize = 240;

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CarSnapshot {
    pub version: u32,
    pub updated_at_ms: u64,
    pub agents: Vec<CarAgent>,
    pub channels: Vec<CarChannel>,
    pub voice: Option<CarVoice>,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CarAgent {
    pub place: String,
    pub bot: u64,
    pub name: String,
    pub avatar: CarAvatar,
    pub section: AgentSection,
    pub status: AgentStatus,
    pub subtitle: String,
    pub reply: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CarAvatar {
    pub shape: String,
    pub color: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AgentSection {
    NeedsYou,
    Pinned,
    Recent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AgentStatus {
    NeedsYou,
    Working,
    NewReply,
    Idle,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CarChannel {
    pub place: String,
    pub group: u64,
    pub name: String,
    pub members: u32,
    pub subtitle: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CarVoice {
    pub place: String,
    pub bot: u64,
    pub phase: VoicePhase,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum VoicePhase {
    Connecting,
    Live,
    Ended,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CarAction {
    pub id: String,
    pub kind: ActionKind,
    pub place: String,
    pub bot: u64,
    pub at_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ActionKind {
    Voice,
    EndVoice,
    Approve,
    Hold,
    Refresh,
}

impl CarSnapshot {
    pub fn normalized(mut self) -> Result<Self> {
        if self.version != VERSION {
            return Err(Error::Version(self.version));
        }
        self.agents.truncate(MAX_AGENTS);
        self.channels.truncate(MAX_CHANNELS);
        for agent in &mut self.agents {
            clip(&mut agent.name, MAX_NAME_CHARS);
            clip(&mut agent.subtitle, MAX_SUBTITLE_CHARS);
            if let Some(reply) = &mut agent.reply {
                clip(reply, MAX_REPLY_CHARS);
            }
        }
        for channel in &mut self.channels {
            clip(&mut channel.name, MAX_NAME_CHARS);
            clip(&mut channel.subtitle, MAX_SUBTITLE_CHARS);
        }
        Ok(self)
    }

    pub fn to_json(&self) -> Result<String> {
        Ok(serde_json::to_string(self)?)
    }
}

#[cfg(any(mobile, test))]
pub fn parse_actions(raw: &str) -> Result<(Vec<CarAction>, Vec<String>)> {
    let mut actions = Vec::new();
    let mut rejected = Vec::new();
    for entry in serde_json::from_str::<Vec<serde_json::Value>>(raw)? {
        match serde_json::from_value::<CarAction>(entry.clone()) {
            Ok(action) => actions.push(action),
            Err(_) => rejected.extend(entry["id"].as_str().map(str::to_owned)),
        }
    }
    Ok((actions, rejected))
}

fn clip(text: &mut String, max: usize) {
    if let Some((cut, _)) = text.char_indices().nth(max) {
        text.truncate(cut);
        text.pop();
        text.push('…');
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SNAPSHOT: &str = include_str!("../fixtures/snapshot.json");
    const ACTIONS: &str = include_str!("../fixtures/actions.json");

    fn fixture() -> CarSnapshot {
        serde_json::from_str(SNAPSHOT).unwrap()
    }

    #[test]
    fn the_shared_fixture_round_trips_to_the_same_compact_json() {
        let snapshot = fixture().normalized().unwrap();
        let expected: serde_json::Value = serde_json::from_str(SNAPSHOT).unwrap();
        let json = snapshot.to_json().unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&json).unwrap(),
            expected
        );
        assert_eq!(
            serde_json::from_str::<CarSnapshot>(&json)
                .unwrap()
                .to_json()
                .unwrap(),
            json
        );
        assert_eq!(snapshot.agents[0].section, AgentSection::NeedsYou);
        assert_eq!(snapshot.voice.unwrap().phase, VoicePhase::Live);
    }

    #[test]
    fn unknown_fields_and_versions_are_rejected() {
        let mut value: serde_json::Value = serde_json::from_str(SNAPSHOT).unwrap();
        value["agents"][0]["extra"] = serde_json::json!(true);
        assert!(serde_json::from_value::<CarSnapshot>(value).is_err());

        let mut snapshot = fixture();
        snapshot.version = 2;
        assert!(matches!(snapshot.normalized(), Err(Error::Version(2))));
    }

    #[test]
    fn long_text_and_lists_are_clipped_on_char_boundaries() {
        let mut snapshot = fixture();
        let agent = snapshot.agents[0].clone();
        snapshot.agents = vec![agent; MAX_AGENTS + 5];
        snapshot.agents[0].name = "ñ".repeat(MAX_NAME_CHARS + 10);
        snapshot.agents[0].reply = Some("a".repeat(MAX_REPLY_CHARS * 2));
        let snapshot = snapshot.normalized().unwrap();
        assert_eq!(snapshot.agents.len(), MAX_AGENTS);
        assert_eq!(snapshot.agents[0].name.chars().count(), MAX_NAME_CHARS);
        assert!(snapshot.agents[0].name.ends_with('…'));
        assert_eq!(
            snapshot.agents[0].reply.as_deref().unwrap().chars().count(),
            MAX_REPLY_CHARS
        );
        let short = fixture().normalized().unwrap();
        assert_eq!(short.agents[1].name, "Chief");
    }

    #[test]
    fn queued_actions_parse_from_the_native_queue() {
        let (actions, rejected) = parse_actions(ACTIONS).unwrap();
        assert!(rejected.is_empty());
        assert_eq!(
            actions.iter().map(|action| action.kind).collect::<Vec<_>>(),
            [
                ActionKind::Voice,
                ActionKind::Approve,
                ActionKind::Hold,
                ActionKind::Refresh,
                ActionKind::EndVoice
            ]
        );
        assert_eq!(actions[0].place, "studio");
        let (kept, rejected) = parse_actions(
            r#"[{"id":"x","kind":"delete","place":"a","bot":1,"atMs":1},{"id":"y","kind":"hold","place":"a","bot":2,"atMs":2}]"#,
        )
        .unwrap();
        assert_eq!(rejected, ["x"]);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].id, "y");
        assert!(parse_actions("{}").is_err());
    }
}
