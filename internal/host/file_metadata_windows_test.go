package host

import (
	"os"
	"strings"
	"testing"

	"golang.org/x/sys/windows"
)

func setIndexingFixture(t *testing.T, file string, attrs uint32) *uint16 {
	t.Helper()
	name, err := windows.UTF16PtrFromString(file)
	if err != nil {
		t.Fatal(err)
	}
	if err := windows.SetFileAttributes(name, attrs); err != nil {
		t.Fatal(err)
	}
	return name
}

func TestWindowsMetadataOnSaveAndUndo(t *testing.T) {
	h := reviewHost(t)
	file := projectFixture(t, h, "note.txt", "before\n")
	name := setIndexingFixture(t, file, windows.FILE_ATTRIBUTE_NOT_CONTENT_INDEXED)
	verify := func(want string) {
		t.Helper()
		attrs, err := windows.GetFileAttributes(name)
		if err != nil || attrs&windows.FILE_ATTRIBUTE_NOT_CONTENT_INDEXED == 0 {
			t.Fatal("lost indexing flag", err)
		}
		if data, err := os.ReadFile(file); err != nil || string(data) != want {
			t.Fatal("unexpected document after replacement", err)
		}
	}
	s := saveGuardedFixture(t, h, "note.txt")
	verify("after\n")
	if _, err := h.UndoWrites(t.Context(), s.Revision, s.LastWrite.ID); err != nil {
		t.Fatal(err)
	}
	verify("before\n")
}

func TestWindowsIndexingChangeBlocksUndo(t *testing.T) {
	h := reviewHost(t)
	file := projectFixture(t, h, "note.txt", "before\n")
	setIndexingFixture(t, file, windows.FILE_ATTRIBUTE_NORMAL)
	s := saveGuardedFixture(t, h, "note.txt")
	name := setIndexingFixture(t, file, windows.FILE_ATTRIBUTE_NOT_CONTENT_INDEXED)
	if _, err := h.UndoWrites(t.Context(), s.Revision, s.LastWrite.ID); err != errConflict {
		t.Fatal("expected a conflict after an external indexing change", err)
	}
	if attrs, err := windows.GetFileAttributes(name); err != nil || attrs&noIndex == 0 {
		t.Fatal("undo replaced the external indexing preference", err)
	}
	if data, err := os.ReadFile(file); err != nil || string(data) != "after\n" {
		t.Fatal("undo modified the document", err)
	}
}

// Exercise both directions using the same pinned handles as a real save.
// Keep the failing operation visible here; the desktop only sees FILE_METADATA.
func TestWindowsTransferMetadata(t *testing.T) {
	for _, test := range []struct {
		name         string
		source, dest uint32
	}{
		{"set", noIndex, windows.FILE_ATTRIBUTE_NORMAL},
		{"clear", windows.FILE_ATTRIBUTE_NORMAL, noIndex},
	} {
		t.Run(test.name, func(t *testing.T) {
			h := reviewHost(t)
			setIndexingFixture(t, projectFixture(t, h, "note.txt", "before\n"), test.source)
			parent, err := openParent(h.space.folder, "note.txt")
			if err != nil {
				t.Fatal(err)
			}
			defer parent.Close()
			in, err := openProjectFile(parent, "note.txt")
			if err != nil {
				t.Fatal(err)
			}
			defer in.Close()
			out, err := parent.OpenFile("out.txt", os.O_EXCL|os.O_RDWR|os.O_CREATE, 0600)
			if err != nil {
				t.Fatal(err)
			}
			defer out.Close()
			if _, err := out.WriteString("after\n"); err != nil {
				t.Fatal(err)
			}
			if err := copyIndexing(windows.Handle(out.Fd()), test.dest); err != nil {
				t.Fatal("initialize target indexing", err)
			}
			if attrs, err := fileAttributes(windows.Handle(out.Fd())); err != nil || attrs&noIndex != test.dest&noIndex {
				t.Fatalf("incorrect initial indexing flag (attrs=%#x, err=%v)", attrs, err)
			}
			before, err := transferMetadata(in, nil, out)
			if err != nil {
				t.Fatal("copy metadata", err)
			}
			if err := out.Sync(); err != nil {
				t.Fatal(err)
			}
			after, err := transferMetadata(out, nil, nil)
			if err != nil {
				t.Fatal("verify target metadata", err)
			}
			if attrs, err := fileAttributes(windows.Handle(out.Fd())); err != nil || attrs&noIndex != test.source&noIndex {
				t.Fatalf("incorrect indexing flag after copy (attrs=%#x, err=%v)", attrs, err)
			}
			if before != after {
				t.Fatal("file security mismatch after copying the indexing attribute")
			}
		})
	}
}

func TestWindowsProtectedTargetsDoNotLeaveReplacements(t *testing.T) {
	for _, test := range []string{"read-only", "named stream"} {
		t.Run(test, func(t *testing.T) {
			h := reviewHost(t)
			name := "note.txt"
			path := projectFixture(t, h, name, "before\n")
			if test == "read-only" {
				if err := os.Chmod(path, 0400); err != nil {
					t.Fatal(err)
				}
				defer os.Chmod(path, 0600)
			} else if err := os.WriteFile(path+":fixture", []byte("preserve"), 0600); err != nil {
				t.Skip("alternate data streams unavailable")
			}
			parent, err := openParent(h.space.folder, name)
			if err != nil {
				t.Fatal(err)
			}
			defer parent.Close()
			info, err := parent.Stat(name)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := prepareReplacement(parent, name, info, []byte("before\n"), []byte("changed\n")); err != errFileMetadata {
				t.Fatal("unsafe replacement allowed", err)
			}
			list, err := os.ReadDir(h.space.folder.path)
			if err != nil {
				t.Fatal(err)
			}
			for _, f := range list {
				if strings.HasPrefix(f.Name(), ".kipivo-review-") {
					t.Fatal("temporary file leaked")
				}
			}
			if b, err := parent.ReadFile(name); err != nil || string(b) != "before\n" {
				t.Fatal("original file changed", err)
			}
		})
	}
}
