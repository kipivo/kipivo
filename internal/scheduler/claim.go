package scheduler

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

func legacyKey(id string, due time.Time) string {
	return "sched:" + id + ":" + due.UTC().Format(time.RFC3339)
}

func (s *Service) processDue(ctx context.Context, candidate storage.Schedule, now time.Time) error {
	// Calculate outside the connection's critical section. A racing edit,
	// pause or second tick invalidates this snapshot in the claim transaction.
	timer, ruleErr := compile(candidate)
	missingSearch := needsSearchReview(candidate)
	var progress progression
	if ruleErr == nil {
		progress, ruleErr = timer.advance(candidate, now)
	}
	var accepted bool
	var occ storage.ScheduleOccurrence
	var sched storage.Schedule
	err := s.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		repo := tx.Schedules()
		var err error
		sched, err = repo.Get(ctx, candidate.ID)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if !sched.Enabled || sched.Revision != candidate.Revision || sched.Slots != candidate.Slots || !sched.NextRunAt.Equal(candidate.NextRunAt) || sched.NextRunAt.After(now) {
			return nil
		}
		if ruleErr != nil {
			// Quarantine an invalid legacy rule without delaying other due rows.
			progress = progression{due: sched.NextRunAt, slots: sched.Slots + 1}
		}
		occ = storage.ScheduleOccurrence{ID: "occ_" + uuid.NewString(), Kind: "auto", ScheduleID: sched.ID, Revision: sched.Revision,
			ScheduledFor: progress.due, Coalesced: progress.slots - sched.Slots - 1, CreatedAt: now, UpdatedAt: now, Status: storage.OccurrencePending}
		state := storage.ScheduleActive
		if progress.next.IsZero() {
			state = storage.ScheduleConsumed
		}
		late := now.Sub(progress.due) > s.missedWindow
		var last *time.Time
		switch {
		case ruleErr != nil:
			state = storage.SchedulePaused
			occ.Status, occ.Reason = storage.OccurrenceFailed, "invalid_rule"
		case late && sched.MissedPolicy == storage.MissedSkip:
			occ.Status, occ.Reason = storage.OccurrenceSkipped, "missed_window_skipped"
		case missingSearch:
			occ.Status, occ.Reason = storage.OccurrenceBlocked, "search_required"
		case sched.Action == storage.ActionReminder || sched.Action == storage.ActionClock:
			occ.Status, occ.StartedAt, occ.Result = storage.OccurrenceCompleted, &now, sched.Prompt
			if sched.Action == storage.ActionClock {
				occ.Result = now.In(timer.loc).Format("2006-01-02 15:04:05 -07:00") + " · " + sched.Timezone
			}
			last = &now
		default:
			if sched.Action == storage.ActionPrompt {
				busy, err := repo.Busy(ctx, sched.ID)
				if err != nil {
					return err
				}
				if busy {
					occ.Status, occ.Reason = storage.OccurrenceSkipped, "overlap"
				}
			}
			if occ.Status == storage.OccurrencePending {
				last = &now
			}
		}
		if late && occ.Reason == "" {
			occ.Reason = "late"
		}
		accepted, err = repo.CreateOccurrence(ctx, occ)
		if err != nil {
			return err
		}
		// Only the automatic key can conflict. Repair a stale v21 cursor but
		// never relaunch the recorded operation or overwrite its last start.
		if !accepted {
			last = nil
		}
		return repo.Advance(ctx, sched, state, progress.next, progress.slots, last)
	})
	if err != nil || !accepted {
		return err
	}
	if occ.Status != storage.OccurrencePending {
		s.notify(occ.ID)
		return nil
	}
	if sched.Action == storage.ActionLegacy {
		return s.dispatchLegacy(ctx, sched, occ.ID, legacyKey(sched.ID, progress.due), true)
	}
	return s.dispatchReviewed(ctx, occ.ID)
}

// A reviewed action needs an owner capable of atomic occurrence admission.
type reviewedRunner interface {
	StartScheduled(context.Context, string) (string, error)
}

func (s *Service) dispatchReviewed(ctx context.Context, id string) error {
	owner, ok := s.runs.(reviewedRunner)
	if !ok {
		return s.failStart(ctx, id, apperr.CodeUnsupportedCapability, "not_admitted")
	}
	runID, err := owner.StartScheduled(ctx, id)
	if err == nil {
		return s.watch(id, runID)
	}
	// An ambiguous return is reconciled from the committed link. Pending
	// cancellation can win the race and must never be overwritten.
	occ, readErr := s.store.Schedules().Occurrence(ctx, id)
	if readErr != nil {
		return readErr
	}
	if occ.Status == storage.OccurrenceRunning && occ.RunID != nil {
		return s.watch(id, *occ.RunID)
	}
	if occ.Status != storage.OccurrencePending {
		return nil
	}
	code := apperr.CodeStorageUnavailable
	reason := ""
	var ae *apperr.Error
	if errors.As(err, &ae) {
		code = ae.Code
		switch ae.DisplayKey {
		case "schedule.tools_required":
			reason = "tools_required"
		case "schedule.model_required":
			reason = "model_required"
		}
	}
	if code == apperr.CodeToolDenied || code == apperr.CodeStaleSelection {
		reason = "scheduled_access_changed"
	}
	if reason != "" {
		if err := s.store.Schedules().UpdateOccurrence(ctx, id, storage.OccurrenceBlocked, nil, &code, reason); err != nil {
			return err
		}
		s.notify(id)
		return nil
	}
	return s.failStart(ctx, id, code, "not_admitted")
}
