package storage

import (
	"context"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/skills"
)

// Store owns the local database lifecycle, exclusive writer lock, and
// transactional boundaries. Concrete SQLite implementations live behind this
// interface so higher layers remain testable without CGO or disk I/O.
type Store interface {
	Skills() skills.Library
	Bots() BotRepository
	Conversations() ConversationRepository
	Messages() MessageRepository
	Runs() RunRepository
	Tasks() TaskRepository
	Providers() ProviderRepository
	Memories() MemoryRepository
	Attachments() AttachmentRepository
	Schedules() ScheduleRepository
	// WithinTx executes fn inside a single atomic write transaction.
	WithinTx(ctx context.Context, fn func(ctx context.Context, tx Tx) error) error
	Close() error
}

// Tx exposes the same repository boundaries scoped to one active transaction.
type Tx interface {
	Skills() skills.Library
	Bots() BotRepository
	Conversations() ConversationRepository
	Messages() MessageRepository
	Runs() RunRepository
	Tasks() TaskRepository
	Providers() ProviderRepository
	Memories() MemoryRepository
	Attachments() AttachmentRepository
	Schedules() ScheduleRepository
}

// BotRepository manages the profile's default Bot and later named Bots.
type BotRepository interface {
	Partners(ctx context.Context, bot string) ([]BotPartner, error)
	SetPartnership(ctx context.Context, bot, partner string, enabled bool) error
	LinkDelegation(ctx context.Context, parent, call, child string) error
	Delegation(ctx context.Context, parent, call string) (Delegation, error)
	DelegationOrigins(ctx context.Context, conversation string) (map[string]string, error)
	EnsureDefault(ctx context.Context) (Bot, error)
	Get(ctx context.Context, id string) (Bot, error)
	List(ctx context.Context) ([]Bot, error)
	ListViews(ctx context.Context, botID string) ([]BotView, error)
	Create(ctx context.Context, bot Bot) error
	Update(ctx context.Context, bot Bot) (Bot, error)
	Delete(ctx context.Context, id string) error
}

// ConversationRepository manages conversation headers and cascade deletion.
type ConversationRepository interface {
	ContextRepository
	Summary(ctx context.Context, id string) (ConversationSummary, error)
	SaveSummary(ctx context.Context, summary ConversationSummary) error
	Draft(ctx context.Context, id string) (string, error)
	SaveDraft(ctx context.Context, id, content string) error
	ClearAcceptedDraft(ctx context.Context, id, content string) error
	Create(ctx context.Context, conv Conversation) error
	Get(ctx context.Context, id string) (Conversation, error)
	GetForRun(ctx context.Context, id, runID string) (Conversation, error)
	List(ctx context.Context, cursor string, limit int) (items []Conversation, nextCursor string, err error)
	UpdateMetadata(ctx context.Context, id string, title *string, pinned *bool) (Conversation, error)
	UpdateSelection(ctx context.Context, id string, activeLeafID *string, expectedRevision int64) (newRevision int64, err error)
	Delete(ctx context.Context, id string) error
}

// MessageRepository manages the immutable parent-linked message tree.
type MessageRepository interface {
	Create(ctx context.Context, msg Message) error
	Get(ctx context.Context, id string) (Message, error)
	// NextPosition is for use in the same transaction as Create.
	NextPosition(ctx context.Context, conversationID string) (int64, error)
	ListByConversation(ctx context.Context, conversationID string) ([]Message, error)
	UpdateLastSelectedChild(ctx context.Context, messageID string, childID string) error
	SetLocalEdit(ctx context.Context, conversationID string, messageID string, content *string) error
	UpdateCompletionState(ctx context.Context, messageID string, state CompletionState) error
	AppendPart(ctx context.Context, part MessagePart) error
	Search(ctx context.Context, query string, botID string, limit int) ([]SearchHit, error)
}

// MemoryRepository manages explicit Bot-scoped memory notes.
type MemoryRepository interface {
	ListByBot(ctx context.Context, botID string) ([]BotMemory, error)
	Create(ctx context.Context, mem BotMemory) error
	Delete(ctx context.Context, botID string, memoryID string) error
}

// AttachmentRepository manages Bot- and conversation-scoped managed attachments.
type AttachmentRepository interface {
	ListByConversation(ctx context.Context, conversationID string) ([]Attachment, error)
	Create(ctx context.Context, att Attachment) error
	Delete(ctx context.Context, conversationID string, attachmentID string) (Attachment, error)
	PendingCleanupCount(ctx context.Context) (int, error)
	ListPendingCleanups(ctx context.Context) ([]PendingFileCleanup, error)
	CountByStoragePath(ctx context.Context, storagePath string) (int, error)
	MarkCleanupDone(ctx context.Context, id string) error
	MarkCleanupFailed(ctx context.Context, id string, errMsg string) error
}

// ScheduleRepository keeps versioned schedules, command receipts and their occurrences.
type ScheduleRepository interface {
	LinkRetry(ctx context.Context, scheduleID, originalID, attemptID string) error
	Create(ctx context.Context, s Schedule) error
	Get(ctx context.Context, id string) (Schedule, error)
	Definition(ctx context.Context, id string, revision int64) (Schedule, error)
	Replace(ctx context.Context, s Schedule) error
	Receipt(ctx context.Context, requestID string) (ScheduleReceipt, error)
	SaveReceipt(ctx context.Context, receipt ScheduleReceipt) error
	List(ctx context.Context) ([]Schedule, error)
	ListSummaries(ctx context.Context, expanded []string, focus string) ([]ScheduleSummary, error)
	ListDue(ctx context.Context, now time.Time) ([]Schedule, error)
	SetEnabled(ctx context.Context, id string, enabled bool, nextRunAt time.Time) (Schedule, error)
	NextDue(ctx context.Context) (time.Time, error)
	Advance(ctx context.Context, current Schedule, state string, next time.Time, slots int64, last *time.Time) error
	LinkConversation(ctx context.Context, id string, conversationID string) error
	Busy(ctx context.Context, scheduleID string) (bool, error)
	Occurrence(ctx context.Context, id string) (ScheduleOccurrence, error)
	OpenOccurrences(ctx context.Context, after string) ([]ScheduleOccurrence, error)
	LinkExecution(ctx context.Context, occurrenceID, conversationID, runID string) error
	Delete(ctx context.Context, id string) error
	CreateOccurrence(ctx context.Context, occ ScheduleOccurrence) (created bool, err error)
	UpdateOccurrence(ctx context.Context, id string, status OccurrenceStatus, runID *string, errCode *apperr.Code, reason string) error
	IsRunningOccurrence(ctx context.Context, occurrenceID, runID string) (bool, error)
	ListOccurrences(ctx context.Context, scheduleID string, limit int) ([]ScheduleOccurrence, error)
}

// RunRepository manages durable runs, request deduplication, and event logs.
type RunRepository interface {
	Create(ctx context.Context, run Run) error
	Get(ctx context.Context, id string) (Run, error)
	FindByClientRequest(ctx context.Context, clientRequestID string) (*Run, error)
	FindActiveByConversation(ctx context.Context, conversationID string) (*Run, error)
	ListActive(ctx context.Context) ([]Run, error)
	ListUnattachedTerminalByInput(ctx context.Context, inputMessageIDs []string) ([]Run, error)
	UpdateStatus(ctx context.Context, runID string, from RunStatus, to RunStatus, errCode *string) error
	AppendEvent(ctx context.Context, event RunEvent) error
	ListEventsAfter(ctx context.Context, runID string, afterSeq int64) ([]RunEvent, error)
	ReplayChunk(ctx context.Context, runID string, afterSeq int64) ([]RunEvent, error)
	SnapshotEvents(ctx context.Context, runID string) ([]RunEvent, error)
	// Chat controls and replay share the same visibility boundary.
	CheckChatRun(ctx context.Context, runID string) error
	EventPage(ctx context.Context, runID string, after int64) (RunEventPage, error)
}

// ModelSettings holds settings for one model on one provider. A zero
// MaxOutputTokens selects the provider default even with other overrides.
type ModelSettings struct {
	TokenCounter    string `json:"tokenCounter,omitempty"`
	ProviderID      string `json:"providerId"`
	ModelID         string `json:"modelId"`
	ContextWindow   int    `json:"contextWindow"`
	MaxOutputTokens int    `json:"maxOutputTokens"`
	ToolCalls       bool   `json:"toolCalls"`
}

type ProviderRepository interface {
	SearchVersion(ctx context.Context) (string, error)
	CacheToolModels(ctx context.Context, providerID, credentialRef string, models []string) error
	AdvertisesTools(ctx context.Context, providerID, modelID string) (bool, error)
	ModelCatalog(ctx context.Context, providerID, modelID string) (ModelCatalogEntry, error)
	ListModelCatalog(ctx context.Context, providerID string) ([]ModelCatalogEntry, error)
	ReplaceModelCatalog(ctx context.Context, providerID, credentialRef string, models []ModelCatalogEntry) error
	ModelSettings(ctx context.Context, providerID, modelID string) (ModelSettings, error)
	SaveModelSettings(ctx context.Context, m ModelSettings) error
	Upsert(ctx context.Context, record ProviderRecord) error
	Get(ctx context.Context, id string) (ProviderRecord, error)
	List(ctx context.Context) ([]ProviderRecord, error)
	Delete(ctx context.Context, id string) error
}
