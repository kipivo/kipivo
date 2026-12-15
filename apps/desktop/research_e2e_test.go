package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"kipivo.local/desktop/internal/agent"
	"kipivo.local/desktop/internal/chat"
	"kipivo.local/desktop/internal/permissions"
	"kipivo.local/desktop/internal/provider"
	"kipivo.local/desktop/internal/storage"
	"kipivo.local/desktop/internal/storage/sqlite"
	"kipivo.local/desktop/internal/tools"
)

// The default run stays local. The live variant sends only the two fixed
// public inputs emitted by the in-process streaming endpoint.
type researchProbe struct {
	calls atomic.Int32
	live  tools.Executor
}

func (p *researchProbe) Execute(ctx context.Context, call tools.ValidatedCall, spec tools.ToolSpec) (tools.ToolResult, error) {
	p.calls.Add(1)
	if p.live != nil {
		return p.live.Execute(ctx, call, spec)
	}
	return tools.ToolResult{Content: "Example Domain", Sources: []tools.SourceRef{{ID: call.ToolName, Title: "Example", URL: "https://example.com/"}}}, nil
}

func TestE2EResearch(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	var requests atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer local-test" {
			t.Error("missing provider authorization")
			w.WriteHeader(401)
			return
		}
		if r.URL.Path == "/models" {
			fmt.Fprint(w, `{"data":[{"id":"custom","context_length":65536,"max_output_tokens":2048,"supported_parameters":["tools"]}]}`)
			return
		}
		var body struct {
			Tools     []json.RawMessage
			MaxTokens int `json:"max_tokens"`
			Messages  []struct {
				Role       string
				ToolCallID string `json:"tool_call_id"`
				Content    string
			}
		}
		if r.URL.Path != "/chat/completions" || json.NewDecoder(r.Body).Decode(&body) != nil || len(body.Tools) != 2 || body.MaxTokens != 2048 {
			t.Error("unexpected provider request or missing limits")
			w.WriteHeader(400)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		if requests.Add(1) == 1 {
			fmt.Fprint(w, `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"s","type":"function","function":{"name":"web_search","arguments":"{\"query\":\"IANA example domains\"}"}},{"index":1,"id":"p","type":"function","function":{"name":"fetch_content","arguments":"{\"url\":\"https://example.com/\"}"}}]}}]}

data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}

data: [DONE]

`)
		} else {
			var ids string
			for _, m := range body.Messages {
				if m.Role == "tool" && m.Content != "" {
					ids += m.ToolCallID
				}
			}
			if ids != "sp" {
				t.Error("tool results missing or reordered")
			}
			fmt.Fprint(w, `data: {"choices":[{"delta":{"content":"Research complete."}}]}

data: {"choices":[{"delta":{},"finish_reason":"stop"}]}

data: [DONE]

`)
		}
	}))
	defer srv.Close()
	dir := t.TempDir()
	store, err := sqlite.Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	mgr := agent.NewManager(store, provider.NewFixtureAdapter(provider.FixtureProviderID))
	t.Cleanup(func() {
		if store != nil {
			_ = mgr.Shutdown(context.Background())
			_ = store.Close()
		}
	})
	probe := &researchProbe{}
	if os.Getenv("KIPIVO_E2E_LIVE_WEB") == "1" {
		probe.live = tools.NewLiveWebExecutor(os.Getenv("KIPIVO_SEARCH_ENDPOINT"), nil)
	}
	fixture := tools.NewFixtureWebExecutor()
	mgr.SetToolRuntime(tools.NewDefaultRegistry(nil), permissions.NewEvaluator(store.GrantStore()), &tools.ProviderScopedExecutor{FixtureProviderID: provider.FixtureProviderID, Fixture: fixture, Live: probe})
	providers := &Providers{store: store, creds: provider.NewMemoryCredentialStore(), runs: mgr}
	saved, err := providers.SaveProvider(SaveProviderInput{DisplayName: "Test", Endpoint: srv.URL, APIKey: "local-test"})
	if err != nil {
		t.Fatal(err)
	}
	hints, err := providers.InspectModel(saved.ID, "custom")
	if err != nil || hints.ContextWindow == nil || *hints.ContextWindow != 65536 || hints.MaxOutputTokens == nil || *hints.MaxOutputTokens != 2048 || hints.ToolCalls == nil || !*hints.ToolCalls {
		t.Fatal("model metadata missing")
	}
	spec, err := providers.ResolveModelCapabilities(saved.ID, "custom")
	if err != nil || spec.Capabilities.ToolCalls {
		t.Fatal("preview enabled tools before save")
	}
	_, err = providers.SaveModelSettings(storage.ModelSettings{ProviderID: saved.ID, ModelID: "custom", ContextWindow: *hints.ContextWindow, MaxOutputTokens: *hints.MaxOutputTokens, ToolCalls: *hints.ToolCalls})
	if err != nil {
		t.Fatal(err)
	}
	bridge := &Chat{service: chat.NewService(store), store: store, runs: mgr, dataDir: dir}
	conv, err := bridge.CreateConversation(chat.CreateInput{Title: "Research"})
	if err != nil {
		t.Fatal(err)
	}
	id, err := bridge.StartRun(agent.StartRunInput{ClientRequestID: "research", ConversationID: conv.ID, ExpectedRevision: conv.SelectionRevision, Intent: agent.IntentSend, Content: "Research example domains", ProviderID: saved.ID, ModelID: "custom"})
	if err != nil {
		t.Fatal(err)
	}
	sub, err := mgr.WatchRun(ctx, id, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer sub.Close()
	approvals := 0
	done := false
	for ev := range sub.Events() {
		switch ev.Kind {
		case storage.EventApprovalRequired:
			approvals++
			if approvals != 1 || probe.calls.Load() != 0 {
				t.Fatal("unexpected dispatch or approval")
			}
			if err := bridge.ResolveToolApproval(ResolveToolApprovalInput{RunID: id, CallID: "s", Choice: "allow_run", Capabilities: []string{"web_search", "fetch_content"}}); err != nil {
				t.Fatal(err)
			}
		case storage.EventRunCompleted:
			done = true
		}
	}
	if !done || approvals != 1 {
		t.Fatal("expected one approved and completed run")
	}
	if err := mgr.Shutdown(ctx); err != nil {
		t.Fatal(err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	store = nil
	srv.Close()
	reopened, err := sqlite.Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	settings, err := reopened.Providers().ModelSettings(ctx, saved.ID, "custom")
	if err != nil || settings.ContextWindow != 65536 || !settings.ToolCalls {
		t.Fatal("lost model setting")
	}
	snap, err := chat.NewService(reopened).GetConversation(ctx, conv.ID)
	if err != nil {
		t.Fatal(err)
	}
	var order string
	for _, e := range snap.ToolEvents {
		if e.Kind != storage.EventToolFinished {
			continue
		}
		var result struct {
			CallID, Status, ErrorCode string
			Sources                   []tools.SourceRef
		}
		if json.Unmarshal(e.Payload, &result) != nil {
			t.Fatal("invalid persisted result")
		}
		if result.Status != "completed" || len(result.Sources) == 0 {
			t.Errorf("tool %s returned status %s, code %s, sources %d", result.CallID, result.Status, result.ErrorCode, len(result.Sources))
		}
		order += result.CallID
	}
	if order != "sp" || probe.calls.Load() != 2 || requests.Load() != 2 || fixture.TotalDispatches() != 0 {
		t.Fatal("unexpected provider or tool activity on reopen")
	}
}
