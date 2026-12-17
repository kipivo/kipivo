package scheduler_test

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/scheduler"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

type failingClaimStore struct {
	storage.Store
	failClaim bool
}

func (f *failingClaimStore) WithinTx(ctx context.Context, fn func(context.Context, storage.Tx) error) error {
	return f.Store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		return fn(ctx, &failingClaimTx{Tx: tx, failClaim: f.failClaim})
	})
}

type failingClaimTx struct {
	storage.Tx
	failClaim bool
}

func (f *failingClaimTx) Schedules() storage.ScheduleRepository {
	return &failingClaimRepo{ScheduleRepository: f.Tx.Schedules(), failClaim: f.failClaim}
}

type failingClaimRepo struct {
	storage.ScheduleRepository
	failClaim bool
}

func (r *failingClaimRepo) CreateOccurrence(ctx context.Context, occ storage.ScheduleOccurrence) (bool, error) {
	if r.failClaim {
		return false, errors.New("injected storage claim error")
	}
	return r.ScheduleRepository.CreateOccurrence(ctx, occ)
}

func TestG7FailedClaimPreservesNextRunAtAndRestartReconcilesInterruptedOccurrence(t *testing.T) {
	ctx := context.Background()
	realStore, err := sqlite.Open(ctx, filepath.Join(t.TempDir(), "g7.db"))
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer realStore.Close()

	bot, err := realStore.Bots().EnsureDefault(ctx)
	if err != nil {
		t.Fatalf("ensure default bot: %v", err)
	}

	dueAt := time.Date(2026, 12, 15, 14, 0, 0, 0, time.UTC)
	if err := realStore.Schedules().Create(ctx, storage.Schedule{
		ID:           "sched_claim_fail",
		BotID:        bot.ID,
		Name:         "Preserve On Fail",
		CronExpr:     "0 14 * * *",
		Timezone:     "UTC",
		Prompt:       "Run when storage recovers",
		ProviderID:   provider.FixtureProviderID,
		ModelID:      provider.FixtureModelID,
		MissedPolicy: storage.MissedRunOnce,
		Enabled:      true,
		NextRunAt:    dueAt,
	}); err != nil {
		t.Fatalf("create schedule: %v", err)
	}

	mgr := agent.NewManager(realStore, provider.NewFixtureAdapter(provider.FixtureProviderID))
	chats := chat.NewService(realStore)

	// 1. Inject storage error on CreateOccurrence -> next_run_at MUST remain dueAt!
	wrapped := &failingClaimStore{Store: realStore, failClaim: true}
	svc := scheduler.NewService(wrapped, chats, mgr)
	if err := svc.Tick(ctx, dueAt); err != nil {
		t.Fatalf("tick failed unexpectedly: %v", err)
	}
	afterFail, err := realStore.Schedules().Get(ctx, "sched_claim_fail")
	if err != nil {
		t.Fatalf("get schedule: %v", err)
	}
	if !afterFail.NextRunAt.Equal(dueAt) {
		t.Fatalf("expected next_run_at preserved at %s on failed claim, got %s", dueAt, afterFail.NextRunAt)
	}

	// 2. Recover storage -> next tick claims and completes the preserved occurrence!
	wrapped.failClaim = false
	if err := svc.Tick(ctx, dueAt); err != nil {
		t.Fatalf("retry tick: %v", err)
	}
	svc.Wait()
	mgr.Wait()
	occs, err := realStore.Schedules().ListOccurrences(ctx, "sched_claim_fail", 10)
	if err != nil || len(occs) != 1 || occs[0].Status != storage.OccurrenceCompleted {
		t.Fatalf("expected 1 completed occurrence after recovery, got %+v err=%v", occs, err)
	}

	// 3. Simulate a crash leaving a running occurrence whose run was marked interrupted on restart.
	conv, _ := chats.CreateConversation(ctx, chat.CreateInput{BotID: bot.ID, Title: "Crash Sim"})
	msgID := "msg_crash_in"
	_ = realStore.Messages().Create(ctx, storage.Message{
		ID:              msgID,
		ConversationID:  conv.ID,
		Role:            storage.RoleUser,
		Position:        1,
		CompletionState: storage.CompletionComplete,
		Parts:           []storage.MessagePart{{Ordinal: 0, Kind: storage.PartKindText, Content: "hi"}},
	})
	runID := "run_interrupted_sched"
	code := apperr.CodeRunInterrupted
	_ = realStore.Runs().Create(ctx, storage.Run{
		ID:                 runID,
		ConversationID:     conv.ID,
		InputMessageID:     msgID,
		ClientRequestID:    "sched:interrupted:1",
		RequestFingerprint: "fp",
		BotID:              bot.ID,
		BotRevision:        1,
		Trigger:            storage.TriggerScheduled,
		ProviderID:         provider.FixtureProviderID,
		ModelID:            provider.FixtureModelID,
		Status:             storage.RunStatusInterrupted,
		ErrorCode:          &code,
		LastSeq:            1,
	})
	_, _ = realStore.Schedules().CreateOccurrence(ctx, storage.ScheduleOccurrence{
		ID:           "occ_stuck",
		ScheduleID:   "sched_claim_fail",
		ScheduledFor: dueAt.Add(time.Hour),
		Status:       storage.OccurrenceRunning,
		RunID:        &runID,
	})

	if err := svc.RecoverInterruptedOccurrences(ctx); err != nil {
		t.Fatalf("recover interrupted occurrences: %v", err)
	}
	reconciled, err := realStore.Schedules().ListOccurrences(ctx, "sched_claim_fail", 10)
	if err != nil {
		t.Fatalf("list occurrences: %v", err)
	}
	var found bool
	for _, o := range reconciled {
		if o.ID == "occ_stuck" {
			found = true
			if o.Status != storage.OccurrenceFailed || o.Reason != "interrupted_on_restart" {
				t.Fatalf("expected reconciled interrupted_on_restart, got %+v", o)
			}
		}
	}
	if !found {
		t.Fatalf("occ_stuck not found in reconciled occurrences")
	}
}

func TestManualRetryRequiresKnownFailureAndPreservesDueKey(t *testing.T) {
	ctx := context.Background()
	db, err := sqlite.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	bot, _ := db.Bots().EnsureDefault(ctx)
	due := time.Now().UTC().Add(time.Hour)
	sched := storage.Schedule{ID: "task", BotID: bot.ID, Name: "demo", CronExpr: "* * * * *", Timezone: "UTC", Prompt: "demo", ProviderID: provider.FixtureProviderID, ModelID: provider.FixtureModelID, Enabled: true, NextRunAt: due}
	if err := db.Schedules().Create(ctx, sched); err != nil {
		t.Fatal(err)
	}
	for i, reason := range []string{"start_failed", "run_failed"} {
		if ok, err := db.Schedules().CreateOccurrence(ctx, storage.ScheduleOccurrence{ID: reason, ScheduleID: sched.ID, ScheduledFor: due.Add(time.Duration(i+1) * time.Minute), Status: storage.OccurrenceFailed, Reason: reason}); err != nil || !ok {
			t.Fatal(err)
		}
	}
	mgr := agent.NewManager(db, provider.NewFixtureAdapter(provider.FixtureProviderID))
	svc := scheduler.NewService(db, chat.NewService(db), mgr)
	count := 0
	svc.OnResult = func(id string) { count++ }
	if err := svc.Retry(ctx, sched.ID, "run_failed"); err == nil {
		t.Fatal("retried uncertain outcome")
	}
	if err := svc.Retry(ctx, sched.ID, "start_failed"); err != nil {
		t.Fatal(err)
	}
	svc.Wait()
	if err := svc.Retry(ctx, sched.ID, "start_failed"); err == nil {
		t.Fatal("duplicate retry")
	}
	rows, _ := db.Schedules().ListOccurrences(ctx, sched.ID, 10)
	task, _ := db.Schedules().Get(ctx, sched.ID)
	if len(rows) != 3 || count != 1 || !task.NextRunAt.Equal(due) {
		t.Fatalf("unexpected retry results %d, %d", len(rows), count)
	}
}
