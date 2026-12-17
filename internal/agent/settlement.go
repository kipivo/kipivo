package agent

import (
	"context"
	"encoding/json"
	"log/slog"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

func (s *runExecutionState) terminalOutcome(outcome provider.Outcome) (storage.RunStatus, storage.RunEventKind, apperr.Code) {
	if s.runBlocked {
		return storage.RunStatusBlocked, storage.EventRunFailed, apperr.CodeToolDenied
	}
	if outcome.Err == nil {
		return storage.RunStatusCompleted, storage.EventRunCompleted, ""
	}
	if outcome.Err.Code == apperr.CodeRunCancelled {
		return storage.RunStatusCancelled, storage.EventRunCancelled, apperr.CodeRunCancelled
	}
	return storage.RunStatusFailed, storage.EventRunFailed, errorCodeOr(outcome.Err, apperr.CodeProviderUnavailable)
}

// A stop accepted before settlement wins. Once the transaction starts, late
// callers wait for its durable result. Unblock them before invoking observers
// which may synchronously issue their own stop.
func (m *Manager) finishRun(ctx context.Context, ar *activeRun, s *runExecutionState, outcome provider.Outcome) {
	runID, assistantMsgID := ar.team.run.ID, s.assistantMsgID
	fromStatus, seq := s.currentStatus, s.seq+1
	toStatus, evKind, errCode := s.terminalOutcome(outcome)
	ar.mu.Lock()
	if ar.cancelRequested {
		toStatus, evKind, errCode = storage.RunStatusCancelled, storage.EventRunCancelled, apperr.CodeRunCancelled
	}
	settling := make(chan struct{})
	ar.settling = settling
	ar.mu.Unlock()
	var errCodePtr *string
	if errCode != "" {
		code := string(errCode)
		errCodePtr = &code
	}

	// The selected snapshot hides proposals until the run has committed.
	// Publish the in-memory handle before observers can see that transition.
	publish := s.proposal != nil && toStatus == storage.RunStatusCompleted
	if publish {
		m.rememberDraft(*s.proposal)
	}
	var committedEvent storage.RunEvent
	commit := func(ctx context.Context, tx storage.Tx) error {
		if !CanTransition(fromStatus, toStatus) {
			return apperr.New(apperr.CodeStorageUnavailable, "run.invalid_transition")
		}
		if err := tx.Runs().UpdateStatus(ctx, runID, fromStatus, toStatus, errCodePtr); err != nil {
			return err
		}
		if assistantMsgID != "" {
			var state storage.CompletionState
			switch toStatus {
			case storage.RunStatusCompleted:
				state = storage.CompletionComplete
			case storage.RunStatusCancelled:
				state = storage.CompletionCancelled
			default:
				state = storage.CompletionFailed
			}
			if err := tx.Messages().UpdateCompletionState(ctx, assistantMsgID, state); err != nil {
				return err
			}
		}
		fields := map[string]any{"status": toStatus, "messageId": assistantMsgID, "errorCode": errCode}
		if ar.work != nil && ar.work.task != nil {
			if err := finishTask(ctx, tx, ar.work, assistantMsgID, toStatus == storage.RunStatusCompleted, fields); err != nil {
				return err
			}
		}
		payload, err := json.Marshal(fields)
		if err != nil {
			return err
		}
		committedEvent = storage.RunEvent{
			RunID:     runID,
			Seq:       seq,
			Kind:      evKind,
			Payload:   payload,
			CreatedAt: time.Now().UTC(),
		}
		return tx.Runs().AppendEvent(ctx, committedEvent)
	}
	// Retry only the local transaction. The status check prevents a second
	// report or terminal event if a commit succeeded without a response.
	for range 2 {
		if err := m.store.WithinTx(ctx, commit); err == nil {
			close(settling)
			m.emitEvent(ar, committedEvent)
			return
		}
	}

	if publish {
		m.DismissSchedule(s.proposal.ConversationID, s.proposal.ID)
	}
	// A stale sequence or failed report write must not leave an ownerless
	// active run. Read back only the tail the worker hasn't published.
	if err := m.settleAbandoned(ctx, runID, toStatus == storage.RunStatusCancelled); err != nil {
		slog.Warn("Run settlement failed, startup recovery required")
	}
	close(settling)
	tail, err := m.store.Runs().ListEventsAfter(ctx, runID, s.seq)
	if err != nil {
		slog.Warn("Run settlement events could not be read")
		return
	}
	for _, event := range tail {
		m.emitEvent(ar, event)
	}
}
