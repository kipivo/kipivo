package scheduler

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"sync"
	"time"
	_ "time/tzdata" // Minimal Linux installs may not have a zoneinfo database.

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/storage"
)

const defaultMissedWindow = 2 * time.Minute

// Service manages in-process recurring schedules on the shared agent.RunManager.
type Service struct {
	store        storage.Store
	chats        chat.Service
	runs         agent.RunManager
	missedWindow time.Duration
	OnResult     func(string)
	OnChanged    func(string)
	wake         chan struct{}
	now          func() time.Time
	reviewMu     sync.Mutex
	reviews      map[string]pendingReview

	mu       sync.Mutex
	cancel   context.CancelFunc
	stopping bool
	ticks    sync.WaitGroup
	wg       sync.WaitGroup
}

// NewService creates a Scheduler backed by the local store and shared RunManager.
func NewService(store storage.Store, chats chat.Service, runs agent.RunManager) *Service {
	return &Service{
		store:        store,
		chats:        chats,
		runs:         runs,
		missedWindow: defaultMissedWindow,
		wake:         make(chan struct{}, 1),
		now:          time.Now,
		reviews:      make(map[string]pendingReview),
	}
}

// Start launches the in-process ticker loop while the desktop application is running.
func (s *Service) Start(parent context.Context) {
	s.mu.Lock()
	if s.stopping || s.cancel != nil {
		s.mu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(parent)
	s.cancel = cancel
	s.ticks.Add(1)
	s.mu.Unlock()

	go func() {
		defer s.ticks.Done()
		timer := time.NewTimer(0)
		defer timer.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-s.wake:
			case <-timer.C:
			}
			if ctx.Err() != nil {
				return
			}
			// A lost hint or wall-clock jump is reconciled within 15 seconds.
			delay := 15 * time.Second
			if err := s.Tick(ctx, time.Now().UTC()); err == nil {
				if due, err := s.store.Schedules().NextDue(ctx); err == nil && !due.IsZero() {
					// Yield after a full batch and avoid a hot loop on failed writes.
					delay = min(delay, max(100*time.Millisecond, time.Until(due)))
				}
			}
			timer.Reset(delay)
		}
	}()
}

// Wake coalesces committed timing changes. The channel is never closed.
func (s *Service) Wake() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}
func (s *Service) changed(id string) {
	s.Wake()
	if s.OnChanged != nil {
		s.OnChanged(id)
	}
}

// Stop waits for producers only. Observers may be waiting for a run to be cancelled.
func (s *Service) Stop() {
	s.mu.Lock()
	s.stopping = true
	cancel := s.cancel
	s.cancel = nil
	s.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	s.ticks.Wait()
}

// Shutdown stops dispatch before cancelling the shared runs, then drains final writes.
func (s *Service) Shutdown(ctx context.Context) error {
	s.Stop()
	if err := s.runs.Shutdown(ctx); err != nil {
		return err
	}
	s.Wait()
	return nil
}

// Wait blocks until all occurrence watchers launched by Tick have settled.
func (s *Service) Wait() {
	s.wg.Wait()
}

// Tick evaluates all enabled due schedules at now, enforcing at-most-once occurrence deduplication.
func (s *Service) Tick(ctx context.Context, now time.Time) error {
	s.mu.Lock()
	if s.stopping || ctx.Err() != nil {
		s.mu.Unlock()
		return nil
	}
	s.ticks.Add(1)
	s.mu.Unlock()
	defer s.ticks.Done()
	now = now.UTC()
	due, err := s.store.Schedules().ListDue(ctx, now)
	if err != nil {
		return err
	}
	for _, sched := range due {
		if ctx.Err() != nil {
			break
		}
		// Finish recording an admitted occurrence even if Stop cancels the ticker.
		// Stop waits for this handoff before cancelling the run itself.
		if err := s.processDue(context.WithoutCancel(ctx), sched, now); err != nil {
			continue
		}
	}
	return nil
}

func (s *Service) dispatchLegacy(ctx context.Context, sched storage.Schedule, occID, clientReqID string, automatic bool) error {
	// Ensure a target conversation exists under the schedule's Bot.
	var conv storage.Conversation
	var err error
	if sched.ConversationID != nil && strings.TrimSpace(*sched.ConversationID) != "" {
		conv, err = s.store.Conversations().Get(ctx, *sched.ConversationID)
		if errors.Is(err, sql.ErrNoRows) {
			conv, err = s.chats.CreateConversation(ctx, chat.CreateInput{
				BotID: sched.BotID,
				Title: sched.Name,
			})
		}
	} else {
		conv, err = s.chats.CreateConversation(ctx, chat.CreateInput{
			BotID: sched.BotID,
			Title: sched.Name,
		})
	}
	if err != nil {
		code := apperr.CodeStorageUnavailable
		return s.failStart(ctx, occID, code, "conversation_prepare_failed")
	}

	if conv.BotID != sched.BotID {
		return s.failStart(ctx, occID, apperr.CodeStorageUnavailable, "invalid_owner")
	}
	if automatic && (sched.ConversationID == nil || *sched.ConversationID != conv.ID) {
		if err := s.store.Schedules().LinkConversation(ctx, sched.ID, conv.ID); err != nil {
			return s.failStart(ctx, occID, apperr.CodeStorageUnavailable, "conversation_prepare_failed")
		}
	}
	runID, err := s.runs.StartRun(ctx, agent.StartRunInput{
		ClientRequestID:  clientReqID,
		ConversationID:   conv.ID,
		ExpectedRevision: conv.SelectionRevision,
		Intent:           agent.IntentSend,
		Content:          sched.Prompt,
		ProviderID:       sched.ProviderID,
		ModelID:          sched.ModelID,
		Trigger:          storage.TriggerScheduled,
	})
	if err != nil {
		code := apperr.CodeStorageUnavailable
		var ae *apperr.Error
		if errors.As(err, &ae) && ae.Code != "" {
			code = ae.Code
		}
		return s.failStart(ctx, occID, code, "start_failed")
	}
	if err := s.store.Schedules().UpdateOccurrence(ctx, occID, storage.OccurrenceRunning, &runID, nil, ""); err != nil {
		return err
	}
	return s.watch(occID, runID)
}

func (s *Service) failStart(ctx context.Context, id string, code apperr.Code, reason string) error {
	if err := s.store.Schedules().UpdateOccurrence(ctx, id, storage.OccurrenceFailed, nil, &code, reason); err != nil {
		return err
	}
	s.notify(id)
	return nil
}

func (s *Service) watch(occID, runID string) error {
	if s.OnChanged != nil {
		s.OnChanged(occID)
	}
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		bg := context.Background()
		// A failed subscription or a broken replay can precede a perfectly
		// valid terminal commit. Reattach to that same run only. Persistent
		// storage failures leave the durable link for startup recovery.
		var cursor int64
		for _, delay := range []time.Duration{0, 50 * time.Millisecond, 250 * time.Millisecond} {
			if delay > 0 {
				time.Sleep(delay)
			}
			if sub, err := s.runs.WatchRun(bg, runID, cursor); err == nil {
				for event := range sub.Events() {
					cursor = event.Seq
				}
				sub.Close()
			}
			run, err := s.store.Runs().Get(bg, runID)
			if err == nil && run.Status.IsTerminal() && s.settle(bg, occID, run) == nil {
				s.notify(occID)
				return
			}
		}
	}()
	return nil
}

func (s *Service) settle(ctx context.Context, id string, run storage.Run) error {
	status, reason := storage.OccurrenceFailed, "run_failed"
	switch run.Status {
	case storage.RunStatusCompleted:
		status, reason = storage.OccurrenceCompleted, ""
	case storage.RunStatusBlocked:
		status, reason = storage.OccurrenceBlocked, "missing_scheduled_grant"
	case storage.RunStatusCancelled:
		status, reason = storage.OccurrenceCancelled, "run_cancelled"
	case storage.RunStatusInterrupted:
		reason = "interrupted_on_restart"
	}
	if run.ErrorCode != nil {
		switch *run.ErrorCode {
		case apperr.CodeEvidenceUnavailable:
			reason = "missing_evidence"
		case apperr.CodeSearchBlocked:
			reason = "search_blocked"
		case apperr.CodeSearchUnavailable:
			reason = "search_unavailable"
		case apperr.CodeContextOverflow:
			reason = "context_overflow"
		}
	}
	return s.store.Schedules().UpdateOccurrence(ctx, id, status, &run.ID, run.ErrorCode, reason)
}

// RecoverInterruptedOccurrences follows committed links only. Never submit a
// provider request or replay a notification during startup reconciliation.
func (s *Service) RecoverInterruptedOccurrences(ctx context.Context) error {
	var cursor string
	for {
		batch, err := s.store.Schedules().OpenOccurrences(ctx, cursor)
		if err != nil {
			return err
		}
		if len(batch) == 0 {
			return nil
		}
		for _, occ := range batch {
			if err := s.recoverOne(ctx, occ); err != nil {
				return err
			}
			cursor = occ.ID
		}
	}
}
func (s *Service) recoverOne(ctx context.Context, occ storage.ScheduleOccurrence) error {
	repo := s.store.Schedules()
	sched, err := repo.Definition(ctx, occ.ScheduleID, occ.Revision)
	if err != nil {
		return err
	}
	code := apperr.CodeRunInterrupted
	if occ.RunID == nil {
		// Legacy builds could die between StartRun and linking its result.
		if sched.Action == storage.ActionLegacy {
			key := "retry:" + occ.ID
			if occ.Kind == "auto" {
				key = legacyKey(sched.ID, occ.ScheduledFor)
			}
			run, err := s.store.Runs().FindByClientRequest(ctx, key)
			if err != nil {
				return err
			}
			if run == nil && occ.Kind == "auto" {
				run, err = s.store.Runs().FindByClientRequest(ctx, "retry:"+occ.ID)
				if err != nil {
					return err
				}
			}
			if run != nil && run.Trigger == storage.TriggerScheduled && run.BotID == sched.BotID {
				occ.RunID = &run.ID
			}
		}
		if occ.RunID == nil {
			reason := "interrupted_before_run_start"
			if sched.Action == storage.ActionPrompt && occ.Status == storage.OccurrencePending {
				reason = "not_admitted"
			}
			return repo.UpdateOccurrence(ctx, occ.ID, storage.OccurrenceFailed, nil, &code, reason)
		}
	}
	run, err := s.store.Runs().Get(ctx, *occ.RunID)
	if errors.Is(err, sql.ErrNoRows) || err == nil && (run.Trigger != storage.TriggerScheduled || run.BotID != sched.BotID) {
		return repo.UpdateOccurrence(ctx, occ.ID, storage.OccurrenceFailed, occ.RunID, &code, "interrupted_run_missing")
	}
	if err != nil {
		return err
	}
	if !run.Status.IsTerminal() {
		return nil
	}
	return s.settle(ctx, occ.ID, run)
}

// CancelOccurrenceRun cancels an active run associated with a scheduled occurrence.
func (s *Service) CancelOccurrenceRun(ctx context.Context, occurrenceID, runID string) error {
	if strings.TrimSpace(runID) == "" {
		return apperr.New(apperr.CodeStorageUnavailable, "run.not_found")
	}
	ok, err := s.store.Schedules().IsRunningOccurrence(ctx, occurrenceID, runID)
	if err != nil {
		return err
	}
	if !ok {
		return apperr.New(apperr.CodeStaleSelection, "schedule.occurrence_not_running")
	}
	// The observer owns the terminal state, including a completion racing this request.
	_, err = s.runs.CancelRun(ctx, runID)
	return err
}

func (s *Service) notify(id string) {
	if s.OnResult != nil {
		s.OnResult(id)
	}
}

func (s *Service) Retry(ctx context.Context, scheduleID, originalID string) error {
	if originalID == "" {
		return apperr.New(apperr.CodeStaleSelection, "schedule.retry_busy")
	}
	return s.manual(ctx, scheduleID, originalID)
}
func (s *Service) RunNow(ctx context.Context, scheduleID string) error {
	return s.manual(ctx, scheduleID, "")
}
func (s *Service) manual(ctx context.Context, scheduleID, originalID string) error {
	s.mu.Lock()
	if s.stopping {
		s.mu.Unlock()
		return context.Canceled
	}
	s.ticks.Add(1)
	s.mu.Unlock()
	defer s.ticks.Done()
	now := time.Now().UTC()
	id := "occ_" + uuid.NewString()
	var sched storage.Schedule
	err := s.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		var err error
		sched, err = tx.Schedules().Get(ctx, scheduleID)
		if err != nil {
			return err
		}
		if !sched.Enabled || sched.Action != storage.ActionLegacy {
			return apperr.New(apperr.CodeStaleSelection, "schedule.paused")
		}
		kind := "manual"
		if originalID != "" {
			kind = "retry"
		}
		created, err := tx.Schedules().CreateOccurrence(ctx, storage.ScheduleOccurrence{ID: id, Revision: sched.Revision, Kind: kind, ScheduleID: scheduleID, ScheduledFor: now, Status: storage.OccurrencePending})
		if err != nil {
			return err
		}
		if !created {
			return apperr.New(apperr.CodeStaleSelection, "schedule.retry_busy")
		}
		if originalID == "" {
			return nil
		}
		return tx.Schedules().LinkRetry(ctx, scheduleID, originalID, id)
	})
	if err != nil {
		return err
	}
	return s.dispatchLegacy(ctx, sched, id, "retry:"+id, false)
}
