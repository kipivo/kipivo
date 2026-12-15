package main

import (
	"context"

	"kipivo.local/desktop/internal/apperr"
	"kipivo.local/desktop/internal/chat"
	"kipivo.local/desktop/internal/storage"
)

// Chat exposes local conversation operations over the MyGo bridge.
type Chat struct {
	service chat.Service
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
