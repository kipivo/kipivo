package sqlite

import (
	"testing"

	"kipivo.local/kipivo/internal/storage"
)

func TestV14SummaryMigrationAndLifetime(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	old, err := openWithOptions(ctx, dir, openOptions{migrations: defaultMigrations[:13]})
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"a", "b"} {
		if err := old.Conversations().Create(ctx, storage.Conversation{ID: id}); err != nil {
			t.Fatal(err)
		}
		msg := storage.Message{ID: "answer-" + id, ConversationID: id, Role: storage.RoleAssistant, CompletionState: storage.CompletionComplete, Position: 1}
		if err := old.Messages().Create(ctx, msg); err != nil {
			t.Fatal(err)
		}
	}
	if err := old.Close(); err != nil {
		t.Fatal(err)
	}
	db, err := Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	p := storage.ProviderRecord{ID: "local", Endpoint: "https://example.invalid", CredentialRef: "ref"}
	if err := db.Providers().Upsert(ctx, p); err != nil {
		t.Fatal(err)
	}
	s := storage.ConversationSummary{ConversationID: "a", EndMessageID: "answer-b", Version: 1, MessageCount: 2, ProviderID: p.ID, ModelID: "demo", BotRevision: 4, Fingerprint: "abc", Text: "notes"}
	if db.Conversations().SaveSummary(ctx, s) == nil {
		t.Fatal("cross-conversation endpoint accepted")
	}
	s.EndMessageID = "answer-a"
	if err := db.Conversations().SaveSummary(ctx, s); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	r := db.Conversations()
	if got, err := r.Summary(ctx, "a"); err != nil || got != s {
		t.Fatal("missing cache after restart", err)
	}
	if got, err := r.Summary(ctx, "b"); err != nil || got.Text != "" {
		t.Fatal("leak across conversations", err)
	}
	p.Endpoint = "https://another.invalid"
	if err := db.Providers().Upsert(ctx, p); err != nil {
		t.Fatal(err)
	}
	if got, err := r.Summary(ctx, "a"); err != nil || got.Text != "" {
		t.Fatal("stale summary after provider change", err)
	}
	if err := r.SaveSummary(ctx, s); err != nil {
		t.Fatal(err)
	}
	if err := r.Delete(ctx, "a"); err != nil {
		t.Fatal(err)
	}
	if got, err := r.Summary(ctx, "a"); err != nil || got.Text != "" {
		t.Fatal("orphaned cache after deletion", err)
	}
}
