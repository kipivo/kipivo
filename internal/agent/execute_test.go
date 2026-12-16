package agent

import (
	"context"
	"testing"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/piworker"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/tools"
)

type toolOnceAdapter struct {
	*provider.FixtureAdapter
	calls int
}

func (a *toolOnceAdapter) ResolveModel(ctx context.Context, id string) (provider.ModelSpec, error) {
	model, err := a.FixtureAdapter.ResolveModel(ctx, id)
	model.Capabilities.ToolCalls = true
	return model, err
}
func (a *toolOnceAdapter) Stream(ctx context.Context, req provider.Request, emit func(provider.StreamEvent) error) provider.Outcome {
	a.calls++
	if a.calls > 1 {
		return a.FixtureAdapter.Stream(ctx, req, emit)
	}
	proposal := &provider.ToolProposal{CallID: "once", ToolName: "web_search", ArgumentsJSON: []byte(`{"query":"test"}`)}
	if err := emit(provider.StreamEvent{Kind: provider.StreamEventToolProposal, ToolProposal: proposal}); err != nil {
		return provider.Outcome{Err: apperr.New(apperr.CodeProviderUnavailable, "fixture.failed")}
	}
	return provider.Outcome{StopReason: "tool_calls"}
}

// Lose only the child after committing the side effect, while the run owner
// is still alive. Neither recovery nor a repeated client request may replay it.
func TestWorkerLostAfterToolDoesNotReplay(t *testing.T) {
	ctx := t.Context()
	db, m, c := openTaskTest(t)
	a := &toolOnceAdapter{FixtureAdapter: provider.NewFixtureAdapter("test")}
	m.RegisterAdapter(a)
	exec := tools.NewFixtureWebExecutor()
	m.SetToolRuntime(tools.NewDefaultRegistry(nil), permissions.NewEvaluator(db.GrantStore()), exec)
	var worker *piworker.Session
	m.openRunWorker = func(ctx context.Context) (*piworker.Session, error) {
		w, err := openPolicy(ctx)
		worker = w
		return w, err
	}
	m.SetEventSink(func(ev storage.RunEvent) {
		if ev.Kind == storage.EventToolFinished {
			worker.Close()
		}
	})
	in := StartRunInput{ClientRequestID: "same", ConversationID: c.ID, ExpectedRevision: c.SelectionRevision, Content: "test", ProviderID: a.ID(), ModelID: provider.FixtureModelID, WebScope: "web"}
	id, err := m.StartRun(ctx, in)
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	run, err := db.Runs().Get(ctx, id)
	if err != nil || run.Status != storage.RunStatusFailed {
		t.Fatal("unexpected status after worker loss", run.Status, err)
	}
	if err := m.RecoverInterrupted(ctx); err != nil {
		t.Fatal(err)
	}
	if again, err := m.StartRun(ctx, in); err != nil || again != id {
		t.Fatal("failed run was not deduplicated", err)
	}
	m.Wait()
	events, err := db.Runs().ListEventsAfter(ctx, id, 0)
	if err != nil || len(events) < 2 || events[len(events)-1].Kind != storage.EventRunFailed {
		t.Fatal("missing terminal failure", err)
	}
	finished := 0
	for i, event := range events {
		if event.Seq != int64(i+1) {
			t.Fatal("event gap")
		}
		if event.Kind == storage.EventToolFinished {
			finished++
		}
	}
	if a.calls != 1 || exec.TotalDispatches() != 1 || finished != 1 {
		t.Fatalf("model=%d dispatch=%d committed=%d", a.calls, exec.TotalDispatches(), finished)
	}
	// A subsequent user action gets a new session.
	current, err := db.Conversations().Get(ctx, c.ID)
	if err != nil {
		t.Fatal(err)
	}
	in.ClientRequestID = "fresh"
	in.ExpectedRevision = current.SelectionRevision
	next, err := m.StartRun(ctx, in)
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	recovered, err := db.Runs().Get(ctx, next)
	if err != nil || recovered.Status != storage.RunStatusCompleted || a.calls != 2 || exec.TotalDispatches() != 1 {
		t.Fatal("new session did not recover", recovered.Status, err)
	}
}
