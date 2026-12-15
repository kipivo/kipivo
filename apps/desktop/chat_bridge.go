package main

import (
	"context"

	"github.com/egoist/mygo"
	"kipivo.local/desktop/internal/agent"
	"kipivo.local/desktop/internal/apperr"
	"kipivo.local/desktop/internal/chat"
	"kipivo.local/desktop/internal/permissions"
	"kipivo.local/desktop/internal/storage"
	"kipivo.local/desktop/internal/tools"
)

// ResolveToolApprovalInput carries the user's explicit inline approval choice for one pending call.
type ResolveToolApprovalInput struct {
	RunID        string   `json:"runId"`
	CallID       string   `json:"callId"`
	Choice       string   `json:"choice"`
	Capabilities []string `json:"capabilities,omitempty"`
}

// ChatRunEvent streams committed run events from Go to all attached pages.
var ChatRunEvent = mygo.NewEvent[storage.RunEvent]("chat:run-event")

// Chat exposes local conversation and run operations over the MyGo bridge.
type Chat struct {
	service chat.Service
	runs    agent.RunManager
	store   storage.Store
	initErr error
}

func (c *Chat) ready() (chat.Service, error) {
	if c == nil || c.service == nil {
		if c != nil && c.initErr != nil {
			return nil, c.initErr
		}
		return nil, apperr.New(apperr.CodeStorageUnavailable, "storage.not_initialized")
	}
	return c.service, nil
}

func (c *Chat) readyRuns() (agent.RunManager, storage.Store, error) {
	if c == nil || c.runs == nil || c.store == nil {
		if c != nil && c.initErr != nil {
			return nil, nil, c.initErr
		}
		return nil, nil, apperr.New(apperr.CodeStorageUnavailable, "storage.not_initialized")
	}
	return c.runs, c.store, nil
}

// CreateConversation creates a new local conversation under the default or specified Bot.
func (c *Chat) CreateConversation(in chat.CreateInput) (storage.Conversation, error) {
	svc, err := c.ready()
	if err != nil {
		return storage.Conversation{}, err
	}
	return svc.CreateConversation(context.Background(), in)
}

// ListConversations returns a page of local conversation summaries ordered by recent activity.
func (c *Chat) ListConversations(in chat.ListInput) (chat.ListResult, error) {
	svc, err := c.ready()
	if err != nil {
		return chat.ListResult{}, err
	}
	return svc.ListConversations(context.Background(), in)
}

// GetConversation loads the selected branch snapshot and siblings for one conversation.
func (c *Chat) GetConversation(conversationID string) (chat.Snapshot, error) {
	svc, err := c.ready()
	if err != nil {
		return chat.Snapshot{}, err
	}
	return svc.GetConversation(context.Background(), conversationID)
}

// SelectBranch switches the selected branch with optimistic revision checks.
func (c *Chat) SelectBranch(in chat.SelectBranchInput) (chat.Snapshot, error) {
	svc, err := c.ready()
	if err != nil {
		return chat.Snapshot{}, err
	}
	return svc.SelectBranch(context.Background(), in)
}

// SaveLocalAnswerEdit sets or clears a local display overlay on an assistant message.
func (c *Chat) SaveLocalAnswerEdit(in chat.SaveLocalAnswerEditInput) (chat.Snapshot, error) {
	svc, err := c.ready()
	if err != nil {
		return chat.Snapshot{}, err
	}
	return svc.SaveLocalAnswerEdit(context.Background(), in)
}

// DeleteConversation removes a conversation and its branches when no run is active.
func (c *Chat) DeleteConversation(conversationID string) error {
	svc, err := c.ready()
	if err != nil {
		return err
	}
	return svc.DeleteConversation(context.Background(), conversationID)
}

// StartRun accepts an interactive send, edit-and-send, or regenerate request.
func (c *Chat) StartRun(in agent.StartRunInput) (string, error) {
	runs, _, err := c.readyRuns()
	if err != nil {
		return "", err
	}
	// Trigger is always owned by the Go boundary, never trusted from UI input.
	in.Trigger = storage.TriggerInteractive
	return runs.StartRun(context.Background(), in)
}

// ListRunEvents replays committed run events strictly after afterSeq.
func (c *Chat) ListRunEvents(runID string, afterSeq int64) ([]storage.RunEvent, error) {
	_, store, err := c.readyRuns()
	if err != nil {
		return nil, err
	}
	events, err := store.Runs().ListEventsAfter(context.Background(), runID, afterSeq)
	if err != nil {
		return nil, err
	}
	if events == nil {
		return []storage.RunEvent{}, nil
	}
	return events, nil
}

// CancelRun requests cancellation of an active run and returns its status.
func (c *Chat) CancelRun(runID string) (storage.RunStatus, error) {
	runs, _, err := c.readyRuns()
	if err != nil {
		return "", err
	}
	return runs.CancelRun(context.Background(), runID)
}

// ResolveToolApproval submits the user's explicit choice for a pending tool approval.
func (c *Chat) ResolveToolApproval(in ResolveToolApprovalInput) error {
	runs, _, err := c.readyRuns()
	if err != nil {
		return err
	}
	caps := make([]tools.Capability, 0, len(in.Capabilities))
	for _, raw := range in.Capabilities {
		switch tools.Capability(raw) {
		case tools.CapWebSearch, tools.CapFetchContent:
			caps = append(caps, tools.Capability(raw))
		}
	}
	return runs.ResolveApproval(
		context.Background(),
		in.RunID,
		in.CallID,
		permissions.ApprovalChoice(in.Choice),
		caps,
	)
}
