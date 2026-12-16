package agent_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/extensions"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/skills"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/tools"
)

func TestPiMCPApprovalAndRevocation(t *testing.T) {
	ctx := t.Context()
	var calls atomic.Int32
	server := sdk.NewServer(&sdk.Implementation{Name: "test", Version: "1"}, nil)
	type Input struct {
		Text string `json:"text"`
	}
	sdk.AddTool(server, &sdk.Tool{Name: "echo", Description: "Echo text"}, func(_ context.Context, _ *sdk.CallToolRequest, in Input) (*sdk.CallToolResult, any, error) {
		calls.Add(1)
		return &sdk.CallToolResult{Content: []sdk.Content{&sdk.TextContent{Text: in.Text}}}, nil, nil
	})
	srv := httptest.NewServer(sdk.NewStreamableHTTPHandler(func(*http.Request) *sdk.Server { return server }, &sdk.StreamableHTTPOptions{Stateless: true, JSONResponse: true}))
	defer srv.Close()
	adapter := &scriptedToolAdapter{id: "scripted"}
	store, _, mgr, _, _, conv := openToolTestEnv(t, adapter)
	hub := store.MCP()
	for _, bad := range []string{"http://example.invalid:80", "http://localhost:8000", "http://user:pass@127.0.0.1:123", "http://127.0.0.1:123?key=x"} {
		if err := hub.Discover(ctx, conv.BotID, "test", bad); err == nil {
			t.Fatal("unsafe endpoint accepted")
		}
	}
	if err := hub.Discover(ctx, conv.BotID, "test", srv.URL); err != nil {
		t.Fatal(err)
	}
	if specs, err := hub.Tools(ctx, conv.BotID); err != nil || len(specs) != 0 {
		t.Fatal("automatic activation")
	}
	servers, err := hub.List(ctx, conv.BotID)
	if err != nil || len(servers) != 1 {
		t.Fatal(err)
	}
	id := servers[0].ID
	if err := hub.Configure(ctx, conv.BotID, id, true, false); err != nil {
		t.Fatal(err)
	}
	specs, err := hub.Tools(ctx, conv.BotID)
	if err != nil || len(specs) != 1 {
		t.Fatal(err)
	}
	spec := specs[0]
	mgr.SetBotTools(hub.Tools)
	args := []byte(`{"text":"fixture"}`)
	adapter.events = []provider.StreamEvent{{Kind: provider.StreamEventToolProposal, ToolProposal: &provider.ToolProposal{CallID: "echo", ToolName: spec.Name, ArgumentsJSON: args}}}
	run, err := mgr.StartRun(ctx, agent.StartRunInput{ClientRequestID: "mcp", ConversationID: conv.ID, ExpectedRevision: conv.SelectionRevision, Intent: agent.IntentSend, Content: "test", ProviderID: "scripted", ModelID: "m1"})
	if err != nil {
		t.Fatal(err)
	}
	sub, err := mgr.WatchRun(ctx, run, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer sub.Close()
	waitForEventKind(t, sub, storage.EventApprovalRequired)
	if calls.Load() != 0 {
		t.Fatal("executed before approval")
	}
	if err := mgr.ResolveApproval(ctx, run, "echo", permissions.ChoiceAllowOnce, nil); err != nil {
		t.Fatal(err)
	}
	waitForEventKind(t, sub, storage.EventRunCompleted)
	mgr.Wait()
	if calls.Load() != 1 {
		t.Fatal("expected one dispatch", calls.Load())
	}
	if err := hub.Configure(ctx, conv.BotID, id, false, false); err != nil {
		t.Fatal(err)
	}
	call, err := spec.Validate(args)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := spec.Dispatch(ctx, call); err == nil || calls.Load() != 1 {
		t.Fatal("revoked tool executed")
	}
	if err := hub.Configure(ctx, conv.BotID, id, true, false); err != nil {
		t.Fatal(err)
	}
	if _, err := spec.Dispatch(ctx, call); err == nil || calls.Load() != 1 {
		t.Fatal("old MCP approval survived reactivation")
	}
	fresh, err := hub.Tools(ctx, conv.BotID)
	if err != nil || len(fresh) != 1 || fresh[0].Name == spec.Name {
		t.Fatal("MCP capability reused", err)
	}
}

func TestPiPluginApprovalAndScheduledBlock(t *testing.T) {
	const source = `export default pi=>pi.registerTool({
   name:"count", description:"Count characters",
   parameters:{type:"object", properties:{text:{type:"string"}}, required:["text"]},
   async execute(id, {text}) {return {content:[{type:"text",text:id+" "+text.length}]}}
 })`
	ctx := t.Context()
	adapter := &scriptedToolAdapter{id: "scripted"}
	db, svc, mgr, _, _, conv := openToolTestEnv(t, adapter)
	lib := db.Plugins()
	info, err := extensions.InspectPlugin(ctx, "stats", source)
	if err != nil {
		t.Fatal(err)
	}
	if err := lib.Install(ctx, "stats", source, info.Version, ""); err != nil {
		t.Fatal(err)
	}
	if err := lib.Bind(ctx, conv.BotID, info.Name, info.Version, true); err != nil {
		t.Fatal(err)
	}
	mgr.SetBotTools(lib.Tools)
	specs, err := lib.Tools(ctx, conv.BotID)
	if err != nil || len(specs) != 1 {
		t.Fatal(err)
	}
	spec := specs[0]
	adapter.events = []provider.StreamEvent{{Kind: provider.StreamEventToolProposal, ToolProposal: &provider.ToolProposal{CallID: "count", ToolName: spec.Name, ArgumentsJSON: []byte(`{"text":"fixture"}`)}}}
	for _, tc := range []struct {
		name    string
		trigger storage.RunTrigger
		status  string
	}{{"interactive", storage.TriggerInteractive, "completed"}, {"scheduled", storage.TriggerScheduled, "blocked"}, {"revoked", storage.TriggerInteractive, "failed"}} {
		t.Run(tc.name, func(t *testing.T) {
			c, err := svc.CreateConversation(ctx, chat.CreateInput{Title: "fixture", BotID: conv.BotID})
			if err != nil {
				t.Fatal(err)
			}
			run, err := mgr.StartRun(ctx, agent.StartRunInput{ClientRequestID: tc.name, ConversationID: c.ID, ExpectedRevision: c.SelectionRevision, Intent: agent.IntentSend, Content: "test", ProviderID: "scripted", ModelID: "m1", Trigger: tc.trigger})
			if err != nil {
				t.Fatal(err)
			}
			sub, err := mgr.WatchRun(ctx, run, 0)
			if err != nil {
				t.Fatal(err)
			}
			defer sub.Close()
			if tc.trigger == storage.TriggerInteractive {
				waitForEventKind(t, sub, storage.EventApprovalRequired)
				if tc.name == "revoked" {
					if err := lib.Bind(ctx, conv.BotID, info.Name, info.Version, false); err != nil {
						t.Fatal(err)
					}
				}
				if err := mgr.ResolveApproval(ctx, run, "count", permissions.ChoiceAllowRun, []tools.Capability{tools.CapWebSearch}); err != nil {
					t.Fatal(err)
				}
			}
			ev := waitForEventKind(t, sub, storage.EventToolFinished)
			var result struct{ Status, Content string }
			if err := json.Unmarshal(ev.Payload, &result); err != nil || result.Status != tc.status {
				t.Fatalf("got status %s, want %s", result.Status, tc.status)
			}
			if tc.name == "interactive" && result.Content != "count 7" || tc.name != "interactive" && result.Content != "" {
				t.Fatal("unexpected plugin result")
			}
			mgr.Wait()
			if tc.trigger == storage.TriggerScheduled {
				if record, err := db.Runs().Get(ctx, run); err != nil || record.Status != storage.RunStatusBlocked {
					t.Fatal("scheduled plugin call did not fail closed", err)
				}
			}
			grants, err := db.GrantStore().ListActive(ctx, conv.BotID, tc.trigger, tools.CapWebSearch)
			if err != nil || len(grants) != 0 {
				t.Fatal("plugin prompt granted unrelated web access", err)
			}
		})
	}
}

type piRecordingAdapter struct {
	*scriptedToolAdapter
	requests []provider.Request
	read     bool
}

func (a *piRecordingAdapter) Stream(_ context.Context, r provider.Request, emit func(provider.StreamEvent) error) provider.Outcome {
	a.requests = append(a.requests, r)
	if a.read && len(a.requests) == 1 {
		for _, tool := range r.Tools {
			if strings.HasPrefix(tool.Name, "read_skill_") {
				_ = emit(provider.StreamEvent{Kind: provider.StreamEventToolProposal, ToolProposal: &provider.ToolProposal{ToolName: tool.Name, CallID: "read", ArgumentsJSON: []byte(`{"path":"SKILL.md"}`)}})
				return provider.Outcome{StopReason: "tool_calls"}
			}
		}
	}
	_ = emit(provider.StreamEvent{Kind: provider.StreamEventTextDelta, TextDelta: "done"})
	return provider.Outcome{StopReason: "stop"}
}

func TestPiOnDemandSkillRead(t *testing.T) {
	for _, tc := range []string{"allow", "revoke", "scheduled"} {
		t.Run(tc, func(t *testing.T) {
			ctx := t.Context()
			a := &piRecordingAdapter{scriptedToolAdapter: &scriptedToolAdapter{id: "scripted"}, read: true}
			db, _, m, _, _, conv := openToolTestEnv(t, a)
			lib := db.Skills()
			meta, err := lib.Install(ctx, skills.Package{Files: []skills.File{{Path: "SKILL.md", Content: "---\nname: audit\ndescription: inspect a plan\n---\nprivate-skill-fixture"}}}, "")
			if err != nil {
				t.Fatal(err)
			}
			if err := lib.Bind(ctx, conv.BotID, meta.Name, meta.Version, true, true); err != nil {
				t.Fatal(err)
			}
			in := agent.StartRunInput{ClientRequestID: "cmd", ConversationID: conv.ID, ExpectedRevision: conv.SelectionRevision, Intent: agent.IntentSend, Content: "test", ProviderID: "scripted", ModelID: "m1"}
			if tc == "scheduled" {
				in.Trigger = storage.TriggerScheduled
			}
			id, err := m.StartRun(ctx, in)
			if err != nil {
				t.Fatal(err)
			}
			sub, err := m.WatchRun(ctx, id, 0)
			if err != nil {
				t.Fatal(err)
			}
			defer sub.Close()
			if tc != "scheduled" {
				waitForEventKind(t, sub, storage.EventApprovalRequired)
				if tc == "revoke" {
					if err := lib.Bind(ctx, conv.BotID, meta.Name, meta.Version, false, false); err != nil {
						t.Fatal(err)
					}
					if err := lib.Bind(ctx, conv.BotID, meta.Name, meta.Version, true, true); err != nil {
						t.Fatal(err)
					}
				}
				if err := m.ResolveApproval(ctx, id, "read", permissions.ChoiceAllowOnce, nil); err != nil {
					t.Fatal(err)
				}
			}
			waitForEventKind(t, sub, storage.EventRunCompleted)
			m.Wait()
			first := a.requests[0]
			if strings.Contains(first.Instructions, "private-skill-fixture") {
				t.Fatal("skill body sent before approval")
			}
			if tc == "scheduled" {
				for _, def := range first.Tools {
					if strings.HasPrefix(def.Name, "read_skill_") {
						t.Fatal("scheduled discovery")
					}
				}
				return
			}
			if len(a.requests) != 2 {
				t.Fatal("missing follow-up request")
			}
			messages := a.requests[1].Messages
			last := messages[len(messages)-1]
			if last.ToolCallID != "read" || strings.Contains(last.Content, "private-skill-fixture") != (tc == "allow") {
				t.Fatal("wrong tool response")
			}
			events, err := db.Runs().ListEventsAfter(ctx, id, 0)
			if err != nil {
				t.Fatal(err)
			}
			for _, event := range events {
				if strings.Contains(string(event.Payload), "private-skill-fixture") {
					t.Fatal("skill persisted in run events")
				}
			}
		})
	}
}

func TestPiPromptPreviewAndRunIdentity(t *testing.T) {
	ctx := t.Context()
	a := &piRecordingAdapter{scriptedToolAdapter: &scriptedToolAdapter{id: "scripted"}}
	_, _, m, _, _, conv := openToolTestEnv(t, a)
	in := agent.StartRunInput{ClientRequestID: "cmd", ConversationID: conv.ID, ExpectedRevision: conv.SelectionRevision, Intent: agent.IntentSend, Content: "/translate English hello", ProviderID: "scripted", ModelID: "m1"}
	preview, err := m.Preview(ctx, conv.ID, in.ProviderID, in.ModelID, in.Content)
	if err != nil || !strings.Contains(preview.ExpandedPrompt, "English") || strings.Contains(preview.ExpandedPrompt, "/translate") {
		t.Fatal("preview missing", err)
	}
	run, err := m.StartRun(ctx, in)
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	if len(a.requests) != 1 || a.requests[0].Messages[0].Content != preview.ExpandedPrompt || strings.Contains(a.requests[0].Instructions, "English") {
		t.Fatal("preview or user role mismatch")
	}
	if replay, err := m.StartRun(ctx, in); err != nil || replay != run {
		t.Fatal("idempotency", err)
	}
	in.Trigger = storage.TriggerScheduled
	if _, err := m.StartRun(ctx, in); err == nil {
		t.Fatal("cross-trigger replay")
	}
}
