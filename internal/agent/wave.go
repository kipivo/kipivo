package agent

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/tools"
)

// The run owner alone commits events and assembles follow-ups. Children
// never write to a sibling's result, sequence number or Pi pipe.
func runWave[T any](parent context.Context, ar *activeRun, ids []string, prepare func([]context.Context) error, execute func(context.Context, int) T, commit func(int, T, bool) error) error {
	type result struct {
		index     int
		value     T
		cancelled bool
	}
	ctx, stop := context.WithCancel(parent)
	defer stop()
	// A notification may synchronously cancel any branch. Publish the entire
	// wave before notifying observers and before starting a single child.
	children := make([]context.Context, len(ids))
	branches := make(map[string]context.CancelFunc, len(ids))
	for i, id := range ids {
		children[i], branches[id] = context.WithCancel(ctx)
	}
	ar.mu.Lock()
	ar.branches = branches
	ar.mu.Unlock()
	defer func() {
		ar.mu.Lock()
		ar.branches = nil
		ar.mu.Unlock()
	}()
	if prepare != nil {
		if err := prepare(children); err != nil {
			return err
		}
	}
	done := make(chan result, len(ids))
	for i, id := range ids {
		go func() {
			v := execute(children[i], i)
			// Cancellation and completion compete for the same entry. Once a
			// cancellation was accepted, a late success cannot overwrite it.
			ar.mu.Lock()
			cancel := ar.branches[id]
			delete(ar.branches, id)
			ar.mu.Unlock()
			if cancel != nil {
				cancel()
			}
			done <- result{i, v, cancel == nil || ctx.Err() != nil}
		}()
	}
	var first error
	for range ids {
		r := <-done
		if first == nil {
			if first = commit(r.index, r.value, r.cancelled); first != nil {
				stop()
			}
		}
	}
	if parent.Err() != nil {
		return apperr.New(apperr.CodeRunCancelled, "run.cancelled")
	}
	return first
}

func (m *Manager) CancelBranch(runID, callID string) error {
	m.mu.Lock()
	ar := m.active[runID]
	m.mu.Unlock()
	if ar != nil {
		ar.mu.Lock()
		cancel := ar.branches[callID]
		delete(ar.branches, callID)
		ar.mu.Unlock()
		if cancel != nil {
			cancel()
			return nil
		}
	}
	return apperr.New(apperr.CodeStaleSelection, "run.branch_finished")
}

type teamOutcome string

const (
	teamAllowed teamOutcome = "allowed"
	teamDenied  teamOutcome = "denied"
	teamExpired teamOutcome = "expired"
)

// Present all destinations together, but bind one decision to each exact
// task. Decisions are processed in any arrival order so denying or approving a
// later card updates immediately without blocking behind earlier cards.
func (m *Manager) reviewTeam(ctx context.Context, ar *activeRun, state *runExecutionState, calls []tools.ValidatedCall) (map[string]teamOutcome, error) {
	outcomes := map[string]teamOutcome{}
	if len(calls) == 0 {
		return outcomes, nil
	}
	bg := context.Background()
	id := ar.team.run.ID
	if err := m.store.Runs().UpdateStatus(bg, id, state.currentStatus, storage.RunStatusWaitingApproval, nil); err != nil {
		return nil, err
	}
	state.currentStatus = storage.RunStatusWaitingApproval
	timeout := m.getApprovalTimeout()
	expires := m.currentTime().Add(timeout)
	deadline, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	signal := make(chan string, len(calls))
	pending := make([]*pendingApproval, len(calls))
	byID := make(map[string]int, len(calls))
	for i, c := range calls {
		var in taskInput
		if !isDelegation(c.ToolName) || json.Unmarshal(c.CanonicalJSON, &in) != nil || in.Task == "" {
			return nil, unavailable()
		}
		p := &pendingApproval{approvalID: "appr_" + uuid.NewString(), callID: c.CallID, toolName: c.ToolName, task: in.Task, expiresAt: expires, ch: make(chan approvalResolution, 1), signal: signal}
		pending[i] = p
		byID[c.CallID] = i
		ar.setPending(p)
		defer ar.clearPending(c.CallID)
		if err := m.appendRunEvent(bg, ar, id, &state.seq, storage.EventApprovalRequired, validatedToolPayload(c.CallID, c, map[string]any{"approvalId": p.approvalID, "expiresAt": expires.Format(time.RFC3339), "suggestedCapabilities": []tools.Capability{c.Capability}})); err != nil {
			return nil, err
		}
	}
	recordDecision := func(c tools.ValidatedCall, p *pendingApproval, res approvalResolution) error {
		if res.choice == permissions.ChoiceAllowOnce {
			outcomes[c.CallID] = teamAllowed
			return nil
		}
		status, code := teamDenied, apperr.CodeToolDenied
		if res.choice != permissions.ChoiceDeny {
			status, code = teamExpired, apperr.CodeApprovalExpired
		}
		outcomes[c.CallID] = status
		return m.appendRunEvent(bg, ar, id, &state.seq, storage.EventToolFinished, validatedToolPayload(c.CallID, c, map[string]any{"approvalId": p.approvalID, "status": string(status), "errorCode": code}))
	}
	remaining := len(calls)
	for remaining > 0 {
		select {
		case callID := <-signal:
			idx, ok := byID[callID]
			if !ok || outcomes[callID] != "" {
				continue
			}
			res := <-pending[idx].ch
			remaining--
			if err := recordDecision(calls[idx], pending[idx], res); err != nil {
				return nil, err
			}
		case <-deadline.Done():
			if ctx.Err() != nil {
				return nil, apperr.New(apperr.CodeRunCancelled, "run.cancelled")
			}
			for i, c := range calls {
				if outcomes[c.CallID] != "" {
					continue
				}
				ar.clearPending(c.CallID)
				var res approvalResolution
				select {
				case res = <-pending[i].ch:
				default:
				}
				if err := recordDecision(c, pending[i], res); err != nil {
					return nil, err
				}
			}
			remaining = 0
		}
	}
	if err := m.store.Runs().UpdateStatus(bg, id, state.currentStatus, storage.RunStatusRunning, nil); err != nil {
		return nil, err
	}
	state.currentStatus = storage.RunStatusRunning
	return outcomes, nil
}
