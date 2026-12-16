package agent_test

import (
	"context"
	"strings"
	"testing"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

type approvalSourceProvider struct {
	*scriptedToolAdapter
	requests []provider.Request
}

func (p *approvalSourceProvider) Stream(ctx context.Context, req provider.Request, emit func(provider.StreamEvent) error) provider.Outcome {
	p.requests = append(p.requests, req)
	if len(p.requests) == 1 {
		_ = emit(provider.StreamEvent{Kind: provider.StreamEventToolProposal, ToolProposal: &provider.ToolProposal{CallID: "probe", ToolName: "web_search", ArgumentsJSON: []byte(`{"query":"synthetic"}`)}})
		return provider.Outcome{StopReason: "tool_calls", ProviderMessageID: "first"}
	}
	_ = emit(provider.StreamEvent{Kind: provider.StreamEventTextDelta, TextDelta: "ok"})
	return provider.Outcome{StopReason: "stop", ProviderMessageID: "second"}
}
func TestSourceRevocationDuringApproval(t *testing.T) {
	for _, tc := range []struct {
		name                 string
		removeMem, removeAtt bool
	}{
		{"both", true, true}, {"memory", true, false}, {"attachment", false, true}, {"unchanged", false, false},
	} {
		t.Run(tc.name, func(t *testing.T) { checkApprovalSources(t, tc.removeMem, tc.removeAtt) })
	}
}
func checkApprovalSources(t *testing.T, removeMem, removeAtt bool) {
	ctx := t.Context()
	p := &approvalSourceProvider{scriptedToolAdapter: &scriptedToolAdapter{id: "scripted"}}
	db, _, mgr, _, _, c := openToolTestEnv(t, p)
	if err := db.Memories().Create(ctx, storage.BotMemory{ID: "mem", BotID: c.BotID, Content: "test-private-mem"}); err != nil {
		t.Fatal(err)
	}
	if err := db.Attachments().Create(ctx, storage.Attachment{ID: "att", BotID: c.BotID, ConversationID: c.ID, Name: "note", Excerpt: "test-private-att", SizeBytes: 16}); err != nil {
		t.Fatal(err)
	}
	runID, err := mgr.StartRun(ctx, agent.StartRunInput{ClientRequestID: "review", ConversationID: c.ID, ExpectedRevision: c.SelectionRevision, Content: "probe", ProviderID: "scripted", ModelID: "m1"})
	if err != nil {
		t.Fatal(err)
	}
	sub, err := mgr.WatchRun(ctx, runID, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer sub.Close()
	waitForEventKind(t, sub, storage.EventApprovalRequired)
	if removeMem {
		if err := db.Memories().Delete(ctx, c.BotID, "mem"); err != nil {
			t.Fatal(err)
		}
	}
	if removeAtt {
		if _, err := db.Attachments().Delete(ctx, c.ID, "att"); err != nil {
			t.Fatal(err)
		}
	}
	if err := mgr.ResolveApproval(ctx, runID, "probe", permissions.ChoiceAllowOnce, nil); err != nil {
		t.Fatal(err)
	}
	if removeMem || removeAtt {
		waitForEventKind(t, sub, storage.EventRunFailed)
		mgr.Wait()
		if len(p.requests) != 1 {
			t.Fatalf("attempted stale dispatch, calls=%d", len(p.requests))
		}
		t.Logf("stale follow-up blocked before dispatch, provider calls=%d", len(p.requests))
		return
	}
	waitForEventKind(t, sub, storage.EventRunCompleted)
	mgr.Wait()
	if len(p.requests) != 2 {
		t.Fatal("wrong provider calls", len(p.requests))
	}
	a := p.requests[1]
	calls, err := db.Conversations().Calls(ctx, c.ID, 5)
	if err != nil || len(calls) != 2 {
		t.Fatal("bad call list")
	}
	if !strings.Contains(a.Instructions, "test-private-mem") || !strings.Contains(a.Instructions, "test-private-att") {
		t.Fatal("unchanged sources missing")
	}
	if calls[1].MessageID != "" || calls[0].MessageID == "" || calls[1].FinalMessageID != calls[0].MessageID || calls[0].PartCount != 1 || len(calls[1].ProposedToolIDs) != 1 {
		t.Fatal("a tool-only request must not claim the generated answer")
	}
}
