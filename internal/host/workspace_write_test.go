package host

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func writeFrame(path string, before, after []byte, exists bool) string {
	req := writeRequest{
		Path: path, Exists: exists, Content: base64.StdEncoding.EncodeToString(after),
	}
	if exists {
		req.Hash = fingerprint(before)
	}
	raw, _ := json.Marshal(req)
	return string(raw)
}

func TestHostAutomaticWritesDetectConflictsAndUndo(t *testing.T) {
	h := reviewHost(t)
	h.space.permissions = access{write: true}
	path := filepath.Join(h.space.folder.path, "notes.txt")
	if err := os.WriteFile(path, []byte("before\n"), 0600); err != nil {
		t.Fatal(err)
	}
	batch := newWriteBatch(h.space.folder)
	tool := tools{
		job:  job{folder: h.space.folder, rights: access{write: true}, diff: h.space.diff, writeBatch: batch},
		emit: func(Event) error { return nil },
	}
	status, _ := tool.write(t.Context(), writeFrame("notes.txt", []byte("before\n"), []byte("after\n"), true))
	if status != "ok" {
		t.Fatalf("write status %q", status)
	}
	got, _ := os.ReadFile(path)
	if string(got) != "after\n" || len(batch.items) != 1 {
		t.Fatalf("write did not record the actual change: %q, %+v", got, batch)
	}
	if err := os.WriteFile(path, []byte("outside\n"), 0600); err != nil {
		t.Fatal(err)
	}
	status, _ = tool.write(t.Context(), writeFrame("notes.txt", []byte("after\n"), []byte("again\n"), true))
	if status != "conflict" {
		t.Fatalf("external edit was overwritten, status %q", status)
	}
	// Re-reading the user's edit must not fold it into the current undo batch.
	status, _ = tool.write(t.Context(), writeFrame("notes.txt", []byte("outside\n"), []byte("another\n"), true))
	if status != "conflict" {
		t.Fatalf("same-turn write absorbed a manual edit, status %q", status)
	}

	h.lastWrite = batch
	if _, err := h.UndoWrites(t.Context(), h.space.version, batch.ID); err == nil || err != errConflict {
		t.Fatalf("undo accepted an external edit: %v", err)
	}
	if got, _ := os.ReadFile(path); string(got) != "outside\n" {
		t.Fatalf("conflict changed the file: %q", got)
	}

	// A fresh batch can create directories and remove the created file on undo.
	newBatch := newWriteBatch(h.space.folder)
	tool.writeBatch = newBatch
	status, _ = tool.write(t.Context(), writeFrame("nested/new.txt", nil, []byte("new\n"), false))
	if status != "ok" {
		t.Fatalf("new file status %q", status)
	}
	status, _ = tool.write(t.Context(), writeFrame("nested/new.txt", []byte("new\n"), []byte("newer\n"), true))
	if status != "ok" || len(newBatch.Files) != 1 || newBatch.Files[0].Kind != "created" {
		t.Fatalf("same-turn create was relabeled: status=%q files=%+v", status, newBatch.Files)
	}
	h.lastWrite = newBatch
	state, err := h.UndoWrites(context.Background(), h.space.version, newBatch.ID)
	if err != nil || state.LastWrite == nil || !state.LastWrite.Undone {
		t.Fatalf("undo failed: %v, %+v", err, state.LastWrite)
	}
	if _, err := os.Stat(filepath.Join(h.space.folder.path, "nested", "new.txt")); !os.IsNotExist(err) {
		t.Fatalf("created file survived undo: %v", err)
	}
}

func TestWriteBatchUndoValidatesEveryFileBeforeRestoring(t *testing.T) {
	h := reviewHost(t)
	h.space.permissions = access{write: true}
	first := filepath.Join(h.space.folder.path, "first.txt")
	second := filepath.Join(h.space.folder.path, "second.txt")
	if err := os.WriteFile(first, []byte("first-before\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(second, []byte("second-before\n"), 0600); err != nil {
		t.Fatal(err)
	}
	batch := newWriteBatch(h.space.folder)
	tool := tools{job: job{folder: h.space.folder, rights: access{write: true}, diff: h.space.diff, writeBatch: batch}}
	for _, item := range []struct {
		path, before, after string
	}{
		{"first.txt", "first-before\n", "first-after\n"},
		{"second.txt", "second-before\n", "second-after\n"},
	} {
		status, _ := tool.write(t.Context(), writeFrame(item.path, []byte(item.before), []byte(item.after), true))
		if status != "ok" {
			t.Fatalf("write %s status %q", item.path, status)
		}
	}
	if err := os.WriteFile(first, []byte("outside\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := batch.undo(h.space.folder); err != errConflict {
		t.Fatalf("expected a batch conflict, got %v", err)
	}
	if got, _ := os.ReadFile(first); string(got) != "outside\n" {
		t.Fatalf("conflicted file changed: %q", got)
	}
	if got, _ := os.ReadFile(second); string(got) != "second-after\n" {
		t.Fatalf("second file was partially undone: %q", got)
	}
	if batch.Undone {
		t.Fatal("conflicted batch was marked undone")
	}
}

func TestParseWriteRequestRejectsUnsafeContent(t *testing.T) {
	for _, raw := range []string{
		`{"path":".env","exists":false,"content":""}`,
		`{"path":"../outside","exists":false,"content":""}`,
		`{"path":"file","exists":true,"hash":"bad","content":""}`,
		`{"path":"file","exists":false,"hash":"bad","content":""}`,
	} {
		if _, _, err := parseWriteRequest(raw); err == nil {
			t.Fatalf("accepted unsafe write request %s", raw)
		}
	}
}
