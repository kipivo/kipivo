package main

import (
	"bytes"
	"context"
	"path/filepath"
	"strings"
	"testing"

	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

func TestCLIVersionAndHelp(t *testing.T) {
	var out, errOut bytes.Buffer
	if code := run([]string{"version"}, &out, &errOut); code != 0 {
		t.Fatalf("version exit = %d, stderr = %s", code, errOut.String())
	}
	if !strings.Contains(out.String(), "kipivo ") {
		t.Fatalf("unexpected version output: %q", out.String())
	}

	out.Reset()
	errOut.Reset()
	if code := run([]string{"unknown"}, &out, &errOut); code != 2 {
		t.Fatalf("unknown command exit = %d, want 2", code)
	}
}

func TestCLIStatusInspectsProfile(t *testing.T) {
	dataDir := t.TempDir()
	profileDir := filepath.Join(dataDir, "profiles", "alice")

	store, err := sqlite.Open(context.Background(), profileDir)
	if err != nil {
		t.Fatalf("sqlite.Open: %v", err)
	}
	svc := chat.NewService(store)
	if _, err := svc.CreateConversation(context.Background(), chat.CreateInput{Title: "Hello CLI"}); err != nil {
		t.Fatalf("CreateConversation: %v", err)
	}
	if err := store.Close(); err != nil {
		t.Fatalf("store.Close: %v", err)
	}

	var out, errOut bytes.Buffer
	code := run([]string{"status", "--data-dir", dataDir, "--profile", "alice"}, &out, &errOut)
	if code != 0 {
		t.Fatalf("status exit = %d, stderr = %s", code, errOut.String())
	}
	got := out.String()
	if !strings.Contains(got, "Profiles: 1") || !strings.Contains(got, "Profile alice conversations: 1") {
		t.Fatalf("unexpected status output:\n%s", got)
	}
}
