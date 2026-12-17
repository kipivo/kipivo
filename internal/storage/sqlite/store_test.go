package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/skills"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/tools"
)

func strPtr(s string) *string { return &s }

func TestNextPositionUsesConversationFloorAndAllBranches(t *testing.T) {
	ctx := t.Context()
	db, err := Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, c := range []storage.Conversation{{ID: "thread", NextPosition: 9}, {ID: "other"}} {
		if err := db.Conversations().Create(ctx, c); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.Messages().NextPosition(ctx, "absent"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("absent conversation", err)
	}
	err = db.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		check := func(id string, want int64) {
			t.Helper()
			if got, err := tx.Messages().NextPosition(ctx, id); err != nil || got != want {
				t.Errorf("next position for %s = %d, want %d (%v)", id, got, want, err)
			}
		}
		check("thread", 9)
		check("other", 1)
		for _, m := range []storage.Message{
			{ID: "elsewhere", ConversationID: "other", Position: 70},
			{ID: "branch", ConversationID: "thread", Position: 12},
			{ID: "older", ConversationID: "thread", Position: 8},
		} {
			m.Role, m.CompletionState = storage.RoleUser, storage.CompletionComplete
			if err := tx.Messages().Create(ctx, m); err != nil {
				return err
			}
		}
		check("thread", 13)
		check("other", 71)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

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
		CredentialRef: "keychain:com.kipivo.desktop/provider/openai_default",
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
	if err := eval.RevokeBotCapability(ctx, DefaultBotID, storage.TriggerInteractive, tools.CapFetchContent); err != nil {
		t.Fatal(err)
	}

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

func TestFTS5SearchAndBotScopedMemoriesAndAttachments(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, t.TempDir())
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer store.Close()

	// Create a second named Bot.
	botB := storage.Bot{ID: "bot_b", Revision: 1, Name: "Bot B"}
	if err := store.Bots().Create(ctx, botB); err != nil {
		t.Fatalf("create bot B: %v", err)
	}

	// Conversations under default Bot and Bot B.
	if err := store.Conversations().Create(ctx, storage.Conversation{ID: "conv_a", BotID: DefaultBotID, Title: "Alpha"}); err != nil {
		t.Fatalf("create conv_a: %v", err)
	}
	if err := store.Conversations().Create(ctx, storage.Conversation{ID: "conv_b", BotID: botB.ID, Title: "Beta"}); err != nil {
		t.Fatalf("create conv_b: %v", err)
	}

	if err := store.Messages().Create(ctx, storage.Message{
		ID:              "msg_a1",
		ConversationID:  "conv_a",
		Role:            storage.RoleUser,
		Position:        1,
		CompletionState: storage.CompletionComplete,
		Parts: []storage.MessagePart{
			{Ordinal: 0, Kind: storage.PartKindText, Content: "Kipivo offline sqlite architecture and 本地检索测试"},
		},
	}); err != nil {
		t.Fatalf("create msg_a1: %v", err)
	}
	if err := store.Messages().Create(ctx, storage.Message{
		ID:              "msg_b1",
		ConversationID:  "conv_b",
		Role:            storage.RoleUser,
		Position:        1,
		CompletionState: storage.CompletionComplete,
		Parts: []storage.MessagePart{
			{Ordinal: 0, Kind: storage.PartKindText, Content: "Kipivo separate workspace note"},
		},
	}); err != nil {
		t.Fatalf("create msg_b1: %v", err)
	}

	// FTS5 search across all Bots.
	hits, err := store.Messages().Search(ctx, "Kipivo", "", 10)
	if err != nil || len(hits) != 2 {
		t.Fatalf("expected 2 FTS5 hits for Kipivo, got %d (err=%v)", len(hits), err)
	}

	// Scoped search for Bot B only.
	hitsB, err := store.Messages().Search(ctx, "Kipivo", botB.ID, 10)
	if err != nil || len(hitsB) != 1 || hitsB[0].ConversationID != "conv_b" {
		t.Fatalf("expected 1 Bot-B scoped hit, got %+v (err=%v)", hitsB, err)
	}

	// CJK search fallback works.
	cjkHits, err := store.Messages().Search(ctx, "本地检索", "", 10)
	if err != nil || len(cjkHits) != 1 || cjkHits[0].MessageID != "msg_a1" {
		t.Fatalf("expected 1 CJK hit, got %+v (err=%v)", cjkHits, err)
	}

	// Deleting conv_a removes its rows from FTS5 via trigger.
	if err := store.Conversations().Delete(ctx, "conv_a"); err != nil {
		t.Fatalf("delete conv_a: %v", err)
	}
	afterDel, err := store.Messages().Search(ctx, "sqlite", "", 10)
	if err != nil || len(afterDel) != 0 {
		t.Fatalf("expected 0 hits after deleting conv_a, got %+v (err=%v)", afterDel, err)
	}

	// Bot-scoped memories stay strictly isolated.
	if err := store.Memories().Create(ctx, storage.BotMemory{ID: "mem_a", BotID: DefaultBotID, Content: "Prefer concise Go code"}); err != nil {
		t.Fatalf("create mem_a: %v", err)
	}
	memsB, err := store.Memories().ListByBot(ctx, botB.ID)
	if err != nil || len(memsB) != 0 {
		t.Fatalf("expected 0 memories for Bot B, got %+v (err=%v)", memsB, err)
	}
	memsA, err := store.Memories().ListByBot(ctx, DefaultBotID)
	if err != nil || len(memsA) != 1 || memsA[0].Content != "Prefer concise Go code" {
		t.Fatalf("expected 1 memory for default Bot, got %+v (err=%v)", memsA, err)
	}
	if err := store.Memories().Delete(ctx, DefaultBotID, "mem_a"); err != nil {
		t.Fatalf("delete mem_a: %v", err)
	}

	// Managed attachment CRUD.
	if err := store.Attachments().Create(ctx, storage.Attachment{
		ID:             "att_1",
		BotID:          botB.ID,
		ConversationID: "conv_b",
		Name:           "notes.txt",
		MimeType:       "text/plain",
		SizeBytes:      12,
		SHA256:         "abc123",
		StoragePath:    "/tmp/notes.txt",
		Excerpt:        "hello notes",
	}); err != nil {
		t.Fatalf("create attachment: %v", err)
	}
	atts, err := store.Attachments().ListByConversation(ctx, "conv_b")
	if err != nil || len(atts) != 1 || atts[0].Name != "notes.txt" {
		t.Fatalf("expected 1 attachment, got %+v (err=%v)", atts, err)
	}
	if _, err := store.Attachments().Delete(ctx, "conv_b", "att_1"); err != nil {
		t.Fatalf("delete attachment: %v", err)
	}
}

func TestSearchEscapesLikeWildcardsAndPreservesUTF8Snippets(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, t.TempDir())
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer store.Close()

	if err := store.Conversations().Create(ctx, storage.Conversation{ID: "conv_like", BotID: DefaultBotID, Title: "Like Test"}); err != nil {
		t.Fatalf("create conv: %v", err)
	}
	longCJK := strings.Repeat("中文检索测试摘要", 40)
	if err := store.Messages().Create(ctx, storage.Message{
		ID:              "msg_plain",
		ConversationID:  "conv_like",
		Role:            storage.RoleUser,
		Position:        1,
		CompletionState: storage.CompletionComplete,
		Parts:           []storage.MessagePart{{Ordinal: 0, Kind: storage.PartKindText, Content: longCJK}},
	}); err != nil {
		t.Fatalf("create msg_plain: %v", err)
	}
	if err := store.Messages().Create(ctx, storage.Message{
		ID:              "msg_pct",
		ConversationID:  "conv_like",
		Role:            storage.RoleUser,
		Position:        2,
		CompletionState: storage.CompletionComplete,
		Parts:           []storage.MessagePart{{Ordinal: 0, Kind: storage.PartKindText, Content: "进度 100% 完成"}},
	}); err != nil {
		t.Fatalf("create msg_pct: %v", err)
	}

	// "%" must not act as a wildcard matching msg_plain.
	pctHits, err := store.Messages().Search(ctx, "%", "", 10)
	if err != nil || len(pctHits) != 1 || pctHits[0].MessageID != "msg_pct" {
		t.Fatalf("expected only msg_pct for literal '%%' search, got %+v (err=%v)", pctHits, err)
	}
	// "_" must not match arbitrary single characters.
	underHits, err := store.Messages().Search(ctx, "_", "", 10)
	if err != nil || len(underHits) != 0 {
		t.Fatalf("expected 0 hits for literal '_' search, got %+v (err=%v)", underHits, err)
	}
	// Long CJK snippet must truncate cleanly without invalid UTF-8.
	cjkHits, err := store.Messages().Search(ctx, "检索测试", "", 10)
	if err != nil || len(cjkHits) != 1 {
		t.Fatalf("expected 1 CJK hit, got %+v (err=%v)", cjkHits, err)
	}
	if !utf8.ValidString(cjkHits[0].Snippet) {
		t.Fatalf("expected valid UTF-8 snippet, got %q", cjkHits[0].Snippet)
	}
}

func TestUpdateCompletionStateConsolidatesStreamedPartsForSearch(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, t.TempDir())
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer store.Close()

	if err := store.Conversations().Create(ctx, storage.Conversation{ID: "conv_stream", BotID: DefaultBotID, Title: "Stream"}); err != nil {
		t.Fatalf("create conv: %v", err)
	}
	if err := store.Messages().Create(ctx, storage.Message{
		ID:              "msg_stream",
		ConversationID:  "conv_stream",
		Role:            storage.RoleAssistant,
		Position:        1,
		CompletionState: storage.CompletionPending,
		Parts:           []storage.MessagePart{{Ordinal: 0, Kind: storage.PartKindText, Content: "Type"}},
	}); err != nil {
		t.Fatalf("create msg: %v", err)
	}
	for i, chunk := range []string{"Script ", "跨分", "片检索"} {
		if err := store.Messages().AppendPart(ctx, storage.MessagePart{
			MessageID: "msg_stream",
			Ordinal:   i + 1,
			Kind:      storage.PartKindText,
			Content:   chunk,
		}); err != nil {
			t.Fatalf("append part %d: %v", i, err)
		}
	}
	if err := store.Messages().UpdateCompletionState(ctx, "msg_stream", storage.CompletionComplete); err != nil {
		t.Fatalf("complete msg: %v", err)
	}

	msgs, err := store.Messages().ListByConversation(ctx, "conv_stream")
	if err != nil || len(msgs) != 1 || len(msgs[0].Parts) != 1 || msgs[0].Parts[0].Content != "TypeScript 跨分片检索" {
		t.Fatalf("expected 1 consolidated part, got %+v err=%v", msgs, err)
	}
	for _, query := range []string{"TypeScript", "跨分片检索"} {
		hits, err := store.Messages().Search(ctx, query, "", 10)
		if err != nil || len(hits) != 1 || hits[0].MessageID != "msg_stream" {
			t.Fatalf("expected hit for %q after consolidation, got %+v err=%v", query, hits, err)
		}
	}
}

func TestUpgradePiDefaultsPreservesUserCommands(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	old, err := openWithOptions(ctx, dir, openOptions{migrations: defaultMigrations[:10]})
	if err != nil {
		t.Fatal(err)
	}
	custom, err := old.Skills().Install(ctx, skills.Package{Files: []skills.File{{Path: "SKILL.md", Content: "---\nname: summarize\ndescription: user version\n---\nfixture"}}}, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := old.Close(); err != nil {
		t.Fatal(err)
	}
	db, err := Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	rows, err := db.Skills().List(ctx, DefaultBotID)
	if err != nil || len(rows) != 8 {
		t.Fatal("upgrade failed", err)
	}
	for _, s := range rows {
		if s.Name == custom.Name {
			if s.Builtin || s.Enabled || s.Version != custom.Version {
				t.Fatal("shadowed user skill")
			}
		} else if !s.Builtin || !s.Enabled || s.Automatic {
			t.Fatal("wrong default state")
		}
		if s.Name == "review" {
			if err := db.Skills().Remove(ctx, s.Name, s.Version); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if items, err := db.Skills().List(ctx, DefaultBotID); err != nil || len(items) != 7 {
		t.Fatal("removed resource was restored", err)
	}
}

func TestWebDefaultsMigrateOnceAndRespectRevocation(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	old, err := openWithOptions(ctx, dir, openOptions{migrations: defaultMigrations[:11]})
	if err != nil {
		t.Fatal(err)
	}
	eval := permissions.NewEvaluator(old.GrantStore())
	if err := eval.ResolveApproval(ctx, permissions.ResolveInput{BotID: DefaultBotID, Trigger: storage.TriggerInteractive, Capabilities: []tools.Capability{tools.CapWebSearch}, Choice: permissions.ChoiceAllowBot}); err != nil {
		t.Fatal(err)
	}
	if err := eval.RevokeBotCapability(ctx, DefaultBotID, storage.TriggerInteractive, tools.CapWebSearch); err != nil {
		t.Fatal(err)
	}
	list, err := old.Skills().List(ctx, DefaultBotID)
	if err != nil || len(list) != 5 {
		t.Fatal("v11 resources", err)
	}
	if err := old.Skills().Remove(ctx, list[0].Name, list[0].Version); err != nil {
		t.Fatal(err)
	}
	custom, err := old.Skills().Install(ctx, skills.Package{Files: []skills.File{{Path: "SKILL.md", Content: "---\nname: search\ndescription: local\n---\nlocal-only"}}}, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := old.Close(); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		db, err := Open(ctx, dir)
		if err != nil {
			t.Fatal(err)
		}
		for _, tr := range []storage.RunTrigger{storage.TriggerInteractive, storage.TriggerScheduled} {
			for _, capability := range []tools.Capability{tools.CapWebSearch, tools.CapFetchContent} {
				got, err := db.GrantStore().ListActive(ctx, DefaultBotID, tr, capability)
				want := 0
				if tr == storage.TriggerInteractive && capability == tools.CapFetchContent {
					want = 1
				}
				if err != nil || len(got) != want {
					t.Fatal("unexpected grant", tr, capability, err)
				}
			}
		}
		rows, err := db.Skills().List(ctx, DefaultBotID)
		if err != nil || len(rows) != 7 {
			t.Fatal("unexpected resources", err)
		}
		for _, row := range rows {
			if row.Name == list[0].Name || row.Name == "search" && (row.Builtin || row.Enabled || row.Version != custom.Version) {
				t.Fatal("overrode a user choice")
			}
		}
		if err := db.Close(); err != nil {
			t.Fatal(err)
		}
	}
}

func TestV13BotPartnershipUpgradeIsOptIn(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	old, err := openWithOptions(ctx, dir, openOptions{migrations: defaultMigrations[:12]})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := old.db.ExecContext(ctx, `INSERT INTO bots(id,name,revision,instructions,created_at,updated_at)
        SELECT 'peer','Peer',7,'original',created_at,updated_at FROM bots WHERE is_default=1`); err != nil {
		t.Fatal(err)
	}
	if err := old.Close(); err != nil {
		t.Fatal(err)
	}
	db, err := Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	peer, err := db.Bots().Get(ctx, "peer")
	if err != nil || peer.Instructions != "original" || peer.Revision != 7 || peer.Specialty != "" {
		t.Fatal("previous bot changed", err)
	}
	if peers, err := db.Bots().Partners(ctx, DefaultBotID); err != nil || len(peers) != 0 {
		t.Fatal("automatic pairing", err)
	}
	if err := db.Bots().SetPartnership(ctx, DefaultBotID, peer.ID, true); err != nil {
		t.Fatal(err)
	}
	if _, err := db.db.ExecContext(ctx, "DELETE FROM bots WHERE id=?", peer.ID); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := db.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM bot_partners").Scan(&count); err != nil || count != 0 {
		t.Fatal("dangling partnership", err)
	}
}
