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
	State     *PlanSelection              `json:"state,omitempty"`
	Plans     *PlanLookup                 `json:"plans,omitempty"`
	History   *agent.TaskHistoryQuery     `json:"history,omitempty"`
	Workspace *storage.WorkspaceTaskQuery `json:"workspace,omitempty"`
	Inspect   *AttemptRef                 `json:"inspect,omitempty"`
	Trace     *TraceQuery                 `json:"trace,omitempty"`
	Compare   *ComparisonQuery            `json:"compare,omitempty"`
	Artifact  *ArtifactQuery              `json:"artifact,omitempty"`
}

type TaskQueryResult struct {
	State     *agent.TaskState         `json:"state,omitempty"`
	Plans     []*storage.TaskPlan      `json:"plans,omitempty"`
	History   *agent.TaskHistory       `json:"history,omitempty"`
	Workspace *agent.WorkspaceTaskPage `json:"workspace,omitempty"`
	Inspect   *agent.TaskInspection    `json:"inspect,omitempty"`
	Trace     *agent.TaskTracePage     `json:"trace,omitempty"`
	Compare   *agent.TaskComparison    `json:"compare,omitempty"`
	Artifact  *agent.ArtifactPage      `json:"artifact,omitempty"`
}

// Query serves bounded, read-only views for the verified workspace.
func (t *Tasks) Query(q TaskQuery) (TaskQueryResult, error) {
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
	ctx := context.Background()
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

type TaskCommand struct {
	Unknown map[string]json.RawMessage `json:",embed"`
	Save    *PlanSave                  `json:"plan.save,omitempty"`
	Suggest *PlanSuggestion            `json:"plan.suggest,omitempty"`
	Review  *MemoryReview              `json:"memory.review,omitempty"`
	Cancel  *AttemptRef                `json:"cancel,omitempty"`
}

type TaskCommandResult struct {
	Save    *storage.TaskPlan `json:"plan.save,omitempty"`
	Suggest *agent.TaskState  `json:"plan.suggest,omitempty"`
	Review  bool              `json:"memory.review,omitzero"`
	Cancel  bool              `json:"cancel,omitzero"`
}

// Invoke never admits an attempt or restores a plan. Those operations require
// a separate preview and a confirmation bound to that exact review.
func (t *Tasks) Invoke(c TaskCommand) (TaskCommandResult, error) {
	m, err := t.ready()
	if err != nil {
		return TaskCommandResult{}, err
	}
	if len(c.Unknown) != 0 || !exactlyOne(c.Save != nil, c.Suggest != nil, c.Review != nil, c.Cancel != nil) {
		return TaskCommandResult{}, invalidOperation()
	}
	ctx := context.Background()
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
		err = m.ReviewMemory(ctx, in.ConversationID, in.Revision, in.Candidate, *in.Accept)
		out.Review = err == nil
	case c.Cancel != nil && len(c.Cancel.Unknown) == 0:
		in := c.Cancel
		err = m.CancelWorkspaceTask(ctx, in.ConversationID, in.TaskID, in.RunID)
		out.Cancel = err == nil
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
func (t *Tasks) PreviewAttempt(mode TaskAttemptMode, source agent.TaskResumeSource) (agent.TaskResumePreview, error) {
	m, err := t.ready()
	if err != nil {
		return agent.TaskResumePreview{}, err
	}
	switch mode {
	case attemptResume:
		return m.PreviewTaskResume(context.Background(), source)
	case attemptReplay:
		return m.PreviewTaskReplay(context.Background(), source)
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

func (t *Tasks) PreviewRestore(source agent.TaskRestoreSource) (agent.TaskRestorePreview, error) {
	m, err := t.ready()
	if err != nil {
		return agent.TaskRestorePreview{}, err
	}
	return m.PreviewTaskRestore(context.Background(), source)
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
