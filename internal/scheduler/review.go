package scheduler

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

type ScheduleSource struct {
	ProposalID        string                     `json:"proposalId,omitempty"`
	Unknown           map[string]json.RawMessage `json:",embed"`
	ConversationID    string                     `json:"conversationId"`
	SelectionRevision int64                      `json:"selectionRevision"`
	Draft             string                     `json:"draft"`
}

// IntentModel overrides only the isolated advisory request. An unavailable
// override falls back locally, never to a second model service.
type IntentModel struct {
	Unknown    map[string]json.RawMessage `json:",embed"`
	ProviderID string                     `json:"providerId"`
	ModelID    string                     `json:"modelId"`
}

func (m *IntentModel) valid() bool {
	return m == nil || len(m.Unknown) == 0 && m.ProviderID != "" && m.ProviderID != provider.FixtureProviderID &&
		len(m.ProviderID) <= 256 && strings.TrimSpace(m.ProviderID) == m.ProviderID &&
		m.ModelID != "" && len(m.ModelID) <= 256 && strings.TrimSpace(m.ModelID) == m.ModelID &&
		!strings.ContainsAny(m.ProviderID+m.ModelID, "\x00\n\r")
}

type ScheduleResolve struct {
	Unknown    map[string]json.RawMessage `json:",embed"`
	Source     ScheduleSource             `json:"source"`
	BotID      string                     `json:"botId"`
	Timezone   string                     `json:"timezone"`
	ProviderID string                     `json:"providerId,omitempty"`
	ModelID    string                     `json:"modelId,omitempty"`
	Router     *IntentModel               `json:"router,omitempty"`
}

type ScheduleReview struct {
	Unknown      map[string]json.RawMessage `json:",embed"`
	Operation    string                     `json:"operation"`
	Source       *ScheduleSource            `json:"source,omitempty"`
	BotID        string                     `json:"botId,omitempty"`
	Form         *ScheduleForm              `json:"form,omitempty"`
	ScheduleID   string                     `json:"scheduleId,omitempty"`
	Revision     int64                      `json:"revision,omitempty"`
	OccurrenceID string                     `json:"occurrenceId,omitempty"`
}

type ScheduleProposal struct {
	// A UI hint for an immediate lookup. It grants no authority to run tools.
	NeedsWeb             bool          `json:"needsWeb,omitempty"`
	Route                string        `json:"route"`
	Issue                string        `json:"issue,omitempty"`
	Form                 *ScheduleForm `json:"form,omitempty"`
	Operation            string        `json:"operation"`
	ReviewID             string        `json:"reviewId,omitempty"`
	BotID                string        `json:"botId,omitempty"`
	BotName              string        `json:"botName,omitempty"`
	ProviderName         string        `json:"providerName,omitempty"`
	CronExpr             string        `json:"cronExpr,omitempty"`
	OriginConversationID string        `json:"originConversationId,omitempty"`
	Offsets              []string      `json:"offsets,omitempty"`
	PreviewMS            []int64       `json:"previewMs,omitempty"`
	ExpiresMS            int64         `json:"expiresMs,omitempty"`
	Slots                int64         `json:"slots"`
}

type pendingReview struct {
	operation, occurrenceID string
	schedule                storage.Schedule
	before                  storage.Schedule
	spec                    provider.ModelSpec
	sourceRevision          int64
	draftHash               [32]byte
	fromChat                bool
	proposalID              string
	expires                 time.Time
}

func stale() error { return apperr.New(apperr.CodeStaleSelection, "schedule.changed") }

func (s *Service) validateSource(ctx context.Context, tx storage.Tx, botID string, source ScheduleSource) error {
	if source.ProposalID != "" {
		d, err := s.chatDraft(ctx, tx, source)
		if err != nil {
			return err
		}
		if d.BotID != botID {
			return stale()
		}
		return nil
	}
	if len(source.Unknown) != 0 || source.ConversationID == "" || source.SelectionRevision < 0 || !utf8.ValidString(source.Draft) || strings.ContainsRune(source.Draft, 0) {
		return invalid("invalid_input")
	}
	c, err := tx.Conversations().Get(ctx, source.ConversationID)
	if err != nil || c.BotID != botID || c.SelectionRevision != source.SelectionRevision {
		return stale()
	}
	return nil
}

func (q ScheduleResolve) local(ref time.Time) parsedIntent {
	return interpret(q.Source.Draft, q.Timezone, q.ProviderID, q.ModelID, ref)
}

// Resolve is the offline query. Only a submitted message may invoke Translate.
func (s *Service) Resolve(ctx context.Context, q ScheduleResolve) (ScheduleProposal, error) {
	ref := s.now().UTC()
	if len(q.Unknown) != 0 || len(q.Source.Unknown) != 0 || q.Source.ProposalID != "" || !q.Router.valid() {
		return ScheduleProposal{}, invalid("invalid_input")
	}
	read := q.local(ref)
	if read.route == "chat" {
		return ScheduleProposal{Route: "chat", Operation: "create", NeedsWeb: read.needsWeb}, nil
	}
	return s.propose(ctx, q, read, ref)
}

type scheduleTranslator interface {
	SuggestSchedule(context.Context, string, string, string, string, time.Time) (string, []byte, error)
}

// Translate classifies a normal send with the selected model. Keep the original
// clock for local recovery so a timeout cannot shift relative reminders.
func (s *Service) Translate(ctx context.Context, q ScheduleResolve) (ScheduleProposal, error) {
	if len(q.Unknown) != 0 || q.Source.ProposalID != "" || !q.Router.valid() || strings.HasPrefix(strings.TrimSpace(q.Source.Draft), "/") {
		return ScheduleProposal{}, invalid("invalid_input")
	}
	if err := s.validateSource(ctx, s.store, q.BotID, q.Source); err != nil {
		return ScheduleProposal{}, err
	}
	ref := s.now().UTC()
	translator, ok := s.runs.(scheduleTranslator)
	loc, err := loadZone(q.Timezone)
	if err != nil || !ok || len(q.Source.Draft) > maxScheduleText ||
		q.ProviderID == "" || q.ModelID == "" || q.ProviderID == provider.FixtureProviderID {
		return s.propose(ctx, q, q.local(ref), ref)
	}
	providerID, modelID := q.ProviderID, q.ModelID
	if q.Router != nil {
		providerID, modelID = q.Router.ProviderID, q.Router.ModelID
	}
	label, data, modelErr := translator.SuggestSchedule(ctx, q.Source.ConversationID, providerID, modelID, q.Source.Draft, ref.In(loc))
	if err := ctx.Err(); err != nil {
		return ScheduleProposal{}, err
	}
	if modelErr != nil && label == "" {
		return s.propose(ctx, q, q.local(ref), s.now().UTC())
	}
	read := translation(label, data, q.Source.Draft, q.Timezone, q.ProviderID, q.ModelID, ref)
	// An incomplete create decision still requires review. The offline
	// grammar may recover it, but cannot send it as ordinary chat.
	if label == "create" && read.issue == "translation_unclear" {
		if local := q.local(ref); local.route != "chat" {
			read = local
		}
	}
	return s.propose(ctx, q, read, s.now().UTC())
}

func (s *Service) propose(ctx context.Context, q ScheduleResolve, read parsedIntent, now time.Time) (ScheduleProposal, error) {
	if err := s.validateSource(ctx, s.store, q.BotID, q.Source); err != nil {
		return ScheduleProposal{}, err
	}
	if read.route != "review" {
		out := ScheduleProposal{Route: read.route, Issue: read.issue, Operation: "create", NeedsWeb: read.needsWeb}
		if read.form.Kind != "" {
			out.Form = &read.form
		}
		return out, nil
	}
	return s.review(ctx, ScheduleReview{Operation: "create", BotID: q.BotID, Source: &q.Source, Form: &read.form}, now)
}

type modelResolver interface {
	ResolveScheduledModel(context.Context, storage.Schedule) (provider.ModelSpec, error)
}

func (s *Service) Review(ctx context.Context, q ScheduleReview) (ScheduleProposal, error) {
	return s.review(ctx, q, s.now().UTC())
}

func (p ScheduleProposal) problem(err error) (ScheduleProposal, error) {
	var ae *apperr.Error
	if !errors.As(err, &ae) || !strings.HasPrefix(ae.DisplayKey, "schedule.") || ae.DisplayKey == "schedule.changed" {
		return ScheduleProposal{}, err
	}
	p.Route, p.Issue = "clarify", strings.TrimPrefix(ae.DisplayKey, "schedule.")
	return p, nil
}

func (s *Service) review(ctx context.Context, q ScheduleReview, now time.Time) (ScheduleProposal, error) {
	out := ScheduleProposal{Operation: q.Operation, Form: q.Form}
	var r pendingReview
	r.operation, r.occurrenceID = q.Operation, q.OccurrenceID
	if len(q.Unknown) != 0 || q.Form != nil && len(q.Form.Unknown) != 0 {
		return out, invalid("invalid_input")
	}
	switch q.Operation {
	case "create":
		if q.Form == nil || q.BotID == "" || q.ScheduleID != "" || q.Revision != 0 || q.OccurrenceID != "" {
			return out, invalid("invalid_input")
		}
		if q.Source != nil {
			if len(q.Source.Draft) > maxScheduleText {
				return out, invalid("too_long")
			}
			if err := s.validateSource(ctx, s.store, q.BotID, *q.Source); err != nil {
				return out, err
			}
			r.fromChat, r.sourceRevision = true, q.Source.SelectionRevision
			r.proposalID = q.Source.ProposalID
			if r.proposalID == "" {
				r.draftHash = sha256.Sum256([]byte(q.Source.Draft))
			}
		}
	case "replace", "resume", "occurrence.retry":
		if q.ScheduleID == "" || q.Revision < 1 || q.Source != nil || q.BotID != "" || (q.Operation == "replace") != (q.Form != nil) || (q.Operation == "occurrence.retry") != (q.OccurrenceID != "") {
			return out, invalid("invalid_input")
		}
		existing, err := s.store.Schedules().Get(ctx, q.ScheduleID)
		if err != nil {
			return out, err
		}
		if existing.Revision != q.Revision || existing.State == storage.ScheduleCancelled || existing.State == storage.ScheduleConsumed && q.Operation != "occurrence.retry" {
			return out, stale()
		}
		r.before = existing
		q.BotID = existing.BotID
	default:
		return out, invalid("invalid_input")
	}
	var err error
	if q.Form != nil {
		r.schedule, out.Offsets, err = q.Form.definition(now)
		if err != nil {
			return out.problem(err)
		}
		r.schedule.BotID = q.BotID
		if q.Operation == "create" {
			// All edits of an accepted chat turn share a single possible
			// schedule ID, including concurrent confirmations from two windows.
			id := r.proposalID
			if id == "" {
				id = uuid.NewString()
			}
			r.schedule.ID, r.schedule.Revision = "sched_"+id, 1
			if q.Source != nil {
				r.schedule.OriginConversationID = q.Source.ConversationID
			}
		} else {
			r.schedule.OriginConversationID, r.schedule.ID, r.schedule.Revision = r.before.OriginConversationID, r.before.ID, r.before.Revision
		}
	} else {
		r.schedule = r.before
		if needsSearchReview(r.schedule) {
			return out.problem(invalid("search_required"))
		}
		if q.Operation == "resume" {
			if err := resume(&r.schedule, now); err != nil {
				return out.problem(err)
			}
		} else if err := retryable(ctx, s.store.Schedules(), r.schedule, r.occurrenceID); err != nil {
			return out, err
		}
	}
	sched := &r.schedule
	bot, err := s.store.Bots().Get(ctx, sched.BotID)
	if err != nil {
		return out, err
	}
	out.BotID = bot.ID
	out.BotName, out.OriginConversationID, out.Slots = bot.Name, sched.OriginConversationID, sched.Slots
	out.CronExpr = sched.CronExpr
	normalized, err := formFor(*sched)
	if err != nil {
		return out.problem(err)
	}
	out.Form = &normalized
	r.expires = now.Add(5 * time.Minute)
	if q.Operation != "occurrence.retry" {
		timer, err := compile(*sched)
		if err != nil {
			return out.problem(err)
		}
		out.PreviewMS, err = timer.preview(sched.NextRunAt, sched.Slots)
		if err != nil {
			return out.problem(err)
		}
		if sched.NextRunAt.Before(r.expires) {
			r.expires = sched.NextRunAt
		}
	}
	if sched.Action == storage.ActionPrompt {
		resolver, ok := s.runs.(modelResolver)
		if !ok {
			return out.problem(invalid("model_required"))
		}
		r.spec, err = resolver.ResolveScheduledModel(ctx, *sched)
		if err != nil {
			return out.problem(err)
		}
		hash, err := agent.ScheduleConfig(ctx, s.store, *sched, r.spec)
		if err != nil {
			return out.problem(err)
		}
		sched.ConfigHash = hash
		if p, err := s.store.Providers().Get(ctx, sched.ProviderID); err == nil {
			out.ProviderName = p.DisplayName
		}
	}
	if err := ctx.Err(); err != nil {
		return out, err
	}
	out.Route, out.ReviewID, out.ExpiresMS = "review", uuid.NewString(), r.expires.UnixMilli()
	s.retain(out.ReviewID, r, now)
	return out, nil
}

func (s *Service) retain(id string, r pendingReview, now time.Time) {
	s.reviewMu.Lock()
	defer s.reviewMu.Unlock()
	oldest := ""
	for key, v := range s.reviews {
		if !v.expires.After(now) {
			delete(s.reviews, key)
			continue
		}
		if oldest == "" || v.expires.Before(s.reviews[oldest].expires) {
			oldest = key
		}
	}
	if len(s.reviews) >= 128 {
		delete(s.reviews, oldest)
	}
	s.reviews[id] = r
}

func resume(s *storage.Schedule, now time.Time) error {
	if s.State != storage.SchedulePaused {
		return stale()
	}
	timer, err := compile(*s)
	if err != nil {
		return err
	}
	if s.Rule.Kind == Cron {
		s.NextRunAt, err = timer.next(now, s.Slots)
	} else if !s.NextRunAt.After(now) {
		p, e := timer.advance(*s, now)
		if e != nil {
			return e
		}
		s.NextRunAt, s.Slots = p.next, p.slots
	}
	if err != nil {
		return err
	}
	if s.NextRunAt.IsZero() {
		return invalid("time_passed")
	}
	s.State, s.Enabled = storage.ScheduleActive, true
	return nil
}

func retryable(ctx context.Context, repo storage.ScheduleRepository, s storage.Schedule, id string) error {
	o, err := repo.Occurrence(ctx, id)
	if err != nil {
		return err
	}
	if s.Action != storage.ActionPrompt || s.State != storage.ScheduleActive && s.State != storage.ScheduleConsumed || o.ScheduleID != s.ID || o.Revision != s.Revision || o.Status != storage.OccurrenceFailed || o.Reason != "not_admitted" || o.RunID != nil || o.Kind == "retry" || o.Retried {
		return stale()
	}
	busy, err := repo.Busy(ctx, s.ID)
	if err != nil {
		return err
	}
	if busy {
		return invalid("busy")
	}
	return nil
}
