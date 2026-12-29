//! Calendar and interval schedule engine for background routines.
//!
//! Semantics match Go's `internal/schedule`:
//! - Missing DST wall times (spring-forward gaps) are skipped.
//! - Repeated DST wall times (fall-back overlaps) use the earlier instant.
//! - Intervals preserve phase from their previous deadline anchor.

use jiff::civil::{Date, DateTime, Time, Weekday};
use jiff::tz::{Disambiguation, TimeZone};
use jiff::{Timestamp, ToSpan};
use serde::{Deserialize, Serialize};

pub const MIN_INTERVAL_MINUTES: u32 = 5;
pub const MAX_INTERVAL_MINUTES: u32 = 7 * 1440;
pub const MAX_PREVIEW_COUNT: usize = 10;
const DAY_MS: i64 = 86_400_000;
const WEEK_MS: i64 = 7 * DAY_MS;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleRule {
    pub kind: String,
    pub zone: String,
    #[serde(default)]
    pub minute: u16,
    #[serde(default)]
    pub weekdays: Vec<u8>,
    #[serde(default)]
    pub month_day: u8,
    #[serde(default)]
    pub interval: u32,
    #[serde(default)]
    pub skip_missed: bool,
}

impl ScheduleRule {
    /// Parses either a JSON-encoded `ScheduleRule` or a compact human expression:
    /// - `daily HH:MM`
    /// - `weekdays HH:MM`
    /// - `weekly mon,wed,fri HH:MM` (or `weekly 1,3,5 HH:MM`, Sunday=0)
    /// - `monthly DD HH:MM`
    /// - `every Nm` / `every Nh` / `interval N`
    pub fn parse(raw: &str, timezone: &str, missed_run_policy: &str) -> Result<Self, String> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err("schedule is required".into());
        }
        let skip_missed = match missed_run_policy.trim() {
            "" | "coalesce" | "catch_up_once" => false,
            "skip" => true,
            _ => return Err("missed_run_policy must be 'coalesce' or 'skip'".into()),
        };
        let default_zone = if timezone.trim().is_empty() {
            "UTC".to_string()
        } else {
            timezone.trim().to_string()
        };

        if trimmed.starts_with('{') {
            let mut rule: Self =
                serde_json::from_str(trimmed).map_err(|e| format!("invalid schedule JSON: {e}"))?;
            if rule.zone.is_empty() {
                rule.zone = default_zone;
            }
            if !missed_run_policy.trim().is_empty() {
                rule.skip_missed = skip_missed;
            }
            rule.validate()?;
            return Ok(rule);
        }

        let parts: Vec<&str> = trimmed.split_whitespace().collect();
        let rule = match parts.as_slice() {
            ["daily", hhmm] => Self {
                kind: "daily".into(),
                zone: default_zone,
                minute: parse_hhmm(hhmm)?,
                weekdays: Vec::new(),
                month_day: 0,
                interval: 0,
                skip_missed,
            },
            ["weekdays", hhmm] => Self {
                kind: "weekdays".into(),
                zone: default_zone,
                minute: parse_hhmm(hhmm)?,
                weekdays: Vec::new(),
                month_day: 0,
                interval: 0,
                skip_missed,
            },
            ["weekly", days, hhmm] => Self {
                kind: "weekly".into(),
                zone: default_zone,
                minute: parse_hhmm(hhmm)?,
                weekdays: parse_weekdays(days)?,
                month_day: 0,
                interval: 0,
                skip_missed,
            },
            ["monthly", day, hhmm] => {
                let month_day: u8 = day
                    .parse()
                    .map_err(|_| "monthly schedule day must be 1-31".to_string())?;
                Self {
                    kind: "monthly".into(),
                    zone: default_zone,
                    minute: parse_hhmm(hhmm)?,
                    weekdays: Vec::new(),
                    month_day,
                    interval: 0,
                    skip_missed,
                }
            }
            ["every", spec] => Self {
                kind: "interval".into(),
                zone: default_zone,
                minute: 0,
                weekdays: Vec::new(),
                month_day: 0,
                interval: parse_interval_spec(spec)?,
                skip_missed,
            },
            ["interval", mins] => {
                let interval: u32 = mins
                    .parse()
                    .map_err(|_| "interval minutes must be a positive integer".to_string())?;
                Self {
                    kind: "interval".into(),
                    zone: default_zone,
                    minute: 0,
                    weekdays: Vec::new(),
                    month_day: 0,
                    interval,
                    skip_missed,
                }
            }
            _ => {
                if let Some(cron_rule) = parse_cron5(&parts, default_zone.clone(), skip_missed)? {
                    cron_rule
                } else {
                    return Err(
                        "unsupported schedule format; use 'daily HH:MM', 'weekdays HH:MM', 'weekly mon,wed HH:MM', 'monthly DD HH:MM', 'every Nm', 5-field cron (e.g. '0 9 * * 1-5'), or ScheduleRule JSON"
                            .into(),
                    );
                }
            }
        };
        rule.validate()?;
        Ok(rule)
    }

    pub fn validate(&self) -> Result<(), String> {
        if !valid_zone_name(&self.zone) {
            return Err(format!("invalid timezone: {}", self.zone));
        }
        if TimeZone::get(&self.zone).is_err() {
            return Err(format!("unknown IANA timezone: {}", self.zone));
        }
        if self.minute >= 1440 {
            return Err("minute must be in 0..1440".into());
        }
        if self.kind != "interval" && self.interval != 0
            || self.kind != "monthly" && self.month_day != 0
            || self.kind != "weekly" && !self.weekdays.is_empty()
        {
            return Err("schedule contains fields incompatible with its kind".into());
        }
        match self.kind.as_str() {
            "daily" | "weekdays" => Ok(()),
            "interval" => {
                if self.minute != 0
                    || self.interval < MIN_INTERVAL_MINUTES
                    || self.interval > MAX_INTERVAL_MINUTES
                {
                    return Err(format!(
                        "interval must be {MIN_INTERVAL_MINUTES}..={MAX_INTERVAL_MINUTES} minutes with minute=0"
                    ));
                }
                Ok(())
            }
            "monthly" => {
                if self.month_day == 0 || self.month_day > 31 {
                    return Err("monthDay must be 1..=31".into());
                }
                Ok(())
            }
            "weekly" => {
                if self.weekdays.is_empty() {
                    return Err("weekly schedule requires at least one weekday".into());
                }
                let mut seen = [false; 7];
                for &d in &self.weekdays {
                    if d >= 7 || seen[d as usize] {
                        return Err("weekdays must be unique values in 0..=6".into());
                    }
                    seen[d as usize] = true;
                }
                Ok(())
            }
            _ => Err(format!("unsupported schedule kind: {}", self.kind)),
        }
    }

    /// Returns the next fire timestamp (Unix ms) strictly greater than `after_ms`.
    /// For interval rules, `anchor_ms` preserves phase; `anchor_ms <= 0` anchors at `after_ms`.
    pub fn next_after(&self, after_ms: i64, anchor_ms: i64) -> Result<i64, String> {
        self.validate()?;
        if self.kind == "interval" {
            let period = i64::from(self.interval) * 60_000;
            let anchor = if anchor_ms <= 0 { after_ms } else { anchor_ms };
            if anchor > after_ms {
                return Ok(anchor);
            }
            let steps = (after_ms - anchor) / period + 1;
            return anchor
                .checked_add(steps.saturating_mul(period))
                .ok_or_else(|| "schedule timestamp overflow".into());
        }

        let tz = TimeZone::get(&self.zone).map_err(|_| "unknown timezone".to_string())?;
        let after_ts =
            Timestamp::from_millisecond(after_ms).map_err(|_| "invalid timestamp".to_string())?;
        let mut day = after_ts.to_zoned(tz.clone()).date();
        let target_time = Time::new((self.minute / 60) as i8, (self.minute % 60) as i8, 0, 0)
            .map_err(|_| "invalid wall time".to_string())?;

        // A monthly date can be absent for a short month or a DST jump.
        for _ in 0..370 {
            if self.matches_date(day)
                && let Some(ts) = resolve_wall_time(day, target_time, &tz)
                && ts.as_millisecond() > after_ms
            {
                return Ok(ts.as_millisecond());
            }
            day = day
                .checked_add(1.day())
                .map_err(|_| "date overflow".to_string())?;
        }
        Err("could not compute next schedule deadline".into())
    }

    /// Adaptive catch-up expiration window: `min(period, 7 days)` so daily
    /// reports expire after 24h while weekly/monthly reports remain eligible
    /// for up to 7 days.
    pub fn catch_up_window_ms(&self) -> i64 {
        match self.kind.as_str() {
            "interval" => (i64::from(self.interval) * 60_000).min(WEEK_MS),
            "daily" | "weekdays" => DAY_MS,
            "weekly" | "monthly" => WEEK_MS,
            _ => DAY_MS,
        }
    }

    /// Counts how many scheduled occurrences were due in `[first_due_ms, now_ms]`
    /// and returns `(missed_count, next_deadline_strictly_after_now)`.
    pub fn count_missed_slots(&self, first_due_ms: i64, now_ms: i64) -> Result<(u32, i64), String> {
        self.validate()?;
        if first_due_ms > now_ms {
            return Ok((0, first_due_ms));
        }
        if self.kind == "interval" {
            let period = i64::from(self.interval) * 60_000;
            let steps = (now_ms - first_due_ms) / period + 1;
            let next = first_due_ms
                .checked_add(steps.saturating_mul(period))
                .ok_or_else(|| "schedule timestamp overflow".to_string())?;
            return Ok((steps.min(i64::from(u32::MAX)) as u32, next));
        }
        let mut count: u32 = 1;
        let mut cursor = first_due_ms;
        for _ in 0..1000 {
            let next = self.next_after(cursor, first_due_ms)?;
            if next > now_ms {
                return Ok((count, next));
            }
            count = count.saturating_add(1);
            cursor = next;
        }
        let next = self.next_after(now_ms, first_due_ms)?;
        Ok((count, next))
    }

    /// Computes up to `count` upcoming deadlines starting after `after_ms`.
    pub fn preview(&self, after_ms: i64, count: usize) -> Result<Vec<i64>, String> {
        let limit = count.min(MAX_PREVIEW_COUNT);
        let mut out = Vec::with_capacity(limit);
        let mut cursor = after_ms;
        let mut anchor = 0;
        for _ in 0..limit {
            let next = self.next_after(cursor, anchor)?;
            out.push(next);
            cursor = next;
            anchor = next;
        }
        Ok(out)
    }

    fn matches_date(&self, day: Date) -> bool {
        match self.kind.as_str() {
            "weekdays" => !matches!(day.weekday(), Weekday::Saturday | Weekday::Sunday),
            "weekly" => {
                let sun0 = weekday_to_sun0(day.weekday());
                self.weekdays.contains(&sun0)
            }
            "monthly" => day.day() as u8 == self.month_day,
            _ => true,
        }
    }
}

fn weekday_to_sun0(w: Weekday) -> u8 {
    match w {
        Weekday::Sunday => 0,
        Weekday::Monday => 1,
        Weekday::Tuesday => 2,
        Weekday::Wednesday => 3,
        Weekday::Thursday => 4,
        Weekday::Friday => 5,
        Weekday::Saturday => 6,
    }
}

/// Resolves a local wall clock `(day, time)` in `tz`.
/// - Returns `None` if the wall time does not exist (spring-forward DST gap).
/// - Returns the earlier instant if the wall time is ambiguous (fall-back DST).
fn resolve_wall_time(day: Date, time: Time, tz: &TimeZone) -> Option<Timestamp> {
    let dt = DateTime::from_parts(day, time);
    let earlier = tz
        .to_ambiguous_zoned(dt)
        .disambiguate(Disambiguation::Earlier)
        .ok()?;
    if earlier.date() == day && earlier.time() == time {
        Some(earlier.timestamp())
    } else {
        None
    }
}

fn valid_zone_name(name: &str) -> bool {
    if name.is_empty() || name.len() > 80 || name == "Local" {
        return false;
    }
    let mut parts = name.split('/');
    let Some(first) = parts.next() else {
        return false;
    };
    if !first
        .bytes()
        .next()
        .is_some_and(|b| b.is_ascii_alphabetic())
    {
        return false;
    }
    std::iter::once(first).chain(parts).all(|seg| {
        !seg.is_empty()
            && seg
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'+' | b'-'))
    })
}

fn parse_hhmm(raw: &str) -> Result<u16, String> {
    let (h, m) = raw
        .split_once(':')
        .ok_or_else(|| "time must be HH:MM".to_string())?;
    if h.len() != 2 || m.len() != 2 {
        return Err("time must be HH:MM".into());
    }
    let hour: u16 = h.parse().map_err(|_| "invalid hour".to_string())?;
    let minute: u16 = m.parse().map_err(|_| "invalid minute".to_string())?;
    if hour >= 24 || minute >= 60 {
        return Err("time must be in 00:00..23:59".into());
    }
    Ok(hour * 60 + minute)
}

fn parse_weekdays(raw: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    for item in raw.split(',') {
        let day = match item.trim().to_ascii_lowercase().as_str() {
            "0" | "sun" | "sunday" => 0,
            "1" | "mon" | "monday" => 1,
            "2" | "tue" | "tuesday" => 2,
            "3" | "wed" | "wednesday" => 3,
            "4" | "thu" | "thursday" => 4,
            "5" | "fri" | "friday" => 5,
            "6" | "sat" | "saturday" => 6,
            _ => return Err(format!("invalid weekday: {item}")),
        };
        if !out.contains(&day) {
            out.push(day);
        }
    }
    out.sort_unstable();
    Ok(out)
}

fn parse_cron5(
    parts: &[&str],
    zone: String,
    skip_missed: bool,
) -> Result<Option<ScheduleRule>, String> {
    let [min_s, hour_s, dom_s, mon_s, dow_s] = parts else {
        return Ok(None);
    };
    if *mon_s != "*" {
        return Err("month filtering is not supported in cron schedules; use '*'".into());
    }
    if let Some(step) = min_s.strip_prefix("*/")
        && *hour_s == "*"
        && *dom_s == "*"
        && *dow_s == "*"
    {
        let interval: u32 = step
            .parse()
            .map_err(|_| "invalid cron minute interval".to_string())?;
        return Ok(Some(ScheduleRule {
            kind: "interval".into(),
            zone,
            minute: 0,
            weekdays: Vec::new(),
            month_day: 0,
            interval,
            skip_missed,
        }));
    }
    let m: u16 = min_s
        .parse()
        .map_err(|_| "cron minute must be 0..59 or */N".to_string())?;
    let h: u16 = hour_s
        .parse()
        .map_err(|_| "cron hour must be 0..23".to_string())?;
    if h >= 24 || m >= 60 {
        return Err("cron time must be 00:00..23:59".into());
    }
    let minute = h * 60 + m;
    if *dom_s != "*" && *dow_s != "*" {
        return Err("cron cannot specify both day-of-month and day-of-week".into());
    }
    if *dom_s != "*" {
        let month_day: u8 = dom_s
            .parse()
            .map_err(|_| "cron day-of-month must be 1..31".to_string())?;
        return Ok(Some(ScheduleRule {
            kind: "monthly".into(),
            zone,
            minute,
            weekdays: Vec::new(),
            month_day,
            interval: 0,
            skip_missed,
        }));
    }
    match *dow_s {
        "*" => Ok(Some(ScheduleRule {
            kind: "daily".into(),
            zone,
            minute,
            weekdays: Vec::new(),
            month_day: 0,
            interval: 0,
            skip_missed,
        })),
        "1-5" | "mon-fri" | "MON-FRI" => Ok(Some(ScheduleRule {
            kind: "weekdays".into(),
            zone,
            minute,
            weekdays: Vec::new(),
            month_day: 0,
            interval: 0,
            skip_missed,
        })),
        other => Ok(Some(ScheduleRule {
            kind: "weekly".into(),
            zone,
            minute,
            weekdays: parse_weekdays(other)?,
            month_day: 0,
            interval: 0,
            skip_missed,
        })),
    }
}

fn parse_interval_spec(raw: &str) -> Result<u32, String> {
    let lower = raw.trim().to_ascii_lowercase();
    if let Some(m) = lower.strip_suffix('m') {
        m.parse::<u32>()
            .map_err(|_| "invalid minute interval".to_string())
    } else if let Some(h) = lower.strip_suffix('h') {
        let hours: u32 = h.parse().map_err(|_| "invalid hour interval".to_string())?;
        hours
            .checked_mul(60)
            .ok_or_else(|| "interval overflow".to_string())
    } else {
        lower
            .parse::<u32>()
            .map_err(|_| "interval must end with 'm' or 'h' (e.g. '30m', '2h')".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ts_ms(iso: &str) -> i64 {
        iso.parse::<Timestamp>().unwrap().as_millisecond()
    }

    #[test]
    fn parses_human_and_json_schedules() {
        let daily = ScheduleRule::parse("daily 09:15", "Asia/Shanghai", "coalesce").unwrap();
        assert_eq!(daily.kind, "daily");
        assert_eq!(daily.minute, 9 * 60 + 15);
        assert!(!daily.skip_missed);

        let weekly = ScheduleRule::parse("weekly fri,mon 08:30", "UTC", "skip").unwrap();
        assert_eq!(weekly.weekdays, vec![1, 5]);
        assert!(weekly.skip_missed);

        let every = ScheduleRule::parse("every 2h", "UTC", "coalesce").unwrap();
        assert_eq!(every.kind, "interval");
        assert_eq!(every.interval, 120);

        let json_str = serde_json::to_string(&daily).unwrap();
        let roundtrip = ScheduleRule::parse(&json_str, "", "").unwrap();
        assert_eq!(roundtrip, daily);
    }

    #[test]
    fn handles_dst_gap_and_fold_like_go_schedule() {
        // America/New_York spring forward: 2026-03-08 02:30 does not exist -> skip to 2026-03-09 02:30 EDT (-04:00).
        let gap_rule = ScheduleRule::parse("daily 02:30", "America/New_York", "coalesce").unwrap();
        let before_gap = ts_ms("2026-03-08T06:00:00Z"); // 01:00 EST
        let next = gap_rule.next_after(before_gap, 0).unwrap();
        assert_eq!(next, ts_ms("2026-03-09T06:30:00Z"));

        // America/New_York fall back: 2026-11-01 01:30 occurs twice -> pick earlier EDT (-04:00) instant.
        let fold_rule = ScheduleRule::parse("daily 01:30", "America/New_York", "coalesce").unwrap();
        let before_fold = ts_ms("2026-11-01T04:00:00Z"); // 00:00 EDT
        let next = fold_rule.next_after(before_fold, 0).unwrap();
        assert_eq!(next, ts_ms("2026-11-01T05:30:00Z"));
    }

    #[test]
    fn interval_preserves_anchor_phase() {
        let rule = ScheduleRule::parse("every 15m", "UTC", "coalesce").unwrap();
        let anchor = ts_ms("2026-05-01T10:00:00Z");
        let after = ts_ms("2026-05-01T10:37:00Z");
        assert_eq!(
            rule.next_after(after, anchor).unwrap(),
            ts_ms("2026-05-01T10:45:00Z")
        );
    }

    #[test]
    fn monthly_31_skips_short_months() {
        let rule = ScheduleRule::parse("monthly 31 09:00", "UTC", "coalesce").unwrap();
        let after = ts_ms("2026-01-31T09:00:00Z");
        assert_eq!(
            rule.next_after(after, 0).unwrap(),
            ts_ms("2026-03-31T09:00:00Z")
        );
    }
}
