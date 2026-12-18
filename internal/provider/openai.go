package provider

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

// OpenAIConfig configures an OpenAI-compatible Chat Completions SSE adapter.
type OpenAIConfig struct {
	ID            string
	Endpoint      string
	CredentialRef string
	Credentials   CredentialStore
	Models        []ModelSpec
	HTTPClient    *http.Client
}

// OpenAIAdapter implements Adapter for OpenAI-compatible streaming endpoints.
type OpenAIAdapter struct {
	id            string
	endpoint      string
	credentialRef string
	credentials   CredentialStore
	models        map[string]ModelSpec
	counts        tokenCache
	client        *http.Client
}

var _ Adapter = (*OpenAIAdapter)(nil)

// NewOpenAIAdapter constructs an OpenAI-compatible streaming Adapter.
func NewOpenAIAdapter(cfg OpenAIConfig) *OpenAIAdapter {
	models := make(map[string]ModelSpec, len(cfg.Models))
	for _, m := range cfg.Models {
		if m.ProviderID == "" {
			m.ProviderID = cfg.ID
		}
		m.TokenCounter = counterFor(m.ModelID)
		models[m.ModelID] = m
	}
	client := cfg.HTTPClient
	if client == nil {
		var transport http.RoundTripper
		if base, ok := http.DefaultTransport.(*http.Transport); ok {
			cloned := base.Clone()
			cloned.ResponseHeaderTimeout = 60 * time.Second
			transport = cloned
		}
		client = &http.Client{
			Timeout:   0,
			Transport: transport,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		}
	}
	return &OpenAIAdapter{
		id:            cfg.ID,
		endpoint:      strings.TrimRight(cfg.Endpoint, "/"),
		credentialRef: cfg.CredentialRef,
		credentials:   cfg.Credentials,
		models:        models,
		client:        client,
	}
}

func (a *OpenAIAdapter) ID() string { return a.id }

func (a *OpenAIAdapter) ResolveModel(_ context.Context, modelID string) (ModelSpec, error) {
	modelID = strings.TrimSpace(modelID)
	if modelID == "" {
		return ModelSpec{}, apperr.New(apperr.CodeUnsupportedCapability, "provider.model_not_found")
	}
	if spec, ok := a.models[modelID]; ok {
		return spec, nil
	}
	if len(a.models) == 0 {
		// Keep unknown models usable as text, while TOML presets provide
		// conservative metadata for well-known IDs without a network call.
		spec := ModelSpec{
			TokenCounter:       counterFor(modelID),
			ProviderID:         a.id,
			ModelID:            modelID,
			DisplayName:        modelID,
			CapabilityRevision: "text-fallback",
			Capabilities:       Capabilities{Streaming: true, ContextWindow: 32768},
		}
		if preset, ok := ModelPresetFor(modelID); ok {
			spec = ApplyModelPreset(spec, preset)
		}
		return spec, nil
	}
	return ModelSpec{}, apperr.New(apperr.CodeUnsupportedCapability, "provider.model_not_found")
}

type openAIChatRequest struct {
	Model         string              `json:"model"`
	Messages      []openAIMessage     `json:"messages"`
	Tools         []openAITool        `json:"tools,omitempty"`
	MaxTokens     int                 `json:"max_tokens,omitempty"`
	Stream        bool                `json:"stream"`
	StreamOptions *openAIStreamOption `json:"stream_options,omitempty"`
}

type openAIStreamOption struct {
	IncludeUsage bool `json:"include_usage"`
}

type openAIMessage struct {
	Continuation string              `json:"reasoning_content,omitempty"`
	Role         string              `json:"role"`
	Content      string              `json:"content"`
	ToolCallID   string              `json:"tool_call_id,omitempty"`
	ToolCalls    []openAIMsgToolCall `json:"tool_calls,omitempty"`
}

type openAIMsgToolCall struct {
	ID       string                    `json:"id"`
	Type     string                    `json:"type"`
	Function openAIMsgToolCallFunction `json:"function"`
}

type openAIMsgToolCallFunction struct {
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}

type openAITool struct {
	Type     string             `json:"type"`
	Function openAIToolFunction `json:"function"`
}

type openAIToolFunction struct {
	Name        string          `json:"name"`
	Description string          `json:"description,omitempty"`
	Parameters  json.RawMessage `json:"parameters,omitempty"`
}

type openAIToolCallDelta struct {
	Index    int    `json:"index"`
	ID       string `json:"id"`
	Function struct {
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	} `json:"function"`
}

type openAIStreamChunk struct {
	ID             json.RawMessage `json:"id"`
	ConversationID json.RawMessage `json:"conversation_id"`
	Choices        []struct {
		Delta struct {
			Continuation string                `json:"reasoning_content"`
			Content      string                `json:"content"`
			ToolCalls    []openAIToolCallDelta `json:"tool_calls"`
		} `json:"delta"`
		FinishReason *string `json:"finish_reason"`
	} `json:"choices"`
	Usage *struct {
		PromptTokens     *int `json:"prompt_tokens"`
		CompletionTokens *int `json:"completion_tokens"`
	} `json:"usage"`
}

const (
	maxToolCallsPerStep   = 32
	maxToolArgumentsBytes = 256 * 1024
)

type pendingToolCall struct {
	id   string
	name string
	args strings.Builder
}

func (a *OpenAIAdapter) Stream(ctx context.Context, req Request, emit func(StreamEvent) error) Outcome {
	if len(req.Tools) > 0 && !req.Model.Capabilities.ToolCalls {
		return Outcome{Err: apperr.New(apperr.CodeUnsupportedCapability, "provider.tools_unsupported")}
	}
	apiKey, failure := ReadAPIKey(ctx, a.credentials, a.credentialRef)
	if failure != nil {
		return Outcome{Err: failure}
	}

	body, err := buildOpenAIChatRequestBody(req)
	if err != nil {
		return Outcome{Err: apperr.New(apperr.CodeProviderUnavailable, "provider.encode_failed")}
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, a.endpoint+"/chat/completions", bytes.NewReader(body))
	if err != nil {
		return Outcome{Err: apperr.New(apperr.CodeProviderUnavailable, "provider.request_invalid")}
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Accept", "text/event-stream")
	httpReq.Header.Set("Authorization", "Bearer "+apiKey)
	if req.RequestID != "" {
		httpReq.Header.Set("X-Client-Request-Id", req.RequestID)
	}

	resp, err := a.client.Do(httpReq)
	if err != nil {
		return mapRequestError(ctx, err)
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		// Drain bounded body without logging raw upstream payloads or secrets.
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		return Outcome{ProviderRequestID: resp.Header.Get("X-Request-Id"), Err: mapHTTPStatusError(resp.StatusCode, resp.Header.Get("Retry-After"))}
	}

	out := consumeOpenAISSEStream(ctx, resp.Body, emit)
	out.ProviderRequestID = resp.Header.Get("X-Request-Id")
	return out
}

func buildOpenAIChatRequestBody(req Request) ([]byte, error) {
	messages := make([]openAIMessage, 0, len(req.Messages)+1)
	if strings.TrimSpace(req.Instructions) != "" {
		messages = append(messages, openAIMessage{Role: string(storage.RoleSystem), Content: req.Instructions})
	}
	for _, m := range req.Messages {
		if m.ToolCallID != "" {
			messages = append(messages, openAIMessage{
				Role:       "tool",
				ToolCallID: m.ToolCallID,
				Content:    m.Content,
			})
			continue
		}
		om := openAIMessage{Role: string(m.Role), Content: m.Content}
		if len(m.ToolCalls) > 0 {
			om.Continuation = m.ToolCalls[0].continuation
			om.ToolCalls = make([]openAIMsgToolCall, 0, len(m.ToolCalls))
			for _, tc := range m.ToolCalls {
				om.ToolCalls = append(om.ToolCalls, openAIMsgToolCall{
					ID:   tc.CallID,
					Type: "function",
					Function: openAIMsgToolCallFunction{
						Name:      tc.ToolName,
						Arguments: string(tc.ArgumentsJSON),
					},
				})
			}
		}
		messages = append(messages, om)
	}

	var tools []openAITool
	if len(req.Tools) > 0 {
		tools = make([]openAITool, 0, len(req.Tools))
		for _, t := range req.Tools {
			tools = append(tools, openAITool{
				Type: "function",
				Function: openAIToolFunction{
					Name:        t.Name,
					Description: t.Description,
					Parameters:  t.SchemaJSON,
				},
			})
		}
	}

	payload := openAIChatRequest{
		Model:         req.Model.ModelID,
		Messages:      messages,
		Tools:         tools,
		MaxTokens:     req.MaxOutputTokens,
		Stream:        true,
		StreamOptions: &openAIStreamOption{IncludeUsage: true},
	}
	return json.Marshal(payload)
}

func consumeOpenAISSEStream(ctx context.Context, body io.Reader, emit func(StreamEvent) error) (out Outcome) {
	var responseID, conversationID string
	defer func() {
		out.ProviderMessageID = responseID
		out.ProviderConversationID = conversationID
	}()
	scanner := bufio.NewScanner(body)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)

	var (
		continuation  strings.Builder
		seenDone      bool
		finishReason  string
		lastUsage     *Usage
		toolFragments = make(map[int]*pendingToolCall)
	)

	for scanner.Scan() {
		if ctx.Err() != nil {
			return mapRequestError(ctx, ctx.Err())
		}
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, ":") || !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "" {
			continue
		}
		if data == "[DONE]" {
			seenDone = true
			break
		}

		var chunk openAIStreamChunk
		if err := json.Unmarshal([]byte(data), &chunk); err != nil {
			return Outcome{Err: apperr.New(apperr.CodeProviderUnavailable, "provider.malformed_stream")}
		}

		// IDs are optional on compatible endpoints. Unsupported metadata
		// must not make an otherwise valid answer fail.
		if responseID == "" && len(chunk.ID) > 0 {
			_ = json.Unmarshal(chunk.ID, &responseID)
		}
		if conversationID == "" && len(chunk.ConversationID) > 0 {
			_ = json.Unmarshal(chunk.ConversationID, &conversationID)
		}
		if chunk.Usage != nil && (chunk.Usage.PromptTokens != nil || chunk.Usage.CompletionTokens != nil) {
			u := &Usage{
				InputTokens:  chunk.Usage.PromptTokens,
				OutputTokens: chunk.Usage.CompletionTokens,
			}
			if !usageEqual(lastUsage, u) {
				lastUsage = u
				if err := emit(StreamEvent{Kind: StreamEventUsage, Usage: u}); err != nil {
					return mapEmitError(ctx, err)
				}
			}
		}

		if len(chunk.Choices) == 0 {
			continue
		}
		choice := chunk.Choices[0]
		// Some compatible endpoints require the same opaque state back
		// on the follow-up. Never emit it as a user-visible text delta.
		if choice.Delta.Continuation != "" {
			if continuation.Len()+len(choice.Delta.Continuation) > 1<<20 {
				return Outcome{Err: apperr.New(apperr.CodeProviderUnavailable, "provider.malformed_stream")}
			}
			continuation.WriteString(choice.Delta.Continuation)
		}
		if choice.Delta.Content != "" {
			if err := emit(StreamEvent{Kind: StreamEventTextDelta, TextDelta: choice.Delta.Content}); err != nil {
				return mapEmitError(ctx, err)
			}
		}
		for _, tc := range choice.Delta.ToolCalls {
			if err := appendToolCallDelta(toolFragments, tc); err != nil {
				return Outcome{Usage: lastUsage, Err: err}
			}
		}
		if choice.FinishReason != nil && *choice.FinishReason != "" {
			finishReason = *choice.FinishReason
		}
	}

	if err := scanner.Err(); err != nil {
		return mapRequestError(ctx, err)
	}
	if ctx.Err() != nil {
		return mapRequestError(ctx, ctx.Err())
	}
	if !seenDone && finishReason == "" {
		return Outcome{
			Usage: lastUsage,
			Err:   apperr.New(apperr.CodeProviderUnavailable, "provider.incomplete_stream"),
		}
	}

	// A length stop can cut through a tool's JSON. Its fragments must never
	// become proposals or obscure the terminal reason and usage receipt.
	if finishReason == "length" {
		return Outcome{StopReason: finishReason, Usage: lastUsage}
	}
	if outcome, failed := emitAssembledToolCalls(ctx, toolFragments, continuation.String(), lastUsage, emit); failed {
		return outcome
	}
	return Outcome{StopReason: finishReason, Usage: lastUsage}
}

func appendToolCallDelta(toolFragments map[int]*pendingToolCall, tc openAIToolCallDelta) *apperr.Error {
	if tc.Index < 0 {
		return apperr.New(apperr.CodeProviderUnavailable, "provider.invalid_tool_arguments")
	}
	entry, ok := toolFragments[tc.Index]
	if !ok {
		if len(toolFragments) >= maxToolCallsPerStep {
			return apperr.New(apperr.CodeProviderUnavailable, "provider.invalid_tool_arguments")
		}
		entry = &pendingToolCall{}
		toolFragments[tc.Index] = entry
	}
	if tc.ID != "" {
		entry.id = tc.ID
	}
	if tc.Function.Name != "" {
		entry.name = tc.Function.Name
	}
	if tc.Function.Arguments != "" {
		if entry.args.Len()+len(tc.Function.Arguments) > maxToolArgumentsBytes {
			return apperr.New(apperr.CodeProviderUnavailable, "provider.invalid_tool_arguments")
		}
		entry.args.WriteString(tc.Function.Arguments)
	}
	return nil
}

func emitAssembledToolCalls(
	ctx context.Context,
	toolFragments map[int]*pendingToolCall,
	continuation string,
	lastUsage *Usage,
	emit func(StreamEvent) error,
) (Outcome, bool) {
	if len(toolFragments) == 0 {
		return Outcome{}, false
	}
	indices := make([]int, 0, len(toolFragments))
	for idx := range toolFragments {
		indices = append(indices, idx)
	}
	sort.Ints(indices)
	for _, idx := range indices {
		entry := toolFragments[idx]
		rawArgs := []byte(strings.TrimSpace(entry.args.String()))
		if len(rawArgs) == 0 {
			rawArgs = []byte("{}")
		}
		if !json.Valid(rawArgs) {
			return Outcome{
				Usage: lastUsage,
				Err:   apperr.New(apperr.CodeProviderUnavailable, "provider.invalid_tool_arguments"),
			}, true
		}
		if err := emit(StreamEvent{
			Kind: StreamEventToolProposal,
			ToolProposal: &ToolProposal{
				continuation:  continuation,
				CallID:        entry.id,
				ToolName:      entry.name,
				ArgumentsJSON: rawArgs,
			},
		}); err != nil {
			return mapEmitError(ctx, err), true
		}
	}
	return Outcome{}, false
}

func usageEqual(a, b *Usage) bool {
	if a == nil || b == nil {
		return a == b
	}
	return intPtrEq(a.InputTokens, b.InputTokens) && intPtrEq(a.OutputTokens, b.OutputTokens)
}

func intPtrEq(a, b *int) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

func mapRequestError(ctx context.Context, err error) Outcome {
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return Outcome{Err: apperr.New(apperr.CodeProviderTimeout, "provider.timeout")}
	}
	if errors.Is(err, context.Canceled) || errors.Is(ctx.Err(), context.Canceled) {
		return Outcome{
			RemoteCancelConfirmed: false,
			Err:                   apperr.New(apperr.CodeRunCancelled, "run.cancelled"),
		}
	}
	return Outcome{Err: apperr.New(apperr.CodeProviderUnavailable, "provider.unavailable")}
}

func mapEmitError(ctx context.Context, err error) Outcome {
	if ctx.Err() != nil {
		return mapRequestError(ctx, ctx.Err())
	}
	e := apperr.New(apperr.CodeStorageUnavailable, "run.emit_failed")
	e.Cause = err
	return Outcome{Err: e}
}

func mapHTTPStatusError(status int, retryAfterHeader string) *apperr.Error {
	switch status {
	case http.StatusUnauthorized, http.StatusForbidden:
		return apperr.New(apperr.CodeInvalidCredentials, "provider.invalid_credentials")
	case http.StatusTooManyRequests:
		e := apperr.New(apperr.CodeRateLimited, "provider.rate_limited")
		if ms := parseRetryAfterMs(retryAfterHeader); ms != nil {
			e.RetryAfterMs = ms
		}
		return e
	case http.StatusRequestTimeout, http.StatusGatewayTimeout:
		return apperr.New(apperr.CodeProviderTimeout, "provider.timeout")
	default:
		return apperr.New(apperr.CodeProviderUnavailable, "provider.http_error")
	}
}

func parseRetryAfterMs(raw string) *int64 {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	if secs, err := strconv.Atoi(raw); err == nil && secs >= 0 {
		ms := int64(secs) * 1000
		return &ms
	}
	if t, err := http.ParseTime(raw); err == nil {
		ms := time.Until(t).Milliseconds()
		if ms < 0 {
			ms = 0
		}
		return &ms
	}
	return nil
}

// MatchesDestination lets admission verify a saved adapter without exposing its key.
func (a *OpenAIAdapter) MatchesDestination(p storage.ProviderRecord) bool {
	return p.ID == a.id && strings.TrimRight(p.Endpoint, "/") == a.endpoint && p.CredentialRef == a.credentialRef
}
