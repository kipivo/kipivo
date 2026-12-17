// Package scheduler runs in-process recurring tasks on the shared RunManager
// using TriggerScheduled isolation and occurrence deduplication (Phase 4).
package scheduler

import (
	"strconv"
	"strings"
	"time"

	"kipivo.local/kipivo/internal/apperr"
)

// CronSpec is a parsed 5-field cron expression (minute hour dom month dow).
type CronSpec struct {
	minutes map[int]bool
	hours   map[int]bool
	doms    map[int]bool
	months  map[int]bool
	dows    map[int]bool
}

// ParseCron parses a standard 5-field cron expression.
func ParseCron(expr string) (*CronSpec, error) {
	fields := strings.Fields(strings.TrimSpace(expr))
	if len(fields) != 5 {
		return nil, apperr.New(apperr.CodeUnsupportedCapability, "schedule.invalid_cron")
	}
	mins, err := parseCronField(fields[0], 0, 59)
	if err != nil {
		return nil, err
	}
	hours, err := parseCronField(fields[1], 0, 23)
	if err != nil {
		return nil, err
	}
	doms, err := parseCronField(fields[2], 1, 31)
	if err != nil {
		return nil, err
	}
	months, err := parseCronField(fields[3], 1, 12)
	if err != nil {
		return nil, err
	}
	dows, err := parseCronField(fields[4], 0, 6)
	if err != nil {
		return nil, err
	}
	return &CronSpec{
		minutes: mins,
		hours:   hours,
		doms:    doms,
		months:  months,
		dows:    dows,
	}, nil
}

func parseCronField(raw string, min, max int) (map[int]bool, error) {
	out := make(map[int]bool)
	for _, part := range strings.Split(raw, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			return nil, apperr.New(apperr.CodeUnsupportedCapability, "schedule.invalid_cron")
		}
		step := 1
		if strings.Contains(part, "/") {
			pieces := strings.Split(part, "/")
			if len(pieces) != 2 {
				return nil, apperr.New(apperr.CodeUnsupportedCapability, "schedule.invalid_cron")
			}
			s, err := strconv.Atoi(pieces[1])
			if err != nil || s <= 0 {
				return nil, apperr.New(apperr.CodeUnsupportedCapability, "schedule.invalid_cron")
			}
			step = s
			part = pieces[0]
		}
		start, end := min, max
		switch {
		case part == "*":
		case strings.Contains(part, "-"):
			bounds := strings.Split(part, "-")
			if len(bounds) != 2 {
				return nil, apperr.New(apperr.CodeUnsupportedCapability, "schedule.invalid_cron")
			}
			a, err1 := strconv.Atoi(bounds[0])
			b, err2 := strconv.Atoi(bounds[1])
			if err1 != nil || err2 != nil || a < min || b > max || a > b {
				return nil, apperr.New(apperr.CodeUnsupportedCapability, "schedule.invalid_cron")
			}
			start, end = a, b
		default:
			v, err := strconv.Atoi(part)
			if err != nil || v < min || v > max {
				return nil, apperr.New(apperr.CodeUnsupportedCapability, "schedule.invalid_cron")
			}
			start, end = v, v
		}
		for v := start; v <= end; v += step {
			out[v] = true
			if step > end-v {
				break
			}
		}
	}
	if len(out) == 0 {
		return nil, apperr.New(apperr.CodeUnsupportedCapability, "schedule.invalid_cron")
	}
	return out, nil
}

// NextAfter returns the next matching occurrence strictly after from in loc (returned in UTC).
func (c *CronSpec) NextAfter(from time.Time, loc *time.Location) (time.Time, error) {
	if loc == nil {
		loc = time.UTC
	}
	t := from.In(loc).Truncate(time.Minute).Add(time.Minute)
	// Step along the absolute timeline. Reconstructing the next wall hour
	// with time.Date can rewind to the same instant in a spring gap.
	limit := t.AddDate(8, 0, 0)
	for t.Before(limit) {
		dateMatches := c.months[int(t.Month())] && c.doms[t.Day()] && c.dows[int(t.Weekday())]
		if dateMatches && c.hours[t.Hour()] {
			if c.minutes[t.Minute()] {
				return t.UTC(), nil
			}
			t = t.Add(time.Minute)
			continue
		}
		minutes := 60 - t.Minute()
		if !dateMatches {
			minutes += (23 - t.Hour()) * 60
		}
		next := t.Add(time.Duration(minutes) * time.Minute)
		// Never jump over a transition, including a repeated hour or a
		// non-hour offset change. Both sides can contain a matching minute.
		if _, end := t.ZoneBounds(); end.After(t) && end.Before(next) {
			next = end.Truncate(time.Minute)
			if next.Before(end) {
				next = next.Add(time.Minute)
			}
		}
		t = next
	}
	return time.Time{}, apperr.New(apperr.CodeUnsupportedCapability, "schedule.no_next_occurrence")
}
