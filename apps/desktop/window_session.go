package main

import (
	"context"
	"errors"
	"sync"
	"time"

	"kipivo.local/kipivo/internal/apperr"
)

// Window lifetime is independent of account HTTP requests. The AppKit close
// callback only takes this short lock, also used to publish a verified owner.
type windowSession struct {
	mu     sync.Mutex
	ctx    context.Context
	cancel context.CancelFunc
}

func (a *Account) windowContext() context.Context {
	w := &a.window
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.ctx == nil {
		w.ctx, w.cancel = context.WithCancel(context.Background())
	}
	return w.ctx
}

func (a *Account) openWindow() context.Context {
	w := &a.window
	w.mu.Lock()
	defer w.mu.Unlock()
	// A reopen can race the old window's close callback after winMu is released.
	a.active.Store(nil)
	if w.cancel != nil {
		w.cancel()
	}
	w.ctx, w.cancel = context.WithCancel(context.Background())
	return w.ctx
}

func (a *Account) lockWindow(window context.Context) {
	w := &a.window
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.ctx == window && w.cancel != nil {
		a.active.Store(nil)
		w.cancel()
	}
}

// Keep the scheduler running through temporary outages, but never reopen
// the UI or switch profiles on a background response.
func (a *Account) checkBackgroundSession(ctx context.Context) {
	if a.active.Load() != nil {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if ctx.Err() != nil || a.stopped || a.active.Load() != nil || a.host == nil || a.host.owner == "" {
		return
	}
	origin, err := a.ServiceURL()
	if err != nil {
		a.deactivate()
		return
	}
	user, err := a.client.Session(ctx, origin)
	if ctx.Err() != nil {
		return
	}
	if err != nil {
		var failure *apperr.Error
		if errors.As(err, &failure) && failure.Code == apperr.CodeStorageUnavailable {
			a.deactivate()
		}
		return
	}
	if user == nil || preferenceOwner(origin, user.ID) != a.host.owner {
		a.deactivate()
	}
}

// activateAtLogin verifies a saved session during silent login-item startup
// and starts the profile's background scheduler only after server verification.
// Any outage, Keychain refusal or missing session keeps the workspace locked.
func (a *Account) activateAtLogin(ctx context.Context) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if ctx.Err() != nil || a.stopped || a.host == nil || a.host.owner != "" {
		return
	}
	origin, err := a.ServiceURL()
	if err != nil {
		return
	}
	user, err := a.client.Session(ctx, origin)
	if ctx.Err() != nil || err != nil || user == nil {
		return
	}
	_ = a.activateBackground(ctx, preferenceOwner(origin, user.ID))
}

func (a *Account) watchBackgroundSession(ctx context.Context) {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			a.checkBackgroundSession(ctx)
		}
	}
}
