package scheduler

import (
	"testing"
	"time"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/storage"
)

func instant(t *testing.T, raw string) time.Time {
	t.Helper()
	v, err := time.Parse(time.RFC3339, raw)
	if err != nil {
		t.Fatal(err)
	}
	return v
}
func TestCanonicalCalendarPreview(t *testing.T) {
	for _, tc := range []struct {
		zone, now, frequency, clock string
		monthDay                    int
		weekdays                    []int
		want                        []string
	}{
		{"Asia/Shanghai", "2026-12-17T09:00:05+08:00", "weekly", "09:30", 0, []int{1, 4}, []string{"2026-12-17T09:30:00+08:00", "2026-12-21T09:30:00+08:00", "2026-12-24T09:30:00+08:00"}},
		{"UTC", "2028-01-01T00:00:00Z", "monthly", "18:00", 31, nil, []string{"2028-01-31T18:00:00Z", "2028-03-31T18:00:00Z", "2028-05-31T18:00:00Z"}},
		{"UTC", "2028-01-30T00:00:00Z", "monthly", "18:00", 29, nil, []string{"2028-02-29T18:00:00Z", "2028-03-29T18:00:00Z", "2028-04-29T18:00:00Z"}},
		{"America/New_York", "2026-03-07T00:00:00-05:00", "daily", "02:30", 0, nil, []string{"2026-03-07T02:30:00-05:00", "2026-03-09T02:30:00-04:00", "2026-03-10T02:30:00-04:00"}},
		{"America/New_York", "2026-11-01T00:00:00-04:00", "daily", "01:30", 0, nil, []string{"2026-11-01T01:30:00-04:00", "2026-11-02T01:30:00-05:00", "2026-11-03T01:30:00-05:00"}},
	} {
		f := ScheduleForm{Name: "test", Kind: Calendar, Action: storage.ActionClock, MissedPolicy: storage.MissedRunOnce, Timezone: tc.zone, Frequency: tc.frequency, Clock: tc.clock, MonthDay: tc.monthDay, Weekdays: tc.weekdays}
		s, _, err := f.definition(instant(t, tc.now))
		if err != nil {
			t.Fatal(err)
		}
		timer, err := compile(s)
		if err != nil {
			t.Fatal(err)
		}
		ms, err := timer.preview(s.NextRunAt, 0)
		if err != nil || len(ms) != len(tc.want) {
			t.Fatal("preview", err)
		}
		for i, w := range tc.want {
			due := instant(t, w)
			if due.UnixMilli() != ms[i] || !s.NextRunAt.Equal(due) {
				t.Fatalf("wrong preview for %s day %d", tc.zone, i)
			}
			progress, err := timer.advance(s, due)
			if err != nil {
				t.Fatal(err)
			}
			s.NextRunAt, s.Slots = progress.next, progress.slots
		}
	}
}

func TestAmbiguousCivilTimeNeedsChoice(t *testing.T) {
	f := ScheduleForm{Name: "test", Kind: Once, Action: storage.ActionClock, MissedPolicy: storage.MissedRunOnce, Timezone: "America/New_York", At: "2026-11-01T01:30:00"}
	now := instant(t, "2026-01-01T00:00:00Z")
	if _, offsets, err := f.definition(now); err == nil || len(offsets) != 2 || offsets[0] != "-04:00" || offsets[1] != "-05:00" {
		t.Fatal("did not request offset")
	}
	f.Offset = "-05:00"
	if s, _, err := f.definition(now); err != nil || !s.NextRunAt.Equal(instant(t, "2026-11-01T06:30:00Z")) {
		t.Fatal("ignored choice", err)
	}
	f.Offset = ""
	for _, v := range []string{"2026-03-08T02:30:00", "2026-02-29T09:00:00", "2025-12-31T18:59:00", "2026-02-31T00:00:00", "2026-11-01T01:30:01.1"} {
		f.At = v
		if _, _, err := f.definition(now); err == nil {
			t.Fatal("invalid instant accepted")
		}
	}
}

func TestIntervalCoalescingAndLatePolicy(t *testing.T) {
	for _, tc := range []struct {
		policy storage.MissedRunPolicy
		delay  time.Duration
		status storage.OccurrenceStatus
		reason string
	}{
		{storage.MissedSkip, 2 * time.Minute, storage.OccurrenceCompleted, ""},
		{storage.MissedSkip, 3 * time.Minute, storage.OccurrenceSkipped, "missed_window_skipped"},
		{storage.MissedRunOnce, 3 * time.Minute, storage.OccurrenceCompleted, "late"},
	} {
		f := newSchedules(t)
		ctx := t.Context()
		f.clock = instant(t, "2026-12-17T11:10:05+08:00")
		form := interpret("每隔90分钟提醒我休息，共3次", "Asia/Shanghai", "", "", f.clock).form
		form.MissedPolicy = tc.policy
		preview, err := f.Review(ctx, ScheduleReview{Operation: "create", BotID: f.conv.BotID, Form: &form})
		if err != nil || len(preview.PreviewMS) != 3 {
			t.Fatal("interval preview", err)
		}
		for i, h := range []string{"12:40:05", "14:10:05", "15:40:05"} {
			if preview.PreviewMS[i] != instant(t, "2026-12-17T"+h+"+08:00").UnixMilli() {
				t.Fatal("cadence shifted")
			}
		}
		receipt, err := f.Confirm(ctx, "create", ScheduleConfirm{ReviewID: preview.ReviewID, RequestID: uuid.NewString()})
		if err != nil {
			t.Fatal(err)
		}
		for _, d := range []time.Duration{270*time.Minute + tc.delay, 180 * time.Minute, 24 * time.Hour} {
			if err := f.Tick(ctx, f.clock.Add(d)); err != nil {
				t.Fatal(err)
			}
		}
		list, err := f.db.Schedules().ListOccurrences(ctx, receipt.ScheduleID, 5)
		if err != nil || len(list) != 1 || list[0].Coalesced != 2 || list[0].Status != tc.status || list[0].Reason != tc.reason || list[0].ScheduledFor.UnixMilli() != preview.PreviewMS[2] {
			t.Fatal("incorrect coalescing", err)
		}
	}
}

func TestReviewedPauseResumeReplaceAndCancel(t *testing.T) {
	f := newSchedules(t)
	ctx := t.Context()
	v := f.create(t, "每隔90分钟提醒我休息，共3次")
	r := f.db.Schedules()
	staleTick, err := r.Get(ctx, v.ScheduleID)
	if err != nil {
		t.Fatal(err)
	}
	target := ScheduleTarget{ScheduleID: v.ScheduleID, Revision: 1}
	if err := f.Change(ctx, "pause", target); err != nil {
		t.Fatal(err)
	}
	f.clock = reference().Add(95 * time.Minute)
	if err := f.processDue(ctx, staleTick, f.clock); err != nil {
		t.Fatal(err)
	}
	if err := f.Change(ctx, "cancel", target); err == nil {
		t.Fatal("stale cancel")
	}
	p, err := f.Review(ctx, ScheduleReview{Operation: "resume", ScheduleID: v.ScheduleID, Revision: 2})
	if err != nil || p.Slots != 1 || len(p.PreviewMS) != 2 || p.PreviewMS[0] != reference().Add(3*time.Hour).UnixMilli() {
		t.Fatal("resume shifted schedule", err)
	}
	if _, err := f.Confirm(ctx, "resume", ScheduleConfirm{ReviewID: p.ReviewID, RequestID: uuid.NewString()}); err != nil {
		t.Fatal(err)
	}
	f.clock = reference().Add(181 * time.Minute)
	if err := f.Tick(ctx, f.clock); err != nil {
		t.Fatal(err)
	}
	current, err := r.Get(ctx, v.ScheduleID)
	if err != nil || current.Slots != 2 || !current.NextRunAt.Equal(reference().Add(270*time.Minute)) {
		t.Fatal("late second start shifted third", err)
	}
	form := interpret("30分钟后提醒我吃饭", "UTC", "", "", f.clock).form
	p, err = f.Review(ctx, ScheduleReview{Operation: "replace", ScheduleID: v.ScheduleID, Revision: 3, Form: &form})
	if err != nil || p.ReviewID == "" {
		t.Fatal("edit", err)
	}
	v, err = f.Confirm(ctx, "replace", ScheduleConfirm{ReviewID: p.ReviewID, RequestID: uuid.NewString()})
	if err != nil || v.Revision != 4 {
		t.Fatal("replacement", err)
	}
	target.Revision = 4
	if err := f.Change(ctx, "cancel", target); err != nil {
		t.Fatal(err)
	}
	if err := f.Tick(ctx, f.clock.Add(2*time.Hour)); err != nil {
		t.Fatal(err)
	}
	list, err := r.ListOccurrences(ctx, target.ScheduleID, 5)
	if err != nil || len(list) != 1 || list[0].Result != "休息" || list[0].Revision != 3 {
		t.Fatal("edited history or ran cancelled job", err)
	}
}
