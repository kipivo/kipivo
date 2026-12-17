package agent

import (
	"context"
	"encoding/json"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

type runEvent struct {
	kind storage.RunEventKind
	data map[string]any
}

// The run owner is the only writer during execution. Commit materialized state,
// events and the cursor together. An ambiguous commit stops execution just like
// a rollback. Settlement reconciles the durable tail without replaying work.
func (m *Manager) commitRunEvents(ctx context.Context, ar *activeRun, s *runExecutionState, write func(storage.Tx) error, events ...runEvent) error {
	saved := make([]storage.RunEvent, len(events))
	for i, event := range events {
		payload, err := json.Marshal(event.data)
		if err != nil {
			return &apperr.Error{Code: apperr.CodeStorageUnavailable, DisplayKey: "run.event_encoding_failed", Cause: err}
		}
		saved[i] = storage.RunEvent{
			RunID: ar.team.run.ID, Seq: s.seq + int64(i) + 1, Kind: event.kind,
			Payload: payload, CreatedAt: time.Now().UTC(),
		}
	}
	err := m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		if write != nil {
			if err := write(tx); err != nil {
				return err
			}
		}
		for _, event := range saved {
			if err := tx.Runs().AppendEvent(ctx, event); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return &apperr.Error{Code: apperr.CodeStorageUnavailable, DisplayKey: "run.commit_failed", Cause: err}
	}
	s.seq += int64(len(saved))
	for _, event := range saved {
		m.emitEvent(ar, event)
	}
	return nil
}

func (m *Manager) appendRunEvent(ctx context.Context, ar *activeRun, s *runExecutionState, kind storage.RunEventKind, data map[string]any) error {
	return m.commitRunEvents(ctx, ar, s, nil, runEvent{kind, data})
}

// A reader must never see a waiting run without its approval requests.
func (m *Manager) transitionRun(ctx context.Context, ar *activeRun, s *runExecutionState, to storage.RunStatus, events ...runEvent) error {
	if !CanTransition(s.currentStatus, to) {
		return apperr.New(apperr.CodeToolDenied, "run.invalid_transition")
	}
	if err := m.commitRunEvents(ctx, ar, s, func(tx storage.Tx) error {
		return tx.Runs().UpdateStatus(ctx, ar.team.run.ID, s.currentStatus, to, nil)
	}, events...); err != nil {
		return err
	}
	s.currentStatus = to
	return nil
}
