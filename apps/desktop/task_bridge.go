package main

import (
	"context"
	"database/sql"
	"errors"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

func (c *Chat) taskManager() (*agent.Manager, error) {
	runs, _, err := c.readyRuns()
	if err != nil {
		return nil, err
	}
	m, ok := runs.(*agent.Manager)
	if !ok {
		return nil, apperr.New(apperr.CodeStorageUnavailable, "task.unavailable")
	}
	return m, nil
}

func (c *Chat) TaskState(id string, revision int64) (agent.TaskState, error) {
	m, err := c.taskManager()
	if err != nil {
		return agent.TaskState{}, err
	}
	return m.TaskState(context.Background(), id, revision)
}

func (c *Chat) SaveTaskPlan(id string, revision int64, plan storage.TaskPlan) (storage.TaskPlan, error) {
	m, err := c.taskManager()
	if err != nil {
		return storage.TaskPlan{}, err
	}
	return m.SaveTaskPlan(context.Background(), id, revision, plan)
}

func (c *Chat) SuggestTask(id string, revision int64, providerID, modelID string) (agent.TaskState, error) {
	m, err := c.taskManager()
	if err != nil {
		return agent.TaskState{}, err
	}
	return m.SuggestTask(context.Background(), id, revision, providerID, modelID)
}

func (c *Chat) ReviewMemory(id string, revision int64, candidate agent.MemoryCandidate, accept bool) error {
	m, err := c.taskManager()
	if err != nil {
		return err
	}
	return m.ReviewMemory(context.Background(), id, revision, candidate, accept)
}

func (c *Chat) ModelCalls(id, before string) (storage.CallPage, error) {
	_, store, err := c.readyRuns()
	if err != nil {
		return storage.CallPage{}, err
	}
	ctx := context.Background()
	if _, err := store.Conversations().Get(ctx, id); err != nil {
		return storage.CallPage{}, err
	}
	return store.Conversations().CallPage(ctx, id, before)
}

func (c *Chat) ModelCallDetail(id, callID string) (storage.ModelCall, error) {
	_, store, err := c.readyRuns()
	if err != nil {
		return storage.ModelCall{}, err
	}
	return store.Conversations().Call(context.Background(), id, callID)
}

func (c *Chat) PlanVersion(id, anchor string, revision int64) (storage.TaskPlan, error) {
	_, store, err := c.readyRuns()
	if err != nil {
		return storage.TaskPlan{}, err
	}
	plan, err := store.Conversations().PlanVersion(context.Background(), id, anchor, revision)
	if errors.Is(err, sql.ErrNoRows) {
		return storage.TaskPlan{}, apperr.New(apperr.CodeStaleSelection, "task.version_missing")
	}
	return plan, err
}

// CancelBranch stops a live model or tool branch without cancelling siblings.
func (c *Chat) CancelBranch(runID, callID string) error {
	m, err := c.taskManager()
	if err != nil {
		return err
	}
	return m.CancelBranch(runID, callID)
}

func (c *Chat) ModelLimits() (agent.Limits, error) {
	m, err := c.taskManager()
	if err != nil {
		return agent.Limits{}, err
	}
	return m.Limits(), nil
}

func (c *Chat) SetModelLimits(limits agent.Limits) error {
	m, err := c.taskManager()
	if err != nil {
		return err
	}
	return m.SetLimits(limits)
}
