package main

import (
	"context"

	"kipivo.local/desktop/internal/account"
	"kipivo.local/desktop/internal/apperr"
)

// Account exposes Go-managed Better Auth sign-in, sign-up, session, and sign-out
// over the MyGo bridge so session cookies remain in Go and the OS credential store.
type Account struct {
	client *account.Client
}

func (a *Account) ready() (*account.Client, error) {
	if a == nil || a.client == nil {
		return nil, apperr.New(apperr.CodeStorageUnavailable, "account.not_initialized")
	}
	return a.client, nil
}

// Session checks the active session against baseURL (defaults to local API) and
// returns the authenticated user or null when signed out.
func (a *Account) Session(baseURL string) (*account.User, error) {
	client, err := a.ready()
	if err != nil {
		return nil, err
	}
	return client.Session(context.Background(), baseURL)
}

// SignIn signs into the configured Kipivo API with email and password.
func (a *Account) SignIn(in account.SignInInput) (account.User, error) {
	client, err := a.ready()
	if err != nil {
		return account.User{}, err
	}
	return client.SignIn(context.Background(), in)
}

// SignUp creates an account on the configured Kipivo API with name, email, and password.
func (a *Account) SignUp(in account.SignUpInput) (account.User, error) {
	client, err := a.ready()
	if err != nil {
		return account.User{}, err
	}
	return client.SignUp(context.Background(), in)
}

// SignOut revokes the active session on the server and clears the local credential.
func (a *Account) SignOut(baseURL string) error {
	client, err := a.ready()
	if err != nil {
		return err
	}
	return client.SignOut(context.Background(), baseURL)
}

// GetSyncedPreferences reads the user's optional cloud-synced non-sensitive preferences.
func (a *Account) GetSyncedPreferences(baseURL string) (account.SyncedPreferences, error) {
	client, err := a.ready()
	if err != nil {
		return account.SyncedPreferences{}, err
	}
	return client.GetSyncedPreferences(context.Background(), baseURL)
}

// PutSyncedPreferences updates the user's cloud-synced theme preference with revision check.
func (a *Account) PutSyncedPreferences(in account.UpdateSyncedPreferencesInput) (account.SyncedPreferences, error) {
	client, err := a.ready()
	if err != nil {
		return account.SyncedPreferences{}, err
	}
	return client.PutSyncedPreferences(context.Background(), in)
}

// DeleteSyncedPreferences clears the user's cloud-synced preferences with revision check
// and returns the tombstone state.
func (a *Account) DeleteSyncedPreferences(in account.DeleteSyncedPreferencesInput) (account.SyncedPreferences, error) {
	client, err := a.ready()
	if err != nil {
		return account.SyncedPreferences{}, err
	}
	return client.DeleteSyncedPreferences(context.Background(), in)
}
