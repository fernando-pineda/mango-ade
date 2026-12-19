use std::collections::VecDeque;

use super::grammar::{Line, lines};

const MAX_LINES: usize = 24;
const MAX_WAITS: u32 = 4;
const MAX_LOOKS: u32 = 1;
const COMMITS: [&str; 2] = ["return", "escape"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ask {
    pub before: Vec<Line>,
    pub step: String,
    pub question: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Turn {
    Act(Vec<Line>),
    Ask(Ask),
    Done,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Answered {
    Line(Line),
    Skip,
    Again,
    Lost(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Sequence {
    pending: VecDeque<Line>,
    waits: u32,
    looks: u32,
    retrying: bool,
}

fn quiet(line: &Line) -> bool {
    matches!(
        line,
        Line::Say(_) | Line::Remember(_) | Line::Forget(_) | Line::Level(..)
    )
}

fn plain_key(line: &Line) -> bool {
    matches!(line, Line::Key(combo, _) if combo.modifiers.is_empty())
}

fn commits(line: &Line) -> bool {
    matches!(line, Line::Key(combo, _) if COMMITS.contains(&combo.key.as_str()))
}

fn follows(done: &Line, next: &Line) -> bool {
    match done {
        Line::Type(_) => matches!(next, Line::Key(..)),
        done if plain_key(done) && !commits(done) => plain_key(next),
        _ => false,
    }
}

impl Sequence {
    pub fn planned(answer: &str) -> Self {
        Self {
            pending: lines(answer)
                .take(MAX_LINES)
                .map_while(|line| Line::parse(line).filter(Line::fits_a_plan))
                .filter(|line| *line != Line::Nothing)
                .collect(),
            ..Self::default()
        }
    }

    pub fn is_empty(&self) -> bool {
        self.pending.is_empty()
    }

    pub fn pending(&self) -> impl Iterator<Item = &Line> {
        self.pending.iter()
    }

    pub fn follow(&mut self, line: Line) {
        self.pending.push_front(line);
    }

    fn asked(&mut self, before: Vec<Line>) -> Option<Ask> {
        let (step, question) = match self.pending.front()? {
            Line::Do(step) => (step.clone(), false),
            Line::Tell(question) => (question.clone(), true),
            _ => return None,
        };
        self.pending.pop_front();
        if !self.retrying {
            self.waits = 0;
            self.looks = 0;
        }
        self.retrying = false;
        Some(Ask {
            before,
            step,
            question,
        })
    }

    pub fn turn(&mut self) -> Turn {
        let mut batch: Vec<Line> = Vec::new();
        while let Some(next) = self.pending.front() {
            let acted = batch.iter().rev().find(|line| !quiet(line));
            if matches!(next, Line::Do(_) | Line::Tell(_)) {
                if acted.is_some() {
                    break;
                }
                return match self.asked(std::mem::take(&mut batch)) {
                    Some(ask) => Turn::Ask(ask),
                    None => Turn::Done,
                };
            }
            if !quiet(next) && acted.is_some_and(|done| !follows(done, next)) {
                break;
            }
            batch.extend(self.pending.pop_front());
        }
        if batch.is_empty() {
            Turn::Done
        } else {
            Turn::Act(batch)
        }
    }

    fn again(&mut self, ask: &Ask) -> Answered {
        self.pending.push_front(if ask.question {
            Line::Tell(ask.step.clone())
        } else {
            Line::Do(ask.step.clone())
        });
        self.retrying = true;
        Answered::Again
    }

    fn lost(&mut self, ask: &Ask) -> Answered {
        self.pending.clear();
        self.retrying = false;
        Answered::Lost(ask.step.clone())
    }

    pub fn refused(&mut self, ask: &Ask) -> Answered {
        if self.looks < MAX_LOOKS {
            self.looks += 1;
            self.again(ask)
        } else {
            self.lost(ask)
        }
    }

    pub fn answered(&mut self, ask: &Ask, answer: &str) -> Answered {
        let line = lines(answer)
            .next()
            .and_then(Line::parse)
            .filter(Line::fits_a_step);
        match line {
            Some(Line::Nothing) => Answered::Skip,
            Some(Line::Wait) if self.waits < MAX_WAITS => {
                self.waits += 1;
                self.again(ask)
            }
            Some(Line::Wait) => self.lost(ask),
            Some(Line::Look) | None => self.refused(ask),
            Some(line) => Answered::Line(line),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parsed(text: &str) -> Vec<Line> {
        lines(text).filter_map(Line::parse).collect()
    }

    fn line(text: &str) -> Answered {
        Answered::Line(Line::parse(text).expect("a line"))
    }

    fn ask(step: &str) -> Ask {
        Ask {
            before: Vec::new(),
            step: step.into(),
            question: false,
        }
    }

    fn asked(sequence: &mut Sequence) -> Ask {
        match sequence.turn() {
            Turn::Ask(ask) => ask,
            other => panic!("expected a question for the model, got {other:?}"),
        }
    }

    #[test]
    fn a_plan_runs_one_fresh_screen_at_a_time() {
        let mut sequence = Sequence::planned(
            "open Spotify\ndo abre el buscador\ntype Hurt de Johnny Cash\nkey return\ndo reproduce el primer resultado",
        );
        assert_eq!(sequence.turn(), Turn::Act(parsed("open Spotify")));
        let search = asked(&mut sequence);
        assert_eq!(search, ask("abre el buscador"));
        assert_eq!(sequence.answered(&search, "click 5"), line("click 5"));
        assert_eq!(
            sequence.turn(),
            Turn::Act(parsed("type Hurt de Johnny Cash\nkey return"))
        );
        let play = asked(&mut sequence);
        assert_eq!(
            sequence.answered(&play, "double 23\nclick 1"),
            line("double 23")
        );
        assert!(sequence.is_empty());
        assert_eq!(sequence.turn(), Turn::Done);
    }

    #[test]
    fn quiet_lines_ride_along_and_shortcuts_wait_for_the_screen() {
        let mut sequence = Sequence::planned(
            "say Va\nvolume 30\ndo dale a enviar\nkey cmd+l\ntype youtube.com\nkey return\nkey down x3\nkey return\nopen Music\nsay Listo\nkey cmd+f",
        );
        let send = asked(&mut sequence);
        assert_eq!(send.before, parsed("say Va\nvolume 30"));
        assert_eq!(sequence.answered(&send, "click 2"), line("click 2"));
        assert_eq!(sequence.turn(), Turn::Act(parsed("key cmd+l")));
        assert_eq!(
            sequence.turn(),
            Turn::Act(parsed("type youtube.com\nkey return"))
        );
        assert_eq!(
            sequence.turn(),
            Turn::Act(parsed("key down x3\nkey return"))
        );
        assert_eq!(sequence.turn(), Turn::Act(parsed("open Music\nsay Listo")));
        assert_eq!(sequence.turn(), Turn::Act(parsed("key cmd+f")));
        assert_eq!(sequence.turn(), Turn::Done);
    }

    #[test]
    fn a_step_waits_a_few_times_and_looks_once_before_giving_up() {
        let mut sequence = Sequence::planned("do dale a iniciar sesión\nkey return");
        let mut login = asked(&mut sequence);
        for _ in 0..MAX_WAITS {
            assert_eq!(sequence.answered(&login, "wait"), Answered::Again);
            login = asked(&mut sequence);
        }
        assert_eq!(
            sequence.answered(&login, "wait"),
            Answered::Lost("dale a iniciar sesión".into())
        );
        assert!(sequence.is_empty());

        let mut sequence = Sequence::planned("tell cuántos correos tengo");
        let count = asked(&mut sequence);
        assert!(count.question);
        assert_eq!(sequence.answered(&count, "look"), Answered::Again);
        let count = asked(&mut sequence);
        assert!(count.question);
        assert_eq!(
            sequence.answered(&count, "click the inbox"),
            Answered::Lost("cuántos correos tengo".into())
        );
    }

    #[test]
    fn an_answer_that_cannot_be_carried_out_is_asked_again_only_once() {
        let mut sequence = Sequence::planned("do dale a enviar\ndo cierra la ventana");
        let send = asked(&mut sequence);
        assert_eq!(sequence.answered(&send, "click 400"), line("click 400"));
        assert_eq!(sequence.refused(&send), Answered::Again);
        let send = asked(&mut sequence);
        assert_eq!(sequence.answered(&send, "click 400"), line("click 400"));
        assert_eq!(
            sequence.refused(&send),
            Answered::Lost("dale a enviar".into())
        );
        assert_eq!(sequence.turn(), Turn::Done);
    }

    #[test]
    fn every_new_step_gets_its_own_patience() {
        let mut sequence = Sequence::planned("do abre el menú\ndo elige Exportar");
        let menu = asked(&mut sequence);
        assert_eq!(sequence.answered(&menu, "look"), Answered::Again);
        let menu = asked(&mut sequence);
        assert_eq!(sequence.answered(&menu, "click 3"), line("click 3"));
        let export = asked(&mut sequence);
        assert_eq!(sequence.answered(&export, "look"), Answered::Again);
        let export = asked(&mut sequence);
        assert_eq!(sequence.answered(&export, "click 9"), line("click 9"));
    }

    #[test]
    fn a_step_with_nothing_to_do_moves_on() {
        let mut sequence = Sequence::planned("do cierra el aviso\nkey cmd+w");
        let banner = asked(&mut sequence);
        assert_eq!(sequence.answered(&banner, "none"), Answered::Skip);
        assert_eq!(sequence.turn(), Turn::Act(parsed("key cmd+w")));
        let mut sequence = Sequence::planned("tell qué hora es");
        let time = asked(&mut sequence);
        assert_eq!(
            sequence.answered(&time, "say Son las 5."),
            line("say Son las 5.")
        );
    }

    #[test]
    fn a_plan_stops_at_the_first_line_that_is_not_a_plan_action() {
        let sequence = Sequence::planned("open Music\nclick 4\nkey return");
        assert_eq!(
            sequence.pending().cloned().collect::<Vec<_>>(),
            parsed("open Music")
        );
        assert!(Sequence::planned("none").is_empty());
        assert!(Sequence::planned("I cannot do that").is_empty());
        assert_eq!(Sequence::planned("none").turn(), Turn::Done);
    }

    #[test]
    fn follow_ups_run_before_the_rest_of_the_plan() {
        let mut sequence = Sequence::planned("do pon la fuente en Courier\nkey cmd+s");
        let font = asked(&mut sequence);
        assert_eq!(
            sequence.answered(&font, "set 5 Courier"),
            line("set 5 Courier")
        );
        sequence.follow(Line::Do("click Courier".into()));
        assert_eq!(asked(&mut sequence), ask("click Courier"));
    }
}
