package agent

import (
	"context"
	"sync"
	"time"

	"kipivo.local/desktop/internal/apperr"
	"kipivo.local/desktop/internal/permissions"
	"kipivo.local/desktop/internal/storage"
	"kipivo.local/desktop/internal/tools"
)

type approvalResolution struct {
	choice       permissions.ApprovalChoice
	capabilities []tools.Capability
}

type pendingApproval struct {
	approvalID     string
	callID         string
	toolName       string
	capability     tools.Capability
	argumentDigest string
	expiresAt      time.Time
	ch             chan approvalResolution
}

type activeRun struct {
	cancel  context.CancelFunc
	mu      sync.Mutex
	subs    map[chan storage.RunEvent]struct{}
	pending *pendingApproval
	closed  bool
}

func newActiveRun(cancel context.CancelFunc) *activeRun {
	return &activeRun{
		cancel: cancel,
		subs:   make(map[chan storage.RunEvent]struct{}),
	}
}

func (a *activeRun) setPending(p *pendingApproval) {
	a.mu.Lock()
	a.pending = p
	a.mu.Unlock()
}

func (a *activeRun) clearPending(callID string) {
	a.mu.Lock()
	if a.pending != nil && a.pending.callID == callID {
		a.pending = nil
	}
	a.mu.Unlock()
}

func (a *activeRun) resolvePending(callID string, res approvalResolution) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.closed || a.pending == nil || a.pending.callID != callID {
		return apperr.New(apperr.CodeStaleApproval, "permissions.no_pending_approval")
	}
	select {
	case a.pending.ch <- res:
		a.pending = nil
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
