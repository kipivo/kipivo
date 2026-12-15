package agent_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"kipivo.local/desktop/internal/agent"
	"kipivo.local/desktop/internal/apperr"
	"kipivo.local/desktop/internal/chat"
	"kipivo.local/desktop/internal/provider"
	"kipivo.local/desktop/internal/storage"
	"kipivo.local/desktop/internal/storage/sqlite"
)

func assertCode(t *testing.T, err error, want apperr.Code) {
	t.Helper()
	var appErr *apperr.Error
	if !errors.As(err, &appErr) || appErr.Code != want {
		t.Fatalf("expected error code %s, got %v", want, err)
	}
}

func TestRunManagerSendIdempotencyConflictBusyAndStaleSelection(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()

	store, err := sqlite.Open(ctx, dir)
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}
	defer store.Close()

	chatSvc := chat.NewService(store)
	conv, err := chatSvc.CreateConversation(ctx, chat.CreateInput{Title: "Run test"})
	if err != nil {
		t.Fatalf("CreateConversation failed: %v", err)
	}

	gate := make(chan struct{})
	chunk1Sent := make(chan struct{})
	fixture := provider.NewFixtureAdapter(
		provider.FixtureProviderID,
		provider.WithFixtureChunks("chunk-1 ", "chunk-2 ", "chunk-3"),
		provider.WithBeforeChunk(func(ctx context.Context, idx int) error {
			if idx == 1 {
				close(chunk1Sent)
				select {
				case <-gate:
				case <-ctx.Done():
					return ctx.Err()
				}
			}
			return nil
		}),
	)

	mgr := agent.NewManager(store, fixture)

	sendIn := agent.StartRunInput{
		ClientRequestID:  "req_1",
		ConversationID:   conv.ID,
		ExpectedRevision: 1,
		Intent:           agent.IntentSend,
		Content:          "Hello offline",
		ProviderID:       provider.FixtureProviderID,
		ModelID:          provider.FixtureModelID,
	}

	runID, err := mgr.StartRun(ctx, sendIn)
	if err != nil {
		t.Fatalf("StartRun failed: %v", err)
	}

	<-chunk1Sent

	// Same request ID + same intent returns original runID BEFORE busy/revision checks.
	sameID, err := mgr.StartRun(ctx, sendIn)
	if err != nil || sameID != runID {
		t.Fatalf("expected idempotent runID %s, got %s (err=%v)", runID, sameID, err)
	}

	// Same request ID + changed payload -> REQUEST_CONFLICT.
	conflictIn := sendIn
	conflictIn.Content = "Different content"
	_, err = mgr.StartRun(ctx, conflictIn)
	assertCode(t, err, apperr.CodeRequestConflict)

	// New request ID while run is active -> RUN_BUSY.
	busyIn := sendIn
	busyIn.ClientRequestID = "req_2"
	_, err = mgr.StartRun(ctx, busyIn)
	assertCode(t, err, apperr.CodeRunBusy)

	// WatchRun from afterSeq=1 replays chunk-1 and follows live chunks 2 & 3 + completion.
	sub, err := mgr.WatchRun(ctx, runID, 1)
	if err != nil {
		t.Fatalf("WatchRun failed: %v", err)
	}
	defer sub.Close()

	close(gate)

	var seenKinds []storage.RunEventKind
	for ev := range sub.Events() {
		seenKinds = append(seenKinds, ev.Kind)
	}
	mgr.Wait()

	if len(seenKinds) != 4 || seenKinds[3] != storage.EventRunCompleted {
		t.Fatalf("expected 3 appended + 1 completed events, got %v", seenKinds)
	}
	if fixture.CallCount() != 1 {
		t.Fatalf("expected exactly 1 provider call, got %d", fixture.CallCount())
	}

	// Late CancelRun after completion cannot turn completed into cancelled.
	status, err := mgr.CancelRun(ctx, runID)
	if err != nil || status != storage.RunStatusCompleted {
		t.Fatalf("expected completed status on late cancel, got %s (err=%v)", status, err)
	}

	// Stale revision after run finishes -> STALE_SELECTION.
	staleIn := sendIn
	staleIn.ClientRequestID = "req_3"
	staleIn.ExpectedRevision = 1
	_, err = mgr.StartRun(ctx, staleIn)
	assertCode(t, err, apperr.CodeStaleSelection)

	// Reopen store offline and verify question + full 3-chunk answer survive.
	snap, err := chatSvc.GetConversation(ctx, conv.ID)
	if err != nil {
		t.Fatalf("GetConversation failed: %v", err)
	}
	if len(snap.SelectedPath) != 2 || len(snap.SelectedPath[1].Parts) != 1 || snap.SelectedPath[1].Parts[0].Content != "chunk-1 chunk-2 chunk-3" {
		t.Fatalf("unexpected persisted path: %+v", snap.SelectedPath)
	}
	if snap.SelectedPath[1].CompletionState != storage.CompletionComplete {
		t.Fatalf("expected complete assistant message, got %s", snap.SelectedPath[1].CompletionState)
	}
}

func TestRunManagerCancelPreservesPartialTextAndRecoverInterrupted(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()

	store, err := sqlite.Open(ctx, dir)
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}

	chatSvc := chat.NewService(store)
	conv, err := chatSvc.CreateConversation(ctx, chat.CreateInput{Title: "Cancel test"})
	if err != nil {
		t.Fatalf("CreateConversation failed: %v", err)
	}

	chunk1Committed := make(chan struct{})
	fixture := provider.NewFixtureAdapter(
		provider.FixtureProviderID,
		provider.WithFixtureChunks("partial ", "never-emitted"),
		provider.WithBeforeChunk(func(ctx context.Context, idx int) error {
			if idx == 1 {
				close(chunk1Committed)
				<-ctx.Done()
				return ctx.Err()
			}
			return nil
		}),
	)
	mgr := agent.NewManager(store, fixture)

	runID, err := mgr.StartRun(ctx, agent.StartRunInput{
		ClientRequestID:  "req_cancel",
		ConversationID:   conv.ID,
		ExpectedRevision: 1,
		Intent:           agent.IntentSend,
		Content:          "Stop me",
		ProviderID:       provider.FixtureProviderID,
		ModelID:          provider.FixtureModelID,
	})
	if err != nil {
		t.Fatalf("StartRun failed: %v", err)
	}

	<-chunk1Committed
	if _, err := mgr.CancelRun(ctx, runID); err != nil {
		t.Fatalf("CancelRun failed: %v", err)
	}
	mgr.Wait()

	runRec, err := store.Runs().Get(ctx, runID)
	if err != nil || runRec.Status != storage.RunStatusCancelled {
		t.Fatalf("expected cancelled run, got %+v (err=%v)", runRec, err)
	}
	snap, err := chatSvc.GetConversation(ctx, conv.ID)
	if err != nil || len(snap.SelectedPath) != 2 || snap.SelectedPath[1].Parts[0].Content != "partial " {
		t.Fatalf("expected partial text preserved, got %+v (err=%v)", snap.SelectedPath, err)
	}
	if snap.SelectedPath[1].CompletionState != storage.CompletionCancelled {
		t.Fatalf("expected cancelled message state, got %s", snap.SelectedPath[1].CompletionState)
	}

	// Simulate an abandoned active run left behind after process crash.
	abandonedMsgID := "msg_abandoned_a"
	abandonedRunID := "run_abandoned"
	if err := store.Runs().Create(ctx, storage.Run{
		ID:                 abandonedRunID,
		ConversationID:     conv.ID,
		InputMessageID:     snap.SelectedPath[0].ID,
		ClientRequestID:    "req_abandoned",
		RequestFingerprint: "fp_abandoned",
		BotID:              sqlite.DefaultBotID,
		BotRevision:        1,
		Trigger:            storage.TriggerInteractive,
		ProviderID:         provider.FixtureProviderID,
		ModelID:            provider.FixtureModelID,
		Status:             storage.RunStatusRunning,
		LastSeq:            1,
		CreatedAt:          time.Now().UTC(),
	}); err != nil {
		t.Fatalf("Create abandoned run failed: %v", err)
	}
	if err := store.Messages().Create(ctx, storage.Message{
		ID:              abandonedMsgID,
		ConversationID:  conv.ID,
		ParentMessageID: &snap.SelectedPath[0].ID,
		Role:            storage.RoleAssistant,
		Position:        99,
		ProducingRunID:  &abandonedRunID,
		CompletionState: storage.CompletionPending,
		Parts:           []storage.MessagePart{{Ordinal: 0, Kind: storage.PartKindText, Content: "checkpointed"}},
	}); err != nil {
		t.Fatalf("Create abandoned msg failed: %v", err)
	}
	if err := store.Close(); err != nil {
		t.Fatalf("Close failed: %v", err)
	}

	// Reopen and run RecoverInterrupted.
	store2, err := sqlite.Open(ctx, dir)
	if err != nil {
		t.Fatalf("reopen failed: %v", err)
	}
	defer store2.Close()

	mgr2 := agent.NewManager(store2, provider.NewFixtureAdapter(provider.FixtureProviderID))
	if err := mgr2.RecoverInterrupted(ctx); err != nil {
		t.Fatalf("RecoverInterrupted failed: %v", err)
	}

	recoveredRun, err := store2.Runs().Get(ctx, abandonedRunID)
	if err != nil || recoveredRun.Status != storage.RunStatusInterrupted {
		t.Fatalf("expected interrupted run, got %+v (err=%v)", recoveredRun, err)
	}
	recoveredMsg, err := store2.Messages().Get(ctx, abandonedMsgID)
	if err != nil || recoveredMsg.CompletionState != storage.CompletionInterrupted || recoveredMsg.Parts[0].Content != "checkpointed" {
		t.Fatalf("expected interrupted message with preserved text, got %+v (err=%v)", recoveredMsg, err)
	}
}

func TestRunManagerEditSendAndRegeneratePreserveBranches(t *testing.T) {
	ctx := context.Background()
	store, err := sqlite.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}
	defer store.Close()

	chatSvc := chat.NewService(store)
	conv, err := chatSvc.CreateConversation(ctx, chat.CreateInput{Title: "Branches"})
	if err != nil {
		t.Fatalf("CreateConversation failed: %v", err)
	}

	fixture := provider.NewFixtureAdapter(provider.FixtureProviderID, provider.WithFixtureChunks("ok"))
	mgr := agent.NewManager(store, fixture)

	// 1. Send Q1 -> A1
	_, err = mgr.StartRun(ctx, agent.StartRunInput{
		ClientRequestID:  "r1",
		ConversationID:   conv.ID,
		ExpectedRevision: 1,
		Intent:           agent.IntentSend,
		Content:          "Q1",
		ProviderID:       provider.FixtureProviderID,
		ModelID:          provider.FixtureModelID,
	})
	if err != nil {
		t.Fatalf("send Q1 failed: %v", err)
	}
	mgr.Wait()

	snap1, err := chatSvc.GetConversation(ctx, conv.ID)
	if err != nil || len(snap1.SelectedPath) != 2 {
		t.Fatalf("expected Q1 -> A1, got %+v (err=%v)", snap1.SelectedPath, err)
	}
	q1ID := snap1.SelectedPath[0].ID
	a1ID := snap1.SelectedPath[1].ID

	// 2. Regenerate A1 -> creates sibling A2 under Q1
	_, err = mgr.StartRun(ctx, agent.StartRunInput{
		ClientRequestID:  "r2",
		ConversationID:   conv.ID,
		ExpectedRevision: snap1.Conversation.SelectionRevision,
		Intent:           agent.IntentRegenerate,
		TargetMessageID:  a1ID,
		ProviderID:       provider.FixtureProviderID,
		ModelID:          provider.FixtureModelID,
	})
	if err != nil {
		t.Fatalf("regenerate failed: %v", err)
	}
	mgr.Wait()

	snap2, err := chatSvc.GetConversation(ctx, conv.ID)
	if err != nil || len(snap2.Siblings) != 1 || len(snap2.Siblings[0].SiblingIDs) != 2 {
		t.Fatalf("expected 2 sibling answers under Q1, got %+v (err=%v)", snap2.Siblings, err)
	}

	// 3. Edit-send Q1 -> creates sibling Q2 at root without overwriting Q1
	_, err = mgr.StartRun(ctx, agent.StartRunInput{
		ClientRequestID:  "r3",
		ConversationID:   conv.ID,
		ExpectedRevision: snap2.Conversation.SelectionRevision,
		Intent:           agent.IntentEditSend,
		TargetMessageID:  q1ID,
		Content:          "Q2",
		ProviderID:       provider.FixtureProviderID,
		ModelID:          provider.FixtureModelID,
	})
	if err != nil {
		t.Fatalf("edit-send failed: %v", err)
	}
	mgr.Wait()

	snap3, err := chatSvc.GetConversation(ctx, conv.ID)
	if err != nil || len(snap3.SelectedPath) != 2 || snap3.SelectedPath[0].ID == q1ID || snap3.SelectedPath[0].Parts[0].Content != "Q2" {
		t.Fatalf("expected Q2 -> A3 selected, got %+v (err=%v)", snap3.SelectedPath, err)
	}
	if lastReq := fixture.LastRequest(); lastReq == nil || len(lastReq.Messages) != 1 || lastReq.Messages[0].Content != "Q2" {
		t.Fatalf("expected edited request to contain only Q2, got %+v", lastReq)
	}
}
