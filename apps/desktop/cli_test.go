package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"kipivo/internal/host"
)

func cliFixture(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "test-cli")
	check(t, os.WriteFile(path, bunFixture(t, "local-cli"), 0700))
	return path
}
func TestCLIProviders(t *testing.T) {
	for _, source := range []string{"codex", "pi"} {
		t.Run(source, func(t *testing.T) {
			r, dir := fixtureRuntime(t)
			path := cliFixture(t)
			if source == "codex" {
				r.Codex = path
			} else {
				r.Pi = path
			}
			ctx, cancel := context.WithTimeout(t.Context(), 18*time.Second)
			defer cancel()
			locked, first := testHost(t, r, dir, false)
			if _, err := locked.Send(ctx, host.TurnRequest{Revision: first.Revision, Question: "fixture prompt", Locale: "en"}, nil); err == nil {
				t.Fatal("ran CLI without consent")
			}
			h, s := testHost(t, r, dir, true)
			if s.Active.Source != source {
				t.Fatal("wrong CLI")
			}
			if _, err := h.Grant(ctx, s.Revision, host.Grant{Kind: "browser", Enabled: true, Domain: "example.org"}); err == nil {
				t.Fatal("granted browser to external CLI")
			}
			if _, err := h.Provider(ctx, s.Revision, host.ProviderInput{Type: "remove", ID: source}); err == nil {
				t.Fatal("CLI treated as model profile")
			}
			send := func(text, expected string) {
				t.Helper()
				var err error
				var runID string
				s, err = h.Send(ctx, host.TurnRequest{Revision: s.Revision, Question: text, Locale: "en"}, func(e host.TurnEvent) error {
					if e.Type == "started" && runID == "" {
						runID = e.RunID
						return nil
					}
					if runID == "" || e.RunID != runID || e.Type == "started" {
						t.Error("stream did not retain its initial run ID")
					}
					if strings.HasPrefix(text, "stop") && e.Type == "step" && e.Status == "running" {
						if !h.Stop(runID) {
							t.Error("stop rejected")
						}
					}
					return nil
				})
				check(t, err)
				m := s.Messages[len(s.Messages)-1]
				if m.Error != expected {
					t.Fatalf("expected %q got %q", expected, m.Error)
				}
				if expected == "" && (!strings.HasSuffix(m.Answer, "fixture ready") || len(m.Steps) != 1 || m.Steps[0].Status != "succeeded") {
					t.Fatal("missing final or public activity")
				}
				output, _ := json.Marshal(s)
				if runID == "" || strings.Contains(string(output), runID) || strings.Contains(string(output), "private") || strings.Contains(string(output), "ab-1234") {
					t.Fatal("missing turn identity or leaked transient data in state")
				}
			}
			send("fixture prompt", "")
			send("resume fixture prompt", "")
			send("stop fixture prompt", "STOPPED")
			send("after cancellation", "")
			if source == "codex" {
				send("bad id", "CLI_FAILED")
			}
			var err error
			s, err = h.Grant(ctx, s.Revision, host.Grant{Kind: "write", Enabled: true})
			check(t, err)
			send("workspace fixture prompt", "")
			s, err = h.ConfigureTools(ctx, s.Revision, "remove-"+source, "en")
			check(t, err)
			if s.Active.Source == source || s.AllowWrite {
				t.Fatal("disconnected tool retained grant")
			}
			for _, c := range s.Chats {
				if c.Source == source {
					t.Fatal("old conversation attached")
				}
			}
		})
	}
}
func TestToolSelection(t *testing.T) {
	r, dir := fixtureRuntime(t)
	cli := cliFixture(t)
	t.Setenv("HOME", t.TempDir())
	t.Setenv("PATH", filepath.Dir(cli))
	check(t, os.Symlink(cli, filepath.Join(filepath.Dir(cli), "codex")))
	h, s := testHost(t, r, dir, true)
	installed, err := h.LocalTools(s.Revision)
	check(t, err)
	if len(installed) < 2 || !installed[0].Installed || installed[0].Enabled || s.Codex != "" {
		t.Fatal("discovery must leave installed tools disabled")
	}
	s, err = h.ConfigureTools(t.Context(), s.Revision, "enable-codex", "en")
	check(t, err)
	if s.Codex != "test-cli" || s.Active.Source != "codex" {
		t.Fatal("could not enable the detected tool without picking a file")
	}
	check(t, os.WriteFile(cli, []byte("#!/bin/sh\nexit 1\n"), 0700))
	if _, err := h.Send(t.Context(), host.TurnRequest{Revision: s.Revision, Question: "fixture prompt", Locale: "en"}, nil); err == nil {
		t.Fatal("replaced executable")
	}
}
