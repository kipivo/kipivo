package agent

import "kipivo.local/desktop/internal/storage"

// CanTransition reports whether moving a run from -> to is permitted by the
// run lifecycle state machine (see docs/runtime.md#state-transitions).
func CanTransition(from, to storage.RunStatus) bool {
	if from.IsTerminal() {
		return false
	}
	switch from {
	case storage.RunStatusQueued:
		switch to {
		case storage.RunStatusRunning,
			storage.RunStatusFailed,
			storage.RunStatusCancelled,
			storage.RunStatusInterrupted:
			return true
		}
	case storage.RunStatusRunning:
		switch to {
		case storage.RunStatusWaitingApproval,
			storage.RunStatusBlocked,
			storage.RunStatusCompleted,
			storage.RunStatusFailed,
			storage.RunStatusCancelled,
			storage.RunStatusInterrupted:
			return true
		}
	case storage.RunStatusWaitingApproval:
		switch to {
		case storage.RunStatusRunning,
			storage.RunStatusFailed,
			storage.RunStatusCancelled,
			storage.RunStatusInterrupted:
			return true
		}
	}
	return false
}
