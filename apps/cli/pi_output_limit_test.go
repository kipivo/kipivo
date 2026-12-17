//go:build model_live

package main

import (
	"context"
	"testing"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

// Use the same compatible endpoint for all calls. Only the disposable
// profile gets the small first-turn budget. No user model settings change.
type limitedTextModel struct {
	provider.Adapter
	output int
}

func (m limitedTextModel) ResolveModel(ctx context.Context, id string) (provider.ModelSpec, error) {
	spec, err := m.Adapter.ResolveModel(ctx, id)
	spec.Capabilities.ToolCalls = false
	spec.Capabilities.MaxOutputTokens = m.output
	return spec, err
}

func TestLiveOutputLimitRecovery(t *testing.T) {
	const budget = 8
	ctx := t.Context()
	p := modelConfig(t).openSessionWithModels(t, t.TempDir(), "", nil)
	p.mgr.RegisterAdapter(limitedTextModel{p.adapter, budget})
	id, err := p.mgr.StartRun(ctx, agent.StartRunInput{
		ClientRequestID: "limited", ConversationID: p.conv.ID, ExpectedRevision: p.conv.SelectionRevision,
		Content: "List the numbers from 1 to 200 in order, writing each in English.", ProviderID: "live", ModelID: p.model,
	})
	if err != nil {
		t.Fatal("could not start limited turn")
	}
	p.mgr.Wait()
	run, err := p.db.Runs().Get(ctx, id)
	if err != nil || run.Status != storage.RunStatusFailed || run.ErrorCode == nil || *run.ErrorCode != apperr.CodeOutputLimit {
		t.Fatal("expected the provider to stop at the output limit")
	}
	snap, err := chat.NewService(p.db).GetConversation(ctx, p.conv.ID)
	if err != nil || snap.OutputLimits[id] != budget || p.adapter.calls.Load() != 1 {
		t.Fatal("limit missing from history or provider called more than once")
	}
	p.mgr.RegisterAdapter(p.adapter)
	const next = "只输出回执码 KPV7259。"
	preview, err := p.mgr.Preview(ctx, p.conv.ID, "live", p.model, next)
	if err != nil || preview.Retained != 0 || p.adapter.calls.Load() != 1 {
		t.Fatal("preview retained failed input or attempted a retry")
	}
	p.turn(t, liveTurn{prompt: next, want: "KPV7259"})
	req := p.adapter.last.Load()
	if req == nil || len(req.Messages) != 1 || req.Messages[0].Content != next || len(req.Tools) != 0 || req.MaxOutputTokens != 0 {
		t.Fatal("unexpected context or capabilities on recovery")
	}
	const total = 1024
	p.turn(t, liveTurn{prompt: "本次仅回复 KPV8032。", want: "KPV8032", tokenLimit: total})
	bounded := p.adapter.last.Load()
	calls, err := p.db.Conversations().Calls(ctx, p.conv.ID, 4)
	if err != nil || len(calls) != 3 || calls[2].Status != "truncated" || calls[1].Status != "completed" || calls[0].Status != "completed" {
		t.Fatal("expected one truncated and two complete model calls")
	}
	if calls[2].Snapshot.MaxOutput != budget || calls[1].Snapshot.MaxOutput != 0 || bounded == nil || bounded.MaxOutputTokens <= 0 || bounded.MaxOutputTokens != calls[0].Snapshot.MaxOutput || calls[0].Snapshot.EstimatedInput+bounded.MaxOutputTokens != total {
		t.Fatal("manual, automatic or budgeted output policy was lost")
	}
	for _, call := range calls {
		logLiveCall(t, call)
		if call.Estimated || call.InputTokens == nil || *call.InputTokens <= 0 || call.OutputTokens == nil || *call.OutputTokens <= 0 {
			t.Fatal("missing measured usage")
		}
	}
	t.Logf("truncated_before_first_delta=%t", len(snap.UnattachedTerminalRuns) == 1)
}
