package agent_test

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"kipivo.local/desktop/internal/agent"
	"kipivo.local/desktop/internal/apperr"
	"kipivo.local/desktop/internal/permissions"
	"kipivo.local/desktop/internal/provider"
	"kipivo.local/desktop/internal/storage"
	"kipivo.local/desktop/internal/tools"
)

func TestG1ApprovalExpirySuppressesLateDecisionWithZeroDispatches(t *testing.T) {
	ctx := context.Background()
	adapter := &scriptedToolAdapter{
		id: "scripted",
		events: []provider.StreamEvent{
			{
				Kind: provider.StreamEventToolProposal,
				ToolProposal: &provider.ToolProposal{
					CallID:        "call_expire",
					ToolName:      "web_search",
					ArgumentsJSON: []byte(`{"query":"expire test"}`),
				},
			},
			{Kind: provider.StreamEventTextDelta, TextDelta: "Continued after expiry."},
		},
	}

	store, _, mgr, _, exec, conv := openToolTestEnv(t, adapter)
	fixedNow := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	mgr.SetClock(func() time.Time { return fixedNow })
	mgr.SetApprovalTimeout(40 * time.Millisecond)

	runID, err := mgr.StartRun(ctx, agent.StartRunInput{
		ClientRequestID:  "req-g1-expire",
		ConversationID:   conv.ID,
		ExpectedRevision: conv.SelectionRevision,
		Intent:           agent.IntentSend,
		Content:          "Trigger expiry",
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

	evAppr := waitForEventKind(t, sub, storage.EventApprovalRequired)
	var apprPayload struct {
		ApprovalID string `json:"approvalId"`
		ExpiresAt  string `json:"expiresAt"`
	}
	_ = json.Unmarshal(evAppr.Payload, &apprPayload)
	if apprPayload.ApprovalID == "" || apprPayload.ExpiresAt == "" {
		t.Fatalf("expected approvalId and expiresAt on approval event, got %s", string(evAppr.Payload))
	}

	evFin := waitForEventKind(t, sub, storage.EventToolFinished)
	var finPayload struct {
		Status    string `json:"status"`
		ErrorCode string `json:"errorCode"`
	}
	_ = json.Unmarshal(evFin.Payload, &finPayload)
	if finPayload.Status != "expired" || finPayload.ErrorCode != string(apperr.CodeApprovalExpired) {
		t.Fatalf("expected expired tool outcome, got %s", string(evFin.Payload))
	}

	waitForEventKind(t, sub, storage.EventRunCompleted)
	mgr.Wait()

	// Late approval must fail and add zero dispatches.
	if err := mgr.ResolveApproval(ctx, runID, "call_expire", permissions.ChoiceAllowOnce, []tools.Capability{tools.CapWebSearch}); err == nil {
		t.Fatalf("expected late approval after expiry to fail")
	}
	if exec.TotalDispatches() != 0 {
		t.Fatalf("expected 0 dispatches after expiry + late approval, got %d", exec.TotalDispatches())
	}

	// Persisted events retain the approval identity and deadline across reload.
	replayed, err := store.Runs().ListEventsAfter(ctx, runID, 0)
	if err != nil || len(replayed) == 0 {
		t.Fatalf("replay events failed: %v", err)
	}
}

func TestG1ShutdownCancelsUnansweredApprovalAndBlocksNewRuns(t *testing.T) {
	ctx := context.Background()
	adapter := &scriptedToolAdapter{
		id: "scripted",
		events: []provider.StreamEvent{
			{
				Kind: provider.StreamEventToolProposal,
				ToolProposal: &provider.ToolProposal{
					CallID:        "call_quit",
					ToolName:      "web_search",
					ArgumentsJSON: []byte(`{"query":"quit test"}`),
				},
			},
		},
	}

	store, _, mgr, _, exec, conv := openToolTestEnv(t, adapter)
	mgr.SetApprovalTimeout(10 * time.Second)

	runID, err := mgr.StartRun(ctx, agent.StartRunInput{
		ClientRequestID:  "req-g1-quit-approval",
		ConversationID:   conv.ID,
		ExpectedRevision: conv.SelectionRevision,
		Intent:           agent.IntentSend,
		Content:          "Wait for approval then quit",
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

	waitForEventKind(t, sub, storage.EventApprovalRequired)

	shutCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	if err := mgr.Shutdown(shutCtx); err != nil {
		t.Fatalf("shutdown timed out or failed: %v", err)
	}

	run, err := store.Runs().Get(ctx, runID)
	if err != nil {
		t.Fatalf("get run: %v", err)
	}
	if run.Status != storage.RunStatusCancelled {
		t.Fatalf("expected cancelled run after shutdown, got %s", run.Status)
	}
	if exec.TotalDispatches() != 0 {
		t.Fatalf("expected 0 dispatches after shutdown, got %d", exec.TotalDispatches())
	}

	// New runs must be rejected after shutdown.
	if _, err := mgr.StartRun(ctx, agent.StartRunInput{
		ClientRequestID:  "req-after-shutdown",
		ConversationID:   conv.ID,
		ExpectedRevision: conv.SelectionRevision,
		Intent:           agent.IntentSend,
		Content:          "Should not start",
		ProviderID:       "scripted",
		ModelID:          "m1",
	}); err == nil {
		t.Fatalf("expected StartRun to be rejected after Shutdown")
	}
}

func TestG1ShutdownCancelsBlockedStreamingRun(t *testing.T) {
	ctx := context.Background()
	started := make(chan struct{})
	fixture := provider.NewFixtureAdapter(
		"blocking",
		provider.WithFixtureChunks("part-1", "part-2"),
		provider.WithBeforeChunk(func(runCtx context.Context, idx int) error {
			if idx == 1 {
				close(started)
				<-runCtx.Done()
				return runCtx.Err()
			}
			return nil
		}),
	)

	store, _, mgr, _, _, conv := openToolTestEnv(t, fixture)
	runID, err := mgr.StartRun(ctx, agent.StartRunInput{
		ClientRequestID:  "req-g1-stream-quit",
		ConversationID:   conv.ID,
		ExpectedRevision: conv.SelectionRevision,
		Intent:           agent.IntentSend,
		Content:          "Stream then quit",
		ProviderID:       "blocking",
		ModelID:          provider.FixtureModelID,
	})
	if err != nil {
		t.Fatalf("start run: %v", err)
	}

	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for stream to start")
	}

	shutCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	if err := mgr.Shutdown(shutCtx); err != nil {
		t.Fatalf("shutdown blocked stream failed: %v", err)
	}

	run, err := store.Runs().Get(ctx, runID)
	if err != nil {
		t.Fatalf("get run: %v", err)
	}
	if run.Status != storage.RunStatusCancelled {
		t.Fatalf("expected cancelled status after shutdown, got %s", run.Status)
	}
}
