package scheduler

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"kipivo.local/desktop/internal/agent"
	"kipivo.local/desktop/internal/apperr"
	"kipivo.local/desktop/internal/chat"
	"kipivo.local/desktop/internal/storage"
)

const defaultMissedWindow = 2 * time.Minute

// Service manages in-process recurring schedules on the shared agent.RunManager.
type Service struct {
	store        storage.Store
	chats        chat.Service
	runs         agent.RunManager
	missedWindow time.Duration

	mu       sync.Mutex
	cancel   context.CancelFunc
	stopping bool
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
	if s.cancel != nil {
		s.mu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(parent)
	s.cancel = cancel
	s.wg.Add(1)
	s.mu.Unlock()

	go func() {
		defer s.wg.Done()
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

// Stop halts the background ticker, stops accepting new ticks, and waits for in-flight occurrence watchers.
func (s *Service) Stop() {
	s.mu.Lock()
	s.stopping = true
	cancel := s.cancel
	s.cancel = nil
	s.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	s.wg.Wait()
}

// Wait blocks until all occurrence watchers launched by Tick have settled.
func (s *Service) Wait() {
	s.wg.Wait()
}

// Tick evaluates all enabled due schedules at now, enforcing at-most-once occurrence deduplication.
func (s *Service) Tick(ctx context.Context, now time.Time) error {
	s.mu.Lock()
	stopping := s.stopping
	s.mu.Unlock()
	if stopping || ctx.Err() != nil {
		return nil
	}
	now = now.UTC()
	due, err := s.store.Schedules().ListDue(ctx, now)
	if err != nil {
		return err
	}
	for _, sched := range due {
		if err := s.processDue(ctx, sched, now); err != nil {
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
		_, _ = s.store.Schedules().CreateOccurrence(ctx, storage.ScheduleOccurrence{
			ID:           occID,
			ScheduleID:   sched.ID,
			ScheduledFor: scheduledFor,
			Status:       storage.OccurrenceSkipped,
			Reason:       "missed_window_skipped",
			CreatedAt:    now,
			UpdatedAt:    now,
		})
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
	if err != nil || !created {
		// Duplicate tick or already claimed across restart -> advance next_run_at and do not re-run.
		_ = s.store.Schedules().UpdateRunTimes(ctx, sched.ID, nextAfter, nil, nil)
		return err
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
		return s.store.Schedules().UpdateRunTimes(ctx, sched.ID, nextAfter, &now, nil)
	}

	clientReqID := "sched:" + sched.ID + ":" + scheduledFor.Format(time.RFC3339)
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
		_ = s.store.Schedules().UpdateOccurrence(ctx, occID, storage.OccurrenceFailed, nil, &code, err.Error())
		return s.store.Schedules().UpdateRunTimes(ctx, sched.ID, nextAfter, &now, &conv.ID)
	}

	_ = s.store.Schedules().UpdateOccurrence(ctx, occID, storage.OccurrenceRunning, &runID, nil, "")
	_ = s.store.Schedules().UpdateRunTimes(ctx, sched.ID, nextAfter, &now, &conv.ID)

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
		_ = s.store.Schedules().UpdateOccurrence(bg, occID, status, &runID, run.ErrorCode, reason)
	}()

	return nil
}
