use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use super::apps::{App, AppCatalog, listed};
use super::deeds::{Deed, Desk, Resolved};
use super::grammar::Line;
use super::model::{Lane, LocalModel, ModelError, Question};
use super::notes::{Notebook, forgotten, remembered};
use super::prompt::{self, MAX_EARLIER};
use super::screen::Screen;
use super::sequence::{Answered, Ask, Sequence, Turn};
use super::spoken;

const PLAN_TOKENS: u32 = 220;
const STEP_TOKENS: u32 = 64;
const ANSWER_TOKENS: u32 = 160;
const FOLLOW_WINDOW: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, Copy)]
pub struct Heard<'a> {
    pub goal: &'a str,
    pub said: &'a str,
    pub earlier: &'a [String],
    pub past: &'a [String],
    pub fresh: bool,
    pub guide: bool,
    pub failure: Option<&'a str>,
    pub screen: &'a Screen,
    pub at: Instant,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum End {
    Done(String),
    Lost(String),
    Failed(String),
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Usage {
    pub tokens: u32,
    pub server_ms: f64,
    pub tokens_per_sec: Option<f64>,
    pub trace: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Reply {
    pub deeds: Vec<Deed>,
    pub end: Option<End>,
    pub usage: Usage,
}

#[derive(Debug, Clone, Default)]
struct Course {
    goal: Option<String>,
    sequence: Sequence,
    last: Option<Ask>,
    unanswered: Vec<(String, Instant)>,
    planned: Option<String>,
    completed: Vec<String>,
}

pub struct Pilot {
    model: Arc<dyn LocalModel>,
    apps: Arc<dyn AppCatalog>,
    notes: Arc<dyn Notebook>,
    browser: Option<String>,
    course: Mutex<Course>,
}

fn newest<T>(list: &mut Vec<T>, item: T) {
    list.push(item);
    let extra = list.len().saturating_sub(MAX_EARLIER);
    list.drain(..extra);
}

fn harmless(lines: &[Line]) -> Vec<Line> {
    lines
        .iter()
        .filter(|line| matches!(line, Line::Say(_) | Line::Remember(_) | Line::Forget(_)))
        .cloned()
        .collect()
}

struct Leg<'a> {
    pilot: &'a Pilot,
    heard: &'a Heard<'a>,
    apps: Vec<App>,
    notes: Vec<String>,
    noted: bool,
    course: Course,
    reply: Reply,
}

impl Leg<'_> {
    async fn ask(
        &mut self,
        asked: &str,
        lane: Lane,
        user: String,
        max_tokens: u32,
    ) -> Result<String, ModelError> {
        let question = Question {
            lane,
            system: prompt::system(&listed(&self.apps), &self.notes),
            user,
            max_tokens,
        };
        let generated = self.pilot.model.complete(&question).await?;
        let usage = &mut self.reply.usage;
        usage.tokens += generated.tokens;
        usage.server_ms += generated.server_ms.unwrap_or(0.0);
        usage.tokens_per_sec = generated.tokens_per_sec.or(usage.tokens_per_sec);
        usage.trace.push(format!(
            "{asked} -> {}",
            generated.text.replace('\n', " | ")
        ));
        Ok(generated.text)
    }

    async fn plan(&mut self) -> Result<(), ModelError> {
        let heard = self.heard;
        self.course
            .unanswered
            .retain(|(_, at)| heard.at.saturating_duration_since(*at) <= FOLLOW_WINDOW);
        let before = if heard.past.is_empty() {
            &self.course.completed[..]
        } else {
            heard.past
        };
        let now = self
            .course
            .unanswered
            .iter()
            .map(|(words, _)| words)
            .chain(heard.earlier);
        let mut earlier: Vec<String> = Vec::new();
        for words in before
            .iter()
            .filter(|words| **words != heard.said)
            .chain(now)
        {
            earlier.retain(|kept| kept != words);
            earlier.push(words.clone());
        }
        let user = prompt::plan(heard.screen, heard.said, &earlier);
        let answer = self.ask("plan", Lane::Orders, user, PLAN_TOKENS).await?;
        let sequence = Sequence::planned(&answer);
        if sequence.is_empty() {
            newest(
                &mut self.course.unanswered,
                (heard.said.to_owned(), heard.at),
            );
        } else {
            self.course.unanswered.clear();
        }
        self.course.goal = Some(heard.goal.to_owned());
        self.course.planned = (!sequence.is_empty()).then(|| heard.goal.to_owned());
        self.course.sequence = sequence;
        self.course.last = None;
        Ok(())
    }

    fn recover(&mut self, failure: &str) {
        match self.course.last.take() {
            Some(ask) => {
                if let Answered::Lost(step) = self.course.sequence.refused(&ask) {
                    self.reply.end = Some(End::Lost(step));
                }
            }
            None => {
                self.course.sequence = Sequence::default();
                self.reply.end = Some(End::Failed(failure.to_owned()));
            }
        }
    }

    fn resolved(&self, line: &Line) -> Option<Resolved> {
        Desk {
            screen: self.heard.screen,
            apps: &self.apps,
            browser: self.pilot.browser.as_deref(),
        }
        .deeds(line)
    }

    fn take(&mut self, resolved: Resolved) {
        self.reply.deeds.extend(resolved.deeds);
        if let Some(follow) = resolved.follow {
            self.course.sequence.follow(follow);
        }
    }

    fn carry(&mut self, lines: &[Line]) {
        for line in lines {
            match line {
                Line::Remember(note) => {
                    self.notes = remembered(&self.notes, note);
                    self.noted = true;
                }
                Line::Forget(name) => {
                    self.notes = forgotten(&self.notes, name);
                    self.noted = true;
                }
                other => {
                    if let Some(resolved) = self.resolved(other) {
                        self.take(resolved);
                    }
                }
            }
        }
    }

    fn hint(&mut self, lines: &[Line]) {
        let told = harmless(lines);
        self.carry(&told);
        if let Some(shown) = lines.iter().find(|line| !told.contains(line)) {
            self.course.sequence = Sequence::default();
            self.reply.deeds.push(Deed::Say(shown.render()));
        }
    }

    async fn answer(&mut self, ask: &Ask) -> Result<bool, ModelError> {
        let limit = if ask.question {
            ANSWER_TOKENS
        } else {
            STEP_TOKENS
        };
        let user = prompt::step(self.heard.screen, &ask.step);
        let said = self.ask(&ask.step, Lane::Screens, user, limit).await?;
        let mut answered = self.course.sequence.answered(ask, &said);
        if let Answered::Line(line) = &answered {
            match self.resolved(line) {
                Some(resolved) => {
                    let acted = !resolved.deeds.is_empty();
                    let guided = acted && self.heard.guide;
                    if guided && !resolved.deeds.iter().any(Deed::points) {
                        self.reply.deeds.push(Deed::Say(line.render()));
                    } else {
                        self.take(resolved);
                    }
                    self.course.last = acted.then(|| ask.clone());
                    if guided {
                        self.course.sequence = Sequence::default();
                    }
                    return Ok(acted);
                }
                None => answered = self.course.sequence.refused(ask),
            }
        }
        self.course.last = None;
        Ok(match answered {
            Answered::Skip => false,
            Answered::Again => {
                self.reply.deeds.push(Deed::Wait);
                true
            }
            Answered::Lost(step) => {
                self.reply.end = Some(End::Lost(step));
                true
            }
            Answered::Line(_) => true,
        })
    }

    async fn advance(&mut self) -> Result<(), ModelError> {
        loop {
            match self.course.sequence.turn() {
                Turn::Done => return Ok(()),
                Turn::Act(lines) => {
                    self.course.last = None;
                    if self.heard.guide {
                        self.hint(&lines);
                    } else {
                        self.carry(&lines);
                    }
                    return Ok(());
                }
                Turn::Ask(ask) => {
                    if self.heard.guide {
                        self.carry(&harmless(&ask.before));
                    } else {
                        self.carry(&ask.before);
                    }
                    if self.answer(&ask).await? {
                        return Ok(());
                    }
                }
            }
        }
    }

    fn completed(&mut self) {
        let Some(end) = &self.reply.end else {
            return;
        };
        let planned = self.course.planned.take();
        if let (End::Done(_), Some(goal)) = (end, planned) {
            let (earlier, said) = spoken(&goal);
            for words in earlier.into_iter().chain([said.to_owned()]) {
                self.course.completed.retain(|kept| *kept != words);
                newest(&mut self.course.completed, words);
            }
        }
    }

    fn landed(mut self) -> Reply {
        if self.reply.end.is_none() && self.course.sequence.is_empty() {
            let summary = match self.reply.deeds.last() {
                Some(Deed::Say(_)) => match self.reply.deeds.pop() {
                    Some(Deed::Say(text)) => text,
                    _ => String::new(),
                },
                _ => String::new(),
            };
            self.reply.end = Some(End::Done(summary));
        }
        self.completed();
        *self.pilot.course() = self.course;
        if self.noted {
            self.pilot.notes.keep(self.notes);
        }
        self.reply
    }
}

impl Pilot {
    pub fn new(
        model: Arc<dyn LocalModel>,
        apps: Arc<dyn AppCatalog>,
        notes: Arc<dyn Notebook>,
        browser: Option<String>,
    ) -> Self {
        Self {
            model,
            apps,
            notes,
            browser,
            course: Mutex::default(),
        }
    }

    fn course(&self) -> MutexGuard<'_, Course> {
        self.course.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub async fn prepare(&self, screen: &Screen) {
        let system = prompt::system(&listed(&self.apps.apps()), &self.notes.notes());
        if screen.rows.is_empty() {
            for lane in Lane::ALL {
                let _ = self.model.warm(lane, &system, "").await;
            }
        } else {
            let _ = self
                .model
                .warm(Lane::Screens, &system, &prompt::sight(screen))
                .await;
        }
    }

    pub async fn step(&self, heard: &Heard<'_>) -> Result<Reply, ModelError> {
        let mut leg = Leg {
            pilot: self,
            heard,
            apps: self.apps.apps(),
            notes: self.notes.notes(),
            noted: false,
            course: self.course().clone(),
            reply: Reply::default(),
        };
        if heard.fresh || leg.course.goal.as_deref() != Some(heard.goal) {
            self.course().goal = None;
            leg.plan().await?;
        } else if let Some(failure) = heard.failure {
            leg.recover(failure);
        }
        if leg.reply.end.is_none() {
            leg.advance().await?;
        }
        Ok(leg.landed())
    }
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;

    use crate::engine::STEER_MARK;

    use super::super::grammar::Press;
    use super::super::model::Generated;
    use super::super::screen::Row;
    use super::*;

    #[derive(Default)]
    struct Scripted {
        answers: Mutex<VecDeque<Result<&'static str, ModelError>>>,
        asked: Mutex<Vec<Question>>,
        warmed: Mutex<Vec<(Lane, String)>>,
    }

    impl Scripted {
        fn new(answers: Vec<Result<&'static str, ModelError>>) -> Arc<Self> {
            Arc::new(Self {
                answers: Mutex::new(answers.into()),
                ..Self::default()
            })
        }

        fn users(&self) -> Vec<String> {
            self.asked
                .lock()
                .unwrap()
                .iter()
                .map(|question| question.user.clone())
                .collect()
        }

        fn systems(&self) -> Vec<String> {
            self.asked
                .lock()
                .unwrap()
                .iter()
                .map(|question| question.system.clone())
                .collect()
        }
    }

    #[async_trait::async_trait]
    impl LocalModel for Scripted {
        async fn complete(&self, question: &Question) -> Result<Generated, ModelError> {
            self.asked.lock().unwrap().push(question.clone());
            let answer = self
                .answers
                .lock()
                .unwrap()
                .pop_front()
                .expect("the model was asked more often than scripted")?;
            Ok(Generated {
                text: answer.to_owned(),
                tokens: 4,
                tokens_per_sec: Some(80.0),
                server_ms: Some(100.0),
                ..Generated::default()
            })
        }

        async fn warm(&self, lane: Lane, _system: &str, user: &str) -> Result<(), ModelError> {
            self.warmed.lock().unwrap().push((lane, user.to_owned()));
            Ok(())
        }
    }

    struct Apps;

    impl AppCatalog for Apps {
        fn apps(&self) -> Vec<App> {
            ["Music", "Spotify", "WhatsApp"]
                .iter()
                .map(|name| App::named(name))
                .collect()
        }
    }

    #[derive(Default)]
    struct Pad(Mutex<Vec<String>>);

    impl Notebook for Pad {
        fn notes(&self) -> Vec<String> {
            self.0.lock().unwrap().clone()
        }

        fn keep(&self, notes: Vec<String>) {
            *self.0.lock().unwrap() = notes;
        }
    }

    fn row(role: &'static str, name: &str, value: &str) -> Row {
        Row {
            role,
            name: name.into(),
            value: value.into(),
            focused: false,
            selected: false,
        }
    }

    fn screen() -> Screen {
        Screen {
            app: "Spotify".into(),
            rows: vec![
                row("button", "Search", ""),
                row("row", "Hurt", "Johnny Cash"),
                row("dropdown", "Quality", "High"),
                row("checkbox", "Shuffle", "on"),
            ],
            ..Screen::default()
        }
    }

    struct Flight {
        model: Arc<Scripted>,
        pad: Arc<Pad>,
        pilot: Pilot,
        screen: Screen,
        started: Instant,
    }

    impl Flight {
        fn new(answers: Vec<Result<&'static str, ModelError>>) -> Self {
            let model = Scripted::new(answers);
            let pad = Arc::new(Pad::default());
            Self {
                pilot: Pilot::new(
                    model.clone(),
                    Arc::new(Apps),
                    pad.clone(),
                    Some("Dia".into()),
                ),
                model,
                pad,
                screen: screen(),
                started: Instant::now(),
            }
        }

        fn heard<'a>(&'a self, goal: &'a str, fresh: bool) -> Heard<'a> {
            Heard {
                goal,
                said: goal,
                earlier: &[],
                past: &[],
                fresh,
                guide: false,
                failure: None,
                screen: &self.screen,
                at: self.started,
            }
        }

        async fn step(&self, goal: &str, fresh: bool) -> Reply {
            self.pilot
                .step(&self.heard(goal, fresh))
                .await
                .expect("a reply")
        }
    }

    fn click(row: usize) -> Deed {
        Deed::Press {
            row,
            press: Press::Click,
        }
    }

    fn keys(names: &[&str]) -> Deed {
        Deed::Keys(names.iter().map(|name| (*name).to_owned()).collect())
    }

    #[tokio::test]
    async fn a_request_is_planned_once_and_runs_a_line_per_turn() {
        let flight = Flight::new(vec![
            Ok(
                "open Spotify\ndo abre el buscador\ntype Hurt\nkey return\ndo reproduce el primer resultado",
            ),
            Ok("click 1"),
            Ok("double 2"),
        ]);
        let goal = "abre Spotify y pon Hurt";
        let first = flight.step(goal, true).await;
        assert_eq!(first.deeds, [Deed::Open("Spotify".into())]);
        assert_eq!(first.end, None);
        assert_eq!(
            first.usage.trace,
            [
                "plan -> open Spotify | do abre el buscador | type Hurt | key return | do reproduce el primer resultado"
            ]
        );
        assert_eq!(flight.step(goal, false).await.deeds, [click(1)]);
        assert_eq!(
            flight.step(goal, false).await.deeds,
            [Deed::Type("Hurt".into()), keys(&["return"])]
        );
        let last = flight.step(goal, false).await;
        assert_eq!(
            last.deeds,
            [Deed::Press {
                row: 2,
                press: Press::Double
            }]
        );
        assert_eq!(last.end, Some(End::Done(String::new())));
        let users = flight.model.users();
        assert_eq!(users[0], "App: Spotify\nSaid: abre Spotify y pon Hurt");
        assert!(users[1].ends_with("4 checkbox Shuffle: on\nStep: abre el buscador"));
        assert!(users[2].ends_with("Step: reproduce el primer resultado"));
        assert!(flight.model.systems()[0].ends_with("Apps: Music, Spotify, WhatsApp"));
    }

    #[tokio::test]
    async fn answers_end_the_request_with_what_was_said() {
        let flight = Flight::new(vec![
            Ok("tell cuántas canciones hay"),
            Ok("say Hay una canción."),
        ]);
        let reply = flight.step("cuántas canciones hay", true).await;
        assert_eq!(reply.deeds, []);
        assert_eq!(reply.end, Some(End::Done("Hay una canción.".into())));
        assert_eq!(reply.usage.tokens, 8);
        assert_eq!(
            flight.model.asked.lock().unwrap()[1].max_tokens,
            ANSWER_TOKENS
        );

        let flight = Flight::new(vec![Ok("say Va\nkey playpause")]);
        let reply = flight.step("pausa", true).await;
        assert_eq!(reply.deeds, [Deed::Say("Va".into()), keys(&["playpause"])]);
        assert_eq!(reply.end, Some(End::Done(String::new())));
    }

    #[tokio::test]
    async fn words_that_were_not_a_command_are_kept_for_what_comes_next() {
        let mut flight = Flight::new(vec![
            Ok("none"),
            Ok("url https://www.google.com/search?q=tacos"),
            Ok("none"),
            Ok("key playpause"),
        ]);
        let stub = flight.step("Busca en Google", true).await;
        assert_eq!(
            (stub.deeds.len(), stub.end),
            (0, Some(End::Done(String::new())))
        );
        flight.started += Duration::from_secs(5);
        let search = flight.step("tacos al pastor", true).await;
        assert_eq!(
            search.deeds,
            [Deed::Url("https://www.google.com/search?q=tacos".into())]
        );
        flight.step("eh", true).await;
        flight.started += FOLLOW_WINDOW + Duration::from_secs(1);
        flight.step("pausa", true).await;
        assert_eq!(
            flight.model.users(),
            [
                "App: Spotify\nSaid: Busca en Google",
                "App: Spotify\nEarlier: Busca en Google\nSaid: tacos al pastor",
                "App: Spotify\nEarlier: tacos al pastor\nSaid: eh",
                "App: Spotify\nEarlier: tacos al pastor\nSaid: pausa",
            ]
        );
    }

    #[tokio::test]
    async fn steering_words_reach_the_plan_as_earlier() {
        let flight = Flight::new(vec![Ok("key cmd+b")]);
        let earlier = ["selecciona el título".to_owned()];
        let heard = Heard {
            said: "ahora ponlo en negrita",
            earlier: &earlier,
            ..flight.heard(
                "selecciona el título\nUpdate: ahora ponlo en negrita",
                false,
            )
        };
        let reply = flight.pilot.step(&heard).await.unwrap();
        assert_eq!(reply.deeds, [keys(&["cmd", "b"])]);
        assert_eq!(
            flight.model.users(),
            ["App: Spotify\nEarlier: selecciona el título\nSaid: ahora ponlo en negrita"]
        );
    }

    #[tokio::test]
    async fn a_finished_request_is_remembered_for_the_one_that_follows() {
        let flight = Flight::new(vec![
            Ok("open YouTube"),
            Ok("do abre el buscador\ntype Queen"),
            Ok("click 1"),
            Ok("key playpause"),
            Ok("key playpause"),
        ]);
        let first = flight.step("abre YouTube", true).await;
        assert_eq!(first.end, Some(End::Done(String::new())));
        flight.step("busca Queen", true).await;
        flight.step("busca Queen", false).await;
        flight.step("busca Queen", false).await;
        flight.step("pausa", true).await;
        let users = flight.model.users();
        assert_eq!(users[0], "App: Spotify\nSaid: abre YouTube");
        assert_eq!(
            users[1],
            "App: Spotify\nEarlier: abre YouTube\nSaid: busca Queen"
        );
        assert_eq!(
            users[3],
            "App: Spotify\nEarlier: abre YouTube\nEarlier: busca Queen\nSaid: pausa"
        );
    }

    #[tokio::test]
    async fn a_steered_request_is_remembered_as_everything_that_was_said() {
        let flight = Flight::new(vec![Ok("open Music"), Ok("key playpause")]);
        let goal = format!("abre Spotify{STEER_MARK}mejor Music");
        let earlier = ["abre Spotify".to_owned()];
        let heard = Heard {
            said: "mejor Music",
            earlier: &earlier,
            ..flight.heard(&goal, true)
        };
        flight.pilot.step(&heard).await.unwrap();
        flight.step("pausa", true).await;
        assert_eq!(
            flight.model.users()[1],
            "App: Spotify\nEarlier: abre Spotify\nEarlier: mejor Music\nSaid: pausa"
        );
    }

    #[tokio::test]
    async fn a_request_that_did_not_finish_is_not_remembered_as_done() {
        let flight = Flight::new(vec![
            Ok("do haz la cosa\nkey return"),
            Ok("look"),
            Ok("look"),
            Ok("key playpause"),
        ]);
        let goal = "haz la cosa";
        flight.step(goal, true).await;
        let lost = flight.step(goal, false).await;
        assert_eq!(lost.end, Some(End::Lost(goal.into())));
        flight.step(goal, false).await;
        flight.step("pausa", true).await;
        assert_eq!(flight.model.users()[3], "App: Spotify\nSaid: pausa");
    }

    #[tokio::test]
    async fn earlier_goes_oldest_first_from_the_thread_to_the_steering_words() {
        let flight = Flight::new(vec![Ok("none"), Ok("key cmd+b")]);
        let past = ["abre Notes".to_owned(), "escribe un título".to_owned()];
        let earlier = ["selecciona el título".to_owned()];
        let heard = Heard {
            said: "ponlo en negrita",
            earlier: &earlier,
            past: &past,
            ..flight.heard("selecciona el título\nUpdate: ponlo en negrita", false)
        };
        flight.pilot.step(&heard).await.unwrap();
        let stub = Heard {
            said: "ahora ponlo en negrita",
            earlier: &[],
            past: &past[..1],
            ..flight.heard("ahora ponlo en negrita", false)
        };
        flight.pilot.step(&stub).await.unwrap();
        assert_eq!(
            flight.model.users(),
            [
                "App: Spotify\nEarlier: escribe un título\nEarlier: selecciona el título\nSaid: ponlo en negrita",
                "App: Spotify\nEarlier: abre Notes\nEarlier: ponlo en negrita\nSaid: ahora ponlo en negrita",
            ]
        );
    }

    #[tokio::test]
    async fn a_step_that_is_not_ready_waits_and_is_asked_again() {
        let flight = Flight::new(vec![
            Ok("do dale a buscar\nkey return"),
            Ok("wait"),
            Ok("click 1"),
        ]);
        let goal = "busca";
        let waiting = flight.step(goal, true).await;
        assert_eq!((waiting.deeds, waiting.end), (vec![Deed::Wait], None));
        assert_eq!(flight.step(goal, false).await.deeds, [click(1)]);
        let done = flight.step(goal, false).await;
        assert_eq!(
            (done.deeds, done.end),
            (vec![keys(&["return"])], Some(End::Done(String::new())))
        );
    }

    #[tokio::test]
    async fn an_answer_that_points_nowhere_is_asked_again_and_then_given_up() {
        let flight = Flight::new(vec![
            Ok("do dale a enviar\nkey return"),
            Ok("click 40"),
            Ok("look"),
        ]);
        let goal = "envíalo";
        assert_eq!(flight.step(goal, true).await.deeds, [Deed::Wait]);
        let lost = flight.step(goal, false).await;
        assert_eq!(
            (lost.deeds, lost.end),
            (Vec::new(), Some(End::Lost("dale a enviar".into())))
        );
        let after = flight.step(goal, false).await;
        assert_eq!(
            (after.deeds, after.end),
            (Vec::new(), Some(End::Done(String::new())))
        );
        assert_eq!(flight.model.users().len(), 3);
    }

    #[tokio::test]
    async fn a_failed_step_is_tried_once_more_and_a_failed_line_ends_the_plan() {
        let flight = Flight::new(vec![
            Ok("do dale a buscar\nopen Photoshop\nkey return"),
            Ok("click 1"),
            Ok("click 1"),
        ]);
        let goal = "busca y abre Photoshop";
        assert_eq!(flight.step(goal, true).await.deeds, [click(1)]);
        let failed = Heard {
            failure: Some("the screen changed since element 1 was seen; look again"),
            ..flight.heard(goal, false)
        };
        assert_eq!(flight.pilot.step(&failed).await.unwrap().deeds, [click(1)]);
        assert_eq!(
            flight.step(goal, false).await.deeds,
            [Deed::Open("Photoshop".into())]
        );
        let failed = Heard {
            failure: Some("Photoshop is not installed"),
            ..flight.heard(goal, false)
        };
        let reply = flight.pilot.step(&failed).await.unwrap();
        assert_eq!(reply.deeds, []);
        assert_eq!(
            reply.end,
            Some(End::Failed("Photoshop is not installed".into()))
        );
    }

    #[tokio::test]
    async fn the_last_step_is_tried_again_when_its_action_fails() {
        let flight = Flight::new(vec![
            Ok("type hola\ndo dale a buscar"),
            Ok("click 1"),
            Ok("click 1"),
        ]);
        let goal = "escribe hola y busca";
        assert_eq!(
            flight.step(goal, true).await.deeds,
            [Deed::Type("hola".into())]
        );
        let last = flight.step(goal, false).await;
        assert_eq!(
            (last.deeds, last.end),
            (vec![click(1)], Some(End::Done(String::new())))
        );
        let failed = Heard {
            failure: Some("the screen changed since element 1 was seen; look again"),
            ..flight.heard(goal, false)
        };
        let again = flight.pilot.step(&failed).await.unwrap();
        assert_eq!(
            (again.deeds, again.end),
            (vec![click(1)], Some(End::Done(String::new())))
        );
        let lost = flight.pilot.step(&failed).await.unwrap();
        assert_eq!(
            (lost.deeds, lost.end),
            (Vec::new(), Some(End::Lost("dale a buscar".into())))
        );
        assert_eq!(flight.model.users().len(), 3);
    }

    #[tokio::test]
    async fn a_step_that_keeps_failing_is_given_up() {
        let flight = Flight::new(vec![
            Ok("do dale a buscar\nkey return"),
            Ok("click 1"),
            Ok("click 1"),
        ]);
        let goal = "busca";
        flight.step(goal, true).await;
        let failed = Heard {
            failure: Some("stale"),
            ..flight.heard(goal, false)
        };
        assert_eq!(flight.pilot.step(&failed).await.unwrap().deeds, [click(1)]);
        let reply = flight.pilot.step(&failed).await.unwrap();
        assert_eq!(reply.end, Some(End::Lost("dale a buscar".into())));
    }

    #[tokio::test]
    async fn notes_are_kept_and_change_what_the_model_is_told() {
        let flight = Flight::new(vec![
            Ok("remember mi jefe: Ana Torres\nsay Listo, lo recordaré."),
            Ok("forget mi jefe"),
        ]);
        let reply = flight
            .step("recuerda que mi jefe es Ana Torres", true)
            .await;
        assert_eq!(reply.deeds, []);
        assert_eq!(reply.end, Some(End::Done("Listo, lo recordaré.".into())));
        assert_eq!(flight.pad.notes(), ["mi jefe: Ana Torres"]);
        let reply = flight.step("olvida lo de mi jefe", true).await;
        assert_eq!(reply.end, Some(End::Done(String::new())));
        assert!(flight.pad.notes().is_empty());
        let systems = flight.model.systems();
        assert!(!systems[0].contains("Notes:"));
        assert!(systems[1].ends_with("Notes:\nmi jefe: Ana Torres"));
    }

    #[tokio::test]
    async fn a_turn_that_does_not_finish_changes_nothing() {
        let flight = Flight::new(vec![
            Err(ModelError::Unreachable("connection refused".into())),
            Ok("do dale a buscar\nkey return"),
            Err(ModelError::Unreachable("connection refused".into())),
            Ok("do dale a buscar\nkey return"),
            Ok("click 1"),
        ]);
        let goal = "busca";
        assert!(flight.pilot.step(&flight.heard(goal, true)).await.is_err());
        assert!(flight.pilot.step(&flight.heard(goal, false)).await.is_err());
        assert_eq!(flight.step(goal, false).await.deeds, [click(1)]);
        let asked: Vec<String> = flight
            .model
            .users()
            .iter()
            .map(|user| user.lines().last().unwrap_or_default().to_owned())
            .collect();
        assert_eq!(
            asked,
            [
                "Said: busca",
                "Said: busca",
                "Step: dale a buscar",
                "Said: busca",
                "Step: dale a buscar"
            ]
        );
        assert_eq!(flight.step(goal, false).await.deeds, [keys(&["return"])]);
    }

    #[tokio::test]
    async fn dropdowns_open_first_and_the_option_is_picked_on_the_next_screen() {
        let flight = Flight::new(vec![
            Ok("do pon la calidad en baja\nkey escape"),
            Ok("set 3 Low"),
            Ok("click 2"),
        ]);
        let goal = "pon la calidad en baja";
        assert_eq!(flight.step(goal, true).await.deeds, [click(3)]);
        assert_eq!(flight.step(goal, false).await.deeds, [click(2)]);
        assert!(flight.model.users()[2].ends_with("Step: click Low"));
        assert_eq!(flight.step(goal, false).await.deeds, [keys(&["escape"])]);
    }

    #[tokio::test]
    async fn steps_with_nothing_to_do_are_skipped_on_the_same_screen() {
        let flight = Flight::new(vec![
            Ok("do activa el modo aleatorio\ndo cierra el aviso\ndo dale a buscar\nkey return"),
            Ok("set 4 on"),
            Ok("none"),
            Ok("click 1"),
        ]);
        let goal = "activa aleatorio y busca";
        let reply = flight.step(goal, true).await;
        assert_eq!((reply.deeds, reply.end), (vec![click(1)], None));
        assert_eq!(flight.model.users().len(), 4);

        let flight = Flight::new(vec![Ok("do activa el modo aleatorio"), Ok("set 4 on")]);
        let reply = flight.step("activa aleatorio", true).await;
        assert_eq!(
            (reply.deeds, reply.end),
            (Vec::new(), Some(End::Done(String::new())))
        );
    }

    #[tokio::test]
    async fn a_guide_stops_at_the_first_thing_it_points_at() {
        let flight = Flight::new(vec![
            Ok("do dale a buscar\ntype Hurt\nkey return"),
            Ok("click 1"),
        ]);
        let heard = Heard {
            guide: true,
            ..flight.heard("busca Hurt", true)
        };
        let reply = flight.pilot.step(&heard).await.unwrap();
        assert_eq!(reply.deeds, [click(1)]);
        assert_eq!(reply.end, Some(End::Done(String::new())));

        let flight = Flight::new(vec![Ok("say Va\nopen Spotify\ndo abre el buscador")]);
        let heard = Heard {
            guide: true,
            ..flight.heard("abre Spotify y busca", true)
        };
        let reply = flight.pilot.step(&heard).await.unwrap();
        assert_eq!(reply.deeds, [Deed::Say("Va".into())]);
        assert_eq!(reply.end, Some(End::Done("open Spotify".into())));

        let flight = Flight::new(vec![Ok("do abre el buscador\ntype Hurt"), Ok("key cmd+f")]);
        let heard = Heard {
            guide: true,
            ..flight.heard("busca Hurt", true)
        };
        let reply = flight.pilot.step(&heard).await.unwrap();
        assert_eq!(reply.deeds, Vec::new());
        assert_eq!(reply.end, Some(End::Done("key cmd+f".into())));
    }

    #[tokio::test]
    async fn an_order_said_again_is_planned_again() {
        let flight = Flight::new(vec![
            Ok("key playpause"),
            Err(ModelError::Unreachable("connection refused".into())),
            Ok("key playpause"),
        ]);
        let first = flight.step("pausa", true).await;
        assert_eq!(first.end, Some(End::Done(String::new())));
        assert!(
            flight
                .pilot
                .step(&flight.heard("pausa", true))
                .await
                .is_err()
        );
        let again = flight.step("pausa", false).await;
        assert_eq!(again.deeds, [keys(&["playpause"])]);
        let after = flight.step("pausa", false).await;
        assert_eq!(
            (after.deeds, after.end),
            (Vec::new(), Some(End::Done(String::new())))
        );
        assert_eq!(flight.model.users().len(), 3);
    }

    #[tokio::test]
    async fn the_screen_is_read_ahead_while_the_person_speaks() {
        let flight = Flight::new(Vec::new());
        flight.pilot.prepare(&flight.screen).await;
        flight.pilot.prepare(&Screen::default()).await;
        assert_eq!(
            *flight.model.warmed.lock().unwrap(),
            [
                (
                    Lane::Screens,
                    "App: Spotify\nScreen:\n1 button Search\n2 row Hurt: Johnny Cash\n3 dropdown Quality: High\n4 checkbox Shuffle: on".to_owned()
                ),
                (Lane::Orders, String::new()),
                (Lane::Screens, String::new()),
            ]
        );
    }

    #[tokio::test]
    async fn orders_and_screens_keep_to_their_own_lanes() {
        let flight = Flight::new(vec![Ok("do dale a buscar"), Ok("click 1")]);
        flight.step("busca", true).await;
        let lanes: Vec<Lane> = flight
            .model
            .asked
            .lock()
            .unwrap()
            .iter()
            .map(|question| question.lane)
            .collect();
        assert_eq!(lanes, [Lane::Orders, Lane::Screens]);
    }
}
