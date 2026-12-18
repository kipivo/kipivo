package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

// Tasks leases the same owner as Chat. The window never chooses a store or starts another manager.
type Tasks struct {
	runs    *agent.Manager
	store   storage.Store
	changed func()
}

func (t *Tasks) ready() (*agent.Manager, error) {
	if t == nil || t.runs == nil || t.store == nil {
		return nil, apperr.New(apperr.CodeStorageUnavailable, "task.unavailable")
	}
	return t.runs, nil
}

type PlanSelection struct {
	ConversationID string `json:"conversationId"`
	Revision       int64  `json:"revision"`
}

type PlanReference struct {
	Anchor   string `json:"anchor"`
	Revision int64  `json:"revision"`
}

type PlanLookup struct {
	ConversationID string          `json:"conversationId"`
	Versions       []PlanReference `json:"versions"`
}

type AttemptRef struct {
	Unknown        map[string]json.RawMessage `json:",embed"`
	ConversationID string                     `json:"conversationId"`
	TaskID         string                     `json:"taskId"`
	RunID          string                     `json:"runId"`
}

type TraceQuery struct {
	AttemptRef
	After   int64 `json:"after"`
	Through int64 `json:"through"`
}

type ComparisonQuery struct {
	ConversationID string `json:"conversationId"`
	TaskID         string `json:"taskId"`
	Before         int    `json:"before"`
	After          int    `json:"after"`
}

type ArtifactQuery struct {
	ConversationID string `json:"conversationId"`
	TaskID         string `json:"taskId"`
	ArtifactID     string `json:"artifactId"`
	Offset         int    `json:"offset"`
	Limit          int    `json:"limit"`
}

// Each request and reply use the same single key. Content is fetched only by
// an explicit plan or artifact read, never as part of a workspace listing.
type TaskQuery struct {
	Unknown   map[string]json.RawMessage  `json:",embed"`
	State     *PlanSelection              `json:"state,omitzero"`
	Plans     *PlanLookup                 `json:"plans,omitzero"`
	History   *agent.TaskHistoryQuery     `json:"history,omitzero"`
	Workspace *storage.WorkspaceTaskQuery `json:"workspace,omitzero"`
	Inspect   *AttemptRef                 `json:"inspect,omitzero"`
	Trace     *TraceQuery                 `json:"trace,omitzero"`
	Compare   *ComparisonQuery            `json:"compare,omitzero"`
	Artifact  *ArtifactQuery              `json:"artifact,omitzero"`
}

type TaskQueryResult struct {
	State     *agent.TaskState         `json:"state,omitzero"`
	Plans     []*storage.TaskPlan      `json:"plans,omitzero"`
	History   *agent.TaskHistory       `json:"history,omitzero"`
	Workspace *agent.WorkspaceTaskPage `json:"workspace,omitzero"`
	Inspect   *agent.TaskInspection    `json:"inspect,omitzero"`
	Trace     *agent.TaskTracePage     `json:"trace,omitzero"`
	Compare   *agent.TaskComparison    `json:"compare,omitzero"`
	Artifact  *agent.ArtifactPage      `json:"artifact,omitzero"`
}

// Query serves bounded, read-only views for the verified workspace.
func (t *Tasks) Query(ctx context.Context, q TaskQuery) (TaskQueryResult, error) {
	m, err := t.ready()
	if err != nil {
		return TaskQueryResult{}, err
	}
	if len(q.Unknown) != 0 || !exactlyOne(
		q.State != nil, q.Plans != nil, q.History != nil, q.Workspace != nil,
		q.Inspect != nil, q.Trace != nil, q.Compare != nil, q.Artifact != nil,
	) {
		return TaskQueryResult{}, invalidOperation()
	}
	if err := ctx.Err(); err != nil {
		return TaskQueryResult{}, err
	}
	var out TaskQueryResult
	switch {
	case q.State != nil:
		out.State, err = resultOf(m.TaskState(ctx, q.State.ConversationID, q.State.Revision))
	case q.Plans != nil:
		out.Plans, err = t.planVersions(ctx, *q.Plans)
	case q.History != nil:
		out.History, err = resultOf(m.History(ctx, *q.History))
	case q.Workspace != nil:
		out.Workspace, err = resultOf(m.ListWorkspaceTasks(ctx, *q.Workspace))
	case q.Inspect != nil && len(q.Inspect.Unknown) == 0:
		in := q.Inspect
		out.Inspect, err = resultOf(m.InspectTaskWithTrace(ctx, in.ConversationID, in.TaskID, in.RunID))
	case q.Trace != nil && len(q.Trace.Unknown) == 0:
		in := q.Trace
		out.Trace, err = resultOf(m.TaskTrace(ctx, in.ConversationID, in.TaskID, in.RunID, in.After, in.Through))
	case q.Compare != nil:
		in := q.Compare
		out.Compare, err = resultOf(m.CompareTaskAttempts(ctx, in.ConversationID, in.TaskID, in.Before, in.After))
	case q.Artifact != nil:
		in := q.Artifact
		out.Artifact, err = resultOf(m.ReadTaskArtifact(ctx, in.ConversationID, in.TaskID, in.ArtifactID, in.Offset, in.Limit))
	default:
		return TaskQueryResult{}, invalidOperation()
	}
	return out, err
}

// A comparison asks for at most two pinned plans. Preserve position and
// missing versions without substituting the current plan for either side.
func (t *Tasks) planVersions(ctx context.Context, in PlanLookup) ([]*storage.TaskPlan, error) {
	if in.ConversationID == "" || len(in.ConversationID) > 256 || len(in.Versions) < 1 || len(in.Versions) > 2 {
		return nil, invalidOperation()
	}
	plans := make([]*storage.TaskPlan, len(in.Versions))
	err := t.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		for i, ref := range in.Versions {
			if ref.Revision < 1 || len(ref.Anchor) > 256 {
				return invalidOperation()
			}
			if i == 1 && ref == in.Versions[0] {
				plans[i] = plans[0]
				continue
			}
			plan, err := tx.Conversations().PlanVersion(ctx, in.ConversationID, ref.Anchor, ref.Revision)
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			if err != nil {
				return err
			}
			plans[i] = &plan
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return plans, nil
}

type PlanSave struct {
	PlanSelection
	Plan *storage.TaskPlan `json:"plan"`
}

type PlanSuggestion struct {
	PlanSelection
	ProviderID string `json:"providerId"`
	ModelID    string `json:"modelId"`
}

type MemoryReview struct {
	PlanSelection
	Candidate agent.MemoryCandidate `json:"candidate"`
	Accept    *bool                 `json:"accept"`
}

type ProposalDismiss struct {
	PlanSelection
	ProposalID string `json:"proposalId"`
	Slot       string `json:"slot"`
}

type TaskCommand struct {
	Unknown map[string]json.RawMessage `json:",embed"`
	Save    *PlanSave                  `json:"plan.save,omitzero"`
	Suggest *PlanSuggestion            `json:"plan.suggest,omitzero"`
	Review  *MemoryReview              `json:"memory.review,omitzero"`
	Dismiss *ProposalDismiss           `json:"proposal.dismiss,omitzero"`
	Cancel  *AttemptRef                `json:"cancel,omitzero"`
}

type TaskCommandResult struct {
	Save    *storage.TaskPlan `json:"plan.save,omitzero"`
	Suggest *agent.TaskState  `json:"plan.suggest,omitzero"`
	Review  *bool             `json:"memory.review,omitzero"`
	Dismiss *bool             `json:"proposal.dismiss,omitzero"`
	Cancel  *bool             `json:"cancel,omitzero"`
}

// Invoke never admits an attempt or restores a plan. Those operations require
// a separate preview and a confirmation bound to that exact review.
func (t *Tasks) Invoke(ctx context.Context, c TaskCommand) (TaskCommandResult, error) {
	m, err := t.ready()
	if err != nil {
		return TaskCommandResult{}, err
	}
	if len(c.Unknown) != 0 || !exactlyOne(c.Save != nil, c.Suggest != nil, c.Review != nil, c.Dismiss != nil, c.Cancel != nil) {
		return TaskCommandResult{}, invalidOperation()
	}
	// Only an advisory draft belongs to the page. Committed changes and
	// explicit cancellation retain their own lifetime.
	if c.Suggest == nil {
		ctx = context.WithoutCancel(ctx)
	}
	var out TaskCommandResult
	switch {
	case c.Save != nil && c.Save.Plan != nil:
		in := c.Save
		out.Save, err = resultOf(m.SaveTaskPlan(ctx, in.ConversationID, in.Revision, *in.Plan))
	case c.Suggest != nil:
		in := c.Suggest
		out.Suggest, err = resultOf(m.SuggestTask(ctx, in.ConversationID, in.Revision, in.ProviderID, in.ModelID))
	case c.Review != nil && c.Review.Accept != nil:
		in := c.Review
		out.Review, err = resultOf(true, m.ReviewMemory(ctx, in.ConversationID, in.Revision, in.Candidate, *in.Accept))
	case c.Dismiss != nil:
		in := c.Dismiss
		if in.Slot != string(agent.ProposalSlotNextSteps) || in.ProposalID == "" {
			return TaskCommandResult{}, invalidOperation()
		}
		out.Dismiss, err = resultOf(true, m.DismissNextSteps(in.ConversationID, in.Revision, in.ProposalID))
	case c.Cancel != nil && len(c.Cancel.Unknown) == 0:
		in := c.Cancel
		out.Cancel, err = resultOf(true, m.CancelWorkspaceTask(ctx, in.ConversationID, in.TaskID, in.RunID))
	default:
		return TaskCommandResult{}, invalidOperation()
	}
	return out, err
}

// TaskAttemptMode is explicit even when the source attempt was a replay.
// The mode selects distinct Go review, fingerprint and admission rules.
type TaskAttemptMode string

const (
	attemptResume TaskAttemptMode = "resume"
	attemptReplay TaskAttemptMode = "replay"
)

// PreviewAttempt is read-only. A preview never admits a new run.
func (t *Tasks) PreviewAttempt(ctx context.Context, mode TaskAttemptMode, source agent.TaskResumeSource) (agent.TaskResumePreview, error) {
	m, err := t.ready()
	if err != nil {
		return agent.TaskResumePreview{}, err
	}
	switch mode {
	case attemptResume:
		return m.PreviewTaskResume(ctx, source)
	case attemptReplay:
		return m.PreviewTaskReplay(ctx, source)
	default:
		return agent.TaskResumePreview{}, apperr.New(apperr.CodeRequestConflict, "task.preview_changed")
	}
}

// SubmitAttempt requires confirmation for the selected mode and preview.
func (t *Tasks) SubmitAttempt(mode TaskAttemptMode, input agent.ResumeTaskInput) (agent.TaskAccepted, error) {
	m, err := t.ready()
	if err != nil {
		return agent.TaskAccepted{}, err
	}
	switch mode {
	case attemptResume:
		return m.ResumeTask(context.Background(), input)
	case attemptReplay:
		return m.ReplayTask(context.Background(), input)
	default:
		return agent.TaskAccepted{}, apperr.New(apperr.CodeRequestConflict, "task.preview_changed")
	}
}

func (t *Tasks) PreviewRestore(ctx context.Context, source agent.TaskRestoreSource) (agent.TaskRestorePreview, error) {
	m, err := t.ready()
	if err != nil {
		return agent.TaskRestorePreview{}, err
	}
	return m.PreviewTaskRestore(ctx, source)
}

func (t *Tasks) RestorePlan(source agent.TaskRestoreSource, hash string) (storage.TaskPlan, error) {
	m, err := t.ready()
	if err != nil {
		return storage.TaskPlan{}, err
	}
	plan, err := m.RestoreTaskPlan(context.Background(), source, hash)
	if err == nil && t.changed != nil {
		t.changed()
	}
	return plan, err
}
