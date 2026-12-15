package extensions_test

import (
	"context"
	"sync/atomic"
	"testing"

	"kipivo.local/desktop/internal/apperr"
	"kipivo.local/desktop/internal/extensions"
	"kipivo.local/desktop/internal/permissions"
	"kipivo.local/desktop/internal/storage"
	"kipivo.local/desktop/internal/tools"
)

func TestFixtureExtensionEnforcesFailClosedPermissionsAndCancellation(t *testing.T) {
	ctx := context.Background()
	eval := permissions.NewEvaluator(permissions.NewMemoryGrantStore())
	reg := extensions.NewRegistry()

	var dispatches atomic.Int64
	const capMCP tools.Capability = "mcp:fixture_echo"
	reg.Register(extensions.Extension{
		ID:         "ext_mcp_fixture",
		Kind:       extensions.KindMCP,
		Name:       "Fixture MCP Echo",
		Capability: capMCP,
		Enabled:    true, // Register must force disabled by default.
		Execute: func(ctx context.Context, input []byte) (string, error) {
			dispatches.Add(1)
			select {
			case <-ctx.Done():
				return "", apperr.New(apperr.CodeRunCancelled, "run.cancelled")
			default:
				return "echo:" + string(input), nil
			}
		},
	})

	baseReq := extensions.InvokeRequest{
		ExtensionID:    "ext_mcp_fixture",
		CallID:         "call_1",
		RunID:          "run_1",
		ConversationID: "conv_1",
		BotID:          "bot_default",
		Trigger:        storage.TriggerInteractive,
		ArgumentDigest: "digest_1",
		Input:          []byte("ping"),
	}

	// 1. Disabled by default -> fail closed with 0 dispatches.
	if _, _, err := reg.Invoke(ctx, eval, baseReq); err == nil || dispatches.Load() != 0 {
		t.Fatalf("expected disabled extension to fail closed with 0 dispatches, got err=%v dispatches=%d", err, dispatches.Load())
	}

	// 2. Enable extension -> interactive call without grant returns DecisionAsk, 0 dispatches.
	if err := reg.SetEnabled("ext_mcp_fixture", true); err != nil {
		t.Fatalf("enable extension: %v", err)
	}
	_, decAsk, err := reg.Invoke(ctx, eval, baseReq)
	if err == nil || decAsk.Outcome != permissions.DecisionAsk || dispatches.Load() != 0 {
		t.Fatalf("expected DecisionAsk with 0 dispatches, got dec=%+v err=%v dispatches=%d", decAsk, err, dispatches.Load())
	}

	// 3. Scheduled call without scheduled grant returns DecisionBlocked, 0 dispatches.
	schedReq := baseReq
	schedReq.Trigger = storage.TriggerScheduled
	_, decBlocked, err := reg.Invoke(ctx, eval, schedReq)
	if err == nil || decBlocked.Outcome != permissions.DecisionBlocked || dispatches.Load() != 0 {
		t.Fatalf("expected DecisionBlocked with 0 dispatches, got dec=%+v err=%v dispatches=%d", decBlocked, err, dispatches.Load())
	}

	// 4. Grant interactive call once -> executes once and returns output.
	if err := eval.ResolveApproval(ctx, permissions.ResolveInput{
		CallID:         "call_1",
		RunID:          "run_1",
		ConversationID: "conv_1",
		BotID:          "bot_default",
		Trigger:        storage.TriggerInteractive,
		Capabilities:   []tools.Capability{capMCP},
		ArgumentDigest: "digest_1",
		Choice:         permissions.ChoiceAllowOnce,
	}); err != nil {
		t.Fatalf("approve once: %v", err)
	}
	out, decAllow, err := reg.Invoke(ctx, eval, baseReq)
	if err != nil || decAllow.Outcome != permissions.DecisionAllow || out != "echo:ping" || dispatches.Load() != 1 {
		t.Fatalf("expected allowed execution echo:ping, got out=%q dec=%+v err=%v dispatches=%d", out, decAllow, err, dispatches.Load())
	}

	// 5. Cancelled context stops immediately with 0 additional dispatches.
	cancelCtx, cancel := context.WithCancel(ctx)
	cancel()
	_, _, cancelErr := reg.Invoke(cancelCtx, eval, baseReq)
	if cancelErr == nil || dispatches.Load() != 1 {
		t.Fatalf("expected cancelled error with no extra dispatch, got err=%v dispatches=%d", cancelErr, dispatches.Load())
	}
}
