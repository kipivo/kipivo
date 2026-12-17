// Package provider defines the model provider adapter and OS credential store
// boundaries (see docs/providers.md and docs/adr/0005-provider-contract.md).
package provider

import (
	"context"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

// Capabilities describes what one provider model supports. Unknown optional
// capabilities default to false and are rejected before dispatch.
type Capabilities struct {
	Streaming        bool `json:"streaming"`
	ToolCalls        bool `json:"toolCalls"`
	Vision           bool `json:"vision"`
	Reasoning        bool `json:"reasoning"`
	StructuredOutput bool `json:"structuredOutput"`
	ContextWindow    int  `json:"contextWindow"`
	// Zero leaves the output limit to the provider. Context planning still
	// reserves space for the answer independently of the wire request.
	MaxOutputTokens int `json:"maxOutputTokens"`
}

// ModelSpec pairs a provider model identifier with its resolved capability snapshot.
type ModelSpec struct {
	CounterOverride bool `json:"counterOverride,omitempty"`
	// Filled by the adapter for offline previews. Empty means adapter-specific.
	TokenCounter       string       `json:"tokenCounter,omitempty"`
	ProviderID         string       `json:"providerId"`
	ModelID            string       `json:"modelId"`
	DisplayName        string       `json:"displayName"`
	CapabilityRevision string       `json:"capabilityRevision"`
	Capabilities       Capabilities `json:"capabilities"`
}

// TurnMessage is one normalized message in a bounded outbound model request.
type TurnMessage struct {
	SourceID   string `json:"-"`
	Summary    bool   `json:"-"`
	Role       storage.MessageRole
	Content    string
	ToolCallID string
	ToolCalls  []ToolProposal
}

// ToolDefinition describes one eligible tool schema exposed to a model request.
type ToolDefinition struct {
	Name        string
	Description string
	SchemaJSON  []byte
}

// Request is one bounded outbound provider call owned by the run manager.
type Request struct {
	BranchLength int `json:"-"`
	// Local provenance only. Adapters explicitly serialize provider fields.
	Snapshot        storage.ContextSnapshot `json:"-"`
	RequestID       string
	Model           ModelSpec
	Instructions    string
	Messages        []TurnMessage
	Tools           []ToolDefinition
	MaxOutputTokens int // Effective per-call cap. Zero omits the wire parameter.
}

// StreamEventKind normalizes provider stream frames into engine-level updates.
type StreamEventKind string

const (
	StreamEventTextDelta    StreamEventKind = "text_delta"
	StreamEventToolProposal StreamEventKind = "tool_proposal"
	StreamEventUsage        StreamEventKind = "usage"
)

// ToolProposal is a complete, assembled tool call proposal awaiting policy evaluation.
type ToolProposal struct {
	// Opaque provider state for this tool step only. Never expose it to
	// tools, bridge events, stored messages or JSON snapshots.
	continuation  string
	CallID        string
	ToolName      string
	ArgumentsJSON []byte
}

// Usage holds reported or estimated token totals when supplied by a provider.
type Usage struct {
	InputTokens  *int
	OutputTokens *int
	Estimated    bool
}

// StreamEvent is one normalized emission during Adapter.Stream.
type StreamEvent struct {
	Kind         StreamEventKind
	TextDelta    string
	ToolProposal *ToolProposal
	Usage        *Usage
}

// Outcome summarizes the single terminal result of one provider request.
type Outcome struct {
	ProviderRequestID      string
	ProviderMessageID      string
	ProviderConversationID string
	StopReason             string
	Usage                  *Usage
	RemoteCancelConfirmed  bool
	Err                    *apperr.Error
}

// Adapter translates bounded requests to one model provider without owning
// persistence, retries, or tool execution.
type Adapter interface {
	ID() string
	ResolveModel(ctx context.Context, modelID string) (ModelSpec, error)
	EstimateTokens(ctx context.Context, req Request) (int, error)
	// Stream delivers normalized events via emit and returns one terminal Outcome.
	Stream(ctx context.Context, req Request, emit func(StreamEvent) error) Outcome
}

// CredentialStore keeps raw secrets out of the chat database.
type CredentialStore interface {
	Put(ctx context.Context, ref string, secret string) error
	Get(ctx context.Context, ref string) (string, error)
	Delete(ctx context.Context, ref string) error
	Has(ctx context.Context, ref string) (bool, error)
}
