package main

import (
	"context"
	"encoding/json"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/storage"
)

type ConversationRef struct {
	ConversationID string `json:"conversationId"`
}

type ConversationLookup struct {
	ConversationRef
	WithComposer bool `json:"withComposer"`
}

type RunReceiptQuery struct {
	ConversationRef
	ClientRequestID string `json:"clientRequestId"`
}

type ContextQuery struct {
	Editing          bool   `json:"editing,omitempty"`
	ScheduleTimezone string `json:"scheduleTimezone,omitempty"`
	ConversationRef
	ProviderID string `json:"providerId"`
	ModelID    string `json:"modelId"`
	Draft      string `json:"draft"`
}

type RunCapabilitiesQuery struct {
	BotID            string `json:"botId"`
	ProviderID       string `json:"providerId"`
	ModelID          string `json:"modelId"`
	ScheduleTimezone string `json:"scheduleTimezone,omitempty"`
}

type CallListQuery struct {
	ConversationRef
	Before string `json:"before,omitempty"`
}

type CallQuery struct {
	ConversationRef
	CallID string `json:"callId"`
}

type NoArguments struct{}

type ChatQuery struct {
	Unknown      map[string]json.RawMessage `json:",embed"`
	List         *chat.ListInput            `json:"conversation.list,omitzero"`
	Get          *ConversationLookup        `json:"conversation.get,omitzero"`
	Receipt      *RunReceiptQuery           `json:"run.receipt,omitzero"`
	Capabilities *RunCapabilitiesQuery      `json:"run.capabilities,omitzero"`
	Search       *SearchMessagesInput       `json:"messages.search,omitzero"`
	Preview      *ConversationRef           `json:"conversation.preview,omitzero"`
	Context      *ContextQuery              `json:"context.preview,omitzero"`
	Calls        *CallListQuery             `json:"model.calls,omitzero"`
	Call         *CallQuery                 `json:"model.call,omitzero"`
	Limits       *NoArguments               `json:"model.limits,omitzero"`
}

type ChatQueryResult struct {
	List         *chat.ListResult            `json:"conversation.list,omitzero"`
	Get          *chat.Snapshot              `json:"conversation.get,omitzero"`
	Receipt      *string                     `json:"run.receipt,omitzero"`
	Capabilities *agent.ComposerCapabilities `json:"run.capabilities,omitzero"`
	Search       []storage.SearchHit         `json:"messages.search,omitzero"`
	Preview      *ConversationPreview        `json:"conversation.preview,omitzero"`
	Context      *agent.ContextPreview       `json:"context.preview,omitzero"`
	Calls        *storage.CallPage           `json:"model.calls,omitzero"`
	Call         *storage.ModelCall          `json:"model.call,omitzero"`
	Limits       *agent.Limits               `json:"model.limits,omitzero"`
}

// Query performs one local lookup. Only a model.call request includes the
// detailed context snapshot of a particular call.
func (c *Chat) Query(ctx context.Context, q ChatQuery) (ChatQueryResult, error) {
	runs, store, err := c.readyRuns()
	if err != nil {
		return ChatQueryResult{}, err
	}
	if len(q.Unknown) != 0 || !exactlyOne(
		q.List != nil, q.Get != nil, q.Receipt != nil, q.Capabilities != nil,
		q.Search != nil, q.Preview != nil, q.Context != nil,
		q.Calls != nil, q.Call != nil, q.Limits != nil,
	) {
		return ChatQueryResult{}, invalidOperation()
	}
	if err := ctx.Err(); err != nil {
		return ChatQueryResult{}, err
	}
	var out ChatQueryResult
	switch {
	case q.List != nil:
		out.List, err = resultOf(c.listConversations(ctx, *q.List))
	case q.Get != nil:
		out.Get, err = resultOf(c.getConversation(ctx, q.Get.ConversationID, q.Get.WithComposer))
	case q.Receipt != nil:
		out.Receipt, err = resultOf(c.acceptedRun(ctx, q.Receipt.ConversationID, q.Receipt.ClientRequestID))
	case q.Capabilities != nil:
		in := q.Capabilities
		bot, e := botView(ctx, store.Bots(), in.BotID)
		if e != nil {
			return out, e
		}
		out.Capabilities, err = resultOf(runs.ResolveRunCapabilities(ctx, bot, in.ProviderID, in.ModelID, in.ScheduleTimezone))
	case q.Search != nil:
		in := q.Search
		out.Search, err = store.Messages().Search(ctx, in.Query, in.BotID, in.Limit)
		if err == nil && out.Search == nil {
			out.Search = []storage.SearchHit{}
		}
	case q.Preview != nil:
		out.Preview, err = resultOf(c.previewConversation(ctx, q.Preview.ConversationID))
	case q.Context != nil:
		out.Context, err = resultOf(c.previewContext(ctx, *q.Context))
	case q.Calls != nil:
		in := q.Calls
		if _, err = store.Conversations().Get(ctx, in.ConversationID); err == nil {
			out.Calls, err = resultOf(store.Conversations().CallPage(ctx, in.ConversationID, in.Before))
		}
	case q.Call != nil:
		out.Call, err = resultOf(store.Conversations().Call(ctx, q.Call.ConversationID, q.Call.CallID))
	case q.Limits != nil:
		out.Limits = new(runs.Limits())
	}
	if err != nil {
		return ChatQueryResult{}, err
	}
	return out, nil
}

type DraftSave struct {
	ConversationRef
	Content *string `json:"content"`
}

type AttachmentRemoval struct {
	ConversationRef
	AttachmentID string `json:"attachmentId"`
}

type RunCancellation struct {
	Unknown map[string]json.RawMessage `json:",embed"`
	RunID   string                     `json:"runId"`
}

type BranchCancellation struct {
	Unknown map[string]json.RawMessage `json:",embed"`
	RunID   string                     `json:"runId"`
	CallID  string                     `json:"callId"`
}

type ChatCommand struct {
	Unknown      map[string]json.RawMessage     `json:",embed"`
	Create       *chat.CreateInput              `json:"conversation.create,omitzero"`
	Select       *chat.SelectBranchInput        `json:"branch.select,omitzero"`
	Intent       *ConversationIntentInput       `json:"conversation.intent,omitzero"`
	Update       *chat.UpdateConversationInput  `json:"conversation.update,omitzero"`
	Edit         *chat.SaveLocalAnswerEditInput `json:"answer.edit,omitzero"`
	Draft        *DraftSave                     `json:"draft.save,omitzero"`
	Add          *AddTextAttachmentInput        `json:"attachment.add,omitzero"`
	Remove       *AttachmentRemoval             `json:"attachment.remove,omitzero"`
	Cleanup      *NoArguments                   `json:"cleanup.retry,omitzero"`
	Configure    *agent.Limits                  `json:"model.configure,omitzero"`
	CancelRun    *RunCancellation               `json:"run.cancel,omitzero"`
	CancelBranch *BranchCancellation            `json:"branch.cancel,omitzero"`
}

type ChatCommandResult struct {
	Create       *chat.Snapshot        `json:"conversation.create,omitzero"`
	Select       *chat.Snapshot        `json:"branch.select,omitzero"`
	Intent       *string               `json:"conversation.intent,omitzero"`
	Update       *storage.Conversation `json:"conversation.update,omitzero"`
	Edit         *chat.Snapshot        `json:"answer.edit,omitzero"`
	Draft        *bool                 `json:"draft.save,omitzero"`
	Add          *storage.Attachment   `json:"attachment.add,omitzero"`
	Remove       *FileCleanupState     `json:"attachment.remove,omitzero"`
	Cleanup      *int                  `json:"cleanup.retry,omitzero"`
	Configure    *bool                 `json:"model.configure,omitzero"`
	CancelRun    *storage.RunStatus    `json:"run.cancel,omitzero"`
	CancelBranch *bool                 `json:"branch.cancel,omitzero"`
}

// Invoke never infers a broader cancellation from a missing call ID.
func (c *Chat) Invoke(ctx context.Context, cmd ChatCommand) (ChatCommandResult, error) {
	if len(cmd.Unknown) != 0 || !exactlyOne(
		cmd.Create != nil, cmd.Select != nil, cmd.Intent != nil,
		cmd.Update != nil, cmd.Edit != nil, cmd.Draft != nil,
		cmd.Add != nil, cmd.Remove != nil, cmd.Cleanup != nil,
		cmd.Configure != nil, cmd.CancelRun != nil, cmd.CancelBranch != nil,
	) {
		return ChatCommandResult{}, invalidOperation()
	}
	var out ChatCommandResult
	var err error
	switch {
	case cmd.Create != nil:
		out.Create, err = resultOf(c.createConversation(*cmd.Create))
	case cmd.Select != nil:
		out.Select, err = resultOf(c.selectBranch(*cmd.Select))
	case cmd.Intent != nil:
		out.Intent, err = resultOf(c.suggestConversationIntent(ctx, *cmd.Intent))
	case cmd.Update != nil:
		out.Update, err = resultOf(c.updateConversation(*cmd.Update))
	case cmd.Edit != nil:
		out.Edit, err = resultOf(c.saveLocalAnswerEdit(*cmd.Edit))
	case cmd.Draft != nil && cmd.Draft.Content != nil:
		out.Draft, err = resultOf(true, c.saveDraft(cmd.Draft.ConversationID, *cmd.Draft.Content))
	case cmd.Add != nil:
		out.Add, err = resultOf(c.addTextAttachment(*cmd.Add))
	case cmd.Remove != nil:
		out.Remove, err = resultOf(c.deleteAttachment(cmd.Remove.ConversationID, cmd.Remove.AttachmentID))
	case cmd.Cleanup != nil:
		out.Cleanup, err = resultOf(c.retryPendingFileCleanups())
	case cmd.CancelRun != nil && len(cmd.CancelRun.Unknown) == 0 && cmd.CancelRun.RunID != "":
		out.CancelRun, err = resultOf(c.cancelRun(ctx, cmd.CancelRun.RunID))
	case cmd.CancelBranch != nil:
		in := cmd.CancelBranch
		if len(in.Unknown) != 0 || in.RunID == "" || in.CallID == "" {
			return ChatCommandResult{}, invalidOperation()
		}
		runs, e := c.chatRun(ctx, in.RunID)
		if e != nil {
			return ChatCommandResult{}, e
		}
		out.CancelBranch, err = resultOf(true, runs.CancelBranch(in.RunID, in.CallID))
	case cmd.Configure != nil:
		runs, _, e := c.readyRuns()
		if e != nil {
			return ChatCommandResult{}, e
		}
		out.Configure, err = resultOf(true, runs.SetLimits(*cmd.Configure))
	default:
		return ChatCommandResult{}, invalidOperation()
	}
	if err != nil {
		return ChatCommandResult{}, err
	}
	if c.changed != nil && (cmd.Create != nil || cmd.Update != nil || cmd.Select != nil) {
		c.changed()
	}
	return out, nil
}
