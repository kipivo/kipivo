package main

import (
	"context"
	"kipivo/internal/host"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func addACP(t *testing.T, r *host.Runtime) {
	t.Helper()
	addACPIn(t, r, t.TempDir())
}

func addACPIn(t *testing.T, r *host.Runtime, dir string) {
	t.Helper()
	r.External = filepath.Join(dir, "test-agent")
	check(t, os.WriteFile(r.External, bunFixture(t, "acp-fixture"), 0700))
}

func TestExternalACP(t *testing.T) {
	r, dir := fixtureRuntime(t)
	addACP(t, &r)
	h, s := testHost(t, r, dir, true)
	if s.Active.Source != "acp" || s.External != "test-agent" {
		t.Fatal("trusted ACP program not discovered")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	if _, err := h.Grant(ctx, s.Revision, host.Grant{Kind: "write", Enabled: true}); err == nil {
		t.Fatal("Pi grant applied to ACP")
	}
	for i, want := range []string{"Hello ACP", "interrupt", "after cancel"} {
		rev := s.Revision
		var err error
		s, err = h.Send(ctx, host.TurnRequest{Revision: rev, Question: "sample", Locale: "en"}, func(e host.TurnEvent) error {
			if i == 1 && e.Type == "delta" {
				h.Stop(e.RunID)
			}
			return nil
		})
		check(t, err)
		msg := s.Messages[i]
		if msg.Answer != want || (i == 1) != (msg.Error == "STOPPED") {
			t.Fatalf("incorrect public reply on turn %d (%s)", i, msg.Error)
		}
		if i == 0 && (len(msg.Steps) != 1 || msg.Steps[0].Status != "succeeded" || msg.Steps[0].Text != "") {
			t.Error("incorrect public tool step")
		}
	}
	if data, err := os.ReadFile(filepath.Join(dir, "acp-note.txt")); err != nil || string(data) != "written by acp" {
		t.Fatal("approved file request did not reach the project")
	}
}

// The client answers the agent's requests for files and commands, and each one
// is shown to the user before it happens.
func TestACPServices(t *testing.T) {
	r, dir := fixtureRuntime(t)
	addACP(t, &r)
	h, s := testHost(t, r, dir, true)
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	s, err := h.Send(ctx, host.TurnRequest{Revision: s.Revision, Question: "fixture-tools", Locale: "en"}, nil)
	check(t, err)
	if s.Messages[0].Answer != "tools ok" {
		t.Fatalf("services did not run: %q", s.Messages[0].Answer)
	}
}

// Approved ACP commands run inside kipivo-core's macOS Seatbelt sandbox and
// cannot read files outside the open project.
func TestACPTerminalSandbox(t *testing.T) {
	r, dir := fixtureRuntime(t)
	addACP(t, &r)
	outside := filepath.Join(filepath.Dir(dir), "outside-secret.txt")
	check(t, os.WriteFile(outside, []byte("OUTSIDE_SECRET_TOKEN"), 0600))
	h, s := testHost(t, r, dir, true)
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	s, err := h.Send(ctx, host.TurnRequest{Revision: s.Revision, Question: "fixture-sandbox:" + outside, Locale: "en"}, nil)
	check(t, err)
	if s.Messages[0].Answer != "sandbox blocked" {
		t.Fatalf("sandbox did not block outside read: %q", s.Messages[0].Answer)
	}
}

// A refused prompt leaves the project untouched: the agent gets no decision
// and no file.
func TestACPDeniedServices(t *testing.T) {
	r, dir := fixtureRuntime(t)
	addACP(t, &r)
	h := host.New(r, host.Dialogs{
		Pick: func(context.Context, bool, string) (string, error) { return dir, nil },
		Confirm: func(_ context.Context, kind, locale, path, extra string) bool {
			return kind == "external"
		},
	})
	t.Cleanup(h.Close)
	s, err := h.Open(t.Context())
	check(t, err)
	s, err = h.Choose(t.Context(), s.Revision, "en")
	check(t, err)
	s, err = h.Send(t.Context(), host.TurnRequest{Revision: s.Revision, Question: "sample", Locale: "en"}, nil)
	check(t, err)
	if s.Messages[0].Answer != "fixture failure: permission" {
		t.Fatalf("refused permission was not reported: %q", s.Messages[0].Answer)
	}
	if _, err := os.Stat(filepath.Join(dir, "acp-note.txt")); !os.IsNotExist(err) {
		t.Fatal("a refused write reached the project")
	}
}

func TestStoppedACPIgnoresLateWriteApproval(t *testing.T) {
	r, dir := fixtureRuntime(t)
	addACP(t, &r)
	var h *host.Host
	var runID string
	stopped := make(chan bool, 1)
	h = host.New(r, host.Dialogs{
		Pick: func(context.Context, bool, string) (string, error) { return dir, nil },
		Confirm: func(ctx context.Context, kind, _, _, _ string) bool {
			if kind == "acp-write" {
				stopped <- h.Stop(runID) && ctx.Err() != nil
			}
			return true
		},
	})
	t.Cleanup(h.Close)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	s, err := h.Open(ctx)
	check(t, err)
	s, err = h.Choose(ctx, s.Revision, "en")
	check(t, err)
	s, err = h.Send(ctx, host.TurnRequest{Revision: s.Revision, Question: "sample", Locale: "en"}, func(e host.TurnEvent) error {
		if e.Type == "started" {
			runID = e.RunID
		}
		return nil
	})
	check(t, err)
	select {
	case ok := <-stopped:
		if !ok || len(s.Messages) != 1 || s.Messages[0].Error != "STOPPED" {
			t.Fatal("did not stop while waiting for ACP write approval")
		}
	case <-ctx.Done():
		t.Fatal("missing ACP write approval")
	}
	if _, err := os.Stat(filepath.Join(dir, "acp-note.txt")); !os.IsNotExist(err) {
		t.Fatal("late approval wrote a file after Stop")
	}
}

func TestPermissionsAndRevisions(t *testing.T) {
	r, dir := fixtureRuntime(t)
	addACP(t, &r)
	h, s := testHost(t, r, dir, false)
	if _, err := h.Send(t.Context(), host.TurnRequest{Revision: s.Revision, Question: "fixture", Locale: "en"}, nil); err == nil {
		t.Fatal("external start without consent")
	}
	h.Close()
	h, s = testHost(t, r, dir, true)
	s, err := h.Provider(t.Context(), s.Revision, fixtureProfile("http://localhost:9999"))
	check(t, err)
	old := s.Revision
	s, err = h.Grant(t.Context(), old, host.Grant{Kind: "browser", Enabled: true, Domain: "localhost"})
	check(t, err)
	if s.BrowserHost != "localhost" || s.AllowWrite {
		t.Fatal("browser grant leaked to workspace")
	}
	if _, err := h.Grant(t.Context(), old, host.Grant{Kind: "write", Enabled: true}); err == nil {
		t.Error("stale request accepted")
	}
	s, err = h.Grant(t.Context(), s.Revision, host.Grant{Kind: "write", Enabled: true})
	check(t, err)
	if s.BrowserHost != "localhost" || !s.AllowWrite {
		t.Fatal("lost independent grant")
	}
	s, err = h.Grant(t.Context(), s.Revision, host.Grant{Kind: "write", Enabled: false})
	check(t, err)
	if s.BrowserHost != "localhost" || s.AllowWrite {
		t.Fatal("unexpected revoke")
	}
	s, err = h.Open(t.Context())
	check(t, err)
	if s.AllowWrite || s.BrowserHost != "" {
		t.Fatal("page reload retained a grant")
	}
	check(t, os.Rename(dir, dir+"-old"))
	check(t, os.Mkdir(dir, 0700))
	if _, err := h.Send(t.Context(), host.TurnRequest{Revision: s.Revision, Question: "test", Locale: "en"}, nil); err == nil {
		t.Fatal("replacement project accepted")
	}
}

func TestACPCrashAndRestore(t *testing.T) {
	r, dir := fixtureRuntime(t)
	addACP(t, &r)
	h, s := testHost(t, r, dir, true)
	for index, text := range []string{"start", "fixture-die", "fixture-restore"} {
		var err error
		s, err = h.Send(t.Context(), host.TurnRequest{Revision: s.Revision, Question: text, Locale: "en"}, nil)
		check(t, err)
		m := s.Messages[index]
		if index == 1 {
			if m.Error != "ACP_FAILED" {
				t.Fatal("unexpected exit was not reported")
			}
		} else if m.Error != "" || (index == 2 && m.Answer != "resumed") {
			t.Fatal("completed transcript did not survive worker restart")
		}
	}
}

func TestUnresponsiveACP(t *testing.T) {
	r, dir := fixtureRuntime(t)
	addACP(t, &r)
	h, s := testHost(t, r, dir, true)
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	rev := s.Revision
	s, err := h.Send(ctx, host.TurnRequest{Revision: rev, Question: "fixture-stall", Locale: "en"}, func(e host.TurnEvent) error {
		if e.Type == "delta" {
			if h.Stop("unknown") || !h.Stop(e.RunID) {
				t.Error("incorrect stop target")
			}
			if _, err := h.Chat(rev, host.ChatRequest{Action: "new"}); err == nil || err.Error() != "BUSY" {
				t.Error("parallel changes were accepted during a turn")
			}
		}
		return nil
	})
	check(t, err)
	if ctx.Err() != nil || s.Messages[0].Error != "STOPPED" {
		t.Fatal("unresponsive worker was not stopped in time")
	}
	s, err = h.Send(ctx, host.TurnRequest{Revision: s.Revision, Question: "start", Locale: "en"}, nil)
	check(t, err)
	if s.Messages[1].Answer != "Hello ACP" {
		t.Fatal("replacement agent failed")
	}
}

// Choosing a program is remembered across restarts, and removing it is too.
func TestACPSelectionPersists(t *testing.T) {
	r, dir := fixtureRuntime(t)
	addACP(t, &r)
	dialogs := host.Dialogs{
		Pick: func(_ context.Context, folder bool, _ string) (string, error) {
			if folder {
				return dir, nil
			}
			return r.External, nil
		},
		Confirm: func(context.Context, string, string, string, string) bool { return true },
	}
	open := func() (*host.Host, host.State) {
		h := host.New(r, dialogs)
		t.Cleanup(h.Close)
		s, err := h.Open(t.Context())
		check(t, err)
		s, err = h.Choose(t.Context(), s.Revision, "en")
		check(t, err)
		return h, s
	}
	h, s := open()
	s, err := h.External(t.Context(), s.Revision, "en", false)
	check(t, err)
	if s.External != "test-agent" {
		t.Fatal("chosen program not active")
	}
	h.Close()
	// Without the launch variable, a new host reads the saved path.
	saved := r
	saved.External = ""
	r = saved
	h, s = open()
	if s.External != "test-agent" {
		t.Fatal("chosen program was not remembered")
	}
	s, err = h.External(t.Context(), s.Revision, "en", true)
	check(t, err)
	if s.External != "" {
		t.Fatal("program not removed")
	}
	h.Close()
	if _, s := open(); s.External != "" {
		t.Fatal("removed program came back")
	}
	_ = dir
}
