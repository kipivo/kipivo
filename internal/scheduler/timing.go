package scheduler

import (
	"sort"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

const (
	Once     = "once"
	Interval = "interval"
	Calendar = "calendar"
	Cron     = "cron"
	// End instants go over the JS bridge as integer milliseconds.
	maxInstantMS = int64(253402300799999)
)

type timing struct {
	rule         storage.ScheduleRule
	loc          *time.Location
	cron         *CronSpec
	hour, minute int
}

func invalid(key string) error { return apperr.New(apperr.CodeUnsupportedCapability, "schedule."+key) }

func loadZone(name string) (*time.Location, error) {
	if name == "" || name == "Local" {
		return nil, invalid("invalid_timezone")
	}
	loc, err := time.LoadLocation(name)
	if err != nil {
		return nil, invalid("invalid_timezone")
	}
	return loc, nil
}

// Compile the reviewed rule once per preview or tick. Only the fields of
// the selected variant may be populated.
func compile(s storage.Schedule) (timing, error) {
	loc, err := loadZone(s.Timezone)
	if err != nil {
		return timing{}, err
	}
	r := s.Rule
	t := timing{loc: loc, rule: r}
	if r.FirstMS < 0 || r.FirstMS > maxInstantMS || r.UntilMS < 0 || r.UntilMS > maxInstantMS || r.Count < 0 || r.Count > 1_000_000 || r.Count > 0 && r.UntilMS > 0 || r.UntilMS > 0 && r.UntilMS < r.FirstMS {
		return t, invalid("invalid_end")
	}
	if r.Kind != Calendar && (r.Frequency != "" || r.Clock != "" || r.MonthDay != 0 || len(r.Weekdays) > 0) ||
		r.Kind != Interval && r.IntervalSeconds != 0 || r.Kind != Cron && s.CronExpr != "" {
		return t, invalid("invalid_rule")
	}
	switch r.Kind {
	case Cron:
		if s.Action != storage.ActionLegacy || r.FirstMS != 0 || r.Count != 0 || r.UntilMS != 0 {
			return t, invalid("invalid_rule")
		}
		t.cron, err = ParseCron(s.CronExpr)
		if err != nil {
			return t, err
		}
	case Once:
		if r.FirstMS == 0 || r.Count != 0 || r.UntilMS != 0 {
			return t, invalid("invalid_time")
		}
	case Interval:
		if r.FirstMS == 0 || r.IntervalSeconds < 60 || r.IntervalSeconds > maxInstantMS/1000 {
			return t, invalid("invalid_interval")
		}
	case Calendar:
		clock, err := time.Parse("15:04", r.Clock)
		if err != nil || clock.Format("15:04") != r.Clock {
			return t, invalid("invalid_time")
		}
		t.hour, t.minute = clock.Hour(), clock.Minute()
		if r.Frequency != "daily" && r.Frequency != "weekly" && r.Frequency != "monthly" ||
			(r.Frequency == "weekly") != (len(r.Weekdays) > 0) || len(r.Weekdays) > 7 ||
			(r.Frequency == "monthly") != (r.MonthDay != 0) || r.MonthDay < 0 || r.MonthDay > 31 {
			return t, invalid("invalid_rule")
		}
		seen := [7]bool{}
		for _, d := range r.Weekdays {
			if d < 0 || d > 6 || seen[d] {
				return t, invalid("invalid_rule")
			}
			seen[d] = true
		}
	default:
		return t, invalid("invalid_rule")
	}
	return t, nil
}

// wallInstants converts a civil label (carried in UTC) into real instants.
// Validate the round trip, since time.Date can normalize a nonexistent hour
// to either side of a gap. Include both offsets across a fall-back.
func wallInstants(label time.Time, loc *time.Location) []time.Time {
	var out []time.Time
	for probe, end := label.Add(-24*time.Hour), label.Add(24*time.Hour); !probe.After(end); {
		z := probe.In(loc)
		_, offset := z.Zone()
		instant := label.Add(-time.Duration(offset) * time.Second)
		x := instant.In(loc)
		if x.Year() == label.Year() && x.YearDay() == label.YearDay() && x.Hour() == label.Hour() && x.Minute() == label.Minute() && x.Second() == label.Second() {
			if len(out) == 0 || !out[len(out)-1].Equal(instant) {
				out = append(out, instant.UTC())
			}
		}
		_, change := z.ZoneBounds()
		if !change.After(probe) {
			break
		}
		probe = change
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Before(out[j]) })
	return out
}

func (t timing) matches(date time.Time) bool {
	switch t.rule.Frequency {
	case "daily":
		return true
	case "monthly":
		return date.Day() == t.rule.MonthDay
	default:
		for _, w := range t.rule.Weekdays {
			if int(date.Weekday()) == w {
				return true
			}
		}
		return false
	}
}

func (t timing) nextCalendar(after time.Time) (time.Time, error) {
	if t.rule.FirstMS > 0 && after.UnixMilli() < t.rule.FirstMS {
		after = time.UnixMilli(t.rule.FirstMS - 1)
	}
	y, m, d := after.In(t.loc).Date()
	label := time.Date(y, m, d, t.hour, t.minute, 0, 0, time.UTC)
	// A valid monthly rule has an eligible date in at most a few months.
	for range 366 {
		if t.matches(label) {
			choices := wallInstants(label, t.loc)
			if len(choices) > 0 && choices[0].After(after) {
				return choices[0], nil
			}
		}
		label = label.AddDate(0, 0, 1)
	}
	return time.Time{}, invalid("no_next_occurrence")
}

// A zero result with no error means the series is exhausted.
func (t timing) next(after time.Time, used int64) (time.Time, error) {
	r := t.rule
	if r.Count > 0 && used >= r.Count {
		return time.Time{}, nil
	}
	var next time.Time
	var err error
	switch r.Kind {
	case Once:
		if used != 0 || after.UnixMilli() >= r.FirstMS {
			return time.Time{}, nil
		}
		next = time.UnixMilli(r.FirstMS)
	case Interval:
		step := r.IntervalSeconds * 1000
		slot := used
		if ms := after.UnixMilli(); ms >= r.FirstMS {
			slot = max(slot, (ms-r.FirstMS)/step+1)
		}
		if slot > (maxInstantMS-r.FirstMS)/step {
			return time.Time{}, invalid("invalid_interval")
		}
		next = time.UnixMilli(r.FirstMS + slot*step)
	case Calendar:
		next, err = t.nextCalendar(after)
	case Cron:
		next, err = t.cron.NextAfter(after, t.loc)
	}
	if err != nil {
		return time.Time{}, err
	}
	if !next.After(after) || next.UnixMilli() > maxInstantMS {
		return time.Time{}, invalid("no_next_occurrence")
	}
	if r.UntilMS > 0 && next.UnixMilli() > r.UntilMS {
		return time.Time{}, nil
	}
	return next.UTC(), nil
}

type progression struct {
	due, next time.Time
	slots     int64
}

// advance coalesces the backlog around the latest eligible slot. Legacy
// cron retains its original missed-run key, even across long absences.
func (t timing) advance(s storage.Schedule, now time.Time) (progression, error) {
	p := progression{due: s.NextRunAt, slots: s.Slots + 1}
	r := t.rule
	if p.due.IsZero() || p.due.After(now) || p.slots <= 0 {
		return p, invalid("invalid_time")
	}
	var err error
	if r.Kind == Cron {
		p.next, err = t.next(now, p.slots)
		return p, err
	}
	if r.Kind == Interval {
		cutoff := now.UnixMilli()
		if r.UntilMS > 0 {
			cutoff = min(cutoff, r.UntilMS)
		}
		step := r.IntervalSeconds * 1000
		more := (cutoff - p.due.UnixMilli()) / step
		if r.Count > 0 {
			more = min(more, r.Count-p.slots)
		}
		if more < 0 {
			return p, invalid("invalid_end")
		}
		p.due = time.UnixMilli(p.due.UnixMilli() + more*step).UTC()
		p.slots += more
	}
	for range 100_000 {
		p.next, err = t.next(p.due, p.slots)
		if err != nil || p.next.IsZero() || p.next.After(now) {
			return p, err
		}
		p.due = p.next
		p.slots++
	}
	return p, invalid("no_next_occurrence")
}

func (t timing) preview(first time.Time, used int64) ([]int64, error) {
	var out []int64
	for !first.IsZero() {
		out = append(out, first.UnixMilli())
		if len(out) == 3 {
			break
		}
		used++
		var err error
		first, err = t.next(first, used)
		if err != nil {
			return nil, err
		}
	}
	return out, nil
}
