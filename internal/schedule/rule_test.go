package schedule

import (
	"testing"
	"time"
)

func instant(t *testing.T, s string) int64 {
	t.Helper()
	v, err := time.Parse(time.RFC3339, s)
	if err != nil {
		t.Fatal(err)
	}
	return v.UnixMilli()
}

func TestOneTimeLocations(t *testing.T) {
	if zone, ok := Location(""); !ok || zone != time.Local {
		t.Fatal("unspecified one-time zone must use the local calendar")
	}
	for name, want := range map[string]int{
		"+05:45": 5*3600 + 45*60,
		"-03:30": -3*3600 - 30*60,
		"+00:00": 0,
	} {
		zone, ok := Location(name)
		if !ok {
			t.Fatalf("rejected offset %q", name)
		}
		if _, got := time.Unix(0, 0).In(zone).Zone(); got != want {
			t.Errorf("offset %q gave %d seconds, want %d", name, got, want)
		}
		if _, ok := (Rule{Kind: "daily", Zone: name}).Next(0, 0); ok {
			t.Errorf("accepted numeric recurrence zone %q", name)
		}
	}
	for _, name := range []string{"Local", "+24:00", "-24:00", "+08:60", "+5:30", "Mars/Kipivo", "../UTC"} {
		if _, ok := Location(name); ok {
			t.Errorf("accepted invalid time zone %q", name)
		}
	}
}

func TestScheduleConfirmationLocale(t *testing.T) {
	weekly := Rule{Kind: "weekly", Weekdays: []int{1, 5}, Minute: 555, Zone: "Asia/Shanghai"}
	interval := Rule{Kind: "interval", Interval: 10080, Zone: "UTC", SkipMissed: true}
	for _, tc := range []struct {
		rule         Rule
		locale, want string
	}{
		{weekly, "zh-CN", "周一、周五 09:15 · Asia/Shanghai · 错过后补跑一次"},
		{weekly, "en", "Mon, Fri 09:15 · Asia/Shanghai · Catch up once"},
		{interval, "zh-CN", "每 10080 分钟 · UTC · 错过后跳过"},
		{interval, "unknown", "Every 10080 minutes · UTC · Skip missed runs"},
		{Rule{Kind: "monthly", Zone: "UTC", MonthDay: 31}, "en", "Monthly on day 31 00:00 · UTC · Catch up once"},
		{Rule{Kind: "weekdays", Zone: "UTC", Minute: 540}, "zh-CN", "周一至周五 09:00 · UTC · 错过后补跑一次"},
		{Rule{Kind: "weekly", Zone: "UTC", Weekdays: []int{7}}, "en", ""},
	} {
		if got := tc.rule.Describe(tc.locale); got != tc.want {
			t.Errorf("%+v in %s got %q, want %q", tc.rule, tc.locale, got, tc.want)
		}
	}
}

func TestRoutineCalendar(t *testing.T) {
	for _, tc := range []struct {
		rule        Rule
		after, want string
	}{
		{Rule{Kind: "daily", Zone: "America/New_York", Minute: 150}, "2026-03-07T13:00:00Z", "2026-03-09T06:30:00Z"},
		{Rule{Kind: "daily", Zone: "America/New_York", Minute: 90}, "2026-11-01T00:00:00Z", "2026-11-01T05:30:00Z"},
		{Rule{Kind: "daily", Zone: "America/New_York", Minute: 90}, "2026-11-01T05:30:00Z", "2026-11-02T06:30:00Z"},
		{Rule{Kind: "monthly", Zone: "UTC", MonthDay: 31}, "2026-01-31T00:00:00Z", "2026-03-31T00:00:00Z"},
		{Rule{Kind: "weekdays", Zone: "Asia/Shanghai", Minute: 540}, "2026-12-25T01:00:00Z", "2026-12-28T01:00:00Z"},
		{Rule{Kind: "weekly", Zone: "Asia/Kathmandu", Minute: 480, Weekdays: []int{0, 4}}, "2026-12-23T15:00:00Z", "2026-12-24T02:15:00Z"},
	} {
		next, ok := tc.rule.Next(instant(t, tc.after), 0)
		if !ok || next != instant(t, tc.want) {
			t.Errorf("%v after %s got %s, ok=%v", tc.rule, tc.after, time.UnixMilli(next).UTC(), ok)
		}
	}
}

func TestIntervalPhase(t *testing.T) {
	s := Rule{Kind: "interval", Zone: "UTC", Interval: 15}
	for _, tc := range []struct{ after, anchor, want int64 }{
		{61, 0, 76}, {61, 1, 76}, {60, 1, 61}, {60, 65, 65},
	} {
		if v, ok := s.Next(tc.after*60_000, tc.anchor*60_000); !ok || v != tc.want*60_000 {
			t.Errorf("after %d, anchor %d got %d ms, ok=%v", tc.after, tc.anchor, v, ok)
		}
	}
}

func TestRoutineRulesAreClosed(t *testing.T) {
	for _, s := range []Rule{
		{Kind: "cron", Zone: "UTC"}, {Kind: "daily", Zone: "Local"}, {Kind: "daily", Zone: "../../etc/passwd"}, {Kind: "daily", Zone: "Mars/Kipivo"},
		{Kind: "daily", Zone: "UTC", Minute: 1440}, {Kind: "monthly", Zone: "UTC", MonthDay: 32}, {Kind: "interval", Zone: "UTC", Interval: 4},
		{Kind: "weekly", Zone: "UTC", Weekdays: []int{2, 2}}, {Kind: "weekly", Zone: "UTC", Weekdays: []int{-1}},
		{Kind: "daily", Zone: "UTC", Interval: 5}, {Kind: "monthly", Zone: "UTC", MonthDay: 1, Weekdays: []int{0}},
	} {
		if _, ok := s.Next(0, 0); ok {
			t.Errorf("accepted %+v", s)
		}
	}
}
