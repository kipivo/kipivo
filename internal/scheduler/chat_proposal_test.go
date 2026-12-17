package scheduler

import (
	"context"
	"encoding/json"
	"errors"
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

type proposalReply struct {
	text  string
	calls []provider.ToolProposal
	stop  string
}

type proposalAdapter struct {
	*provider.FixtureAdapter
	mu          sync.Mutex
	requests    []provider.Request
	replies     []proposalReply
	beforeReply func(context.Context)
}

func (a *proposalAdapter) ResolveModel(ctx context.Context, id string) (provider.ModelSpec, error) {
	spec, err := a.FixtureAdapter.ResolveModel(ctx, id)
	spec.Capabilities.ToolCalls = true
	return spec, err
}

func (a *proposalAdapter) Stream(ctx context.Context, req provider.Request, emit func(provider.StreamEvent) error) provider.Outcome {
	a.mu.Lock()
	i := len(a.requests)
	a.requests = append(a.requests, req)
	a.mu.Unlock()
	if i >= len(a.replies) {
		return provider.Outcome{Err: apperr.New(apperr.CodeProviderUnavailable, "test.unexpected")}
	}
	r := a.replies[i]
	if a.beforeReply != nil {
		a.beforeReply(ctx)
	}
	if r.text != "" {
		_ = emit(provider.StreamEvent{Kind: provider.StreamEventTextDelta, TextDelta: r.text})
	}
	for _, call := range r.calls {
		_ = emit(provider.StreamEvent{Kind: provider.StreamEventToolProposal, ToolProposal: &call})
	}
	in, out := 34, 15
	return provider.Outcome{StopReason: r.stop, Usage: &provider.Usage{InputTokens: &in, OutputTokens: &out}}
}

func propose(raw string) proposalReply {
	return proposalReply{stop: "tool_calls", calls: []provider.ToolProposal{{CallID: "draft_1", ToolName: "propose_schedule", ArgumentsJSON: []byte(raw)}}}
}

type interactiveSchedules struct {
	*scheduleFixture
	m    *agent.Manager
	a    *proposalAdapter
	exec *tools.FixtureWebExecutor
}

func newInteractive(t *testing.T, replies ...proposalReply) *interactiveSchedules {
	t.Helper()
	f := newSchedules(t)
	a := &proposalAdapter{FixtureAdapter: provider.NewFixtureAdapter("primary"), replies: replies}
	m := agent.NewManager(f.db, a)
	m.SetClock(reference)
	exec := tools.NewFixtureWebExecutor()
	m.SetToolRuntime(tools.NewDefaultRegistry(nil), permissions.NewEvaluator(f.db.GrantStore()), exec)
	f.runs = m
	t.Cleanup(func() { _ = m.Shutdown(context.Background()) })
	return &interactiveSchedules{f, m, a, exec}
}
func (f *interactiveSchedules) send(t *testing.T, text string, want storage.RunStatus) (agent.StartRunInput, ScheduleSource) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	in := agent.StartRunInput{ClientRequestID: uuid.NewString(), ConversationID: f.conv.ID, ExpectedRevision: f.conv.SelectionRevision, Content: text,
		ProviderID: f.a.ID(), ModelID: provider.FixtureModelID, ScheduleTimezone: "Asia/Shanghai"}
	runID, err := f.m.StartRun(ctx, in)
	if err != nil {
		t.Fatal(err)
	}
	sub, err := f.m.WatchRun(ctx, runID, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer sub.Close()
	for ev := range sub.Events() {
		if strings.Contains(string(ev.Payload), "afterSeconds") {
			t.Fatal("raw proposal leaked to the event log")
		}
	}
	run, err := f.db.Runs().Get(ctx, runID)
	if err != nil || run.Status != want {
		t.Fatalf("run ended with %s, expected %s, err %v", run.Status, want, err)
	}
	f.conv, err = f.db.Conversations().Get(ctx, f.conv.ID)
	if err != nil {
		t.Fatal(err)
	}
	d, _ := f.m.PendingSchedule(f.conv.ID, f.conv.SelectionRevision)
	return in, ScheduleSource{ConversationID: f.conv.ID, SelectionRevision: f.conv.SelectionRevision, ProposalID: d.ID}
}

func hasProposal(req provider.Request) bool {
	return slices.ContainsFunc(req.Tools, func(t provider.ToolDefinition) bool { return t.Name == "propose_schedule" && json.Valid(t.SchemaJSON) })
}

const waterDraft = `{"kind":"once","when":"10分後","afterSeconds":600,"action":"reminder","text":"水を飲む"}`

func TestPiProposalUsesOneChatTurnAndPriorUserText(t *testing.T) {
	f := newInteractive(t, proposalReply{text: "いつですか？", stop: "stop"}, propose(waterDraft))
	ctx := t.Context()
	_, ordinary := f.send(t, "水を飲むようにリマインドして", storage.RunStatusCompleted)
	if ordinary.ProposalID != "" {
		t.Fatal("ordinary answer created a proposal")
	}
	in, source := f.send(t, "それなら10分後にお願い", storage.RunStatusCompleted)
	if source.ProposalID == "" {
		t.Fatal("missing proposal")
	}
	if _, err := f.m.StartRun(ctx, in); err != nil {
		t.Fatal("lost response did not reconcile", err)
	}
	in.ScheduleTimezone = "UTC"
	if _, err := f.m.StartRun(ctx, in); err == nil {
		t.Fatal("request ID reused with different time zone")
	}
	if len(f.a.requests) != 2 || f.exec.TotalDispatches() != 0 {
		t.Fatal("extra provider call or executor reached")
	}
	for _, r := range f.a.requests {
		if !hasProposal(r) || !strings.Contains(r.Instructions, "propose_schedule") || !strings.HasPrefix(r.RequestID, "chat_") {
			t.Fatal("native chat missing the proposal contract")
		}
		for _, tool := range r.Tools {
			if tool.Name == "propose_schedule" && (!strings.Contains(tool.Description, "Asia/Shanghai") || !strings.Contains(tool.Description, "09:00:05")) {
				t.Fatal("missing clock")
			}
		}
	}
	calls, err := f.db.Conversations().Calls(ctx, f.conv.ID, 5)
	if err != nil || len(calls) != 2 || calls[0].Kind != "chat" || calls[1].Kind != "chat" {
		t.Fatal("extra intent call", err)
	}
	f.clock = f.clock.Add(30 * time.Second)
	p, err := f.ChatProposal(ctx, source)
	if err != nil || p.Route != "review" || p.ReviewID == "" || p.Form == nil || p.Form.Text != "水を飲む" || p.Form.TokenLimit != 0 || len(p.PreviewMS) != 1 || p.PreviewMS[0] != reference().Add(10*time.Minute).UnixMilli() {
		t.Fatalf("invalid proposal: %s %s %v", p.Route, p.Issue, err)
	}
	if rows, err := f.db.Schedules().List(ctx); err != nil || len(rows) != 0 {
		t.Fatal("unconfirmed schedule persisted", err)
	}
	if err := f.db.Conversations().SaveDraft(ctx, f.conv.ID, "next independent draft"); err != nil {
		t.Fatal(err)
	}
	edit := *p.Form
	edit.Text = "edited by user"
	edited, err := f.Review(ctx, ScheduleReview{Operation: "create", Source: &source, BotID: f.conv.BotID, Form: &edit})
	if err != nil || edited.ReviewID == "" || edited.ReviewID == p.ReviewID {
		t.Fatal("edit missing fresh review", err)
	}
	cmd := ScheduleConfirm{RequestID: uuid.NewString(), ReviewID: edited.ReviewID}
	receipt, err := f.Confirm(ctx, "create", cmd)
	if err != nil {
		t.Fatal(err)
	}
	if again, err := f.Confirm(ctx, "create", cmd); err != nil || again != receipt {
		t.Fatal("lost confirmation did not reconcile", err)
	}
	if _, err := f.Confirm(ctx, "create", ScheduleConfirm{RequestID: uuid.NewString(), ReviewID: p.ReviewID}); err == nil {
		t.Fatal("confirmed twice")
	}
	if _, err := f.ChatProposal(ctx, source); err == nil {
		t.Fatal("confirmed proposal still visible")
	}
	if text, err := f.db.Conversations().Draft(ctx, f.conv.ID); err != nil || text != "next independent draft" {
		t.Fatal("next input was consumed", err)
	}
	if rows, err := f.db.Schedules().List(ctx); err != nil || len(rows) != 1 || rows[0].OriginConversationID != f.conv.ID {
		t.Fatal("wrong schedule ownership", err)
	}
	if err := f.Tick(ctx, reference().Add(10*time.Minute)); err != nil {
		t.Fatal(err)
	}
	rows := f.history(t, receipt.ScheduleID, 1)
	if rows[0].Result != edit.Text || len(f.a.requests) != 2 {
		t.Fatal("wrong reminder delivery")
	}
}

func TestPiProposalRejectsAssistantQuotesAndInvalidArguments(t *testing.T) {
	for name, raw := range map[string]string{
		"assistant":  waterDraft,
		"unknown":    strings.Replace(waterDraft, `"action"`, `"confirm":true,"action"`, 1),
		"missing":    `{"action":"clock"}`,
		"wrong type": `{"action":"clock","kind":"once","when":"10分後","afterSeconds":"600"}`,
		"duplicate":  `{"action":"clock","kind":"once","when":"10分後","afterSeconds":5,"afterSeconds":600}`,
		"old timing": `{"when":"明日","kind":"once","afterSeconds":600,"action":"clock"}`,
	} {
		t.Run(name, func(t *testing.T) {
			f := newInteractive(t, proposalReply{text: "水を飲む", stop: "stop"}, propose(raw))
			f.send(t, "明日", storage.RunStatusCompleted)
			_, src := f.send(t, "10分後でお願い", storage.RunStatusCompleted)
			p, err := f.ChatProposal(t.Context(), src)
			if err != nil || p.Route != "clarify" || p.ReviewID != "" || len(f.a.requests) != 2 || f.exec.TotalDispatches() != 0 {
				t.Fatalf("unexpected review or retry: %s %s %v", p.Route, p.Issue, err)
			}
		})
	}
}

func TestPiProposalIsExclusiveAndNotAnExecutor(t *testing.T) {
	for _, tc := range []string{"truncated", "mixed", "reversed", "duplicate"} {
		t.Run(tc, func(t *testing.T) {
			r := propose(waterDraft)
			other := provider.ToolProposal{CallID: "also", ToolName: "web_search", ArgumentsJSON: []byte(`{"query":"public demo"}`)}
			switch tc {
			case "mixed":
				r.calls = append(r.calls, other)
			case "reversed":
				r.calls = append([]provider.ToolProposal{other}, r.calls...)
			case "duplicate":
				other.ToolName = "propose_schedule"
				r.calls = append(r.calls, other)
			case "truncated":
				r.stop = "stop"
			}
			f := newInteractive(t, r)
			_, src := f.send(t, "10分後に水を飲む", storage.RunStatusFailed)
			if src.ProposalID != "" || f.exec.TotalDispatches() != 0 || len(f.a.requests) != 1 {
				t.Fatal("invalid draft dispatched tools or another turn")
			}
		})
	}
}

func TestPiLateProposalCannotOverrideCancellationOrBranchSelection(t *testing.T) {
	for _, scenario := range []string{"cancel", "branch"} {
		t.Run(scenario, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
			defer cancel()
			f := newInteractive(t, propose(waterDraft))
			started, release := make(chan struct{}), make(chan struct{})
			f.a.beforeReply = func(runCtx context.Context) {
				close(started)
				select {
				case <-runCtx.Done():
				case <-release:
				}
			}
			in := agent.StartRunInput{ConversationID: f.conv.ID, ClientRequestID: uuid.NewString(), ExpectedRevision: f.conv.SelectionRevision,
				Content: "10分後に水を飲む", ProviderID: f.a.ID(), ModelID: provider.FixtureModelID, ScheduleTimezone: "Asia/Tokyo"}
			id, err := f.m.StartRun(ctx, in)
			if err != nil {
				t.Fatal(err)
			}
			select {
			case <-started:
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			}
			conv, err := f.db.Conversations().Get(ctx, f.conv.ID)
			if err != nil {
				t.Fatal(err)
			}
			if scenario == "cancel" {
				if status, err := f.m.CancelRun(ctx, id); err != nil || status != storage.RunStatusCancelled {
					t.Fatal("cancellation rejected", err)
				}
			} else {
				conv.SelectionRevision, err = f.db.Conversations().UpdateSelection(ctx, conv.ID, nil, conv.SelectionRevision)
				if err != nil {
					t.Fatal(err)
				}
			}
			close(release)
			f.m.Wait()
			current, err := f.db.Conversations().Get(ctx, f.conv.ID)
			if err != nil || scenario == "branch" && (current.SelectionRevision != conv.SelectionRevision || current.ActiveLeafMessageID != nil) {
				t.Fatal("late proposal took focus", err)
			}
			if _, ok := f.m.PendingSchedule(current.ID, current.SelectionRevision); ok || f.exec.TotalDispatches() != 0 {
				t.Fatal("late proposal still actionable")
			}
		})
	}
}

func TestPiProposalRequiresTheSameLiveSource(t *testing.T) {
	for _, scenario := range []string{"dismiss", "branch", "expire", "restart", "shutdown"} {
		t.Run(scenario, func(t *testing.T) {
			ctx := t.Context()
			f := newInteractive(t, propose(waterDraft))
			_, src := f.send(t, "10分後に水を飲む", storage.RunStatusCompleted)
			p, err := f.ChatProposal(ctx, src)
			if err != nil || p.Route != "review" || p.ReviewID == "" {
				t.Fatal("missing review", err)
			}
			forged := src
			forged.Draft = "another draft"
			if _, err := f.ChatProposal(ctx, forged); err == nil {
				t.Fatal("accepted replacement input")
			}
			q := f.query("10分後に水を飲む")
			q.Source = src
			q.ProviderID = f.a.ID()
			if _, err := f.Translate(ctx, q); err == nil || len(f.a.requests) != 1 {
				t.Fatal("accepted turn reached paid router")
			}
			switch scenario {
			case "dismiss":
				if err := f.DismissProposal(src); err != nil {
					t.Fatal(err)
				}
			case "branch":
				rev, err := f.db.Conversations().UpdateSelection(ctx, f.conv.ID, nil, src.SelectionRevision)
				if err != nil {
					t.Fatal(err)
				}
				if _, err := f.db.Conversations().UpdateSelection(ctx, f.conv.ID, f.conv.ActiveLeafMessageID, rev); err != nil {
					t.Fatal(err)
				}
			case "expire":
				f.m.SetClock(func() time.Time { return reference().Add(16 * time.Minute) })
			case "restart":
				f.runs = agent.NewManager(f.db, f.a)
			case "shutdown":
				if err := f.m.Shutdown(ctx); err != nil {
					t.Fatal(err)
				}
			}
			if _, err := f.ChatProposal(ctx, src); err == nil {
				t.Fatal("stale draft visible")
			}
			if _, err := f.Review(ctx, ScheduleReview{Operation: "create", Source: &src, BotID: f.conv.BotID, Form: p.Form}); err == nil {
				t.Fatal("stale draft edited")
			}
			if _, err := f.Confirm(ctx, "create", ScheduleConfirm{RequestID: uuid.NewString(), ReviewID: p.ReviewID}); err == nil {
				t.Fatal("stale draft confirmed")
			}
			if rows, err := f.db.Schedules().List(ctx); err != nil || len(rows) != 0 {
				t.Fatal("stale draft created work", err)
			}
		})
	}
}

func TestPiProposalDoesNotGrantScheduledSearch(t *testing.T) {
	ctx := t.Context()
	f := newInteractive(t, propose(`{"kind":"once","when":"两分钟后","afterSeconds":120,"action":"prompt","text":"告诉我200日元是多少人民币","live":false}`))
	_, src := f.send(t, "两分钟后告诉我200日元是多少人民币", storage.RunStatusCompleted)
	p, err := f.ChatProposal(ctx, src)
	if err != nil || p.Form == nil || !p.Form.RequireSearch || p.Issue != "grant_required" || p.ReviewID != "" || p.Form.ProviderID != f.a.ID() || p.Form.TokenLimit != 0 || f.exec.TotalDispatches() != 0 {
		t.Fatalf("unreviewed search permission or budget: %s %s %v", p.Route, p.Issue, err)
	}
}

// Keep the handle visible to simulate a second confirmation arriving after
// the first SQLite commit but before its in-memory dismissal.
type pendingDismissal struct{ *agent.Manager }

func (pendingDismissal) DismissSchedule(string, string) {}

func TestPiCompetingReviewsReturnAStaleDecision(t *testing.T) {
	f := newInteractive(t, propose(waterDraft))
	f.runs = pendingDismissal{f.m}
	ctx := t.Context()
	_, src := f.send(t, "10分後に水を飲む", storage.RunStatusCompleted)
	first, err := f.ChatProposal(ctx, src)
	if err != nil || first.ReviewID == "" {
		t.Fatal(err)
	}
	second, err := f.ChatProposal(ctx, src)
	if err != nil || second.ReviewID == "" || second.ReviewID == first.ReviewID {
		t.Fatal("expected two reviews of the same proposal", err)
	}
	if _, err := f.Confirm(ctx, "create", ScheduleConfirm{RequestID: uuid.NewString(), ReviewID: first.ReviewID}); err != nil {
		t.Fatal(err)
	}
	_, err = f.Confirm(ctx, "create", ScheduleConfirm{RequestID: uuid.NewString(), ReviewID: second.ReviewID})
	var problem *apperr.Error
	if !errors.As(err, &problem) || problem.Code != apperr.CodeStaleSelection {
		t.Fatal("competing review left an ambiguous receipt", err)
	}
	if schedules, err := f.db.Schedules().List(ctx); err != nil || len(schedules) != 1 {
		t.Fatal("expected exactly one schedule", err)
	}
}

func TestPiChatSearchKeepsExistingToolFlow(t *testing.T) {
	f := newInteractive(t, proposalReply{
		stop: "tool_calls", calls: []provider.ToolProposal{{CallID: "search", ToolName: "web_search", ArgumentsJSON: []byte(`{"query":"public example"}`)}},
	}, proposalReply{text: "public result", stop: "stop"})
	_, src := f.send(t, "北京天气如何", storage.RunStatusCompleted)
	if src.ProposalID != "" || len(f.a.requests) != 2 || f.exec.DispatchCount("web_search") != 1 || !hasProposal(f.a.requests[0]) || hasProposal(f.a.requests[1]) {
		t.Fatal("lookup used a classifier or retained a draft tool after web content")
	}
	calls, err := f.db.Conversations().Calls(t.Context(), f.conv.ID, 5)
	if err != nil || len(calls) != 2 || calls[0].Kind != "tool_followup" || calls[1].Kind != "chat" {
		t.Fatal("unexpected call ledger", err)
	}
}

func TestPiProposalOnlyForNewOrdinaryMessages(t *testing.T) {
	f := newInteractive(t, proposalReply{text: "ok", stop: "stop"})
	ctx := t.Context()
	in := agent.StartRunInput{ClientRequestID: uuid.NewString(), ConversationID: f.conv.ID, ExpectedRevision: f.conv.SelectionRevision, ProviderID: f.a.ID(), ModelID: provider.FixtureModelID, Content: "hello", ScheduleTimezone: "UTC"}
	for _, change := range []func(*agent.StartRunInput){
		func(q *agent.StartRunInput) { q.Content = "/translate example" },
		func(q *agent.StartRunInput) { q.Content = "@someone example" },
		func(q *agent.StartRunInput) { q.Content = "conv_123 example" },
		func(q *agent.StartRunInput) { q.ScheduleTimezone = "Invalid/Zone" },
		func(q *agent.StartRunInput) { q.ScheduleTimezone = "Local" },
		func(q *agent.StartRunInput) { q.Intent = agent.IntentRegenerate },
		func(q *agent.StartRunInput) { q.Intent = agent.IntentEditSend },
		func(q *agent.StartRunInput) { q.Trigger = storage.TriggerScheduled },
	} {
		q := in
		change(&q)
		if _, err := f.m.StartRun(ctx, q); err == nil {
			t.Fatal("admitted invalid scope")
		}
	}
	if len(f.a.requests) != 0 {
		t.Fatal("unexpected provider access")
	}
	in.ScheduleTimezone = ""
	id, err := f.m.StartRun(ctx, in)
	if err != nil {
		t.Fatal(err)
	}
	sub, err := f.m.WatchRun(ctx, id, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer sub.Close()
	for range sub.Events() {
	}
	if len(f.a.requests) != 1 || hasProposal(f.a.requests[0]) {
		t.Fatal("explicit plain chat included a proposal tool")
	}
}
