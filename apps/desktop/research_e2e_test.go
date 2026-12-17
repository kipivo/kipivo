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

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
	"kipivo.local/kipivo/internal/tools"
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
	t.Run("automatic", func(t *testing.T) { testResearch(t, true) })
	t.Run("ask", func(t *testing.T) { testResearch(t, false) })
}

func testResearch(t *testing.T, automatic bool) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	wantOutput := "2048"
	if automatic {
		wantOutput = "" // omit the field, including on the tool follow-up
	}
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
			Tools         []json.RawMessage
			MaxTokens     json.RawMessage `json:"max_tokens"`
			MaxCompletion json.RawMessage `json:"max_completion_tokens"`
			Messages      []struct {
				Role       string
				ToolCallID string `json:"tool_call_id"`
				Content    string
			}
		}
		if r.URL.Path != "/chat/completions" || json.NewDecoder(r.Body).Decode(&body) != nil || len(body.Tools) != 2 || string(body.MaxTokens) != wantOutput || body.MaxCompletion != nil {
			t.Error("unexpected provider request or output limit")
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

data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":33,"completion_tokens":8}}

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
	if automatic && os.Getenv("KIPIVO_E2E_LIVE_WEB") == "1" {
		probe.live = tools.NewLiveWebExecutor(os.Getenv("KIPIVO_SEARCH_ENDPOINT"), nil)
	}
	fixture := tools.NewFixtureWebExecutor()
	mgr.SetToolRuntime(tools.NewDefaultRegistry(nil), permissions.NewEvaluator(store.GrantStore()), &tools.ProviderScopedExecutor{FixtureProviderID: provider.FixtureProviderID, Fixture: fixture, Live: probe})
	providers := &Providers{store: store, creds: provider.NewMemoryCredentialStore(), runs: mgr}
	saved, err := providers.SaveProvider(SaveProviderInput{DisplayName: "Test", Endpoint: srv.URL, APIKey: "local-test"})
	if err != nil {
		t.Fatal(err)
	}
	models, err := providers.ListModels(t.Context(), saved.ID)
	if err != nil || len(models) != 1 || models[0] != "custom" {
		t.Fatal("model discovery failed", err)
	}
	hints, err := providers.InspectModel(t.Context(), saved.ID, "custom")
	if err != nil || hints.ContextWindow == nil || *hints.ContextWindow != 65536 || hints.MaxOutputTokens == nil || *hints.MaxOutputTokens != 2048 || hints.ToolCalls == nil || !*hints.ToolCalls {
		t.Fatal("model metadata missing")
	}
	spec, err := providers.ResolveModelCapabilities(saved.ID, "custom")
	if err != nil || !spec.Capabilities.ToolCalls || spec.CapabilityRevision != "catalog-tools" {
		t.Fatal("catalog tool support missing")
	}
	if !automatic {
		_, err = providers.SaveModelSettings(storage.ModelSettings{ProviderID: saved.ID, ModelID: "custom", ContextWindow: *hints.ContextWindow, MaxOutputTokens: *hints.MaxOutputTokens, ToolCalls: *hints.ToolCalls})
		if err != nil {
			t.Fatal(err)
		}
	}
	bridge := &Chat{service: chat.NewService(store), store: store, runs: mgr, dataDir: dir}
	initialConv, err := bridge.createConversation(chat.CreateInput{Title: "Research"})
	conv := initialConv.Conversation
	if err != nil {
		t.Fatal(err)
	}
	wantApprovals := 0
	if !automatic {
		wantApprovals = 1
		eval := permissions.NewEvaluator(store.GrantStore())
		for _, capability := range []tools.Capability{tools.CapWebSearch, tools.CapFetchContent} {
			if err := eval.RevokeBotCapability(ctx, conv.BotID, storage.TriggerInteractive, capability); err != nil {
				t.Fatal(err)
			}
		}
	}
	id, err := bridge.StartRun(agent.StartRunInput{ClientRequestID: "research", ConversationID: conv.ID, ExpectedRevision: conv.SelectionRevision, Intent: agent.IntentSend, Content: "/research example domains", ProviderID: saved.ID, ModelID: "custom"})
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
			list, err := bridge.listConversations(t.Context(), chat.ListInput{})
			if err != nil || len(list.Items) != 1 || list.Items[0].ActiveStatus != storage.RunStatusWaitingApproval {
				t.Fatal("the conversation list did not reflect the pending decision")
			}
			approvals++
			if approvals != wantApprovals || probe.calls.Load() != 0 {
				t.Fatal("unexpected dispatch or approval")
			}
			if err := bridge.ResolveToolApproval(ResolveToolApprovalInput{RunID: id, CallID: "s", Choice: "allow_run", Capabilities: []string{"web_search", "fetch_content"}}); err != nil {
				t.Fatal(err)
			}
		case storage.EventRunCompleted:
			done = true
		}
	}
	if !done || approvals != wantApprovals {
		t.Fatal("unexpected number of approvals or incomplete run")
	}
	list, err := bridge.listConversations(t.Context(), chat.ListInput{})
	if err != nil || len(list.Items) != 1 || list.Items[0].ActiveStatus != "" {
		t.Fatal("the conversation list still reports work after completion")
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
	if automatic {
		if enabled, err := reopened.Providers().AdvertisesTools(ctx, saved.ID, "custom"); err != nil || !enabled {
			t.Fatal("lost catalog", err)
		}
	} else {
		settings, err := reopened.Providers().ModelSettings(ctx, saved.ID, "custom")
		if err != nil || settings.ContextWindow != 65536 || !settings.ToolCalls {
			t.Fatal("lost model setting")
		}
	}
	snap, err := chat.NewService(reopened).GetConversation(ctx, conv.ID)
	if err != nil {
		t.Fatal(err)
	}
	var order string
	var steps []struct {
		Step          int
		Input, Output *int
	}
	for _, e := range snap.ToolEvents {
		if e.Kind == storage.EventUsage {
			var u struct {
				Step          int
				Input, Output *int
			}
			if err := json.Unmarshal(e.Payload, &u); err != nil {
				t.Fatal(err)
			}
			steps = append(steps, u)
		}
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
	if len(steps) != 2 || steps[0].Step != 1 || steps[0].Input != nil || steps[0].Output != nil ||
		steps[1].Step != 2 || steps[1].Input == nil || *steps[1].Input != 33 || steps[1].Output == nil || *steps[1].Output != 8 {
		t.Fatal("missing, duplicate or fabricated usage on reopen")
	}
	if order != "sp" || probe.calls.Load() != 2 || requests.Load() != 2 || fixture.TotalDispatches() != 0 {
		t.Fatal("unexpected provider or tool activity on reopen")
	}
}
