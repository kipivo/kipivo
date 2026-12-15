package main

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

func TestCLIBasicCommands(t *testing.T) {
	cases := []struct {
		name     string
		args     []string
		wantCode int
		wantOut  string
		wantErr  string
	}{
		{name: "no args prints usage", args: nil, wantCode: 0, wantOut: "Kipivo CLI"},
		{name: "help", args: []string{"help"}, wantCode: 0, wantOut: "Usage:"},
		{name: "version", args: []string{"version"}, wantCode: 0, wantOut: "kipivo "},
		{name: "unknown command", args: []string{"unknown"}, wantCode: 2, wantErr: "unknown command"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var out, errOut bytes.Buffer
			got := run(context.Background(), tc.args, &out, &errOut)
			if got != tc.wantCode {
				t.Fatalf("exit = %d, want %d (stdout=%q stderr=%q)", got, tc.wantCode, out.String(), errOut.String())
			}
			if tc.wantOut != "" && !strings.Contains(out.String(), tc.wantOut) {
				t.Fatalf("stdout = %q, want substring %q", out.String(), tc.wantOut)
			}
			if tc.wantErr != "" && !strings.Contains(errOut.String(), tc.wantErr) {
				t.Fatalf("stderr = %q, want substring %q", errOut.String(), tc.wantErr)
			}
		})
	}
}

func TestCLIStatusValidationAndNoImplicitCreate(t *testing.T) {
	dataDir := t.TempDir()

	invalidCases := []struct {
		name     string
		args     []string
		wantCode int
	}{
		{name: "path traversal", args: []string{"status", "--data-dir", dataDir, "--profile", "../escape"}, wantCode: 2},
		{name: "nested slash", args: []string{"status", "--data-dir", dataDir, "--profile", "a/b"}, wantCode: 2},
		{name: "dot profile", args: []string{"status", "--data-dir", dataDir, "--profile", ".hidden"}, wantCode: 2},
		{name: "unexpected positional arg", args: []string{"status", "--data-dir", dataDir, "extra"}, wantCode: 2},
		{name: "missing profile", args: []string{"status", "--data-dir", dataDir, "--profile", "missing"}, wantCode: 1},
	}

	for _, tc := range invalidCases {
		t.Run(tc.name, func(t *testing.T) {
			var out, errOut bytes.Buffer
			if got := run(context.Background(), tc.args, &out, &errOut); got != tc.wantCode {
				t.Fatalf("exit = %d, want %d (stderr=%q)", got, tc.wantCode, errOut.String())
			}
		})
	}

	// Confirm read-only status never created a directory for the nonexistent profile.
	if _, err := os.Stat(filepath.Join(dataDir, "profiles", "missing")); !os.IsNotExist(err) {
		t.Fatalf("expected missing profile directory not to be created, stat err = %v", err)
	}
}

func TestCLIStatusInspectsProfileAndPaginatesCount(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	profileDir := filepath.Join(dataDir, "profiles", "alice")

	store, err := sqlite.Open(ctx, profileDir)
	if err != nil {
		t.Fatalf("sqlite.Open: %v", err)
	}
	svc := chat.NewService(store)
	for _, title := range []string{"One", "Two", "Three"} {
		if _, err := svc.CreateConversation(ctx, chat.CreateInput{Title: title}); err != nil {
			t.Fatalf("CreateConversation(%s): %v", title, err)
		}
	}

	// Exercise pagination with a small page size directly.
	paginated, err := countConversations(ctx, store.Conversations(), 2)
	if err != nil {
		t.Fatalf("countConversations: %v", err)
	}
	if paginated != 3 {
		t.Fatalf("countConversations = %d, want 3", paginated)
	}
	if err := store.Close(); err != nil {
		t.Fatalf("store.Close: %v", err)
	}

	var out, errOut bytes.Buffer
	code := run(ctx, []string{"status", "--data-dir", dataDir, "--profile", "alice"}, &out, &errOut)
	if code != 0 {
		t.Fatalf("status exit = %d, stderr = %s", code, errOut.String())
	}
	got := out.String()
	if !strings.Contains(got, "Profiles: 1") || !strings.Contains(got, "Profile alice conversations: 3") {
		t.Fatalf("unexpected status output:\n%s", got)
	}
}
