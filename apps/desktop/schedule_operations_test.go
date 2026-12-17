package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/localrpc"
	"kipivo.local/kipivo/internal/scheduler"
	"kipivo.local/kipivo/internal/storage"
)

func TestNotificationSettingMatchesLastCommittedWrite(t *testing.T) {
	a := testHost(t)
	a.host.headless = true
	if err := a.activateBackground(t.Context(), preferenceOwner("https://example.invalid", "settings")); err != nil {
		t.Fatal(err)
	}
	s := &a.host.schedules
	var writes sync.WaitGroup
	for i := range 16 {
		writes.Go(func() {
			enabled := i%2 == 0
			if got, err := s.setNotifications(t.Context(), enabled); err != nil || got != enabled {
				t.Error("preference not saved", err)
			}
		})
	}
	writes.Wait()
	saved, err := s.store.Notifications(t.Context())
	if err != nil || s.notifications.Load() != saved {
		t.Fatal("published preference disagrees with SQLite", err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := s.setNotifications(ctx, !saved); err == nil || s.notifications.Load() != saved {
		t.Fatal("failed write changed notification delivery")
	}
}

func TestScheduleBridgeRequiresSingleEligibleOperation(t *testing.T) {
	ctx := t.Context()
	a := testHost(t)
	owner := preferenceOwner("https://example.invalid", "clock")
	if err := a.activate(a.windowContext(), owner); err != nil {
		t.Fatal(err)
	}
	s := &a.host.schedules
	off := false
	cron := CreateScheduleInput{Name: "legacy", Timezone: "UTC", CronExpr: "0 9 * * *", Prompt: "test"}
	for _, cmd := range []ScheduleCommand{{}, {Notifications: &off, Cron: &cron}, {Unknown: map[string]json.RawMessage{"bad": nil}, Cron: &cron}, {Create: &scheduler.ScheduleConfirm{RequestID: uuid.NewString()}}} {
		if _, err := s.Invoke(ctx, cmd); err == nil {
			t.Fatal("invalid or conflicting action accepted")
		}
	}
	for _, args := range []string{`{"notifications":false,"notifications":true}`, `{"Notifications":false}`, `{"cron.create":{"name":"x","cronExpr":"0 10 * * *","prompt":"y","originConversationId":"not-yours"}}`, `{"create":{"requestId":"invalid","reviewId":"invalid","providerId":"p"}}`} {
		if _, err := a.host.invoke(ctx, localrpc.Request{Method: "Schedules.Invoke", Args: []json.RawMessage{json.RawMessage(args)}}); err == nil {
			t.Fatal("malformed transport command accepted")
		}
	}
	if rows, err := a.host.runtime.Store.Schedules().List(ctx); err != nil || len(rows) != 0 {
		t.Fatal("invalid command wrote a schedule", err)
	}
	result, err := s.Invoke(ctx, ScheduleCommand{Notifications: &off})
	if err != nil || result.Notifications == nil || *result.Notifications {
		t.Fatal("zero notification setting lost", err)
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := s.Query(cancelled, ScheduleQuery{Overview: &ScheduleList{}}); err == nil {
		t.Fatal("ignored cancellation")
	}
	created, err := s.Invoke(ctx, ScheduleCommand{Cron: &cron})
	if err != nil || created.Cron == nil {
		t.Fatal("legacy cron", err)
	}
	target := scheduler.ScheduleTarget{ScheduleID: created.Cron.ID, Revision: 1}
	if _, err = s.Invoke(ctx, ScheduleCommand{Pause: &target}); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Invoke(ctx, ScheduleCommand{RunCron: &target.ScheduleID}); err == nil {
		t.Fatal("manual run bypassed pause")
	}
	p, err := s.Query(ctx, ScheduleQuery{Review: &scheduler.ScheduleReview{Operation: "resume", ScheduleID: target.ScheduleID, Revision: 2}})
	if err != nil || p.Review == nil || len(p.Review.PreviewMS) != 3 {
		t.Fatal("legacy resume", err)
	}
	cmd := scheduler.ScheduleConfirm{RequestID: uuid.NewString(), ReviewID: p.Review.ReviewID}
	if _, err = s.Invoke(ctx, ScheduleCommand{Create: &cmd}); err == nil {
		t.Fatal("wrong operation consumed a resume review")
	}
	if r, err := s.Invoke(ctx, ScheduleCommand{Resume: &cmd}); err != nil || r.Receipt == nil || r.Receipt.Revision != 3 {
		t.Fatal("resume", err)
	}
	if _, err = s.Invoke(ctx, ScheduleCommand{Delete: &target}); err == nil {
		t.Fatal("deleted a newer revision")
	}
}

// Exercise the actual v5 socket while the GUI is disconnected. Drive the
// scheduler clock directly rather than starting another background owner.
func testRemoteSchedules(t *testing.T, ctx context.Context, h *workspaceHost, owner, botID string) {
	t.Helper()
	var chatResult ChatCommandResult
	call := func(method string, in, out any) {
		t.Helper()
		raw, err := localrpc.Call(ctx, h.root, owner, method, in)
		if err != nil || out != nil && json.Unmarshal(raw, out) != nil {
			t.Fatal("remote "+method, err)
		}
	}
	call("Chat.Invoke", ChatCommand{Create: &chat.CreateInput{BotID: botID, Title: "Schedule test"}}, &chatResult)
	conv := chatResult.Create.Conversation
	q := scheduler.ScheduleResolve{BotID: conv.BotID, Timezone: "UTC", Source: scheduler.ScheduleSource{ConversationID: conv.ID, SelectionRevision: conv.SelectionRevision, Draft: "两分钟后发我下当前的时间"}}
	var result ScheduleQueryResult
	call("Schedules.Query", ScheduleQuery{Resolve: &q}, &result)
	if result.Resolve == nil || result.Resolve.Route != "review" || len(result.Resolve.PreviewMS) != 1 {
		t.Fatal("no remote proposal")
	}
	call("Chat.Invoke", ChatCommand{Draft: &DraftSave{ConversationRef: ConversationRef{ConversationID: conv.ID}, Content: &q.Source.Draft}}, nil)
	command := ScheduleCommand{Create: &scheduler.ScheduleConfirm{ReviewID: result.Resolve.ReviewID, RequestID: uuid.NewString()}}
	if _, err := localrpc.Call(ctx, h.root, "other", "Schedules.Invoke", command); err == nil {
		t.Fatal("cross-owner creation")
	}
	var response ScheduleCommandResult
	call("Schedules.Invoke", command, &response)
	if response.Receipt == nil || response.Receipt.DueMS != result.Resolve.PreviewMS[0] {
		t.Fatal("wrong remote receipt")
	}
	call("Schedules.Query", ScheduleQuery{Receipt: &command.Create.RequestID}, &result)
	if result.Receipt == nil || result.Receipt.ScheduleID != response.Receipt.ScheduleID {
		t.Fatal("receipt read")
	}
	if err := h.schedules.service.Tick(ctx, time.UnixMilli(result.Receipt.DueMS)); err != nil {
		t.Fatal(err)
	}
	call("Schedules.Query", ScheduleQuery{Conversation: &conv.ID}, &result)
	if result.Conversation == nil || len(result.Conversation.Results) != 1 || result.Conversation.Results[0].Status != storage.OccurrenceCompleted || result.Conversation.Results[0].RunID != "" {
		t.Fatal("no headless delivery")
	}
	if _, err := localrpc.Call(ctx, h.root, owner, "Schedules.Invoke", ScheduleCommand{RunCron: &result.Receipt.ScheduleID}); err == nil {
		t.Fatal("cron bypassed review")
	}
	call("Automations.MarkRead", result.Conversation.Results[0].ID, nil)
	call("Schedules.Invoke", ScheduleCommand{Delete: &scheduler.ScheduleTarget{ScheduleID: result.Receipt.ScheduleID, Revision: 1}}, nil)
}

// Exercise the same Go binding as the composer through the typed daemon route,
// including a configured OpenAI-compatible adapter, streaming and the call log.
func TestScheduleIntentWithConfiguredModel(t *testing.T) {
	ctx := t.Context()
	a := testHost(t)
	if err := a.activate(a.windowContext(), preferenceOwner("https://example.invalid", "intent")); err != nil {
		t.Fatal(err)
	}
	h := a.host
	snap, err := h.chat.createConversation(chat.CreateInput{})
	if err != nil {
		t.Fatal(err)
	}
	c := snap.Conversation
	const question = "明天北京天气怎么样"
	const unusual = "等一刻钟，戳我一下去浇花"
	const fallback = "两分钟后提醒我喝水"
	const conversion = "两分钟后告诉我200日元是多少人民币"
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Model    string
			Messages []struct{ Role, Content string }
			Tools    []json.RawMessage
		}
		var source map[string]string
		if json.NewDecoder(r.Body).Decode(&req) != nil || req.Model != "intent-test" || len(req.Tools) != 0 ||
			len(req.Messages) != 2 || req.Messages[0].Role != "system" || req.Messages[1].Role != "user" ||
			json.Unmarshal([]byte(req.Messages[1].Content), &source) != nil || len(source) != 4 || source["timezone"] != "UTC" {
			t.Error("unexpected model input")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		calls.Add(1)
		id := r.Header.Get("X-Client-Request-Id")
		var reply string
		switch {
		case strings.HasPrefix(id, "schedule_intent_") && source["draft"] == question:
			reply = "chat"
		case strings.HasPrefix(id, "schedule_intent_") && (source["draft"] == unusual || source["draft"] == conversion):
			reply = "create"
		case strings.HasPrefix(id, "schedule_preview_") && source["draft"] == unusual:
			reply = `{"kind":"once","when":"等一刻钟","afterSeconds":900,"action":"reminder","text":"浇花"}`
		case strings.HasPrefix(id, "schedule_preview_") && source["draft"] == conversion:
			reply = `{"kind":"once","when":"两分钟后","afterSeconds":120,"action":"prompt","text":"告诉我200日元是多少人民币","live":false}`
		case strings.HasPrefix(id, "schedule_intent_") && source["draft"] == fallback:
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		default:
			t.Error("unexpected classifier call")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		data, _ := json.Marshal(reply)
		fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":%s},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n", data)
	}))
	defer server.Close()
	saved, err := h.providers.SaveProvider(SaveProviderInput{DisplayName: "Local Intent", Endpoint: server.URL, APIKey: "test"})
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		draft, route, text string
		calls              int32
	}{
		{question, "chat", "", 1},
		{unusual, "review", "浇花", 3},
		{fallback, "review", "喝水", 4},
		{conversion, "clarify", "", 6},
	} {
		in := scheduler.ScheduleResolve{
			BotID: c.BotID, ProviderID: saved.ID, ModelID: "intent-test", Timezone: "UTC",
			Source: scheduler.ScheduleSource{ConversationID: c.ID, SelectionRevision: c.SelectionRevision, Draft: tc.draft},
		}
		raw, err := json.Marshal(ScheduleCommand{Translate: &in})
		if err != nil {
			t.Fatal(err)
		}
		reply, err := h.invoke(ctx, localrpc.Request{Method: "Schedules.Invoke", Args: []json.RawMessage{raw}})
		if err != nil {
			t.Fatal(err)
		}
		out := reply.(ScheduleCommandResult)
		p := out.Translate
		if p == nil || p.Route != tc.route || out.Changed || out.Receipt != nil || calls.Load() != tc.calls {
			t.Fatalf("unexpected schedule decision after %d requests", calls.Load())
		}
		if tc.text != "" && (p.Form == nil || p.Form.Text != tc.text || p.ReviewID == "") {
			t.Fatal("missing review or incorrect reminder")
		}
		if tc.draft == conversion {
			if p.Issue != "tools_required" || p.ReviewID != "" || p.Form == nil || !p.Form.RequireSearch {
				t.Fatal("a live query on a text-only model must prompt for a model switch")
			}
			if p.Form.TokenLimit != 0 {
				t.Fatal("a translated lookup supplied an unrequested token budget")
			}
			// A model switch reuses the editable fields without a second
			// classification. A tool-capable model still needs its own grant.
			model, err := h.providers.SaveModelSettings(storage.ModelSettings{
				ProviderID: saved.ID, ModelID: "search-model", ToolCalls: true, ContextWindow: 32768,
			})
			if err != nil {
				t.Fatal(err)
			}
			form := *p.Form
			form.ModelID = model.ModelID
			q := ScheduleQuery{Review: &scheduler.ScheduleReview{Operation: "create", Source: &in.Source, BotID: c.BotID, Form: &form}}
			before, err := h.schedules.Query(ctx, q)
			if err != nil || before.Review == nil || before.Review.Issue != "grant_required" || before.Review.ReviewID != "" {
				t.Fatal("switching models bypassed scheduled access", err)
			}
			if _, err = h.bots.SetBotScheduledWebPermission(SetBotScopedWebPermissionInput{BotID: c.BotID, Capability: "web_search", Enabled: true}); err != nil {
				t.Fatal(err)
			}
			after, err := h.schedules.Query(ctx, q)
			if err != nil || after.Review == nil || after.Review.ReviewID == "" || after.Review.Form == nil ||
				after.Review.Form.ModelID != model.ModelID || !after.Review.Form.RequireSearch || after.Review.Form.TokenLimit != 0 || calls.Load() != tc.calls {
				t.Fatal("model switch did not produce a new local review", err)
			}
		}
	}
	db := h.runtime.Store
	if saved, err := db.Schedules().List(ctx); err != nil || len(saved) != 0 {
		t.Fatal("classification created a schedule", err)
	}
	if log, err := db.Conversations().Calls(ctx, c.ID, 10); err != nil || len(log) != 6 {
		t.Fatal("incomplete model call history", err)
	}
}
