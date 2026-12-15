package scheduler_test

import (
	"context"
	"testing"
	"time"

	"kipivo.local/desktop/internal/agent"
	"kipivo.local/desktop/internal/chat"
	"kipivo.local/desktop/internal/provider"
	"kipivo.local/desktop/internal/scheduler"
	"kipivo.local/desktop/internal/storage"
	"kipivo.local/desktop/internal/storage/sqlite"
)

func TestScheduledStreamShutdownAndCancel(t *testing.T) {
	for _, mode := range []string{"quit", "cancel"} {
		t.Run(mode, func(t *testing.T) {
			ctx := context.Background()
			started := make(chan struct{})
			fixture := provider.NewFixtureAdapter("waiting", provider.WithFixtureChunks("first", "last"), provider.WithBeforeChunk(func(c context.Context, i int) error {
				if i == 1 {
					close(started)
					<-c.Done()
					return c.Err()
				}
				return nil
			}))
			store, err := sqlite.Open(ctx, t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			defer store.Close()
			mgr := agent.NewManager(store, fixture)
			svc := scheduler.NewService(store, chat.NewService(store), mgr)
			defer func() { _ = mgr.Shutdown(ctx); svc.Stop(); svc.Wait() }()
			bot, err := store.Bots().EnsureDefault(ctx)
			if err != nil {
				t.Fatal(err)
			}
			due := time.Now().UTC().Truncate(time.Minute)
			err = store.Schedules().Create(ctx, storage.Schedule{ID: "test", BotID: bot.ID, Name: "probe", CronExpr: "* * * * *", Timezone: "UTC", Prompt: "synthetic", ProviderID: "waiting", ModelID: provider.FixtureModelID, MissedPolicy: storage.MissedRunOnce, Enabled: true, NextRunAt: due})
			if err != nil {
				t.Fatal(err)
			}
			if err := svc.Tick(ctx, due); err != nil {
				t.Fatal(err)
			}
			select {
			case <-started:
			case <-time.After(3 * time.Second):
				t.Fatal("stream never started")
			}
			rows, err := store.Schedules().ListOccurrences(ctx, "test", 1)
			if err != nil || len(rows) != 1 || rows[0].RunID == nil {
				t.Fatalf("expected an active occurrence: %v", err)
			}
			id, runID := rows[0].ID, *rows[0].RunID
			if err := svc.CancelOccurrenceRun(ctx, "wrong", runID); err == nil {
				t.Fatal("cancelled unrelated run")
			}
			if mode == "cancel" {
				if err := svc.CancelOccurrenceRun(ctx, id, runID); err != nil {
					t.Fatal(err)
				}
			}
			done := make(chan error, 1)
			go func() {
				if mode == "quit" {
					done <- svc.Shutdown(ctx)
				} else {
					svc.Wait()
					done <- nil
				}
			}()
			select {
			case err := <-done:
				if err != nil {
					t.Fatal(err)
				}
			case <-time.After(2 * time.Second):
				t.Fatal("blocked waiting for scheduled stream")
			}
			rows, err = store.Schedules().ListOccurrences(ctx, "test", 1)
			if err != nil || len(rows) != 1 || rows[0].Status != storage.OccurrenceCancelled {
				t.Fatalf("expected cancelled occurrence: %+v %v", rows, err)
			}
			if err := svc.CancelOccurrenceRun(ctx, id, runID); err == nil {
				t.Fatal("accepted stale cancel")
			}
		})
	}
}
