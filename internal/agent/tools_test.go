package agent_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
	"kipivo.local/kipivo/internal/tools"
)

type scriptedToolAdapter struct {
	id     string
	events []provider.StreamEvent
}

func (s *scriptedToolAdapter) ID() string { return s.id }

func (s *scriptedToolAdapter) ResolveModel(_ context.Context, modelID string) (provider.ModelSpec, error) {
	return provider.ModelSpec{
		ProviderID:         s.id,
		ModelID:            modelID,
		DisplayName:        "Scripted Tool Model",
		CapabilityRevision: "scripted-v1",
		Capabilities: provider.Capabilities{
			Streaming:       true,
			ToolCalls:       true,
			ContextWindow:   8192,
			MaxOutputTokens: 1024,
		},
	}, nil
}

func (s *scriptedToolAdapter) EstimateTokens(_ context.Context, _ provider.Request) (int, error) {
	return 64, nil
}

func (s *scriptedToolAdapter) Stream(ctx context.Context, _ provider.Request, emit func(provider.StreamEvent) error) provider.Outcome {
	for _, ev := range s.events {
		if ctx.Err() != nil {
			return provider.Outcome{
				RemoteCancelConfirmed: true,
				Err:                   apperr.New(apperr.CodeRunCancelled, "run.cancelled"),
			}
		}
		if err := emit(ev); err != nil {
			if ctx.Err() != nil {
				return provider.Outcome{
					RemoteCancelConfirmed: true,
					Err:                   apperr.New(apperr.CodeRunCancelled, "run.cancelled"),
				}
			}
			if ae, ok := err.(*apperr.Error); ok {
				return provider.Outcome{Err: ae}
			}
			e := apperr.New(apperr.CodeStorageUnavailable, "scripted.emit_failed")
			e.Cause = err
			return provider.Outcome{Err: e}
		}
	}
	return provider.Outcome{StopReason: "stop"}
}

func openToolTestEnv(t *testing.T, adapter provider.Adapter) (*sqlite.Store, chat.Service, *agent.Manager, *permissions.Evaluator, *tools.FixtureWebExecutor, storage.Conversation) {
	t.Helper()
	ctx := context.Background()
	store, err := sqlite.Open(ctx, filepath.Join(t.TempDir(), "tools.db"))
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })

	reg := tools.NewDefaultRegistry(nil)
	eval := permissions.NewEvaluator(store.GrantStore())
	// These approval tests exercise a Bot with automatic web access turned off.
	for _, capability := range []tools.Capability{tools.CapWebSearch, tools.CapFetchContent} {
		if err := eval.RevokeBotCapability(ctx, sqlite.DefaultBotID, storage.TriggerInteractive, capability); err != nil {
			t.Fatal(err)
		}
	}
	exec := tools.NewFixtureWebExecutor()

	mgr := agent.NewManager(store, adapter)
	t.Cleanup(func() { _ = mgr.Shutdown(context.Background()) })
	mgr.SetToolRuntime(reg, eval, exec)

	svc := chat.NewService(store)
	conv, err := svc.CreateConversation(ctx, chat.CreateInput{Title: "Research Test"})
	if err != nil {
		t.Fatalf("create conversation: %v", err)
	}
	return store, svc, mgr, eval, exec, conv
}

func waitForEventKind(t *testing.T, sub agent.Subscription, target storage.RunEventKind) storage.RunEvent {
	t.Helper()
	// Include cold extraction and native signature checks of the embedded Pi worker.
	timeout := time.After(12 * time.Second)
	for {
		select {
		case ev, ok := <-sub.Events():
			if !ok {
				t.Fatalf("subscription closed before receiving %s", target)
			}
			if ev.Kind == target {
				return ev
			}
		case <-timeout:
			t.Fatalf("timed out waiting for event %s", target)
		}
	}
}

func TestE13TurnGroupApprovalAndFollowUpPrompt(t *testing.T) {
	ctx := context.Background()
	adapter := &scriptedToolAdapter{
		id: "scripted",
		events: []provider.StreamEvent{
			{
				Kind: provider.StreamEventToolProposal,
				ToolProposal: &provider.ToolProposal{
					CallID:        "s1",
					ToolName:      "web_search",
					ArgumentsJSON: []byte(`{"query":"kipivo next roadmap"}`),
				},
			},
			{
				Kind: provider.StreamEventToolProposal,
				ToolProposal: &provider.ToolProposal{
					CallID:        "s2",
					ToolName:      "web_search",
					ArgumentsJSON: []byte(`{"query":"mygo desktop bindings"}`),
				},
			},
			{
				Kind: provider.StreamEventToolProposal,
				ToolProposal: &provider.ToolProposal{
					CallID:        "p1",
					ToolName:      "fetch_content",
					ArgumentsJSON: []byte(`{"url":"https://example.com/article"}`),
				},
			},
			{
				Kind:      provider.StreamEventTextDelta,
				TextDelta: "Done researching.",
			},
		},
	}

	store, _, mgr, _, exec, conv := openToolTestEnv(t, adapter)
	convID := conv.ID

	run1ID, err := mgr.StartRun(ctx, agent.StartRunInput{
		ClientRequestID:  "req-e13-1",
		ConversationID:   convID,
		ExpectedRevision: conv.SelectionRevision,
		Intent:           agent.IntentSend,
		Content:          "Research Kipivo",
		ProviderID:       "scripted",
		ModelID:          "m1",
	})
	if err != nil {
		t.Fatalf("start run1: %v", err)
	}

	sub1, err := mgr.WatchRun(ctx, run1ID, 0)
	if err != nil {
		t.Fatalf("watch run1: %v", err)
	}
	defer sub1.Close()

	approvalEv := waitForEventKind(t, sub1, storage.EventApprovalRequired)
	if exec.TotalDispatches() != 0 {
		t.Fatalf("expected 0 dispatches before approval, got %d", exec.TotalDispatches())
	}

	var payload struct {
		CallID string `json:"callId"`
	}
	_ = json.Unmarshal(approvalEv.Payload, &payload)
	if payload.CallID != "s1" {
		t.Fatalf("expected approval for s1, got %q", payload.CallID)
	}

	// Approve this turn for both web_search and fetch_content.
	if err := mgr.ResolveApproval(ctx, run1ID, "s1", permissions.ChoiceAllowRun, []tools.Capability{
		tools.CapWebSearch,
		tools.CapFetchContent,
	}); err != nil {
		t.Fatalf("resolve approval: %v", err)
	}

	waitForEventKind(t, sub1, storage.EventRunCompleted)
	mgr.Wait()

	if exec.DispatchCount("web_search") != 2 || exec.DispatchCount("fetch_content") != 1 {
		t.Fatalf("expected 2 searches and 1 fetch, got search=%d fetch=%d",
			exec.DispatchCount("web_search"), exec.DispatchCount("fetch_content"))
	}

	// Follow-up run in the same conversation must prompt again (ScopeRun does not leak).
	conv, err = store.Conversations().Get(ctx, convID)
	if err != nil {
		t.Fatalf("get conversation: %v", err)
	}
	adapter.events = []provider.StreamEvent{
		{
			Kind: provider.StreamEventToolProposal,
			ToolProposal: &provider.ToolProposal{
				CallID:        "s3",
				ToolName:      "web_search",
				ArgumentsJSON: []byte(`{"query":"follow up query"}`),
			},
		},
		{Kind: provider.StreamEventTextDelta, TextDelta: "Answered without web."},
	}
	run2ID, err := mgr.StartRun(ctx, agent.StartRunInput{
		ClientRequestID:  "req-e13-2",
		ConversationID:   convID,
		ExpectedRevision: conv.SelectionRevision,
		Intent:           agent.IntentSend,
		Content:          "Follow up",
		ProviderID:       "scripted",
		ModelID:          "m1",
	})
	if err != nil {
		t.Fatalf("start run2: %v", err)
	}
	sub2, err := mgr.WatchRun(ctx, run2ID, 0)
	if err != nil {
		t.Fatalf("watch run2: %v", err)
	}
	defer sub2.Close()

	waitForEventKind(t, sub2, storage.EventApprovalRequired)
	if err := mgr.ResolveApproval(ctx, run2ID, "s3", permissions.ChoiceDeny, nil); err != nil {
		t.Fatalf("deny s3: %v", err)
	}
	waitForEventKind(t, sub2, storage.EventRunCompleted)
	mgr.Wait()

	// Dispatch count must remain 3 (s3 was denied with 0 dispatches).
	if exec.TotalDispatches() != 3 {
		t.Fatalf("expected total dispatches to remain 3 after deny, got %d", exec.TotalDispatches())
	}
}

func TestE14SingleCallConsentConsumesS1AndPromptsS2(t *testing.T) {
	ctx := context.Background()
	identicalArgs := []byte(`{"query":"same query"}`)
	adapter := &scriptedToolAdapter{
		id: "scripted",
		events: []provider.StreamEvent{
			{
				Kind: provider.StreamEventToolProposal,
				ToolProposal: &provider.ToolProposal{
					CallID:        "s1",
					ToolName:      "web_search",
					ArgumentsJSON: identicalArgs,
				},
			},
			{
				Kind: provider.StreamEventToolProposal,
				ToolProposal: &provider.ToolProposal{
					CallID:        "s2",
					ToolName:      "web_search",
					ArgumentsJSON: identicalArgs,
				},
			},
			{Kind: provider.StreamEventTextDelta, TextDelta: "Final reply."},
		},
	}

	_, _, mgr, _, exec, conv := openToolTestEnv(t, adapter)

	runID, err := mgr.StartRun(ctx, agent.StartRunInput{
		ClientRequestID:  "req-e14",
		ConversationID:   conv.ID,
		ExpectedRevision: conv.SelectionRevision,
		Intent:           agent.IntentSend,
		Content:          "Check single call consent",
		ProviderID:       "scripted",
		ModelID:          "m1",
	})
	if err != nil {
		t.Fatalf("start run: %v", err)
	}
	sub, err := mgr.WatchRun(ctx, runID, 0)
	if err != nil {
		t.Fatalf("watch run: %v", err)
	}
	defer sub.Close()

	// S1 prompts; approve once.
	ev1 := waitForEventKind(t, sub, storage.EventApprovalRequired)
	var p1 struct {
		CallID string `json:"callId"`
	}
	_ = json.Unmarshal(ev1.Payload, &p1)
	if p1.CallID != "s1" {
		t.Fatalf("expected s1 approval, got %q", p1.CallID)
	}
	if err := mgr.ResolveApproval(ctx, runID, "s1", permissions.ChoiceAllowOnce, []tools.Capability{tools.CapWebSearch}); err != nil {
		t.Fatalf("allow once s1: %v", err)
	}

	// Repeating S1 approval must fail / have no effect.
	if err := mgr.ResolveApproval(ctx, runID, "s1", permissions.ChoiceAllowOnce, []tools.Capability{tools.CapWebSearch}); err == nil {
		t.Fatalf("expected duplicate s1 approval to fail")
	}

	// S2 must prompt again even with identical arguments; counts must be S1=1, S2=0.
	ev2 := waitForEventKind(t, sub, storage.EventApprovalRequired)
	var p2 struct {
		CallID string `json:"callId"`
	}
	_ = json.Unmarshal(ev2.Payload, &p2)
	if p2.CallID != "s2" {
		t.Fatalf("expected s2 approval, got %q", p2.CallID)
	}
	if exec.TotalDispatches() != 1 {
		t.Fatalf("expected exactly 1 dispatch (S1=1, S2=0), got %d", exec.TotalDispatches())
	}

	// Deny S2.
	if err := mgr.ResolveApproval(ctx, runID, "s2", permissions.ChoiceDeny, nil); err != nil {
		t.Fatalf("deny s2: %v", err)
	}
	waitForEventKind(t, sub, storage.EventRunCompleted)
	mgr.Wait()

	if exec.TotalDispatches() != 1 {
		t.Fatalf("expected final dispatches=1, got %d", exec.TotalDispatches())
	}
}

func TestE15RevokingBotGrantMidRunPromptsSubsequentSearch(t *testing.T) {
	ctx := context.Background()
	adapter := &scriptedToolAdapter{
		id: "scripted",
		events: []provider.StreamEvent{
			{
				Kind: provider.StreamEventToolProposal,
				ToolProposal: &provider.ToolProposal{
					CallID:        "s1",
					ToolName:      "web_search",
					ArgumentsJSON: []byte(`{"query":"first search"}`),
				},
			},
			{
				Kind: provider.StreamEventToolProposal,
				ToolProposal: &provider.ToolProposal{
					CallID:        "p1",
					ToolName:      "fetch_content",
					ArgumentsJSON: []byte(`{"url":"https://example.com/page"}`),
				},
			},
			{
				Kind: provider.StreamEventToolProposal,
				ToolProposal: &provider.ToolProposal{
					CallID:        "s2",
					ToolName:      "web_search",
					ArgumentsJSON: []byte(`{"query":"second search"}`),
				},
			},
			{Kind: provider.StreamEventTextDelta, TextDelta: "Finished after revoke."},
		},
	}

	store, _, mgr, eval, exec, conv := openToolTestEnv(t, adapter)

	// Enable persistent interactive web_search grant for the default Bot only.
	bot, err := store.Bots().EnsureDefault(ctx)
	if err != nil {
		t.Fatalf("get default bot: %v", err)
	}
	if err := eval.ResolveApproval(ctx, permissions.ResolveInput{
		BotID:        bot.ID,
		Trigger:      storage.TriggerInteractive,
		Capabilities: []tools.Capability{tools.CapWebSearch},
		Choice:       permissions.ChoiceAllowBot,
	}); err != nil {
		t.Fatalf("grant default bot web_search: %v", err)
	}

	runID, err := mgr.StartRun(ctx, agent.StartRunInput{
		ClientRequestID:  "req-e15",
		ConversationID:   conv.ID,
		ExpectedRevision: conv.SelectionRevision,
		Intent:           agent.IntentSend,
		Content:          "Test mid-run revocation",
		ProviderID:       "scripted",
		ModelID:          "m1",
	})
	if err != nil {
		t.Fatalf("start run: %v", err)
	}
	sub, err := mgr.WatchRun(ctx, runID, 0)
	if err != nil {
		t.Fatalf("watch run: %v", err)
	}
	defer sub.Close()

	// S1 runs automatically, then P1 prompts.
	evP1 := waitForEventKind(t, sub, storage.EventApprovalRequired)
	var p1 struct {
		CallID string `json:"callId"`
	}
	_ = json.Unmarshal(evP1.Payload, &p1)
	if p1.CallID != "p1" {
		t.Fatalf("expected p1 prompt after automatic s1, got %q", p1.CallID)
	}
	if exec.DispatchCount("web_search") != 1 || exec.DispatchCount("fetch_content") != 0 {
		t.Fatalf("expected S1=1, P1=0, got search=%d fetch=%d",
			exec.DispatchCount("web_search"), exec.DispatchCount("fetch_content"))
	}

	// Revoke Bot web_search grant while P1 is waiting, then reject P1.
	if err := eval.RevokeBotCapability(ctx, bot.ID, storage.TriggerInteractive, tools.CapWebSearch); err != nil {
		t.Fatalf("revoke bot web_search: %v", err)
	}
	if err := mgr.ResolveApproval(ctx, runID, "p1", permissions.ChoiceDeny, nil); err != nil {
		t.Fatalf("deny p1: %v", err)
	}

	// S2 in the SAME run must now prompt because the Bot grant was revoked!
	evS2 := waitForEventKind(t, sub, storage.EventApprovalRequired)
	var p2 struct {
		CallID string `json:"callId"`
	}
	_ = json.Unmarshal(evS2.Payload, &p2)
	if p2.CallID != "s2" {
		t.Fatalf("expected fresh s2 prompt after revocation, got %q", p2.CallID)
	}
	if exec.DispatchCount("web_search") != 1 {
		t.Fatalf("expected S2=0 before approval (total search=1), got %d", exec.DispatchCount("web_search"))
	}

	if err := mgr.ResolveApproval(ctx, runID, "s2", permissions.ChoiceDeny, nil); err != nil {
		t.Fatalf("deny s2: %v", err)
	}
	waitForEventKind(t, sub, storage.EventRunCompleted)
	mgr.Wait()

	if exec.DispatchCount("web_search") != 1 || exec.DispatchCount("fetch_content") != 0 {
		t.Fatalf("expected final counts S1=1, P1=0, S2=0; got search=%d fetch=%d",
			exec.DispatchCount("web_search"), exec.DispatchCount("fetch_content"))
	}
}

func TestCancelWhileWaitingApprovalEndsCleanly(t *testing.T) {
	ctx := context.Background()
	adapter := &scriptedToolAdapter{
		id: "scripted",
		events: []provider.StreamEvent{
			{
				Kind: provider.StreamEventToolProposal,
				ToolProposal: &provider.ToolProposal{
					CallID:        "s-cancel",
					ToolName:      "web_search",
					ArgumentsJSON: []byte(`{"query":"cancel me"}`),
				},
			},
		},
	}

	store, _, mgr, _, exec, conv := openToolTestEnv(t, adapter)
	runID, err := mgr.StartRun(ctx, agent.StartRunInput{
		ClientRequestID:  "req-cancel-wait",
		ConversationID:   conv.ID,
		ExpectedRevision: conv.SelectionRevision,
		Intent:           agent.IntentSend,
		Content:          "Cancel while waiting",
		ProviderID:       "scripted",
		ModelID:          "m1",
	})
	if err != nil {
		t.Fatalf("start run: %v", err)
	}
	sub, err := mgr.WatchRun(ctx, runID, 0)
	if err != nil {
		t.Fatalf("watch run: %v", err)
	}
	defer sub.Close()

	waitForEventKind(t, sub, storage.EventApprovalRequired)
	if _, err := mgr.CancelRun(ctx, runID); err != nil {
		t.Fatalf("cancel run: %v", err)
	}
	waitForEventKind(t, sub, storage.EventRunCancelled)
	mgr.Wait()

	run, err := store.Runs().Get(ctx, runID)
	if err != nil {
		t.Fatalf("get run: %v", err)
	}
	if run.Status != storage.RunStatusCancelled {
		t.Fatalf("expected cancelled status, got %s", run.Status)
	}
	if exec.TotalDispatches() != 0 {
		t.Fatalf("expected 0 dispatches on cancelled approval, got %d", exec.TotalDispatches())
	}
}

func TestOpenAIMultiStepToolLoopSendsToolsApprovesAndReturnsToolResult(t *testing.T) {
	ctx := context.Background()
	creds := provider.NewMemoryCredentialStore()
	if err := creds.Put(ctx, "key:openai-e2e", "sk-test-key"); err != nil {
		t.Fatalf("put cred: %v", err)
	}

	var (
		mu       sync.Mutex
		reqCount int
		reqs     []map[string]any
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		mu.Lock()
		reqCount++
		step := reqCount
		reqs = append(reqs, body)
		mu.Unlock()

		w.Header().Set("Content-Type", "text/event-stream")
		if step == 1 {
			frames := []string{
				`data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_oa_1","function":{"name":"web_search","arguments":"{\"query\":"}}]}}]}`,
				`data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"kipivo\"}"}}]}}]}`,
				`data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}`,
				`data: [DONE]`,
			}
			for _, f := range frames {
				fmt.Fprintf(w, "%s\n\n", f)
			}
			return
		}
		frames := []string{
			`data: {"choices":[{"delta":{"content":"Based on search: Kipivo is ready."}}]}`,
			`data: {"choices":[{"delta":{},"finish_reason":"stop"}]}`,
			`data: [DONE]`,
		}
		for _, f := range frames {
			fmt.Fprintf(w, "%s\n\n", f)
		}
	}))
	defer srv.Close()

	adapter := provider.NewOpenAIAdapter(provider.OpenAIConfig{
		ID:            "openai-e2e",
		Endpoint:      srv.URL,
		CredentialRef: "key:openai-e2e",
		Credentials:   creds,
		HTTPClient:    srv.Client(),
		Models: []provider.ModelSpec{
			{
				ProviderID:         "openai-e2e",
				ModelID:            "gpt-tools",
				DisplayName:        "GPT Tools",
				CapabilityRevision: "v1",
				Capabilities: provider.Capabilities{
					Streaming:       true,
					ToolCalls:       true,
					ContextWindow:   8192,
					MaxOutputTokens: 1024,
				},
			},
		},
	})

	store, svc, mgr, _, exec, conv := openToolTestEnv(t, adapter)
	runID, err := mgr.StartRun(ctx, agent.StartRunInput{
		ClientRequestID:  "req-openai-loop",
		ConversationID:   conv.ID,
		ExpectedRevision: conv.SelectionRevision,
		Intent:           agent.IntentSend,
		Content:          "Search Kipivo status",
		ProviderID:       "openai-e2e",
		ModelID:          "gpt-tools",
	})
	if err != nil {
		t.Fatalf("start run: %v", err)
	}
	sub, err := mgr.WatchRun(ctx, runID, 0)
	if err != nil {
		t.Fatalf("watch run: %v", err)
	}
	defer sub.Close()

	waitForEventKind(t, sub, storage.EventApprovalRequired)
	if err := mgr.ResolveApproval(ctx, runID, "call_oa_1", permissions.ChoiceAllowOnce, []tools.Capability{tools.CapWebSearch}); err != nil {
		t.Fatalf("approve call_oa_1: %v", err)
	}
	waitForEventKind(t, sub, storage.EventRunCompleted)
	mgr.Wait()

	if exec.DispatchCount("web_search") != 1 {
		t.Fatalf("expected 1 web_search dispatch, got %d", exec.DispatchCount("web_search"))
	}

	mu.Lock()
	defer mu.Unlock()
	if reqCount != 2 {
		t.Fatalf("expected 2 OpenAI requests (proposal + synthesis), got %d", reqCount)
	}
	// Step 1 must include registered tool definitions.
	step1Tools, _ := reqs[0]["tools"].([]any)
	if len(step1Tools) != 2 {
		t.Fatalf("expected 2 tools advertised on step 1, got %d", len(step1Tools))
	}
	// Step 2 must include the assistant tool_calls message and role="tool" result message.
	step2Raw, _ := json.Marshal(reqs[1]["messages"])
	step2Str := string(step2Raw)
	if !strings.Contains(step2Str, `"role":"tool"`) || !strings.Contains(step2Str, `"tool_call_id":"call_oa_1"`) {
		t.Fatalf("expected step 2 messages to contain tool result for call_oa_1, got %s", step2Str)
	}

	snap, err := svc.GetConversation(ctx, conv.ID)
	if err != nil {
		t.Fatalf("get snapshot: %v", err)
	}
	last := snap.SelectedPath[len(snap.SelectedPath)-1]
	if last.Role != storage.RoleAssistant || len(last.Parts) == 0 || !strings.Contains(last.Parts[0].Content, "Kipivo is ready") {
		t.Fatalf("expected synthesized assistant message, got %+v", last)
	}
	_ = store
}

func TestToolLoopStopsAtConfiguredMaxToolSteps(t *testing.T) {
	ctx := context.Background()
	creds := provider.NewMemoryCredentialStore()
	_ = creds.Put(ctx, "key:loop", "sk-loop")

	var hits int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits++
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_%d\",\"function\":{\"name\":\"web_search\",\"arguments\":\"{\\\"query\\\":\\\"repeat\\\"}\"}}]}}]}\n\n", hits)
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\n")
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer srv.Close()

	adapter := provider.NewOpenAIAdapter(provider.OpenAIConfig{
		ID:            "openai-loop",
		Endpoint:      srv.URL,
		CredentialRef: "key:loop",
		Credentials:   creds,
		HTTPClient:    srv.Client(),
		Models: []provider.ModelSpec{
			{
				ProviderID:         "openai-loop",
				ModelID:            "gpt-loop",
				CapabilityRevision: "v1",
				Capabilities: provider.Capabilities{
					Streaming:       true,
					ToolCalls:       true,
					ContextWindow:   8192,
					MaxOutputTokens: 1024,
				},
			},
		},
	})

	store, _, mgr, eval, _, conv := openToolTestEnv(t, adapter)
	mgr.SetMaxToolSteps(2)
	bot, _ := store.Bots().EnsureDefault(ctx)
	_ = eval.ResolveApproval(ctx, permissions.ResolveInput{
		BotID:        bot.ID,
		Trigger:      storage.TriggerInteractive,
		Capabilities: []tools.Capability{tools.CapWebSearch},
		Choice:       permissions.ChoiceAllowBot,
	})

	runID, err := mgr.StartRun(ctx, agent.StartRunInput{
		ClientRequestID:  "req-max-steps",
		ConversationID:   conv.ID,
		ExpectedRevision: conv.SelectionRevision,
		Intent:           agent.IntentSend,
		Content:          "Loop forever",
		ProviderID:       "openai-loop",
		ModelID:          "gpt-loop",
	})
	if err != nil {
		t.Fatalf("start run: %v", err)
	}
	sub, err := mgr.WatchRun(ctx, runID, 0)
	if err != nil {
		t.Fatalf("watch run: %v", err)
	}
	defer sub.Close()

	waitForEventKind(t, sub, storage.EventRunFailed)
	mgr.Wait()

	if hits != 2 {
		t.Fatalf("expected tool loop to stop at maxToolSteps=2, got %d requests", hits)
	}
	finished, err := store.Runs().Get(ctx, runID)
	if err != nil || finished.Status != storage.RunStatusFailed {
		t.Fatalf("expected run to fail at maxToolSteps, got %+v err=%v", finished, err)
	}
}

func TestPhase3NamedBotIsolationGrantsAndInstructions(t *testing.T) {
	ctx := context.Background()
	creds := provider.NewMemoryCredentialStore()
	_ = creds.Put(ctx, "key:iso", "sk-iso")

	var (
		mu               sync.Mutex
		lastSystemPrompt string
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Messages []struct {
				Role    string `json:"role"`
				Content string `json:"content"`
			} `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		mu.Lock()
		for _, m := range body.Messages {
			if m.Role == "system" {
				lastSystemPrompt = m.Content
			}
		}
		mu.Unlock()

		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_iso\",\"function\":{\"name\":\"web_search\",\"arguments\":\"{\\\"query\\\":\\\"isolation\\\"}\"}}]}}]}\n\n")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n")
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer srv.Close()

	adapter := provider.NewOpenAIAdapter(provider.OpenAIConfig{
		ID:            "openai-iso",
		Endpoint:      srv.URL,
		CredentialRef: "key:iso",
		Credentials:   creds,
		HTTPClient:    srv.Client(),
		Models: []provider.ModelSpec{
			{
				ProviderID:         "openai-iso",
				ModelID:            "gpt-iso",
				CapabilityRevision: "v1",
				Capabilities: provider.Capabilities{
					Streaming:       true,
					ToolCalls:       true,
					ContextWindow:   8192,
					MaxOutputTokens: 1024,
				},
			},
		},
	})

	store, svc, mgr, eval, exec, _ := openToolTestEnv(t, adapter)

	// Configure Bot A (default) with custom instructions AND automatic web_search grant.
	botA, err := store.Bots().EnsureDefault(ctx)
	if err != nil {
		t.Fatalf("ensure default bot: %v", err)
	}
	botA.Instructions = "SECRET_BOT_A_INSTRUCTIONS"
	if _, err := store.Bots().Update(ctx, botA); err != nil {
		t.Fatalf("update bot A: %v", err)
	}
	if err := eval.ResolveApproval(ctx, permissions.ResolveInput{
		BotID:        botA.ID,
		Trigger:      storage.TriggerInteractive,
		Capabilities: []tools.Capability{tools.CapWebSearch},
		Choice:       permissions.ChoiceAllowBot,
	}); err != nil {
		t.Fatalf("grant bot A web_search: %v", err)
	}

	// Create Bot B with distinct instructions and NO grants.
	botB := storage.Bot{
		ID:           "bot_named_b",
		Revision:     1,
		Name:         "Isolated Bot B",
		Instructions: "BOT_B_ONLY_INSTRUCTIONS",
		IsDefault:    false,
	}
	if err := store.Bots().Create(ctx, botB); err != nil {
		t.Fatalf("create bot B: %v", err)
	}
	if err := eval.RevokeBotCapability(ctx, botB.ID, storage.TriggerInteractive, tools.CapWebSearch); err != nil {
		t.Fatal(err)
	}
	convB, err := svc.CreateConversation(ctx, chat.CreateInput{
		BotID: botB.ID,
		Title: "Bot B Chat",
	})
	if err != nil {
		t.Fatalf("create convB: %v", err)
	}

	runID, err := mgr.StartRun(ctx, agent.StartRunInput{
		ClientRequestID:  "req-bot-b-iso",
		ConversationID:   convB.ID,
		ExpectedRevision: convB.SelectionRevision,
		Intent:           agent.IntentSend,
		Content:          "Try web search as Bot B",
		ProviderID:       "openai-iso",
		ModelID:          "gpt-iso",
	})
	if err != nil {
		t.Fatalf("start run on bot B: %v", err)
	}
	sub, err := mgr.WatchRun(ctx, runID, 0)
	if err != nil {
		t.Fatalf("watch run: %v", err)
	}
	defer sub.Close()

	// Bot B MUST prompt for approval (must NOT inherit Bot A's grant) with 0 dispatches.
	waitForEventKind(t, sub, storage.EventApprovalRequired)
	if exec.TotalDispatches() != 0 {
		t.Fatalf("expected 0 dispatches for isolated Bot B, got %d", exec.TotalDispatches())
	}

	// Bot B MUST receive only Bot B's instructions, never Bot A's.
	mu.Lock()
	gotPrompt := lastSystemPrompt
	mu.Unlock()
	if !strings.HasPrefix(gotPrompt,"BOT_B_ONLY_INSTRUCTIONS") || strings.Contains(gotPrompt,"SECRET_BOT_A_INSTRUCTIONS") || !strings.Contains(gotPrompt,"web_search") {
		t.Fatal("missing web guidance or cross-Bot instructions")
	}

	if err := mgr.ResolveApproval(ctx, runID, "call_iso", permissions.ChoiceDeny, nil); err != nil {
		t.Fatalf("deny bot B call: %v", err)
	}
	waitForEventKind(t, sub, storage.EventRunCompleted)
	mgr.Wait()
}

func TestComposerGrantsOnlySelectedCapabilities(t *testing.T) {
	for _, scope := range []string{"web", "search"} {
		ctx := context.Background()
		adapter := &scriptedToolAdapter{id: "scripted", events: []provider.StreamEvent{
			{Kind: provider.StreamEventToolProposal, ToolProposal: &provider.ToolProposal{CallID: "s", ToolName: "web_search", ArgumentsJSON: []byte(`{"query":"fixture"}`)}},
			{Kind: provider.StreamEventToolProposal, ToolProposal: &provider.ToolProposal{CallID: "p", ToolName: "fetch_content", ArgumentsJSON: []byte(`{"url":"https://example.com/article"}`)}},
			{Kind: provider.StreamEventTextDelta, TextDelta: "ok"},
		}}
		db, _, mgr, _, _, conv := openToolTestEnv(t, adapter)
		mgr.SetApprovalTimeout(time.Second)
		id, err := mgr.StartRun(ctx, agent.StartRunInput{ConversationID: conv.ID, ClientRequestID: scope, ExpectedRevision: conv.SelectionRevision, Intent: agent.IntentSend, Content: "test", ProviderID: "scripted", ModelID: "m1", WebScope: scope})
		if err != nil {
			t.Fatal(err)
		}
		mgr.Wait()
		events, err := db.Runs().ListEventsAfter(ctx, id, 0)
		if err != nil {
			t.Fatal(err)
		}
		prompts, finished := 0, 0
		for _, event := range events {
			if event.Kind == storage.EventApprovalRequired {
				prompts++
			}
			if event.Kind == storage.EventToolFinished {
				finished++
			}
		}
		if (scope == "web" && (prompts != 0 || finished != 2)) || (scope == "search" && prompts != 1) {
			t.Fatalf("scope %s got %d prompts and %d results", scope, prompts, finished)
		}
	}
}
