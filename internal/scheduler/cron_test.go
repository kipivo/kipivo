package scheduler_test

import (
	"kipivo.local/kipivo/internal/scheduler"
	"testing"
	"time"
)

func TestCronDiscontinuities(t *testing.T) {
	for _, tc := range []struct{ name, zone, expr, from, want string }{
		{"spring gap", "America/New_York", "30 2 * * *", "2026-03-08T01:30:00-05:00", "2026-03-09T02:30:00-04:00"},
		{"first repeated hour", "America/New_York", "30 1 * * *", "2026-11-01T00:00:00-04:00", "2026-11-01T01:30:00-04:00"},
		{"second repeated hour", "America/New_York", "30 1 * * *", "2026-11-01T01:30:00-04:00", "2026-11-01T01:30:00-05:00"},
		{"half hour change", "Australia/Lord_Howe", "15 2 * * *", "2026-10-04T01:50:00+10:30", "2026-10-05T02:15:00+11:00"},
		{"missing date", "Pacific/Apia", "0 0 * * *", "2011-12-29T23:59:00-10:00", "2011-12-31T00:00:00+14:00"},
		{"legacy step", "Asia/Shanghai", "*/90 * * * *", "2026-12-17T11:10:05+08:00", "2026-12-17T12:00:00+08:00"},
		{"legacy annual", "Asia/Shanghai", "2 9 17 12 *", "2026-12-17T09:02:00+08:00", "2027-12-17T09:02:00+08:00"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			spec, err := scheduler.ParseCron(tc.expr)
			if err != nil {
				t.Fatal(err)
			}
			loc, err := time.LoadLocation(tc.zone)
			if err != nil {
				t.Fatal(err)
			}
			start, err := time.Parse(time.RFC3339, tc.from)
			if err != nil {
				t.Fatal(err)
			}
			next, err := spec.NextAfter(start, loc)
			if err != nil || !next.After(start) || next.In(loc).Format(time.RFC3339) != tc.want {
				t.Fatalf("next = %v, %v", next, err)
			}
		})
	}
	impossible, err := scheduler.ParseCron("0 0 31 2 *")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = impossible.NextAfter(time.Now(), time.UTC); err == nil {
		t.Fatal("impossible cron accepted")
	}
}
