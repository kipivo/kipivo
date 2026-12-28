package host

import (
	"fmt"
	"regexp"
	"strings"
	"time"
	_ "time/tzdata" // Keep IANA wall clocks available on Windows too.

	"kipivo/internal/i18n"
)

// Schedule is a closed set of calendar rules, not a command or cron expression.
// Missing wall times are skipped. Repeated wall times use the earlier instant.
type Schedule struct {
	Kind       string `json:"kind"`
	Zone       string `json:"zone"`
	Minute     int    `json:"minute"`   // Local minutes since midnight.
	Weekdays   []int  `json:"weekdays"` // Sunday is 0.
	MonthDay   int    `json:"monthDay"`
	Interval   int    `json:"interval"` // Elapsed minutes.
	SkipMissed bool   `json:"skipMissed"`
}

var zoneName = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)*$`)

// TaskLocation preserves the calendar chosen for a one-time run. Absolute
// RFC3339 dates may carry only a numeric offset. Recurrences require IANA.
func TaskLocation(name string) (*time.Location, error) {
	if name == "" {
		return time.Local, nil
	}
	if len(name) == 6 && (name[0] == '+' || name[0] == '-') {
		v, err := time.Parse("-07:00", name)
		if err != nil || v.Format("-07:00") != name {
			return nil, errInvalid
		}
		_, offset := v.Zone()
		if offset <= -24*3600 || offset >= 24*3600 {
			return nil, errInvalid
		}
		return time.FixedZone(name, offset), nil
	}
	if len(name) > 80 || name == "Local" || !zoneName.MatchString(name) {
		return nil, errInvalid
	}
	zone, err := time.LoadLocation(name)
	if err != nil {
		return nil, errInvalid
	}
	return zone, nil
}

func (s Schedule) valid() bool {
	if len(s.Zone) > 80 || !zoneName.MatchString(s.Zone) || s.Zone == "Local" || s.Minute < 0 || s.Minute >= 1440 {
		return false
	}
	if s.Kind != "interval" && s.Interval != 0 || s.Kind != "monthly" && s.MonthDay != 0 || s.Kind != "weekly" && len(s.Weekdays) > 0 {
		return false
	}
	switch s.Kind {
	case "daily", "weekdays":
		return true
	case "interval":
		return s.Minute == 0 && s.Interval >= 5 && s.Interval <= 7*1440
	case "monthly":
		return s.MonthDay >= 1 && s.MonthDay <= 31
	case "weekly":
		var seen [7]bool
		for _, d := range s.Weekdays {
			if d < 0 || d >= 7 || seen[d] {
				return false
			}
			seen[d] = true
		}
		return len(s.Weekdays) > 0
	}
	return false
}

func (s Schedule) matches(day time.Time) bool {
	switch s.Kind {
	case "weekdays":
		return day.Weekday() != time.Saturday && day.Weekday() != time.Sunday
	case "weekly":
		for _, d := range s.Weekdays {
			if d == int(day.Weekday()) {
				return true
			}
		}
		return false
	case "monthly":
		return s.MonthDay == day.Day()
	default:
		return true
	}
}

// Use a UTC calendar as a sequence of dates, mapping each requested wall
// minute back to the earliest real instant. time.Date alone chooses an
// unspecified side of a DST transition.
func wallTime(wall time.Time, zone *time.Location) (time.Time, bool) {
	var earliest time.Time
	for _, offset := range []time.Duration{-24 * time.Hour, 0, 24 * time.Hour} {
		_, seconds := wall.Add(offset).In(zone).Zone()
		v := wall.Add(-time.Duration(seconds) * time.Second).In(zone)
		if v.Year() == wall.Year() && v.YearDay() == wall.YearDay() && v.Hour() == wall.Hour() && v.Minute() == wall.Minute() && (earliest.IsZero() || v.Before(earliest)) {
			earliest = v
		}
	}
	return earliest, !earliest.IsZero()
}

// after is exclusive. For intervals the previous deadline is the phase
// anchor, even after a long sleep or a run that took several intervals.
func (s Schedule) next(after, anchor int64) (int64, error) {
	if !s.valid() {
		return 0, errInvalid
	}
	zone, err := time.LoadLocation(s.Zone)
	if err != nil {
		return 0, errInvalid
	}
	if s.Kind == "interval" {
		period := int64(s.Interval) * 60_000
		if anchor <= 0 {
			anchor = after
		}
		if anchor > after {
			return anchor, nil
		}
		return anchor + ((after-anchor)/period+1)*period, nil
	}
	y, m, d := time.UnixMilli(after).In(zone).Date()
	wall := time.Date(y, m, d, s.Minute/60, s.Minute%60, 0, 0, time.UTC)
	// A monthly date can be absent for a short month or a DST jump.
	for range 370 {
		if s.matches(wall) {
			if v, ok := wallTime(wall, zone); ok && v.UnixMilli() > after {
				return v.UnixMilli(), nil
			}
		}
		wall = wall.AddDate(0, 0, 1)
	}
	return 0, errInvalid
}

func (s Schedule) describe(locale string) string {
	labels := i18n.ForSchedule(locale)
	day, missed := labels.Daily, labels.CatchUp
	if s.SkipMissed {
		missed = labels.Skip
	}
	switch s.Kind {
	case "interval":
		day = fmt.Sprintf(labels.Interval, s.Interval)
	case "monthly":
		day = fmt.Sprintf(labels.Monthly, s.MonthDay)
	case "weekdays":
		day = labels.Weekdays
	case "weekly":
		var parts []string
		for _, d := range s.Weekdays {
			parts = append(parts, labels.Days[d])
		}
		day = strings.Join(parts, labels.Separator)
	}
	if s.Kind != "interval" {
		day += fmt.Sprintf(" %02d:%02d", s.Minute/60, s.Minute%60)
	}
	return day + " · " + s.Zone + " · " + missed
}
