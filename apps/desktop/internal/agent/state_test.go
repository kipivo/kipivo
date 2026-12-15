package agent

import (
	"testing"

	"kipivo.local/desktop/internal/storage"
)

func TestCanTransition(t *testing.T) {
	allowed := [][2]storage.RunStatus{
		{storage.RunStatusQueued, storage.RunStatusRunning},
		{storage.RunStatusQueued, storage.RunStatusFailed},
		{storage.RunStatusQueued, storage.RunStatusCancelled},
		{storage.RunStatusQueued, storage.RunStatusInterrupted},
		{storage.RunStatusRunning, storage.RunStatusWaitingApproval},
		{storage.RunStatusRunning, storage.RunStatusBlocked},
		{storage.RunStatusRunning, storage.RunStatusCompleted},
		{storage.RunStatusRunning, storage.RunStatusFailed},
		{storage.RunStatusRunning, storage.RunStatusCancelled},
		{storage.RunStatusRunning, storage.RunStatusInterrupted},
		{storage.RunStatusWaitingApproval, storage.RunStatusRunning},
		{storage.RunStatusWaitingApproval, storage.RunStatusFailed},
		{storage.RunStatusWaitingApproval, storage.RunStatusCancelled},
		{storage.RunStatusWaitingApproval, storage.RunStatusInterrupted},
	}
	for _, pair := range allowed {
		if !CanTransition(pair[0], pair[1]) {
			t.Errorf("expected transition %s -> %s to be allowed", pair[0], pair[1])
		}
	}

	forbidden := [][2]storage.RunStatus{
		{storage.RunStatusQueued, storage.RunStatusCompleted},
		{storage.RunStatusQueued, storage.RunStatusWaitingApproval},
		{storage.RunStatusWaitingApproval, storage.RunStatusCompleted},
		{storage.RunStatusCompleted, storage.RunStatusFailed},
		{storage.RunStatusFailed, storage.RunStatusRunning},
		{storage.RunStatusCancelled, storage.RunStatusCompleted},
		{storage.RunStatusInterrupted, storage.RunStatusRunning},
		{storage.RunStatusBlocked, storage.RunStatusRunning},
	}
	for _, pair := range forbidden {
		if CanTransition(pair[0], pair[1]) {
			t.Errorf("expected transition %s -> %s to be forbidden", pair[0], pair[1])
		}
	}
}

func TestContextBudgetArithmetic(t *testing.T) {
	b := ContextBudget{
		ContextWindow:   12000,
		ReservedOutput:  2000,
		SafetyMargin:    500,
		RequiredContent: 2000,
	}
	if b.InputCapacity() != 9500 || b.HistoryBudget() != 7500 {
		t.Fatalf("unexpected budget: capacity=%d history=%d", b.InputCapacity(), b.HistoryBudget())
	}
}
