package workspace_test

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
	"kipivo.local/kipivo/internal/workspace"
)

func testConfig() workspace.Config {
	return workspace.Config{
		ProviderKeys: provider.NewMemoryCredentialStore(),
		SearchKeys:   provider.NewMemoryCredentialStore(),
	}
}

func TestOpenRecoversRunsBeforeOccurrencesAndLoadsModelSettings(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	db, err := sqlite.Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	rec := storage.ProviderRecord{ID: "saved", Endpoint: "https://model.invalid", CredentialRef: "provider/test"}
	if err := db.Providers().Upsert(ctx, rec); err != nil {
		t.Fatal(err)
	}
	model := storage.ModelSettings{ProviderID: rec.ID, ModelID: "test", ToolCalls: true, ContextWindow: 64000, MaxOutputTokens: 2048}
	if err := db.Providers().SaveModelSettings(ctx, model); err != nil {
		t.Fatal(err)
	}
	if err := db.Conversations().Create(ctx, storage.Conversation{ID: "chat"}); err != nil {
		t.Fatal(err)
	}
	if err := db.Messages().Create(ctx, storage.Message{ID: "user", ConversationID: "chat", Role: storage.RoleUser, Position: 1, CompletionState: storage.CompletionComplete}); err != nil {
		t.Fatal(err)
	}
	const runID = "active"
	if err := db.Runs().Create(ctx, storage.Run{
		ID: runID, BotID: sqlite.DefaultBotID, BotRevision: 1, InputMessageID: "user",
		ConversationID: "chat", ClientRequestID: "request", Trigger: storage.TriggerScheduled, Status: storage.RunStatusRunning,
	}); err != nil {
		t.Fatal(err)
	}
	past := time.Now().UTC().Add(-time.Hour)
	if err := db.Schedules().Create(ctx, storage.Schedule{ID: "job", BotID: sqlite.DefaultBotID, Enabled: true, CronExpr: "0 * * * *", NextRunAt: past}); err != nil {
		t.Fatal(err)
	}
	if ok, err := db.Schedules().CreateOccurrence(ctx, storage.ScheduleOccurrence{
		ID: "occ", ScheduleID: "job", ScheduledFor: past.Add(-time.Hour), RunID: new(runID), Status: storage.OccurrenceRunning,
	}); err != nil || !ok {
		t.Fatal("missing occurrence", err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	activation, cancel := context.WithCancel(ctx)
	rt, err := workspace.Open(activation, dir, testConfig())
	cancel()
	if err != nil {
		t.Fatal(err)
	}
	defer rt.Close()
	if other, err := workspace.Open(ctx, dir, testConfig()); err == nil {
		other.Close()
		t.Fatal("two execution owners acquired the profile")
	}
	if r, err := rt.Store.Runs().Get(ctx, runID); err != nil || r.Status != storage.RunStatusInterrupted {
		t.Fatal("run was not reconciled", err)
	}
	if rows, err := rt.Store.Schedules().ListOccurrences(ctx, "job", 10); err != nil || len(rows) != 1 || rows[0].Status != storage.OccurrenceFailed || rows[0].Reason != "interrupted_on_restart" {
		t.Fatal("missed recovery or dispatched work before activation", err)
	}
	spec, err := rt.Runs.ResolveModelCapabilities(ctx, model.ProviderID, model.ModelID)
	if err != nil || !spec.Capabilities.ToolCalls || spec.Capabilities.ContextWindow != model.ContextWindow || spec.Capabilities.MaxOutputTokens != model.MaxOutputTokens {
		t.Fatal("saved provider was not ready after recovery", err)
	}
}

func TestFailedOpenReleasesProfile(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	cfg := testConfig()
	stopped, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := workspace.Open(stopped, dir, cfg); !errors.Is(err, context.Canceled) {
		t.Fatal("cancelled activation succeeded", err)
	}
	db, err := sqlite.Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Providers().Upsert(ctx, storage.ProviderRecord{ID: "bad", CredentialRef: "ref"}); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	// A malformed provider record fails hydration after SQLite acquired
	// the lock. Use the same profile for the next attempt.
	raw, err := sql.Open("sqlite", filepath.Join(dir, "kipivo.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()
	if _, err := raw.ExecContext(ctx, "UPDATE providers SET updated_at='malformed'"); err != nil {
		t.Fatal(err)
	}
	if rt, err := workspace.Open(ctx, dir, cfg); err == nil || rt != nil {
		t.Fatal("incomplete runtime was published")
	}
	if _, err := raw.ExecContext(ctx, "UPDATE providers SET updated_at=created_at"); err != nil {
		t.Fatal(err)
	}
	rt, err := workspace.Open(ctx, dir, cfg)
	if err != nil {
		t.Fatalf("recovery failed to release the lock: %v", err)
	}
	if err := rt.Close(); err != nil {
		t.Fatal(err)
	}
}
