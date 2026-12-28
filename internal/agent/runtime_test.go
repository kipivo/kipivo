package agent

import (
	"context"
	"testing"
)

type testSession struct {
	calls, closed int
	dead          bool
}

func (s *testSession) Alive() bool { return !s.dead && s.closed == 0 }
func (s *testSession) Close()      { s.closed++ }
func (s *testSession) Ask(_ context.Context, p Prompt[string], emit func(Event) error) error {
	s.calls++
	if err := emit(Event{Type: "delta", Text: p.Scope + p.Text}); err != nil {
		return err
	}
	if p.Text == "fail" {
		return ErrWorker
	}
	return nil
}

func TestRuntimeReconnectsOnlyBeforeATurn(t *testing.T) {
	var r Runtime[string]
	var sessions []*testSession
	start := func(context.Context, string) (Session[string], error) {
		s := &testSession{}
		sessions = append(sessions, s)
		return s, nil
	}
	for i, tt := range []struct {
		source string
		fresh  bool
	}{{"pi", true}, {"pi", false}, {"codex", true}, {"codex", true}} {
		if i == 3 {
			sessions[1].dead = true
		}
		fresh, err := r.Connect(t.Context(), tt.source, "initial", start)
		if err != nil || fresh != tt.fresh {
			t.Fatalf("connect %d: %t %v", i, fresh, err)
		}
		reply, err := r.Run(t.Context(), Prompt[string]{Text: "hello", Scope: tt.source}, nil)
		if err != nil || reply.Answer != tt.source+"hello" {
			t.Fatalf("stale scope: %v", err)
		}
	}
	reply, err := r.Run(t.Context(), Prompt[string]{Text: "fail"}, nil)
	if err != ErrWorker || reply.Answer != "fail" || len(sessions) != 3 || sessions[2].calls != 2 {
		t.Fatal("partial result replayed or lost", err)
	}
	r.Close()
	r.Close()
	for _, s := range sessions {
		if s.closed != 1 {
			t.Fatal("session leaked or closed twice")
		}
	}
}

func TestRuntimeCancelledWhileOpening(t *testing.T) {
	var r Runtime[int]
	var s testSession
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	var engine Runtime[string]
	_, err := engine.Connect(ctx, "pi", "", func(context.Context, string) (Session[string], error) { cancel(); return &s, nil })
	if err != ErrStopped || engine.Connected() || s.closed != 1 {
		t.Fatal("cancelled session escaped")
	}
	if _, err := r.Run(ctx, Prompt[int]{}, nil); err != ErrWorker {
		t.Fatal("accepted turn without a session")
	}
}
