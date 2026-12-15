package scheduler_test

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"kipivo.local/desktop/internal/agent"
	"kipivo.local/desktop/internal/chat"
	"kipivo.local/desktop/internal/permissions"
	"kipivo.local/desktop/internal/provider"
	"kipivo.local/desktop/internal/scheduler"
	"kipivo.local/desktop/internal/storage"
	"kipivo.local/desktop/internal/storage/sqlite"
	"kipivo.local/desktop/internal/tools"
)

type toolProposingAdapter struct {
	id string
}

func (a *toolProposingAdapter) ID() string { return a.id }

func (a *toolProposingAdapter) ResolveModel(_ context.Context, modelID string) (provider.ModelSpec, error) {
	return provider.ModelSpec{
		ProviderID:         a.id,
		ModelID:            modelID,
		CapabilityRevision: "v1",
		Capabilities: provider.Capabilities{
			Streaming:       true,
			ToolCalls:       true,
			ContextWindow:   8192,
			MaxOutputTokens: 1024,
		},
	}, nil
}

func (a *toolProposingAdapter) EstimateTokens(_ context.Context, _ provider.Request) (int, error) {
	return 32, nil
}

func (a *toolProposingAdapter) Stream(_ context.Context, _ provider.Request, emit func(provider.StreamEvent) error) provider.Outcome {
	if err := emit(provider.StreamEvent{
		Kind: provider.StreamEventToolProposal,
		ToolProposal: &provider.ToolProposal{
			CallID:        "sched_search_1",
			ToolName:      "web_search",
			ArgumentsJSON: []byte(`{"query":"daily briefing"}`),
		},
	}); err != nil {
		return provider.Outcome{}
	}
	_ = emit(provider.StreamEvent{Kind: provider.StreamEventTextDelta, TextDelta: "Daily briefing ready."})
	return provider.Outcome{StopReason: "stop"}
}

func TestCronNextAfterTimezone(t *testing.T) {
	spec, err := scheduler.ParseCron("30 9 * * *")
	if err != nil {
		t.Fatalf("parse cron: %v", err)
	}
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatalf("load tz: %v", err)
	}
	// 2026-12-15 09:00 CST -> next is 09:30 CST (01:30 UTC)
	base := time.Date(2026, 12, 15, 9, 0, 0, 0, loc)
	next, err := spec.NextAfter(base, loc)
	if err != nil {
		t.Fatalf("next after: %v", err)
	}
	want := time.Date(2026, 12, 15, 9, 30, 0, 0, loc).UTC()
	if !next.Equal(want) {
		t.Fatalf("expected %s, got %s", want, next)
	}
}

func TestSchedulerDeduplicationMissedPolicyAndScheduledTriggerIsolation(t *testing.T) {
	ctx := context.Background()
	store, err := sqlite.Open(ctx, filepath.Join(t.TempDir(), "sched.db"))
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer store.Close()

	eval := permissions.NewEvaluator(store.GrantStore())
	exec := tools.NewFixtureWebExecutor()
	mgr := agent.NewManager(store, &toolProposingAdapter{id: "sched-prov"})
	mgr.SetToolRuntime(tools.NewDefaultRegistry(nil), eval, exec)
	chats := chat.NewService(store)
	svc := scheduler.NewService(store, chats, mgr)

	bot, err := store.Bots().EnsureDefault(ctx)
	if err != nil {
		t.Fatalf("ensure default bot: %v", err)
	}

	// Grant INTERACTIVE web_search only -> scheduled run MUST still be blocked!
	if err := eval.ResolveApproval(ctx, permissions.ResolveInput{
		BotID:        bot.ID,
		Trigger:      storage.TriggerInteractive,
		Capabilities: []tools.Capability{tools.CapWebSearch},
		Choice:       permissions.ChoiceAllowBot,
	}); err != nil {
		t.Fatalf("grant interactive web_search: %v", err)
	}

	dueAt := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	if err := store.Schedules().Create(ctx, storage.Schedule{
		ID:           "sched_blocked",
		BotID:        bot.ID,
		Name:         "Morning Brief",
		CronExpr:     "0 10 * * *",
		Timezone:     "UTC",
		Prompt:       "Summarize today's news",
		ProviderID:   "sched-prov",
		ModelID:      "m1",
		MissedPolicy: storage.MissedRunOnce,
		Enabled:      true,
		NextRunAt:    dueAt,
	}); err != nil {
		t.Fatalf("create schedule: %v", err)
	}

	// Double Tick at the same due instant must create at most 1 occurrence/run.
	if err := svc.Tick(ctx, dueAt); err != nil {
		t.Fatalf("tick 1: %v", err)
	}
	if err := svc.Tick(ctx, dueAt); err != nil {
		t.Fatalf("tick 2: %v", err)
	}
	svc.Wait()
	mgr.Wait()

	occs, err := store.Schedules().ListOccurrences(ctx, "sched_blocked", 10)
	if err != nil || len(occs) != 1 {
		t.Fatalf("expected exactly 1 deduplicated occurrence, got %+v (err=%v)", occs, err)
	}
	if occs[0].Status != storage.OccurrenceBlocked || occs[0].Reason != "missing_scheduled_grant" {
		t.Fatalf("expected blocked occurrence with visible reason, got %+v", occs[0])
	}
	if exec.TotalDispatches() != 0 {
		t.Fatalf("expected 0 tool dispatches for blocked scheduled run, got %d", exec.TotalDispatches())
	}

	// Now explicitly grant SCHEDULED web_search and run another due schedule -> must complete with 1 dispatch.
	if err := eval.ResolveApproval(ctx, permissions.ResolveInput{
		BotID:        bot.ID,
		Trigger:      storage.TriggerScheduled,
		Capabilities: []tools.Capability{tools.CapWebSearch},
		Choice:       permissions.ChoiceAllowBot,
	}); err != nil {
		t.Fatalf("grant scheduled web_search: %v", err)
	}
	if err := store.Schedules().Create(ctx, storage.Schedule{
		ID:           "sched_allowed",
		BotID:        bot.ID,
		Name:         "Authorized Brief",
		CronExpr:     "0 11 * * *",
		Timezone:     "UTC",
		Prompt:       "Run authorized search",
		ProviderID:   "sched-prov",
		ModelID:      "m1",
		MissedPolicy: storage.MissedRunOnce,
		Enabled:      true,
		NextRunAt:    dueAt,
	}); err != nil {
		t.Fatalf("create allowed schedule: %v", err)
	}
	if err := svc.Tick(ctx, dueAt); err != nil {
		t.Fatalf("tick allowed: %v", err)
	}
	svc.Wait()
	mgr.Wait()

	allowedOccs, err := store.Schedules().ListOccurrences(ctx, "sched_allowed", 10)
	if err != nil || len(allowedOccs) != 1 || allowedOccs[0].Status != storage.OccurrenceCompleted {
		t.Fatalf("expected completed occurrence after scheduled grant, got %+v (err=%v)", allowedOccs, err)
	}
	if exec.TotalDispatches() != 1 {
		t.Fatalf("expected 1 tool dispatch for authorized scheduled run, got %d", exec.TotalDispatches())
	}

	// Missed-run policy = skip: waking 10 minutes late records skipped with 0 runs.
	missedAt := time.Date(2026, 12, 15, 8, 0, 0, 0, time.UTC)
	if err := store.Schedules().Create(ctx, storage.Schedule{
		ID:           "sched_skip",
		BotID:        bot.ID,
		Name:         "Skippable",
		CronExpr:     "0 8 * * *",
		Timezone:     "UTC",
		Prompt:       "Skip if missed",
		ProviderID:   "sched-prov",
		ModelID:      "m1",
		MissedPolicy: storage.MissedSkip,
		Enabled:      true,
		NextRunAt:    missedAt,
	}); err != nil {
		t.Fatalf("create skip schedule: %v", err)
	}
	if err := svc.Tick(ctx, missedAt.Add(10*time.Minute)); err != nil {
		t.Fatalf("tick missed: %v", err)
	}
	skipOccs, err := store.Schedules().ListOccurrences(ctx, "sched_skip", 10)
	if err != nil || len(skipOccs) != 1 || skipOccs[0].Status != storage.OccurrenceSkipped {
		t.Fatalf("expected 1 skipped occurrence, got %+v (err=%v)", skipOccs, err)
	}
	if exec.TotalDispatches() != 1 {
		t.Fatalf("expected no additional dispatches for skipped occurrence, got %d", exec.TotalDispatches())
	}
}
