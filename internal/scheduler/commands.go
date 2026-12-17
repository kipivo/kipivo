package scheduler

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

type ScheduleConfirm struct {
	Unknown   map[string]json.RawMessage `json:",embed"`
	ReviewID  string                     `json:"reviewId"`
	RequestID string                     `json:"requestId"`
}

type ScheduleTarget struct {
	Unknown    map[string]json.RawMessage `json:",embed"`
	ScheduleID string                     `json:"scheduleId"`
	Revision   int64                      `json:"revision"`
}

func canonicalUUID(id string) bool {
	v, err := uuid.Parse(id)
	return err == nil && v != uuid.Nil && v.String() == id
}

func (s *Service) Receipt(ctx context.Context, id string) (*storage.ScheduleReceipt, error) {
	if !canonicalUUID(id) {
		return nil, invalid("invalid_input")
	}
	r, err := s.store.Schedules().Receipt(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &r, nil
}

func (s *Service) Confirm(ctx context.Context, op string, in ScheduleConfirm) (storage.ScheduleReceipt, error) {
	var receipt storage.ScheduleReceipt
	if len(in.Unknown) != 0 || !canonicalUUID(in.RequestID) || !canonicalUUID(in.ReviewID) {
		return receipt, invalid("invalid_input")
	}
	s.mu.Lock()
	if s.stopping {
		s.mu.Unlock()
		return receipt, context.Canceled
	}
	s.ticks.Add(1)
	s.mu.Unlock()
	defer s.ticks.Done()
	digest := sha256.Sum256([]byte("schedule-v1\x00" + op + "\x00" + in.ReviewID))
	fingerprint := hex.EncodeToString(digest[:])
	committed := false
	var accepted *ScheduleSource
	err := s.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		repo := tx.Schedules()
		// A retry may arrive on a new mount or after the rule has fired.
		// The receipt wins over all mutable and in-memory checks.
		previous, err := repo.Receipt(ctx, in.RequestID)
		if err == nil {
			if previous.Fingerprint != fingerprint {
				return apperr.New(apperr.CodeRequestConflict, "schedule.request_conflict")
			}
			receipt = previous
			return nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		s.reviewMu.Lock()
		r, ok := s.reviews[in.ReviewID]
		s.reviewMu.Unlock()
		now := s.now().UTC()
		if !ok || !r.expires.After(now) {
			return invalid("review_expired")
		}
		if r.operation != op {
			return invalid("invalid_input")
		}
		sched := r.schedule
		if op != "create" {
			current, err := repo.Get(ctx, sched.ID)
			if err != nil {
				return err
			}
			if current.Revision != r.before.Revision || current.State != r.before.State || current.Slots != r.before.Slots || !current.NextRunAt.Equal(r.before.NextRunAt) {
				return stale()
			}
		}
		if r.proposalID != "" {
			accepted = &ScheduleSource{ConversationID: sched.OriginConversationID, SelectionRevision: r.sourceRevision, ProposalID: r.proposalID}
			if err := s.validateSource(ctx, tx, sched.BotID, *accepted); err != nil {
				return err
			}
			// Another review of this same turn may have committed before
			// its owner could discard the in-memory handle. The decision
			// is stale, so the client need not wait for a missing receipt.
			if _, err := repo.Get(ctx, sched.ID); err == nil {
				return stale()
			} else if !errors.Is(err, sql.ErrNoRows) {
				return err
			}
		} else if r.fromChat {
			text, err := tx.Conversations().Draft(ctx, sched.OriginConversationID)
			if err != nil {
				return err
			}
			if sha256.Sum256([]byte(text)) != r.draftHash {
				return stale()
			}
			if err := s.validateSource(ctx, tx, sched.BotID, ScheduleSource{ConversationID: sched.OriginConversationID, SelectionRevision: r.sourceRevision, Draft: text}); err != nil {
				return err
			}
			if err := tx.Conversations().SaveDraft(ctx, sched.OriginConversationID, ""); err != nil {
				return err
			}
		}
		if sched.Action == storage.ActionPrompt {
			if _, err := agent.ScheduleConfig(ctx, tx, sched, r.spec); err != nil {
				return err
			}
		}
		receipt = storage.ScheduleReceipt{Operation: op, RequestID: in.RequestID, ReviewID: in.ReviewID, Fingerprint: fingerprint, ScheduleID: sched.ID, Revision: sched.Revision}
		switch op {
		case "create":
			if err := repo.Create(ctx, sched); err != nil {
				return err
			}
		case "resume", "replace":
			if err := repo.Replace(ctx, sched); err != nil {
				return err
			}
			receipt.Revision++
		case "occurrence.retry":
			if err := retryable(ctx, repo, sched, r.occurrenceID); err != nil {
				return err
			}
			receipt.OccurrenceID = "occ_" + uuid.NewString()
			created, err := repo.CreateOccurrence(ctx, storage.ScheduleOccurrence{ID: receipt.OccurrenceID, Revision: sched.Revision, ScheduleID: sched.ID, Kind: "retry", ScheduledFor: now, Status: storage.OccurrencePending, CreatedAt: now})
			if err != nil {
				return err
			}
			if !created {
				return stale()
			}
			if err := repo.LinkRetry(ctx, sched.ID, r.occurrenceID, receipt.OccurrenceID); err != nil {
				return err
			}
		default:
			return invalid("invalid_input")
		}
		if !sched.NextRunAt.IsZero() {
			receipt.DueMS = sched.NextRunAt.UnixMilli()
		}
		if err := repo.SaveReceipt(ctx, receipt); err != nil {
			return err
		}
		committed = true
		return nil
	})
	if err != nil {
		return storage.ScheduleReceipt{}, err
	}
	if committed {
		if accepted != nil {
			_ = s.DismissProposal(*accepted)
		}
		s.reviewMu.Lock()
		delete(s.reviews, in.ReviewID)
		s.reviewMu.Unlock()
		s.changed(receipt.ScheduleID)
		if receipt.OccurrenceID != "" {
			if err := s.dispatchReviewed(context.WithoutCancel(ctx), receipt.OccurrenceID); err != nil {
				return storage.ScheduleReceipt{}, err
			}
		}
	}
	return receipt, nil
}

// Change serializes management with the same row read and write used by a
// claim. A pause preserves its cursor. A cancellation drops future starts.
func (s *Service) Change(ctx context.Context, op string, t ScheduleTarget) error {
	if len(t.Unknown) != 0 || t.ScheduleID == "" || t.Revision < 1 {
		return invalid("invalid_input")
	}
	err := s.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		repo := tx.Schedules()
		v, err := repo.Get(ctx, t.ScheduleID)
		if err != nil {
			return err
		}
		if v.Revision != t.Revision {
			return stale()
		}
		switch op {
		case "delete":
			busy, err := repo.Busy(ctx, v.ID)
			if err != nil {
				return err
			}
			if busy {
				return invalid("busy")
			}
			return repo.Delete(ctx, v.ID)
		case "pause":
			if v.State != storage.ScheduleActive {
				return stale()
			}
			v.State = storage.SchedulePaused
		case "cancel":
			if v.State != storage.ScheduleActive && v.State != storage.SchedulePaused {
				return stale()
			}
			v.State, v.NextRunAt = storage.ScheduleCancelled, time.Time{}
		default:
			return invalid("invalid_input")
		}
		v.Enabled = false
		return repo.Replace(ctx, v)
	})
	if err == nil {
		s.changed(t.ScheduleID)
	}
	return err
}

func (s *Service) StopOccurrence(ctx context.Context, occurrenceID, runID string) error {
	if occurrenceID == "" {
		return invalid("invalid_input")
	}
	if runID != "" {
		return s.CancelOccurrenceRun(ctx, occurrenceID, runID)
	}
	// Pending stop can only win before the admission transaction links a run.
	err := s.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		o, err := tx.Schedules().Occurrence(ctx, occurrenceID)
		if err != nil {
			return err
		}
		if o.RunID != nil || o.Status != storage.OccurrencePending {
			return stale()
		}
		def, err := tx.Schedules().Definition(ctx, o.ScheduleID, o.Revision)
		if err != nil {
			return err
		}
		if def.Action != storage.ActionPrompt {
			return stale()
		}
		return tx.Schedules().UpdateOccurrence(ctx, o.ID, storage.OccurrenceCancelled, nil, nil, "cancelled_before_start")
	})
	if err == nil {
		s.notify(occurrenceID)
	}
	return err
}
