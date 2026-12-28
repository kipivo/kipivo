package host

import (
	"context"
	"testing"
)

func TestWorkspaceSessionScope(t *testing.T) {
	for _, tc := range []struct {
		name   string
		change func(*Host, int) (State, error)
		keep   bool
	}{
		{"chat", func(h *Host, rev int) (State, error) { return h.Chat(rev, ChatRequest{Action: "new"}) }, false},
		{"other program", func(h *Host, rev int) (State, error) { return h.ConfigureTools(t.Context(), rev, "remove-pi", "en") }, true},
		{"active program", func(h *Host, rev int) (State, error) { return h.ConfigureTools(t.Context(), rev, "remove-codex", "en") }, false},
		{"same model", func(h *Host, rev int) (State, error) {
			return h.Chat(rev, ChatRequest{Action: "model", Source: sourceCodex})
		}, true},
		{"project", func(h *Host, rev int) (State, error) { return h.Choose(t.Context(), rev, "en") }, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := sourceHost(t)
			if err := ensureProfile(h.runtime.Profile); err != nil {
				t.Fatal(err)
			}
			path := t.TempDir()
			h.dialogs.Pick = func(context.Context, bool, string) (string, error) { return path, nil }
			worker := &waitingSession{}
			worker.connect(t, h)
			h.space.permissions.write = true
			h.space.externalApproved = true
			rev := h.space.version
			next, err := tc.change(h, rev)
			if err != nil || next.Revision != rev+1 {
				t.Fatalf("change: %v, revision %d", err, next.Revision)
			}
			if next.AllowWrite != tc.keep || h.space.externalApproved != tc.keep || worker.closed == tc.keep || h.turns.engine.Connected() != tc.keep {
				t.Fatal("session or grants crossed the wrong boundary")
			}
		})
	}
}

func TestGrantReplacementInvalidatesOnlyOnApproval(t *testing.T) {
	h := sourceHost(t)
	h.space.folder = reviewHost(t).space.folder
	worker := &waitingSession{}
	worker.connect(t, h)
	h.space.externalApproved = true
	grant := Grant{Kind: "write", Enabled: true, Locale: "en"}
	for _, accept := range []bool{false, true} {
		h.dialogs.Confirm = func(_ context.Context, kind, locale, path, extra string) bool {
			if kind != "codex-write" || locale != "en" || path != h.space.folder.path || extra != "" {
				t.Fatal("wrong grant prompt")
			}
			return accept
		}
		s, err := h.Grant(t.Context(), h.space.version, grant)
		if err != nil || s.AllowWrite != accept || worker.closed != accept || h.space.externalApproved == accept {
			t.Fatalf("grant accepted=%v: %v", accept, err)
		}
	}
}
