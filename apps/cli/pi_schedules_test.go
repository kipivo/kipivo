//go:build model_live

package main

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/scheduler"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/tools"
)

// TestLiveSchedules uses a temporary workspace, an injected Tick and synthetic
// inputs. It never starts a timer, modifies a user's DB or sends a notification.
// The model is real. Lookup evidence comes from a controlled local executor.
func TestLiveSchedules(t *testing.T) {
	cfg := modelConfig(t)
	t.Run("ImmediateIntent", func(t *testing.T) {
		p := cfg.session(t)
		s := p.scheduleService(t)
		ctx := t.Context()
		q := p.scheduleQuery("明天北京天气怎么样？")
		if v, err := s.Resolve(ctx, q); err != nil || v.Route != "chat" || p.adapter.calls.Load() != 0 {
			t.Fatal("offline query incorrectly routed", err)
		}
		v, err := s.Translate(ctx, q)
		if err != nil || v.ReviewID != "" || v.Route != "chat" || p.adapter.calls.Load() != 1 {
			t.Fatalf("non-creation intent must stop after classification: %s %s %v", v.Route, v.Issue, err)
		}
		calls, err := p.db.Conversations().Calls(ctx, p.conv.ID, 5)
		if err != nil || len(calls) != 1 || calls[0].Kind != "schedule_intent" || calls[0].Estimated || calls[0].InputTokens == nil || calls[0].OutputTokens == nil {
			t.Fatal("missing classification usage", err)
		}
		logLiveCall(t, calls[0])
		if req := p.adapter.last.Load(); req == nil || len(req.Messages) != 1 || len(req.Tools) != 1 || req.Tools[0].Name != "route_message" {
			t.Fatal("classifier received an unexpected tool or history")
		}
		if rows, err := p.db.Schedules().List(ctx); err != nil || len(rows) != 0 {
			t.Fatal("unexpected schedule", err)
		}
	})
	t.Run("TextTranslation", func(t *testing.T) {
		p := cfg.openSessionWithModels(t, t.TempDir(), "", nil)
		s := p.scheduleService(t)
		q := p.scheduleQuery("等一刻钟，麻烦你戳我一下，让我去给绿萝浇水。")
		start := time.Now()
		proposal, err := s.Translate(t.Context(), q)
		if err != nil || proposal.Route != "review" || proposal.Form == nil || proposal.Form.Action != storage.ActionReminder || !strings.Contains(proposal.Form.Text, "浇水") || len(proposal.PreviewMS) != 1 || !withinSecond(proposal.PreviewMS[0], start.Add(15*time.Minute)) {
			t.Fatalf("translation did not preserve relative timing and action: %s %s %v", proposal.Route, proposal.Issue, err)
		}
		p.checkSchedulePreview(t, "schedule_intent")
	})
	t.Run("NativeChatProposal", func(t *testing.T) {
		p := cfg.session(t)
		s := p.scheduleService(t)
		q := p.scheduleQuery("给久坐的自己定个约定吧，隔上一个半钟头就叫我起来走走，一共三回。")
		ctx := t.Context()
		runID, _ := p.turn(t, liveTurn{prompt: q.Source.Draft, scheduleTimezone: q.Timezone, want: "已生成定时草案。确认后才会创建任务。"})
		conv, err := p.db.Conversations().Get(ctx, p.conv.ID)
		if err != nil {
			t.Fatal(err)
		}
		d, ok := p.mgr.PendingSchedule(conv.ID, conv.SelectionRevision)
		if !ok || d.RunID != runID {
			t.Fatal("missing chat proposal")
		}
		q.Source = scheduler.ScheduleSource{ConversationID: conv.ID, SelectionRevision: conv.SelectionRevision, ProposalID: d.ID}
		proposal, err := s.ChatProposal(ctx, q.Source)
		if err != nil || proposal.Route != "review" || proposal.Form == nil || proposal.Form.Action != storage.ActionReminder || !strings.Contains(proposal.Form.Text, "走走") || proposal.Form.IntervalSeconds != 5400 || proposal.Form.Count != 3 || len(proposal.PreviewMS) != 3 {
			t.Fatalf("tool translation did not preserve interval and count: %s %s %v", proposal.Route, proposal.Issue, err)
		}
		p.checkSchedulePreview(t, "chat")
		p.confirmAndTick(t, s, q, proposal)
		results, err := p.db.InboxPage(ctx, "", "", 0)
		if err != nil || len(results.Items) != 1 || results.Items[0].Result != proposal.Form.Text || p.adapter.calls.Load() != 1 {
			t.Fatal("translated reminder was not local")
		}
	})
	t.Run("LocalClockAndRecurringPrompt", func(t *testing.T) {
		p := cfg.openSessionWithModels(t, t.TempDir(), "", nil)
		s := p.scheduleService(t)
		ctx := t.Context()
		q := p.scheduleQuery("2分钟后发我下当前的时间")
		start := time.Now()
		clock, err := s.Resolve(ctx, q)
		if err != nil || clock.Route != "review" || len(clock.PreviewMS) != 1 || !withinSecond(clock.PreviewMS[0], start.Add(2*time.Minute)) {
			t.Fatal("clock recognition", err)
		}
		p.confirmAndTick(t, s, q, clock)
		if p.adapter.calls.Load() != 0 {
			t.Fatal("model invoked for local clock")
		}
		q = p.scheduleQuery("每隔90分钟给我生成一个回执，只输出 KPV8241，共2次")
		plan, err := s.Resolve(ctx, q)
		if err != nil || plan.Route != "review" || len(plan.PreviewMS) != 2 || plan.PreviewMS[1]-plan.PreviewMS[0] != 5400000 || p.adapter.calls.Load() != 0 {
			t.Fatal("unexpected local resolution", err)
		}
		receipt := p.confirmAndTick(t, s, q, plan)
		if err := s.Tick(ctx, time.UnixMilli(plan.PreviewMS[1])); err != nil {
			t.Fatal(err)
		}
		s.Wait()
		rows, err := p.db.Schedules().ListOccurrences(ctx, receipt.ScheduleID, 5)
		if err != nil || len(rows) != 2 || p.adapter.calls.Load() != 2 {
			t.Fatal("unexpected occurrence count", err)
		}
		cards, err := p.db.ConversationSchedules(ctx, p.conv.ID)
		if err != nil || len(cards.Results) != 3 {
			t.Fatal("missing schedule results", err)
		}
		for _, v := range cards.Results {
			if v.Status != storage.OccurrenceCompleted {
				t.Fatalf("incomplete delivery %s %s", v.Status, v.Reason)
			}
			if v.ScheduleID == receipt.ScheduleID {
				if strings.TrimSpace(v.Result) != "KPV8241" || v.InputTokens == nil || v.OutputTokens == nil || v.Estimated || *v.InputTokens <= 0 || *v.OutputTokens <= 0 {
					t.Fatal("unverified answer or usage")
				}
				t.Logf("isolated prompt input=%d output=%d", *v.InputTokens, *v.OutputTokens)
			}
		}
		req := p.adapter.last.Load()
		if req == nil || len(req.Messages) != 1 || len(req.Tools) != 0 || plan.Form == nil || plan.Form.TokenLimit != 0 || req.MaxOutputTokens != req.Model.Capabilities.MaxOutputTokens {
			t.Fatal("unexpected schedule cap or inherited context")
		}
		if msgs, err := p.db.Messages().ListByConversation(ctx, p.conv.ID); err != nil || len(msgs) != 0 {
			t.Fatal("changed the origin", err)
		}
	})
	t.Run("SearchEvidenceAndRevocation", func(t *testing.T) {
		p := cfg.session(t)
		ctx := t.Context()
		s := p.scheduleService(t)
		eval := permissions.NewEvaluator(p.db.GrantStore())
		exec := &scheduleEvidence{}
		p.mgr.SetToolRuntime(tools.NewDefaultRegistry(nil), eval, exec)
		if err := eval.ResolveApproval(ctx, permissions.ResolveInput{BotID: p.conv.BotID, Trigger: storage.TriggerScheduled, Capabilities: []tools.Capability{tools.CapWebSearch}, Choice: permissions.ChoiceAllowBot}); err != nil {
			t.Fatal(err)
		}
		q := p.scheduleQuery("每天上午十点帮我查询测试城市的天气。只调用一次 web_search 搜索「测试城市天气」，根据返回的资料回答气象站编号，不要再次搜索，共2次")
		proposal, err := s.Resolve(ctx, q)
		if err != nil || proposal.Route != "review" || len(proposal.PreviewMS) != 2 {
			t.Fatal("missing live review", proposal.Issue, err)
		}
		p.confirmAndTick(t, s, q, proposal)
		page, err := p.db.InboxPage(ctx, "", "", 0)
		if err != nil || len(page.Items) != 1 || page.Items[0].Status != storage.OccurrenceCompleted || !strings.Contains(page.Items[0].Result, "KPV6918") || p.adapter.calls.Load() != 2 {
			if len(page.Items) > 0 {
				t.Log("status", page.Items[0].Status, page.Items[0].Reason, page.Items[0].ErrorCode)
			}
			t.Fatal("search evidence did not reach answer")
		}
		if err := eval.RevokeBotCapability(ctx, p.conv.BotID, storage.TriggerScheduled, tools.CapWebSearch); err != nil {
			t.Fatal(err)
		}
		if err := s.Tick(ctx, time.UnixMilli(proposal.PreviewMS[1])); err != nil {
			t.Fatal(err)
		}
		s.Wait()
		page, err = p.db.InboxPage(ctx, "", "", 0)
		if err != nil || len(page.Items) != 2 || p.adapter.calls.Load() != 2 {
			t.Fatal("revoked report reached provider")
		}
		for _, v := range page.Items {
			if v.DueMS == proposal.PreviewMS[1] && v.Status == storage.OccurrenceBlocked && v.RunID == "" && v.InputTokens == nil && v.OutputTokens == nil {
				return
			}
		}
		t.Fatal("expected one blocked report without a run or charges")
	})
}
func withinSecond(ms int64, t time.Time) bool {
	return ms >= t.UnixMilli() && ms <= t.Add(time.Second).UnixMilli()
}

type scheduleEvidence struct{}

func (*scheduleEvidence) Execute(_ context.Context, c tools.ValidatedCall, _ tools.ToolSpec) (tools.ToolResult, error) {
	if c.ToolName != "web_search" {
		return tools.ToolResult{}, context.Canceled
	}
	return tools.ToolResult{Content: "测试城市气象站编号为 KPV6918。本次查询已更新。", Sources: []tools.SourceRef{{ID: "station", Title: "Test station", URL: "https://example.org/station"}}}, nil
}
func (p piSession) scheduleService(t *testing.T) *scheduler.Service {
	s := scheduler.NewService(p.db, chat.NewService(p.db), p.mgr)
	t.Cleanup(func() {
		s.Stop()
		s.Wait()
		if t.Failed() {
			// Inspect metering for the last turn and any search follow-up.
			// Never log the provider response or the submitted text.
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			records, _ := p.db.Conversations().Calls(ctx, p.conv.ID, 2)
			for _, call := range records {
				logLiveCall(t, call)
			}
		}
	})
	return s
}
func (p piSession) scheduleQuery(draft string) scheduler.ScheduleResolve {
	return scheduler.ScheduleResolve{Source: scheduler.ScheduleSource{ConversationID: p.conv.ID, SelectionRevision: p.conv.SelectionRevision, Draft: draft}, BotID: p.conv.BotID, ProviderID: "live", ModelID: p.model, Timezone: "Asia/Shanghai"}
}
func (p piSession) checkSchedulePreview(t *testing.T, kind string) {
	t.Helper()
	records, err := p.db.Conversations().Calls(t.Context(), p.conv.ID, 8)
	if err != nil || len(records) != 1 || p.adapter.calls.Load() != 1 || records[0].Kind != kind {
		t.Fatal("expected one metered request of kind", kind)
	}
	for _, call := range records {
		logLiveCall(t, call)
		if call.Estimated || call.InputTokens == nil || call.OutputTokens == nil || *call.InputTokens <= 0 || *call.OutputTokens <= 0 {
			t.Fatal("unmeasured intent usage")
		}
	}
	req := p.adapter.last.Load()
	if req == nil || len(req.Messages) != 1 || kind == "chat" && (len(req.Tools) != 1 || req.Tools[0].Name != "propose_schedule") || kind == "schedule_intent" && len(req.Tools) != 0 {
		t.Fatal("incorrect preview scope")
	}
	if rows, err := p.db.Schedules().List(t.Context()); err != nil || len(rows) != 0 {
		t.Fatal("tool created an unreviewed schedule")
	}
}
func (p piSession) confirmAndTick(t *testing.T, s *scheduler.Service, q scheduler.ScheduleResolve, v scheduler.ScheduleProposal) storage.ScheduleReceipt {
	t.Helper()
	ctx := t.Context()
	if q.Source.ProposalID == "" {
		if err := p.db.Conversations().SaveDraft(ctx, p.conv.ID, q.Source.Draft); err != nil {
			t.Fatal(err)
		}
	}
	r, err := s.Confirm(ctx, "create", scheduler.ScheduleConfirm{RequestID: uuid.NewString(), ReviewID: v.ReviewID})
	if err != nil || r.DueMS != v.PreviewMS[0] {
		t.Fatal("review commit failed", err)
	}
	if err = s.Tick(ctx, time.UnixMilli(r.DueMS)); err != nil {
		t.Fatal(err)
	}
	s.Wait()
	return r
}
