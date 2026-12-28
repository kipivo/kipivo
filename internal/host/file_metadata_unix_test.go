//go:build darwin || linux

package host

import (
	"os"
	"testing"

	"golang.org/x/sys/unix"
)

func TestUndoCannotWidenPermissions(t *testing.T) {
	h := reviewHost(t)
	path := projectFixture(t, h, "note.txt", "before\n")
	if err := os.Chmod(path, 0644); err != nil {
		t.Fatal(err)
	}
	state := saveGuardedFixture(t, h, "note.txt")
	if err := os.Chmod(path, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := h.UndoWrites(t.Context(), state.Revision, state.LastWrite.ID); err != errConflict {
		t.Fatal("permission conflict", err)
	}
	if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0600 {
		t.Fatal("undo widened permissions")
	}
}

func TestSaveAndUndoCarryAttributes(t *testing.T) {
	const key = "user.kipivo-review"
	for _, changed := range []bool{false, true} {
		h := reviewHost(t)
		path := projectFixture(t, h, "note.txt", "before\n")
		if err := unix.Setxattr(path, key, []byte("label"), 0); err == unix.ENOTSUP {
			t.Skip("filesystem has no xattrs")
		} else if err != nil {
			t.Fatal(err)
		}
		verify := func(want string) {
			t.Helper()
			var value [32]byte
			n, err := unix.Getxattr(path, key, value[:])
			if err != nil || string(value[:n]) != want {
				t.Fatal("lost or modified attribute", err)
			}
		}
		state := saveGuardedFixture(t, h, "note.txt")
		verify("label")
		if changed {
			if err := unix.Setxattr(path, key, []byte("new"), 0); err != nil {
				t.Fatal(err)
			}
		}
		_, err := h.UndoWrites(t.Context(), state.Revision, state.LastWrite.ID)
		if changed {
			if err != errConflict {
				t.Fatal("changed attribute was not protected", err)
			}
			verify("new")
		} else {
			if err != nil {
				t.Fatal(err)
			}
			verify("label")
		}
	}
}
