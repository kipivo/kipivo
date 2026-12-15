package sqlite

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"

	"kipivo.local/desktop/internal/storage"
)

func TestG5TruncateUTF8PreservesMultiByteBoundaries(t *testing.T) {
	// Repeated 3-byte Chinese characters + ASCII markers before and after byte 1024.
	prefix := "START_MARKER_"
	repeated := strings.Repeat("中", 400) // 1200 bytes
	suffix := "_END_MARKER"
	full := prefix + repeated + suffix

	excerpt, truncated, omitted := storage.TruncateUTF8(full, 1024)
	if !truncated {
		t.Fatalf("expected truncated=true")
	}
	if !utf8.ValidString(excerpt) {
		t.Fatalf("expected valid UTF-8 excerpt, got invalid bytes at end")
	}
	if len(excerpt) > 1024 {
		t.Fatalf("expected len(excerpt) <= 1024, got %d", len(excerpt))
	}
	if omitted != len(full)-len(excerpt) {
		t.Fatalf("expected omitted=%d, got %d", len(full)-len(excerpt), omitted)
	}
	if !strings.HasPrefix(excerpt, prefix) || strings.Contains(excerpt, suffix) {
		t.Fatalf("expected start marker included and end marker omitted")
	}
}

func TestG2ConversationDeleteAndAttachmentDeleteSweepManagedFilesWithRestartRetry(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	store, err := Open(ctx, dataDir)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}

	// External source file outside <dataDir>/attachments/ must NEVER be deleted.
	externalSource := filepath.Join(t.TempDir(), "original-user-note.txt")
	if err := os.WriteFile(externalSource, []byte("keep me"), 0o600); err != nil {
		t.Fatalf("write external source: %v", err)
	}

	// Create Bot B so we verify Bot B's managed copy stays intact.
	botB := storage.Bot{ID: "bot_b", Revision: 1, Name: "Bot B"}
	if err := store.Bots().Create(ctx, botB); err != nil {
		t.Fatalf("create bot B: %v", err)
	}
	if err := store.Conversations().Create(ctx, storage.Conversation{ID: "conv_a", BotID: DefaultBotID, Title: "A"}); err != nil {
		t.Fatalf("create conv_a: %v", err)
	}
	if err := store.Conversations().Create(ctx, storage.Conversation{ID: "conv_b", BotID: botB.ID, Title: "B"}); err != nil {
		t.Fatalf("create conv_b: %v", err)
	}

	dirA := filepath.Join(dataDir, "attachments", DefaultBotID)
	dirB := filepath.Join(dataDir, "attachments", botB.ID)
	_ = os.MkdirAll(dirA, 0o700)
	_ = os.MkdirAll(dirB, 0o700)

	fileA := filepath.Join(dirA, "att_a.txt")
	fileB := filepath.Join(dirB, "att_b.txt")
	if err := os.WriteFile(fileA, []byte("managed A"), 0o600); err != nil {
		t.Fatalf("write fileA: %v", err)
	}
	if err := os.WriteFile(fileB, []byte("managed B"), 0o600); err != nil {
		t.Fatalf("write fileB: %v", err)
	}

	if err := store.Attachments().Create(ctx, storage.Attachment{
		ID:             "att_a",
		BotID:          DefaultBotID,
		ConversationID: "conv_a",
		Name:           "a.txt",
		MimeType:       "text/plain",
		SizeBytes:      9,
		SHA256:         "aaa",
		StoragePath:    fileA,
		Excerpt:        "managed A",
	}); err != nil {
		t.Fatalf("create att_a: %v", err)
	}
	if err := store.Attachments().Create(ctx, storage.Attachment{
		ID:             "att_b",
		BotID:          botB.ID,
		ConversationID: "conv_b",
		Name:           "b.txt",
		MimeType:       "text/plain",
		SizeBytes:      9,
		SHA256:         "bbb",
		StoragePath:    fileB,
		Excerpt:        "managed B",
	}); err != nil {
		t.Fatalf("create att_b: %v", err)
	}

	// Delete conv_a -> SQLite cascade trigger must enqueue fileA into pending_file_cleanups.
	if err := store.Conversations().Delete(ctx, "conv_a"); err != nil {
		t.Fatalf("delete conv_a: %v", err)
	}

	// Simulate a failed unlink before restart.
	cleaned, remaining, err := SweepPendingCleanups(ctx, store, dataDir, func(string) error {
		return errors.New("injected unlink failure")
	})
	if err != nil || cleaned != 0 || remaining != 1 {
		t.Fatalf("expected 0 cleaned, 1 remaining on failed unlink; got cleaned=%d remaining=%d err=%v", cleaned, remaining, err)
	}
	pending, err := store.Attachments().ListPendingCleanups(ctx)
	if err != nil || len(pending) != 1 || pending[0].Attempts != 1 || pending[0].LastError == "" {
		t.Fatalf("expected 1 failed pending cleanup with attempts=1, got %+v err=%v", pending, err)
	}

	// Close and reopen store (simulating restart between DB commit and cleanup).
	if err := store.Close(); err != nil {
		t.Fatalf("close store: %v", err)
	}
	reopened, err := Open(ctx, dataDir)
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	defer reopened.Close()

	// Retry sweep with real os.Remove -> fileA removed, pending queue empty, fileB & externalSource intact.
	cleaned, remaining, err = SweepPendingCleanups(ctx, reopened, dataDir, os.Remove)
	if err != nil || cleaned != 1 || remaining != 0 {
		t.Fatalf("expected 1 cleaned, 0 remaining on retry; got cleaned=%d remaining=%d err=%v", cleaned, remaining, err)
	}
	if _, err := os.Stat(fileA); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected fileA removed from disk, stat err=%v", err)
	}
	if _, err := os.Stat(fileB); err != nil {
		t.Fatalf("expected Bot B's copy intact, stat err=%v", err)
	}
	if _, err := os.Stat(externalSource); err != nil {
		t.Fatalf("expected external source intact, stat err=%v", err)
	}

	// Verify outside-profile path is never unlinked even if inserted into pending_file_cleanups.
	if _, err := reopened.db.ExecContext(ctx, `
		INSERT INTO pending_file_cleanups (id, storage_path, attempts, last_error, created_at, updated_at)
		VALUES ('cleanup_outside', ?, 0, '', '2026-12-15T00:00:00Z', '2026-12-15T00:00:00Z')
	`, externalSource); err != nil {
		t.Fatalf("insert outside cleanup: %v", err)
	}
	cleaned, remaining, err = SweepPendingCleanups(ctx, reopened, dataDir, os.Remove)
	if err != nil || cleaned != 0 || remaining != 1 {
		t.Fatalf("expected outside path refused, got cleaned=%d remaining=%d err=%v", cleaned, remaining, err)
	}
	if _, err := os.Stat(externalSource); err != nil {
		t.Fatalf("external source must remain untouched, stat err=%v", err)
	}
}
