package main

import (
	"context"
	"encoding/json"
	"sync"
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
