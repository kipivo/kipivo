package chat_test

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

func ptr(s string) *string { return &s }

func TestLegacyOutputLimitsAreScopedToFailedChatTurns(t *testing.T) {
	ctx := t.Context()
	store, err := sqlite.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	svc := chat.NewService(store)
	conv, err := svc.CreateConversation(ctx, chat.CreateInput{})
	if err != nil {
		t.Fatal(err)
	}
	for i, input := range []string{"selected", "other"} {
		if err := store.Messages().Create(ctx, storage.Message{ID: input, ConversationID: conv.ID,
			Role: storage.RoleUser, Position: int64(i + 1), CompletionState: storage.CompletionComplete}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := store.Conversations().UpdateSelection(ctx, conv.ID, ptr("selected"), conv.SelectionRevision); err != nil {
		t.Fatal(err)
	}
	legacy := apperr.CodeProviderUnavailable
	for _, item := range []struct{ run, input, kind, status string }{
		{"visible", "selected", "chat", "truncated"},
		{"outage", "selected", "chat", "failed"},
		{"compaction", "selected", "summary", "truncated"},
		{"sibling", "other", "chat", "truncated"},
	} {
		run := storage.Run{ID: item.run, ConversationID: conv.ID, InputMessageID: item.input, BotID: conv.BotID,
			ClientRequestID: item.run, Trigger: storage.TriggerInteractive, Status: storage.RunStatusFailed, ErrorCode: &legacy}
		if err := store.Runs().Create(ctx, run); err != nil {
			t.Fatal(err)
		}
		call := storage.ModelCall{ID: item.run + "-call", ConversationID: conv.ID, RunID: item.run, Kind: item.kind,
			Status: item.status, ErrorCode: string(legacy), Snapshot: storage.ContextSnapshot{MaxOutput: 2048}}
		if err := store.Conversations().StartCall(ctx, call); err != nil {
			t.Fatal(err)
		}
		if err := store.Conversations().EndCall(ctx, call); err != nil {
			t.Fatal(err)
		}
	}
	snap, err := svc.OpenConversation(ctx, conv.ID)
	if err != nil || len(snap.UnattachedTerminalRuns) != 3 || len(snap.OutputLimits) != 1 || snap.OutputLimits["visible"] != 2048 {
		t.Fatal("mismatched legacy output limits", err)
	}
	saved, err := store.Runs().Get(ctx, "visible")
	if err != nil || saved.ErrorCode == nil || *saved.ErrorCode != legacy {
		t.Fatal("reading the snapshot rewrote history", err)
	}
}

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
	renamed, err := svc.UpdateConversation(ctx, chat.UpdateConversationInput{
		ConversationID: c1.ID,
		Title:          new("  Renamed First  "),
	})
	if err != nil {
		t.Fatalf("UpdateConversation failed: %v", err)
	}
	if renamed.Title != "Renamed First" || renamed.SelectionRevision != c1.SelectionRevision {
		t.Fatalf("unexpected renamed conversation: %+v", renamed)
	}
	if _, err := svc.UpdateConversation(ctx, chat.UpdateConversationInput{
		ConversationID: c1.ID,
		Title:          new("   "),
	}); err == nil {
		t.Fatal("expected empty title to fail")
	}

	// Pinning c1 floats it to the top ahead of newer c3 and c2.
	pinned, err := svc.UpdateConversation(ctx, chat.UpdateConversationInput{
		ConversationID: c1.ID,
		Pinned:         new(true),
	})
	if err != nil || pinned.PinnedAt == nil {
		t.Fatalf("UpdateConversation(true) failed: %v, %+v", err, pinned)
	}
	if pinned.Title != renamed.Title {
		t.Fatal("pinning overwrote the title")
	}
	for _, patch := range []chat.UpdateConversationInput{
		{ConversationID: c1.ID},
		{ConversationID: c1.ID, Title: new("  "), Pinned: new(false)},
	} {
		if _, err := svc.UpdateConversation(ctx, patch); err == nil {
			t.Fatal("invalid metadata patch succeeded")
		}
	}
	again, err := svc.UpdateConversation(ctx, chat.UpdateConversationInput{
		ConversationID: c1.ID, Title: new(" Updated "),
	})
	if err != nil || again.PinnedAt == nil || !again.PinnedAt.Equal(*pinned.PinnedAt) || again.Title != "Updated" {
		t.Fatalf("rename lost the original pin: %+v, %v", again, err)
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
	if page1.PendingFiles == nil || *page1.PendingFiles != 0 || page2.PendingFiles != nil {
		t.Fatal("only the first page should include the cleanup count")
	}

	// Unpinning c1 restores reverse chronological order.
	unpinned, err := svc.UpdateConversation(ctx, chat.UpdateConversationInput{
		ConversationID: c1.ID,
		Title:          new(" First "),
		Pinned:         new(false),
	})
	if err != nil || unpinned.PinnedAt != nil || unpinned.Title != "First" || unpinned.SelectionRevision != c1.SelectionRevision {
		t.Fatalf("UpdateConversation(false) failed: %v, %+v", err, unpinned)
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

type rollbackStore struct{ storage.Store }

func (s rollbackStore) WithinTx(ctx context.Context, fn func(context.Context, storage.Tx) error) error {
	return s.Store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		if err := fn(ctx, tx); err != nil {
			return err
		}
		return errors.New("injected transaction failure")
	})
}

// Fail the final read used to build a snapshot, after any command writes.
type unavailableOriginsStore struct{ storage.Store }
type unavailableOriginsTx struct{ storage.Tx }
type unavailableOriginsRepo struct{ storage.BotRepository }

func (s unavailableOriginsStore) WithinTx(ctx context.Context, fn func(context.Context, storage.Tx) error) error {
	return s.Store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		return fn(ctx, unavailableOriginsTx{tx})
	})
}

func (tx unavailableOriginsTx) Bots() storage.BotRepository {
	return unavailableOriginsRepo{tx.Tx.Bots()}
}

func (unavailableOriginsRepo) DelegationOrigins(context.Context, string) (map[string]string, error) {
	return nil, errors.New("injected projection failure")
}

func conversationWithAnswer(t *testing.T) (*sqlite.Store, storage.Conversation) {
	t.Helper()
	ctx := t.Context()
	store, err := sqlite.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	c, err := chat.NewService(store).CreateConversation(ctx, chat.CreateInput{})
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range []storage.Message{
		{ID: "q", ConversationID: c.ID, Role: storage.RoleUser, Position: 1, CompletionState: storage.CompletionComplete},
		{ID: "a", ConversationID: c.ID, Role: storage.RoleAssistant, Position: 2, ParentMessageID: ptr("q"), CompletionState: storage.CompletionComplete},
	} {
		if err := store.Messages().Create(ctx, m); err != nil {
			t.Fatal(err)
		}
	}
	return store, c
}

func TestSnapshotsRequireSuccessfulCommit(t *testing.T) {
	t.Run("commit failure", func(t *testing.T) {
		store, c := conversationWithAnswer(t)
		checkAbortedSnapshots(t, store, c, chat.NewService(rollbackStore{store}))
	})
	t.Run("projection failure", func(t *testing.T) {
		store, c := conversationWithAnswer(t)
		checkAbortedSnapshots(t, store, c, chat.NewService(unavailableOriginsStore{store}))
	})
}

func checkAbortedSnapshots(t *testing.T, store storage.Store, c storage.Conversation, svc chat.Service) {
	t.Helper()
	ctx := t.Context()
	check := func(snap chat.Snapshot, err error) {
		t.Helper()
		if err == nil || !reflect.DeepEqual(snap, chat.Snapshot{}) {
			t.Error("returned a snapshot from an aborted transaction")
		}
	}
	check(svc.OpenConversation(ctx, c.ID))
	check(svc.GetConversation(ctx, c.ID))
	check(svc.SelectBranch(ctx, chat.SelectBranchInput{ConversationID: c.ID, TargetMessageID: "a", ExpectedRevision: c.SelectionRevision}))
	check(svc.SaveLocalAnswerEdit(ctx, chat.SaveLocalAnswerEditInput{ConversationID: c.ID, MessageID: "a", Content: ptr("edit")}))
	if got, err := store.Conversations().Get(ctx, c.ID); err != nil || got.SelectionRevision != c.SelectionRevision || got.ActiveLeafMessageID != nil {
		t.Fatal("selection survived rollback", err)
	}
	if m, err := store.Messages().Get(ctx, "q"); err != nil || m.LastSelectedChildID != nil {
		t.Fatal("child hint survived rollback", err)
	}
	if m, err := store.Messages().Get(ctx, "a"); err != nil || m.LocalEdit != nil {
		t.Fatal("local edit survived rollback", err)
	}
}

func TestSelectBranchIgnoresHintOutsideSubtree(t *testing.T) {
	ctx := t.Context()
	store, c := conversationWithAnswer(t)
	for _, m := range []storage.Message{
		{ID: "other", ConversationID: c.ID, Role: storage.RoleUser, Position: 4, CompletionState: storage.CompletionComplete},
		{ID: "newest", ConversationID: c.ID, Role: storage.RoleAssistant, Position: 3, ParentMessageID: ptr("q"), CompletionState: storage.CompletionComplete},
	} {
		if err := store.Messages().Create(ctx, m); err != nil {
			t.Fatal(err)
		}
	}
	if err := store.Messages().UpdateLastSelectedChild(ctx, "q", "other"); err != nil {
		t.Fatal(err)
	}
	svc := chat.NewService(store)
	snap, err := svc.SelectBranch(ctx, chat.SelectBranchInput{ConversationID: c.ID, TargetMessageID: "q", ExpectedRevision: c.SelectionRevision})
	if err != nil || len(snap.SelectedPath) != 2 || snap.SelectedPath[1].ID != "newest" {
		t.Fatal("a stale child hint escaped the selected subtree", err)
	}
	if hint := snap.SelectedPath[0].LastSelectedChildID; hint == nil || *hint != "newest" {
		t.Fatal("snapshot missed the repaired hint")
	}
	if reopened, err := svc.GetConversation(ctx, c.ID); err != nil || !reflect.DeepEqual(snap, reopened) {
		t.Fatal("snapshot differs from committed selection", err)
	}
}

func TestDraftPreservesTextAndRejectsInvalidChanges(t *testing.T) {
	ctx := t.Context()
	store, c := conversationWithAnswer(t)
	svc := chat.NewService(store)
	const text = "  unsent draft\n"
	if err := svc.SaveDraft(ctx, " "+c.ID+" ", text); err != nil {
		t.Fatal(err)
	}
	if err := svc.SaveDraft(ctx, c.ID, strings.Repeat("x", (1<<20)+1)); err == nil {
		t.Fatal("oversized draft accepted")
	}
	if err := chat.NewService(rollbackStore{store}).SaveDraft(ctx, c.ID, ""); err == nil {
		t.Fatal("aborted clear returned success")
	}
	if snap, err := svc.OpenConversation(ctx, c.ID); err != nil || snap.Composer == nil || snap.Composer.Draft != text {
		t.Fatal("draft lost after failed changes", err)
	}
	if err := svc.SaveDraft(ctx, c.ID, ""); err != nil {
		t.Fatal(err)
	}
	if draft, err := store.Conversations().Draft(ctx, c.ID); err != nil || draft != "" {
		t.Fatal("clear did not remove the draft", err)
	}
}

func TestChatCommandsCannotMutatePrivateExecution(t *testing.T) {
	ctx := t.Context()
	store, c := conversationWithAnswer(t)
	svc := chat.NewService(store)
	if err := store.Schedules().Create(ctx, storage.Schedule{
		ID: "s", BotID: c.BotID, Action: storage.ActionPrompt, TokenLimit: 100, ConfigHash: "hash", ProviderID: "fixture", ModelID: "fixture",
	}); err != nil {
		t.Fatal(err)
	}
	if ok, err := store.Schedules().CreateOccurrence(ctx, storage.ScheduleOccurrence{
		ID: "o", ScheduleID: "s", ScheduledFor: time.Now(), Status: storage.OccurrencePending,
	}); !ok || err != nil {
		t.Fatal("create occurrence", err)
	}
	if err := store.Runs().Create(ctx, storage.Run{
		ID: "r", ConversationID: c.ID, InputMessageID: "q", ClientRequestID: "request", BotID: c.BotID,
		BotRevision: 1, Trigger: storage.TriggerScheduled, Status: storage.RunStatusRunning,
	}); err != nil {
		t.Fatal(err)
	}
	if err := store.Schedules().LinkExecution(ctx, "o", c.ID, "r"); err != nil {
		t.Fatal(err)
	}
	notFound := func(err error) {
		t.Helper()
		var appErr *apperr.Error
		if !errors.As(err, &appErr) || appErr.DisplayKey != "chat.conversation_not_found" {
			t.Errorf("expected hidden conversation to look absent, got %v", err)
		}
	}
	_, err := svc.UpdateConversation(ctx, chat.UpdateConversationInput{ConversationID: c.ID, Title: ptr("rename"), Pinned: new(true)})
	notFound(err)
	_, err = svc.SelectBranch(ctx, chat.SelectBranchInput{ConversationID: c.ID, TargetMessageID: "a", ExpectedRevision: c.SelectionRevision})
	notFound(err)
	_, err = svc.SaveLocalAnswerEdit(ctx, chat.SaveLocalAnswerEditInput{ConversationID: c.ID, MessageID: "a", Content: ptr("edit")})
	notFound(err)
	notFound(svc.SaveDraft(ctx, c.ID, "draft"))
	notFound(svc.SaveDraft(ctx, c.ID, ""))
	// Deletion is idempotent for an absent conversation. It must not reveal a private run.
	if err := svc.DeleteConversation(ctx, c.ID); err != nil {
		t.Error("private deletion disclosed a run", err)
	}
	if res, err := svc.BulkDeleteConversations(ctx, chat.BulkDeleteConversationsInput{ConversationIDs: []string{c.ID, "absent"}}); err != nil ||
		len(res.SkippedActiveIDs) != 0 || !reflect.DeepEqual(res.DeletedIDs, []string{c.ID, "absent"}) {
		t.Error("bulk deletion distinguished a private run from an absent conversation", err)
	}
	if got, err := store.Conversations().GetForRun(ctx, c.ID, "r"); err != nil || !reflect.DeepEqual(got, c) {
		t.Error("private execution changed or became unavailable to its worker", err)
	}
	if m, err := store.Messages().Get(ctx, "q"); err != nil || m.LastSelectedChildID != nil {
		t.Error("private child hint changed", err)
	}
	if m, err := store.Messages().Get(ctx, "a"); err != nil || m.LocalEdit != nil {
		t.Error("private edit persisted", err)
	}
	if text, err := store.Conversations().Draft(ctx, c.ID); err != nil || text != "" {
		t.Error("private draft persisted", err)
	}
}

func TestBulkDeleteReportsOnlyCommittedDeletions(t *testing.T) {
	ctx := t.Context()
	store, err := sqlite.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	svc := chat.NewService(store)
	var in chat.BulkDeleteConversationsInput
	for range 2 {
		conv, err := svc.CreateConversation(ctx, chat.CreateInput{})
		if err != nil {
			t.Fatal(err)
		}
		in.ConversationIDs = append(in.ConversationIDs, conv.ID)
	}
	result, err := chat.NewService(rollbackStore{store}).BulkDeleteConversations(ctx, in)
	if err == nil || len(result.DeletedIDs) != 0 {
		t.Fatalf("reported uncommitted deletions: %+v, %v", result, err)
	}
	page, err := svc.ListConversations(ctx, chat.ListInput{})
	if err != nil || len(page.Items) != 2 {
		t.Fatalf("delete was not atomic: %d rows, %v", len(page.Items), err)
	}
}
