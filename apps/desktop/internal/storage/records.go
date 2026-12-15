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
	ID              string
	Revision        int64
	Name            string
	Instructions    string
	DefaultModelRef string
	IsDefault       bool
	CreatedAt       time.Time
	UpdatedAt       time.Time
}

// Conversation holds metadata, selected leaf endpoint, and optimistic revision.
type Conversation struct {
	ID                  string
	BotID               string
	Title               string
	ActiveLeafMessageID *string
	SelectionRevision   int64
	NextPosition        int64
	LastActivityAt      time.Time
	CreatedAt           time.Time
}

// Message represents one immutable node in a conversation message tree.
type Message struct {
	ID                  string
	ConversationID      string
	ParentMessageID     *string
	Role                MessageRole
	Position            int64
	ProducingRunID      *string
	CompletionState     CompletionState
	LastSelectedChildID *string
	LocalEdit           *string
	Parts               []MessagePart
	CreatedAt           time.Time
}

// MessagePart is an ordered block belonging to one Message.
type MessagePart struct {
	MessageID string
	Ordinal   int
	Kind      MessagePartKind
	Content   string
}

// ProviderRecord stores provider endpoint metadata and an opaque credential ref.
type ProviderRecord struct {
	ID            string
	DisplayName   string
	Endpoint      string
	CredentialRef string
	CreatedAt     time.Time
	UpdatedAt     time.Time
}

// Run captures one durable execution started by send, edit, or regenerate.
type Run struct {
	ID                 string
	ConversationID     string
	InputMessageID     string
	ClientRequestID    string
	RequestFingerprint string
	BotID              string
	BotRevision        int64
	Trigger            RunTrigger
	ProviderID         string
	ModelID            string
	CapabilityRevision string
	Status             RunStatus
	ErrorCode          *apperr.Code
	LastSeq            int64
	PreviousRunID      *string
	CreatedAt          time.Time
	StartedAt          *time.Time
	FinishedAt         *time.Time
}

// RunEvent is one durable, monotonically sequenced update scoped to a run.
type RunEvent struct {
	RunID     string
	Seq       int64
	Kind      RunEventKind
	Payload   []byte
	CreatedAt time.Time
}
