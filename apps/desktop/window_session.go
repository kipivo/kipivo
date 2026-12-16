package main

import (
	"context"
	"errors"
	"log"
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
	if ctx.Err() != nil || a.stopped || a.active.Load() != nil || a.host == nil {
		return
	}
	if a.host.owner == "" {
		if a.loginRetry.remaining > 0 {
			a.loginRetry.remaining--
			if a.loginRetry.remaining == 0 {
				a.verifyLoginLocked(ctx)
			}
		}
		return
	}
	origin, err := a.ServiceURL()
	if err != nil {
		a.deactivate()
		return
	}
	session := a.client.Session
	if a.host.headless {
		session = a.client.CheckSession
	}
	user, err := session(ctx, origin)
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

// Count minute ticks under Account.mu. Only a failed login-item launch can
// arm this retry. A closed or signed-out workspace never starts one by itself.
type loginRetry struct {
	delay, remaining int
}

// activateAtLogin verifies a saved session during silent login-item startup
// and starts the profile's background scheduler only after server verification.
// Explicit credential refusal and missing sessions stop login attempts.
func (a *Account) activateAtLogin(ctx context.Context) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if ctx.Err() != nil || a.stopped || a.host == nil || a.host.owner != "" {
		return
	}
	a.verifyLoginLocked(ctx)
}

func (a *Account) verifyLoginLocked(ctx context.Context) {
	delay := a.loginRetry.delay
	a.loginRetry = loginRetry{}
	origin, err := a.ServiceURL()
	if err != nil {
		return
	}
	session := a.client.Session
	if a.host.headless {
		session = a.client.CheckSession
	}
	user, err := session(ctx, origin)
	if ctx.Err() != nil {
		return
	}
	if err != nil {
		if failure, ok := errors.AsType[*apperr.Error](err); ok &&
			(failure.Code == apperr.CodeProviderUnavailable || failure.DisplayKey == "account.keychain_not_ready") {
			delay = min(8, max(1, 2*delay))
			a.loginRetry = loginRetry{delay: delay, remaining: delay}
		}
		return
	}
	if user == nil || user.ID == "" {
		return
	}
	if err := a.activateBackground(ctx, preferenceOwner(origin, user.ID)); err != nil && ctx.Err() == nil {
		log.Print("background workspace unavailable")
	}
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
