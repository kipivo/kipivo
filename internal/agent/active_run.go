package agent

import (
	"context"
	"sync"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/tools"
)

type approvalResolution struct {
	choice       permissions.ApprovalChoice
	capabilities []tools.Capability
}

type pendingApproval struct {
	task           string
	approvalID     string
	callID         string
	toolName       string
	capability     tools.Capability
	argumentDigest string
	expiresAt      time.Time
	ch             chan approvalResolution
	signal         chan<- string
}

type activeRun struct {
	work                                     *workPlan
	branches                                 map[string]context.CancelFunc
	skillName, skillVersion, skillActivation string
	team                                     *teamPath
	cancel                                   context.CancelFunc
	mu                                       sync.Mutex
	subs                                     map[chan storage.RunEvent]struct{}
	pending                                  map[string]*pendingApproval
	closed                                   bool
	cancelRequested                          bool
	settling                                 chan struct{}
}

func newActiveRun(cancel context.CancelFunc) *activeRun {
	return &activeRun{
		cancel: cancel,
		subs:   make(map[chan storage.RunEvent]struct{}),
	}
}

// A cancel that wins before the final transaction owns the outcome. Later
// callers wait for that transaction and return the durable status instead.
func (a *activeRun) requestCancel() <-chan struct{} {
	a.mu.Lock()
	settling := a.settling
	if settling == nil {
		a.cancelRequested = true
	}
	a.mu.Unlock()
	if settling == nil {
		a.cancel()
	}
	return settling
}

func (a *activeRun) setPending(p *pendingApproval) {
	a.mu.Lock()
	if a.pending == nil {
		a.pending = make(map[string]*pendingApproval)
	}
	a.pending[p.callID] = p
	a.mu.Unlock()
}

func (a *activeRun) clearPending(callID string) {
	a.mu.Lock()
	delete(a.pending, callID)
	a.mu.Unlock()
}

func (a *activeRun) resolvePending(callID string, now time.Time, res approvalResolution) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	p := a.pending[callID]
	if p != nil && isDelegation(p.toolName) && res.choice != permissions.ChoiceAllowOnce && res.choice != permissions.ChoiceDeny {
		return unavailable()
	}
	if a.closed || a.cancelRequested || a.settling != nil || p == nil || !p.expiresAt.IsZero() && !now.Before(p.expiresAt) {
		return apperr.New(apperr.CodeStaleApproval, "permissions.no_pending_approval")
	}
	select {
	case p.ch <- res:
		delete(a.pending, callID)
		if p.signal != nil {
			p.signal <- callID
		}
		return nil
	default:
		return apperr.New(apperr.CodeStaleApproval, "permissions.approval_already_resolved")
	}
}

func (a *activeRun) addSub(ch chan storage.RunEvent) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.closed {
		return false
	}
	a.subs[ch] = struct{}{}
	return true
}

func (a *activeRun) removeSub(ch chan storage.RunEvent) {
	a.mu.Lock()
	defer a.mu.Unlock()
	delete(a.subs, ch)
}

func (a *activeRun) broadcast(ev storage.RunEvent) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for ch := range a.subs {
		select {
		case ch <- ev:
		default:
			// Slow subscribers fall back to snapshot/replay rather than blocking the run.
		}
	}
}

func (a *activeRun) finish() {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.closed {
		return
	}
	a.closed = true
	for ch := range a.subs {
		close(ch)
		delete(a.subs, ch)
	}
}
