package piworker

import (
	"context"
	"sync"
	"time"
)

// Standby owns at most one unused process. Only a payload-free handshake
// is allowed before handoff. A process that handled a run is never returned.
type Standby struct {
	mu       sync.Mutex
	closed   bool
	starting context.CancelFunc
	idle     *Session
	expiry   *time.Timer
	wg       sync.WaitGroup
}

// Warm is best-effort. A run that arrives during startup never waits in line.
func (b *Standby) Warm() {
	b.warm(time.Minute)
}

func (b *Standby) warm(ttl time.Duration) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed || b.starting != nil || b.idle != nil {
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	b.starting = cancel
	b.wg.Go(func() {
		w, err := Open(ctx)
		if err == nil {
			closeWorker := w.cancel
			w.cancel = func() { cancel(); closeWorker() }
		}
		ready := err == nil && w.ready()
		b.mu.Lock()
		b.starting = nil
		if !ready || b.closed {
			b.mu.Unlock()
			cancel()
			if w != nil {
				w.Close()
			}
			return
		}
		b.idle = w
		b.expiry = time.AfterFunc(ttl, func() {
			b.mu.Lock()
			defer b.mu.Unlock()
			if b.idle == w {
				b.idle = nil
				b.expiry = nil
				w.Close()
			}
		})
		b.mu.Unlock()
	})
}

func (s *Session) ready() bool {
	var ready bool
	return s.Decide("ready", struct{}{}, &ready, nil) == nil && ready
}

func (b *Standby) Open(ctx context.Context) (*Session, error) {
	return b.open(ctx, false)
}

// OpenForAdvice can consume a prewarmed process. Replenish it while the
// provider is responding so the subsequent chat has its own clean worker.
// A cold, non-interactive workspace never starts a speculative process.
func (b *Standby) OpenForAdvice(ctx context.Context) (*Session, error) {
	return b.open(ctx, true)
}

func (b *Standby) open(ctx context.Context, replenish bool) (*Session, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	b.mu.Lock()
	if b.closed {
		b.mu.Unlock()
		return nil, context.Canceled
	}
	w := b.idle
	if w == nil {
		b.mu.Unlock()
		return Open(ctx)
	}
	b.expiry.Stop()
	b.expiry = nil
	b.idle = nil
	b.mu.Unlock()

	// Bind cancellation to this run before touching the pipe. Only a failed
	// readiness check can fall back to another worker, never a run exchange.
	cancel := w.cancel
	stop := context.AfterFunc(ctx, cancel)
	w.cancel = func() { stop(); cancel() }
	timeout := w.timeout
	w.timeout = 250 * time.Millisecond
	ready := w.ready()
	w.timeout = timeout
	if ready && ctx.Err() == nil {
		if replenish {
			b.Warm()
		}
		return w, nil
	}
	w.Close()
	return Open(ctx)
}

func (b *Standby) Close() {
	b.mu.Lock()
	b.closed = true
	if b.starting != nil {
		b.starting()
	}
	if b.idle != nil {
		b.expiry.Stop()
		b.expiry = nil
		b.idle.Close()
		b.idle = nil
	}
	b.mu.Unlock()
	b.wg.Wait()
}
