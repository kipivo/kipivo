// Package chat owns conversation commands, snapshot queries, and message branch
// traversal (see ARCHITECTURE.md, docs/conversations.md, and docs/runtime.md).
package chat

import (
	"context"
	"time"

	"kipivo.local/kipivo/internal/storage"
)

// BranchSelectionMode distinguishes restoring a sibling subtree from explicitly
// selecting an ancestor endpoint to fork under it.
type BranchSelectionMode string

const (
	BranchSelectRestoreSubtree BranchSelectionMode = "restore_subtree"
	BranchSelectExactEndpoint  BranchSelectionMode = "exact_endpoint"
)

// CreateInput requests a new conversation under an explicit or default Bot.
type CreateInput struct {
	BotID string `json:"botId,omitempty"`
	Title string `json:"title,omitempty"`
}

// ListInput pages conversation summaries ordered by last activity.
type ListInput struct {
	Cursor string `json:"cursor,omitempty"`
	Limit  int    `json:"limit,omitempty"`
}

// Summary is a lightweight item for conversation lists.
type Summary struct {
	ActiveStatus   storage.RunStatus `json:"activeStatus,omitempty"`
	ID             string            `json:"id"`
	BotID          string            `json:"botId"`
	Title          string            `json:"title"`
	PinnedAt       *time.Time        `json:"pinnedAt,omitempty"`
	LastActivityAt time.Time         `json:"lastActivityAt"`
}

// ListResult returns a bounded page of conversation summaries.
type ListResult struct {
	PendingFiles *int      `json:"pendingFiles,omitempty"`
	Items        []Summary `json:"items"`
	NextCursor   string    `json:"nextCursor,omitempty"`
}

// SiblingInfo describes sibling versions sharing the same parent node.
type SiblingInfo struct {
	MessageID  string   `json:"messageId"`
	SiblingIDs []string `json:"siblingIds"`
	Index      int      `json:"index"`
}

// ComposerState is restored once on open. Run refreshes omit drafts and attachments.
type ComposerState struct {
	Draft       string               `json:"draft"`
	Attachments []storage.Attachment `json:"attachments"`
}

// Snapshot is the atomic view of a conversation's selected path and active state.
type Snapshot struct {
	ScheduleProposalID     string               `json:"scheduleProposalId,omitempty"`
	Composer               *ComposerState       `json:"composer,omitempty"`
	DelegatedFrom          string               `json:"delegatedFrom,omitempty"`
	Conversation           storage.Conversation `json:"conversation"`
	SelectedPath           []storage.Message    `json:"selectedPath"`
	Siblings               []SiblingInfo        `json:"siblings"`
	ActiveRun              *storage.Run         `json:"activeRun,omitempty"`
	UnattachedTerminalRuns []storage.Run        `json:"unattachedTerminalRuns,omitempty"`
	OutputLimits           map[string]int       `json:"outputLimits,omitempty"`
	ToolEvents             []storage.RunEvent   `json:"toolEvents,omitempty"`
	CursorSeq              int64                `json:"cursorSeq"`
}

// SelectBranchInput switches the active leaf using optimistic revision checks.
type SelectBranchInput struct {
	ConversationID   string              `json:"conversationId"`
	TargetMessageID  string              `json:"targetMessageId"`
	Mode             BranchSelectionMode `json:"mode"`
	ExpectedRevision int64               `json:"expectedRevision"`
}

// SaveLocalAnswerEditInput sets or clears (when Content is nil) an assistant
// message's local display overlay without mutating generated parts.
type SaveLocalAnswerEditInput struct {
	ConversationID string  `json:"conversationId"`
	MessageID      string  `json:"messageId"`
	Content        *string `json:"content"`
}

// UpdateConversationInput changes the specified sidebar metadata together.
type UpdateConversationInput struct {
	ConversationID string  `json:"conversationId"`
	Title          *string `json:"title,omitempty"`
	Pinned         *bool   `json:"pinned,omitempty"`
}

// BulkDeleteConversationsInput deletes a set of idle conversations, skipping active ones.
type BulkDeleteConversationsInput struct {
	ConversationIDs []string `json:"conversationIds"`
}

// BulkDeleteConversationsResult summarizes which conversations were deleted vs skipped.
type BulkDeleteConversationsResult struct {
	PendingFiles     *int     `json:"pendingFiles,omitempty"`
	DeletedIDs       []string `json:"deletedIds"`
	SkippedActiveIDs []string `json:"skippedActiveIds"`
}

// Service defines the conversation command and query boundary invoked by the
// desktop bridge (kept independent of MyGo types).
type Service interface {
	CreateConversation(ctx context.Context, in CreateInput) (storage.Conversation, error)
	ListConversations(ctx context.Context, in ListInput) (ListResult, error)
	GetConversation(ctx context.Context, conversationID string) (Snapshot, error)
	OpenConversation(ctx context.Context, conversationID string) (Snapshot, error)
	UpdateConversation(ctx context.Context, in UpdateConversationInput) (storage.Conversation, error)
	SelectBranch(ctx context.Context, in SelectBranchInput) (Snapshot, error)
	SaveLocalAnswerEdit(ctx context.Context, in SaveLocalAnswerEditInput) (Snapshot, error)
	SaveDraft(ctx context.Context, conversationID, content string) error
	DeleteConversation(ctx context.Context, conversationID string) error
	BulkDeleteConversations(ctx context.Context, in BulkDeleteConversationsInput) (BulkDeleteConversationsResult, error)
}
