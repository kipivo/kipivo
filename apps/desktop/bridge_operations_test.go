package main

import (
	"context"
	"encoding/json"
	jsonv2 "encoding/json/v2"
	"errors"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/egoist/mygo"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/localrpc"
	"kipivo.local/kipivo/internal/storage"
)

// MyGo exposes exported receiver methods. A helper made public accidentally
// must not become an alternative to a reviewed command.
func TestBoundChatAndTasks(t *testing.T) {
	for typ, want := range map[reflect.Type][]string{
		reflect.TypeFor[*Chat]():  {"BulkDeleteConversations", "Invoke", "Query", "ReadRunPage", "ResolveToolApproval", "StartRun"},
		reflect.TypeFor[*Tasks](): {"Invoke", "PreviewAttempt", "PreviewRestore", "Query", "RestorePlan", "SubmitAttempt"},
	} {
		var got []string
		for i := range typ.NumMethod() {
			got = append(got, typ.Method(i).Name)
		}
		if !slices.Equal(got, want) {
			t.Fatalf("unexpected %s bindings %v", typ, got)
		}
	}
}

func TestWorkspaceRoutesCoverBoundMethods(t *testing.T) {
	h := &workspaceHost{}
	remaining := maps.Clone(h.methods())
	for _, receiver := range []any{&h.chat, &h.tasks, &h.providers, &h.bots, &h.schedules, &h.automations} {
		typ := reflect.TypeOf(receiver)
		for i := range typ.NumMethod() {
			method := typ.Method(i)
			name := typ.Elem().Name() + "." + method.Name
			if name == "Schedules.TakeFocus" {
				continue // The GUI handles notification focus even in daemon mode.
			}
			if remaining[name] == nil {
				t.Errorf("missing workspace route %s", name)
			}
			delete(remaining, name)
		}
	}
	for name := range remaining {
		t.Errorf("unexpected workspace route %s", name)
	}
}

func TestChatOperationsRejectMixedCommandsBeforeWrites(t *testing.T) {
	c, m, db := workspaceFixture(t, t.TempDir())
	defer db.Close()
	snap, err := c.createConversation(chat.CreateInput{})
	if err != nil {
		t.Fatal(err)
	}
	id := snap.Conversation.ID
	save := func(content string) ChatCommand {
		return ChatCommand{Draft: &DraftSave{ConversationRef: ConversationRef{ConversationID: id}, Content: &content}}
	}
	if result, err := c.Invoke(t.Context(), save("preserve")); err != nil || result.Draft == nil || !*result.Draft {
		t.Fatal(err)
	}
	mixed := save("")
	mixed.Configure = &agent.Limits{Global: 1, Provider: 1, Model: 1}
	limits := m.Limits()
	for _, cmd := range []ChatCommand{
		{}, mixed,
		{Draft: &DraftSave{ConversationRef: ConversationRef{ConversationID: id}}},
		{Configure: &agent.Limits{}},
		{CancelBranch: &BranchCancellation{RunID: "run"}},
		{Create: &chat.CreateInput{}, Cleanup: &NoArguments{}},
	} {
		if _, err := c.Invoke(t.Context(), cmd); err == nil {
			t.Fatal("invalid operation accepted")
		}
	}
	if got, err := db.Conversations().Draft(t.Context(), id); err != nil || got != "preserve" || m.Limits() != limits {
		t.Fatal("rejected command changed state", err)
	}
	if page, err := c.Query(t.Context(), ChatQuery{List: &chat.ListInput{}}); err != nil || page.List == nil || len(page.List.Items) != 1 {
		t.Fatal("rejected command created a conversation", err)
	}
	if result, err := c.Invoke(t.Context(), save("")); err != nil || result.Draft == nil || !*result.Draft {
		t.Fatal(err)
	}
	if got, err := db.Conversations().Draft(t.Context(), id); err != nil || got != "" {
		t.Fatal("explicit empty draft ignored", err)
	}
	if _, err := c.Query(t.Context(), ChatQuery{Limits: &NoArguments{}, Calls: &CallListQuery{ConversationRef: ConversationRef{ConversationID: id}}}); err == nil {
		t.Fatal("ambiguous query accepted")
	}
	if _, err := c.Invoke(t.Context(), ChatCommand{Configure: mixed.Configure}); err != nil {
		t.Fatal(err)
	}
	got, err := c.Query(t.Context(), ChatQuery{Limits: &NoArguments{}})
	if err != nil || got.Limits == nil || *got.Limits != *mixed.Configure {
		t.Fatal("limits did not round trip", err)
	}
}

func TestNativeAndDaemonRejectUnknownAndNeverBroadenCancellation(t *testing.T) {
	c, _, db := workspaceFixture(t, t.TempDir())
	defer db.Close()
	for _, id := range []string{"one", "two", "right"} {
		seedBridgeRun(t, c, id, storage.TriggerInteractive)
	}
	host := workspaceHost{workspaceMount: workspaceMount{chat: *c}}
	for _, raw := range []string{
		`{"Tasks.SubmitAttempt":{}}`,
		`{"run.cancel":{"runId":"one"},"other":{}}`,
		`{"run.cancel":{"runId":"one"},"branch.cancel":{"runId":"one","callId":"b"}}`,
		`{"run.cancel":{"runId":"one"},"run.cancel":{"runId":"two"}}`,
		`{"run.cancel":{"runId":"one","callId":"b"}}`,
		`{"run.cancel":{"runId":"one","RUNID":"two"}}`,
		`{"run.cancel":{"runId":"one"},"RUN.CANCEL":{"runId":"two"}}`,
		`{"branch.cancel":{"runId":"one"}}`,
		`{"branch.cancel":null}`,
	} {
		if _, err := host.invoke(t.Context(), localrpc.Request{Method: "Chat.Invoke", Args: []json.RawMessage{json.RawMessage(raw)}}); err == nil {
			t.Errorf("malformed RPC command accepted: %s", raw)
		}
		var command ChatCommand
		if jsonv2.Unmarshal([]byte(raw), &command) == nil {
			if _, err := c.Invoke(t.Context(), command); err == nil {
				t.Errorf("malformed command accepted: %s", raw)
			}
		}
	}
	var cmd ChatCommand
	if err := jsonv2.Unmarshal([]byte(`{"run.cancel":{"runId":"right"}}`), &cmd); err != nil {
		t.Fatal(err)
	}
	out, err := c.Invoke(t.Context(), cmd)
	if err != nil || out.CancelRun == nil || *out.CancelRun != storage.RunStatusCancelled {
		t.Fatal("wrong cancellation scope", err)
	}
	for id, want := range map[string]storage.RunStatus{
		"one": storage.RunStatusRunning, "two": storage.RunStatusRunning, "right": storage.RunStatusCancelled,
	} {
		if run, err := db.Runs().Get(t.Context(), id); err != nil || run.Status != want {
			t.Errorf("unexpected cancellation for %s: status %s, want %s (%v)", id, run.Status, want, err)
		}
	}
}

func seedBridgeRun(t *testing.T, c *Chat, id string, trigger storage.RunTrigger) storage.Conversation {
	t.Helper()
	ctx := t.Context()
	conv, err := c.service.CreateConversation(ctx, chat.CreateInput{})
	if err != nil {
		t.Fatal(err)
	}
	if err := c.store.Messages().Create(ctx, storage.Message{
		ID: id, ConversationID: conv.ID, Role: storage.RoleUser, Position: 1, CompletionState: storage.CompletionComplete,
	}); err != nil {
		t.Fatal(err)
	}
	if err := c.store.Runs().Create(ctx, storage.Run{
		ID: id, ConversationID: conv.ID, InputMessageID: id, ClientRequestID: id, BotID: conv.BotID,
		BotRevision: 1, Trigger: trigger, Status: storage.RunStatusRunning,
	}); err != nil {
		t.Fatal(err)
	}
	return conv
}

func TestChatCannotControlPrivateScheduleExecution(t *testing.T) {
	ctx := t.Context()
	c, _, db := workspaceFixture(t, t.TempDir())
	defer db.Close()
	conv := seedBridgeRun(t, c, "private", storage.TriggerScheduled)
	if err := db.Schedules().Create(ctx, storage.Schedule{
		ID: "s", BotID: conv.BotID, Action: storage.ActionPrompt, TokenLimit: 100, ConfigHash: "hash", ProviderID: "fixture", ModelID: "fixture",
	}); err != nil {
		t.Fatal(err)
	}
	if ok, err := db.Schedules().CreateOccurrence(ctx, storage.ScheduleOccurrence{
		ID: "occ", ScheduleID: "s", ScheduledFor: time.Now(), Status: storage.OccurrencePending,
	}); err != nil || !ok {
		t.Fatal("create occurrence", err)
	}
	if err := db.Schedules().LinkExecution(ctx, "occ", conv.ID, "private"); err != nil {
		t.Fatal(err)
	}
	check := func(err error) {
		t.Helper()
		if e, ok := errors.AsType[*apperr.Error](err); !ok || e.DisplayKey != "run.not_found" {
			t.Errorf("private run exposed to chat: %v", err)
		}
	}
	_, err := c.ReadRunPage("private", 0)
	check(err)
	check(c.ResolveToolApproval(ResolveToolApprovalInput{RunID: "private", CallID: "tool", Choice: "deny"}))
	_, err = c.Invoke(ctx, ChatCommand{CancelBranch: &BranchCancellation{RunID: "private", CallID: "tool"}})
	check(err)
	_, err = c.Invoke(ctx, ChatCommand{CancelRun: &RunCancellation{RunID: "private"}})
	check(err)
	if run, err := db.Runs().Get(ctx, "private"); err != nil || run.Status != storage.RunStatusRunning {
		t.Error("bypassed the scheduler's occurrence check", err)
	}
}

func TestConversationListDefaultPageAcrossCodecs(t *testing.T) {
	c, _, db := workspaceFixture(t, t.TempDir())
	defer db.Close()
	for i := range 51 {
		if _, err := c.Invoke(t.Context(), ChatCommand{Create: &chat.CreateInput{Title: fmt.Sprintf("row %d", i)}}); err != nil {
			t.Fatal(err)
		}
	}
	var q ChatQuery
	if err := jsonv2.Unmarshal([]byte(`{"conversation.list":{}}`), &q); err != nil || q.List == nil {
		t.Fatal("missing default list input", err)
	}
	first, err := c.Query(t.Context(), q)
	if err != nil || first.List == nil || len(first.List.Items) != 50 || first.List.NextCursor == "" {
		t.Fatal("missing default conversation page", err)
	}
	host := workspaceHost{workspaceMount: workspaceMount{chat: *c}}
	// An omitted limit and an explicit zero both mean the default page size.
	for _, encode := range []func(any) ([]byte, error){json.Marshal, func(v any) ([]byte, error) { return jsonv2.Marshal(v) }} {
		raw, err := encode(q)
		if err != nil {
			t.Fatal(err)
		}
		got, err := host.invoke(t.Context(), localrpc.Request{Method: "Chat.Query", Args: []json.RawMessage{raw}})
		if err != nil || !reflect.DeepEqual(got, first) {
			t.Fatal("default list page changed in transit", err)
		}
	}
	next, err := c.Query(t.Context(), ChatQuery{List: &chat.ListInput{Cursor: first.List.NextCursor}})
	if err != nil || next.List == nil || len(next.List.Items) != 1 || next.List.NextCursor != "" {
		t.Fatal("missing final conversation page", err)
	}
}

func TestBridgeZeroValuesRoundTrip(t *testing.T) {
	for _, test := range []struct {
		reply any
		want  string
	}{
		{ChatCommand{Create: &chat.CreateInput{}}, `{"conversation.create":{}}`},
		{ChatQuery{Limits: &NoArguments{}}, `{"model.limits":{}}`},
		{ChatQueryResult{Receipt: new("")}, `{"run.receipt":""}`},
		{ChatCommandResult{Cleanup: new(0)}, `{"cleanup.retry":0}`},
		{ChatCommandResult{Remove: &FileCleanupState{}}, `{"attachment.remove":{}}`},
		{ChatQueryResult{Search: []storage.SearchHit{}}, `{"messages.search":[]}`},
		{TaskQueryResult{Plans: []*storage.TaskPlan{}}, `{"plans":[]}`},
		{TaskQueryResult{Plans: []*storage.TaskPlan{nil}}, `{"plans":[null]}`},
		{ChatCommandResult{Intent: new("")}, `{"conversation.intent":""}`},
		{ChatCommandResult{Draft: new(false)}, `{"draft.save":false}`},
		{ChatCommandResult{Configure: new(false)}, `{"model.configure":false}`},
		{ChatCommandResult{CancelRun: new(storage.RunStatus(""))}, `{"run.cancel":""}`},
		{ChatCommandResult{CancelBranch: new(false)}, `{"branch.cancel":false}`},
		{TaskCommandResult{Cancel: new(false)}, `{"cancel":false}`},
		{TaskCommandResult{Review: new(false)}, `{"memory.review":false}`},
		{TaskCommandResult{Review: new(true)}, `{"memory.review":true}`},
	} {
		for _, encode := range []func(any) ([]byte, error){json.Marshal, func(v any) ([]byte, error) { return jsonv2.Marshal(v) }} {
			raw, err := encode(test.reply)
			if err != nil || string(raw) != test.want {
				t.Fatalf("operation envelope %s, want %s, error %v", raw, test.want, err)
			}
		}
	}
}

func TestTaskOperationsRequireOneCommandAndExplicitDecisions(t *testing.T) {
	c, m, db := workspaceFixture(t, t.TempDir())
	defer db.Close()
	tasks := &Tasks{runs: m, store: db}
	snap, err := c.createConversation(chat.CreateInput{})
	if err != nil {
		t.Fatal(err)
	}
	selected := PlanSelection{ConversationID: snap.Conversation.ID, Revision: snap.Conversation.SelectionRevision}
	save := &PlanSave{PlanSelection: selected, Plan: &storage.TaskPlan{Goal: "plan", Steps: []storage.PlanStep{{Text: "first"}}}}
	for _, cmd := range []TaskCommand{
		{}, {Save: &PlanSave{PlanSelection: selected}}, {Save: save, Cancel: &AttemptRef{}},
		{Review: &MemoryReview{PlanSelection: selected}},
	} {
		if _, err := tasks.Invoke(t.Context(), cmd); err == nil {
			t.Fatal("invalid task operation")
		}
	}
	var unknown TaskCommand
	if err := jsonv2.Unmarshal(fmt.Appendf(nil, `{"plan.save":{"conversationId":%q,"revision":%d,"plan":{"goal":"unreviewed"}},"submit":{}}`, selected.ConversationID, selected.Revision), &unknown); err != nil {
		t.Fatal(err)
	}
	if _, err := tasks.Invoke(t.Context(), unknown); err == nil {
		t.Fatal("mixed command with unknown operation")
	}
	state, err := tasks.Query(t.Context(), TaskQuery{State: &selected})
	if err != nil || state.State == nil || state.State.Plan.Revision != 0 {
		t.Fatal("mutated plan before validation", err)
	}
	for _, q := range []TaskQuery{
		{}, {State: &selected, Workspace: &storage.WorkspaceTaskQuery{}},
		{Plans: &PlanLookup{ConversationID: selected.ConversationID}},
		{Plans: &PlanLookup{ConversationID: selected.ConversationID, Versions: []PlanReference{{Revision: 1}, {Revision: 2}, {Revision: 3}}}},
		{Plans: &PlanLookup{ConversationID: selected.ConversationID, Versions: []PlanReference{{Revision: 0}}}},
	} {
		if _, err := tasks.Query(t.Context(), q); err == nil {
			t.Fatal("invalid task query")
		}
	}
	if _, err := tasks.Invoke(t.Context(), TaskCommand{Save: save}); err != nil {
		t.Fatal(err)
	}
	plans, err := tasks.Query(t.Context(), TaskQuery{Plans: &PlanLookup{ConversationID: selected.ConversationID, Versions: []PlanReference{{Revision: 1}, {Revision: 1}}}})
	if err != nil || len(plans.Plans) != 2 || plans.Plans[0] == nil || plans.Plans[0].Goal != "plan" || plans.Plans[0] != plans.Plans[1] {
		t.Fatal("shared plan lost", err)
	}
}

func TestReadContextComesFromTransport(t *testing.T) {
	c, m, db := workspaceFixture(t, t.TempDir())
	defer db.Close()
	host := workspaceHost{workspaceMount: workspaceMount{chat: *c, tasks: Tasks{store: db, runs: m}}}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	for _, tc := range []struct{ method, query string }{
		{"Chat.Query", `{"messages.search":{"query":"fixture","limit":10}}`},
		{"Chat.Query", `{"context.preview":{"conversationId":"cancelled"}}`},
		{"Tasks.Query", `{"workspace":{}}`},
	} {
		req := localrpc.Request{Method: tc.method, Args: []json.RawMessage{json.RawMessage(tc.query)}}
		if _, err := host.invoke(ctx, req); !errors.Is(err, context.Canceled) {
			t.Errorf("%s lost cancellation: %v", tc.method, err)
		}
		req.Args = append([]json.RawMessage{json.RawMessage(`{}`)}, req.Args...)
		if _, err := host.invoke(t.Context(), req); !errors.Is(err, localrpc.ErrUnavailable) {
			t.Errorf("%s accepted a page-supplied context", tc.method)
		}
	}
}

func TestWorkspaceGateRejectsNonWorkspaceMethodsAfterLogin(t *testing.T) {
	a := testHost(t)
	owner := preferenceOwner("https://fixture.invalid", "owner")
	if err := a.activate(a.windowContext(), owner); err != nil {
		t.Fatal(err)
	}
	for _, method := range []string{"stop", "watch", "run", "lock", "Chat.SaveDraft", "Bots.Unknown", "NewService.Execute"} {
		called := false
		_, err := a.requireSession(t.Context(), mygo.CallInfo{Method: method}, func(context.Context) (any, error) {
			called = true
			return nil, nil
		})
		if err == nil || called {
			t.Errorf("workspace call reached unregistered handler %q", method)
		}
	}
}

func TestDaemonRejectsAmbiguousArgumentsBeforeMutation(t *testing.T) {
	a := testHost(t)
	h := a.host
	h.headless = true
	owner := preferenceOwner("https://fixture.invalid", "owner")
	if err := a.activateBackground(t.Context(), owner); err != nil {
		t.Fatal(err)
	}
	for _, raw := range []string{`{"name":"one","name":"two"}`, `{"NAME":"one","name":"two"}`, `{"name":"one","unexpected":true}`} {
		_, err := h.invoke(t.Context(), localrpc.Request{Method: "Bots.SaveBot", Args: []json.RawMessage{json.RawMessage(raw)}})
		if err == nil {
			t.Error("ambiguous RPC bot mutation was accepted")
		}
	}
	if bots, err := h.bots.ListBots(); err != nil || len(bots) != 1 {
		t.Fatal("invalid calls changed the workspace", err)
	}
}
