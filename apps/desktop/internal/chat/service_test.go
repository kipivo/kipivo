package chat_test

import (
	"context"
	"errors"
	"testing"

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
