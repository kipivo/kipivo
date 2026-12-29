package host

import (
	"context"
	"sync"
	"time"
)

// A shared lock represents one open desktop for this owner. The OS releases
// it on a crash. Only an exclusive, nonblocking probe under queue.lock can
// establish that the last window went away. Never trust a marker or a PID.
type taskWindow struct {
	store   taskStore
	owner   string
	release func()
}

func (d taskStore) windowPath(owner string) string {
	return d.path("window-" + fingerprint([]byte(owner)) + ".lock")
}

// Called under the host revision lock after resolving the account. Failure
// leaves ordinary tasks dormant without taking down foreground chat.
func (h *Host) connectTaskWindow() {
	if !h.auth.ready() || h.runtime.terminalProfile != "" || h.taskWindow != nil {
		return
	}
	d, err := h.runtime.taskStore()
	if err != nil {
		return
	}
	owner := h.auth.owner()
	var release func()
	var wake bool
	// The last desktop may have crashed between worker polls. Commit any
	// interruption before registering the first window of a new session.
	err = d.transaction(func(q *queue) (bool, error) {
		return !d.windowOpen(owner) && q.interruptWindowTasks(owner), nil
	}, func(q *queue) {
		release, _ = lockProfileFile(d.windowPath(owner), lockOptions{shared: true})
		wake = q.needsWorker()
	})
	if err != nil || release == nil {
		if release != nil {
			release()
		}
		return
	}
	h.taskWindow = &taskWindow{store: d, owner: owner, release: release}
	if ws := h.runtime.ws; ws != nil {
		go func(owner string) {
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			_ = ws.SetDesktopOwner(ctx, owner)
			_ = ws.WakeScheduler(ctx)
		}(owner)
	}
	d.signal()
	if wake {
		_, _ = h.runtime.ensureService(d, true)
	}
}

func (h *Host) disconnectTaskWindow() {
	window := h.taskWindow
	if window == nil {
		return
	}
	h.taskWindow = nil
	// Release under the queue lock so a quick reopen cannot revive old
	// work. Always release even when the queue itself is unreadable.
	release := sync.OnceFunc(window.release)
	_ = window.store.edit(func(q *queue) (bool, error) {
		release()
		return !window.store.windowOpen(window.owner) && q.interruptWindowTasks(window.owner), nil
	})
	release()
	window.store.signal()
	if ws := h.runtime.ws; ws != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		_ = ws.ClearDesktopOwner(ctx)
		cancel()
	}
}

// All probes run under queue.lock, so another exclusive probe cannot look
// like a window. An I/O failure never grants permission to start work.
func (d taskStore) windowOpen(owner string) bool {
	release, err := fileLock(d.windowPath(owner), false)
	if err == nil {
		release()
	}
	return err == errBusy
}

// Reuse a decision only within one atomic dispatch and claim. A suspended
// owner's earlier deadline cannot block work authorized for another owner.
type activeWindows map[string]bool

func (d taskStore) activeWindows(q *queue) activeWindows {
	open := make(activeWindows)
	check := func(owner string) {
		if _, seen := open[owner]; !seen {
			open[owner] = d.windowOpen(owner)
		}
	}
	for _, t := range q.Items {
		if t.Status == taskQueued && !t.RunAfterQuit {
			check(t.Owner)
		}
	}
	for _, r := range q.Routines {
		if !r.Paused && !r.RunAfterQuit {
			check(r.Owner)
		}
	}
	return open
}

func (d taskStore) mayContinue(t savedTask) bool {
	q, unlock, err := d.lockQueue()
	if err != nil {
		return false
	}
	defer unlock()
	return q.running(t) && (t.RunAfterQuit || d.windowOpen(t.Owner))
}
