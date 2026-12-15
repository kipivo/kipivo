package permissions

import (
	"context"
	"testing"

	"kipivo.local/desktop/internal/storage"
	"kipivo.local/desktop/internal/tools"
)

func TestSingleCallConsentDoesNotAuthorizeSecondIdenticalCall(t *testing.T) {
	ctx := context.Background()
	eval := NewEvaluator(NewMemoryGrantStore())

	// E14: Allow once for S1 consumes S1; S2 with identical arguments in same run must still ask.
	if err := eval.ResolveApproval(ctx, ResolveInput{
		CallID:         "S1",
		RunID:          "run_1",
		ConversationID: "conv_1",
		BotID:          "bot_default",
		Trigger:        storage.TriggerInteractive,
		Capabilities:   []tools.Capability{tools.CapWebSearch},
		ArgumentDigest: "digest_same",
		Choice:         ChoiceAllowOnce,
	}); err != nil {
		t.Fatalf("ResolveApproval failed: %v", err)
	}

	d1, err := eval.Evaluate(ctx, EvalRequest{
		CallID:         "S1",
		RunID:          "run_1",
		ConversationID: "conv_1",
		BotID:          "bot_default",
		Trigger:        storage.TriggerInteractive,
		Capability:     tools.CapWebSearch,
		ArgumentDigest: "digest_same",
	})
	if err != nil || d1.Outcome != DecisionAllow || d1.Scope != ScopeCall {
		t.Fatalf("expected S1 allowed once, got %+v (err=%v)", d1, err)
	}

	// Replaying S1 or proposing distinct S2 with identical arguments must prompt again.
	d1Replay, _ := eval.Evaluate(ctx, EvalRequest{
		CallID:         "S1",
		RunID:          "run_1",
		ConversationID: "conv_1",
		BotID:          "bot_default",
		Trigger:        storage.TriggerInteractive,
		Capability:     tools.CapWebSearch,
		ArgumentDigest: "digest_same",
	})
	if d1Replay.Outcome != DecisionAsk {
		t.Fatalf("expected consumed S1 to ask again, got %+v", d1Replay)
	}

	d2, _ := eval.Evaluate(ctx, EvalRequest{
		CallID:         "S2",
		RunID:          "run_1",
		ConversationID: "conv_1",
		BotID:          "bot_default",
		Trigger:        storage.TriggerInteractive,
		Capability:     tools.CapWebSearch,
		ArgumentDigest: "digest_same",
	})
	if d2.Outcome != DecisionAsk {
		t.Fatalf("expected S2 with identical arguments to prompt, got %+v", d2)
	}
}

func TestTurnScopeAndRevocationDuringRunAndTriggerIsolation(t *testing.T) {
	ctx := context.Background()
	eval := NewEvaluator(NewMemoryGrantStore())

	// E13: Allow search + fetch for run_1 only.
	if err := eval.ResolveApproval(ctx, ResolveInput{
		RunID:          "run_1",
		ConversationID: "conv_1",
		BotID:          "bot_default",
		Trigger:        storage.TriggerInteractive,
		Capabilities:   []tools.Capability{tools.CapWebSearch, tools.CapFetchContent},
		Choice:         ChoiceAllowRun,
	}); err != nil {
		t.Fatalf("ResolveApproval run failed: %v", err)
	}

	for _, cap := range []tools.Capability{tools.CapWebSearch, tools.CapFetchContent} {
		d, err := eval.Evaluate(ctx, EvalRequest{
			CallID:         "call_" + string(cap),
			RunID:          "run_1",
			ConversationID: "conv_1",
			BotID:          "bot_default",
			Trigger:        storage.TriggerInteractive,
			Capability:     cap,
		})
		if err != nil || d.Outcome != DecisionAllow || d.Scope != ScopeRun {
			t.Fatalf("expected %s allowed in run_1, got %+v (err=%v)", cap, d, err)
		}
	}

	// New turn (run_2) must ask again.
	dNextTurn, _ := eval.Evaluate(ctx, EvalRequest{
		CallID:         "call_next",
		RunID:          "run_2",
		ConversationID: "conv_1",
		BotID:          "bot_default",
		Trigger:        storage.TriggerInteractive,
		Capability:     tools.CapWebSearch,
	})
	if dNextTurn.Outcome != DecisionAsk {
		t.Fatalf("expected new turn run_2 to ask, got %+v", dNextTurn)
	}

	// E15: Save automatic interactive search for bot_default; page reads still ask.
	if err := eval.ResolveApproval(ctx, ResolveInput{
		BotID:        "bot_default",
		Trigger:      storage.TriggerInteractive,
		Capabilities: []tools.Capability{tools.CapWebSearch},
		Choice:       ChoiceAllowBot,
	}); err != nil {
		t.Fatalf("ResolveApproval bot failed: %v", err)
	}

	dBotSearch, _ := eval.Evaluate(ctx, EvalRequest{
		CallID:     "s1",
		RunID:      "run_3",
		BotID:      "bot_default",
		Trigger:    storage.TriggerInteractive,
		Capability: tools.CapWebSearch,
	})
	if dBotSearch.Outcome != DecisionAllow || dBotSearch.Scope != ScopeBot {
		t.Fatalf("expected bot grant to allow s1, got %+v", dBotSearch)
	}

	dBotFetch, _ := eval.Evaluate(ctx, EvalRequest{
		CallID:     "p1",
		RunID:      "run_3",
		BotID:      "bot_default",
		Trigger:    storage.TriggerInteractive,
		Capability: tools.CapFetchContent,
	})
	if dBotFetch.Outcome != DecisionAsk {
		t.Fatalf("expected page read to still ask when only search is enabled, got %+v", dBotFetch)
	}

	// Scheduled trigger must NEVER inherit interactive Bot grant -> DecisionBlocked.
	dSched, _ := eval.Evaluate(ctx, EvalRequest{
		CallID:     "sched_s1",
		RunID:      "run_sched",
		BotID:      "bot_default",
		Trigger:    storage.TriggerScheduled,
		Capability: tools.CapWebSearch,
	})
	if dSched.Outcome != DecisionBlocked {
		t.Fatalf("expected scheduled run without scheduled grant to be blocked, got %+v", dSched)
	}

	// Different Bot must NOT inherit bot_default's grant.
	dOtherBot, _ := eval.Evaluate(ctx, EvalRequest{
		CallID:     "other_s1",
		RunID:      "run_other",
		BotID:      "bot_other",
		Trigger:    storage.TriggerInteractive,
		Capability: tools.CapWebSearch,
	})
	if dOtherBot.Outcome != DecisionAsk {
		t.Fatalf("expected bot_other to ask, got %+v", dOtherBot)
	}

	// Revoke search mid-run -> S2 in the SAME run_3 must prompt again immediately.
	if err := eval.RevokeBotCapability(ctx, "bot_default", storage.TriggerInteractive, tools.CapWebSearch); err != nil {
		t.Fatalf("RevokeBotCapability failed: %v", err)
	}
	dAfterRevoke, _ := eval.Evaluate(ctx, EvalRequest{
		CallID:     "s2",
		RunID:      "run_3",
		BotID:      "bot_default",
		Trigger:    storage.TriggerInteractive,
		Capability: tools.CapWebSearch,
	})
	if dAfterRevoke.Outcome != DecisionAsk {
		t.Fatalf("expected s2 after mid-run revocation to ask, got %+v", dAfterRevoke)
	}
}
