package scheduler

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
)

type translateAdapter struct {
	*provider.FixtureAdapter
	native                bool
	label, proposal, tool string
	requests              []provider.Request
	duplicate             bool
	afterLabel            func()
	failCall              int
}

func (a *translateAdapter) ResolveModel(ctx context.Context, id string) (provider.ModelSpec, error) {
	spec, err := a.FixtureAdapter.ResolveModel(ctx, id)
	spec.Capabilities.ToolCalls = a.native
	return spec, err
}
func (a *translateAdapter) Stream(_ context.Context, req provider.Request, emit func(provider.StreamEvent) error) provider.Outcome {
	a.requests = append(a.requests, req)
	if a.failCall == len(a.requests) {
		return provider.Outcome{Err: apperr.New(apperr.CodeProviderTimeout, "provider.timeout")}
	}
	in, out := 13, 4
	result := provider.Outcome{StopReason: "stop", Usage: &provider.Usage{InputTokens: &in, OutputTokens: &out}}
	if len(a.requests) == 1 {
		_ = emit(provider.StreamEvent{Kind: provider.StreamEventTextDelta, TextDelta: a.label})
		if a.afterLabel != nil {
			a.afterLabel()
		}
	} else if a.native {
		p := provider.StreamEvent{Kind: provider.StreamEventToolProposal, ToolProposal: &provider.ToolProposal{ToolName: a.tool, CallID: "call_1", ArgumentsJSON: []byte(a.proposal)}}
		_ = emit(p)
		if a.duplicate {
			_ = emit(p)
		}
		result.StopReason = "tool_calls"
	} else {
		_ = emit(provider.StreamEvent{Kind: provider.StreamEventTextDelta, TextDelta: a.proposal})
	}
	return result
}

func TestCancelledClassificationDoesNotRequestPreview(t *testing.T) {
	f := newSchedules(t)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	a := &translateAdapter{FixtureAdapter: provider.NewFixtureAdapter("configured"), label: "create", native: true, afterLabel: cancel}
	f.runs = agent.NewManager(f.db, a)
	q := f.query("等一刻钟叫我喝水")
	q.ProviderID = a.ID()
	p, err := f.Translate(ctx, q)
	if err == nil || len(a.requests) != 1 || len(a.requests[0].Tools) != 0 || p.ReviewID != "" {
		t.Fatalf("cancelled classification reached preview: calls=%d route=%s", len(a.requests), p.Route)
	}
	calls, err := f.db.Conversations().Calls(t.Context(), f.conv.ID, 5)
	if err != nil || len(calls) != 1 || calls[0].Kind != "schedule_intent" || calls[0].Status != "cancelled" {
		t.Fatal("cancelled classification not accounted for", err)
	}
}

func TestSendUsesModelBeforeLocalRules(t *testing.T) {
	const reminder = "两分钟后提醒我喝水"
	const informal = "隔一刻钟戳我一下"
	for _, tc := range []struct {
		name, draft, label, route string
		fail, calls               int
	}{
		{"model chat overrides a local reminder", reminder, "chat", "chat", 0, 1},
		{"model manages instead of creating", reminder, "manage", "manage", 0, 1},
		{"unsupported is final", reminder, "unsupported", "unsupported", 0, 1},
		{"ordinary message", "帮我翻译这句话", "chat", "chat", 0, 1},
		{"ambiguous request stays editable", informal, "clarify", "clarify", 0, 1},
		{"explicit clarification wins over local match", reminder, "clarify", "clarify", 0, 1},
		{"unavailable falls back to chat", "早上好", "", "chat", 1, 1},
		{"unavailable falls back to local reminder", reminder, "", "review", 1, 1},
		{"invalid label falls back", reminder, "not a label", "review", 0, 1},
		{"invalid preview falls back", reminder, "create", "review", 0, 2},
		{"failed extraction uses local reminder", reminder, "create", "review", 2, 2},
		{"failed extraction cannot dispatch as chat", informal, "create", "clarify", 2, 2},
		{"invalid extraction cannot dispatch as chat", informal, "create", "clarify", 0, 2},
		{"long messages bypass classification", strings.Repeat("a", maxScheduleText+1), "", "chat", 0, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newSchedules(t)
			sent := f.clock
			a := &translateAdapter{FixtureAdapter: provider.NewFixtureAdapter("configured"), label: tc.label, failCall: tc.fail}
			a.afterLabel = func() { f.clock = f.clock.Add(10 * time.Second) }
			f.runs = agent.NewManager(f.db, a)
			q := f.query(tc.draft)
			q.ProviderID = a.ID()
			p, err := f.Translate(t.Context(), q)
			if err != nil || p.Route != tc.route || len(a.requests) != tc.calls || (p.ReviewID != "") != (tc.route == "review") {
				t.Fatalf("route=%s issue=%s calls=%d err=%v", p.Route, p.Issue, len(a.requests), err)
			}
			if tc.route == "review" && (p.Form == nil || p.Form.Text != "喝水" || len(p.PreviewMS) != 1 || p.PreviewMS[0] != sent.Add(2*time.Minute).UnixMilli()) {
				t.Fatal("fallback changed the reminder")
			}
		})
	}
}

func TestSendRejectsStaleInputBeforeAndAfterClassification(t *testing.T) {
	f := newSchedules(t)
	ctx := t.Context()
	a := &translateAdapter{FixtureAdapter: provider.NewFixtureAdapter("configured"), label: "chat"}
	f.runs = agent.NewManager(f.db, a)
	q := f.query("普通问题")
	q.ProviderID = a.ID()
	q.Source.SelectionRevision++
	if _, err := f.Translate(ctx, q); err == nil || len(a.requests) != 0 {
		t.Fatal("stale source reached the provider")
	}
	q.Source.SelectionRevision--
	a.afterLabel = func() {
		if _, err := f.db.Conversations().UpdateSelection(ctx, f.conv.ID, nil, f.conv.SelectionRevision); err != nil {
			t.Fatal(err)
		}
	}
	if p, err := f.Translate(ctx, q); err == nil || p.Route == "chat" || len(a.requests) != 1 {
		t.Fatal("stale result reached chat")
	}
}

func TestTranslationUsesTwoCountedCallsWithoutHistoryOrMutation(t *testing.T) {
	for _, tc := range []struct {
		name, label, tool     string
		native, duplicate, ok bool
		calls                 int
	}{
		{"text", "create", "", false, false, true, 2},
		{"native", "create", "preview_schedule", true, false, true, 2},
		{"unknown tool", "create", "set_schedule", true, false, false, 2},
		{"duplicate tool", "create", "preview_schedule", true, true, false, 2},
		{"ordinary", "chat", "", true, false, false, 1},
		{"incomplete", "clarify", "", true, false, false, 1},
		{"malformed", "create now", "", true, false, false, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newSchedules(t)
			ctx := t.Context()
			a := &translateAdapter{FixtureAdapter: provider.NewFixtureAdapter("configured"), label: tc.label, native: tc.native, tool: tc.tool, duplicate: tc.duplicate,
				proposal: `{"when":"隔上一个半钟头","kind":"interval","intervalSeconds":5400,"action":"reminder","text":"起来走走","count":3,"endQuote":"来三回"}`}
			f.runs = agent.NewManager(f.db, a)
			q := f.query("把走动这件事交给你啦，隔上一个半钟头就叫我起来走走，来三回就够了")
			q.ProviderID = a.ID()
			for _, draft := range []string{"写个故事", "两分钟后发我时间", "明天提醒我", q.Source.Draft} {
				local := q
				local.Source.Draft = draft
				if _, err := f.Resolve(ctx, local); err != nil || len(a.requests) != 0 {
					t.Fatal("local detection used a model", err)
				}
			}
			p, err := f.Translate(ctx, q)
			if tc.ok != (err == nil && p.Route == "review" && p.ReviewID != "" && p.Form != nil && p.Form.IntervalSeconds == 5400 && len(p.PreviewMS) == 3) || len(a.requests) != tc.calls {
				t.Fatalf("unexpected translation, route=%s issue=%s calls=%d err=%v", p.Route, p.Issue, len(a.requests), err)
			}
			for i, req := range a.requests {
				var data map[string]string
				if len(req.Messages) != 1 || json.Unmarshal([]byte(req.Messages[0].Content), &data) != nil || len(data) != 4 || data["draft"] != q.Source.Draft || data["timezone"] != q.Timezone || data["weekday"] == "" || data["reference"] == "" {
					t.Fatal("unexpected context or no reference clock")
				}
				if i == 1 && tc.native {
					if len(req.Tools) != 1 || req.Tools[0].Name != "preview_schedule" || !json.Valid(req.Tools[0].SchemaJSON) {
						t.Fatal("incorrect translation catalog")
					}
				} else if len(req.Tools) != 0 {
					t.Fatal("unexpected tools")
				}
			}
			calls, err := f.db.Conversations().Calls(ctx, f.conv.ID, 5)
			if err != nil || len(calls) != tc.calls {
				t.Fatal("unaccounted inference", err)
			}
			for _, call := range calls {
				if call.RunID != "" || call.Kind != "schedule_intent" && call.Kind != "schedule_preview" || call.InputTokens == nil || *call.InputTokens != 13 {
					t.Fatal("incomplete usage")
				}
			}
			if rows, err := f.db.Schedules().List(ctx); err != nil || len(rows) != 0 {
				t.Fatal("translation created work", err)
			}
			if messages, err := f.db.Messages().ListByConversation(ctx, f.conv.ID); err != nil || len(messages) != 0 {
				t.Fatal("translation changed history", err)
			}
		})
	}
}

func TestImmediateLookupIsOnlyAChatHint(t *testing.T) {
	for _, tc := range []struct {
		draft, label string
		want         bool
	}{
		{"北京天气如何", "web", true},
		{"北京天气如何", "chat", false},
		{"北京天气如何", "", true},
		{"200日元是多少人民币", "", true},
		{"不用联网，聊聊天气", "", false},
		{"翻译北京天气如何", "", false},
		{"翻译“北京天气如何”", "", false},
	} {
		f := newSchedules(t)
		a := &translateAdapter{FixtureAdapter: provider.NewFixtureAdapter("configured"), label: tc.label}
		f.runs = agent.NewManager(f.db, a)
		q := f.query(tc.draft)
		q.ProviderID = a.ID()
		p, err := f.Translate(t.Context(), q)
		if err != nil || p.Route != "chat" || p.NeedsWeb != tc.want || p.Form != nil || p.ReviewID != "" || len(a.requests) != 1 {
			t.Errorf("unexpected route, hint, review or calls for label %q: %s %t %v", tc.label, p.Route, p.NeedsWeb, err)
		}
	}
}
