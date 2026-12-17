package agent

import (
	"context"
	"encoding/json"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/piworker"
	"kipivo.local/kipivo/internal/storage"
)

func openPolicy(ctx context.Context) (*piworker.Session, error) {
	w, err := piworker.Open(ctx)
	if err != nil {
		return nil, policyError(ctx, err)
	}
	return w, nil
}

// Workspace-owned advisory work can claim an unused process. Even if
// the next operation is for the same draft it gets another fresh session.
func (m *Manager) openAdvice(ctx context.Context) (*piworker.Session, error) {
	w, err := m.standby.OpenForAdvice(ctx)
	if err != nil {
		return nil, policyError(ctx, err)
	}
	return w, nil
}

func policyError(ctx context.Context, err error) error {
	if ctx.Err() != nil {
		return apperr.New(apperr.CodeRunCancelled, "run.cancelled")
	}
	return apperr.New(errorCodeOr(err, apperr.CodeProviderUnavailable), "pi.runtime_failed")
}

// The same typed projection is used for counting and materializing a choice.
// A probe never runs a model or grants a new capability.
func decide[T any](ctx context.Context, w *piworker.Session, op string, args any, result *T, count func(T) (int, error)) error {
	var measure piworker.Measure
	if count != nil {
		measure = func(raw json.RawMessage) (int, error) {
			var q T
			if json.Unmarshal(raw, &q) != nil {
				return 0, piworker.ErrProtocol
			}
			return count(q)
		}
	}
	if err := w.Decide(op, args, result, measure); err != nil {
		return policyError(ctx, err)
	}
	return nil
}

// Stable IDs, revision numbers and branch pointers are storage concerns.
func policyPlan(plan storage.TaskPlan) any {
	steps := make([]storage.PlanStep, len(plan.Steps))
	for i, s := range plan.Steps {
		s.ID = ""
		steps[i] = s
	}
	return map[string]any{"goal": plan.Goal, "steps": steps}
}

func overflow() error { return apperr.New(apperr.CodeContextOverflow, "context.overflow") }
