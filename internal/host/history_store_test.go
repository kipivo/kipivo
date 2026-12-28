package host

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestHistoryWriterContentionRetainsLocalChanges(t *testing.T) {
	h := reviewHost(t)
	h.loadLibrary()
	historySetting(t, h, true)
	store, err := h.historyStore()
	if err != nil {
		t.Fatal(err)
	}
	unlock, err := fileLock(store.path+".lock", false)
	if err != nil {
		t.Fatal(err)
	}
	h.space.current.messages = []Exchange{{Answer: "retained"}}
	h.remember()
	unlock()
	if !h.snapshot().HistoryError {
		t.Fatal("failed save was not reported")
	}
	if before, err := store.load(); err != nil || len(before.Projects) != 0 {
		t.Fatal("busy writer changed the file")
	}
	h.dialogs.Confirm = func(context.Context, string, string, string, string) bool {
		t.Fatal("unchanged version needs no merge")
		return false
	}
	if s := historySetting(t, h, true); s.HistoryError {
		t.Fatal("could not retry the pending save")
	}
	after, err := store.load()
	if err != nil || len(after.Projects) != 1 || len(after.Projects[0].Chats) != 1 {
		t.Fatal("local changes were lost on retry")
	}
}

func TestHistoryCorruptFileSurvivesRetry(t *testing.T) {
	h := reviewHost(t)
	store, err := h.historyStore()
	if err != nil {
		t.Fatal(err)
	}
	if err := atomicFile(store.path, []byte("{")); err != nil {
		t.Fatal(err)
	}
	h.loadLibrary()
	if s := h.snapshot(); s.History || !s.HistoryError {
		t.Fatal("malformed history appeared usable")
	}
	if _, err := h.SaveHistory(t.Context(), h.space.version, true, "en"); err != errStore {
		t.Fatal("retry accepted malformed history")
	}
	if raw, err := loadPrivate(store.path, maxLibrary); err != nil || string(raw) != "{" {
		t.Fatal("retry destroyed the original file")
	}
}

func TestHistoryShardedStoreMigratesLegacySkipsUnchangedShardsAndDetectsTampering(t *testing.T) {
	dir := t.TempDir()
	store := historyStore{path: filepath.Join(dir, "owner.json")}

	// 1. Write legacy single-file v1 format directly and verify transparent load.
	legacy := library{
		Projects: []savedProject{
			{
				projectRef: projectRef{Key: "proj-a", Root: "/tmp/a"},
				Chats:      []savedChat{{Chat: Chat{ID: 1, Title: "A"}, Messages: []Exchange{{Question: "qa", Answer: "aa"}}}},
			},
			{
				projectRef: projectRef{Key: "proj-b", Root: "/tmp/b"},
				Chats:      []savedChat{{Chat: Chat{ID: 2, Title: "B"}, Messages: []Exchange{{Question: "qb", Answer: "ab"}}}},
			},
		},
	}
	legacyBytes, err := json.Marshal(legacy)
	if err != nil || atomicFile(store.path, legacyBytes) != nil {
		t.Fatal("failed writing legacy v1 fixture")
	}

	loaded, err := store.load()
	if err != nil || !loaded.enabled || len(loaded.Projects) != 2 {
		t.Fatalf("legacy v1 load failed: err=%v len=%d", err, len(loaded.Projects))
	}

	// 2. First save upgrades to sharded format v2.
	v2, err := store.update(loaded.version, &loaded.library)
	if err != nil {
		t.Fatalf("upgrade to sharded v2 failed: %v", err)
	}
	shardBPath, ok := store.shardPath(shardKeyForProject(legacy.Projects[1]))
	if !ok {
		t.Fatal("invalid shard key for proj-b")
	}
	statBefore, err := os.Stat(shardBPath)
	if err != nil {
		t.Fatalf("expected shard B on disk: %v", err)
	}

	// 3. Updating only proj-a must leave proj-b's shard untouched (same inode/mtime).
	time.Sleep(15 * time.Millisecond)
	nextLib := loaded.library
	nextLib.Projects = append([]savedProject(nil), nextLib.Projects...)
	nextLib.Projects[0].Chats = append([]savedChat(nil), nextLib.Projects[0].Chats...)
	nextLib.Projects[0].Chats[0].Messages = append(nextLib.Projects[0].Chats[0].Messages, Exchange{Question: "q2", Answer: "a2"})

	v3, err := store.update(v2, &nextLib)
	if err != nil {
		t.Fatalf("partial project update failed: %v", err)
	}
	statAfter, err := os.Stat(shardBPath)
	if err != nil || !os.SameFile(statBefore, statAfter) || !statBefore.ModTime().Equal(statAfter.ModTime()) {
		t.Fatal("unchanged project shard was unnecessarily rewritten")
	}
	reloaded, err := store.load()
	if err != nil || len(reloaded.Projects[0].Chats[0].Messages) != 2 {
		t.Fatalf("sharded reload mismatch: err=%v", err)
	}
	if store.bytes() <= int64(len(v3)) {
		t.Fatal("expected store.bytes() to include manifest and project shards")
	}

	// 4. Tampering with a shard invalidates manifest digest verification.
	if atomicFile(shardBPath, []byte(`{"Chats":[]}`)) != nil {
		t.Fatal("failed writing tampered shard")
	}
	if _, err := store.load(); err != errStore {
		t.Fatalf("expected errStore on shard digest mismatch, got %v", err)
	}

	// 5. Restoring valid state and deleting nil cleans up both manifest and shards dir.
	if _, err := store.update(v3, nil); err != nil {
		t.Fatalf("delete failed: %v", err)
	}
	if _, err := os.Stat(store.shardsDir()); !os.IsNotExist(err) {
		t.Fatal("shards directory survived deletion")
	}
}
