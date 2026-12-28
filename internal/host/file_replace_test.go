package host

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestExclusiveCreateDoesNotReplaceConcurrentFiles(t *testing.T) {
	folder := t.TempDir()
	parent, err := os.OpenRoot(folder)
	if err != nil {
		t.Fatal(err)
	}
	defer parent.Close()
	for _, file := range []string{"temporary", "另一个.txt"} {
		if err := parent.WriteFile(file, []byte(file), 0600); err != nil {
			t.Fatal(err)
		}
	}
	dir, err := parent.Open(".")
	if err != nil {
		t.Fatal(err)
	}
	defer dir.Close()
	if err := renameExclusive(dir, "temporary", "另一个.txt"); !errors.Is(err, os.ErrExist) {
		t.Fatal("expected an exclusive rename collision", err)
	}
	if err := renameExclusive(dir, "temporary", "新文件.txt"); err != nil {
		t.Fatal(err)
	}
	for name, want := range map[string]string{"新文件.txt": "temporary", "另一个.txt": "另一个.txt"} {
		if got, err := parent.ReadFile(name); err != nil || string(got) != want {
			t.Fatal("unexpected contents", name, err)
		}
	}
	if _, err := parent.Stat("temporary"); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("temporary file remained", err)
	}
}

func TestExclusiveCreateFallbackAndUndo(t *testing.T) {
	h := reviewHost(t)
	folder := h.space.folder
	parent, err := os.OpenRoot(folder.path)
	if err != nil {
		t.Fatal(err)
	}
	defer parent.Close()
	const name = "new.txt"
	next, err := prepareReplacement(parent, name, nil, nil, []byte("ours"))
	if err != nil {
		t.Fatal(err)
	}
	staged := next
	defer staged.discard(parent)
	if err := parent.WriteFile(name, []byte("theirs"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := next.createExclusive(folder, parent, name); err != errConflict {
		t.Fatalf("expected collision, got %v", err)
	}
	if got, err := parent.ReadFile(name); err != nil || string(got) != "theirs" {
		t.Fatal("overwrote the concurrent file", err)
	}
	if err := parent.Remove(name); err != nil {
		t.Fatal(err)
	}
	if err := next.createExclusive(folder, parent, name); err != nil {
		t.Fatal(err)
	}
	if os.SameFile(next.after.file, staged.after.file) || next.after.check(parent, name) != nil {
		t.Fatal("undo must use the published file's identity")
	}
	if err := restoreWrite(folder, writeSnapshot{change: WriteChange{Path: name}, after: next.after}); err != nil {
		t.Fatal(err)
	}
	if _, err := parent.Stat(name); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("created file remained", err)
	}
	if err := parent.Rename(staged.temp, "old-stage"); err != nil {
		t.Fatal(err)
	}
	if err := parent.WriteFile(staged.temp, []byte("unrelated"), 0600); err != nil {
		t.Fatal(err)
	}
	staged.discard(parent)
	if got, err := parent.ReadFile(staged.temp); err != nil || string(got) != "unrelated" {
		t.Fatal("cleanup removed a different file", err)
	}
}

func TestUndoAfterClearingAFile(t *testing.T) {
	h := reviewHost(t)
	name := "empty.txt"
	full := projectFixture(t, h, name, "initial")
	batch := newWriteBatch(h.space.folder)
	tool := tools{job: job{folder: h.space.folder, rights: access{write: true}, diff: h.space.diff, writeBatch: batch}}
	if status, _ := tool.write(t.Context(), writeFrame(name, []byte("initial"), nil, true)); status != "ok" {
		t.Fatal(status)
	}
	if data, err := os.ReadFile(full); err != nil || len(data) != 0 {
		t.Fatal("file was not cleared", err)
	}
	if err := batch.undo(h.space.folder); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(full); err != nil || string(data) != "initial" {
		t.Fatal("empty write could not be undone", err)
	}
}

func saveGuardedFixture(t *testing.T, h *Host, name string) State {
	t.Helper()
	rev := h.space.version
	f, err := h.ProjectFile(rev, name)
	if err != nil {
		t.Fatal(err)
	}
	req := FileEdit{Path: name, Version: f.Version, Text: "after\n"}
	diff, err := h.PreviewFile(rev, req)
	if err != nil {
		t.Fatal(err)
	}
	req.Stamp = diff.Stamp
	h.dialogs.Confirm = func(_ context.Context, kind, _, _, _ string) bool { return kind == "apply" }
	s, err := h.SaveFile(t.Context(), rev, req)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestUndoChecksFileAndParentIdentity(t *testing.T) {
	for _, scenario := range []string{"replace", "parent", "created"} {
		t.Run(scenario, func(t *testing.T) {
			h := reviewHost(t)
			name := "nested/same.txt"
			path := filepath.Join(h.space.folder.path, name)
			if scenario == "created" {
				h.lastWrite = newWriteBatch(h.space.folder)
				tool := tools{job: job{folder: h.space.folder, rights: access{write: true}, diff: h.space.diff, writeBatch: h.lastWrite}}
				if status, _ := tool.write(t.Context(), writeFrame(name, nil, []byte("after\n"), false)); status != "ok" {
					t.Fatal(status)
				}
			} else {
				projectFixture(t, h, name, "before\n")
				saveGuardedFixture(t, h, name)
			}
			if scenario == "parent" {
				dir := filepath.Dir(path)
				if err := os.Rename(dir, dir+"-old"); err != nil {
					t.Fatal(err)
				}
				if err := os.Mkdir(dir, 0700); err != nil {
					t.Fatal(err)
				}
				if err := os.Rename(filepath.Join(dir+"-old", "same.txt"), path); err != nil {
					t.Fatal(err)
				}
			} else {
				if err := os.Rename(path, path+".moved"); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, []byte("after\n"), 0600); err != nil {
					t.Fatal(err)
				}
			}
			if err := h.lastWrite.undo(h.space.folder); err != errConflict {
				t.Fatalf("unexpected undo: %v", err)
			}
			if data, err := os.ReadFile(path); err != nil || string(data) != "after\n" {
				t.Fatal("unrelated file was touched")
			}
		})
	}
}
