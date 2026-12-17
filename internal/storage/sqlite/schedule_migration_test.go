package sqlite

import (
	"context"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/storage"
)

func legacyScheduleFixture(t *testing.T, broken bool) string {
	t.Helper()
	ctx, dir := t.Context(), t.TempDir()
	db, err := openWithOptions(ctx, dir, openOptions{migrations: defaultMigrations[:21]})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := db.Conversations().Create(ctx, storage.Conversation{ID: "legacy-chat"}); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"active", "paused"} {
		due := "2026-12-17T12:00:00.500123Z"
		if broken && id == "paused" {
			due = "broken"
		}
		_, err = db.db.ExecContext(ctx, `INSERT INTO schedules (id,bot_id,conversation_id,name,cron_expr,timezone,prompt,provider_id,model_id,missed_policy,enabled,next_run_at,created_at,updated_at)
   VALUES(?,?,'legacy-chat','legacy','0 20 * * *','Asia/Shanghai','/skill:demo hello','p','m','run_once',?,?, '2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')`, id, DefaultBotID, id == "active", due)
		if err != nil {
			t.Fatal(err)
		}
	}
	_, err = db.db.ExecContext(ctx, `INSERT INTO schedule_occurrences(id,schedule_id,scheduled_for,status,reason,created_at,updated_at,seen) VALUES
 ('original','active','2026-12-16T12:00:00Z','failed','start_failed','2026-12-16T12:00:00Z','2026-12-16T12:00:00Z',1),
 ('attempt','active','2026-12-16T12:00:00.0001Z','completed','','2026-12-16T12:00:00.0001Z','2026-12-16T12:00:00.0001Z',0);
 INSERT INTO schedule_retries VALUES('original','attempt')`)
	if err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestScheduleMigrationPreservesLegacyState(t *testing.T) {
	ctx := t.Context()
	dir := legacyScheduleFixture(t, false)
	db, err := Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	repo := db.Schedules()
	for _, id := range []string{"active", "paused"} {
		s, err := repo.Get(ctx, id)
		if err != nil || s.CronExpr != "0 20 * * *" || s.Action != "legacy" || s.Rule.Kind != "cron" || s.Revision != 1 || s.Timezone != "Asia/Shanghai" || s.Prompt != "/skill:demo hello" || s.ProviderID != "p" || s.ModelID != "m" || s.MissedPolicy != "run_once" || s.State != id || s.Enabled != (id == "active") || s.ConversationID == nil || *s.ConversationID != "legacy-chat" || s.OriginConversationID != "" || s.NextRunAt.Nanosecond() != 500123000 {
			t.Fatal("changed legacy definition", id, err)
		}
	}
	due, err := repo.NextDue(ctx)
	if err != nil || due.Nanosecond() != 501000000 {
		t.Fatalf("next due = %s, %v", due, err)
	}
	for _, check := range []struct {
		name string
		when time.Time
		want int
	}{{"no early run", due.Add(-time.Millisecond), 0}, {"only active", due, 1}} {
		t.Run(check.name, func(t *testing.T) {
			got, err := repo.ListDue(ctx, check.when)
			if err != nil || len(got) != check.want {
				t.Fatal(err, len(got))
			}
		})
	}
	rows, err := repo.ListOccurrences(ctx, "active", 20)
	if err != nil || len(rows) != 2 || !rows[1].Retried || rows[0].RetryOf != "original" || rows[0].Kind != "retry" || !rows[0].Unread || rows[1].Unread {
		t.Fatal("occurrence links", err)
	}
	if _, n, err := db.WorkCounts(ctx); err != nil || n != 1 {
		t.Fatal(n, err)
	}
	if n, err := db.Unread(ctx); err != nil || n != 1 {
		t.Fatal(n, err)
	}
	if err := repo.Delete(ctx, "active"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Conversations().Get(ctx, "legacy-chat"); err != nil {
		t.Fatal(err)
	}
	if n, err := db.Unread(ctx); err != nil || n != 0 {
		t.Fatal(n, err)
	}
}

func TestInvalidLegacyDateRollsBackMigration(t *testing.T) {
	ctx, dir := t.Context(), legacyScheduleFixture(t, true)
	if db, err := Open(ctx, dir); err == nil {
		db.Close()
		t.Fatal("invalid migration accepted")
	}
	db, err := openWithOptions(ctx, dir, openOptions{migrations: defaultMigrations[:21]})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var n int
	if err := db.db.QueryRowContext(ctx, "SELECT count(*) FROM schedules WHERE enabled=0 AND next_run_at='broken'").Scan(&n); err != nil || n != 1 {
		t.Fatal("rollback", n, err)
	}
}

func TestScheduleAdvanceRollbackAndConflicts(t *testing.T) {
	ctx := t.Context()
	db := scheduleFixture(t, map[string]int{"a": 0})
	repo := db.Schedules()
	s, err := repo.Get(ctx, "a")
	if err != nil {
		t.Fatal(err)
	}
	occ := storage.ScheduleOccurrence{ID: "slot", ScheduleID: "a", Kind: "auto", ScheduledFor: s.NextRunAt, Status: storage.OccurrenceCompleted, Result: "test"}
	if _, err := db.db.ExecContext(ctx, `CREATE TRIGGER reject_advance BEFORE UPDATE ON schedules BEGIN SELECT RAISE(ABORT,'injected'); END`); err != nil {
		t.Fatal(err)
	}
	err = db.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		if ok, err := tx.Schedules().CreateOccurrence(ctx, occ); err != nil || !ok {
			t.Fatal("precondition", err)
		}
		return tx.Schedules().Advance(ctx, s, storage.ScheduleConsumed, time.Time{}, 1, nil)
	})
	if err == nil {
		t.Fatal("transaction should have failed")
	}
	if n, err := db.Unread(ctx); err != nil || n != 0 {
		t.Fatal("leaked local result", n, err)
	}
	if _, err := db.db.ExecContext(ctx, "DROP TRIGGER reject_advance"); err != nil {
		t.Fatal(err)
	}
	if ok, err := repo.CreateOccurrence(ctx, occ); err != nil || !ok {
		t.Fatal("rollback did not release slot", err)
	}
	occ.ID = "duplicate"
	if ok, err := repo.CreateOccurrence(ctx, occ); err != nil || ok {
		t.Fatal("automatic conflict", err)
	}
	occ.Kind = "manual"
	if ok, err := repo.CreateOccurrence(ctx, occ); err != nil || !ok {
		t.Fatal("manual must not share automatic key", err)
	}
	occ.ID = "slot"
	if _, err := repo.CreateOccurrence(ctx, occ); err == nil {
		t.Fatal("suppressed wrong conflict")
	}
	if err := repo.Advance(ctx, s, storage.ScheduleConsumed, time.Time{}, 1, nil); err != nil {
		t.Fatal(err)
	}
	if err := repo.Advance(ctx, s, storage.ScheduleActive, s.NextRunAt, 2, nil); err == nil {
		t.Fatal("stale tick advanced cursor")
	}
	if _, err := repo.SetEnabled(ctx, s.ID, true, s.NextRunAt); err == nil {
		t.Fatal("reactivated spent schedule")
	}
}
