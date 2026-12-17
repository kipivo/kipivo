package main

import (
	"context"
	"encoding/json"
	"strings"

	"kipivo.local/kipivo/internal/scheduler"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

type ScheduleList struct {
	Unknown  map[string]json.RawMessage `json:",embed"`
	Expanded []string                   `json:"expanded"`
	Focus    string                     `json:"focus"`
}
type ScheduleQuery struct {
	Proposal     *scheduler.ScheduleSource  `json:"proposal,omitzero"`
	Unknown      map[string]json.RawMessage `json:",embed"`
	Overview     *ScheduleList              `json:"overview,omitzero"`
	Resolve      *scheduler.ScheduleResolve `json:"resolve,omitzero"`
	Review       *scheduler.ScheduleReview  `json:"review,omitzero"`
	Receipt      *string                    `json:"receipt,omitzero"`
	Conversation *string                    `json:"conversation,omitzero"`
	Detail       *string                    `json:"detail,omitzero"`
}
type ScheduleQueryResult struct {
	Proposal     *scheduler.ScheduleProposal   `json:"proposal,omitzero"`
	Overview     *ScheduleOverview             `json:"overview,omitzero"`
	Resolve      *scheduler.ScheduleProposal   `json:"resolve,omitzero"`
	Review       *scheduler.ScheduleProposal   `json:"review,omitzero"`
	Receipt      *storage.ScheduleReceipt      `json:"receipt,omitzero"`
	Conversation *sqlite.ConversationSchedules `json:"conversation,omitzero"`
	Detail       *storage.Schedule             `json:"detail,omitzero"`
}

// Query never contacts a provider or changes a durable schedule.
func (s *Schedules) Query(ctx context.Context, q ScheduleQuery) (ScheduleQueryResult, error) {
	var out ScheduleQueryResult
	if len(q.Unknown) != 0 || !exactlyOne(q.Proposal != nil, q.Overview != nil, q.Resolve != nil, q.Review != nil, q.Receipt != nil, q.Conversation != nil, q.Detail != nil) {
		return out, invalidOperation()
	}
	if err := ctx.Err(); err != nil {
		return out, err
	}
	db, svc, err := s.ready()
	if err != nil {
		return out, err
	}
	switch {
	case q.Overview != nil && len(q.Overview.Unknown) == 0 && len(q.Overview.Expanded) <= 256:
		out.Overview, err = resultOf(s.overview(ctx, q.Overview.Expanded, q.Overview.Focus))
	case q.Proposal != nil:
		out.Proposal, err = resultOf(svc.ChatProposal(ctx, *q.Proposal))
	case q.Resolve != nil:
		out.Resolve, err = resultOf(svc.Resolve(ctx, *q.Resolve))
	case q.Review != nil:
		out.Review, err = resultOf(svc.Review(ctx, *q.Review))
	case q.Receipt != nil:
		out.Receipt, err = svc.Receipt(ctx, *q.Receipt)
	case q.Conversation != nil && *q.Conversation != "":
		out.Conversation, err = resultOf(db.ConversationSchedules(ctx, *q.Conversation))
	case q.Detail != nil && *q.Detail != "":
		out.Detail, err = resultOf(db.Schedules().Get(ctx, *q.Detail))
	default:
		return out, invalidOperation()
	}
	return out, err
}

type ScheduleStop struct {
	Unknown      map[string]json.RawMessage `json:",embed"`
	OccurrenceID string                     `json:"occurrenceId"`
	RunID        string                     `json:"runId,omitempty"`
}
type CronRetry struct {
	Unknown      map[string]json.RawMessage `json:",embed"`
	ScheduleID   string                     `json:"scheduleId"`
	OccurrenceID string                     `json:"occurrenceId"`
}

type ScheduleCommand struct {
	Dismiss       *scheduler.ScheduleSource  `json:"dismiss,omitzero"`
	Unknown       map[string]json.RawMessage `json:",embed"`
	Translate     *scheduler.ScheduleResolve `json:"translate,omitzero"`
	Create        *scheduler.ScheduleConfirm `json:"create,omitzero"`
	Replace       *scheduler.ScheduleConfirm `json:"replace,omitzero"`
	Resume        *scheduler.ScheduleConfirm `json:"resume,omitzero"`
	Retry         *scheduler.ScheduleConfirm `json:"occurrence.retry,omitzero"`
	Stop          *ScheduleStop              `json:"occurrence.stop,omitzero"`
	Pause         *scheduler.ScheduleTarget  `json:"pause,omitzero"`
	Cancel        *scheduler.ScheduleTarget  `json:"cancel,omitzero"`
	Delete        *scheduler.ScheduleTarget  `json:"delete,omitzero"`
	Cron          *CreateScheduleInput       `json:"cron.create,omitzero"`
	RunCron       *string                    `json:"cron.run,omitzero"`
	RetryCron     *CronRetry                 `json:"cron.retry,omitzero"`
	Notifications *bool                      `json:"notifications,omitzero"`
}
type ScheduleCommandResult struct {
	Translate     *scheduler.ScheduleProposal `json:"translate,omitzero"`
	Receipt       *storage.ScheduleReceipt    `json:"receipt,omitzero"`
	Cron          *storage.Schedule           `json:"cron.create,omitzero"`
	Notifications *bool                       `json:"notifications,omitzero"`
	Changed       bool                        `json:"changed"`
}

func (s *Schedules) Invoke(ctx context.Context, c ScheduleCommand) (ScheduleCommandResult, error) {
	var out ScheduleCommandResult
	if len(c.Unknown) != 0 || !exactlyOne(c.Dismiss != nil, c.Translate != nil, c.Create != nil, c.Replace != nil, c.Resume != nil, c.Retry != nil, c.Stop != nil, c.Pause != nil, c.Cancel != nil, c.Delete != nil, c.Cron != nil, c.RunCron != nil, c.RetryCron != nil, c.Notifications != nil) {
		return out, invalidOperation()
	}
	_, svc, err := s.ready()
	if err != nil {
		return out, err
	}
	if c.Dismiss != nil {
		return out, svc.DismissProposal(*c.Dismiss)
	}
	if c.Translate != nil {
		out.Translate, err = resultOf(svc.Translate(ctx, *c.Translate))
		return out, err
	}
	ctx = context.WithoutCancel(ctx)
	switch {
	case c.Create != nil:
		out.Receipt, err = resultOf(svc.Confirm(ctx, "create", *c.Create))
	case c.Replace != nil:
		out.Receipt, err = resultOf(svc.Confirm(ctx, "replace", *c.Replace))
	case c.Resume != nil:
		out.Receipt, err = resultOf(svc.Confirm(ctx, "resume", *c.Resume))
	case c.Retry != nil:
		out.Receipt, err = resultOf(svc.Confirm(ctx, "occurrence.retry", *c.Retry))
	case c.Stop != nil && len(c.Stop.Unknown) == 0:
		err = svc.StopOccurrence(ctx, c.Stop.OccurrenceID, c.Stop.RunID)
	case c.Pause != nil:
		err = svc.Change(ctx, "pause", *c.Pause)
	case c.Cancel != nil:
		err = svc.Change(ctx, "cancel", *c.Cancel)
	case c.Delete != nil:
		err = svc.Change(ctx, "delete", *c.Delete)
	case c.Cron != nil:
		out.Cron, err = resultOf(s.createCron(ctx, *c.Cron))
		if err == nil {
			svc.Wake()
			if s.publish != nil {
				s.publish(out.Cron.ID, false)
			}
		}
	case c.RunCron != nil && strings.TrimSpace(*c.RunCron) != "":
		err = svc.RunNow(ctx, *c.RunCron)
	case c.RetryCron != nil && len(c.RetryCron.Unknown) == 0:
		err = svc.Retry(ctx, c.RetryCron.ScheduleID, c.RetryCron.OccurrenceID)
	case c.Notifications != nil:
		out.Notifications, err = resultOf(s.setNotifications(ctx, *c.Notifications))
	default:
		return out, invalidOperation()
	}
	out.Changed = err == nil
	return out, err
}
