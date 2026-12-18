use jiff::tz::TimeZone;
use jiff::{Span, Timestamp};
use serde_json::{Value, json};

use crate::eval::merge_object;
use crate::schema::{Every, Reset};

const WEEKDAYS: [&str; 7] = [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
];
const MONTHS: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];

pub fn zone(spec: &Value) -> TimeZone {
    spec.get("timezone")
        .and_then(Value::as_str)
        .and_then(|name| TimeZone::get(name).ok())
        .unwrap_or_else(TimeZone::system)
}

pub fn now_scope(at_ms: u64, zone: &TimeZone) -> Value {
    let Some(now) = timestamp(at_ms) else {
        return Value::Null;
    };
    let local = now.to_zoned_datetime(zone.clone());
    let date = local.date();
    let weekday = WEEKDAYS[date.weekday().to_monday_zero_offset() as usize];
    let month = MONTHS[(date.month() - 1) as usize];
    json!({
        "date": format!("{:04}-{:02}-{:02}", date.year(), date.month(), date.day()),
        "year": date.year(),
        "month": date.month(),
        "day": date.day(),
        "weekday": date.weekday().to_monday_zero_offset(),
        "weekday_name": weekday,
        "weekday_short": &weekday[..3],
        "month_name": month,
        "month_short": &month[..3],
        "hour": local.hour(),
        "days_in_month": date.days_in_month(),
    })
}

pub const UPCOMING: usize = 8;

pub struct Boundaries {
    pub last: Option<u64>,
    pub upcoming: Vec<u64>,
}

pub fn boundaries(reset: &Reset, zone: &TimeZone, now_ms: u64) -> Option<Boundaries> {
    let now = timestamp(now_ms)?;
    let (hour, minute) = reset.clock()?;
    let today = now.to_zoned_datetime(zone.clone()).date();
    let first = match reset.every {
        Every::Day => today,
        Every::Week => {
            let start = reset.week_start.unwrap_or_default().monday_offset();
            let ahead = (start - today.weekday().to_monday_zero_offset()).rem_euclid(7);
            today.checked_add(Span::new().days(ahead)).ok()?
        }
        Every::Month => today.first_of_month(),
    };
    let mut date = first.checked_sub(step(reset.every)).ok()?;
    let mut found = Boundaries {
        last: None,
        upcoming: Vec::with_capacity(UPCOMING),
    };
    while found.upcoming.len() < UPCOMING {
        let boundary = date
            .at(hour, minute, 0, 0)
            .to_zoned_datetime(zone.clone())
            .ok()?
            .timestamp();
        let at = u64::try_from(boundary.as_millisecond()).ok();
        if boundary > now {
            found.upcoming.push(at?);
        } else {
            found.last = at;
        }
        date = date.checked_add(step(reset.every)).ok()?;
    }
    Some(found)
}

fn step(every: Every) -> Span {
    match every {
        Every::Day => Span::new().days(1),
        Every::Week => Span::new().weeks(1),
        Every::Month => Span::new().months(1),
    }
}

fn timestamp(ms: u64) -> Option<Timestamp> {
    Timestamp::from_millisecond(i64::try_from(ms).ok()?).ok()
}

fn rule(spec: &Value) -> Option<Reset> {
    spec.get("reset")
        .filter(|reset| !reset.is_null())
        .and_then(|reset| serde_json::from_value(reset.clone()).ok())
}

pub fn due_at(spec: &Value) -> Option<u64> {
    rule(spec).and_then(|reset| reset.upcoming.first().copied())
}

pub fn schedule(spec: &mut Value, now_ms: u64) {
    let Some(reset) = rule(spec) else {
        return;
    };
    let upcoming = boundaries(&reset, &zone(spec), now_ms)
        .map(|found| found.upcoming)
        .unwrap_or_default();
    if let Some(Value::Object(map)) = spec.get_mut("reset") {
        map.insert("upcoming".to_owned(), Value::from(upcoming));
    }
}

pub fn roll(spec: &mut Value, now_ms: u64) -> bool {
    let Some(reset) = rule(spec) else {
        return false;
    };
    if reset.upcoming.first().is_none_or(|at| *at > now_ms) {
        return false;
    }
    let found = boundaries(&reset, &zone(spec), now_ms);
    if found.is_some() {
        merge_object(&mut spec["state"], reset.state);
    }
    if let Some(Value::Object(map)) = spec.get_mut("reset") {
        let (last, upcoming) = found.map_or((reset.last_at, Vec::new()), |found| {
            (found.last, found.upcoming)
        });
        map.insert("upcoming".to_owned(), Value::from(upcoming));
        match last {
            Some(at) => map.insert("last_at".to_owned(), Value::from(at)),
            None => map.remove("last_at"),
        };
    }
    true
}
