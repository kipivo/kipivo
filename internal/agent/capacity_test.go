package agent

import (
	"context"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/provider"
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
	out, reserved, ok := b.reserveBounded(50, 16384, 64)
	if !ok || out != 3950 || reserved != 4000 {
		t.Fatalf("expected clamped output 3950/4000, got out=%d reserved=%d ok=%v", out, reserved, ok)
	}
	if _, _, ok := b.reserveBounded(10, 1024, 64); ok {
		t.Fatal("expected exhausted budget to reject second call")
	}
	in, usedOut := 50, 150
	b.settle(reserved, &provider.Usage{InputTokens: &in, OutputTokens: &usedOut})
	out2, reserved2, ok := b.reserveBounded(3750, 1024, 64)
	if ok || out2 != 0 || reserved2 != 0 {
		t.Fatalf("expected headroom below minOutput (50 < 64) to reject, got out=%d reserved=%d ok=%v", out2, reserved2, ok)
	}
	out3, reserved3, ok := b.reserveBounded(3700, 1024, 64)
	if !ok || out3 != 100 || reserved3 != 3800 {
		t.Fatalf("expected clamped output 100/3800, got out=%d reserved=%d ok=%v", out3, reserved3, ok)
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
	join := workJob{Step: 3, Target: 0, Kind: "synthesis", Instructions: "join", Needs: []int{1, 2}}
	if !p.validate([][]workJob{{a, b}, {join}}) || p.validate([][]workJob{{a, b, join}}) {
		t.Fatal("invalid fan-in")
	}
	join.Target = 1
	if p.validate([][]workJob{{a, b}, {join}}) {
		t.Fatal("synthesis sent to secondary")
	}
}
