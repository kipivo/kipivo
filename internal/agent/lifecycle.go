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

// A committed receipt can be observed before its worker is registered.
// Wait for admission to finish without blocking the initial history read.
// A worker that finishes before we attach is covered by the next drain.
func (m *Manager) followRun(runID string, wake chan struct{}) (*activeRun, <-chan struct{}) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if ar := m.active[runID]; ar != nil {
		if ar.addSub(wake) {
			return ar, nil
		}
		return nil, nil
	}
	if m.admissions == 0 {
		return nil, nil
	}
	if m.admissionChanged == nil {
		m.admissionChanged = make(chan struct{})
	}
	return nil, m.admissionChanged
}

func (m *Manager) WatchRun(subCtx context.Context, runID string, afterSeq int64) (Subscription, error) {
	run, err := m.store.Runs().Get(subCtx, runID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, apperr.New(apperr.CodeStorageUnavailable, "run.not_found")
		}
		return nil, err
	}

	// Coalesce hints, never committed events. Subscribe first so a commit
	// racing any read either appears in that read or leaves a pending wake.
	liveCh := make(chan struct{}, 1)
	var ar *activeRun
	var pending <-chan struct{}
	if !run.Status.IsTerminal() {
		ar, pending = m.followRun(runID, liveCh)
	}

	committed, err := m.store.Runs().ReplayChunk(subCtx, runID, afterSeq)
	if err != nil {
		if ar != nil {
			ar.removeSub(liveCh)
		}
		return nil, err
	}
	ctx, cancel := context.WithCancel(subCtx)
	out := make(chan storage.RunEvent, 1)
	go func() {
		defer close(out)
		defer cancel()
		defer func() {
			if ar != nil {
				ar.removeSub(liveCh)
			}
		}()
		lastSeq := afterSeq
		closed := ar == nil && pending == nil
		for {
			for _, ev := range committed {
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
			if len(committed) == 0 {
				if closed {
					return
				}
				select {
				case <-ctx.Done():
					return
				case <-pending:
					ar, pending = m.followRun(runID, liveCh)
					closed = ar == nil && pending == nil
				case _, ok := <-liveCh:
					closed = !ok
				}
			}
			// Drain again even on close. The last batch may have committed while
			// this reader was stalled, after the previous wake was coalesced.
			var readErr error
			committed, readErr = m.store.Runs().ReplayChunk(ctx, runID, lastSeq)
			if readErr != nil {
				return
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
