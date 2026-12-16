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

	// The worker can register and start between the lookup and this CAS.
	// If the queue entry has advanced, deliver the stop to its new owner.
	err = m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		return settleDetachedRun(ctx, tx, run, true)
	})
	if err == nil {
		return storage.RunStatusCancelled, nil
	}
	current, readErr := m.store.Runs().Get(ctx, runID)
	if readErr != nil {
		return "", readErr
	}
	if current.Status.IsTerminal() {
		return current.Status, nil
	}
	if run.Status == storage.RunStatusQueued && current.Status != run.Status {
		// A run can leave the queue only once.
		return m.CancelRun(ctx, runID)
	}
	return current.Status, err
}

func (m *Manager) RecoverInterrupted(ctx context.Context) error {
	m.mu.Lock()
	if m.recovering || m.shuttingDown || m.admissions != 0 || len(m.active) != 0 {
		m.mu.Unlock()
		return apperr.New(apperr.CodeRunBusy, "chat.run_busy")
	}
	m.recovering = true
	m.wg.Add(1)
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		m.recovering = false
		m.mu.Unlock()
		m.wg.Done()
	}()

	activeRuns, err := m.store.Runs().ListActive(ctx)
	if err != nil {
		return err
	}
	for _, run := range activeRuns {
		if err := m.settleAbandoned(ctx, run.ID, false); err != nil {
			return err
		}
	}
	return nil
}

// Re-read the status and sequence in the same transaction as the terminal
// event. A previous write may have committed without returning successfully.
func (m *Manager) settleAbandoned(ctx context.Context, id string, cancelled bool) error {
	return m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		run, err := tx.Runs().Get(ctx, id)
		if err != nil || run.Status.IsTerminal() {
			return err
		}
		return settleDetachedRun(ctx, tx, run, cancelled)
	})
}

func settleDetachedRun(ctx context.Context, tx storage.Tx, run storage.Run, cancelled bool) error {
	id := run.ID
	status, code := storage.RunStatusInterrupted, string(apperr.CodeRunInterrupted)
	kind, completion := storage.EventRunInterrupted, storage.CompletionInterrupted
	if cancelled {
		status, code = storage.RunStatusCancelled, string(apperr.CodeRunCancelled)
		kind, completion = storage.EventRunCancelled, storage.CompletionCancelled
	}
	if !CanTransition(run.Status, status) {
		return sql.ErrNoRows
	}
	if err := tx.Runs().UpdateStatus(ctx, id, run.Status, status, &code); err != nil {
		return err
	}
	if run.Status != storage.RunStatusQueued {
		if err := tx.Tasks().Reconcile(ctx, id); err != nil {
			return err
		}
		msgs, err := tx.Messages().ListByConversation(ctx, run.ConversationID)
		if err != nil {
			return err
		}
		for _, msg := range msgs {
			if msg.ProducingRunID != nil && *msg.ProducingRunID == id && msg.CompletionState == storage.CompletionPending {
				if err := tx.Messages().UpdateCompletionState(ctx, msg.ID, completion); err != nil {
					return err
				}
			}
		}
	}
	payload, _ := json.Marshal(map[string]any{"status": status, "errorCode": code})
	return tx.Runs().AppendEvent(ctx, storage.RunEvent{
		RunID: id, Seq: run.LastSeq + 1, Kind: kind, Payload: payload, CreatedAt: time.Now().UTC(),
	})
}
