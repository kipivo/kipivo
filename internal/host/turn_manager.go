package host

import (
	"context"
	"sync"

	"kipivo/internal/agent"
)

// Only the current turn owns the session until it hands control back to the
// workspace. No dialog, worker call or wait for cleanup runs under mu.
type turnManager struct {
	mu        sync.Mutex
	active    *turn
	draining  int
	prompting bool
	engine    agent.Runtime[job]
}

func (m *turnManager) busy() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.active != nil || m.draining != 0
}

func (m *turnManager) begin(t *turn) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.active != nil || m.draining != 0 {
		return errBusy
	}
	// A denied prompt leaves the workspace revision unchanged. Each retry
	// still needs a distinct identity before the first approval can open.
	t.runID = randomID()
	m.active = t
	return nil
}

func (m *turnManager) stop(runID string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	t := m.active
	if t == nil || t.cancel == nil || runID == "" || t.runID != runID {
		return false
	}
	t.cancel()
	t.cancel = nil
	t.steer = nil
	return true
}

func (m *turnManager) setSteer(t *turn, fn func(context.Context, string) (bool, error)) {
	m.mu.Lock()
	if m.active == t && t.cancel != nil {
		t.steer = fn
	}
	m.mu.Unlock()
}

func (m *turnManager) steer(ctx context.Context, runID, text string) (bool, error) {
	m.mu.Lock()
	var fn func(context.Context, string) (bool, error)
	if m.active != nil && runID != "" && m.active.runID == runID {
		fn = m.active.steer
	}
	m.mu.Unlock()
	if fn == nil {
		return false, nil
	}
	return fn(ctx, text)
}

// Once sealed, the result is final. Stop cannot acknowledge a cancellation
// that the caller would subsequently see as successful completion.
func (m *turnManager) seal(t *turn) {
	m.mu.Lock()
	t.cancel = nil
	t.steer = nil
	m.mu.Unlock()
}

func (m *turnManager) finish(t *turn) {
	m.mu.Lock()
	m.active = nil
	close(t.done)
	m.mu.Unlock()
}

// Open and Close bar new reservations before canceling, then wait without
// the workspace lock so the active turn can finish its single commit.
func (m *turnManager) drain() func() {
	m.mu.Lock()
	m.draining++
	t := m.active
	if t != nil && t.cancel != nil {
		t.cancel()
	}
	m.mu.Unlock()
	if t != nil {
		<-t.done
	}
	return func() { m.mu.Lock(); m.draining--; m.mu.Unlock() }
}

func (m *turnManager) disconnect() {
	m.engine.Close()
}

// Native modal dialogs cannot always be dismissed programmatically. At most
// one can be outstanding. Cancel immediately and discard a late reply.
func (m *turnManager) confirm(ctx context.Context, ask func() bool) (bool, error) {
	m.mu.Lock()
	if m.prompting {
		m.mu.Unlock()
		return false, errBusy
	}
	m.prompting = true
	m.mu.Unlock()
	answer := make(chan bool, 1)
	go func() {
		ok := ctx.Err() == nil && ask()
		m.mu.Lock()
		m.prompting = false
		m.mu.Unlock()
		answer <- ok
	}()
	select {
	case <-ctx.Done():
		return false, errStopped
	case ok := <-answer:
		return ok, nil
	}
}

func (m *turnManager) authorize(ctx context.Context, t *turn, driver agentDriver) error {
	if ctx.Err() != nil {
		return errStopped
	}
	j := t.job
	if driver.validate == nil {
		return nil
	}
	if !driver.validate(j.program) {
		return driver.invalid
	}
	if t.approved {
		return nil
	}
	return m.approveProgram(ctx, t, driver)
}

func (m *turnManager) approveProgram(ctx context.Context, t *turn, driver agentDriver) error {
	j := t.job
	accepted, err := m.confirm(ctx, func() bool {
		return j.dialogs.Confirm(ctx, driver.prompt, j.locale, j.folder.path, j.program.path)
	})
	if err != nil {
		return err
	}
	if ctx.Err() != nil {
		return errStopped
	}
	if !accepted {
		return errAccess
	}
	if !j.folder.valid() || !driver.validate(j.program) {
		return errGone
	}
	t.approved = true
	return nil
}

// Reconnect only before a request. Never replay a partially executed turn.
func (m *turnManager) connect(ctx context.Context, t *turn, driver agentDriver) error {
	fresh, err := m.engine.Connect(ctx, t.job.source, t.job, driver.start)
	if fresh {
		t.prompt = withHistory(t.history, t.prompt)
	}
	return err
}

// Failed preparation never consumes the draft or appends a partial exchange.
func (m *turnManager) prepare(ctx context.Context, t *turn) error {
	driver := driverFor(t.job.source)
	err := m.authorize(ctx, t, driver)
	if err == nil {
		err = m.connect(ctx, t, driver)
	}
	if err == nil && ctx.Err() == nil {
		return nil
	}
	m.seal(t)
	if ctx.Err() != nil {
		m.disconnect()
		return errStopped
	}
	if err == errCLI {
		m.disconnect()
	}
	return err
}
