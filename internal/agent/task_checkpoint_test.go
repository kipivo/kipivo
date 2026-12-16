package agent_test

import (
	"context"
	"errors"
	"testing"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/storage"
)

// Fail inside the transaction, after inserting a successful artifact.
type failStepStore struct{ storage.Store }
type failStepTx struct{ storage.Tx }
type failStepRuns struct{ storage.RunRepository }

func (s failStepStore) WithinTx(ctx context.Context, fn func(context.Context, storage.Tx) error) error {
	return s.Store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error { return fn(ctx, failStepTx{tx}) })
}
func (t failStepTx) Runs() storage.RunRepository { return failStepRuns{t.Tx.Runs()} }
func (r failStepRuns) AppendEvent(ctx context.Context, e storage.RunEvent) error {
	if e.Kind == storage.EventToolFinished {
		return errors.New("fixture event write failure")
	}
	return r.RunRepository.AppendEvent(ctx, e)
}

func TestCheckpointCommitFailure(t *testing.T) {
	ctx := t.Context()
	f := new(reviewFixture)
	a := f.adapter(t)
	db, _, _, _, _, c := openToolTestEnv(t, a)
	m := agent.NewManager(failStepStore{db}, a)
	in := reviewPlan(t, m, c, false)
	id, err := m.StartRun(ctx, in)
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	h, err := db.Tasks().List(ctx, c.ID, "", 1)
	if err != nil || len(h) != 1 || h[0].Saved != 0 || h[0].Uncertain == 0 || h[0].Status != storage.RunStatusFailed || f.calls()[2] != 0 {
		t.Fatal("failed write allowed progress", err)
	}
	events, err := db.Runs().ListEventsAfter(ctx, id, 0)
	if err != nil {
		t.Fatal(err)
	}
	for i, e := range events {
		if e.Seq != int64(i+1) || e.Kind == storage.EventToolFinished || e.Kind == storage.EventUsage {
			t.Fatal("partially committed result", e.Kind)
		}
	}
}
