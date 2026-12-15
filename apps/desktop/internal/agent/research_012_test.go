package agent_test

import (
	"context"
	"encoding/json"
	"testing"

	"kipivo.local/desktop/internal/agent"
	"kipivo.local/desktop/internal/permissions"
	"kipivo.local/desktop/internal/provider"
	"kipivo.local/desktop/internal/storage"
	"kipivo.local/desktop/internal/tools"
)

func TestResearch012TwoSearchesThreeReadsGroupApprovalAndOfflineReopen(t *testing.T) {
	ctx := context.Background()
	adapter := &scriptedToolAdapter{
		id: "scripted",
		events: []provider.StreamEvent{
			{Kind: provider.StreamEventToolProposal, ToolProposal: &provider.ToolProposal{CallID: "s1", ToolName: "web_search", ArgumentsJSON: []byte(`{"query":"kipivo query 1"}`)}},
			{Kind: provider.StreamEventToolProposal, ToolProposal: &provider.ToolProposal{CallID: "s2", ToolName: "web_search", ArgumentsJSON: []byte(`{"query":"kipivo query 2"}`)}},
			{Kind: provider.StreamEventToolProposal, ToolProposal: &provider.ToolProposal{CallID: "p1", ToolName: "fetch_content", ArgumentsJSON: []byte(`{"url":"https://example.com/1"}`)}},
			{Kind: provider.StreamEventToolProposal, ToolProposal: &provider.ToolProposal{CallID: "p2", ToolName: "fetch_content", ArgumentsJSON: []byte(`{"url":"https://example.com/2"}`)}},
			{Kind: provider.StreamEventToolProposal, ToolProposal: &provider.ToolProposal{CallID: "p3", ToolName: "fetch_content", ArgumentsJSON: []byte(`{"url":"https://example.com/3"}`)}},
			{Kind: provider.StreamEventTextDelta, TextDelta: "Synthesized 5-source answer."},
		},
	}

	_, svc, mgr, _, exec, conv := openToolTestEnv(t, adapter)
	runID, err := mgr.StartRun(ctx, agent.StartRunInput{
		ClientRequestID:  "req-012-e13-full",
		ConversationID:   conv.ID,
		ExpectedRevision: conv.SelectionRevision,
		Intent:           agent.IntentSend,
		Content:          "Run full research turn",
		ProviderID:       "scripted",
		ModelID:          "m1",
	})
	if err != nil {
		t.Fatalf("start run: %v", err)
	}
	sub, err := mgr.WatchRun(ctx, runID, 0)
	if err != nil {
		t.Fatalf("watch run: %v", err)
	}
	defer sub.Close()

	// Exactly one approval prompt for the whole turn; 0 dispatches beforehand.
	waitForEventKind(t, sub, storage.EventApprovalRequired)
	if exec.TotalDispatches() != 0 {
		t.Fatalf("expected 0 dispatches before group approval, got %d", exec.TotalDispatches())
	}
	if err := mgr.ResolveApproval(ctx, runID, "s1", permissions.ChoiceAllowRun, []tools.Capability{
		tools.CapWebSearch,
		tools.CapFetchContent,
	}); err != nil {
		t.Fatalf("approve turn: %v", err)
	}
	waitForEventKind(t, sub, storage.EventRunCompleted)
	mgr.Wait()

	if exec.DispatchCount("web_search") != 2 || exec.DispatchCount("fetch_content") != 3 {
		t.Fatalf("expected 2 searches and 3 reads, got search=%d fetch=%d",
			exec.DispatchCount("web_search"), exec.DispatchCount("fetch_content"))
	}

	// Reopen the completed conversation offline -> snapshot restores all 5 tool calls in request order
	// with validated sources and ZERO additional dispatches.
	snap, err := svc.GetConversation(ctx, conv.ID)
	if err != nil {
		t.Fatalf("reopen conversation: %v", err)
	}
	var finishedCallIDs []string
	for _, ev := range snap.ToolEvents {
		if ev.Kind != storage.EventToolFinished {
			continue
		}
		var p struct {
			CallID  string            `json:"callId"`
			Status  string            `json:"status"`
			Sources []tools.SourceRef `json:"sources"`
		}
		_ = json.Unmarshal(ev.Payload, &p)
		if p.Status != "completed" || len(p.Sources) == 0 {
			t.Fatalf("expected completed tool event with sources, got %s", string(ev.Payload))
		}
		finishedCallIDs = append(finishedCallIDs, p.CallID)
	}
	wantOrder := []string{"s1", "s2", "p1", "p2", "p3"}
	if len(finishedCallIDs) != len(wantOrder) {
		t.Fatalf("expected 5 persisted tool outcomes on reopen, got %v", finishedCallIDs)
	}
	for i, id := range wantOrder {
		if finishedCallIDs[i] != id {
			t.Fatalf("expected call %d to be %q, got %q (all=%v)", i, id, finishedCallIDs[i], finishedCallIDs)
		}
	}
	if exec.TotalDispatches() != 5 {
		t.Fatalf("reopening conversation must not dispatch again; expected 5 total, got %d", exec.TotalDispatches())
	}
}
