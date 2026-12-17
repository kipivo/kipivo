package sqlite

import (
	"context"
	"fmt"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/storage"
)

func scheduleFixture(t *testing.T, counts map[string]int) *Store {
	t.Helper()
	ctx := t.Context()
	db, err := Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	bot, err := db.Bots().EnsureDefault(ctx)
	if err != nil {
		t.Fatal(err)
	}
	base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	err = db.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		for id, count := range counts {
			repo := tx.Schedules()
			if err := repo.Create(ctx, storage.Schedule{ID: id, BotID: bot.ID, Name: id, CronExpr: "0 9 * * *", Enabled: true, NextRunAt: base.Add(time.Hour), CreatedAt: base}); err != nil {
				return err
			}
			for i := range count {
				when := base.Add(time.Minute * time.Duration(i))
				status := storage.OccurrenceCompleted
				if i == count-1 {
					status = storage.OccurrenceRunning
				}
				ok, err := repo.CreateOccurrence(ctx, storage.ScheduleOccurrence{
					ID: fmt.Sprintf("%s-%03d", id, i), ScheduleID: id, ScheduledFor: when, UpdatedAt: when, Status: status,
				})
				if err != nil {
					return err
				}
				if !ok {
					return fmt.Errorf("duplicate occurrence %s %d", id, i)
				}
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return db
}

func TestScheduleDueWithinSecond(t *testing.T) {
	db := scheduleFixture(t, nil)
	ctx := t.Context()
	base := time.Date(2026, 12, 17, 1, 2, 0, 0, time.UTC)
	for i, ms := range []int{0, 500} {
		if err := db.Schedules().Create(ctx, storage.Schedule{ID: fmt.Sprintf("due-%d", i), BotID: DefaultBotID, Name: "test", Enabled: true, CronExpr: "* * * * *", NextRunAt: base.Add(time.Duration(ms) * time.Millisecond)}); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct {
		name  string
		ms, n int
	}{{"before", -1, 0}, {"second", 0, 1}, {"between", 250, 1}, {"both", 500, 2}} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := db.Schedules().ListDue(ctx, base.Add(time.Duration(tc.ms)*time.Millisecond))
			if err != nil || len(got) != tc.n || tc.n > 0 && got[0].ID != "due-0" {
				t.Fatalf("due count %d, want %d, err %v", len(got), tc.n, err)
			}
		})
	}
}

func TestScheduleSummariesWindowAndNotification(t *testing.T) {
	db := scheduleFixture(t, map[string]int{"a": 110, "b": 10, "c": 0})
	ctx := t.Context()
	read := func(ids []string, focus string) []storage.ScheduleSummary {
		t.Helper()
		var got []storage.ScheduleSummary
		err := db.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
			var err error
			got, err = tx.Schedules().ListSummaries(ctx, ids, focus)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		if len(got) != 3 || got[0].ID != "c" || got[1].ID != "b" || got[2].ID != "a" {
			t.Fatalf("unexpected schedule order: %+v", got)
		}
		return got
	}
	folded := read(nil, "")
	if folded[0].LatestStatus != "" || folded[1].LatestStatus != storage.OccurrenceRunning || folded[2].LatestStatus != storage.OccurrenceRunning {
		t.Fatal("incorrect latest status")
	}
	for _, s := range folded {
		if len(s.History) != 0 || s.Focused {
			t.Fatal("collapsed row fetched history")
		}
	}
	rows := read([]string{"b", "b", "missing"}, "a-000")
	a, b := rows[2], rows[1]
	if !a.Focused || len(a.History) != 6 || a.History[0].ID != "a-109" || a.History[5].ID != "a-000" {
		t.Fatalf("old focus lost: %+v", a)
	}
	if b.Focused || len(b.History) != 5 || b.History[0].ID != "b-009" || b.History[4].ID != "b-005" {
		t.Fatalf("expanded history: %+v", b)
	}
	if got := read([]string{"a"}, "a-109")[2]; !got.Focused || len(got.History) != 5 {
		t.Fatal("duplicated recent notification")
	}
	if got := read(nil, "deleted")[2]; got.Focused || len(got.History) != 0 {
		t.Fatal("stale focus expanded a row")
	}
}

func TestScheduleSummaryReadCountDoesNotGrowWithScheduleCount(t *testing.T) {
	counts := make(map[string]int)
	var ids []string
	for i := range 50 {
		id := fmt.Sprintf("schedule-%02d", i)
		counts[id] = 6
		ids = append(ids, id)
	}
	db := scheduleFixture(t, counts)
	for _, n := range []int{0, 1, len(ids)} {
		counter := &countingReader{querier: db.db}
		repo := &scheduleRepo{q: counter}
		items, err := repo.ListSummaries(t.Context(), ids[:n], "")
		want := 1
		if n > 0 {
			want = 2
		}
		if err != nil || len(items) != len(ids) || counter.reads != want {
			t.Fatalf("%d expanded: %d rows, %d queries, %v", n, len(items), counter.reads, err)
		}
		history := 0
		for _, item := range items {
			history += len(item.History)
		}
		if history != n*5 {
			t.Fatalf("%d expanded: %d occurrences", n, history)
		}
	}
}
