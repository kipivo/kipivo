package agent_test

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/tools"
)

type parallelAdapter struct {
	scriptedToolAdapter
	respond func(context.Context, provider.Request) (string, *apperr.Error)
}

func (a *parallelAdapter) Stream(ctx context.Context, req provider.Request, emit func(provider.StreamEvent) error) provider.Outcome {
	text, e := a.respond(ctx, req)
	if e != nil {
		return provider.Outcome{Err: e}
	}
	if err := emit(provider.StreamEvent{Kind: provider.StreamEventTextDelta, TextDelta: text}); err != nil {
		return provider.Outcome{Err: apperr.New(apperr.CodeProviderUnavailable, "emit")}
	}
	input, output := 15, 8
	return provider.Outcome{StopReason: "stop", Usage: &provider.Usage{InputTokens: &input, OutputTokens: &output}}
}
func workInput(c storage.Conversation, mode string) agent.StartRunInput {
	return agent.StartRunInput{ClientRequestID: "work", ConversationID: c.ID, ExpectedRevision: c.SelectionRevision, Content: "review", ProviderID: "scripted", ModelID: "main", Work: &agent.WorkOptions{Mode: mode, Targets: []agent.WorkTarget{{ProviderID: "scripted", ModelID: "main", InputPrice: 1, OutputPrice: 1}, {ProviderID: "scripted", ModelID: "fast"}}}}
}

func TestCompareAndSynthesize(t *testing.T) {
	ctx := t.Context()
	a := &parallelAdapter{scriptedToolAdapter: scriptedToolAdapter{id: "scripted"}}
	db, svc, m, _, _, c := openToolTestEnv(t, a)
	ready := make(chan struct{})
	var count atomic.Int32
	a.respond = func(ctx context.Context, r provider.Request) (string, *apperr.Error) {
		if len(r.Tools) > 0 || len(r.Messages) != 1 || strings.Contains(r.Instructions, "private") {
			t.Error("unexpected context")
		}
		if r.Messages[0].Content == "review" {
			if count.Add(1) == 2 {
				close(ready)
			}
			select {
			case <-ready:
			case <-ctx.Done():
				return "", apperr.New(apperr.CodeRunCancelled, "cancelled")
			case <-time.After(2 * time.Second):
				t.Error("no overlap")
			}
			return r.Model.ModelID + "-fact", nil
		}
		if r.Model.ModelID != "main" || !strings.Contains(r.Messages[0].Content, "main-fact") || !strings.Contains(r.Messages[0].Content, "fast-fact") {
			t.Error("incorrect join")
		}
		return "combined", nil
	}
	in := workInput(c, "synthesize")
	id, e := m.StartRun(ctx, in)
	if e != nil {
		t.Fatal(e)
	}
	m.Wait()
	snap, err := svc.GetConversation(ctx, c.ID)
	if err != nil || len(snap.SelectedPath) != 2 {
		t.Fatal("missing work answer", err)
	}
	text := snap.SelectedPath[1].Parts[0].Content
	if !strings.Contains(text, "main-fact") || !strings.Contains(text, "fast-fact") || strings.Index(text, "main-fact") > strings.Index(text, "fast-fact") || !strings.HasSuffix(text, "combined") {
		t.Fatal("wrong result order")
	}
	calls, e := db.Conversations().Calls(ctx, c.ID, 10)
	if e != nil || len(calls) != 3 || calls[0].Kind != "synthesis" || calls[0].RunID != id || calls[0].Step != 3 {
		t.Fatal("missing call manifest", e)
	}
	if next, err := m.StartRun(ctx, in); err != nil || next != id {
		t.Fatal("retry duplicated")
	}
	in.Work.Mode = "compare"
	if _, err := m.StartRun(ctx, in); err == nil {
		t.Fatal("work options not fingerprinted")
	}
	events, _ := db.Runs().ListEventsAfter(ctx, id, 0)
	var charged int
	for i, event := range events {
		if event.Seq != int64(i+1) {
			t.Fatal("event gap")
		}
		if event.Kind == storage.EventToolFinished {
			if strings.Contains(string(event.Payload), "fact") {
				t.Fatal("tool logged answer")
			}
			if strings.Contains(string(event.Payload), "cost") {
				charged++
			}
		}
	}
	if charged != 2 {
		t.Fatal("missing estimates", charged)
	}
}

func TestPlanFailureIsolatesDescendants(t *testing.T) {
	ctx := t.Context()
	a := &parallelAdapter{scriptedToolAdapter: scriptedToolAdapter{id: "scripted"}}
	db, svc, m, _, _, c := openToolTestEnv(t, a)
	in := workInput(c, "plan")
	for _, deps := range [][]int{{0}, {2}, {1, 1}} {
		if _, e := m.SaveTaskPlan(ctx, c.ID, c.SelectionRevision, storage.TaskPlan{Goal: "test", Steps: []storage.PlanStep{{Text: "one"}, {Text: "two", DependsOn: deps}}}); e == nil {
			t.Fatal("invalid dependencies accepted")
		}
	}
	plan, e := m.SaveTaskPlan(ctx, c.ID, c.SelectionRevision, storage.TaskPlan{Goal: "test", Steps: []storage.PlanStep{{Text: "broken"}, {Text: "independent"}, {Text: "must skip", DependsOn: []int{1}}, {Text: "merge", DependsOn: []int{2}}}})
	if e != nil {
		t.Fatal(e)
	}
	in.Work.PlanRevision = plan.Revision + 1
	if _, err := m.StartRun(ctx, in); err == nil {
		t.Fatal("wrong plan revision")
	}
	in.Work.PlanRevision = plan.Revision
	a.respond = func(_ context.Context, r provider.Request) (string, *apperr.Error) {
		body := r.Messages[0].Content
		switch {
		case strings.Contains(body, "broken"):
			return "", apperr.New(apperr.CodeRateLimited, "limited")
		case strings.Contains(body, "independent"):
			return "evidence", nil
		case strings.Contains(body, "merge") && strings.Contains(body, "evidence"):
			return "final-result", nil
		default:
			t.Error("dispatched dependent or lost input")
			return "", apperr.New(apperr.CodeProviderTimeout, "timeout")
		}
	}
	if _, err := m.StartRun(ctx, in); err != nil {
		t.Fatal(err)
	}
	m.Wait()
	calls, e := db.Conversations().Calls(ctx, c.ID, 10)
	if e != nil || len(calls) != 3 || calls[0].Step != 4 {
		t.Fatal("replayed or missed job", e, len(calls))
	}
	snap, e := svc.GetConversation(ctx, c.ID)
	if e != nil || len(snap.SelectedPath) != 2 || !strings.Contains(snap.SelectedPath[1].Parts[0].Content, "final-result") {
		t.Fatal("partial result missing", e)
	}
}

func TestCancelOneBranchAndBudget(t *testing.T) {
	for _, mode := range []string{"cancel", "budget", "timeout", "parent"} {
		t.Run(mode, func(t *testing.T) {
			ctx := t.Context()
			a := &parallelAdapter{scriptedToolAdapter: scriptedToolAdapter{id: "scripted"}}
			db, svc, m, _, _, c := openToolTestEnv(t, a)
			started := make(chan struct{}, 2)
			var dispatched atomic.Int32
			a.respond = func(ctx context.Context, r provider.Request) (string, *apperr.Error) {
				dispatched.Add(1)
				started <- struct{}{}
				if mode == "parent" || r.Model.ModelID == "main" && mode == "cancel" {
					select {
					case <-ctx.Done():
						return "", apperr.New(apperr.CodeRunCancelled, "cancelled")
					case <-time.After(3 * time.Second):
						t.Error("branch not cancelled")
					}
				}
				if mode == "timeout" && r.Model.ModelID == "main" {
					return "", apperr.New(apperr.CodeProviderTimeout, "provider.timeout")
				}
				if mode == "budget" {
					// Hold the first call briefly so its sibling attempts reservation
					// before the initial 1024-token reservation is settled down to 23.
					select {
					case <-ctx.Done():
						return "", apperr.New(apperr.CodeRunCancelled, "cancelled")
					case <-time.After(80 * time.Millisecond):
					}
				}
				return "survivor", nil
			}
			in := workInput(c, "compare")
			if mode == "budget" {
				in.TokenLimit = 1088
			}
			id, err := m.StartRun(ctx, in)
			if err != nil {
				t.Fatal(err)
			}
			if mode == "cancel" || mode == "parent" {
				for range 2 {
					select {
					case <-started:
					case <-time.After(3 * time.Second):
						t.Fatal("no overlap")
					}
				}
				if mode == "parent" {
					_, err = m.CancelRun(ctx, id)
				} else {
					events, _ := db.Runs().ListEventsAfter(ctx, id, 0)
					var payload struct{ CallID string }
					for _, ev := range events {
						if ev.Kind == storage.EventToolRequested {
							_ = json.Unmarshal(ev.Payload, &payload)
							break
						}
					}
					err = m.CancelBranch(id, payload.CallID)
				}
				if err != nil {
					t.Fatal(err)
				}
			}
			m.Wait()
			if mode == "budget" && dispatched.Load() != 1 {
				t.Fatal("over budget", dispatched.Load())
			}
			run, e := db.Runs().Get(ctx, id)
			if e != nil {
				t.Fatal(e)
			}
			if mode == "parent" {
				if run.Status != storage.RunStatusCancelled {
					t.Fatal("parent not cancelled")
				}
				return
			}
			snap, e := svc.GetConversation(ctx, c.ID)
			if e != nil || run.Status != storage.RunStatusCompleted || len(snap.SelectedPath) != 2 || !strings.Contains(snap.SelectedPath[1].Parts[0].Content, "survivor") {
				t.Fatal("lost partial answer", e)
			}
			if mode == "cancel" {
				events, _ := db.Runs().ListEventsAfter(ctx, id, 0)
				sawCancelled := false
				for _, ev := range events {
					if ev.Kind == storage.EventToolFinished && strings.Contains(string(ev.Payload), `"status":"cancelled"`) {
						sawCancelled = true
					}
				}
				if !sawCancelled {
					t.Fatal("cancelled branch did not emit cancelled status")
				}
			}
		})
	}
}

func TestParallelWebReadsInPi(t *testing.T) {
	ctx := t.Context()
	a := &teamAdapter{scriptedToolAdapter: scriptedToolAdapter{id: "scripted"}}
	_, _, m, _, exec, c := openToolTestEnv(t, a)
	a.respond = func(req provider.Request) []provider.StreamEvent {
		if len(req.Messages) == 1 {
			var evs []provider.StreamEvent
			for _, id := range []string{"one", "two"} {
				evs = append(evs, provider.StreamEvent{Kind: provider.StreamEventToolProposal, ToolProposal: &provider.ToolProposal{CallID: id, ToolName: "web_search", ArgumentsJSON: []byte(`{"query":"test"}`)}})
			}
			return evs
		}
		if len(req.Messages) != 4 || req.Messages[2].ToolCallID != "one" || req.Messages[3].ToolCallID != "two" {
			t.Error("misordered tool results")
		}
		return reply("done")
	}
	wait := make(chan struct{})
	var n atomic.Int32
	exec.SetOnExecute(func(ctx context.Context, _ tools.ValidatedCall) error {
		if n.Add(1) == 2 {
			close(wait)
		}
		select {
		case <-wait:
			return nil
		case <-time.After(2 * time.Second):
			t.Error("reads serialized")
			return ctx.Err()
		}
	})
	id, sub := startTeam(t, m, c, storage.TriggerInteractive)
	waitForEventKind(t, sub, storage.EventApprovalRequired)
	if err := m.ResolveApproval(ctx, id, "one", permissions.ChoiceAllowRun, []tools.Capability{tools.CapWebSearch}); err != nil {
		t.Fatal(err)
	}
	waitForEventKind(t, sub, storage.EventRunCompleted)
	m.Wait()
	if n.Load() != 2 {
		t.Fatal("dispatch count")
	}
}

func TestWorkAcrossProviders(t *testing.T) {
	for _, mode := range []string{"route", "assist", "compare"} {
		t.Run(mode, func(t *testing.T) {
			ctx := t.Context()
			a := &parallelAdapter{scriptedToolAdapter: scriptedToolAdapter{id: "scripted"}}
			b := &parallelAdapter{scriptedToolAdapter: scriptedToolAdapter{id: "other"}}
			db, svc, m, _, _, c := openToolTestEnv(t, a)
			m.RegisterAdapter(b)
			in := workInput(c, mode)
			in.Content = "翻译这句话"
			in.Work.Targets[1].ProviderID = "other"
			a.respond = func(_ context.Context, r provider.Request) (string, *apperr.Error) {
				if mode == "route" || r.Model.ModelID != "main" {
					t.Error("unexpected primary invocation")
				}
				return "main-answer", nil
			}
			b.respond = func(_ context.Context, r provider.Request) (string, *apperr.Error) {
				if r.Model.ModelID != "fast" || len(r.Tools) != 0 || len(r.Messages) != 1 || r.Messages[0].Content != in.Content {
					t.Error("unexpected disclosure")
				}
				if mode == "compare" {
					return "  ", nil
				}
				return "light-answer", nil
			}
			if _, err := m.StartRun(ctx, in); err != nil {
				t.Fatal(err)
			}
			m.Wait()
			calls, err := db.Conversations().Calls(ctx, c.ID, 5)
			if err != nil || mode == "route" && len(calls) != 1 || mode != "route" && len(calls) != 2 {
				t.Fatal("wrong call count", err)
			}
			kinds := map[string]string{}
			for _, call := range calls {
				kinds[call.ProviderID] = call.Kind + "/" + call.Status
			}
			if mode == "route" && kinds["other"] != "route/completed" ||
				mode == "assist" && (kinds["other"] != "assistant/completed" || kinds["scripted"] != "answer/completed") ||
				mode == "compare" && (kinds["other"] != "compare/failed" || kinds["scripted"] != "compare/completed") {
				t.Fatal("incorrect call receipts", kinds)
			}
			snap, e := svc.GetConversation(ctx, c.ID)
			if e != nil || len(snap.SelectedPath) != 2 {
				t.Fatal("missing answer", e)
			}
			answer := snap.SelectedPath[1].Parts[0].Content
			if strings.Contains(answer, "main-answer") != (mode != "route") || strings.Contains(answer, "light-answer") != (mode != "compare") {
				t.Fatal("wrong results")
			}
		})
	}
}

// Admission must not depend on whether a fast sibling can settle its receipt
// before another sibling gets a provider slot. One wave fits only one request.
func TestWorkBudgetAdmissionInSelectionOrder(t *testing.T) {
	for _, slots := range []int{1, 2} {
		t.Run(fmt.Sprintf("slots_%d", slots), func(t *testing.T) {
			a := &parallelAdapter{scriptedToolAdapter: scriptedToolAdapter{id: "scripted"}}
			db, _, m, _, _, c := openToolTestEnv(t, a)
			if err := m.SetLimits(agent.Limits{Global: slots, Provider: slots, Model: slots}); err != nil {
				t.Fatal(err)
			}
			a.respond = func(_ context.Context, r provider.Request) (string, *apperr.Error) {
				return "answer", nil
			}
			in := workInput(c, "synthesize")
			in.TokenLimit = 1088
			if _, err := m.StartRun(t.Context(), in); err != nil {
				t.Fatal(err)
			}
			m.Wait()
			calls, err := db.Conversations().Calls(t.Context(), c.ID, 5)
			if err != nil || len(calls) != 2 || calls[0].Kind != "synthesis" || calls[1].Step != 1 || calls[1].ModelID != "main" {
				t.Fatalf("expected primary then synthesis, got %d calls, err=%v", len(calls), err)
			}
		})
	}
}

func TestCancelBranchFromFirstNotification(t *testing.T) {
	a := &parallelAdapter{scriptedToolAdapter: scriptedToolAdapter{id: "scripted"}}
	db, _, m, _, _, c := openToolTestEnv(t, a)
	var dispatched atomic.Int32
	a.respond = func(_ context.Context, r provider.Request) (string, *apperr.Error) {
		dispatched.Add(1)
		if r.Model.ModelID != "fast" {
			t.Error("cancelled branch reached provider")
		}
		return "survivor", nil
	}
	var cancelled string
	m.SetEventSink(func(ev storage.RunEvent) {
		if ev.Kind != storage.EventToolRequested || cancelled != "" {
			return
		}
		var request struct{ CallID string }
		if err := json.Unmarshal(ev.Payload, &request); err != nil {
			t.Error(err)
			return
		}
		cancelled = request.CallID
		if err := m.CancelBranch(ev.RunID, cancelled); err != nil {
			t.Error(err)
		}
	})
	in := workInput(c, "compare")
	in.TokenLimit = 1088
	id, err := m.StartRun(t.Context(), in)
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	events, err := db.Runs().ListEventsAfter(t.Context(), id, 0)
	if err != nil {
		t.Fatal(err)
	}
	var stopped, completed int
	for _, ev := range events {
		if ev.Kind != storage.EventToolFinished {
			continue
		}
		var result struct{ CallID, Status string }
		if err := json.Unmarshal(ev.Payload, &result); err != nil {
			t.Fatal(err)
		}
		if result.CallID == cancelled && result.Status == "cancelled" {
			stopped++
		}
		if result.CallID != cancelled && result.Status == "completed" {
			completed++
		}
	}
	if dispatched.Load() != 1 || stopped != 1 || completed != 1 || m.CancelBranch(id, cancelled) == nil {
		t.Fatalf("calls=%d cancelled=%d completed=%d", dispatched.Load(), stopped, completed)
	}
}

func TestCancelParentAtLastParallelDelta(t *testing.T) {
	a := &parallelAdapter{scriptedToolAdapter: scriptedToolAdapter{id: "scripted"}}
	db, svc, m, _, _, c := openToolTestEnv(t, a)
	a.respond = func(context.Context, provider.Request) (string, *apperr.Error) { return "partial", nil }
	m.SetEventSink(func(ev storage.RunEvent) {
		if ev.Kind == storage.EventMessageAppended {
			if status, err := m.CancelRun(t.Context(), ev.RunID); err != nil || status != storage.RunStatusCancelled {
				t.Error("could not cancel live run", status, err)
			}
		}
	})
	id, err := m.StartRun(t.Context(), workInput(c, "compare"))
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	run, err := db.Runs().Get(t.Context(), id)
	if err != nil || run.Status != storage.RunStatusCancelled {
		t.Fatal("accepted cancellation overwritten", run.Status, err)
	}
	snap, err := svc.GetConversation(t.Context(), c.ID)
	if err != nil || len(snap.SelectedPath) != 2 || snap.SelectedPath[1].CompletionState != storage.CompletionCancelled {
		t.Fatal("missing cancelled partial reply", err)
	}
}
