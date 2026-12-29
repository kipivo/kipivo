package host

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestSourcePickerCancelAndInvalidProgram(t *testing.T) {
	h := sourceHost(t)
	h.space.current.messages = []Exchange{{Answer: "current"}}
	h.space.externalApproved = true
	before := h.snapshot()
	path := ""
	h.dialogs.Pick = func(context.Context, bool, string) (string, error) { return path, nil }
	for _, tc := range []struct {
		choose func() (State, error)
		want   error
	}{
		{func() (State, error) { return h.ConfigureTools(t.Context(), h.space.version, "codex", "en") }, errCLI},
		{func() (State, error) { return h.External(t.Context(), h.space.version, "en", false) }, errACP},
	} {
		path = ""
		s, err := tc.choose()
		if err != nil || s.Active.ID != before.Active.ID || !h.space.externalApproved || s.Codex != before.Codex || s.External != before.External {
			t.Fatal("canceling a picker changed the current source")
		}
		path = t.TempDir()
		if _, err := tc.choose(); err != tc.want {
			t.Fatal("non-executable selection lost its source-specific error")
		}
	}
}

func sourceHost(t *testing.T) *Host {
	t.Helper()
	root := t.TempDir()
	tool := func(name string) string {
		path := filepath.Join(root, name)
		if err := os.WriteFile(path, []byte("#!/bin/sh\nexit 1\n"), 0700); err != nil {
			t.Fatal(err)
		}
		return path
	}
	r := Runtime{
		Profile: filepath.Join(root, ".kipivo", "test"),
		Codex:   tool("local-codex"), Pi: tool("local-pi"), External: tool("agent"),
	}
	h := localTestHost(r, Dialogs{})
	t.Cleanup(h.Close)
	h.space.startChat(h.space.sources.defaultID())
	return h
}

func TestSourceFallbackOrderAndPublishedNames(t *testing.T) {
	h := sourceHost(t)
	s := h.snapshot()
	if s.Codex != "local-codex" || s.Pi != "local-pi" || s.External != "agent" || s.Active.Source != "codex" {
		t.Fatal("wrong initial source or executable label")
	}
	h.space.sources.profiles = []Profile{{ID: "model", Name: "Built-in"}}
	if h.space.sources.defaultID() != "model" || h.space.preferredSource() != "codex" {
		t.Fatal("default and preferred sources were conflated")
	}
	h.space.sources.profiles = nil
	for _, tc := range []struct{ remove, source, label string }{
		{"remove-codex", "pi", "Pi CLI"},
		{"remove-pi", "acp", "agent"},
	} {
		next, err := h.ConfigureTools(t.Context(), h.space.version, tc.remove, "en")
		if err != nil || next.Active.Source != tc.source || next.Active.Label != tc.label {
			t.Fatalf("wrong fallback after %s", tc.remove)
		}
	}
	s, err := h.External(t.Context(), h.space.version, "en", true)
	if err != nil || s.Active.Source != "" || s.External != "" {
		t.Fatal("removing the last program left an active source")
	}
}

func TestSourceReplacementDetachesOnlyAffectedChats(t *testing.T) {
	h := sourceHost(t)
	h.space.current.messages = []Exchange{{Answer: "old"}}
	h.space.startChat("pi")
	h.space.current.messages = []Exchange{{Answer: "other"}}
	h.space.permissions.write = true
	h.space.externalApproved = true
	before := h.snapshot()
	s, err := h.ConfigureTools(t.Context(), before.Revision, "remove-codex", "en")
	if err != nil || s.Active.ID != before.Active.ID || !s.AllowWrite || !h.space.externalApproved {
		t.Fatal("an unrelated removal reset the active session")
	}
	if len(s.Chats) != 2 || s.Chats[1].Source != "detached" || before.Chats[1].Source != "codex" {
		t.Fatal("did not detach the removed source or modified an earlier snapshot")
	}
	s, err = h.ConfigureTools(t.Context(), s.Revision, "remove-pi", "en")
	if err != nil || s.Active.Source != "acp" || s.AllowWrite || h.space.externalApproved || len(s.Messages) != 0 {
		t.Fatal("new source inherited permissions or messages")
	}
}

func TestSourceApprovalUsesOnlySelectedExecutable(t *testing.T) {
	for _, tc := range []struct{ id, prompt, executable string }{
		{"codex", "cli", "local-codex"},
		{"pi", "cli", "local-pi"},
		{"acp", "external", "agent"},
	} {
		t.Run(tc.id, func(t *testing.T) {
			h := sourceHost(t)
			h.space.folder = reviewHost(t).space.folder
			h.space.startChat(tc.id)
			calls := 0
			h.dialogs.Confirm = func(_ context.Context, kind, _, folder, path string) bool {
				calls++
				if kind != tc.prompt || folder != h.space.folder.path || filepath.Base(path) != tc.executable {
					t.Error("approval targeted another program or project")
				}
				return false
			}
			_, err := h.Send(t.Context(), TurnRequest{Revision: h.space.version, Question: "synthetic", Locale: "en"}, nil)
			if err != errAccess || calls != 1 || h.space.externalApproved || len(h.space.current.messages) != 0 {
				t.Fatal("denial did not stop the turn before execution")
			}
		})
	}
}

func TestEmptyProviderSaveKeepsSelection(t *testing.T) {
	h := sourceHost(t)
	h.space.sources.profiles = modelProfiles{{ID: "model", Name: "Built-in"}}
	h.space.startChat("model")
	before := h.space.current
	if err := h.space.applyProfiles(ProviderInput{Type: "save"}, nil); err != errConfig {
		t.Fatal("expected missing model error")
	}
	if h.space.current != before || h.space.sources.label("model") == "" {
		t.Fatal("failed save discarded the current profile")
	}
}
