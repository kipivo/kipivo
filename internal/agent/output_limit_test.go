package agent_test

import (
	"context"
	"testing"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

// Model an upgrade across a durable plan. The previous fallback had a fixed
// 4096 limit even with no explicit settings. Its pending work stays pinned.
type planOutputModel struct {
	provider.Adapter
	limit int
}

func (a planOutputModel) ResolveModel(ctx context.Context, id string) (provider.ModelSpec, error) {
	spec, err := a.Adapter.ResolveModel(ctx, id)
	spec.CapabilityRevision = "text-fallback"
	spec.Capabilities.ContextWindow = 32768
	spec.Capabilities.MaxOutputTokens = a.limit
	return spec, err
}

func TestPlanAutomaticOutputAndLegacyResume(t *testing.T) {
	for _, tc := range []struct {
		name                    string
		limit, budget, firstCap int
	}{
		{"automatic", 0, 0, 0},
		{"automatic with shared budget", 0, 18000, 4436}, // three siblings and a recovery share, 64 input each
		{"pre-upgrade fallback", 4096, 0, 4096},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			f := &reviewFixture{before: func(_ context.Context, step string) *apperr.Error {
				if step == "B" {
					return apperr.New(apperr.CodeRateLimited, "fixture.limited")
				}
				return nil
			}}
			a := planOutputModel{f.adapter(t), tc.limit}
			db, svc, m, _, _, c := openToolTestEnv(t, a)
			in := reviewPlan(t, m, c, false)
			in.TokenLimit = tc.budget
			if _, err := m.StartRun(ctx, in); err != nil {
				t.Fatal(err)
			}
			m.Wait()
			calls, err := db.Conversations().Calls(ctx, c.ID, 10)
			if err != nil || len(calls) != 3 {
				t.Fatal("missing independent jobs", len(calls), err)
			}
			for _, call := range calls {
				if call.Snapshot.MaxOutput != tc.firstCap || call.Snapshot.InputCapacity != 28416 {
					t.Fatalf("unexpected stored limit %d / capacity %d", call.Snapshot.MaxOutput, call.Snapshot.InputCapacity)
				}
			}
			f.before = nil
			a.limit = 0
			m.RegisterAdapter(a)
			retry, preview := reviewRequest(t, m, svc, c.ID)
			if preview.NewCalls != 2 || preview.TokenLimit != tc.budget {
				t.Fatal("wrong remaining work or budget")
			}
			got, err := m.ResumeTask(ctx, retry)
			if err != nil {
				t.Fatal(err)
			}
			m.Wait()
			if f.calls() != [4]int32{1, 2, 1, 1} {
				t.Fatal("lost checkpoints", f.calls())
			}
			rows, err := db.Conversations().Calls(ctx, c.ID, 10)
			if err != nil || len(rows) != 5 {
				t.Fatal("missing receipts", len(rows), err)
			}
			remaining := tc.budget - preview.Spent
			for _, call := range rows {
				if call.RunID != got.RunID {
					continue
				}
				want := tc.limit
				if tc.budget > 0 {
					balance := remaining
					if call.Step == 3 {
						balance -= 23 // B settled before the dependent C.
					}
					want = balance/2 - call.Snapshot.EstimatedInput
				}
				if call.Snapshot.MaxOutput != want {
					t.Fatalf("resumed step %d: limit %d, want %d", call.Step, call.Snapshot.MaxOutput, want)
				}
			}
		})
	}
}

func TestAutomaticOutputCanResumeUncertainFinalStep(t *testing.T) {
	ctx := t.Context()
	f := &reviewFixture{before: func(_ context.Context, step string) *apperr.Error {
		if step == "C" {
			return apperr.New(apperr.CodeProviderTimeout, "fixture.timeout")
		}
		return nil
	}}
	_, svc, m, _, _, c := openToolTestEnv(t, planOutputModel{Adapter: f.adapter(t)})
	in := reviewPlan(t, m, c, false)
	in.TokenLimit = 20000
	if _, err := m.StartRun(ctx, in); err != nil {
		t.Fatal(err)
	}
	m.Wait()
	req, preview := reviewRequest(t, m, svc, c.ID)
	const measured = 3 * 23
	want := (in.TokenLimit - measured) / 2
	if preview.NewCalls != 1 || len(preview.UnknownCalls) != 1 || preview.Steps[2].Checkpoint.Reserved != want || preview.Spent != measured+want {
		t.Fatalf("expected one uncertain step with a retained reservation, spent=%d", preview.Spent)
	}
	f.before = nil
	if _, err := m.ResumeTask(ctx, req); err == nil || f.calls() != [4]int32{1, 1, 1, 1} {
		t.Fatal("retried without acknowledgement")
	}
	req.AcknowledgedCallIDs = preview.UnknownCalls
	attempt, err := m.ResumeTask(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	detail, err := m.GetTask(ctx, c.ID, attempt.TaskID, attempt.RunID)
	if err != nil || detail.Status != storage.RunStatusCompleted || detail.Spent != preview.Spent+23 || f.calls() != [4]int32{1, 1, 2, 1} {
		t.Fatal("lost the original reservation or retried a completed step", err)
	}
}
