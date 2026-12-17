package agent

import (
	"context"
	"sync"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
)

// All three counters change under one mutex. Queued calls hold no slots,
// including when their provider is saturated but others can make progress.
type Limits struct {
	Global   int `json:"global"`
	Provider int `json:"provider"`
	Model    int `json:"model"`
}
type callPool struct {
	mu        sync.Mutex
	limits    Limits
	total     int
	providers map[string]int
	models    map[[2]string]int
	changed   chan struct{}
}

func newPool() *callPool {
	return &callPool{limits: Limits{8, 4, 4}, providers: map[string]int{}, models: map[[2]string]int{}, changed: make(chan struct{})}
}
func (m *Manager) SetLimits(l Limits) error {
	if l.Global < 1 || l.Global > 32 || l.Provider < 1 || l.Provider > l.Global || l.Model < 1 || l.Model > l.Provider {
		return apperr.New(apperr.CodeUnsupportedCapability, "model.invalid_limits")
	}
	p := m.pool
	p.mu.Lock()
	defer p.mu.Unlock()
	p.limits = l
	p.wake()
	return nil
}
func (m *Manager) Limits() Limits {
	m.pool.mu.Lock()
	defer m.pool.mu.Unlock()
	return m.pool.limits
}
func (p *callPool) wake() { close(p.changed); p.changed = make(chan struct{}) }
func (p *callPool) acquire(ctx context.Context, s provider.ModelSpec) (func(), error) {
	id := s.ProviderID
	key := [2]string{id, s.ModelID}
	for {
		p.mu.Lock()
		if err := ctx.Err(); err != nil {
			p.mu.Unlock()
			return nil, err
		}
		if p.total < p.limits.Global && p.providers[id] < p.limits.Provider && p.models[key] < p.limits.Model {
			p.total++
			p.providers[id]++
			p.models[key]++
			p.mu.Unlock()
			return func() {
				p.mu.Lock()
				p.total--
				p.providers[id]--
				p.models[key]--
				if p.providers[id] == 0 {
					delete(p.providers, id)
				}
				if p.models[key] == 0 {
					delete(p.models, key)
				}
				p.wake()
				p.mu.Unlock()
			}, nil
		}
		next := p.changed
		p.mu.Unlock()
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-next:
		}
	}
}

// Reserve the projected input and maximum output before any parallel sibling
// can spend the same tokens. Unknown or incomplete usage keeps its reservation.
type tokenBudget struct {
	mu           sync.Mutex
	limit, spent int
}

func (b *tokenBudget) reserve(n int) bool {
	if b == nil || b.limit == 0 {
		return true
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if n < 1 || n > b.limit-b.spent {
		return false
	}
	b.spent += n
	return true
}

// An automatic call without a budget sends no cap. With a budget, share the
// remaining balance across the outstanding shares of an ordered wave.
// Only actual calls reserve tokens. Explicit caps retain selection-order priority.
func (b *tokenBudget) reserveBounded(estimate, maxOutput, contextRoom, budgetShares int) (int, int, bool) {
	if b == nil || b.limit == 0 {
		return maxOutput, 0, true
	}
	if estimate < 0 || maxOutput < 0 || (maxOutput == 0 && contextRoom < 1) {
		return 0, 0, false
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	const minOutput = 64
	room := b.limit - b.spent - estimate
	if maxOutput == 0 {
		maxOutput = contextRoom
		if budgetShares > 1 {
			share := (b.limit-b.spent)/budgetShares - estimate
			room = min(room, max(minOutput, share))
		}
	}
	if room < min(maxOutput, minOutput) {
		return 0, 0, false
	}
	actualOutput := min(maxOutput, room)
	reserved := estimate + actualOutput
	b.spent += reserved
	return actualOutput, reserved, true
}
func (b *tokenBudget) refund(n int) {
	if b == nil || b.limit == 0 {
		return
	}
	b.mu.Lock()
	b.spent -= n
	b.mu.Unlock()
}
func (b *tokenBudget) settle(n int, u *provider.Usage) {
	if b == nil || b.limit == 0 || u == nil || u.Estimated || u.InputTokens == nil || u.OutputTokens == nil {
		return
	}
	in, out := *u.InputTokens, *u.OutputTokens
	if in < 0 || out < 0 || in > 1<<30 || out > 1<<30 {
		return
	}
	b.mu.Lock()
	b.spent += in + out - n
	b.mu.Unlock()
}
