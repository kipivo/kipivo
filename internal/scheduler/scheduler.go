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
		ticker := time.NewTicker(15 * time.Second)
		defer ticker.Stop()
		_ = s.Tick(ctx, time.Now().UTC())
		for {
			select {
			case <-ctx.Done():
				return
			case now := <-ticker.C:
				_ = s.Tick(ctx, now.UTC())
			}
		}
	}()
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

func (s *Service) processDue(ctx context.Context, sched storage.Schedule, now time.Time) error {
	cron, err := ParseCron(sched.CronExpr)
	if err != nil {
		return err
	}
	loc, err := time.LoadLocation(sched.Timezone)
	if err != nil {
		loc = time.UTC
	}
	nextAfter, err := cron.NextAfter(now, loc)
	if err != nil {
		return err
	}

	scheduledFor := sched.NextRunAt.UTC()
	occID := "occ_" + uuid.NewString()

	// Missed-run policy: when waking past missedWindow and policy is skip, record skipped without running.
	if now.Sub(scheduledFor) > s.missedWindow && sched.MissedPolicy == storage.MissedSkip {
		_, claimErr := s.store.Schedules().CreateOccurrence(ctx, storage.ScheduleOccurrence{
			ID:           occID,
			ScheduleID:   sched.ID,
			ScheduledFor: scheduledFor,
			Status:       storage.OccurrenceSkipped,
			Reason:       "missed_window_skipped",
			CreatedAt:    now,
			UpdatedAt:    now,
		})
		if claimErr != nil {
			return claimErr
		}
		return s.store.Schedules().UpdateRunTimes(ctx, sched.ID, nextAfter, nil, nil)
	}

	// Atomically claim the unique (schedule_id, scheduled_for) occurrence slot.
	created, err := s.store.Schedules().CreateOccurrence(ctx, storage.ScheduleOccurrence{
		ID:           occID,
		ScheduleID:   sched.ID,
		ScheduledFor: scheduledFor,
		Status:       storage.OccurrencePending,
		CreatedAt:    now,
		UpdatedAt:    now,
	})
	if err != nil {
		// Preserve next_run_at on a failed storage claim so the due occurrence is retried (0.1.5 G7).
		return err
	}
	if !created {
		// Confirmed duplicate occurrence across tick/restart -> advance next_run_at without re-running.
		_ = s.store.Schedules().UpdateRunTimes(ctx, sched.ID, nextAfter, nil, nil)
		return nil
	}

	return s.dispatch(ctx, sched, occID, "sched:"+sched.ID+":"+scheduledFor.Format(time.RFC3339), now, nextAfter)
}

func (s *Service) dispatch(ctx context.Context, sched storage.Schedule, occID, clientReqID string, now, nextAfter time.Time) error {
	var err error
	advance := func(convID *string) error {
		if nextAfter.IsZero() {
			return nil
		}
		return s.store.Schedules().UpdateRunTimes(ctx, sched.ID, nextAfter, &now, convID)
	}
	// Ensure a target conversation exists under the schedule's Bot.
	var conv storage.Conversation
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
		_ = s.store.Schedules().UpdateOccurrence(ctx, occID, storage.OccurrenceFailed, nil, &code, "conversation_prepare_failed")
		s.notify(occID)
		return advance(nil)
	}

	if conv.BotID != sched.BotID {
		return apperr.New(apperr.CodeStorageUnavailable, "schedule.invalid_owner")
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
		_ = s.store.Schedules().UpdateOccurrence(ctx, occID, storage.OccurrenceFailed, nil, &code, "start_failed")
		s.notify(occID)
		return advance(&conv.ID)
	}

	_ = s.store.Schedules().UpdateOccurrence(ctx, occID, storage.OccurrenceRunning, &runID, nil, "")
	_ = advance(&conv.ID)

	// Watch the run to record its terminal occurrence outcome (completed / blocked / failed / cancelled).
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		bg := context.Background()
		sub, err := s.runs.WatchRun(bg, runID, 0)
		if err != nil {
			return
		}
		defer sub.Close()
		for range sub.Events() {
			// Drain until terminal event closes the channel.
		}
		run, err := s.store.Runs().Get(bg, runID)
		if err != nil {
			return
		}
		var (
			status storage.OccurrenceStatus
			reason string
		)
		switch run.Status {
		case storage.RunStatusCompleted:
			status = storage.OccurrenceCompleted
		case storage.RunStatusBlocked:
			status = storage.OccurrenceBlocked
			reason = "missing_scheduled_grant"
		case storage.RunStatusCancelled:
			status = storage.OccurrenceCancelled
			reason = "run_cancelled"
		default:
			status = storage.OccurrenceFailed
			reason = "run_failed"
		}
		if err := s.store.Schedules().UpdateOccurrence(bg, occID, status, &runID, run.ErrorCode, reason); err == nil {
			s.notify(occID)
		}
	}()

	return nil
}

// RecoverInterruptedOccurrences reconciles any occurrence left in pending/running across
// a crash or restart to its run's final status without replaying uncertain external effects.
func (s *Service) RecoverInterruptedOccurrences(ctx context.Context) error {
	schedules, err := s.store.Schedules().List(ctx)
	if err != nil {
		return err
	}
	for _, sched := range schedules {
		occs, err := s.store.Schedules().ListOccurrences(ctx, sched.ID, 50)
		if err != nil {
			continue
		}
		for _, occ := range occs {
			if occ.Status != storage.OccurrenceRunning && occ.Status != storage.OccurrencePending {
				continue
			}
			if occ.RunID == nil || *occ.RunID == "" {
				code := apperr.CodeRunInterrupted
				_ = s.store.Schedules().UpdateOccurrence(ctx, occ.ID, storage.OccurrenceFailed, nil, &code, "interrupted_before_run_start")
				continue
			}
			run, err := s.store.Runs().Get(ctx, *occ.RunID)
			if err != nil {
				code := apperr.CodeRunInterrupted
				_ = s.store.Schedules().UpdateOccurrence(ctx, occ.ID, storage.OccurrenceFailed, occ.RunID, &code, "interrupted_run_missing")
				continue
			}
			if !run.Status.IsTerminal() {
				continue
			}
			var (
				status storage.OccurrenceStatus
				reason string
			)
			switch run.Status {
			case storage.RunStatusCompleted:
				status = storage.OccurrenceCompleted
			case storage.RunStatusBlocked:
				status = storage.OccurrenceBlocked
				reason = "missing_scheduled_grant"
			case storage.RunStatusCancelled:
				status = storage.OccurrenceCancelled
				reason = "run_cancelled"
			case storage.RunStatusInterrupted:
				status = storage.OccurrenceFailed
				reason = "interrupted_on_restart"
			default:
				status = storage.OccurrenceFailed
				reason = "run_failed"
			}
			_ = s.store.Schedules().UpdateOccurrence(ctx, occ.ID, status, occ.RunID, run.ErrorCode, reason)
		}
	}
	return nil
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
		if !sched.Enabled {
			return apperr.New(apperr.CodeStaleSelection, "schedule.paused")
		}
		created, err := tx.Schedules().CreateOccurrence(ctx, storage.ScheduleOccurrence{ID: id, ScheduleID: scheduleID, ScheduledFor: now, Status: storage.OccurrencePending})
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
	return s.dispatch(ctx, sched, id, "retry:"+id, now, time.Time{})
}
