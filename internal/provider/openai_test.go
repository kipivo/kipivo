package provider

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

func testOpenAIModel() ModelSpec {
	return ModelSpec{
		ProviderID:         "openai",
		ModelID:            "gpt-test",
		DisplayName:        "GPT Test",
		CapabilityRevision: "v1",
		Capabilities: Capabilities{
			Streaming:       true,
			ToolCalls:       true,
			ContextWindow:   8192,
			MaxOutputTokens: 1024,
		},
	}
}

func TestLengthStopDiscardsUnfinishedToolCall(t *testing.T) {
	stream := strings.NewReader(`data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"partial","function":{"name":"web_search","arguments":"{"}}]},"finish_reason":"length"}]}
data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":32}}
data: [DONE]
`)
	out := consumeOpenAISSEStream(t.Context(), stream, func(e StreamEvent) error {
		if e.Kind != StreamEventUsage {
			t.Fatal("unfinished proposal reached the consumer")
		}
		return nil
	})
	if out.Err != nil || out.StopReason != "length" || out.Usage == nil || out.Usage.OutputTokens == nil || *out.Usage.OutputTokens != 32 {
		t.Fatal("partial tool JSON hid length stop or lost billed usage")
	}
}

func TestOpenAIAdapterStreamsTextInterleavedToolsAndDeduplicatesUsage(t *testing.T) {
	ctx := context.Background()
	creds := NewMemoryCredentialStore()
	if err := creds.Put(ctx, "key:openai", "sk-secret-test-key"); err != nil {
		t.Fatalf("Put credential failed: %v", err)
	}

	var gotAuth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "text/event-stream")
		flusher, _ := w.(http.Flusher)
		frames := []string{
			`data: {"choices":[{"delta":{"reasoning_content":"opaque-"}}]}`,
			`data: {"choices":[{"delta":{"reasoning_content":"step","content":"Hello "}}]}`,
			`data: {"choices":[{"delta":{"content":"world"}}]}`,
			`data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"search","arguments":"{\"q\":"}}]}}]}`,
			`data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"call_2","function":{"name":"read","arguments":"{\"url\":\"https://example.com\"}"}}]}}]}`,
			`data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"go\"}"}}]}}]}`,
			`data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":12,"completion_tokens":8}}`,
			`data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":8}}`,
			`data: [DONE]`,
		}
		for _, frame := range frames {
			fmt.Fprintf(w, "%s\n\n", frame)
			if flusher != nil {
				flusher.Flush()
			}
		}
	}))
	defer srv.Close()

	adapter := NewOpenAIAdapter(OpenAIConfig{
		ID:            "openai",
		Endpoint:      srv.URL,
		CredentialRef: "key:openai",
		Credentials:   creds,
		Models:        []ModelSpec{testOpenAIModel()},
		HTTPClient:    srv.Client(),
	})

	var (
		text      strings.Builder
		proposals []*ToolProposal
		usageCnt  int
	)
	out := adapter.Stream(ctx, Request{
		RequestID: "req_1",
		Model:     testOpenAIModel(),
		Messages:  []TurnMessage{{Role: storage.RoleUser, Content: "hi"}},
	}, func(ev StreamEvent) error {
		switch ev.Kind {
		case StreamEventTextDelta:
			text.WriteString(ev.TextDelta)
		case StreamEventToolProposal:
			proposals = append(proposals, ev.ToolProposal)
		case StreamEventUsage:
			usageCnt++
		}
		return nil
	})

	if out.Err != nil {
		t.Fatalf("unexpected stream error: %v", out.Err)
	}
	if gotAuth != "Bearer sk-secret-test-key" {
		t.Fatalf("expected bearer auth header, got %q", gotAuth)
	}
	if text.String() != "Hello world" {
		t.Fatalf("expected assembled text 'Hello world', got %q", text.String())
	}
	if len(proposals) != 2 || proposals[0].CallID != "call_1" || string(proposals[0].ArgumentsJSON) != `{"q":"go"}` || proposals[1].CallID != "call_2" {
		t.Fatalf("unexpected tool proposals: %+v", proposals)
	}
	// The tool follow-up carries the provider state once per step even
	// with multiple calls. Generic JSON and visible text must omit it.
	m := TurnMessage{Role: storage.RoleAssistant, Content: text.String(), ToolCalls: []ToolProposal{*proposals[0], *proposals[1]}}
	serialized, err := json.Marshal(m)
	if err != nil || strings.Contains(string(serialized), "opaque-step") {
		t.Fatal("provider continuation leaked into normalized messages")
	}
	req := Request{Model: testOpenAIModel(), Messages: []TurnMessage{m}}
	wire, err := buildOpenAIChatRequestBody(req)
	if err != nil || strings.Count(string(wire), `"reasoning_content":"opaque-step"`) != 1 {
		t.Fatal("provider continuation missing from follow-up or duplicated")
	}
	withState, err := adapter.EstimateTokens(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	for i := range req.Messages[0].ToolCalls {
		req.Messages[0].ToolCalls[i].continuation = ""
	}
	withoutState, err := adapter.EstimateTokens(ctx, req)
	if err != nil || withState <= withoutState {
		t.Fatal("continuation omitted from input budget")
	}
	if usageCnt != 1 || out.Usage == nil || *out.Usage.InputTokens != 12 || *out.Usage.OutputTokens != 8 {
		t.Fatalf("expected deduplicated usage (1 emission, 12/8), got count=%d usage=%+v", usageCnt, out.Usage)
	}
}

func TestOpenAIAdapterHandlesIncompleteStreamAuthErrorsRateLimitAndMissingCreds(t *testing.T) {
	ctx := context.Background()
	creds := NewMemoryCredentialStore()

	// Missing credentials must fail with zero HTTP requests.
	var hits atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		switch r.Header.Get("X-Client-Request-Id") {
		case "incomplete":
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n")
		case "unauth":
			w.WriteHeader(http.StatusUnauthorized)
			fmt.Fprint(w, `{"error":"bad key sk-secret-never-leak"}`)
		case "ratelimit":
			w.Header().Set("Retry-After", "2")
			w.WriteHeader(http.StatusTooManyRequests)
		}
	}))
	defer srv.Close()

	adapter := NewOpenAIAdapter(OpenAIConfig{
		ID:            "openai",
		Endpoint:      srv.URL,
		CredentialRef: "key:openai",
		Credentials:   creds,
		Models:        []ModelSpec{testOpenAIModel()},
		HTTPClient:    srv.Client(),
	})

	outMissing := adapter.Stream(ctx, Request{RequestID: "missing", Model: testOpenAIModel()}, func(StreamEvent) error { return nil })
	if outMissing.Err == nil || outMissing.Err.Code != apperr.CodeInvalidCredentials || hits.Load() != 0 {
		t.Fatalf("expected INVALID_CREDENTIALS with 0 HTTP hits, got out=%+v hits=%d", outMissing, hits.Load())
	}

	_ = creds.Put(ctx, "key:openai", "sk-secret-never-leak")

	outIncomplete := adapter.Stream(ctx, Request{RequestID: "incomplete", Model: testOpenAIModel()}, func(StreamEvent) error { return nil })
	if outIncomplete.Err == nil || outIncomplete.Err.Code != apperr.CodeProviderUnavailable {
		t.Fatalf("expected PROVIDER_UNAVAILABLE on incomplete stream, got %+v", outIncomplete)
	}

	outUnauth := adapter.Stream(ctx, Request{RequestID: "unauth", Model: testOpenAIModel()}, func(StreamEvent) error { return nil })
	if outUnauth.Err == nil || outUnauth.Err.Code != apperr.CodeInvalidCredentials || strings.Contains(outUnauth.Err.Error(), "sk-secret") {
		t.Fatalf("expected redacted INVALID_CREDENTIALS, got %+v", outUnauth)
	}

	outRate := adapter.Stream(ctx, Request{RequestID: "ratelimit", Model: testOpenAIModel()}, func(StreamEvent) error { return nil })
	if outRate.Err == nil || outRate.Err.Code != apperr.CodeRateLimited || outRate.Err.RetryAfterMs == nil || *outRate.Err.RetryAfterMs != 2000 {
		t.Fatalf("expected RATE_LIMITED with 2000ms retry, got %+v", outRate)
	}
}

func TestOpenAIAdapterDoesNotFollowRedirects(t *testing.T) {
	ctx := context.Background()
	creds := NewMemoryCredentialStore()
	_ = creds.Put(ctx, "key:openai", "sk-secret-redirect")

	var targetHits atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		targetHits.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer target.Close()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL, http.StatusFound)
	}))
	defer srv.Close()

	// Use default HTTPClient (nil) so NewOpenAIAdapter's CheckRedirect is exercised.
	adapter := NewOpenAIAdapter(OpenAIConfig{
		ID:            "openai",
		Endpoint:      srv.URL,
		CredentialRef: "key:openai",
		Credentials:   creds,
		Models:        []ModelSpec{testOpenAIModel()},
	})

	out := adapter.Stream(ctx, Request{RequestID: "redir", Model: testOpenAIModel()}, func(StreamEvent) error { return nil })
	if out.Err == nil || out.Err.Code != apperr.CodeProviderUnavailable {
		t.Fatalf("expected PROVIDER_UNAVAILABLE on redirect, got %+v", out)
	}
	if targetHits.Load() != 0 {
		t.Fatalf("redirect target should never be contacted, got %d hits", targetHits.Load())
	}
}

func TestOpenAIAdapterCapsToolCallCountAndArgumentSize(t *testing.T) {
	ctx := context.Background()
	creds := NewMemoryCredentialStore()
	_ = creds.Put(ctx, "key:openai", "sk-test")

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		switch r.Header.Get("X-Client-Request-Id") {
		case "too-many-tools":
			for i := 0; i <= maxToolCallsPerStep; i++ {
				fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":%d,\"id\":\"c%d\",\"function\":{\"name\":\"web_search\",\"arguments\":\"{}\"}}]}}]}\n\n", i, i)
			}
		case "oversized-args":
			big := strings.Repeat("a", 64*1024)
			for i := 0; i < 5; i++ {
				fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"c0\",\"function\":{\"name\":\"web_search\",\"arguments\":%q}}]}}]}\n\n", big)
			}
		}
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer srv.Close()

	adapter := NewOpenAIAdapter(OpenAIConfig{
		ID:            "openai",
		Endpoint:      srv.URL,
		CredentialRef: "key:openai",
		Credentials:   creds,
		Models:        []ModelSpec{testOpenAIModel()},
		HTTPClient:    srv.Client(),
	})

	for _, reqID := range []string{"too-many-tools", "oversized-args"} {
		out := adapter.Stream(ctx, Request{RequestID: reqID, Model: testOpenAIModel()}, func(StreamEvent) error { return nil })
		if out.Err == nil || out.Err.DisplayKey != "provider.invalid_tool_arguments" {
			t.Fatalf("%s: expected provider.invalid_tool_arguments, got %+v", reqID, out)
		}
	}
}

type failingCredentialRead struct {
	CredentialStore
	err error
}

func (s failingCredentialRead) Get(context.Context, string) (string, error) {
	return "", s.err
}

func TestOpenAICredentialReadFailure(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Error("credential failure must stop the request")
	}))
	defer srv.Close()
	for _, tc := range []struct {
		name string
		err  error
		code apperr.Code
		key  string
	}{
		{"locked", fmt.Errorf("private diagnostic: %w", apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_locked")), apperr.CodeStorageUnavailable, "provider.keychain_locked"},
		{"not ready", apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_not_ready"), apperr.CodeStorageUnavailable, "provider.keychain_not_ready"},
		{"legacy", apperr.New(apperr.CodeInvalidCredentials, "provider.credential_reentry_required"), apperr.CodeInvalidCredentials, "provider.credential_reentry_required"},
		{"untyped", fmt.Errorf("private diagnostic"), apperr.CodeStorageUnavailable, "provider.credential_read_failed"},
		{"empty", nil, apperr.CodeInvalidCredentials, "provider.missing_credentials"},
		{"cancelled", context.Canceled, apperr.CodeRunCancelled, "run.cancelled"},
		{"timeout", context.DeadlineExceeded, apperr.CodeProviderTimeout, "provider.timeout"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			adapter := NewOpenAIAdapter(OpenAIConfig{ID: "openai", Endpoint: srv.URL, CredentialRef: "key", Credentials: failingCredentialRead{err: tc.err}})
			out := adapter.Stream(t.Context(), Request{Model: testOpenAIModel()}, func(StreamEvent) error { return nil })
			if out.Err == nil || out.Err.Code != tc.code || out.Err.DisplayKey != tc.key || strings.Contains(out.Err.Error(), "private") {
				t.Fatal("wrong credential read failure")
			}
		})
	}
}

func TestOpenAIRequestAndResponseIDs(t *testing.T) {
	ctx := t.Context()
	creds := NewMemoryCredentialStore()
	if err := creds.Put(ctx, "local", "fixture"); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Request-Id", "upstream-request")
		switch r.Header.Get("X-Client-Request-Id") {
		case "local1":
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, "data: {\"id\":\"remote-reply\",\"conversation_id\":\"remote-thread\",\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\ndata: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
		case "local2":
			w.WriteHeader(http.StatusTooManyRequests)
		case "local3":
			fmt.Fprint(w, "data: {\"id\":12,\"conversation_id\":{},\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
		default:
			t.Error("missing local correlation ID")
		}
	}))
	defer srv.Close()
	a := NewOpenAIAdapter(OpenAIConfig{ID: "openai", Endpoint: srv.URL, Credentials: creds, CredentialRef: "local", HTTPClient: srv.Client()})
	send := func(id string) Outcome {
		return a.Stream(ctx, Request{RequestID: id, Model: testOpenAIModel(), Messages: []TurnMessage{{Role: storage.RoleUser, Content: "test"}}}, func(StreamEvent) error { return nil })
	}
	if out := send("local1"); out.Err != nil || out.ProviderRequestID != "upstream-request" || out.ProviderMessageID != "remote-reply" || out.ProviderConversationID != "remote-thread" {
		t.Fatal("missing platform IDs")
	}
	if out := send("local2"); out.Err == nil || out.ProviderRequestID != "upstream-request" || out.ProviderMessageID != "" {
		t.Fatal("HTTP failure correlation lost")
	}
	if out := send("local3"); out.Err != nil || out.ProviderMessageID != "" || out.ProviderConversationID != "" {
		t.Fatal("unsupported metadata affected normal completion")
	}
}
