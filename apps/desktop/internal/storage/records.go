// Package storage defines the local persistence records and repository
// boundaries for the desktop store (see docs/storage.md).
package storage

import (
	"time"

	"kipivo.local/desktop/internal/apperr"
)

// MessageRole identifies the author role of a persisted message.
type MessageRole string

const (
	RoleUser      MessageRole = "user"
	RoleAssistant MessageRole = "assistant"
	RoleSystem    MessageRole = "system"
)

// CompletionState tracks whether a message finished cleanly or stopped early.
type CompletionState string

const (
	CompletionPending     CompletionState = "pending"
	CompletionComplete    CompletionState = "complete"
	CompletionCancelled   CompletionState = "cancelled"
	CompletionFailed      CompletionState = "failed"
	CompletionInterrupted CompletionState = "interrupted"
)

// MessagePartKind discriminates structured blocks within one message.
type MessagePartKind string

const (
	PartKindText MessagePartKind = "text"
)

// RunStatus models the run lifecycle state machine (see docs/runtime.md).
type RunStatus string

const (
	RunStatusQueued          RunStatus = "queued"
	RunStatusRunning         RunStatus = "running"
	RunStatusWaitingApproval RunStatus = "waiting_approval"
	RunStatusBlocked         RunStatus = "blocked"
	RunStatusCompleted       RunStatus = "completed"
	RunStatusFailed          RunStatus = "failed"
	RunStatusCancelled       RunStatus = "cancelled"
	RunStatusInterrupted     RunStatus = "interrupted"
)

// IsTerminal reports whether no further transitions are valid from s.
func (s RunStatus) IsTerminal() bool {
	switch s {
	case RunStatusBlocked, RunStatusCompleted, RunStatusFailed, RunStatusCancelled, RunStatusInterrupted:
		return true
	default:
		return false
	}
}

// RunTrigger identifies what initiated a run (never trusted from UI input).
type RunTrigger string

const (
	TriggerInteractive RunTrigger = "interactive"
	TriggerScheduled   RunTrigger = "scheduled"
)

// RunEventKind identifies durable sequence-ordered events within a run.
type RunEventKind string

const (
	EventRunStarted       RunEventKind = "run.started"
	EventMessageAppended  RunEventKind = "message.appended"
	EventToolRequested    RunEventKind = "tool.requested"
	EventApprovalRequired RunEventKind = "approval.required"
	EventToolFinished     RunEventKind = "tool.finished"
	EventRunCompleted     RunEventKind = "run.completed"
	EventRunFailed        RunEventKind = "run.failed"
	EventRunCancelled     RunEventKind = "run.cancelled"
	EventRunInterrupted   RunEventKind = "run.interrupted"
)

// Bot stores profile-scoped instructions and model defaults.
type Bot struct {
	ID              string    `json:"id"`
	Revision        int64     `json:"revision"`
	Name            string    `json:"name"`
	Instructions    string    `json:"instructions"`
	DefaultModelRef string    `json:"defaultModelRef"`
	IsDefault       bool      `json:"isDefault"`
	CreatedAt       time.Time `json:"createdAt"`
	UpdatedAt       time.Time `json:"updatedAt"`
}

// Conversation holds metadata, selected leaf endpoint, and optimistic revision.
type Conversation struct {
	ID                  string    `json:"id"`
	BotID               string    `json:"botId"`
	Title               string    `json:"title"`
	ActiveLeafMessageID *string   `json:"activeLeafMessageId,omitempty"`
	SelectionRevision   int64     `json:"selectionRevision"`
	NextPosition        int64     `json:"nextPosition"`
	LastActivityAt      time.Time `json:"lastActivityAt"`
	CreatedAt           time.Time `json:"createdAt"`
}

// Message represents one immutable node in a conversation message tree.
type Message struct {
	ID                  string          `json:"id"`
	ConversationID      string          `json:"conversationId"`
	ParentMessageID     *string         `json:"parentMessageId,omitempty"`
	Role                MessageRole     `json:"role"`
	Position            int64           `json:"position"`
	ProducingRunID      *string         `json:"producingRunId,omitempty"`
	CompletionState     CompletionState `json:"completionState"`
	LastSelectedChildID *string         `json:"lastSelectedChildId,omitempty"`
	LocalEdit           *string         `json:"localEdit,omitempty"`
	Parts               []MessagePart   `json:"parts"`
	CreatedAt           time.Time       `json:"createdAt"`
}

// MessagePart is an ordered block belonging to one Message.
type MessagePart struct {
	MessageID string          `json:"messageId"`
	Ordinal   int             `json:"ordinal"`
	Kind      MessagePartKind `json:"kind"`
	Content   string          `json:"content"`
}

// ProviderRecord stores provider endpoint metadata and an opaque credential ref.
type ProviderRecord struct {
	ID            string    `json:"id"`
	DisplayName   string    `json:"displayName"`
	Endpoint      string    `json:"endpoint"`
	CredentialRef string    `json:"credentialRef"`
	CreatedAt     time.Time `json:"createdAt"`
	UpdatedAt     time.Time `json:"updatedAt"`
}

// Run captures one durable execution started by send, edit, or regenerate.
type Run struct {
	ID                 string       `json:"id"`
	ConversationID     string       `json:"conversationId"`
	InputMessageID     string       `json:"inputMessageId"`
	ClientRequestID    string       `json:"clientRequestId"`
	RequestFingerprint string       `json:"requestFingerprint"`
	BotID              string       `json:"botId"`
	BotRevision        int64        `json:"botRevision"`
	Trigger            RunTrigger   `json:"trigger"`
	ProviderID         string       `json:"providerId"`
	ModelID            string       `json:"modelId"`
	CapabilityRevision string       `json:"capabilityRevision"`
	Status             RunStatus    `json:"status"`
	ErrorCode          *apperr.Code `json:"errorCode,omitempty"`
	LastSeq            int64        `json:"lastSeq"`
	PreviousRunID      *string      `json:"previousRunId,omitempty"`
	CreatedAt          time.Time    `json:"createdAt"`
	StartedAt          *time.Time   `json:"startedAt,omitempty"`
	FinishedAt         *time.Time   `json:"finishedAt,omitempty"`
}

// RunEvent is one durable, monotonically sequenced update scoped to a run.
type RunEvent struct {
	RunID     string       `json:"runId"`
	Seq       int64        `json:"seq"`
	Kind      RunEventKind `json:"kind"`
	Payload   []byte       `json:"payload"`
	CreatedAt time.Time    `json:"createdAt"`
}
