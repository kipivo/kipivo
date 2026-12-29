package terminal

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
)

func TestManagerRejectsInvalidLaunch(t *testing.T) {
	var manager Manager
	dir := t.TempDir()
	for _, spec := range []Spec{
		{Program: "relative-program", Dir: dir, Env: []string{}},
		{Program: filepath.Join(dir, "missing"), Dir: dir, Env: []string{}},
	} {
		if err := manager.Start("invalid", spec); err != ErrFailed {
			t.Fatalf("invalid launch: %v", err)
		}
		if manager.Get("invalid") != nil || manager.Close("invalid") || manager.Full() {
			t.Fatal("failed launch registered a tab")
		}
	}
	manager.Reset()
}

func TestTerminalBounds(t *testing.T) {
	if small, large := size(-1, 1), size(100000, 100000); small.Cols != 2 || small.Rows != 2 || large.Cols != 500 || large.Rows != 250 {
		t.Fatalf("unexpected terminal dimensions: %v %v", small, large)
	}
	tab := Spec{}.newTab(nil, nil)
	if err := tab.Write(strings.Repeat("x", 65537)); err != ErrLimit {
		t.Fatalf("oversized write: %v", err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, _, err := tab.Poll(ctx); err != context.Canceled {
		t.Fatalf("canceled poll: %v", err)
	}
}
