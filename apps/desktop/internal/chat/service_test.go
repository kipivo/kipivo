package chat_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"kipivo.local/desktop/internal/apperr"
	"kipivo.local/desktop/internal/chat"
	"kipivo.local/desktop/internal/storage"
	"kipivo.local/desktop/internal/storage/sqlite"
)

func ptr(s string) *string { return &s }

func TestServiceCreateRestoreSelectBranchLocalEditAndDelete(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()

	store, err := sqlite.Open(ctx, dir)
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}

	svc := chat.NewService(store)

	conv, err := svc.CreateConversation(ctx, chat.CreateInput{Title: "First offline chat"})
	if err != nil {
		t.Fatalf("CreateConversation failed: %v", err)
	}
	if conv.BotID != sqlite.DefaultBotID || conv.SelectionRevision != 1 {
		t.Fatalf("unexpected conversation: %+v", conv)
	}

	// Seed a branching turn (Q -> A1 -> F -> G, and Q -> A2) through the repositories.
	seed := []storage.Message{
		{
			ID: "q1", ConversationID: conv.ID, Role: storage.RoleUser, Position: 1,
			CompletionState: storage.CompletionComplete,
			Parts:           []storage.MessagePart{{Ordinal: 0, Kind: storage.PartKindText, Content: "Question"}},
		},
		{
			ID: "a1", ConversationID: conv.ID, ParentMessageID: ptr("q1"), Role: storage.RoleAssistant, Position: 2,
			CompletionState: storage.CompletionComplete, LastSelectedChildID: ptr("f1"),
			Parts: []storage.MessagePart{{Ordinal: 0, Kind: storage.PartKindText, Content: "Answer 1"}},
		},
		{
			ID: "f1", ConversationID: conv.ID, ParentMessageID: ptr("a1"), Role: storage.RoleUser, Position: 3,
			CompletionState: storage.CompletionComplete, LastSelectedChildID: ptr("g1"),
			Parts: []storage.MessagePart{{Ordinal: 0, Kind: storage.PartKindText, Content: "Follow-up"}},
		},
		{
			ID: "g1", ConversationID: conv.ID, ParentMessageID: ptr("f1"), Role: storage.RoleAssistant, Position: 4,
			CompletionState: storage.CompletionComplete,
			Parts:           []storage.MessagePart{{Ordinal: 0, Kind: storage.PartKindText, Content: "Follow-up answer"}},
		},
		{
			ID: "a2", ConversationID: conv.ID, ParentMessageID: ptr("q1"), Role: storage.RoleAssistant, Position: 5,
			CompletionState: storage.CompletionComplete,
			Parts:           []storage.MessagePart{{Ordinal: 0, Kind: storage.PartKindText, Content: "Answer 2"}},
		},
	}
	for _, m := range seed {
		if err := store.Messages().Create(ctx, m); err != nil {
			t.Fatalf("seed message %s failed: %v", m.ID, err)
		}
	}
	if _, err := store.Conversations().UpdateSelection(ctx, conv.ID, ptr("a2"), 1); err != nil {
		t.Fatalf("UpdateSelection failed: %v", err)
	}

	// Close and reopen store to prove offline persistence & restoration.
	if err := store.Close(); err != nil {
		t.Fatalf("Close failed: %v", err)
	}
	store2, err := sqlite.Open(ctx, dir)
	if err != nil {
		t.Fatalf("reopen failed: %v", err)
	}
	defer store2.Close()

	svc2 := chat.NewService(store2)

	listed, err := svc2.ListConversations(ctx, chat.ListInput{Limit: 10})
	if err != nil || len(listed.Items) != 1 || listed.Items[0].ID != conv.ID {
		t.Fatalf("unexpected list result: %+v (err=%v)", listed, err)
	}

	snap, err := svc2.GetConversation(ctx, conv.ID)
	if err != nil {
		t.Fatalf("GetConversation failed: %v", err)
	}
	if len(snap.SelectedPath) != 2 || snap.SelectedPath[0].ID != "q1" || snap.SelectedPath[1].ID != "a2" {
		t.Fatalf("unexpected selected path: %+v", snap.SelectedPath)
	}
	if len(snap.Siblings) != 1 || snap.Siblings[0].MessageID != "a2" || snap.Siblings[0].Index != 1 {
		t.Fatalf("unexpected siblings: %+v", snap.Siblings)
	}

	// Switch from a2 to a1 with restore_subtree -> should restore q1 -> a1 -> f1 -> g1!
	restored, err := svc2.SelectBranch(ctx, chat.SelectBranchInput{
		ConversationID:   conv.ID,
		TargetMessageID:  "a1",
		Mode:             chat.BranchSelectRestoreSubtree,
		ExpectedRevision: snap.Conversation.SelectionRevision,
	})
	if err != nil {
		t.Fatalf("SelectBranch failed: %v", err)
	}
	if len(restored.SelectedPath) != 4 || restored.SelectedPath[3].ID != "g1" {
		t.Fatalf("expected subtree restored to g1, got %+v", restored.SelectedPath)
	}

	// Stale revision must fail with STALE_SELECTION.
	_, err = svc2.SelectBranch(ctx, chat.SelectBranchInput{
		ConversationID:   conv.ID,
		TargetMessageID:  "a2",
		Mode:             chat.BranchSelectRestoreSubtree,
		ExpectedRevision: snap.Conversation.SelectionRevision,
	})
	var appErr *apperr.Error
	if !errors.As(err, &appErr) || appErr.Code != apperr.CodeStaleSelection {
		t.Fatalf("expected STALE_SELECTION, got %v", err)
	}

	// SaveLocalAnswerEdit updates assistant overlay without changing generated parts.
	edited, err := svc2.SaveLocalAnswerEdit(ctx, chat.SaveLocalAnswerEditInput{
		ConversationID: conv.ID,
		MessageID:      "g1",
		Content:        ptr("Edited locally"),
	})
	if err != nil {
		t.Fatalf("SaveLocalAnswerEdit failed: %v", err)
	}
	last := edited.SelectedPath[3]
	if last.LocalEdit == nil || *last.LocalEdit != "Edited locally" || last.Parts[0].Content != "Follow-up answer" {
		t.Fatalf("unexpected local edit result: %+v", last)
	}

	// Delete conversation and confirm GetConversation reports not found.
	if err := svc2.DeleteConversation(ctx, conv.ID); err != nil {
		t.Fatalf("DeleteConversation failed: %v", err)
	}
	_, err = svc2.GetConversation(ctx, conv.ID)
	if !errors.As(err, &appErr) || appErr.Code != apperr.CodeStorageUnavailable {
		t.Fatalf("expected STORAGE_UNAVAILABLE after delete, got %v", err)
	}
}

func TestRenamePinAndBulkDeleteConversations(t *testing.T) {
	ctx := context.Background()
	store, err := sqlite.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}
	defer store.Close()

	svc := chat.NewService(store)

	c1, err := svc.CreateConversation(ctx, chat.CreateInput{Title: "First"})
	if err != nil {
		t.Fatalf("create c1: %v", err)
	}
	time.Sleep(2 * time.Millisecond)
	c2, err := svc.CreateConversation(ctx, chat.CreateInput{Title: "Second"})
	if err != nil {
		t.Fatalf("create c2: %v", err)
	}
	time.Sleep(2 * time.Millisecond)
	c3, err := svc.CreateConversation(ctx, chat.CreateInput{Title: "Third"})
	if err != nil {
		t.Fatalf("create c3: %v", err)
	}

	// Rename trims title and keeps selection revision intact.
	renamed, err := svc.RenameConversation(ctx, chat.RenameConversationInput{
		ConversationID: c1.ID,
		Title:          "  Renamed First  ",
	})
	if err != nil {
		t.Fatalf("RenameConversation failed: %v", err)
	}
	if renamed.Title != "Renamed First" || renamed.SelectionRevision != c1.SelectionRevision {
		t.Fatalf("unexpected renamed conversation: %+v", renamed)
	}
	if _, err := svc.RenameConversation(ctx, chat.RenameConversationInput{
		ConversationID: c1.ID,
		Title:          "   ",
	}); err == nil {
		t.Fatal("expected empty title to fail")
	}

	// Pinning c1 floats it to the top ahead of newer c3 and c2.
	pinned, err := svc.SetConversationPinned(ctx, chat.SetConversationPinnedInput{
		ConversationID: c1.ID,
		Pinned:         true,
	})
	if err != nil || pinned.PinnedAt == nil {
		t.Fatalf("SetConversationPinned(true) failed: %v, %+v", err, pinned)
	}

	page1, err := svc.ListConversations(ctx, chat.ListInput{Limit: 2})
	if err != nil {
		t.Fatalf("ListConversations page1: %v", err)
	}
	if len(page1.Items) != 2 || page1.Items[0].ID != c1.ID || page1.Items[1].ID != c3.ID || page1.NextCursor == "" {
		t.Fatalf("unexpected page1 order: %+v", page1)
	}
	page2, err := svc.ListConversations(ctx, chat.ListInput{Cursor: page1.NextCursor, Limit: 2})
	if err != nil {
		t.Fatalf("ListConversations page2: %v", err)
	}
	if len(page2.Items) != 1 || page2.Items[0].ID != c2.ID || page2.NextCursor != "" {
		t.Fatalf("unexpected page2 order: %+v", page2)
	}

	// Unpinning c1 restores reverse chronological order.
	unpinned, err := svc.SetConversationPinned(ctx, chat.SetConversationPinnedInput{
		ConversationID: c1.ID,
		Pinned:         false,
	})
	if err != nil || unpinned.PinnedAt != nil {
		t.Fatalf("SetConversationPinned(false) failed: %v, %+v", err, unpinned)
	}
	allAfterUnpin, err := svc.ListConversations(ctx, chat.ListInput{Limit: 10})
	if err != nil {
		t.Fatalf("ListConversations after unpin: %v", err)
	}
	if len(allAfterUnpin.Items) != 3 || allAfterUnpin.Items[0].ID != c3.ID || allAfterUnpin.Items[2].ID != c1.ID {
		t.Fatalf("unexpected order after unpin: %+v", allAfterUnpin.Items)
	}

	// Seed an active run on c2 so BulkDeleteConversations skips c2 while deleting c1 and c3.
	if err := store.Messages().Create(ctx, storage.Message{
		ID:              "msg_active",
		ConversationID:  c2.ID,
		Role:            storage.RoleUser,
		Position:        1,
		CompletionState: storage.CompletionComplete,
		Parts:           []storage.MessagePart{{MessageID: "msg_active", Ordinal: 0, Kind: storage.PartKindText, Content: "hi"}},
	}); err != nil {
		t.Fatalf("create msg_active: %v", err)
	}
	if err := store.Runs().Create(ctx, storage.Run{
		ID:                 "run_active",
		ConversationID:     c2.ID,
		InputMessageID:     "msg_active",
		ClientRequestID:    "req_active",
		RequestFingerprint: "fp",
		BotID:              c2.BotID,
		BotRevision:        1,
		Trigger:            storage.TriggerInteractive,
		ProviderID:         "builtin_offline",
		ModelID:            "demo",
		Status:             storage.RunStatusRunning,
	}); err != nil {
		t.Fatalf("create run_active: %v", err)
	}

	bulkRes, err := svc.BulkDeleteConversations(ctx, chat.BulkDeleteConversationsInput{
		ConversationIDs: []string{c1.ID, c2.ID, c3.ID, c1.ID},
	})
	if err != nil {
		t.Fatalf("BulkDeleteConversations failed: %v", err)
	}
	if len(bulkRes.DeletedIDs) != 2 || len(bulkRes.SkippedActiveIDs) != 1 || bulkRes.SkippedActiveIDs[0] != c2.ID {
		t.Fatalf("unexpected bulk delete result: %+v", bulkRes)
	}

	remaining, err := svc.ListConversations(ctx, chat.ListInput{Limit: 10})
	if err != nil {
		t.Fatalf("ListConversations remaining: %v", err)
	}
	if len(remaining.Items) != 1 || remaining.Items[0].ID != c2.ID {
		t.Fatalf("expected only c2 remaining, got %+v", remaining.Items)
	}
}
