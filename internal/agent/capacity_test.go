package agent

import (
	"context"
	"testing"
	"testing/synctest"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

func TestLimitsAreAtomicAndCancellable(t *testing.T) {
	m := NewManager(nil)
	if m.Limits() != (Limits{8, 4, 4}) || m.SetLimits(Limits{1, 2, 1}) == nil || m.SetLimits(Limits{3, 2, 1}) != nil {
		t.Fatal("invalid limits")
	}
	ctx := t.Context()
	acquire := func(providerID, model string) func() {
		short, cancel := context.WithTimeout(ctx, time.Second)
		defer cancel()
		free, err := m.pool.acquire(short, provider.ModelSpec{ProviderID: providerID, ModelID: model})
		if err != nil {
			t.Fatal(err)
		}
		return free
	}
	a := acquire("a", "x")
	blocked := func(id, model string) {
		timeout, stop := context.WithTimeout(ctx, 15*time.Millisecond)
		defer stop()
		if _, err := m.pool.acquire(timeout, provider.ModelSpec{ProviderID: id, ModelID: model}); err != context.DeadlineExceeded {
			t.Fatal("limit bypassed", err)
		}
	}
	blocked("a", "x")
	b := acquire("a", "y")
	blocked("a", "z")
	c := acquire("b", "x")
	blocked("c", "x")
	a()
	b()
	c()
	if m.pool.total != 0 || len(m.pool.providers) != 0 || len(m.pool.models) != 0 {
		t.Fatal("leaked slots")
	}
}

func TestCancelQueuedCallReturnsReservation(t *testing.T) {
	db, m, c := openTaskTest(t)
	a := provider.NewFixtureAdapter("work")
	spec, err := a.ResolveModel(t.Context(), provider.FixtureModelID)
	if err != nil {
		t.Fatal(err)
	}
	rec := m.record(a, c.ID, "", "compare", 1)
	rec.budget = &tokenBudget{limit: 1024}
	synctest.Test(t, func(t *testing.T) {
		rec.pool = newPool()
		rec.pool.limits = Limits{1, 1, 1}
		release, err := rec.pool.acquire(t.Context(), spec)
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		call, failure := rec.prepare(ctx, provider.Request{
			Model: spec, MaxOutputTokens: 1024,
			Messages: []provider.TurnMessage{{Role: storage.RoleUser, Content: "test"}},
		})
		if failure != nil || rec.budget.spent != 1024 {
			t.Fatal("expected a full reservation", failure)
		}
		result := make(chan provider.Outcome, 1)
		go func() {
			result <- call.dispatch(ctx, func(provider.StreamEvent) error { return nil })
		}()
		synctest.Wait() // The only slot is occupied and dispatch is waiting.
		cancel()
		out := <-result
		if out.Err == nil || out.Err.Code != apperr.CodeRunCancelled || rec.budget.spent != 0 || rec.pool.total != 1 {
			t.Fatal("cancelled waiter retained tokens or disturbed the active slot")
		}
		release()
		if rec.pool.total != 0 || len(rec.pool.models) != 0 || len(rec.pool.providers) != 0 {
			t.Fatal("leaked capacity")
		}
	})
	calls, err := db.Conversations().Calls(t.Context(), c.ID, 1)
	if err != nil || len(calls) != 0 || a.CallCount() != 0 {
		t.Fatal("queued request reached dispatch", err)
	}
}

func TestBudgetKeepsUnknownUsageAndSettlesReceipts(t *testing.T) {
	b := &tokenBudget{limit: 100}
	if !b.reserve(80) || b.reserve(21) {
		t.Fatal("overcommitted")
	}
	b.settle(80, nil)
	if b.reserve(21) {
		t.Fatal("unknown usage refunded")
	}
	in, out := 2, 5
	b.settle(80, &provider.Usage{InputTokens: &in, OutputTokens: &out})
	if !b.reserve(93) || b.reserve(1) {
		t.Fatal("reported usage ignored")
	}
	b.refund(93)
	if !b.reserve(93) {
		t.Fatal("admission failure consumed budget")
	}
}

func TestBudgetReserveBoundedClampsOutput(t *testing.T) {
	b := &tokenBudget{limit: 4000}
	out, reserved, ok := b.reserveBounded(50, 16384, 32768, 1)
	if !ok || out != 3950 || reserved != 4000 {
		t.Fatalf("expected clamped output 3950/4000, got out=%d reserved=%d ok=%v", out, reserved, ok)
	}
	if _, _, ok := b.reserveBounded(10, 1024, 32768, 1); ok {
		t.Fatal("expected exhausted budget to reject second call")
	}
	in, usedOut := 50, 150
	b.settle(reserved, &provider.Usage{InputTokens: &in, OutputTokens: &usedOut})
	out2, reserved2, ok := b.reserveBounded(3750, 1024, 32768, 1)
	if ok || out2 != 0 || reserved2 != 0 {
		t.Fatalf("expected headroom below minOutput (50 < 64) to reject, got out=%d reserved=%d ok=%v", out2, reserved2, ok)
	}
	out3, reserved3, ok := b.reserveBounded(3700, 1024, 32768, 1)
	if !ok || out3 != 100 || reserved3 != 3800 {
		t.Fatalf("expected clamped output 100/3800, got out=%d reserved=%d ok=%v", out3, reserved3, ok)
	}
}

func TestAutoOutputUsesOnlyExplicitBudget(t *testing.T) {
	for _, tc := range []struct {
		name                                             string
		limit, spent, estimate, cap, room, pending, want int
	}{
		{"no limit", 0, 0, 90, 0, 8192, 1, 0},
		{"manual only", 0, 0, 90, 7000, 8192, 1, 7000},
		{"larger than local reserve", 9000, 100, 90, 0, 20000, 1, 8810},
		{"context headroom", 9000, 100, 90, 0, 4000, 1, 4000},
		{"manual below budget", 9000, 100, 90, 150, 20000, 2, 150},
		{"manual clamped by budget", 900, 100, 90, 1000, 20000, 1, 710},
		{"insufficient remaining", 200, 100, 90, 0, 20000, 1, -1},
		{"manual tiny output", 200, 100, 90, 8, 20000, 1, 8},
	} {
		t.Run(tc.name, func(t *testing.T) {
			b := &tokenBudget{limit: tc.limit, spent: tc.spent}
			got, reserved, ok := b.reserveBounded(tc.estimate, tc.cap, tc.room, tc.pending)
			if tc.want < 0 {
				if ok || reserved != 0 || b.spent != tc.spent {
					t.Fatal("unaffordable call was admitted")
				}
				return
			}
			wantReserved := 0
			if tc.limit > 0 {
				wantReserved = tc.estimate + tc.want
			}
			if !ok || got != tc.want || reserved != wantReserved || b.spent != tc.spent+wantReserved {
				t.Fatalf("output=%d reserved=%d spent=%d ok=%t", got, reserved, b.spent, ok)
			}
		})
	}
}

func TestCannotAcceptAnExpiredBatchApproval(t *testing.T) {
	ar := newActiveRun(func() {})
	now := time.Now()
	p := &pendingApproval{callID: "abc", toolName: delegationPrefix + "peer", expiresAt: now, ch: make(chan approvalResolution, 1)}
	ar.setPending(p)
	if err := ar.resolvePending("abc", now, approvalResolution{choice: "allow_once"}); err == nil || len(p.ch) > 0 {
		t.Fatal("accepted expired permission")
	}
}

func TestHostRejectsUndeclaredCrossModelData(t *testing.T) {
	p := workPlan{WorkOptions: WorkOptions{Mode: "compare", Targets: make([]WorkTarget, 2)}}
	a := workJob{Step: 1, Target: 0, Kind: "compare", Instructions: "compare"}
	b := workJob{Step: 2, Target: 1, Kind: "compare", Instructions: "compare"}
	if !p.validate([][]workJob{{a, b}}) || p.validate([][]workJob{{a, a}}) {
		t.Fatal("invalid recipient validation")
	}
	b.Needs = []int{1}
	if p.validate([][]workJob{{a}, {b}}) {
		t.Fatal("worker added unreviewed data transfer")
	}
	p.Mode = "synthesize"
	b.Needs = nil
	join := workJob{Step: 3, Target: 0, Kind: "synthesis", Instructions: "join", Needs: []int{1, 2}, MinResults: 1}
	if !p.validate([][]workJob{{a, b}, {join}}) || p.validate([][]workJob{{a, b, join}}) {
		t.Fatal("invalid fan-in")
	}
	for _, minResults := range []int{-1, 0, 3} {
		invalid := join
		invalid.MinResults = minResults
		if p.validate([][]workJob{{a, b}, {invalid}}) {
			t.Fatal("accepted invalid result threshold", minResults)
		}
	}
	partial := map[int]workAnswer{1: {text: "ok"}}
	if p.input(join, partial) == "" || p.input(join, nil) != "" {
		t.Fatal("synthesis did not respect result threshold")
	}
	join.Target = 1
	if p.validate([][]workJob{{a, b}, {join}}) {
		t.Fatal("synthesis sent to secondary")
	}
}

func TestPlanJoinsRequireAllResultsAndPrimaryModel(t *testing.T) {
	p := workPlan{WorkOptions: WorkOptions{Mode: "plan", Targets: []WorkTarget{{ModelID: "primary"}, {ModelID: "secondary"}}},
		plan: storage.TaskPlan{Steps: []storage.PlanStep{{ID: "A"}, {ID: "B"}, {ID: "C", DependsOn: []int{1, 2}}}}}
	a := workJob{Kind: "plan_step", Step: 1, Instructions: "a"}
	b := workJob{Kind: "plan_step", Step: 2, Instructions: "b"}
	c := workJob{Kind: "plan_step", Step: 3, Instructions: "join", Needs: []int{1, 2}, MinResults: 2}
	check := func(job workJob) bool { return p.validate([][]workJob{{a, b}, {job}}) }
	if !check(c) {
		t.Fatal("valid plan rejected")
	}
	c.MinResults = 1
	if check(c) {
		t.Fatal("relaxed threshold")
	}
	c.MinResults = 2
	c.Target = 1
	if check(c) {
		t.Fatal("changed join recipient")
	}
}
