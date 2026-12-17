package main

import (
	"context"
	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
	"os"
	"strings"
	"testing"
)

func workspaceFixture(t *testing.T, dir string) (*Chat, *agent.Manager, *sqlite.Store) {
	t.Helper()
	db, err := sqlite.Open(context.Background(), dir)
	if err != nil {
		t.Fatal(err)
	}
	mgr := agent.NewManager(db, provider.NewFixtureAdapter(provider.FixtureProviderID))
	return &Chat{service: chat.NewService(db), runs: mgr, store: db, dataDir: dir}, mgr, db
}
func TestDraftSurvivesRestartAndOnlyAcceptedSendClearsIt(t *testing.T) {
	dir := t.TempDir()
	bridge, _, db := workspaceFixture(t, dir)
	initialC, err := bridge.createConversation(chat.CreateInput{})
	c := initialC.Conversation
	if err != nil {
		t.Fatal(err)
	}
	if err := bridge.saveDraft(c.ID, " local draft "); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	bridge, mgr, db := workspaceFixture(t, dir)
	defer db.Close()
	if view, err := bridge.getConversation(t.Context(), c.ID, true); err != nil || view.Composer == nil || view.Composer.Draft != " local draft " {
		t.Fatal("missing draft")
	}
	in := agent.StartRunInput{ConversationID: c.ID, ClientRequestID: "original", ProviderID: provider.FixtureProviderID, ModelID: provider.FixtureModelID, Content: "local draft", Intent: agent.IntentSend}
	if _, err := bridge.StartRun(in); err == nil {
		t.Fatal("stale request accepted")
	}
	if view, err := bridge.getConversation(t.Context(), c.ID, true); err != nil || view.Composer == nil || view.Composer.Draft == "" {
		t.Fatal("failed send lost draft")
	}
	in.ExpectedRevision = c.SelectionRevision
	run, err := bridge.StartRun(in)
	if err != nil {
		t.Fatal(err)
	}
	mgr.Wait()
	if view, err := bridge.getConversation(t.Context(), c.ID, true); err != nil || view.Composer == nil || view.Composer.Draft != "" {
		t.Fatal("draft survived acceptance")
	}
	if err := bridge.saveDraft(c.ID, "next"); err != nil {
		t.Fatal(err)
	}
	if id, err := bridge.StartRun(in); err != nil || id != run {
		t.Fatal("retry did not return original run")
	}
	if view, err := bridge.getConversation(t.Context(), c.ID, true); err != nil || view.Composer == nil || view.Composer.Draft != "next" {
		t.Fatal("acknowledgment erased newer draft")
	}
	if _, err := bridge.BulkDeleteConversations(chat.BulkDeleteConversationsInput{ConversationIDs: []string{c.ID}}); err != nil {
		t.Fatal(err)
	}
	if draft, err := db.Conversations().Draft(t.Context(), c.ID); err != nil || draft != "" {
		t.Fatal("deleted draft restored")
	}
}

func TestCleanupRecoveryAndPreview(t *testing.T) {
	for _, whole := range []bool{false, true} {
		dir := t.TempDir()
		bridge, _, db := workspaceFixture(t, dir)
		initialC, err := bridge.createConversation(chat.CreateInput{})
		c := initialC.Conversation
		if err != nil {
			t.Fatal(err)
		}
		att, err := bridge.addTextAttachment(AddTextAttachmentInput{ConversationID: c.ID, Name: "sample.txt", Content: "workspace marker"})
		if err != nil {
			t.Fatal(err)
		}
		preview, err := bridge.previewContext(t.Context(), ContextQuery{ConversationRef: ConversationRef{ConversationID: c.ID}, ProviderID: provider.FixtureProviderID, ModelID: provider.FixtureModelID, Draft: "draft"})
		if err != nil || !strings.Contains(preview.Instructions, "workspace marker") || preview.EstimatedTokens == 0 {
			t.Fatal("preview missing marker", err)
		}
		// Simulate a crash between logical deletion and unlink. Use a non-empty directory for a deterministic removal failure.
		if err := os.Remove(att.StoragePath); err != nil {
			t.Fatal(err)
		}
		if err := os.Mkdir(att.StoragePath, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(att.StoragePath+"/hold", []byte("locked"), 0600); err != nil {
			t.Fatal(err)
		}
		var pending *int
		if whole {
			result, err := bridge.BulkDeleteConversations(chat.BulkDeleteConversationsInput{ConversationIDs: []string{c.ID}})
			if err != nil {
				t.Fatal(err)
			}
			pending = result.PendingFiles
		} else {
			result, err := bridge.deleteAttachment(c.ID, att.ID)
			if err != nil {
				t.Fatal(err)
			}
			pending = result.PendingFiles
		}
		if pending == nil || *pending != 1 {
			t.Fatal("committed deletion did not report pending cleanup")
		}
		if page, err := bridge.listConversations(t.Context(), chat.ListInput{}); err != nil || page.PendingFiles == nil || *page.PendingFiles != 1 {
			t.Fatal("cleanup invisible", err)
		}
		if !whole {
			p, err := bridge.previewContext(t.Context(), ContextQuery{ConversationRef: ConversationRef{ConversationID: c.ID}, ProviderID: provider.FixtureProviderID, ModelID: provider.FixtureModelID, Draft: "draft"})
			if err != nil || strings.Contains(p.Instructions, "workspace marker") {
				t.Fatal("deleted attachment still in context")
			}
		}
		db.Close()
		bridge, _, db = workspaceFixture(t, dir)
		if count, err := bridge.retryPendingFileCleanups(); err != nil || count != 1 {
			t.Fatal("failed cleanup lost", err)
		}
		if err := os.Remove(att.StoragePath + "/hold"); err != nil {
			t.Fatal(err)
		}
		for i := 0; i < 2; i++ {
			if count, err := bridge.retryPendingFileCleanups(); err != nil || count != 0 {
				t.Fatal("cleanup not idempotent", err)
			}
		}
		db.Close()
	}
}
func TestInvalidConsentScopeRejected(t *testing.T) {
	bridge, mgr, db := workspaceFixture(t, t.TempDir())
	defer db.Close()
	initialC, _ := bridge.createConversation(chat.CreateInput{})
	c := initialC.Conversation
	in := agent.StartRunInput{ConversationID: c.ID, ClientRequestID: "scope", ExpectedRevision: c.SelectionRevision, ProviderID: provider.FixtureProviderID, ModelID: provider.FixtureModelID, Content: "test", WebScope: "everything"}
	if _, err := bridge.StartRun(in); err == nil {
		t.Fatal("invalid scope accepted")
	}
	in.WebScope = "web"
	in.Trigger = storage.TriggerScheduled
	if _, err := mgr.StartRun(context.Background(), in); err == nil {
		t.Fatal("interactive consent accepted on scheduled run")
	}
}
