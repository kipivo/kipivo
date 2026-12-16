package main

import (
	"context"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
)

// Conversation IDs are local checks only. The model gets just the task.
type ConversationIntentInput struct {
	CurrentID  string `json:"currentId"`
	TargetID   string `json:"targetId"`
	ProviderID string `json:"providerId"`
	ModelID    string `json:"modelId"`
	Task       string `json:"task"`
}

func (c *Chat) SuggestConversationIntent(in ConversationIntentInput) (string, error) {
	runs, store, err := c.readyRuns()
	if err != nil {
		return "ask", err
	}
	unavailable := apperr.New(apperr.CodeProviderUnavailable, "chat.intent_unavailable")
	m, ok := runs.(*agent.Manager)
	if !ok || in.CurrentID == in.TargetID {
		return "ask", unavailable
	}
	ctx := context.Background()
	if _, err := store.Conversations().Get(ctx, in.CurrentID); err != nil {
		return "ask", unavailable
	}
	if active, err := store.Runs().FindActiveByConversation(ctx, in.CurrentID); err != nil || active != nil {
		return "ask", unavailable
	}
	target, err := c.PreviewConversation(in.TargetID)
	if err != nil || target.ID != in.TargetID || target.Busy || target.Excerpt == "" {
		return "ask", unavailable
	}
	return m.SuggestIntentForConversation(ctx, in.CurrentID, in.ProviderID, in.ModelID, in.Task)
}
