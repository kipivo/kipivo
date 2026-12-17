// Package agent defines the run manager, context builder, and run state
// transition contracts (see ARCHITECTURE.md, docs/runtime.md, docs/context.md).
package agent

import (
	"context"

	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/tools"
)

// RunIntentKind distinguishes send, edit-and-send, and regenerate requests.
type RunIntentKind string

const (
	IntentSend       RunIntentKind = "send"
	IntentEditSend   RunIntentKind = "edit_send"
	IntentRegenerate RunIntentKind = "regenerate"
)

// StartRunInput captures a user-initiated run request after bridge validation.
// Trigger is always assigned by the caller boundary, never trusted from UI.
type StartRunInput struct {
	Composer         bool   `json:"-"` // Set by the Go host when the client can review inline proposals.
	ScheduleTimezone string `json:"scheduleTimezone,omitempty"`
	scheduled        *scheduledJob
	detachedBot      string             // Only set by isolated owner-side admissions.
	TokenLimit       int                `json:"tokenLimit,omitempty"`
	Work             *WorkOptions       `json:"work,omitempty"`
	WebScope         string             `json:"webScope,omitempty"`
	ClientRequestID  string             `json:"clientRequestId"`
	ConversationID   string             `json:"conversationId"`
	ExpectedRevision int64              `json:"expectedRevision"`
	Intent           RunIntentKind      `json:"intent"`
	TargetMessageID  string             `json:"targetMessageId,omitempty"`
	Content          string             `json:"content,omitempty"`
	ProviderID       string             `json:"providerId"`
	ModelID          string             `json:"modelId"`
	Trigger          storage.RunTrigger `json:"-"`
}

// ContextBudget models token capacities derived per provider model (docs/context.md).
type ContextBudget struct {
	ContextWindow   int
	ReservedOutput  int
	SafetyMargin    int
	RequiredContent int
}

// InputCapacity returns the maximum input tokens available after reserving
// output and safety margin.
func (b ContextBudget) InputCapacity() int {
	return b.ContextWindow - b.ReservedOutput - b.SafetyMargin
}

// HistoryBudget returns the remaining budget available for prior complete turns.
func (b ContextBudget) HistoryBudget() int {
	return b.InputCapacity() - b.RequiredContent
}

// ContextInput holds the immutable inputs used to construct one bounded model call.
type ContextInput struct {
	RequestID    string
	Bot          storage.Bot
	Model        provider.ModelSpec
	Branch       []storage.Message
	AllowedTools []provider.ToolDefinition
	Budget       ContextBudget
}

// ContextBuilder derives a bounded provider.Request from one selected branch.
type ContextBuilder interface {
	Build(ctx context.Context, in ContextInput) (provider.Request, error)
}

// Subscription streams committed run events to one attached UI view.
// Closing a subscription detaches the view without cancelling the underlying run.
type Subscription interface {
	Events() <-chan storage.RunEvent
	Close()
}

// RunManager owns cancellable execution contexts, state transitions, and event
// streaming for active runs, independent of UI WebView lifecycles.
type RunManager interface {
	StartRun(ctx context.Context, in StartRunInput) (runID string, err error)
	// WatchRun replays committed events strictly after afterSeq and follows live
	// updates until a terminal event or subCtx cancellation.
	WatchRun(subCtx context.Context, runID string, afterSeq int64) (Subscription, error)
	CancelRun(ctx context.Context, runID string) (storage.RunStatus, error)
	ResolveApproval(ctx context.Context, runID, callID string, choice permissions.ApprovalChoice, capabilities []tools.Capability) error
	RecoverInterrupted(ctx context.Context) error
	Shutdown(ctx context.Context) error
}
