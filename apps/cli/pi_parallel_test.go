//go:build model_live

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

// Opt-in only. Never log account configuration or any model text.
type parallelMeter struct {
	provider.Adapter
	identifiers                              sync.Map
	active, peak, requests, reported, tokens atomic.Int64
}

func (a *parallelMeter) Stream(ctx context.Context, req provider.Request, emit func(provider.StreamEvent) error) provider.Outcome {
	now := a.active.Add(1)
	defer a.active.Add(-1)
	for old := a.peak.Load(); old < now && !a.peak.CompareAndSwap(old, now); old = a.peak.Load() {
	}
	a.requests.Add(1)
	// Keep a bitset of synthetic test identifiers, never the request body.
	mask := 0
	for _, msg := range req.Messages {
		for k := range 8 {
			if strings.Contains(msg.Content, fmt.Sprintf("KPV%d", 7251+k)) {
				mask |= 1 << k
			}
		}
	}
	a.identifiers.Store(req.RequestID, mask)
	out := a.Adapter.Stream(ctx, req, emit)
	if u := out.Usage; u != nil && !u.Estimated && u.InputTokens != nil && u.OutputTokens != nil {
		a.reported.Add(1)
		a.tokens.Add(int64(*u.InputTokens + *u.OutputTokens))
	}
	return out
}
func (a *parallelMeter) report(t *testing.T, start time.Time) {
	t.Logf("peak=%d requests=%d reported=%d tokens=%d elapsed_ms=%d", a.peak.Load(), a.requests.Load(), a.reported.Load(), a.tokens.Load(), time.Since(start).Milliseconds())
}
func TestLiveParallel(t *testing.T) {
	cfg := modelConfig(t)
	for _, pair := range [][2]int{{4, 1}, {2, 2}, {4, 4}, {8, 8}} {
		n, limit := pair[0], pair[1]
		t.Run(fmt.Sprintf("streams%d_limit%d", n, limit), func(t *testing.T) {
			cfg.parallelLedger(t, n, limit, 1)
		})
	}
	t.Run("FiftyTurns", func(t *testing.T) { cfg.parallelLedger(t, 2, 2, 50) })
	t.Run("Bots", cfg.parallelBots)
	t.Run("Plan", cfg.parallelPlan)
	for _, mode := range []string{"compare", "synthesize", "route", "assist"} {
		t.Run(mode, func(t *testing.T) { cfg.parallelTargets(t, mode) })
	}
}

func (cfg piTestConfig) parallelLedger(t *testing.T, n, limit, rounds int) {
	ctx := t.Context()
	p := cfg.session(t)
	meter := &parallelMeter{Adapter: p.adapter}
	defer meter.report(t, time.Now())
	p.mgr.RegisterAdapter(meter)
	if err := p.mgr.SetLimits(agent.Limits{Global: limit, Provider: limit, Model: limit}); err != nil {
		t.Fatal("limits")
	}
	svc := chat.NewService(p.db)
	ids := make([]string, n)
	for i := range ids {
		c, e := svc.CreateConversation(ctx, chat.CreateInput{Title: "parallel test"})
		if e != nil {
			t.Fatal("create failed")
		}
		ids[i] = c.ID
	}
	for round := 1; round <= rounds; round++ {
		if round == 32 {
			p.mgr.RegisterAdapter(budgetModel{meter, 2624})
		}
		runs := make([]string, n)
		for i, id := range ids {
			c, e := p.db.Conversations().Get(ctx, id)
			if e != nil {
				t.Fatal("revision failed")
			}
			prompt := fmt.Sprintf("本会话唯一的登记编号是 KPV%d。记下编号，本轮仅回复 OK。", 7251+i)
			if round > 1 {
				prompt = fmt.Sprintf("第 %d 次例行巡检。仓库检查完成，无需变更登记编号。记录本次巡检即可。请只回复 OK。", round)
				if round%10 == 0 {
					prompt = "只输出本会话第一轮登记的编号，不加说明。"
				}
			}
			runs[i], e = p.mgr.StartRun(ctx, agent.StartRunInput{ClientRequestID: uuid.NewString(), ConversationID: id, ExpectedRevision: c.SelectionRevision, ProviderID: "live", ModelID: p.model, Intent: agent.IntentSend, Content: prompt})
			if e != nil {
				t.Fatalf("start failed round=%d lane=%d", round, i)
			}
		}
		p.mgr.Wait()
		for i, id := range ids {
			snap, e := svc.GetConversation(ctx, id)
			if e != nil || len(snap.SelectedPath) != round*2 {
				t.Fatalf("missing turn round=%d lane=%d", round, i)
			}
			answer := strings.TrimSpace(liveMessageText(snap.SelectedPath[round*2-1]))
			want := "OK"
			if round%10 == 0 {
				want = fmt.Sprintf("KPV%d", 7251+i)
			}
			if answer != want {
				t.Errorf("mismatch round=%d lane=%d recall=%t contains_expected=%t", round, i, round%10 == 0, strings.Contains(answer, want))
			}
			calls, e := p.db.Conversations().Calls(ctx, id, 2)
			if e != nil || len(calls) < 1 || calls[0].RunID != runs[i] || calls[0].Status != "completed" {
				t.Fatalf("call failed round=%d lane=%d", round, i)
			}
			for _, c := range calls {
				if c.RunID != runs[i] {
					continue
				}
				mask, ok := meter.identifiers.Load(c.ID)
				if !ok || mask.(int) & ^(1<<i) != 0 {
					t.Fatalf("foreign identifier in request round=%d lane=%d", round, i)
				}
				for k := range ids {
					if i != k && strings.Contains(answer, fmt.Sprintf("KPV%d", 7251+k)) {
						t.Fatal("foreign identifier in answer")
					}
				}
				for _, mid := range c.Snapshot.MessageIDs {
					found := false
					for _, msg := range snap.SelectedPath {
						if msg.ID == mid {
							found = true
							break
						}
					}
					if !found {
						t.Fatal("cross-thread source in call manifest")
					}
				}
			}
		}
	}
	if rounds == 50 && p.adapter.summaries.Load() < int32(n) {
		t.Fatal("compaction not exercised")
	}
	if meter.peak.Load() > int64(limit) || limit > 1 && meter.peak.Load() < 2 {
		t.Fatal("unexpected concurrency")
	}
}

func (cfg piTestConfig) parallelBots(t *testing.T) {
	ctx := t.Context()
	p := cfg.session(t)
	meter := &parallelMeter{Adapter: p.adapter}
	defer meter.report(t, time.Now())
	p.mgr.RegisterAdapter(meter)
	for i, name := range []string{"资料员", "审校员"} {
		if p.db.Bots().Create(ctx, storage.Bot{ID: fmt.Sprintf("bot_peer%d", i), Name: name, Instructions: fmt.Sprintf("批次 X7 的回执编号为 TKT%d。只回复该编号。", 418+i)}) != nil {
			t.Fatal("bot setup failed")
		}
	}
	id, err := p.mgr.StartRun(ctx, agent.StartRunInput{ClientRequestID: uuid.NewString(), ConversationID: p.conv.ID, ExpectedRevision: p.conv.SelectionRevision, ProviderID: "live", ModelID: p.model, Content: "@资料员 @审校员 只输出批次 X7 的回执编号。"})
	if err != nil {
		t.Fatal("bot run failed")
	}
	sub, err := p.mgr.WatchRun(ctx, id, 0)
	if err != nil {
		t.Fatal("watch failed")
	}
	defer sub.Close()
	var approved int
	for ev := range sub.Events() {
		if ev.Kind != storage.EventApprovalRequired {
			continue
		}
		var call struct{ CallID string }
		if json.Unmarshal(ev.Payload, &call) != nil || p.mgr.PendingDelegation(id, call.CallID) != "只输出批次 X7 的回执编号。" || p.mgr.ResolveApproval(ctx, id, call.CallID, permissions.ChoiceAllowOnce, nil) != nil {
			t.Fatal("review failed")
		}
		approved++
	}
	p.mgr.Wait()
	snap, e := chat.NewService(p.db).GetConversation(ctx, p.conv.ID)
	if e != nil || len(snap.SelectedPath) != 2 || approved != 2 || meter.peak.Load() != 2 || liveMessageText(snap.SelectedPath[1]) != "资料员\n\nTKT418\n\n审校员\n\nTKT419" {
		t.Fatal("reply or concurrency mismatch")
	}
}

// Exercise two independent roots and an explicit fan-in using one real model.
func (cfg piTestConfig) parallelPlan(t *testing.T) {
	ctx := t.Context()
	p := cfg.session(t)
	meter := &parallelMeter{Adapter: p.adapter}
	defer meter.report(t, time.Now())
	p.mgr.RegisterAdapter(meter)
	plan, err := p.mgr.SaveTaskPlan(ctx, p.conv.ID, p.conv.SelectionRevision, storage.TaskPlan{Goal: "将两份虚构的交接记录合并，使用原始回执编号。", Steps: []storage.PlanStep{{Text: "第一份回执编号为 ABC892。仅输出第一份回执编号。"}, {Text: "第二份回执编号为 DEF176。仅输出第二份回执编号。"}, {Text: "将两份回执编号按步骤顺序用斜杠连接，仅输出这个结果。", DependsOn: []int{1, 2}}}})
	if err != nil {
		t.Fatal("save failed")
	}
	id, err := p.mgr.StartRun(ctx, agent.StartRunInput{ClientRequestID: uuid.NewString(), ConversationID: p.conv.ID, ExpectedRevision: p.conv.SelectionRevision, Content: plan.Goal, ProviderID: "live", ModelID: p.model, Work: &agent.WorkOptions{Mode: "plan", Targets: []agent.WorkTarget{{ProviderID: "live", ModelID: p.model}}, PlanAnchor: plan.Anchor, PlanRevision: plan.Revision}})
	if err != nil {
		t.Fatal("plan rejected")
	}
	p.mgr.Wait()
	rows, err := p.db.Conversations().Calls(ctx, p.conv.ID, 4)
	if err != nil || len(rows) != 3 || rows[0].RunID != id || rows[0].Step != 3 || meter.peak.Load() != 2 {
		t.Fatal("plan ordering or concurrency")
	}
	snap, err := chat.NewService(p.db).GetConversation(ctx, p.conv.ID)
	if err != nil || len(snap.SelectedPath) != 2 || !strings.Contains(liveMessageText(snap.SelectedPath[1]), "ABC892/DEF176") {
		t.Fatal("plan merge mismatch")
	}
}

// Both IDs point at the one explicitly configured provider. Exercise the actual
// routing and synthesis paths without discovering or charging a different model.
type parallelAlias struct{ *parallelMeter }

func (a parallelAlias) ID() string { return "live-secondary" }

func (a parallelAlias) ResolveModel(ctx context.Context, id string) (provider.ModelSpec, error) {
	spec, err := a.Adapter.ResolveModel(ctx, id)
	spec.ProviderID = a.ID()
	return spec, err
}

func (cfg piTestConfig) parallelTargets(t *testing.T, mode string) {
	ctx := t.Context()
	p := cfg.session(t)
	meter := &parallelMeter{Adapter: p.adapter}
	defer meter.report(t, time.Now())
	secondary := parallelAlias{meter}
	p.mgr.RegisterAdapter(meter)
	p.mgr.RegisterAdapter(secondary)
	targets := []agent.WorkTarget{{ProviderID: "live", ModelID: p.model}, {ProviderID: secondary.ID(), ModelID: p.model}}
	const task = "提取这份虚构的订单回执中的编号，只输出编号。订单回执 KPV7251 已确认。"
	id, err := p.mgr.StartRun(ctx, agent.StartRunInput{
		ClientRequestID: uuid.NewString(), ConversationID: p.conv.ID, ExpectedRevision: p.conv.SelectionRevision,
		Content: task, ProviderID: "live", ModelID: p.model, Work: &agent.WorkOptions{Mode: mode, Targets: targets},
	})
	if err != nil {
		t.Fatal("rejected model task")
	}
	p.mgr.Wait()
	rows, err := p.db.Conversations().Calls(ctx, p.conv.ID, 5)
	want := map[string]int{"compare": 2, "synthesize": 3, "route": 1, "assist": 2}[mode]
	if err != nil || len(rows) != want || meter.requests.Load() != int64(want) || meter.peak.Load() != int64(min(2, want)) {
		t.Fatal("unexpected dispatch or overlap")
	}
	peerCalls := 0
	for _, c := range rows {
		if c.RunID != id || c.Status != "completed" || c.ModelID != p.model || len(c.Snapshot.MessageIDs) != 1 || len(c.Snapshot.Tools) > 0 {
			t.Fatal("bad request manifest")
		}
		if c.ProviderID == secondary.ID() {
			peerCalls++
		}
	}
	if peerCalls != 1 {
		t.Fatal("unexpected secondary recipient")
	}
	if mode == "synthesize" {
		last := p.adapter.last.Load()
		var input struct {
			Task    string
			Results map[int]string
		}
		if rows[0].Kind != "synthesis" || rows[0].ProviderID != "live" || last == nil || len(last.Messages) != 1 || json.Unmarshal([]byte(last.Messages[0].Content), &input) != nil || input.Task != task || len(input.Results) != 2 || !strings.Contains(input.Results[1], "KPV7251") || !strings.Contains(input.Results[2], "KPV7251") {
			t.Fatal("incomplete synthesis input")
		}
	}
	snap, err := chat.NewService(p.db).GetConversation(ctx, p.conv.ID)
	if err != nil || len(snap.SelectedPath) != 2 || !strings.Contains(liveMessageText(snap.SelectedPath[1]), "KPV7251") {
		t.Fatal("incorrect answer")
	}
}
