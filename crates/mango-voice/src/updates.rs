use std::collections::VecDeque;
use std::time::Duration;

use tokio::time::Instant;

use crate::agents::tail;
use crate::gemini;

const MAX_PENDING: usize = 8;
const REPLY_CHARS: usize = 4000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Coalescing {
    pub window: Duration,
    pub max_wait: Duration,
}

impl Default for Coalescing {
    fn default() -> Self {
        Self {
            window: Duration::from_millis(350),
            max_wait: Duration::from_secs(15),
        }
    }
}

#[derive(Clone, Copy)]
struct Window {
    first: Instant,
    ready: Instant,
}

pub struct Updates {
    timing: Coalescing,
    items: VecDeque<String>,
    skipped: usize,
    window: Option<Window>,
}

impl Updates {
    pub fn new(timing: Coalescing) -> Self {
        Self {
            timing,
            items: VecDeque::new(),
            skipped: 0,
            window: None,
        }
    }

    pub fn push(&mut self, text: String) {
        if self.items.len() == MAX_PENDING {
            self.items.pop_front();
            self.skipped += 1;
        }
        self.items.push_back(tail(&text, REPLY_CHARS));
        let now = Instant::now();
        let first = self.window.map_or(now, |window| window.first);
        self.window = Some(Window {
            first,
            ready: now + self.timing.window,
        });
    }

    pub fn due(&self, busy: bool, dispatched: Option<Instant>) -> Option<Instant> {
        let window = self.window?;
        let deadline = window.first + self.timing.max_wait;
        if busy {
            return Some(deadline);
        }
        let ready = dispatched.map_or(window.ready, |at| window.ready.max(at + self.timing.window));
        Some(ready.min(deadline))
    }

    pub fn take(&mut self) -> Option<String> {
        let skipped = std::mem::take(&mut self.skipped);
        self.window = None;
        match self.items.len() {
            0 => None,
            1 => self.items.pop_back().map(|reply| single(&reply)),
            _ => Some(batch(self.items.drain(..).collect(), skipped)),
        }
    }
}

fn single(reply: &str) -> String {
    gemini::text_turn(&format!(
        "[Chat reply] This is the answer you just wrote in your chat:\n{}\nSay it to the owner out loud, in the first person and in your own voice, in one or two short spoken sentences. Add nothing new.",
        tail(reply, REPLY_CHARS)
    ))
}

fn batch(replies: Vec<String>, skipped: usize) -> String {
    let each = REPLY_CHARS / replies.len();
    let mut text = format!(
        "[Chat reply] These are the {} answers you just wrote in your chat, oldest first:\n",
        replies.len() + skipped
    );
    if skipped > 0 {
        text.push_str(&format!(
            "({skipped} older answers are left out; they are in the chat.)\n"
        ));
    }
    for (index, reply) in replies.iter().enumerate() {
        text.push_str(&format!("{}. {}\n", index + 1, tail(reply, each)));
    }
    text.push_str("Say them to the owner out loud as one short spoken answer, in the first person and in your own voice, covering every item. Add nothing new.");
    gemini::text_turn(&text)
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::*;

    fn prompt(frame: &str) -> String {
        let value: Value = serde_json::from_str(frame).unwrap();
        value["clientContent"]["turns"][0]["parts"][0]["text"]
            .as_str()
            .unwrap()
            .to_owned()
    }

    #[tokio::test(start_paused = true)]
    async fn a_lone_reply_is_spoken_back_in_the_first_person() {
        let mut updates = Updates::new(Coalescing::default());
        assert_eq!(updates.take(), None);
        updates.push("All 12 tests pass.".to_owned());
        let text = prompt(&updates.take().unwrap());
        assert!(text.starts_with(
            "[Chat reply] This is the answer you just wrote in your chat:\nAll 12 tests pass.\n"
        ));
        assert!(text.contains("in the first person"));
        assert!(!text.contains("replied"));
        assert_eq!(updates.due(false, None), None);
    }

    #[tokio::test(start_paused = true)]
    async fn a_burst_merges_into_one_numbered_update_and_each_push_extends_the_window() {
        let mut updates = Updates::new(Coalescing::default());
        updates.push("first".to_owned());
        let start = Instant::now();
        assert_eq!(
            updates.due(false, None),
            Some(start + Coalescing::default().window)
        );
        tokio::time::advance(Duration::from_millis(200)).await;
        updates.push("second".to_owned());
        updates.push("third".to_owned());
        assert_eq!(
            updates.due(false, None),
            Some(Instant::now() + Coalescing::default().window)
        );
        let text = prompt(&updates.take().unwrap());
        assert!(text.starts_with("[Chat reply] These are the 3 answers you just wrote in your chat, oldest first:\n1. first\n2. second\n3. third\n"));
        assert!(text.ends_with("covering every item. Add nothing new."));
        assert_eq!(updates.due(false, None), None);
    }

    #[tokio::test(start_paused = true)]
    async fn a_trickle_cannot_push_the_flush_past_the_max_wait() {
        let mut updates = Updates::new(Coalescing::default());
        let start = Instant::now();
        for _ in 0..100 {
            updates.push("tick".to_owned());
            tokio::time::advance(Duration::from_millis(300)).await;
        }
        assert_eq!(
            updates.due(false, None),
            Some(start + Coalescing::default().max_wait)
        );
    }

    #[tokio::test(start_paused = true)]
    async fn the_oldest_replies_are_dropped_and_counted_when_too_many_pile_up() {
        let mut updates = Updates::new(Coalescing::default());
        for index in 0..MAX_PENDING + 3 {
            updates.push(format!("reply {index}"));
        }
        let text = prompt(&updates.take().unwrap());
        assert!(text.contains(&format!("These are the {} answers", MAX_PENDING + 3)));
        assert!(text.contains("(3 older answers are left out; they are in the chat.)"));
        assert!(!text.contains("reply 2\n"));
        assert!(text.contains("1. reply 3\n"));
        assert!(text.contains(&format!("{MAX_PENDING}. reply {}\n", MAX_PENDING + 2)));
        assert!(updates.take().is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn a_busy_call_holds_updates_until_the_max_wait() {
        let mut updates = Updates::new(Coalescing::default());
        let start = Instant::now();
        updates.push("done".to_owned());
        assert_eq!(
            updates.due(true, None),
            Some(start + Coalescing::default().max_wait)
        );
        assert_eq!(
            updates.due(false, None),
            Some(start + Coalescing::default().window)
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_request_just_sent_to_the_agent_holds_updates_for_one_window() {
        let mut updates = Updates::new(Coalescing::default());
        let pushed = Instant::now();
        updates.push("older answer".to_owned());
        tokio::time::advance(Duration::from_secs(2)).await;
        let sent = Instant::now();
        assert_eq!(
            updates.due(false, Some(sent)),
            Some(sent + Coalescing::default().window)
        );
        assert_eq!(
            updates.due(false, Some(pushed)),
            Some(pushed + Coalescing::default().window)
        );
    }
}
