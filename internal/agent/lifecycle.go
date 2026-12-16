package agent

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

type runSubscription struct {
	events chan storage.RunEvent
	cancel context.CancelFunc
}

func (s *runSubscription) Events() <-chan storage.RunEvent { return s.events }
func (s *runSubscription) Close()                          { s.cancel() }

func (m *Manager) WatchRun(subCtx context.Context, runID string, afterSeq int64) (Subscription, error) {
	run, err := m.store.Runs().Get(subCtx, runID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, apperr.New(apperr.CodeStorageUnavailable, "run.not_found")
		}
		return nil, err
	}

	// Register live subscriber BEFORE reading committed events so no gap can occur.
	liveCh := make(chan storage.RunEvent, 32)
	m.mu.Lock()
	ar := m.active[runID]
	attached := ar != nil && ar.addSub(liveCh)
	m.mu.Unlock()

	committed, err := m.store.Runs().ListEventsAfter(subCtx, runID, afterSeq)
	if err != nil {
		if attached && ar != nil {
			ar.removeSub(liveCh)
		}
		return nil, err
	}

	ctx, cancel := context.WithCancel(subCtx)
	out := make(chan storage.RunEvent, 32)

	go func() {
		defer close(out)
		defer func() {
			if attached && ar != nil {
				ar.removeSub(liveCh)
			}
		}()

		lastSeq := afterSeq
		for _, ev := range committed {
			if ev.Seq <= lastSeq {
				continue
			}
			select {
			case out <- ev:
				lastSeq = ev.Seq
			case <-ctx.Done():
				return
			}
			if isTerminalEvent(ev.Kind) {
				return
			}
		}

		if run.Status.IsTerminal() || !attached {
			return
		}

		for {
			select {
			case <-ctx.Done():
				return
			case ev, ok := <-liveCh:
				if !ok {
					return
				}
				if ev.Seq <= lastSeq {
					continue
				}
				select {
				case out <- ev:
					lastSeq = ev.Seq
				case <-ctx.Done():
					return
				}
				if isTerminalEvent(ev.Kind) {
					return
				}
			}
		}
	}()

	return &runSubscription{events: out, cancel: cancel}, nil
}

func isTerminalEvent(kind storage.RunEventKind) bool {
	switch kind {
	case storage.EventRunCompleted, storage.EventRunFailed, storage.EventRunCancelled, storage.EventRunInterrupted:
		return true
	default:
		return false
	}
}

func (m *Manager) CancelRun(ctx context.Context, runID string) (storage.RunStatus, error) {
	run, err := m.store.Runs().Get(ctx, runID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return "", apperr.New(apperr.CodeStorageUnavailable, "run.not_found")
		}
		return "", err
	}
	if run.Status.IsTerminal() {
		return run.Status, nil
	}

	m.mu.Lock()
	ar := m.active[runID]
	m.mu.Unlock()
	if ar != nil {
		settling := ar.requestCancel()
		if settling == nil {
			return storage.RunStatusCancelled, nil
		}
		select {
		case <-settling:
			current, err := m.store.Runs().Get(ctx, runID)
			return current.Status, err
		case <-ctx.Done():
			return "", ctx.Err()
		}
	}

	// If queued without an active worker, transition directly to cancelled.
	if CanTransition(run.Status, storage.RunStatusCancelled) {
		code := string(apperr.CodeRunCancelled)
		_ = m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
			if err := tx.Runs().UpdateStatus(ctx, runID, run.Status, storage.RunStatusCancelled, &code); err != nil {
				return err
			}
			payload, _ := json.Marshal(map[string]any{"status": storage.RunStatusCancelled})
			return tx.Runs().AppendEvent(ctx, storage.RunEvent{
				RunID:     runID,
				Seq:       run.LastSeq + 1,
				Kind:      storage.EventRunCancelled,
				Payload:   payload,
				CreatedAt: time.Now().UTC(),
			})
		})
	}
	updated, err := m.store.Runs().Get(ctx, runID)
	if err != nil {
		return "", err
	}
	return updated.Status, nil
}

func (m *Manager) RecoverInterrupted(ctx context.Context) error {
	activeRuns, err := m.store.Runs().ListActive(ctx)
	if err != nil {
		return err
	}
	code := string(apperr.CodeRunInterrupted)
	for _, run := range activeRuns {
		if !CanTransition(run.Status, storage.RunStatusInterrupted) {
			continue
		}
		err := m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
			if err := tx.Tasks().Reconcile(ctx, run.ID); err != nil {
				return err
			}
			if err := tx.Runs().UpdateStatus(ctx, run.ID, run.Status, storage.RunStatusInterrupted, &code); err != nil {
				if errors.Is(err, sql.ErrNoRows) {
					return nil
				}
				return err
			}
			msgs, err := tx.Messages().ListByConversation(ctx, run.ConversationID)
			if err != nil {
				return err
			}
			for _, msg := range msgs {
				if msg.ProducingRunID != nil && *msg.ProducingRunID == run.ID && msg.CompletionState == storage.CompletionPending {
					if err := tx.Messages().UpdateCompletionState(ctx, msg.ID, storage.CompletionInterrupted); err != nil {
						return err
					}
				}
			}
			payload, _ := json.Marshal(map[string]any{"status": storage.RunStatusInterrupted})
			return tx.Runs().AppendEvent(ctx, storage.RunEvent{
				RunID:     run.ID,
				Seq:       run.LastSeq + 1,
				Kind:      storage.EventRunInterrupted,
				Payload:   payload,
				CreatedAt: time.Now().UTC(),
			})
		})
		if err != nil {
			return err
		}
	}
	return nil
}
