package host

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// The bridge encodes a reply after the host has returned and released its lock.
func TestPublishedProposalsAreImmutable(t *testing.T) {
	for _, reject := range []bool{true, false} {
		name := "applied"
		if reject {
			name = "rejected"
		}
		t.Run(name, func(t *testing.T) {
			h := reviewHost(t)
			if err := os.WriteFile(filepath.Join(h.space.folder.path, "data.txt"), []byte("before\n"), 0600); err != nil {
				t.Fatal(err)
			}
			answer := "```diff\n" + sampleDiff + "```\n"
			props, _ := proposals(answer)
			h.space.current.messages = []Exchange{{Answer: answer, Proposals: props}}
			before := h.snapshot()
			req := PatchRequest{Reject: reject}
			view, err := h.Preview(before.Revision, req)
			if err != nil {
				t.Fatal(err)
			}
			req.Stamp = view.Stamp
			encoded := make(chan error, 1)
			go func() { _, err := json.Marshal(before); encoded <- err }()
			after, err := h.Decide(t.Context(), before.Revision, req)
			if err != nil {
				t.Fatal(err)
			}
			if err := <-encoded; err != nil {
				t.Fatal(err)
			}
			if before.Messages[0].Proposals[0].Status != "pending" || after.Messages[0].Proposals[0].Status != name || after.Revision != before.Revision+1 {
				t.Fatal("deciding a patch changed a published snapshot or lost the new decision")
			}
		})
	}
}

func TestStopDuringFirstApproval(t *testing.T) {
	h := reviewHost(t)
	exe := filepath.Join(t.TempDir(), "agent")
	if err := os.WriteFile(exe, []byte("#!/bin/sh\n: > ./started\nexit 0\n"), 0700); err != nil {
		t.Fatal(err)
	}
	h.space.sources.programs[sourceACP] = external(exe)
	h.space.startChat("acp")
	rev := h.space.version
	var runID string
	var wrong, stopped bool
	answered := make(chan struct{})
	h.dialogs.Confirm = func(ctx context.Context, kind, _, _, _ string) bool {
		wrong = h.Stop("") || h.Stop(runID+"-other")
		stopped = h.Stop(runID)
		close(answered)
		return true // Native approval can still finish after Stop.
	}
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	_, err := h.Send(ctx, TurnRequest{Revision: rev, Question: "synthetic", Locale: "en"}, func(e TurnEvent) error {
		if e.Type == "started" {
			runID = e.RunID
		}
		return nil
	})
	select {
	case <-answered:
	case <-ctx.Done():
		t.Fatal("missing approval callback")
	}
	if runID == "" || wrong || !stopped || err != errStopped || h.Stop(runID) || h.space.externalApproved || len(h.space.current.messages) != 0 {
		t.Fatalf("stop while authorizing: stale=%t accepted=%t err=%v", wrong, stopped, err)
	}
	if _, err := os.Stat(filepath.Join(h.space.folder.path, "started")); !os.IsNotExist(err) {
		t.Fatal("canceled turn launched an agent")
	}
}

// A denied approval commits no exchange. A delayed stop for that attempt must
// not reach a second approval on the exact same workspace revision.
func TestDeniedRunCannotStopRetry(t *testing.T) {
	h := reviewHost(t)
	h.space.sources.programs[sourceACP] = external("/usr/bin/true")
	h.space.startChat(sourceACP)
	rev := h.space.version
	var ids []string
	started := func(e TurnEvent) error {
		if e.Type != "started" || e.RunID == "" {
			t.Fatal("expected only the host's start event before approval")
		}
		ids = append(ids, e.RunID)
		return nil
	}
	h.dialogs.Confirm = func(context.Context, string, string, string, string) bool { return false }
	if _, err := h.Send(t.Context(), TurnRequest{Revision: rev, Question: "first", Locale: "en"}, started); err != errAccess || len(ids) != 1 || h.space.version != rev {
		t.Fatalf("denied attempt changed the workspace or failed to announce its ID: %v", err)
	}
	h.dialogs.Confirm = func(ctx context.Context, _, _, _, _ string) bool {
		if h.Stop(ids[0]) || ctx.Err() != nil {
			t.Error("late stop cancelled the retry")
		}
		return false
	}
	if _, err := h.Send(t.Context(), TurnRequest{Revision: rev, Question: "retry", Locale: "en"}, started); err != errAccess || len(ids) != 2 || ids[1] == ids[0] {
		t.Fatalf("retry did not retain its own independent approval: %v", err)
	}
}

func TestRunStartBeforeApproval(t *testing.T) {
	h := reviewHost(t)
	h.space.sources.programs[sourceACP] = external("/usr/bin/true")
	h.space.startChat(sourceACP)
	rev := h.space.version
	h.dialogs.Confirm = func(context.Context, string, string, string, string) bool {
		t.Error("opened a dialog after a failed or cancelled start")
		return false
	}
	var first string
	_, err := h.Send(t.Context(), TurnRequest{Revision: rev, Question: "unreachable", Locale: "en"}, func(e TurnEvent) error {
		first = e.RunID
		return os.ErrClosed
	})
	if first == "" || err != errWorker || h.Stop(first) || h.turns.busy() || h.turns.engine.Connected() {
		t.Fatal("failed delivery retained the reservation or launched a worker")
	}
	_, err = h.Send(t.Context(), TurnRequest{Revision: rev, Question: "retry", Locale: "en"}, func(e TurnEvent) error {
		if e.Type != "started" || e.RunID == first || !h.Stop(e.RunID) {
			t.Fatal("could not stop the retry from its first event")
		}
		if h.Stop(e.RunID) {
			t.Fatal("accepted a duplicate stop")
		}
		return nil
	})
	if err != errStopped || h.space.version != rev || len(h.space.current.messages) != 0 || h.turns.busy() {
		t.Fatal("early cancellation consumed the draft or left a reservation")
	}
}

func TestSealedTurnRejectsStop(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	var manager turnManager
	active := &turn{cancel: cancel, done: make(chan struct{})}
	if err := manager.begin(active); err != nil {
		t.Fatal(err)
	}
	defer manager.finish(active)
	manager.seal(active)
	if manager.stop(active.runID) || ctx.Err() != nil {
		t.Fatal("accepted a cancellation after the outcome was sealed")
	}
}

type waitingSession struct {
	started chan struct{}
	closed  bool
}

func (s *waitingSession) connect(t *testing.T, h *Host) {
	t.Helper()
	fresh, err := h.turns.engine.Connect(t.Context(), h.space.current.Source, job{}, func(context.Context, job) (session, error) { return s, nil })
	if !fresh || err != nil {
		t.Fatal("session fixture did not connect", err)
	}
}

func (*waitingSession) Alive() bool { return true }
func (s *waitingSession) Close()    { s.closed = true }
func (s *waitingSession) Ask(ctx context.Context, _ sessionPrompt, emit func(Event) error) error {
	close(s.started)
	<-ctx.Done()
	return errStopped
}

func TestTurnReservation(t *testing.T) {
	for _, action := range []string{"stop", "close"} {
		t.Run(action, func(t *testing.T) {
			h := reviewHost(t)
			h.space.sources.profiles = []Profile{{ID: "fixture", Name: "Local"}}
			h.space.startChat("fixture")
			rev := h.space.version
			worker := &waitingSession{started: make(chan struct{})}
			worker.connect(t, h)
			h.dialogs.Confirm = func(context.Context, string, string, string, string) bool { return false }
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			type reply struct {
				state State
				err   error
			}
			result := make(chan reply, 1)
			var runID string
			go func() {
				s, err := h.Send(ctx, TurnRequest{Revision: rev, Question: "synthetic", Locale: "en"}, func(e TurnEvent) error {
					if e.Type == "started" {
						runID = e.RunID
					}
					return nil
				})
				result <- reply{s, err}
			}()
			select {
			case <-worker.started:
			case r := <-result:
				t.Fatalf("turn ended early: %v", r.err)
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			}
			if _, err := h.Chat(rev, ChatRequest{Action: "new"}); err != errBusy {
				t.Fatalf("concurrent mutation: %v", err)
			}
			if _, err := h.Send(ctx, TurnRequest{Revision: rev, Question: "duplicate", Locale: "en"}, nil); err != errBusy {
				t.Fatalf("concurrent prompt: %v", err)
			}
			if _, err := h.Tasks(ctx, rev, TaskRequest{Action: "list"}); err != nil {
				t.Fatalf("task list: %v", err)
			}
			if _, err := h.Changes(ctx, rev); err == errBusy {
				t.Fatal("read-only Git request blocked by turn")
			}
			if _, err := h.Terminal(ctx, TerminalRequest{Revision: rev, Action: "open"}); err != errAccess {
				t.Fatalf("terminal confirmation: %v", err)
			}
			if action == "close" {
				h.Close()
			} else if h.Stop("other") || !h.Stop(runID) {
				t.Fatal("stop did not target the active turn")
			}
			r := <-result
			if ctx.Err() != nil || r.err != nil || len(r.state.Messages) != 1 || r.state.Messages[0].Error != "STOPPED" || h.Stop(runID) {
				t.Fatal("turn was not canceled and committed exactly once")
			}
			if action == "close" && (!worker.closed || h.space.current != nil) {
				t.Fatal("close left active state")
			}
		})
	}
}

func TestStaleSideOperationConsent(t *testing.T) {
	for _, kind := range []string{"shell", "task"} {
		t.Run(kind, func(t *testing.T) {
			h := reviewHost(t)
			h.space.sources.profiles = []Profile{{ID: "fixture", Name: "Local"}}
			rev := h.space.version
			h.dialogs.Confirm = func(_ context.Context, action, _, _, _ string) bool {
				if action != kind {
					t.Fatal("unexpected dialog")
				}
				if _, err := h.Chat(rev, ChatRequest{Action: "new"}); err != nil {
					t.Fatalf("dialog locked the workspace: %v", err)
				}
				return true
			}
			var err error
			if kind == "shell" {
				var tab TerminalReply
				tab, err = h.Terminal(t.Context(), TerminalRequest{Revision: rev, Action: "open"})
				if tab.ID != "" {
					t.Fatal("stale approval received a terminal handle")
				}
			} else {
				_, err = h.Tasks(t.Context(), rev, TaskRequest{Action: "create", Provider: "fixture", Goal: "synthetic", Title: "Example", RunAfterQuit: true})
			}
			if err != errGone {
				t.Fatalf("old consent accepted: %v", err)
			}
			tasks, err := h.Tasks(t.Context(), h.space.version, TaskRequest{Action: "list"})
			if err != nil || len(tasks.Items) != 0 {
				t.Fatal("unexpected task")
			}
		})
	}
}

// A platform dialog can still be waiting on the window thread when the page
// disappears. A late answer must neither hold Close nor start a new agent.
func TestCloseDuringModalApproval(t *testing.T) {
	h := reviewHost(t)
	exe := filepath.Join(t.TempDir(), "agent")
	if err := os.WriteFile(exe, []byte("#!/bin/sh\n: > ./started\n"), 0700); err != nil {
		t.Fatal(err)
	}
	h.space.sources.programs[sourceACP] = external(exe)
	h.space.startChat("acp")
	rev := h.space.version
	entered, release, exited := make(chan struct{}), make(chan struct{}), make(chan struct{})
	h.dialogs.Confirm = func(context.Context, string, string, string, string) bool {
		close(entered)
		<-release
		close(exited)
		return true
	}
	done := make(chan error, 1)
	go func() {
		_, err := h.Send(t.Context(), TurnRequest{Revision: rev, Question: "synthetic", Locale: "en"}, nil)
		done <- err
	}()
	select {
	case <-entered:
	case err := <-done:
		t.Fatalf("authorization did not start: %v", err)
	case <-time.After(3 * time.Second):
		close(release)
		t.Fatal("no authorization")
	}
	closed := make(chan struct{})
	go func() { h.Close(); close(closed) }()
	select {
	case <-closed:
	case <-time.After(time.Second):
		t.Error("close waited for a native prompt")
	}
	close(release)
	<-exited
	<-closed
	if err := <-done; err != errStopped {
		t.Fatalf("canceled request failed with %v", err)
	}
}
