use std::collections::BTreeMap;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use mango_protocol::bots::{BrowserStep, BrowserWait};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::family::DisplayError;
use crate::files;

pub const FILE: &str = "browser-flows.sqlite3";
const MAX_NAME: usize = 64;
const MAX_FLOWS: i64 = 200;
const MATCH: f64 = 0.6;
const MARGIN: f64 = 0.15;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Fingerprint {
    pub role: String,
    pub name: String,
    pub tag: String,
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub testid: Option<String>,
    #[serde(default)]
    pub attr_name: Option<String>,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub placeholder: Option<String>,
    #[serde(default)]
    pub aria: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub context: Option<String>,
    #[serde(default)]
    pub href: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Candidate {
    #[serde(rename = "ref")]
    pub element: String,
    pub print: Fingerprint,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Located {
    pub element: String,
    pub print: Fingerprint,
    pub is_healed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FlowStep {
    pub step: BrowserStep,
    pub target: Option<Fingerprint>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Flow {
    pub steps: Vec<FlowStep>,
    pub params: Vec<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Summary {
    pub name: String,
    pub steps: usize,
    pub params: Vec<String>,
    pub runs: i64,
    pub heals: i64,
}

impl Fingerprint {
    pub fn describe(&self) -> String {
        let mut text = self.role.clone();
        if !self.name.is_empty() {
            text.push_str(&format!(" {:?}", self.name));
        }
        if let Some(context) = &self.context {
            text.push_str(&format!(" in {context}"));
        }
        text
    }

    fn signals(&self) -> [(Option<&str>, f64); 11] {
        [
            (self.testid.as_deref(), 6.0),
            (
                self.id.as_deref(),
                if is_stable_id(self.id.as_deref()) {
                    5.0
                } else {
                    1.0
                },
            ),
            (self.attr_name.as_deref(), 4.0),
            (
                Some(self.name.as_str()).filter(|name| !name.is_empty()),
                4.0,
            ),
            (self.label.as_deref(), 3.0),
            (self.placeholder.as_deref(), 3.0),
            (self.aria.as_deref(), 3.0),
            (self.text.as_deref(), 2.0),
            (self.context.as_deref(), 2.0),
            (self.href.as_deref(), 2.0),
            (self.kind.as_deref(), 1.0),
        ]
    }

    fn is_exact(&self, other: &Self) -> bool {
        self.role == other.role
            && same(&self.name, &other.name)
            && [
                (&self.testid, &other.testid),
                (&self.id, &other.id),
                (&self.attr_name, &other.attr_name),
            ]
            .iter()
            .all(|(want, got)| {
                want.as_deref()
                    .is_none_or(|want| got.as_deref().is_some_and(|got| same(want, got)))
            })
    }

    fn may_be(&self, other: &Self) -> bool {
        self.role == other.role
            || matches!((&self.testid, &other.testid), (Some(want), Some(got)) if same(want, got))
            || (is_stable_id(self.id.as_deref())
                && matches!((&self.id, &other.id), (Some(want), Some(got)) if same(want, got)))
    }

    fn score(&self, other: &Self) -> f64 {
        let mut total = 2.0;
        let mut matched = if self.role == other.role { 2.0 } else { 0.0 };
        if self.tag == other.tag {
            matched += 0.5;
        }
        total += 0.5;
        for ((want, weight), (got, _)) in self.signals().into_iter().zip(other.signals()) {
            let Some(want) = want else { continue };
            total += weight;
            matched += weight * got.map_or(0.0, |got| similarity(want, got));
        }
        matched / total
    }
}

pub fn locate(want: &Fingerprint, candidates: &[Candidate]) -> Result<Located, String> {
    let exact: Vec<&Candidate> = candidates
        .iter()
        .filter(|candidate| want.is_exact(&candidate.print))
        .collect();
    if let [only] = exact.as_slice() {
        return Ok(located(only, false));
    }
    let pool: Vec<&Candidate> = if exact.is_empty() {
        candidates
            .iter()
            .filter(|candidate| want.may_be(&candidate.print))
            .collect()
    } else {
        exact.clone()
    };
    let mut ranked: Vec<(f64, &Candidate)> = pool
        .into_iter()
        .map(|candidate| (want.score(&candidate.print), candidate))
        .collect();
    ranked.sort_by(|a, b| b.0.total_cmp(&a.0));
    match ranked.as_slice() {
        [] => Err(format!(
            "no element on the page looks like {}",
            want.describe()
        )),
        [(best, _), ..] if *best < MATCH => Err(format!(
            "no element on the page looks like {} (closest: {} at {:.0}%)",
            want.describe(),
            ranked[0].1.print.describe(),
            best * 100.0
        )),
        [(best, candidate), (second, other), ..] if best - second < MARGIN => Err(format!(
            "{} and {} both look like {}",
            candidate.element,
            other.element,
            want.describe()
        )),
        [(_, candidate), ..] => Ok(located(candidate, exact.is_empty())),
    }
}

fn located(candidate: &Candidate, is_healed: bool) -> Located {
    Located {
        element: candidate.element.clone(),
        print: candidate.print.clone(),
        is_healed,
    }
}

fn same(a: &str, b: &str) -> bool {
    normalize(a) == normalize(b)
}

fn normalize(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn words(text: &str) -> Vec<String> {
    text.split(|character: char| !character.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_lowercase)
        .collect()
}

fn similarity(want: &str, got: &str) -> f64 {
    if same(want, got) {
        return 1.0;
    }
    let (want, got) = (words(want), words(got));
    if want.is_empty() || got.is_empty() {
        return 0.0;
    }
    let shared = want.iter().filter(|word| got.contains(word)).count() as f64;
    let union = (want.len() + got.len()) as f64 - shared;
    0.6 * shared / union
}

fn is_stable_id(id: Option<&str>) -> bool {
    let Some(id) = id else { return false };
    let mut run = 0;
    for character in id.chars() {
        run = if character.is_ascii_digit() {
            run + 1
        } else {
            0
        };
        if run >= 3 {
            return false;
        }
    }
    !id.contains(':') && id.len() <= 40
}

pub fn element_of(step: &BrowserStep) -> Option<&str> {
    match step {
        BrowserStep::Click { element }
        | BrowserStep::DoubleClick { element }
        | BrowserStep::Hover { element }
        | BrowserStep::Fill { element, .. }
        | BrowserStep::Select { element, .. }
        | BrowserStep::Wait {
            until: BrowserWait::ElementGone(element),
            ..
        } => Some(element),
        BrowserStep::Type { element, .. }
        | BrowserStep::Scroll { element, .. }
        | BrowserStep::Extract { element, .. } => element.as_deref(),
        _ => None,
    }
}

pub fn with_element(step: &BrowserStep, reference: &str) -> BrowserStep {
    let mut step = step.clone();
    let slot = match &mut step {
        BrowserStep::Click { element }
        | BrowserStep::DoubleClick { element }
        | BrowserStep::Hover { element }
        | BrowserStep::Fill { element, .. }
        | BrowserStep::Select { element, .. }
        | BrowserStep::Wait {
            until: BrowserWait::ElementGone(element),
            ..
        } => Some(element),
        BrowserStep::Type { element, .. }
        | BrowserStep::Scroll { element, .. }
        | BrowserStep::Extract { element, .. } => element.as_mut(),
        _ => None,
    };
    if let Some(slot) = slot {
        reference.clone_into(slot);
    }
    step
}

pub fn label(step: &FlowStep) -> String {
    match &step.target {
        Some(target) => with_element(&step.step, &target.describe()).label(),
        None => step.step.label(),
    }
}

pub fn stays_on(origin: &str, steps: &[BrowserStep]) -> Result<(), String> {
    for (index, step) in steps.iter().enumerate() {
        if let BrowserStep::Navigate { url } | BrowserStep::TabNew { url: Some(url) } = step
            && self::origin(url).ok().as_deref() != Some(origin)
        {
            return Err(format!(
                "step {} ({}): a flow stays on {origin}; open other sites before running it",
                index + 1,
                step.label()
            ));
        }
    }
    Ok(())
}

pub fn no_secret_literals(steps: &[FlowStep]) -> Result<(), String> {
    for (index, flow_step) in steps.iter().enumerate() {
        let is_password = flow_step
            .target
            .as_ref()
            .is_some_and(|target| target.kind.as_deref() == Some("password"));
        if is_password
            && template_fields(&flow_step.step)
                .iter()
                .any(|text| !text.contains("{{"))
        {
            return Err(format!(
                "step {} ({}): give passwords as {{{{params}}}}; flows never store them",
                index + 1,
                label(flow_step)
            ));
        }
    }
    Ok(())
}

pub fn validate(
    name: &str,
    steps: &[BrowserStep],
    params: &BTreeMap<String, String>,
) -> Result<Vec<String>, String> {
    if name.trim().is_empty() || name.chars().count() > MAX_NAME {
        return Err(format!("a flow name is 1 to {MAX_NAME} characters"));
    }
    let mut used = Vec::new();
    for (index, step) in steps.iter().enumerate() {
        let fail = |reason: String| format!("step {} ({}): {reason}", index + 1, step.label());
        if let BrowserStep::Navigate { url } | BrowserStep::TabNew { url: Some(url) } = step
            && url.contains("{{")
        {
            return Err(fail(
                "addresses cannot take {{params}}; navigate to a fixed address and fill the value"
                    .to_owned(),
            ));
        }
        for text in template_fields(step) {
            for param in placeholders(text).map_err(fail)? {
                if !params.contains_key(&param) {
                    return Err(fail(format!("give a value for {{{{{param}}}}} in params")));
                }
                if !used.contains(&param) {
                    used.push(param);
                }
            }
        }
    }
    Ok(used)
}

fn template_fields(step: &BrowserStep) -> Vec<&str> {
    match step {
        BrowserStep::Fill { value, .. } | BrowserStep::Select { value, .. } => vec![value],
        BrowserStep::Type { text, .. } => vec![text],
        _ => Vec::new(),
    }
}

fn placeholders(text: &str) -> Result<Vec<String>, String> {
    let mut found = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find("{{") {
        let after = &rest[start + 2..];
        let end = after
            .find("}}")
            .ok_or_else(|| format!("{text:?} opens {{{{ without closing it"))?;
        let name = after[..end].trim();
        if name.is_empty()
            || !name
                .chars()
                .all(|character| character.is_ascii_alphanumeric() || character == '_')
        {
            return Err(format!(
                "{{{{{name}}}}} is not a param name (letters, digits and _)"
            ));
        }
        found.push(name.to_owned());
        rest = &after[end + 2..];
    }
    Ok(found)
}

pub fn fill_in(
    step: &BrowserStep,
    params: &BTreeMap<String, String>,
) -> Result<BrowserStep, String> {
    let mut step = step.clone();
    match &mut step {
        BrowserStep::Fill { value, .. } | BrowserStep::Select { value, .. } => {
            *value = render(value, params)?
        }
        BrowserStep::Type { text, .. } => *text = render(text, params)?,
        _ => {}
    }
    Ok(step)
}

fn render(text: &str, params: &BTreeMap<String, String>) -> Result<String, String> {
    placeholders(text)?;
    let mut out = String::new();
    let mut rest = text;
    while let Some(start) = rest.find("{{") {
        let after = &rest[start + 2..];
        let end = after.find("}}").unwrap_or(after.len());
        let name = after[..end].trim();
        let value = params
            .get(name)
            .ok_or_else(|| format!("this flow needs params.{name}"))?;
        out.push_str(&rest[..start]);
        out.push_str(value);
        rest = after.get(end + 2..).unwrap_or_default();
    }
    out.push_str(rest);
    Ok(out)
}

pub fn origin(url: &str) -> Result<String, String> {
    let parsed = url::Url::parse(url)
        .map_err(|error| format!("the page address {url:?} is not understood: {error}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("flows are saved per web site; open an http or https page first".to_owned());
    }
    Ok(parsed.origin().ascii_serialization())
}

pub fn path(bot_dir: &Path) -> PathBuf {
    bot_dir.join(FILE)
}

pub struct Store {
    connection: Connection,
}

impl Store {
    pub fn open(path: &Path) -> Result<Self, DisplayError> {
        if let Some(dir) = path.parent() {
            files::create_private_dir(dir)?;
        }
        let connection = Connection::open(path).map_err(stored)?;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
            .map_err(|error| DisplayError::Failed(format!("flow store: {error}")))?;
        connection
            .execute_batch(
                "PRAGMA journal_mode = WAL;
                 CREATE TABLE IF NOT EXISTS flows (
                     origin TEXT NOT NULL,
                     name TEXT NOT NULL,
                     steps TEXT NOT NULL,
                     params TEXT NOT NULL,
                     created_ms INTEGER NOT NULL,
                     used_ms INTEGER NOT NULL,
                     runs INTEGER NOT NULL DEFAULT 0,
                     heals INTEGER NOT NULL DEFAULT 0,
                     PRIMARY KEY (origin, name)
                 );",
            )
            .map_err(stored)?;
        Ok(Self { connection })
    }

    pub fn save(&self, origin: &str, name: &str, flow: &Flow) -> Result<(), DisplayError> {
        let count: i64 = self
            .connection
            .query_row(
                "SELECT COUNT(*) FROM flows WHERE origin = ?1 AND name != ?2",
                params![origin, name],
                |row| row.get(0),
            )
            .map_err(stored)?;
        if count >= MAX_FLOWS {
            return Err(DisplayError::InvalidAction(format!(
                "{origin} already has {MAX_FLOWS} flows; delete one first"
            )));
        }
        let now = now_ms();
        self.connection
            .execute(
                "INSERT INTO flows (origin, name, steps, params, created_ms, used_ms)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?5)
                 ON CONFLICT (origin, name) DO UPDATE SET
                     steps = excluded.steps, params = excluded.params,
                     created_ms = excluded.created_ms, used_ms = excluded.used_ms,
                     runs = 0, heals = 0",
                params![origin, name, json(&flow.steps)?, json(&flow.params)?, now],
            )
            .map_err(stored)?;
        Ok(())
    }

    pub fn get(&self, origin: &str, name: &str) -> Result<Option<Flow>, DisplayError> {
        let row: Option<(String, String)> = self
            .connection
            .query_row(
                "SELECT steps, params FROM flows WHERE origin = ?1 AND name = ?2",
                params![origin, name],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(stored)?;
        row.map(|(steps, params)| {
            Ok(Flow {
                steps: parse(&steps)?,
                params: parse(&params)?,
            })
        })
        .transpose()
    }

    pub fn ran(
        &self,
        origin: &str,
        name: &str,
        steps: &[FlowStep],
        heals: usize,
    ) -> Result<(), DisplayError> {
        self.connection
            .execute(
                "UPDATE flows SET steps = ?3, used_ms = ?4, runs = runs + 1, heals = heals + ?5
                 WHERE origin = ?1 AND name = ?2",
                params![origin, name, json(&steps)?, now_ms(), heals as i64],
            )
            .map_err(stored)?;
        Ok(())
    }

    pub fn list(&self, origin: &str) -> Result<Vec<Summary>, DisplayError> {
        let mut statement = self
            .connection
            .prepare("SELECT name, steps, params, runs, heals FROM flows WHERE origin = ?1 ORDER BY used_ms DESC")
            .map_err(stored)?;
        let rows = statement
            .query_map(params![origin], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            })
            .map_err(stored)?;
        rows.map(|row| {
            let (name, steps, params, runs, heals) = row.map_err(stored)?;
            Ok(Summary {
                name,
                steps: parse::<Vec<FlowStep>>(&steps)?.len(),
                params: parse(&params)?,
                runs,
                heals,
            })
        })
        .collect()
    }

    pub fn delete(&self, origin: &str, name: &str) -> Result<bool, DisplayError> {
        self.connection
            .execute(
                "DELETE FROM flows WHERE origin = ?1 AND name = ?2",
                params![origin, name],
            )
            .map(|deleted| deleted > 0)
            .map_err(stored)
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| {
            i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX)
        })
}

fn json<T: Serialize>(value: &T) -> Result<String, DisplayError> {
    serde_json::to_string(value)
        .map_err(|error| DisplayError::Failed(format!("flow not stored: {error}")))
}

fn parse<T: for<'de> Deserialize<'de>>(text: &str) -> Result<T, DisplayError> {
    serde_json::from_str(text)
        .map_err(|error| DisplayError::Failed(format!("saved flow not understood: {error}")))
}

fn stored(error: rusqlite::Error) -> DisplayError {
    DisplayError::Failed(format!("flow store: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn print(role: &str, name: &str) -> Fingerprint {
        Fingerprint {
            role: role.to_owned(),
            name: name.to_owned(),
            tag: if role == "textbox" { "input" } else { "button" }.to_owned(),
            ..Fingerprint::default()
        }
    }

    fn candidate(element: &str, print: Fingerprint) -> Candidate {
        Candidate {
            element: element.to_owned(),
            print,
        }
    }

    fn search_box() -> Fingerprint {
        Fingerprint {
            attr_name: Some("q".to_owned()),
            placeholder: Some("Search products".to_owned()),
            id: Some("search".to_owned()),
            context: Some("form search".to_owned()),
            ..print("textbox", "Search products")
        }
    }

    #[test]
    fn an_unchanged_element_matches_exactly_without_healing() {
        let found = locate(
            &search_box(),
            &[
                candidate("e1", print("button", "Search")),
                candidate("e2", search_box()),
            ],
        )
        .unwrap();
        assert_eq!((found.element.as_str(), found.is_healed), ("e2", false));
    }

    #[test]
    fn a_drifted_element_heals_to_the_best_ranked_signal() {
        let drifted = Fingerprint {
            id: Some("search-v2".to_owned()),
            name: "Search all products".to_owned(),
            placeholder: Some("Search all products".to_owned()),
            ..search_box()
        };
        let found = locate(
            &search_box(),
            &[
                candidate("e7", print("textbox", "Email")),
                candidate("e8", drifted.clone()),
                candidate("e9", print("button", "Search")),
            ],
        )
        .unwrap();
        assert_eq!(
            found,
            Located {
                element: "e8".to_owned(),
                print: drifted,
                is_healed: true
            }
        );
    }

    #[test]
    fn nothing_close_enough_fails_with_the_closest_candidate() {
        let error = locate(
            &search_box(),
            &[
                candidate("e3", print("textbox", "Email")),
                candidate("e4", print("button", "Search")),
            ],
        )
        .unwrap_err();
        assert!(error.starts_with("no element on the page looks like textbox \"Search products\" in form search (closest: textbox \"Email\""), "{error}");
    }

    #[test]
    fn two_equally_good_matches_are_refused_as_ambiguous() {
        let delete = print("button", "Delete");
        let error = locate(
            &delete,
            &[
                candidate("e1", delete.clone()),
                candidate("e2", delete.clone()),
            ],
        )
        .unwrap_err();
        assert_eq!(error, "e1 and e2 both look like button \"Delete\"");
        let row = |context: &str| Fingerprint {
            context: Some(context.to_owned()),
            ..delete.clone()
        };
        let found = locate(
            &row("form invoice 7"),
            &[
                candidate("e1", row("form invoice 3")),
                candidate("e2", row("form invoice 7")),
            ],
        )
        .unwrap();
        assert_eq!((found.element.as_str(), found.is_healed), ("e2", false));
    }

    #[test]
    fn a_different_role_only_matches_on_a_stable_identity() {
        let link = Fingerprint {
            testid: Some("checkout".to_owned()),
            ..print("link", "Checkout")
        };
        let button = Fingerprint {
            testid: Some("checkout".to_owned()),
            ..print("button", "Checkout")
        };
        assert!(locate(&link, &[candidate("e5", button)]).is_ok_and(|found| found.is_healed));
        assert!(
            locate(
                &print("link", "Checkout"),
                &[candidate("e5", print("button", "Checkout"))]
            )
            .is_err()
        );
    }

    #[test]
    fn generated_ids_weigh_little() {
        assert!(is_stable_id(Some("search")));
        assert!(!is_stable_id(Some(":r12:")));
        assert!(!is_stable_id(Some("ember1234")));
        assert!(!is_stable_id(None));
    }

    #[test]
    fn params_fill_text_fields_and_never_addresses() {
        let params = BTreeMap::from([("query".to_owned(), "rust {{x}}".to_owned())]);
        let fill = BrowserStep::Fill {
            element: "e1".to_owned(),
            value: "find {{ query }} now".to_owned(),
        };
        assert_eq!(
            validate("search", std::slice::from_ref(&fill), &params),
            Ok(vec!["query".to_owned()])
        );
        assert_eq!(
            fill_in(&fill, &params),
            Ok(BrowserStep::Fill {
                element: "e1".to_owned(),
                value: "find rust {{x}} now".to_owned(),
            })
        );
        assert_eq!(
            fill_in(&fill, &BTreeMap::new()),
            Err("this flow needs params.query".to_owned())
        );
        let navigate = BrowserStep::Navigate {
            url: "https://{{host}}/".to_owned(),
        };
        assert!(
            validate("search", &[navigate], &params)
                .unwrap_err()
                .contains("addresses cannot take")
        );
        assert!(
            validate("search", std::slice::from_ref(&fill), &BTreeMap::new())
                .unwrap_err()
                .contains("give a value for {{query}}")
        );
        assert!(validate("", &[], &params).is_err());
        let broken = BrowserStep::Type {
            element: None,
            text: "{{query".to_owned(),
        };
        assert!(
            validate("search", &[broken], &params)
                .unwrap_err()
                .contains("without closing it")
        );
    }

    #[test]
    fn flows_stay_on_their_site_and_never_keep_passwords() {
        let navigate = |url: &str| BrowserStep::Navigate {
            url: url.to_owned(),
        };
        assert_eq!(
            stays_on(
                "https://shop.example",
                &[navigate("https://shop.example/cart")]
            ),
            Ok(())
        );
        for elsewhere in [
            "https://other.example/",
            "http://shop.example/",
            "http://127.0.0.1/",
        ] {
            assert!(
                stays_on(
                    "https://shop.example",
                    &[BrowserStep::Back, navigate(elsewhere)]
                )
                .unwrap_err()
                .starts_with("step 2 (navigate "),
                "{elsewhere}"
            );
        }
        let password = Fingerprint {
            kind: Some("password".to_owned()),
            ..print("textbox", "Password")
        };
        let fill = |value: &str| FlowStep {
            step: BrowserStep::Fill {
                element: "e4".to_owned(),
                value: value.to_owned(),
            },
            target: Some(password.clone()),
        };
        assert_eq!(no_secret_literals(&[fill("{{password}}")]), Ok(()));
        assert_eq!(
            no_secret_literals(&[fill("hunter2")]),
            Err("step 1 (fill textbox \"Password\"): give passwords as {{params}}; flows never store them".to_owned())
        );
    }

    #[test]
    fn steps_swap_their_element_ref() {
        let step = BrowserStep::Scroll {
            direction: mango_protocol::bots::ScrollDirection::Down,
            amount: None,
            element: Some("e3".to_owned()),
        };
        assert_eq!(element_of(&step), Some("e3"));
        assert_eq!(element_of(&with_element(&step, "e40")), Some("e40"));
        assert_eq!(element_of(&BrowserStep::Back), None);
        let labelled = label(&FlowStep {
            step: BrowserStep::Select {
                element: "e3".to_owned(),
                value: "e3".to_owned(),
            },
            target: Some(print("combobox", "Size")),
        });
        assert_eq!(labelled, "select \"e3\" in combobox \"Size\"");
    }

    #[test]
    fn flows_are_stored_per_origin_and_updated_after_a_run() {
        let dir =
            std::env::temp_dir().join(format!("mango-flows-{}-{}", std::process::id(), now_ms()));
        let store = Store::open(&path(&dir)).unwrap();
        let flow = Flow {
            steps: vec![FlowStep {
                step: BrowserStep::Click {
                    element: "e1".to_owned(),
                },
                target: Some(print("button", "Buy")),
            }],
            params: vec!["query".to_owned()],
        };
        store.save("https://shop.example", "buy", &flow).unwrap();
        assert_eq!(
            store.get("https://shop.example", "buy").unwrap(),
            Some(flow.clone())
        );
        assert_eq!(store.get("https://other.example", "buy").unwrap(), None);
        let mut healed = flow.steps.clone();
        healed[0].target = Some(print("button", "Buy now"));
        store
            .ran("https://shop.example", "buy", &healed, 1)
            .unwrap();
        let reopened = Store::open(&path(&dir)).unwrap();
        assert_eq!(
            reopened
                .get("https://shop.example", "buy")
                .unwrap()
                .unwrap()
                .steps,
            healed
        );
        assert_eq!(
            reopened.list("https://shop.example").unwrap(),
            vec![Summary {
                name: "buy".to_owned(),
                steps: 1,
                params: vec!["query".to_owned()],
                runs: 1,
                heals: 1
            }]
        );
        assert!(reopened.delete("https://shop.example", "buy").unwrap());
        assert!(!reopened.delete("https://shop.example", "buy").unwrap());
        assert_eq!(
            origin("https://shop.example/cart?x=1"),
            Ok("https://shop.example".to_owned())
        );
        assert!(origin("about:blank").is_err());
        assert_eq!(
            std::fs::metadata(path(&dir)).unwrap().permissions().mode() & 0o777,
            0o600
        );
        std::fs::remove_dir_all(dir).unwrap();
    }
}
