package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"kipivo.local/desktop/internal/apperr"
	"kipivo.local/desktop/internal/permissions"
	"kipivo.local/desktop/internal/storage"
	"kipivo.local/desktop/internal/tools"
)

func strPtr(s string) *string { return &s }

func assertAppErrCode(t *testing.T, err error, want apperr.Code) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error with code %s, got nil", want)
	}
	var appErr *apperr.Error
	if !errors.As(err, &appErr) {
		t.Fatalf("expected *apperr.Error (%s), got %T: %v", want, err, err)
	}
	if appErr.Code != want {
		t.Fatalf("expected error code %s, got %s (%s)", want, appErr.Code, appErr.DisplayKey)
	}
}

func TestOpenInitializesDefaultBotOnceAcrossReopen(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()

	store1, err := Open(ctx, dir)
	if err != nil {
		t.Fatalf("first Open failed: %v", err)
	}
	bot1, err := store1.Bots().EnsureDefault(ctx)
	if err != nil {
		t.Fatalf("EnsureDefault failed: %v", err)
	}
	if !bot1.IsDefault || bot1.ID != DefaultBotID {
		t.Fatalf("unexpected default bot: %+v", bot1)
	}

	conv := storage.Conversation{
		ID:    "conv_1",
		BotID: bot1.ID,
		Title: "Offline test",
	}
	if err := store1.Conversations().Create(ctx, conv); err != nil {
		t.Fatalf("Create conversation failed: %v", err)
	}
	msg := storage.Message{
		ID:              "msg_1",
		ConversationID:  conv.ID,
		Role:            storage.RoleUser,
		Position:        1,
		CompletionState: storage.CompletionComplete,
		Parts: []storage.MessagePart{
			{MessageID: "msg_1", Ordinal: 0, Kind: storage.PartKindText, Content: "Hello offline"},
		},
	}
	if err := store1.Messages().Create(ctx, msg); err != nil {
		t.Fatalf("Create message failed: %v", err)
	}
	if _, err := store1.Conversations().UpdateSelection(ctx, conv.ID, strPtr(msg.ID), 1); err != nil {
		t.Fatalf("UpdateSelection failed: %v", err)
	}
	if err := store1.Close(); err != nil {
		t.Fatalf("Close failed: %v", err)
	}

	store2, err := Open(ctx, dir)
	if err != nil {
		t.Fatalf("reopen failed: %v", err)
	}
	defer store2.Close()

	bot2, err := store2.Bots().EnsureDefault(ctx)
	if err != nil {
		t.Fatalf("EnsureDefault on reopen failed: %v", err)
	}
	if bot2.ID != bot1.ID || !bot2.CreatedAt.Equal(bot1.CreatedAt) {
		t.Fatalf("default bot changed across reopen: %+v vs %+v", bot1, bot2)
	}

	gotConv, err := store2.Conversations().Get(ctx, conv.ID)
	if err != nil {
		t.Fatalf("Get conversation after reopen failed: %v", err)
	}
	if gotConv.ActiveLeafMessageID == nil || *gotConv.ActiveLeafMessageID != msg.ID || gotConv.SelectionRevision != 2 {
		t.Fatalf("unexpected restored conversation: %+v", gotConv)
	}
	gotMsgs, err := store2.Messages().ListByConversation(ctx, conv.ID)
	if err != nil || len(gotMsgs) != 1 || len(gotMsgs[0].Parts) != 1 || gotMsgs[0].Parts[0].Content != "Hello offline" {
		t.Fatalf("unexpected restored messages: err=%v msgs=%+v", err, gotMsgs)
	}
}

func TestExclusiveWriterLock(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()

	store1, err := Open(ctx, dir)
	if err != nil {
		t.Fatalf("first Open failed: %v", err)
	}

	_, err = Open(ctx, dir)
	assertAppErrCode(t, err, apperr.CodeStorageUnavailable)

	if err := store1.Close(); err != nil {
		t.Fatalf("Close failed: %v", err)
	}

	store2, err := Open(ctx, dir)
	if err != nil {
		t.Fatalf("Open after release failed: %v", err)
	}
	_ = store2.Close()
}

func TestUnsupportedNewerSchemaVersionRefused(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()

	store, err := Open(ctx, dir)
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}
	if err := store.Close(); err != nil {
		t.Fatalf("Close failed: %v", err)
	}

	rawDB, err := sql.Open("sqlite", filepath.Join(dir, dbFileName))
	if err != nil {
		t.Fatalf("raw open failed: %v", err)
	}
	if _, err := rawDB.ExecContext(ctx, "PRAGMA user_version = 99;"); err != nil {
		_ = rawDB.Close()
		t.Fatalf("set user_version failed: %v", err)
	}
	_ = rawDB.Close()

	_, err = Open(ctx, dir)
	assertAppErrCode(t, err, apperr.CodeStorageUnavailable)

	// Confirm the database version was not modified.
	checkDB, err := sql.Open("sqlite", filepath.Join(dir, dbFileName))
	if err != nil {
		t.Fatalf("recheck open failed: %v", err)
	}
	defer checkDB.Close()
	ver, err := readUserVersion(ctx, checkDB)
	if err != nil || ver != 99 {
		t.Fatalf("expected untouched version 99, got %d (err=%v)", ver, err)
	}
}

func TestFailedMigrationRollsBackAndPreservesStore(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()

	store1, err := Open(ctx, dir)
	if err != nil {
		t.Fatalf("Open v1 failed: %v", err)
	}
	if err := store1.Conversations().Create(ctx, storage.Conversation{ID: "conv_keep", Title: "Keep me"}); err != nil {
		t.Fatalf("Create failed: %v", err)
	}
	if err := store1.Close(); err != nil {
		t.Fatalf("Close failed: %v", err)
	}

	brokenMigrations := append([]migration{}, defaultMigrations...)
	brokenMigrations = append(brokenMigrations, migration{
		version: CurrentSchemaVersion + 1,
		sql:     "CREATE TABLE temp_partial (id TEXT); THIS IS INVALID SQL;",
	})
	_, err = openWithOptions(ctx, dir, openOptions{migrations: brokenMigrations})
	assertAppErrCode(t, err, apperr.CodeStorageUnavailable)

	// Reopen with normal v1 migrations: original data must be intact.
	store2, err := Open(ctx, dir)
	if err != nil {
		t.Fatalf("reopen after failed migration failed: %v", err)
	}
	defer store2.Close()

	conv, err := store2.Conversations().Get(ctx, "conv_keep")
	if err != nil || conv.Title != "Keep me" {
		t.Fatalf("expected original conversation intact, got %+v (err=%v)", conv, err)
	}
}

func TestCrossConversationParentRejected(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, t.TempDir())
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}
	defer store.Close()

	for _, id := range []string{"conv_a", "conv_b"} {
		if err := store.Conversations().Create(ctx, storage.Conversation{ID: id, Title: id}); err != nil {
			t.Fatalf("Create %s failed: %v", id, err)
		}
	}
	if err := store.Messages().Create(ctx, storage.Message{
		ID:              "msg_a1",
		ConversationID:  "conv_a",
		Role:            storage.RoleUser,
		Position:        1,
		CompletionState: storage.CompletionComplete,
	}); err != nil {
		t.Fatalf("Create msg_a1 failed: %v", err)
	}

	err = store.Messages().Create(ctx, storage.Message{
		ID:              "msg_b1",
		ConversationID:  "conv_b",
		ParentMessageID: strPtr("msg_a1"),
		Role:            storage.RoleAssistant,
		Position:        1,
		CompletionState: storage.CompletionComplete,
	})
	assertAppErrCode(t, err, apperr.CodeStorageUnavailable)
}

func TestConversationSelectionOptimisticRevisionAndCascadeDelete(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, t.TempDir())
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}
	defer store.Close()

	conv := storage.Conversation{ID: "conv_del", Title: "Delete me"}
	if err := store.Conversations().Create(ctx, conv); err != nil {
		t.Fatalf("Create conv failed: %v", err)
	}
	if err := store.Messages().Create(ctx, storage.Message{
		ID:              "m_u1",
		ConversationID:  conv.ID,
		Role:            storage.RoleUser,
		Position:        1,
		CompletionState: storage.CompletionComplete,
		Parts:           []storage.MessagePart{{Ordinal: 0, Kind: storage.PartKindText, Content: "q"}},
	}); err != nil {
		t.Fatalf("Create msg failed: %v", err)
	}

	// Optimistic revision check.
	rev, err := store.Conversations().UpdateSelection(ctx, conv.ID, strPtr("m_u1"), 1)
	if err != nil || rev != 2 {
		t.Fatalf("expected rev 2, got %d (err=%v)", rev, err)
	}
	_, err = store.Conversations().UpdateSelection(ctx, conv.ID, strPtr("m_u1"), 1)
	assertAppErrCode(t, err, apperr.CodeStaleSelection)

	// Active run blocks deletion.
	run := storage.Run{
		ID:                 "run_1",
		ConversationID:     conv.ID,
		InputMessageID:     "m_u1",
		ClientRequestID:    "req_1",
		RequestFingerprint: "fp_1",
		BotID:              DefaultBotID,
		BotRevision:        1,
		Trigger:            storage.TriggerInteractive,
		ProviderID:         "prov_1",
		ModelID:            "model_1",
		Status:             storage.RunStatusRunning,
	}
	if err := store.Runs().Create(ctx, run); err != nil {
		t.Fatalf("Create run failed: %v", err)
	}
	if err := store.Runs().AppendEvent(ctx, storage.RunEvent{
		RunID:   run.ID,
		Seq:     1,
		Kind:    storage.EventRunStarted,
		Payload: []byte(`{"ok":true}`),
	}); err != nil {
		t.Fatalf("AppendEvent failed: %v", err)
	}

	err = store.Conversations().Delete(ctx, conv.ID)
	assertAppErrCode(t, err, apperr.CodeRunBusy)

	// Mark run terminal -> deletion cascades cleanly.
	if err := store.Runs().UpdateStatus(ctx, run.ID, storage.RunStatusRunning, storage.RunStatusFailed, strPtr("PROVIDER_TIMEOUT")); err != nil {
		t.Fatalf("UpdateStatus failed: %v", err)
	}
	unattached, err := store.Runs().ListUnattachedTerminalByInput(ctx, []string{"m_u1"})
	if err != nil || len(unattached) != 1 || unattached[0].ID != run.ID {
		t.Fatalf("expected 1 unattached terminal run, got %+v (err=%v)", unattached, err)
	}

	if err := store.Conversations().Delete(ctx, conv.ID); err != nil {
		t.Fatalf("Delete after terminal run failed: %v", err)
	}
	if _, err := store.Conversations().Get(ctx, conv.ID); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("expected conversation deleted, got err=%v", err)
	}
	msgs, err := store.Messages().ListByConversation(ctx, conv.ID)
	if err != nil || len(msgs) != 0 {
		t.Fatalf("expected messages cascaded, got %d (err=%v)", len(msgs), err)
	}
	events, err := store.Runs().ListEventsAfter(ctx, run.ID, 0)
	if err != nil || len(events) != 0 {
		t.Fatalf("expected run events cascaded, got %d (err=%v)", len(events), err)
	}
}

func TestConversationListPaginationAndProviderCRUD(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, t.TempDir())
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}
	defer store.Close()

	base := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	for i, id := range []string{"c1", "c2", "c3"} {
		if err := store.Conversations().Create(ctx, storage.Conversation{
			ID:             id,
			Title:          id,
			LastActivityAt: base.Add(time.Duration(i) * time.Minute),
			CreatedAt:      base.Add(time.Duration(i) * time.Minute),
		}); err != nil {
			t.Fatalf("Create %s failed: %v", id, err)
		}
	}

	page1, cursor, err := store.Conversations().List(ctx, "", 2)
	if err != nil || len(page1) != 2 || page1[0].ID != "c3" || page1[1].ID != "c2" || cursor == "" {
		t.Fatalf("unexpected page1: %+v cursor=%q err=%v", page1, cursor, err)
	}
	page2, nextCursor, err := store.Conversations().List(ctx, cursor, 2)
	if err != nil || len(page2) != 1 || page2[0].ID != "c1" || nextCursor != "" {
		t.Fatalf("unexpected page2: %+v cursor=%q err=%v", page2, nextCursor, err)
	}

	prov := storage.ProviderRecord{
		ID:            "openai_default",
		DisplayName:   "OpenAI",
		Endpoint:      "https://api.openai.com/v1",
		CredentialRef: "keychain:dev.kipivo.next/provider/openai_default",
	}
	if err := store.Providers().Upsert(ctx, prov); err != nil {
		t.Fatalf("Upsert provider failed: %v", err)
	}
	got, err := store.Providers().Get(ctx, prov.ID)
	if err != nil || got.CredentialRef != prov.CredentialRef {
		t.Fatalf("unexpected provider: %+v (err=%v)", got, err)
	}
	if err := store.Providers().Delete(ctx, prov.ID); err != nil {
		t.Fatalf("Delete provider failed: %v", err)
	}
	list, err := store.Providers().List(ctx)
	if err != nil || len(list) != 0 {
		t.Fatalf("expected empty providers, got %+v (err=%v)", list, err)
	}
}

func TestUpgradeV1ToV2AndPersistentBotGrants(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()

	// Open with v1 only, seed a conversation, then close.
	storeV1, err := openWithOptions(ctx, dir, openOptions{migrations: defaultMigrations[:1]})
	if err != nil {
		t.Fatalf("open v1 failed: %v", err)
	}
	if err := storeV1.Conversations().Create(ctx, storage.Conversation{ID: "conv_v1", Title: "From v1"}); err != nil {
		t.Fatalf("create v1 conversation failed: %v", err)
	}
	if err := storeV1.Close(); err != nil {
		t.Fatalf("close v1 failed: %v", err)
	}

	// Reopen with v2: existing conversation survives and grants persist across reopen.
	storeV2, err := Open(ctx, dir)
	if err != nil {
		t.Fatalf("upgrade to v2 failed: %v", err)
	}
	conv, err := storeV2.Conversations().Get(ctx, "conv_v1")
	if err != nil || conv.Title != "From v1" {
		t.Fatalf("v1 conversation lost during upgrade: %+v (err=%v)", conv, err)
	}

	eval := permissions.NewEvaluator(storeV2.GrantStore())
	if err := eval.ResolveApproval(ctx, permissions.ResolveInput{
		BotID:        DefaultBotID,
		Trigger:      storage.TriggerInteractive,
		Capabilities: []tools.Capability{tools.CapWebSearch},
		Choice:       permissions.ChoiceAllowBot,
	}); err != nil {
		t.Fatalf("persist bot grant failed: %v", err)
	}
	if err := storeV2.Close(); err != nil {
		t.Fatalf("close v2 failed: %v", err)
	}

	// Reopen again and confirm search grant persists while page read still asks.
	storeV2Reopened, err := Open(ctx, dir)
	if err != nil {
		t.Fatalf("reopen v2 failed: %v", err)
	}
	defer storeV2Reopened.Close()

	eval2 := permissions.NewEvaluator(storeV2Reopened.GrantStore())
	dSearch, err := eval2.Evaluate(ctx, permissions.EvalRequest{
		CallID:     "c1",
		RunID:      "r1",
		BotID:      DefaultBotID,
		Trigger:    storage.TriggerInteractive,
		Capability: tools.CapWebSearch,
	})
	if err != nil || dSearch.Outcome != permissions.DecisionAllow {
		t.Fatalf("expected persisted search grant to allow, got %+v (err=%v)", dSearch, err)
	}
	dFetch, _ := eval2.Evaluate(ctx, permissions.EvalRequest{
		CallID:     "c2",
		RunID:      "r1",
		BotID:      DefaultBotID,
		Trigger:    storage.TriggerInteractive,
		Capability: tools.CapFetchContent,
	})
	if dFetch.Outcome != permissions.DecisionAsk {
		t.Fatalf("expected page read to still ask, got %+v", dFetch)
	}
}
