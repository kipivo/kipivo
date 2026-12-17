package scheduler

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/tools"
)

type reportingAdapter struct {
	*provider.FixtureAdapter
	mu        sync.Mutex
	calls     []provider.Request
	textOnly  bool
	noSearch  bool
	wrongTool bool
	onRequest func(context.Context)
}

func (a *reportingAdapter) ResolveModel(ctx context.Context, id string) (provider.ModelSpec, error) {
	spec, err := a.FixtureAdapter.ResolveModel(ctx, id)
	spec.Capabilities.ToolCalls = !a.textOnly
	spec.Capabilities.MaxOutputTokens = 0
	return spec, err
}
func (a *reportingAdapter) count() int {
	a.mu.Lock()
	defer a.mu.Unlock()
	return len(a.calls)
}
func (a *reportingAdapter) Stream(ctx context.Context, r provider.Request, emit func(provider.StreamEvent) error) provider.Outcome {
	a.mu.Lock()
	a.calls = append(a.calls, r)
	a.mu.Unlock()
	if a.onRequest != nil {
		a.onRequest(ctx)
	}
	if ctx.Err() != nil {
		return provider.Outcome{Err: apperr.New(apperr.CodeRunCancelled, "run.cancelled")}
	}
	in, out := 50, 20
	result := provider.Outcome{StopReason: "stop", Usage: &provider.Usage{InputTokens: &in, OutputTokens: &out}}
	ev := provider.StreamEvent{Kind: provider.StreamEventTextDelta, TextDelta: "scheduled-answer-95"}
	if len(r.Tools) != 0 && len(r.Messages) == 1 && !a.noSearch {
		name := "web_search"
		if a.wrongTool {
			name = "fetch_content"
		}
		ev = provider.StreamEvent{Kind: provider.StreamEventToolProposal, ToolProposal: &provider.ToolProposal{ToolName: name, CallID: "search-1", ArgumentsJSON: []byte(`{"query":"synthetic report"}`)}}
		result.StopReason = "tool_calls"
	}
	if err := emit(ev); err != nil {
		result.Err = apperr.New(apperr.CodeToolDenied, "test.denied")
	}
	return result
}
func setupReports(t *testing.T) (*scheduleFixture, *reportingAdapter, *tools.FixtureWebExecutor, *permissions.Evaluator) {
	t.Helper()
	f := newSchedules(t)
	a := &reportingAdapter{FixtureAdapter: f.adapter}
	exec := tools.NewFixtureWebExecutor()
	eval := permissions.NewEvaluator(f.db.GrantStore())
	mgr := agent.NewManager(f.db, a)
	mgr.SetClock(func() time.Time { return reference().Add(2 * time.Minute) })
	mgr.SetToolRuntime(tools.NewDefaultRegistry(nil), eval, exec)
	f.runs = mgr
	return f, a, exec, eval
}

func (f *scheduleFixture) grant(t *testing.T, e *permissions.Evaluator, trigger storage.RunTrigger) {
	t.Helper()
	if err := e.ResolveApproval(t.Context(), permissions.ResolveInput{BotID: f.conv.BotID, Trigger: trigger, Capabilities: []tools.Capability{tools.CapWebSearch}, Choice: permissions.ChoiceAllowBot}); err != nil {
		t.Fatal(err)
	}
}
func (f *scheduleFixture) tickAndWait(t *testing.T, now time.Time) {
	t.Helper()
	if err := f.Tick(t.Context(), now); err != nil {
		t.Fatal(err)
	}
	f.Wait()
}
func (f *scheduleFixture) history(t *testing.T, id string, want int) []storage.ScheduleOccurrence {
	t.Helper()
	v, err := f.db.Schedules().ListOccurrences(t.Context(), id, 20)
	if err != nil || len(v) != want {
		t.Fatalf("history got %d want %d: %v", len(v), want, err)
	}
	return v
}

// Two pairs of searches add their results to subsequent requests. Keep the
// estimates separate from the provider's receipts, just as in a real lookup.
type multiRoundLookup struct {
	*provider.FixtureAdapter
	window, output int
	limits         []int
}

func (a *multiRoundLookup) ResolveModel(ctx context.Context, id string) (provider.ModelSpec, error) {
	spec, err := a.FixtureAdapter.ResolveModel(ctx, id)
	spec.Capabilities.ToolCalls = true
	spec.Capabilities.ContextWindow, spec.Capabilities.MaxOutputTokens = a.window, a.output
	return spec, err
}

func (a *multiRoundLookup) EstimateTokens(_ context.Context, req provider.Request) (int, error) {
	switch len(req.Messages) {
	case 1:
		return 183, nil
	case 4:
		return 3480, nil
	default:
		return 5300, nil
	}
}

func (a *multiRoundLookup) Stream(_ context.Context, req provider.Request, emit func(provider.StreamEvent) error) provider.Outcome {
	a.limits = append(a.limits, req.MaxOutputTokens)
	step := len(a.limits)
	in, out := 414, 135
	result := provider.Outcome{StopReason: "tool_calls", Usage: &provider.Usage{InputTokens: &in, OutputTokens: &out}}
	if step == 2 {
		in, out = 3673, 142
	}
	if step >= 3 {
		in, out = 5300, 80
		result.StopReason = "stop"
		if err := emit(provider.StreamEvent{Kind: provider.StreamEventTextDelta, TextDelta: "verified answer"}); err != nil {
			result.Err = apperr.New(apperr.CodeRunCancelled, "test.stopped")
		}
		return result
	}
	for i := range 2 {
		id := fmt.Sprintf("lookup-%d-%d", step, i)
		call := &provider.ToolProposal{ToolName: "web_search", CallID: id, ArgumentsJSON: []byte(fmt.Sprintf(`{"query":%q}`, id))}
		if err := emit(provider.StreamEvent{Kind: provider.StreamEventToolProposal, ToolProposal: call}); err != nil {
			result.Err = apperr.New(apperr.CodeToolDenied, "test.denied")
			break
		}
	}
	return result
}

func TestScheduledLookupBudgetAcrossToolRounds(t *testing.T) {
	for _, tc := range []struct {
		name                  string
		window, output, limit int
		want                  []int
		code                  apperr.Code
	}{
		{"provider automatic", 32000, 0, 0, []int{0, 0, 0}, ""},
		{"configured model output", 32000, 1024, 0, []int{1024, 1024, 1024}, ""},
		{"explicit budget", 32000, 0, 8000, []int{7817, 3971}, apperr.CodeTokenBudgetExceeded},
		{"model and budget", 32000, 1024, 10000, []int{1024, 1024, 336}, ""},
		{"model context", 4800, 0, 0, []int{0, 0}, apperr.CodeContextOverflow},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			f := newSchedules(t)
			a := &multiRoundLookup{FixtureAdapter: f.adapter, window: tc.window, output: tc.output}
			mgr := agent.NewManager(f.db, a)
			eval := permissions.NewEvaluator(f.db.GrantStore())
			exec := tools.NewFixtureWebExecutor()
			mgr.SetToolRuntime(tools.NewDefaultRegistry(nil), eval, exec)
			f.runs = mgr
			f.grant(t, eval, storage.TriggerScheduled)
			form := interpret("2分钟后告诉我北京天气", "UTC", a.ID(), provider.FixtureModelID, reference()).form
			if tc.limit > 0 {
				form.TokenLimit = tc.limit
			}
			p, err := f.Review(ctx, ScheduleReview{Operation: "create", BotID: f.conv.BotID, Form: &form})
			if err != nil || p.Form == nil || p.ReviewID == "" || p.Form.TokenLimit != tc.limit {
				t.Fatal("budget review", p.Issue, err)
			}
			v, err := f.Confirm(ctx, "create", ScheduleConfirm{RequestID: uuid.NewString(), ReviewID: p.ReviewID})
			if err != nil {
				t.Fatal(err)
			}
			f.tickAndWait(t, time.UnixMilli(v.DueMS))
			h := f.history(t, v.ScheduleID, 1)[0]
			if !slices.Equal(a.limits, tc.want) || exec.TotalDispatches() != 4 {
				t.Fatalf("output caps %v, want %v, searches %d, status %s", a.limits, tc.want, exec.TotalDispatches(), h.Status)
			}
			if tc.code == "" {
				if h.Status != storage.OccurrenceCompleted {
					t.Fatal("lookup failed", h.Reason)
				}
			} else if h.Status != storage.OccurrenceFailed || h.ErrorCode == nil || *h.ErrorCode != tc.code {
				t.Fatal("incorrect failure", h.Status, h.Reason, h.ErrorCode)
			}
			if tc.code == apperr.CodeContextOverflow && h.Reason != "context_overflow" {
				t.Fatal("ambiguous context failure", h.Reason)
			}
		})
	}
}

func TestScheduledReportsRequireCurrentEvidenceAndIsolatedUsage(t *testing.T) {
	ctx := t.Context()
	f, a, exec, eval := setupReports(t)
	f.grant(t, eval, storage.TriggerInteractive)
	const exchange = "2 分钟后告诉我 200 日元是多少人民币"
	if p, err := f.Resolve(ctx, f.query(exchange)); err != nil || p.Issue != "grant_required" || p.BotID != f.conv.BotID || p.ReviewID != "" {
		t.Fatal("interactive grant reached a scheduled search", p.Issue, err)
	}
	f.grant(t, eval, storage.TriggerScheduled)
	if err := f.db.Memories().Create(ctx, storage.BotMemory{ID: "secret", BotID: f.conv.BotID, Content: "private-fact"}); err != nil {
		t.Fatal(err)
	}
	rate := f.create(t, exchange)
	weather := f.create(t, "每天上午十点发我北京天气，共2次")
	exercise := f.create(t, "每天中午十二点给我出一道英语练习题，共2次")
	if a.count() != 0 {
		t.Fatal("early request")
	}
	f.tickAndWait(t, reference().Add(2*time.Minute))
	h := f.history(t, rate.ScheduleID, 1)[0]
	if h.Status != storage.OccurrenceCompleted || h.RunID == nil || exec.TotalDispatches() != 1 || a.count() != 2 {
		t.Fatalf("live lookup %s %s (%d requests, %d searches)", h.Status, h.Reason, a.count(), exec.TotalDispatches())
	}
	run, err := f.db.Runs().Get(ctx, *h.RunID)
	if err != nil || run.Trigger != storage.TriggerScheduled || run.ClientRequestID != "schedule:"+h.ID || run.ConversationID == f.conv.ID {
		t.Fatal("incorrect admission", err)
	}
	if again, err := f.runs.(*agent.Manager).StartScheduled(ctx, h.ID); err != nil || again != run.ID || a.count() != 2 {
		t.Fatal("duplicate dispatch", err)
	}
	if _, err := f.db.Conversations().Get(ctx, run.ConversationID); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("private execution addressable", err)
	}
	if list, _, err := f.db.Conversations().List(ctx, "", 100); err != nil || len(list) != 1 {
		t.Fatal("private execution listed", err)
	}
	if hits, err := f.db.Messages().Search(ctx, "scheduled-answer-95", "", 10); err != nil || len(hits) != 0 {
		t.Fatal("private result in search", err)
	}
	if h, err := f.db.Messages().ListByConversation(ctx, f.conv.ID); err != nil || len(h) != 0 {
		t.Fatal("changed origin", err)
	}
	page, err := f.db.ConversationSchedules(ctx, f.conv.ID)
	if err != nil || len(page.Results) != 1 {
		t.Fatal("missing result", err)
	}
	result := page.Results[0]
	if result.Result != "scheduled-answer-95" || result.MessageID != "" || result.ConversationID != f.conv.ID || result.InputTokens == nil || *result.InputTokens != 100 || result.OutputTokens == nil || *result.OutputTokens != 40 {
		t.Fatal("wrong result projection")
	}
	for i, req := range a.calls {
		if len(req.Tools) != 1 || req.Tools[0].Name != "web_search" || len(req.Messages) != 1+2*i || req.Messages[0].Content != "告诉我 200 日元是多少人民币" || strings.Contains(req.Instructions, "private-fact") || !strings.Contains(req.Instructions, "09:02:05") || req.MaxOutputTokens != 0 {
			t.Fatal("unreviewed context, missing time, tool or unexpected output cap")
		}
	}
	f.tickAndWait(t, time.UnixMilli(weather.DueMS))
	if err := eval.RevokeBotCapability(ctx, f.conv.BotID, storage.TriggerScheduled, tools.CapWebSearch); err != nil {
		t.Fatal(err)
	}
	f.tickAndWait(t, time.UnixMilli(exercise.DueMS))
	f.tickAndWait(t, time.UnixMilli(weather.DueMS).Add(24*time.Hour))
	f.tickAndWait(t, time.UnixMilli(exercise.DueMS).Add(24*time.Hour))
	w := f.history(t, weather.ScheduleID, 2)
	ex := f.history(t, exercise.ScheduleID, 2)
	if w[0].Status != storage.OccurrenceBlocked || w[0].RunID != nil || w[1].Status != storage.OccurrenceCompleted || exec.TotalDispatches() != 2 || a.count() != 6 {
		t.Fatal("revoked grant reached provider", w[0].Status, a.count())
	}
	for _, item := range ex {
		if item.Status != storage.OccurrenceCompleted {
			t.Fatal("text model job blocked", item.Status)
		}
	}
	for _, req := range a.calls[4:] {
		if len(req.Tools) != 0 || len(req.Messages) != 1 || strings.Contains(req.Instructions, "private-fact") {
			t.Fatal("text model job gained tools or memory")
		}
	}
	if views, err := f.db.Bots().ListViews(ctx, f.conv.BotID); err != nil || !views[0].WebSearch {
		t.Fatal("lost interactive grant", err)
	}
	if err := f.chats.DeleteConversation(ctx, f.conv.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Runs().Get(ctx, run.ID); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("orphan execution", err)
	}
	if n, err := f.db.Unread(ctx); err != nil || n != 0 {
		t.Fatal("orphan unread", err)
	}
}

func TestLiveScheduleRequiresToolCallingModelAtReviewAndDispatch(t *testing.T) {
	f, a, exec, eval := setupReports(t)
	f.grant(t, eval, storage.TriggerScheduled)
	const request = "两分钟后告诉我200日元是多少人民币"
	a.textOnly = true
	p, err := f.Resolve(t.Context(), f.query(request))
	if err != nil || p.Issue != "tools_required" || p.ReviewID != "" || p.Form == nil || !p.Form.RequireSearch {
		t.Fatal("a live report was available without tool calls", p.Issue, err)
	}
	a.textOnly = false
	rec := f.create(t, request)
	a.textOnly = true
	f.tickAndWait(t, time.UnixMilli(rec.DueMS))
	h := f.history(t, rec.ScheduleID, 1)[0]
	if h.Status != storage.OccurrenceBlocked || h.Reason != "tools_required" || h.RunID != nil || exec.TotalDispatches() != 0 || a.count() != 0 {
		t.Fatal("unavailable tools must prompt for a new model without spending", h.Status, h.Reason)
	}
}

func TestPreviouslyOfflineConversionCannotRunOrGainSearchSilently(t *testing.T) {
	f, a, exec, eval := setupReports(t)
	f.grant(t, eval, storage.TriggerScheduled)
	ctx := t.Context()
	form := interpret("每天早上十点写一道练习题", "UTC", a.ID(), provider.FixtureModelID, reference()).form
	s, _, err := form.definition(reference())
	if err != nil {
		t.Fatal(err)
	}
	// Simulate a saved revision that predates conversion detection.
	s.ID, s.BotID, s.Prompt = "saved", f.conv.BotID, "告诉我200日元是多少人民币"
	spec, err := a.ResolveModel(ctx, s.ModelID)
	if err != nil {
		t.Fatal(err)
	}
	s.ConfigHash, err = agent.ScheduleConfig(ctx, f.db, s, spec)
	if err != nil {
		t.Fatal(err)
	}
	if err = f.db.Schedules().Create(ctx, s); err != nil {
		t.Fatal(err)
	}
	f.tickAndWait(t, s.NextRunAt)
	h := f.history(t, s.ID, 1)[0]
	if h.Status != storage.OccurrenceBlocked || h.Reason != "search_required" || h.RunID != nil || exec.TotalDispatches() != 0 || a.count() != 0 {
		t.Fatal("previous revision was silently run or granted access", h.Status, h.Reason)
	}
	current, err := f.db.Schedules().Get(ctx, s.ID)
	if err != nil || current.RequireSearch || current.Revision != 1 || !current.Enabled {
		t.Fatal("previous definition changed", err)
	}
}

func TestNoSuccessfulReportWithoutSearch(t *testing.T) {
	for _, name := range []string{"model skipped lookup", "executor failed", "private search address", "wrong tool", "revoked before follow-up"} {
		t.Run(name, func(t *testing.T) {
			ctx := t.Context()
			f, a, exec, eval := setupReports(t)
			f.grant(t, eval, storage.TriggerScheduled)
			switch name {
			case "model skipped lookup":
				a.noSearch = true
			case "wrong tool":
				a.wrongTool = true
			case "private search address":
				exec.SetOnExecute(func(context.Context, tools.ValidatedCall) error {
					return apperr.New(apperr.CodeToolDenied, "tools.disallowed_destination")
				})
			case "executor failed":
				exec.SetOnExecute(func(context.Context, tools.ValidatedCall) error { return errors.New("unavailable") })
			default:
				exec.SetOnExecute(func(context.Context, tools.ValidatedCall) error {
					return eval.RevokeBotCapability(ctx, f.conv.BotID, storage.TriggerScheduled, tools.CapWebSearch)
				})
			}
			v := f.create(t, "2分钟后给我查天气")
			f.tickAndWait(t, time.UnixMilli(v.DueMS))
			h := f.history(t, v.ScheduleID, 1)[0]
			if h.Status != storage.OccurrenceBlocked && h.Status != storage.OccurrenceFailed {
				t.Fatal("missing evidence marked successful", h.Status)
			}
			if name == "private search address" && h.Reason != "search_blocked" || name == "executor failed" && h.Reason != "search_unavailable" {
				t.Fatal("search failure was obscured", h.Reason)
			}
			if a.wrongTool && exec.TotalDispatches() != 0 || name == "revoked before follow-up" && a.count() != 1 {
				t.Fatal("unauthorized dispatch")
			}
			page, err := f.db.InboxPage(ctx, "", "", 0)
			if err != nil || len(page.Items) != 1 || page.Items[0].BotID != f.conv.BotID || page.Items[0].Result != "" {
				t.Fatal("unverified content published", err)
			}
		})
	}
}

func TestChangedPlanBudgetAndSearchDestination(t *testing.T) {
	f, a, _, eval := setupReports(t)
	ctx := t.Context()
	f.grant(t, eval, storage.TriggerScheduled)
	cmd := f.draft(t, "两分钟后给我查天气")
	settings, err := f.db.SearchSettings(ctx)
	if err != nil {
		t.Fatal(err)
	}
	settings.SearxURL = "https://example.com/search"
	if err := f.db.SaveSearchSettings(ctx, settings); err != nil {
		t.Fatal(err)
	}
	if _, err := f.Confirm(ctx, "create", cmd); err == nil {
		t.Fatal("changed endpoint accepted")
	}
	v := f.create(t, "两分钟后给我查天气")
	bot, err := f.db.Bots().Get(ctx, f.conv.BotID)
	if err != nil {
		t.Fatal(err)
	}
	bot.Instructions = "updated instructions"
	if _, err = f.db.Bots().Update(ctx, bot); err != nil {
		t.Fatal(err)
	}
	f.tickAndWait(t, time.UnixMilli(v.DueMS))
	if f.history(t, v.ScheduleID, 1)[0].Status != storage.OccurrenceBlocked || a.count() != 0 {
		t.Fatal("unapproved instructions")
	}
	form := interpret("2分钟后给我出一道题", "UTC", a.ID(), provider.FixtureModelID, reference()).form
	form.TokenLimit = 1
	p, err := f.Review(ctx, ScheduleReview{Operation: "create", BotID: f.conv.BotID, Form: &form})
	if err != nil {
		t.Fatal(err)
	}
	v, err = f.Confirm(ctx, "create", ScheduleConfirm{RequestID: uuid.NewString(), ReviewID: p.ReviewID})
	if err != nil {
		t.Fatal(err)
	}
	f.tickAndWait(t, time.UnixMilli(v.DueMS))
	if f.history(t, v.ScheduleID, 1)[0].Status != storage.OccurrenceFailed || a.count() != 0 {
		t.Fatal("exhausted budget sent a request")
	}
}

func TestSlowJobSkipsOverlapAndOnlyExactRunCanStop(t *testing.T) {
	ctx := t.Context()
	f, a, _, _ := setupReports(t)
	started := make(chan struct{})
	release := make(chan struct{})
	defer close(release)
	a.onRequest = func(ctx context.Context) {
		close(started)
		select {
		case <-ctx.Done():
		case <-release:
		}
	}
	v := f.create(t, "每隔1分钟给我出一道题，共3次")
	if err := f.Tick(ctx, time.UnixMilli(v.DueMS)); err != nil {
		t.Fatal(err)
	}
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("no request")
	}
	if err := f.Tick(ctx, time.UnixMilli(v.DueMS).Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	h := f.history(t, v.ScheduleID, 2)
	if h[0].Reason != "overlap" || h[1].RunID == nil {
		t.Fatal("missing overlap or link")
	}
	if err := f.StopOccurrence(ctx, h[1].ID, ""); err == nil {
		t.Fatal("stopped running job using pending token")
	}
	if err := f.StopOccurrence(ctx, h[1].ID, "other"); err == nil {
		t.Fatal("stopped wrong run")
	}
	if err := f.StopOccurrence(ctx, h[1].ID, *h[1].RunID); err != nil {
		t.Fatal(err)
	}
	f.Wait()
	if f.history(t, v.ScheduleID, 2)[1].Status != storage.OccurrenceCancelled || a.count() != 1 {
		t.Fatal("stop did not settle")
	}
	if row, err := f.db.Schedules().Get(ctx, v.ScheduleID); err != nil || !row.Enabled || row.Slots != 2 {
		t.Fatal("stop changed cadence", err)
	}
}
