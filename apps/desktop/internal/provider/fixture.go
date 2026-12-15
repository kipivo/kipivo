package provider

import (
	"context"
	"sync"
	"sync/atomic"

	"kipivo.local/desktop/internal/apperr"
)

const (
	// FixtureProviderID is the default deterministic local provider identifier.
	FixtureProviderID = "fixture"
	// FixtureModelID is the default deterministic text model identifier.
	FixtureModelID = "fixture-text"
)

// FixtureAdapter is a deterministic, offline-safe provider.Adapter for local
// verification and automated tests.
type FixtureAdapter struct {
	id         string
	chunks     []string
	onBefore   func(ctx context.Context, chunkIndex int) error
	failWith   *apperr.Error
	calls      atomic.Int64
	mu         sync.Mutex
	lastReq    *Request
	modelSpecs map[string]ModelSpec
}

// FixtureOption configures a FixtureAdapter.
type FixtureOption func(*FixtureAdapter)

// WithFixtureChunks overrides the sequence of text chunks emitted per stream.
func WithFixtureChunks(chunks ...string) FixtureOption {
	return func(f *FixtureAdapter) {
		f.chunks = append([]string(nil), chunks...)
	}
}

// WithBeforeChunk registers a hook called before emitting each chunk (useful for pausing tests).
func WithBeforeChunk(fn func(ctx context.Context, chunkIndex int) error) FixtureOption {
	return func(f *FixtureAdapter) {
		f.onBefore = fn
	}
}

// WithFixtureFailure causes Stream to terminate with err after emitting chunks.
func WithFixtureFailure(err *apperr.Error) FixtureOption {
	return func(f *FixtureAdapter) {
		f.failWith = err
	}
}

// NewFixtureAdapter constructs a deterministic provider adapter.
func NewFixtureAdapter(id string, opts ...FixtureOption) *FixtureAdapter {
	if id == "" {
		id = FixtureProviderID
	}
	f := &FixtureAdapter{
		id:     id,
		chunks: []string{"已收到你的问题。", "这是 Kipivo Next 的本地确定性回复，", "重开应用后可在离线状态下恢复。"},
		modelSpecs: map[string]ModelSpec{
			FixtureModelID: {
				ProviderID:         id,
				ModelID:            FixtureModelID,
				DisplayName:        "Local Fixture",
				CapabilityRevision: "fixture-v1",
				Capabilities: Capabilities{
					Streaming:       true,
					ContextWindow:   8192,
					MaxOutputTokens: 1024,
				},
			},
		},
	}
	for _, opt := range opts {
		opt(f)
	}
	return f
}

func (f *FixtureAdapter) ID() string { return f.id }

func (f *FixtureAdapter) ResolveModel(_ context.Context, modelID string) (ModelSpec, error) {
	if spec, ok := f.modelSpecs[modelID]; ok {
		return spec, nil
	}
	return ModelSpec{}, apperr.New(apperr.CodeUnsupportedCapability, "provider.model_not_found")
}

func (f *FixtureAdapter) EstimateTokens(_ context.Context, req Request) (int, error) {
	chars := len(req.Instructions)
	for _, m := range req.Messages {
		chars += len(m.Content)
	}
	return (chars / 4) + 1, nil
}

func (f *FixtureAdapter) CallCount() int64 {
	return f.calls.Load()
}

func (f *FixtureAdapter) LastRequest() *Request {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.lastReq == nil {
		return nil
	}
	copied := *f.lastReq
	copied.Messages = append([]TurnMessage(nil), f.lastReq.Messages...)
	return &copied
}

func (f *FixtureAdapter) Stream(ctx context.Context, req Request, emit func(StreamEvent) error) Outcome {
	f.calls.Add(1)
	f.mu.Lock()
	reqCopy := req
	reqCopy.Messages = append([]TurnMessage(nil), req.Messages...)
	f.lastReq = &reqCopy
	f.mu.Unlock()

	for i, chunk := range f.chunks {
		if f.onBefore != nil {
			if err := f.onBefore(ctx, i); err != nil {
				if ctx.Err() != nil {
					return Outcome{
						RemoteCancelConfirmed: true,
						Err:                   apperr.New(apperr.CodeRunCancelled, "run.cancelled"),
					}
				}
				if appErr, ok := err.(*apperr.Error); ok {
					return Outcome{Err: appErr}
				}
				e := apperr.New(apperr.CodeProviderUnavailable, "provider.stream_failed")
				e.Cause = err
				return Outcome{Err: e}
			}
		}
		if ctx.Err() != nil {
			return Outcome{
				RemoteCancelConfirmed: true,
				Err:                   apperr.New(apperr.CodeRunCancelled, "run.cancelled"),
			}
		}
		if err := emit(StreamEvent{Kind: StreamEventTextDelta, TextDelta: chunk}); err != nil {
			if ctx.Err() != nil {
				return Outcome{
					RemoteCancelConfirmed: true,
					Err:                   apperr.New(apperr.CodeRunCancelled, "run.cancelled"),
				}
			}
			e := apperr.New(apperr.CodeStorageUnavailable, "run.emit_failed")
			e.Cause = err
			return Outcome{Err: e}
		}
	}

	if f.failWith != nil {
		return Outcome{Err: f.failWith}
	}
	return Outcome{StopReason: "stop"}
}
