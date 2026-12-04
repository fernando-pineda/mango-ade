use std::time::{SystemTime, UNIX_EPOCH};

use chrono::{Datelike, Local, NaiveDate, NaiveDateTime, TimeDelta, TimeZone, Timelike};
use mango_protocol::bots::Schedule;

pub(crate) const MIN_INTERVAL_SECS: u64 = 60;
pub(crate) const MAX_INTERVAL_SECS: u64 = 366 * 24 * 60 * 60;
pub(crate) const SCHEDULE_TOOLS: &[&str] = &[
    "schedule_list",
    "schedule_create",
    "schedule_update",
    "schedule_delete",
    "schedule_run",
];
const SEARCH_DAYS: i64 = 366 * 8;
const MONTHS: &[&str] = &[
    "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
];
const WEEKDAYS: &[&str] = &["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Due {
    Waiting,
    Run(u64),
    Missed(u64),
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Cron {
    minutes: u64,
    hours: u64,
    days: u64,
    months: u64,
    weekdays: u64,
    any_day: bool,
    any_weekday: bool,
}

pub(crate) fn validate(schedule: Schedule) -> Result<Schedule, String> {
    match schedule {
        Schedule::Manual => Ok(Schedule::Manual),
        Schedule::Every { secs } if secs < MIN_INTERVAL_SECS => Err(format!(
            "interval must be at least {MIN_INTERVAL_SECS} seconds"
        )),
        Schedule::Every { secs } if secs > MAX_INTERVAL_SECS => Err(format!(
            "interval must be at most {MAX_INTERVAL_SECS} seconds"
        )),
        Schedule::Every { secs } => Ok(Schedule::Every { secs }),
        Schedule::Cron(expression) => {
            let normalized = expression.split_whitespace().collect::<Vec<_>>().join(" ");
            Cron::parse(&normalized)?;
            Ok(Schedule::Cron(normalized))
        }
    }
}

pub(crate) fn upcoming(schedule: &Schedule, enabled: bool, anchor_ms: u64) -> Option<u64> {
    let now_ms = u64::try_from(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_millis(),
    )
    .ok()?;
    enabled
        .then(|| next_slot(&Local, schedule, anchor_ms, now_ms))
        .flatten()
}

pub(crate) fn due<Tz: TimeZone>(
    zone: &Tz,
    schedule: &Schedule,
    anchor_ms: u64,
    now_ms: u64,
    grace_ms: u64,
) -> Due {
    match latest_slot(zone, schedule, anchor_ms, now_ms) {
        None => Due::Waiting,
        Some(slot) if now_ms.saturating_sub(slot) > grace_ms => Due::Missed(slot),
        Some(slot) => Due::Run(slot),
    }
}

pub(crate) fn latest_slot<Tz: TimeZone>(
    zone: &Tz,
    schedule: &Schedule,
    anchor_ms: u64,
    now_ms: u64,
) -> Option<u64> {
    if now_ms <= anchor_ms {
        return None;
    }
    match schedule {
        Schedule::Manual => None,
        Schedule::Every { secs } => {
            let period = secs.max(&MIN_INTERVAL_SECS).saturating_mul(1000);
            let steps = (now_ms - anchor_ms) / period;
            (steps > 0).then(|| anchor_ms + steps * period)
        }
        Schedule::Cron(expression) => Cron::parse(expression)
            .ok()?
            .latest(zone, anchor_ms, now_ms),
    }
}

pub(crate) fn next_slot<Tz: TimeZone>(
    zone: &Tz,
    schedule: &Schedule,
    anchor_ms: u64,
    now_ms: u64,
) -> Option<u64> {
    match schedule {
        Schedule::Manual => None,
        Schedule::Every { secs } => {
            let period = secs.max(&MIN_INTERVAL_SECS).saturating_mul(1000);
            let steps = now_ms.saturating_sub(anchor_ms) / period;
            Some(anchor_ms.saturating_add((steps + 1).saturating_mul(period)))
        }
        Schedule::Cron(expression) => Cron::parse(expression)
            .ok()?
            .next(zone, anchor_ms.max(now_ms)),
    }
}

impl Cron {
    fn parse(expression: &str) -> Result<Self, String> {
        let expanded = match expression.trim().to_ascii_lowercase().as_str() {
            "@yearly" | "@annually" => "0 0 1 1 *".to_owned(),
            "@monthly" => "0 0 1 * *".to_owned(),
            "@weekly" => "0 0 * * 0".to_owned(),
            "@daily" | "@midnight" => "0 0 * * *".to_owned(),
            "@hourly" => "0 * * * *".to_owned(),
            other => other.to_owned(),
        };
        let fields: Vec<&str> = expanded.split_whitespace().collect();
        let [minute, hour, day, month, weekday] = fields.as_slice() else {
            return Err(format!(
                "cron needs 5 fields (minute hour day month weekday), got {:?}",
                expression.trim()
            ));
        };
        let weekdays = field(weekday, 0, 7, WEEKDAYS, 0, "weekday")?;
        Ok(Self {
            minutes: field(minute, 0, 59, &[], 0, "minute")?,
            hours: field(hour, 0, 23, &[], 0, "hour")?,
            days: field(day, 1, 31, &[], 0, "day")?,
            months: field(month, 1, 12, MONTHS, 1, "month")?,
            weekdays: (weekdays | (weekdays >> 7)) & 0x7f,
            any_day: day.starts_with('*'),
            any_weekday: weekday.starts_with('*'),
        })
    }

    fn day_matches(&self, date: NaiveDate) -> bool {
        if !has(self.months, date.month()) {
            return false;
        }
        let day = has(self.days, date.day());
        let weekday = has(self.weekdays, date.weekday().num_days_from_sunday());
        if self.any_day || self.any_weekday {
            day && weekday
        } else {
            day || weekday
        }
    }

    fn latest<Tz: TimeZone>(&self, zone: &Tz, after_ms: u64, now_ms: u64) -> Option<u64> {
        let floor = local(zone, after_ms)? - TimeDelta::days(1);
        let mut at = minute_of(local(zone, now_ms)?);
        let limit = floor.max(at - TimeDelta::days(SEARCH_DAYS));
        while at > limit {
            if !self.day_matches(at.date()) {
                at = at.date().and_hms_opt(0, 0, 0)? - TimeDelta::minutes(1);
            } else if !has(self.hours, at.hour()) {
                at = at.with_minute(0)? - TimeDelta::minutes(1);
            } else if !has(self.minutes, at.minute()) {
                at -= TimeDelta::minutes(1);
            } else {
                if let Some(ms) = instant(zone, at) {
                    if ms <= after_ms {
                        return None;
                    }
                    if ms <= now_ms {
                        return Some(ms);
                    }
                }
                at -= TimeDelta::minutes(1);
            }
        }
        None
    }

    fn next<Tz: TimeZone>(&self, zone: &Tz, after_ms: u64) -> Option<u64> {
        let mut at = minute_of(local(zone, after_ms)?) + TimeDelta::minutes(1);
        let limit = at + TimeDelta::days(SEARCH_DAYS);
        while at < limit {
            if !self.day_matches(at.date()) {
                at = at.date().succ_opt()?.and_hms_opt(0, 0, 0)?;
            } else if !has(self.hours, at.hour()) {
                at = at.with_minute(0)? + TimeDelta::hours(1);
            } else if !has(self.minutes, at.minute()) {
                at += TimeDelta::minutes(1);
            } else {
                if let Some(ms) = instant(zone, at).filter(|ms| *ms > after_ms) {
                    return Some(ms);
                }
                at += TimeDelta::minutes(1);
            }
        }
        None
    }
}

fn field(
    spec: &str,
    min: u32,
    max: u32,
    names: &[&str],
    name_base: u32,
    label: &str,
) -> Result<u64, String> {
    let invalid = || format!("invalid cron {label} field {spec:?}");
    let value = |text: &str| -> Result<u32, String> {
        let parsed = match names.iter().position(|name| *name == text) {
            Some(index) => u32::try_from(index).map_err(|_| invalid())? + name_base,
            None => text.parse::<u32>().map_err(|_| invalid())?,
        };
        if (min..=max).contains(&parsed) {
            Ok(parsed)
        } else {
            Err(invalid())
        }
    };
    let mut mask = 0u64;
    for item in spec.split(',') {
        let (range, step) = match item.split_once('/') {
            Some((range, step)) => (range, step.parse::<u32>().map_err(|_| invalid())?),
            None => (item, 1),
        };
        if step == 0 {
            return Err(invalid());
        }
        let (start, end) = match range {
            "*" => (min, max),
            _ => match range.split_once('-') {
                Some((start, end)) => (value(start)?, value(end)?),
                None if item.contains('/') => (value(range)?, max),
                None => {
                    let single = value(range)?;
                    (single, single)
                }
            },
        };
        if start > end {
            return Err(invalid());
        }
        for bit in (start..=end).step_by(step as usize) {
            mask |= 1 << bit;
        }
    }
    Ok(mask)
}

fn has(mask: u64, value: u32) -> bool {
    mask & (1 << value) != 0
}

fn minute_of(at: NaiveDateTime) -> NaiveDateTime {
    at.with_second(0)
        .and_then(|at| at.with_nanosecond(0))
        .unwrap_or(at)
}

fn local<Tz: TimeZone>(zone: &Tz, ms: u64) -> Option<NaiveDateTime> {
    zone.timestamp_millis_opt(i64::try_from(ms).ok()?)
        .single()
        .map(|at| at.naive_local())
}

fn instant<Tz: TimeZone>(zone: &Tz, at: NaiveDateTime) -> Option<u64> {
    let ms = zone.from_local_datetime(&at).earliest()?.timestamp_millis();
    u64::try_from(ms).ok()
}

#[cfg(test)]
mod tests {
    use chrono::{FixedOffset, Utc};

    use super::*;

    const MINUTE: u64 = 60_000;
    const HOUR: u64 = 60 * MINUTE;

    fn at(text: &str) -> u64 {
        u64::try_from(
            NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M")
                .unwrap()
                .and_utc()
                .timestamp_millis(),
        )
        .unwrap()
    }

    fn cron(expression: &str) -> Schedule {
        Schedule::Cron(expression.to_owned())
    }

    #[test]
    fn validate_normalizes_cron_and_rejects_bad_schedules() {
        assert_eq!(
            validate(cron("  0   9 * *  mon-fri ")),
            Ok(cron("0 9 * * mon-fri"))
        );
        for bad in [
            "61 * * * *",
            "* * *",
            "* 24 * * *",
            "*/0 * * * *",
            "0 0 0 * *",
            "0 0 * 13 *",
            "5-1 * * * *",
            "0 0 * * fun",
        ] {
            assert!(validate(cron(bad)).is_err(), "{bad}");
        }
        assert!(validate(Schedule::Every { secs: 59 }).is_err());
        assert!(
            validate(Schedule::Every {
                secs: MAX_INTERVAL_SECS + 1
            })
            .is_err()
        );
        assert_eq!(
            validate(Schedule::Every { secs: 60 }),
            Ok(Schedule::Every { secs: 60 })
        );
        assert_eq!(validate(cron("@daily")), Ok(cron("@daily")));
    }

    #[test]
    fn cron_finds_latest_and_next_weekday_slot() {
        let schedule = cron("0 9 * * mon-fri");
        let friday_noon = at("2026-12-04 12:00");
        assert_eq!(
            latest_slot(&Utc, &schedule, 0, friday_noon),
            Some(at("2026-12-04 09:00"))
        );
        assert_eq!(
            next_slot(&Utc, &schedule, 0, friday_noon),
            Some(at("2026-12-07 09:00"))
        );
        assert_eq!(
            latest_slot(&Utc, &schedule, at("2026-12-04 09:00"), friday_noon),
            None
        );
    }

    #[test]
    fn cron_steps_lists_names_and_day_or_weekday_rule() {
        let schedule = cron("*/15 8-10 * * *");
        assert_eq!(
            next_slot(&Utc, &schedule, 0, at("2026-12-04 10:50")),
            Some(at("2026-12-05 08:00"))
        );
        assert_eq!(
            latest_slot(&Utc, &schedule, 0, at("2026-12-04 09:44")),
            Some(at("2026-12-04 09:30"))
        );
        let either = cron("0 0 13 * fri");
        assert_eq!(
            next_slot(&Utc, &either, 0, at("2026-12-04 12:00")),
            Some(at("2026-12-11 00:00"))
        );
        assert_eq!(
            next_slot(&Utc, &either, 0, at("2026-12-11 12:00")),
            Some(at("2026-12-13 00:00"))
        );
        let sunday = cron("30 6 * jan 7");
        assert_eq!(
            next_slot(&Utc, &sunday, 0, at("2026-12-04 12:00")),
            Some(at("2027-01-03 06:30"))
        );
        assert_eq!(
            next_slot(&Utc, &cron("0 0 29 2 *"), 0, at("2026-12-04 12:00")),
            Some(at("2028-02-29 00:00"))
        );
    }

    #[test]
    fn cron_uses_the_given_time_zone() {
        let zone = FixedOffset::west_opt(6 * 3600).unwrap();
        assert_eq!(
            next_slot(&zone, &cron("0 9 * * *"), 0, at("2026-12-04 12:00")),
            Some(at("2026-12-04 15:00"))
        );
    }

    #[test]
    fn interval_slots_stay_aligned_to_the_anchor() {
        let schedule = Schedule::Every { secs: 3600 };
        let anchor = at("2026-12-04 08:10");
        assert_eq!(
            latest_slot(&Utc, &schedule, anchor, anchor + 59 * MINUTE),
            None
        );
        assert_eq!(
            latest_slot(&Utc, &schedule, anchor, anchor + 3 * HOUR + 5 * MINUTE),
            Some(anchor + 3 * HOUR)
        );
        assert_eq!(
            next_slot(&Utc, &schedule, anchor, anchor + 3 * HOUR + 5 * MINUTE),
            Some(anchor + 4 * HOUR)
        );
    }

    #[test]
    fn due_runs_once_per_slot_and_skips_missed_slots_without_burst() {
        let schedule = Schedule::Every { secs: 3600 };
        let anchor = at("2026-12-04 08:00");
        let grace = 2 * MINUTE;
        assert_eq!(
            due(&Utc, &schedule, anchor, anchor + 30 * MINUTE, grace),
            Due::Waiting
        );
        let slot = anchor + HOUR;
        assert_eq!(
            due(&Utc, &schedule, anchor, slot + 20_000, grace),
            Due::Run(slot)
        );
        assert_eq!(
            due(&Utc, &schedule, slot, slot + 40_000, grace),
            Due::Waiting
        );
        let after_downtime = anchor + 5 * HOUR + 30 * MINUTE;
        assert_eq!(
            due(&Utc, &schedule, slot, after_downtime, grace),
            Due::Missed(anchor + 5 * HOUR)
        );
        assert_eq!(
            due(&Utc, &schedule, anchor + 5 * HOUR, after_downtime, grace),
            Due::Waiting
        );
        assert_eq!(
            due(&Utc, &cron("0 * * * *"), anchor, after_downtime, grace),
            Due::Missed(anchor + 5 * HOUR)
        );
        assert_eq!(
            due(&Utc, &Schedule::Manual, anchor, after_downtime, grace),
            Due::Waiting
        );
    }
}
