package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"kipivo/internal/host"
)

// Only the local profile has opted into history in these fixtures. Avoid
// guessing its private owner ID or treating a missing file as a fresh account.
func localManifest(t *testing.T, profile string) string {
	t.Helper()
	files, err := filepath.Glob(filepath.Join(profile, "history", "*.json"))
	check(t, err)
	if len(files) != 1 {
		t.Fatalf("expected one history manifest, found %d", len(files))
	}
	return files[0]
}

func TestHistoryAndReopen(t *testing.T) {
	r, dir := fixtureRuntime(t)
	ctx := t.Context()
	server := fakeProvider(t, "readOnly")
	defer server.Close()
	h, s := testHost(t, r, dir, true)
	srv := fixtureProfile(server.URL)
	srv.Key = "mock-value-never-saved-to-history"
	s, err := h.Provider(ctx, s.Revision, srv)
	check(t, err)
	s, err = h.Send(ctx, host.TurnRequest{Revision: s.Revision, Question: "remember this chat", Locale: "en"}, nil)
	check(t, err)
	saved := s.Active.ID
	files, err := filepath.Glob(filepath.Join(r.Profile, "history", "*.json"))
	check(t, err)
	if len(files) != 0 {
		t.Fatal("history should require opt-in")
	}
	s, err = h.Grant(ctx, s.Revision, host.Grant{Kind: "write", Enabled: true})
	check(t, err)
	s, err = h.SaveHistory(ctx, s.Revision, true, "en")
	check(t, err)
	if !s.History || s.HistoryError || s.Active.ID != saved {
		t.Fatal("history was not enabled")
	}
	h.Close()
	file := localManifest(t, r.Profile)
	raw, err := os.ReadFile(file)
	check(t, err)
	if strings.Contains(string(raw), srv.Key) || strings.Contains(string(raw), "original fixture") || strings.Contains(string(raw), "allowWrite") {
		t.Fatal("private worker state leaked into history")
	}
	info, err := os.Stat(file)
	check(t, err)
	if info.Mode().Perm() != 0600 {
		t.Fatal("wrong history permissions")
	}
	h = host.New(r, host.Dialogs{Confirm: func(context.Context, string, string, string, string) bool { return true }})
	t.Cleanup(h.Close)
	s, err = h.Open(ctx)
	check(t, err)
	if s.Account.Status != "local" || len(s.Recent) != 1 || s.Project != "" || !s.History {
		t.Fatal("local identity should restore saved history without granting project access")
	}
	s, err = h.Reopen(ctx, s.Revision, s.Recent[0].ID, "en")
	check(t, err)
	if len(s.Chats) != 2 || s.AllowWrite || s.BrowserHost != "" {
		t.Fatal("did not restore a read-only project")
	}
	s, err = h.Chat(s.Revision, host.ChatRequest{Action: "open", ID: s.Chats[1].ID})
	check(t, err)
	if len(s.Messages) != 1 || s.Messages[0].Answer != "sample complete" || s.AllowWrite {
		t.Fatal("restored messages or permissions wrong")
	}
	s, err = h.SaveHistory(ctx, s.Revision, false, "en")
	check(t, err)
	if _, err := os.Stat(file); !os.IsNotExist(err) || s.History || len(s.Messages) != 1 {
		t.Fatal("disabling history did not remove the saved copy")
	}
}

func TestHistoryConflict(t *testing.T) {
	r, dir := fixtureRuntime(t)
	r.Pi = cliFixture(t)
	first, a := testHost(t, r, dir, true)
	a, err := first.SaveHistory(t.Context(), a.Revision, true, "en")
	check(t, err)
	second, b := testHost(t, r, dir, true)
	a, err = first.Send(t.Context(), host.TurnRequest{Revision: a.Revision, Question: "First window", Locale: "en"}, nil)
	check(t, err)
	b, err = second.Send(t.Context(), host.TurnRequest{Revision: b.Revision, Question: "Second window", Locale: "en"}, nil)
	check(t, err)
	if a.HistoryError || !b.HistoryError {
		t.Fatal("expected conflict")
	}
	b, err = second.SaveHistory(t.Context(), b.Revision, false, "en")
	check(t, err)
	if !b.History || !b.HistoryError {
		t.Fatal("erased a newer on-disk version")
	}
	b, err = second.SaveHistory(t.Context(), b.Revision, true, "en")
	check(t, err)
	if b.HistoryError || len(b.Chats) != 2 {
		t.Fatal("reconciliation failed")
	}
	_, after := testHost(t, r, dir, true)
	if len(after.Chats) != 3 || after.Chats[1].Title != "Second window" || after.Chats[2].Title != "First window" {
		t.Fatal("lost concurrent chats")
	}
}
