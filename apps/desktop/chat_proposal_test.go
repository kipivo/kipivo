package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/localrpc"
	"kipivo.local/kipivo/internal/scheduler"
	"kipivo.local/kipivo/internal/storage"
)

// Exercise the desktop command path, actual OpenAI-compatible transport,
// bundled Pi loop and local review boundaries with a disposable profile.
func TestNativeChatScheduleOverBridge(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	a := testHost(t)
	if err := a.activate(a.windowContext(), preferenceOwner("https://example.invalid", "native-schedule")); err != nil {
		t.Fatal(err)
	}
	h := a.host
	invoke := func(method string, input any) any {
		t.Helper()
		raw, err := json.Marshal(input)
		if err != nil {
			t.Fatal(err)
		}
		out, err := h.invoke(ctx, localrpc.Request{Method: method, Args: []json.RawMessage{raw}})
		if err != nil {
			t.Fatalf("bridge %s: %v", method, err)
		}
		return out
	}
	var calls atomic.Int32
	const draft = "En diez minutos recuérdame leer el libro"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Model    string
			Messages []struct{ Role, Content string }
			Tools    []struct {
				Function struct {
					Name, Description string
					Parameters        struct{ Properties map[string]json.RawMessage }
				}
			}
			Max json.RawMessage `json:"max_tokens"`
		}
		if json.NewDecoder(r.Body).Decode(&req) != nil || req.Model != "chat-test" || req.Max != nil ||
			!strings.HasPrefix(r.Header.Get("X-Client-Request-Id"), "chat_") || len(req.Messages) != 2 || req.Messages[1].Content != draft || calls.Add(1) != 1 {
			t.Error("unexpected provider request, budget or duplicate call")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		offered := 0
		for _, tool := range req.Tools {
			switch tool.Function.Name {
			case "propose_schedule":
				offered++
				if !strings.Contains(tool.Function.Description, "Europe/Madrid") || tool.Function.Parameters.Properties["when"] == nil || tool.Function.Parameters.Properties["providerId"] != nil {
					t.Error("unexpected schema or time zone")
				}
			case "route_message":
				t.Error("exposed classification in the chat loop")
			}
		}
		if offered != 1 {
			t.Error("missing or duplicate proposal tool")
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-proposal","type":"function","function":{"name":"propose_schedule","arguments":"{\"kind\":\"once\",\"action\":\"reminder\","}}]}}]}

data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"when\":\"En diez minutos\",\"afterSeconds\":600,\"text\":\"leer el libro\"}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":216,"completion_tokens":68}}

data: [DONE]

`)
	}))
	defer server.Close()
	saved, err := h.providers.SaveProvider(SaveProviderInput{DisplayName: "Local Chat", Endpoint: server.URL, APIKey: "test"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = h.providers.SaveModelSettings(storage.ModelSettings{ProviderID: saved.ID, ModelID: "chat-test", ToolCalls: true, ContextWindow: 32768}); err != nil {
		t.Fatal(err)
	}
	snap, err := h.chat.createConversation(chat.CreateInput{})
	if err != nil {
		t.Fatal(err)
	}
	c := snap.Conversation
	ref := ConversationRef{ConversationID: c.ID}
	capabilityQuery := ChatQuery{Capabilities: &RunCapabilitiesQuery{
		BotID: c.BotID, ProviderID: saved.ID, ModelID: "chat-test", ScheduleTimezone: "Europe/Madrid",
	}}
	caps := invoke("Chat.Query", capabilityQuery).(ChatQueryResult).Capabilities
	if caps == nil || caps.Model.ModelID != "chat-test" || !caps.Capabilities.Proposals.Schedule || !caps.Capabilities.Proposals.Memory ||
		caps.Capabilities.Tools.WebSearch != agent.ToolGranted || caps.Capabilities.Tools.Delegation != agent.ToolUnavailable {
		t.Fatal("missing composer capabilities")
	}
	invoke("Bots.SetBotWebPermission", SetBotScopedWebPermissionInput{BotID: c.BotID, Capability: "web_search", Enabled: false})
	caps = invoke("Chat.Query", capabilityQuery).(ChatQueryResult).Capabilities
	if caps == nil || caps.Capabilities.Tools.WebSearch != agent.ToolRequiresApproval || caps.Capabilities.Tools.WebFetch != agent.ToolGranted || !caps.Capabilities.Proposals.Schedule {
		t.Fatal("search revocation changed unrelated capabilities")
	}
	query := ChatQuery{Context: &ContextQuery{ConversationRef: ref, ProviderID: saved.ID, ModelID: "chat-test", Draft: draft, ScheduleTimezone: "Europe/Madrid"}}
	preview := invoke("Chat.Query", query).(ChatQueryResult).Context
	if preview == nil || !strings.Contains(preview.Instructions, "propose_schedule") || calls.Load() != 0 {
		t.Fatal("context preview sent a request or missed proposal schema")
	}
	cmd := agent.StartRunInput{ConversationID: c.ID, ClientRequestID: uuid.NewString(), ExpectedRevision: c.SelectionRevision, Content: draft, ProviderID: saved.ID, ModelID: "chat-test", ScheduleTimezone: "Europe/Madrid"}
	id := invoke("Chat.StartRun", cmd).(string)
	sub, err := h.runtime.Runs.WatchRun(ctx, id, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer sub.Close()
	var terminal bool
	for event := range sub.Events() {
		if event.Kind == storage.EventRunCompleted {
			terminal = true
		}
		if event.Kind == storage.EventToolRequested || event.Kind == storage.EventApprovalRequired || strings.Contains(string(event.Payload), "afterSeconds") {
			t.Fatal("proposal content dispatched or stored as a tool")
		}
	}
	if !terminal {
		t.Fatal("proposal run failed")
	}
	load := func(composer bool) *chat.Snapshot {
		return invoke("Chat.Query", ChatQuery{Get: &ConversationLookup{ConversationRef: ref, WithComposer: composer}}).(ChatQueryResult).Get
	}
	before := load(false)
	if before == nil || before.ScheduleProposalID == "" || len(before.SelectedPath) != 2 || before.ActiveRun != nil {
		t.Fatal("terminal snapshot missing proposal handle")
	}
	if load(true).ScheduleProposalID != before.ScheduleProposalID {
		t.Fatal("lost proposal on reopen")
	}
	src := scheduler.ScheduleSource{ConversationID: c.ID, SelectionRevision: before.Conversation.SelectionRevision, ProposalID: before.ScheduleProposalID}
	p := invoke("Schedules.Query", ScheduleQuery{Proposal: &src}).(ScheduleQueryResult).Proposal
	if p == nil || p.ReviewID == "" || p.Form == nil || p.Form.Text != "leer el libro" || p.Form.Timezone != "Europe/Madrid" {
		t.Fatal("failed local review")
	}
	if rows, err := h.runtime.Store.Schedules().List(ctx); err != nil || len(rows) != 0 {
		t.Fatal("created a schedule without confirmation", err)
	}
	in := ScheduleCommand{Create: &scheduler.ScheduleConfirm{RequestID: uuid.NewString(), ReviewID: p.ReviewID}}
	receipt := invoke("Schedules.Invoke", in).(ScheduleCommandResult).Receipt
	if receipt == nil || load(false).ScheduleProposalID != "" || calls.Load() != 1 {
		t.Fatal("unexpected dispatch or stale draft after confirm")
	}
	if log, err := h.runtime.Store.Conversations().Calls(ctx, c.ID, 5); err != nil || len(log) != 1 || log[0].Kind != "chat" || log[0].InputTokens == nil || *log[0].InputTokens != 216 {
		t.Fatal("incorrect native accounting", err)
	}
}

func TestNativeChatMemoryOverBridge(t *testing.T) {
	ctx := t.Context()
	a := testHost(t)
	if err := a.activate(a.windowContext(), preferenceOwner("https://example.invalid", "native-memory")); err != nil {
		t.Fatal(err)
	}
	h := a.host
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Tools []struct{ Function struct{ Name string } }
		}
		if json.NewDecoder(r.Body).Decode(&request) != nil || calls.Add(1) != 1 {
			t.Error("unexpected memory follow-up or invalid provider request")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		var count int
		for _, tool := range request.Tools {
			if tool.Function.Name == "propose_schedule" {
				t.Error("schedule offered without a timezone")
			}
			if tool.Function.Name == "propose_memory" {
				count++
			}
		}
		if count != 1 {
			t.Error("incorrect number of memory tools")
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, `data: {"choices":[{"delta":{"content":"Claro."}}]}

data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-note","type":"function","function":{"name":"propose_memory","arguments":"{\"quote\":\"Prefiero "}}]}}]}

data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"respuestas cortas\"}"}}]},"finish_reason":"tool_calls"}]}

data: [DONE]

`)
	}))
	defer server.Close()
	saved, err := h.providers.SaveProvider(SaveProviderInput{DisplayName: "Memory test", Endpoint: server.URL, APIKey: "test"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = h.providers.SaveModelSettings(storage.ModelSettings{ProviderID: saved.ID, ModelID: "chat-test", ToolCalls: true, ContextWindow: 32768}); err != nil {
		t.Fatal(err)
	}
	created, err := h.chat.createConversation(chat.CreateInput{})
	if err != nil {
		t.Fatal(err)
	}
	c := created.Conversation
	const input = "Prefiero respuestas cortas."
	for _, editing := range []bool{false, true} {
		preview, err := h.chat.Query(ctx, ChatQuery{Context: &ContextQuery{
			ConversationRef: ConversationRef{ConversationID: c.ID}, ProviderID: saved.ID, ModelID: "chat-test", Draft: input, Editing: editing,
		}})
		if err != nil || preview.Context == nil || strings.Contains(preview.Context.Instructions, "propose_memory") == editing ||
			strings.Contains(preview.Context.Instructions, "propose_schedule") || calls.Load() != 0 {
			t.Fatal("unexpected memory preview", err)
		}
	}
	_, err = h.chat.StartRun(agent.StartRunInput{ConversationID: c.ID, ClientRequestID: uuid.NewString(), ExpectedRevision: c.SelectionRevision, Content: input, ProviderID: saved.ID, ModelID: "chat-test"})
	if err != nil {
		t.Fatal(err)
	}
	h.runtime.Runs.Wait()
	snap, err := h.chat.getConversation(ctx, c.ID, true)
	if err != nil || len(snap.SelectedPath) != 2 || snap.ScheduleProposalID != "" || len(snap.SelectedPath[1].Parts) != 1 || snap.SelectedPath[1].Parts[0].Content != "Claro." {
		t.Fatal("memory suggestion changed the reply", err)
	}
	selection := PlanSelection{ConversationID: c.ID, Revision: snap.Conversation.SelectionRevision}
	result, err := h.tasks.Query(ctx, TaskQuery{State: &selection})
	if err != nil || result.State == nil || len(result.State.Candidates) != 1 || result.State.Candidates[0].ProposalID == "" || result.State.Candidates[0].Content != "Prefiero respuestas cortas" {
		t.Fatal("missing verified quote", err)
	}
	if rows, err := h.runtime.Store.Memories().ListByBot(ctx, c.BotID); err != nil || len(rows) != 0 {
		t.Fatal("unconfirmed write", err)
	}
	accept := true
	cmd := TaskCommand{Review: &MemoryReview{PlanSelection: selection, Candidate: result.State.Candidates[0], Accept: &accept}}
	if _, err = h.tasks.Invoke(ctx, cmd); err != nil {
		t.Fatal(err)
	}
	if rows, err := h.runtime.Store.Memories().ListByBot(ctx, c.BotID); err != nil || len(rows) != 1 || rows[0].SourceMessageID != snap.SelectedPath[0].ID || calls.Load() != 1 {
		t.Fatal("unexpected writes or requests", err)
	}
}
