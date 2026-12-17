package storage

import (
	"context"
	"time"
)

// ContextSnapshot is a manifest of the actual bounded request. Never store the
// serialized request, instructions, tool arguments, or excerpts here.
type ContextSnapshot struct {
	SkillActivations   []string `json:"-"` // Live skill grants are never persisted in call records.
	Counter            string   `json:"counter,omitempty"`
	PlanView           string   `json:"planView,omitempty"`
	InputCapacity      int      `json:"inputCapacity"`
	MemoryOmitted      int      `json:"memoryOmitted"`
	AttachmentOmitted  int      `json:"attachmentOmitted"`
	AttachmentTrimmed  int      `json:"attachmentTrimmed"`
	SkillName          string   `json:"skillName,omitempty"`
	SkillVersion       string   `json:"skillVersion,omitempty"`
	CapabilityRevision string   `json:"capabilityRevision,omitempty"`
	ToolCallIDs        []string `json:"toolCallIds,omitempty"`
	MessageIDs         []string `json:"messageIds,omitempty"`
	Omitted            int      `json:"omitted"`
	SummaryEndID       string   `json:"summaryEndId,omitempty"`
	SummaryCount       int      `json:"summaryCount"`
	SummaryFingerprint string   `json:"summaryFingerprint,omitempty"`
	BotRevision        int64    `json:"botRevision"`
	PlanRevision       int64    `json:"planRevision"`
	PlanAnchor         string   `json:"planAnchor,omitempty"`
	MemoryIDs          []string `json:"memoryIds,omitempty"`
	AttachmentIDs      []string `json:"attachmentIds,omitempty"`
	Tools              []string `json:"tools,omitempty"`
	ToolResults        int      `json:"toolResults"`
	EstimatedInput     int      `json:"estimatedInput"`
	MaxOutput          int      `json:"maxOutput"`
	Window             int      `json:"window"`
}

type ModelCall struct {
	FinalMessageID         string          `json:"finalMessageId,omitempty"`
	FirstPart              int             `json:"firstPart"`
	PartCount              int             `json:"partCount"`
	ProposedToolIDs        []string        `json:"proposedToolIds,omitempty"`
	ID                     string          `json:"id"`
	ConversationID         string          `json:"conversationId"`
	RunID                  string          `json:"runId,omitempty"`
	MessageID              string          `json:"messageId,omitempty"`
	ProviderID             string          `json:"providerId"`
	ModelID                string          `json:"modelId"`
	ProviderRequestID      string          `json:"providerRequestId,omitempty"`
	ProviderMessageID      string          `json:"providerMessageId,omitempty"`
	ProviderConversationID string          `json:"providerConversationId,omitempty"`
	Kind                   string          `json:"kind"`
	Step                   int             `json:"step"`
	Status                 string          `json:"status"`
	ErrorCode              string          `json:"errorCode,omitempty"`
	InputTokens            *int            `json:"inputTokens,omitempty"`
	OutputTokens           *int            `json:"outputTokens,omitempty"`
	Estimated              bool            `json:"estimated"`
	CreatedAt              time.Time       `json:"createdAt"`
	DurationMS             int64           `json:"durationMs"`
	Snapshot               ContextSnapshot `json:"snapshot"`
}

type CallPage struct {
	Items []CallHeader `json:"items"`
	Next  string       `json:"next"`
}

type CallHeader struct {
	ID           string    `json:"id"`
	ModelID      string    `json:"modelId"`
	Kind         string    `json:"kind"`
	Status       string    `json:"status"`
	CreatedAt    time.Time `json:"createdAt"`
	DurationMS   int64     `json:"durationMs"`
	InputTokens  *int      `json:"inputTokens,omitempty"`
	OutputTokens *int      `json:"outputTokens,omitempty"`
	Estimated    bool      `json:"estimated"`
}

type PlanStep struct {
	DependsOn  []int  `json:"dependsOn,omitempty"`
	InProgress bool   `json:"inProgress,omitempty"`
	ID         string `json:"id,omitempty"`
	Text       string `json:"text"`
	Done       bool   `json:"done"`
}

// A plan is inherited by descendants of its anchor. An empty anchor applies
// at the root. An explicitly cleared plan shadows its ancestors.
type TaskPlan struct {
	ParentAnchor   string     `json:"parentAnchor,omitempty"`
	ParentRevision int64      `json:"parentRevision,omitempty"`
	Anchor         string     `json:"anchor"`
	Revision       int64      `json:"revision"`
	Goal           string     `json:"goal"`
	Steps          []PlanStep `json:"steps"`
}

type ContextRepository interface {
	ValidateSources(ctx context.Context, conversationID string, snapshot ContextSnapshot) error
	StartCall(ctx context.Context, call ModelCall) error
	CallPage(ctx context.Context, conversationID, before string) (CallPage, error)
	Call(ctx context.Context, conversationID, callID string) (ModelCall, error)
	PlanVersion(ctx context.Context, conversationID, anchor string, revision int64) (TaskPlan, error)
	EndCall(ctx context.Context, call ModelCall) error
	Calls(ctx context.Context, conversationID string, limit int) ([]ModelCall, error)
	ChatOutputLimits(ctx context.Context, conversationID string, runIDs []string) (map[string]int, error)
	Plans(ctx context.Context, conversationID string) ([]TaskPlan, error)
	SavePlan(ctx context.Context, conversationID string, plan TaskPlan) error
	MemorySources(ctx context.Context, conversationID string) (map[string]bool, error)
	DecideMemory(ctx context.Context, conversationID, messageID string) error
}
