package host

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestWindowsProfile(t *testing.T) {
	profile := filepath.Join(t.TempDir(), ".kipivo", "desktop")
	if err := ensureProfile(profile); err != nil {
		t.Fatal(err)
	}
	name := filepath.Join(profile, "test.json")
	if err := atomicFile(name, []byte("hello")); err != nil {
		t.Fatal(err)
	}
	if data, err := loadPrivate(name, 10); err != nil || string(data) != "hello" {
		t.Fatalf("private read: %v", err)
	}
	if err := os.Link(name, name+".alias"); err != nil {
		t.Fatal(err)
	}
	if _, err := loadPrivate(name, 10); err == nil {
		t.Fatal("accepted a hard link")
	}
	path := filepath.Join(profile, "test.lock")
	release, err := fileLock(path, false)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	if _, err := fileLock(path, false); !errors.Is(err, errBusy) {
		t.Fatalf("lock conflict: %v", err)
	}
	if sandboxAvailable {
		t.Fatal("must not offer unsandboxed ACP commands")
	}
}
