package main

import (
	"context"
	"time"

	"kipivo.local/desktop/internal/account"
	"kipivo.local/desktop/internal/apperr"
)

type socialAttempt struct{ cancel context.CancelFunc }

// AuthCapabilities reads the configured service only, never a page-supplied URL.
func (a *Account) AuthCapabilities() (account.AuthCapabilities, error) {
	origin, err := a.ServiceURL()
	if err != nil {
		return account.AuthCapabilities{}, err
	}
	return a.client.Capabilities(context.Background(), origin)
}

func (a *Account) loginMethodOriginLocked(owner string) (string, error) {
	origin, err := a.ServiceURL()
	if err != nil {
		return "", err
	}
	if !a.owns(preferenceOwner(origin, owner)) || a.social != nil {
		return "", apperr.New(apperr.CodeInvalidCredentials, "account.session_changed")
	}
	return origin, nil
}

func (a *Account) LoginMethods(owner string) (account.LoginMethods, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	origin, err := a.loginMethodOriginLocked(owner)
	if err != nil {
		return account.LoginMethods{}, err
	}
	return a.client.Methods(context.Background(), origin, owner)
}

func (a *Account) UnlinkLoginMethod(owner, id string) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	origin, err := a.loginMethodOriginLocked(owner)
	if err != nil {
		return err
	}
	return a.client.UnlinkMethod(context.Background(), origin, owner, id)
}

func (a *Account) cancelSocialLocked() {
	if a.social != nil {
		a.social.cancel()
		a.social = nil
	}
}

func (a *Account) CancelSocialLogin() {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.cancelSocialLocked()
}

// SocialLogin uses an empty owner for sign-in. Linking requires the active
// account and uses its existing session without changing the workspace.
func (a *Account) SocialLogin(provider, owner string) (account.User, error) {
	origin, err := a.ServiceURL()
	if err != nil {
		return account.User{}, err
	}
	window := a.windowContext()
	link := owner != ""
	valid := func() bool {
		if a.stopped || window.Err() != nil {
			return false
		}
		if link {
			return a.owns(preferenceOwner(origin, owner))
		}
		return a.active.Load() == nil
	}
	a.mu.Lock()
	if a.social != nil || !valid() {
		a.mu.Unlock()
		return account.User{}, apperr.New(apperr.CodeInvalidCredentials, "account.oauth_busy")
	}
	ctx, cancel := context.WithTimeout(window, 5*time.Minute)
	defer cancel()
	flow, err := a.client.NewBrowserFlow(ctx, origin, provider, owner)
	if err != nil {
		a.mu.Unlock()
		return account.User{}, err
	}
	attempt := &socialAttempt{cancel: cancel}
	a.social = attempt
	a.mu.Unlock()

	// Waiting for the browser must never block sign-out, shutdown or cancellation.
	ticket, err := flow.Wait(ctx, a.client, a.openBrowser)
	if ctx.Err() == nil && a.focusWindow != nil {
		a.focusWindow()
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.social != attempt {
		return account.User{}, apperr.New(apperr.CodeInvalidCredentials, "account.oauth_cancelled")
	}
	a.social = nil
	if err != nil {
		return account.User{}, err
	}
	if !valid() || ctx.Err() != nil {
		return account.User{}, apperr.New(apperr.CodeInvalidCredentials, "account.oauth_expired")
	}
	user, err := flow.Exchange(ctx, a.client, ticket)
	if link || err != nil {
		return account.User{}, err
	}
	return a.finishLogin(window, origin, user, nil)
}
