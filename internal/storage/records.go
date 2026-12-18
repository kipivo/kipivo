// Package storage defines the local persistence records and repository
// boundaries for the desktop store (see docs/storage.md).
package storage

import (
	"time"
	"unicode/utf8"

	"kipivo.local/kipivo/internal/apperr"
)

// TruncateUTF8 truncates s to at most maxBytes without splitting a multi-byte UTF-8 rune.
func TruncateUTF8(s string, maxBytes int) (excerpt string, truncated bool, omittedBytes int) {
	if maxBytes <= 0 {
		return "", len(s) > 0, len(s)
	}
	if len(s) <= maxBytes {
		return s, false, 0
	}
	cut := 0
	for i := 0; i < len(s); {
		_, size := utf8.DecodeRuneInString(s[i:])
		if size <= 0 || i+size > maxBytes {
			break
		}
		i += size
		cut = i
	}
	return s[:cut], true, len(s) - cut
}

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
	EventUsage            RunEventKind = "run.usage"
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

// BotPartner is the public routing profile. It excludes private instructions and memory.
type BotPartner struct {
	ID, Name, Specialty, DefaultModelRef, Activation string
	Revision                                         int64
}

type Delegation struct {
	ConversationID string    `json:"conversationId"`
	RunID          string    `json:"runId"`
	Status         RunStatus `json:"status"`
}

// Bot stores profile-scoped instructions and model defaults.
type Bot struct {
	Specialty       string    `json:"specialty"`
	ID              string    `json:"id"`
	Revision        int64     `json:"revision"`
	Name            string    `json:"name"`
	Instructions    string    `json:"instructions"`
	DefaultModelRef string    `json:"defaultModelRef"`
	IsDefault       bool      `json:"isDefault"`
	CreatedAt       time.Time `json:"createdAt"`
	UpdatedAt       time.Time `json:"updatedAt"`
}

// BotView combines a Bot profile with its independent interactive and scheduled web grants.
type BotView struct {
	Specialty             string    `json:"specialty"`
	PartnerIDs            []string  `json:"partnerIds"`
	ID                    string    `json:"id"`
	Revision              int64     `json:"revision"`
	Name                  string    `json:"name"`
	Instructions          string    `json:"instructions"`
	DefaultModelRef       string    `json:"defaultModelRef"`
	IsDefault             bool      `json:"isDefault"`
	WebSearch             bool      `json:"webSearch"`
	FetchContent          bool      `json:"fetchContent"`
	ScheduledWebSearch    bool      `json:"scheduledWebSearch"`
	ScheduledFetchContent bool      `json:"scheduledFetchContent"`
	CreatedAt             time.Time `json:"createdAt"`
	UpdatedAt             time.Time `json:"updatedAt"`
}

// Conversation holds metadata, selected leaf endpoint, and optimistic revision.
type Conversation struct {
	ID                  string     `json:"id"`
	BotID               string     `json:"botId"`
	Title               string     `json:"title"`
	PinnedAt            *time.Time `json:"pinnedAt,omitempty"`
	ActiveLeafMessageID *string    `json:"activeLeafMessageId,omitempty"`
	SelectionRevision   int64      `json:"selectionRevision"`
	NextPosition        int64      `json:"nextPosition"`
	LastActivityAt      time.Time  `json:"lastActivityAt"`
	CreatedAt           time.Time  `json:"createdAt"`
}

// ConversationSummary is a disposable cache of an immutable ancestor prefix.
// EndMessageID and the parent links identify its sources. Fingerprint verifies
// their ordered IDs and contents against the selected path before reuse.
type ConversationSummary struct {
	ConversationID string
	EndMessageID   string
	MessageCount   int
	BotRevision    int64
	ProviderID     string
	ModelID        string
	Version        int
	Fingerprint    string
	Text           string
}

// Message represents one immutable node in a conversation message tree.
type Message struct {
	DelegatedFrom       string          `json:"delegatedFrom,omitempty"`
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

// ModelCatalogEntry stores normalized metadata discovered for one provider model.
// It never contains the provider response body or credentials.
type ModelCatalogEntry struct {
	ProviderID       string    `json:"providerId"`
	ModelID          string    `json:"modelId"`
	DisplayName      string    `json:"displayName"`
	ContextWindow    int       `json:"contextWindow"`
	MaxOutputTokens  int       `json:"maxOutputTokens"`
	ToolCalls        bool      `json:"toolCalls"`
	Streaming        bool      `json:"streaming"`
	Vision           bool      `json:"vision"`
	Reasoning        bool      `json:"reasoning"`
	StructuredOutput bool      `json:"structuredOutput"`
	TokenCounter     string    `json:"tokenCounter,omitempty"`
	Source           string    `json:"source"`
	FetchedAt        time.Time `json:"fetchedAt"`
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

// RunEventPage is a contiguous slice of one run. Reset requires a snapshot.
type RunEventPage struct {
	Events            []RunEvent `json:"events"`
	LastSeq           int64      `json:"lastSeq"`
	SelectionRevision int64      `json:"selectionRevision"`
	Status            RunStatus  `json:"status"`
	Reset             bool       `json:"reset"`
}

// SearchHit is one local full-text search result from SQLite FTS5.
type SearchHit struct {
	MessageID         string      `json:"messageId"`
	ConversationID    string      `json:"conversationId"`
	ConversationTitle string      `json:"conversationTitle"`
	BotID             string      `json:"botId"`
	Role              MessageRole `json:"role"`
	Snippet           string      `json:"snippet"`
	CreatedAt         time.Time   `json:"createdAt"`
}

// BotMemory is an explicit user-managed memory note strictly isolated to one Bot.
type BotMemory struct {
	SourceMessageID string    `json:"sourceMessageId,omitempty"`
	ReplacesID      string    `json:"replacesId,omitempty"`
	ID              string    `json:"id"`
	BotID           string    `json:"botId"`
	Content         string    `json:"content"`
	CreatedAt       time.Time `json:"createdAt"`
	UpdatedAt       time.Time `json:"updatedAt"`
}

// Attachment stores metadata for a managed local file copy isolated to one Bot & conversation.
type Attachment struct {
	ID             string    `json:"id"`
	BotID          string    `json:"botId"`
	ConversationID string    `json:"conversationId"`
	Name           string    `json:"name"`
	MimeType       string    `json:"mimeType"`
	SizeBytes      int64     `json:"sizeBytes"`
	SHA256         string    `json:"sha256"`
	StoragePath    string    `json:"-"`
	Excerpt        string    `json:"-"`
	CreatedAt      time.Time `json:"createdAt"`
}

// PendingFileCleanup tracks an unlinked managed copy whose disk removal is pending or failed.
type PendingFileCleanup struct {
	ID          string    `json:"id"`
	StoragePath string    `json:"storagePath"`
	Attempts    int       `json:"attempts"`
	LastError   string    `json:"lastError,omitempty"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

// MissedRunPolicy controls what happens when a schedule wakes up past a due window.
type MissedRunPolicy string

const (
	MissedSkip    MissedRunPolicy = "skip"
	MissedRunOnce MissedRunPolicy = "run_once"
)

// OccurrenceStatus tracks the lifecycle of one scheduled occurrence.
type OccurrenceStatus string

const (
	OccurrencePending   OccurrenceStatus = "pending"
	OccurrenceRunning   OccurrenceStatus = "running"
	OccurrenceCompleted OccurrenceStatus = "completed"
	OccurrenceBlocked   OccurrenceStatus = "blocked"
	OccurrenceFailed    OccurrenceStatus = "failed"
	OccurrenceSkipped   OccurrenceStatus = "skipped"
	OccurrenceCancelled OccurrenceStatus = "cancelled"
)

const (
	ScheduleActive    = "active"
	SchedulePaused    = "paused"
	ScheduleConsumed  = "consumed"
	ScheduleCancelled = "cancelled"
	ActionLegacy      = "legacy"
	ActionReminder    = "local.reminder"
	ActionClock       = "local.clock"
	ActionPrompt      = "agent.prompt"
)

// ScheduleRule is the canonical timing intent. UTC milliseconds are safe
// integers in JS throughout the supported range of calendar dates.
type ScheduleRule struct {
	Kind            string `json:"kind"`
	FirstMS         int64  `json:"firstMs,omitempty"`
	IntervalSeconds int64  `json:"intervalSeconds,omitempty"`
	Frequency       string `json:"frequency,omitempty"`
	Weekdays        []int  `json:"weekdays,omitempty"`
	MonthDay        int    `json:"monthDay,omitempty"`
	Clock           string `json:"clock,omitempty"`
	Count           int64  `json:"count,omitempty"`
	UntilMS         int64  `json:"untilMs,omitempty"`
}

// Schedule separates the source chat from the legacy execution conversation.
type Schedule struct {
	OriginConversationID string          `json:"originConversationId,omitempty"`
	Revision             int64           `json:"revision"`
	State                string          `json:"state"`
	Action               string          `json:"action"`
	Rule                 ScheduleRule    `json:"rule"`
	Slots                int64           `json:"slots"`
	TokenLimit           int             `json:"tokenLimit,omitempty"`
	RequireSearch        bool            `json:"requireSearch,omitempty"`
	ConfigHash           string          `json:"-"`
	ID                   string          `json:"id"`
	BotID                string          `json:"botId"`
	ConversationID       *string         `json:"conversationId,omitempty"`
	Name                 string          `json:"name"`
	CronExpr             string          `json:"cronExpr"`
	Timezone             string          `json:"timezone"`
	Prompt               string          `json:"prompt"`
	ProviderID           string          `json:"providerId"`
	ModelID              string          `json:"modelId"`
	MissedPolicy         MissedRunPolicy `json:"missedPolicy"`
	Enabled              bool            `json:"enabled"`
	NextRunAt            time.Time       `json:"nextRunAt"`
	LastRunAt            *time.Time      `json:"lastRunAt,omitempty"`
	CreatedAt            time.Time       `json:"createdAt"`
	UpdatedAt            time.Time       `json:"updatedAt"`
}

// ScheduleSummary omits prompts and only includes history for visible rows.
type ScheduleSummary struct {
	Revision     int64                `json:"revision"`
	State        string               `json:"state"`
	Action       string               `json:"action"`
	Rule         ScheduleRule         `json:"rule"`
	Slots        int64                `json:"slots"`
	ID           string               `json:"id"`
	Name         string               `json:"name"`
	CronExpr     string               `json:"cronExpr"`
	Timezone     string               `json:"timezone"`
	Enabled      bool                 `json:"enabled"`
	NextRunAt    time.Time            `json:"nextRunAt"`
	LatestStatus OccurrenceStatus     `json:"latestStatus,omitempty"`
	Focused      bool                 `json:"focused,omitempty"`
	History      []ScheduleOccurrence `json:"history,omitempty"`
}

// ScheduleOccurrence records one deduplicated scheduled execution attempt.
type ScheduleOccurrence struct {
	Revision     int64            `json:"revision"`
	Kind         string           `json:"kind"`
	Coalesced    int64            `json:"coalesced"`
	Result       string           `json:"result,omitempty"`
	Unread       bool             `json:"unread"`
	StartedAt    *time.Time       `json:"startedAt,omitempty"`
	FinishedAt   *time.Time       `json:"finishedAt,omitempty"`
	RetryOf      string           `json:"retryOf,omitempty"`
	Retried      bool             `json:"retried,omitempty"`
	ID           string           `json:"id"`
	ScheduleID   string           `json:"scheduleId"`
	ScheduledFor time.Time        `json:"scheduledFor"`
	Status       OccurrenceStatus `json:"status"`
	RunID        *string          `json:"runId,omitempty"`
	ErrorCode    *apperr.Code     `json:"errorCode,omitempty"`
	Reason       string           `json:"reason,omitempty"`
	CreatedAt    time.Time        `json:"createdAt"`
	UpdatedAt    time.Time        `json:"updatedAt"`
}

// ScheduleReceipt identifies a committed command, independent of delivery.
type ScheduleReceipt struct {
	RequestID    string `json:"requestId"`
	ReviewID     string `json:"reviewId,omitempty"`
	Operation    string `json:"operation"`
	Fingerprint  string `json:"-"`
	ScheduleID   string `json:"scheduleId"`
	OccurrenceID string `json:"occurrenceId,omitempty"`
	Revision     int64  `json:"revision"`
	DueMS        int64  `json:"dueMs,omitempty"`
}
