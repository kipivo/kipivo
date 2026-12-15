package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"sync"

	"kipivo.local/desktop/internal/account"
	"kipivo.local/desktop/internal/apperr"
)

// Account serializes credential changes and replay so a pending write cannot
// pick up a different user's cookie between the session check and dispatch.
type Account struct {
	mu     sync.Mutex
	client *account.Client
	queue  *account.OfflineSyncQueue
	active string
}

func preferenceOwner(baseURL, userID string) string {
	origin, err := account.ValidateBaseURL(baseURL)
	if err != nil || userID == "" {
		return ""
	}
	return fmt.Sprintf("%x", sha256.Sum256([]byte(origin+"\x00"+userID)))
}

func (a *Account) Session(baseURL string) (*account.User, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	user, err := a.client.Session(context.Background(), baseURL)
	if err == nil {
		a.active = ""
		if user != nil {
			a.active = preferenceOwner(baseURL, user.ID)
		}
	}
	return user, err
}

func (a *Account) SignIn(in account.SignInInput) (account.User, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	user, err := a.client.SignIn(context.Background(), in)
	if err == nil {
		a.active = preferenceOwner(in.BaseURL, user.ID)
	}
	return user, err
}

func (a *Account) SignUp(in account.SignUpInput) (account.User, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	user, err := a.client.SignUp(context.Background(), in)
	if err == nil {
		a.active = preferenceOwner(in.BaseURL, user.ID)
	}
	return user, err
}

func (a *Account) SignOut(baseURL string) (account.SignOutResult, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.active = ""
	return a.client.SignOut(context.Background(), baseURL)
}

func (a *Account) CleanupPending(baseURL string) (bool, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.client.CleanupPending(baseURL)
}
func (a *Account) RetryCredentialCleanup(baseURL string) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.client.RetryCleanup(context.Background(), baseURL)
}

// PreferenceCommand carries the account the view expects. Go verifies ownership independently.
type PreferenceCommand struct {
	BaseURL          string `json:"baseUrl"`
	AccountID        string `json:"accountId"`
	Action           string `json:"action"`
	ExpectedRevision int    `json:"expectedRevision"`
	Theme            string `json:"theme,omitempty"`
	OperationID      string `json:"operationId,omitempty"`
}

type PreferenceResult struct {
	Confirmed *account.SyncedPreferences `json:"confirmed,omitempty"`
	Pending   *account.QueuedSyncOp      `json:"pending,omitempty"`
	Offline   bool                       `json:"offline"`
	Conflict  bool                       `json:"conflict"`
	SignedOut bool                       `json:"signedOut"`
}

// SyncPreferences persists mutations before dispatch. A refresh also retries
// the signed-in profile's pending operation after a restart or reconnection.
func (a *Account) SyncPreferences(in PreferenceCommand) (PreferenceResult, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	var out PreferenceResult
	ctx := context.Background()
	owner := preferenceOwner(in.BaseURL, in.AccountID)
	if owner == "" || a.active != owner {
		return PreferenceResult{SignedOut: true}, nil
	}
	if a.queue == nil {
		return out, apperr.New(apperr.CodeStorageUnavailable, "sync.queue_unavailable")
	}
	stale := apperr.New(apperr.CodeStaleSelection, "sync.refresh_required")
	storageErr := apperr.New(apperr.CodeStorageUnavailable, "sync.queue_write_failed")
	if in.ExpectedRevision < 0 {
		return out, stale
	}
	pending := a.queue.Pending(owner)
	switch in.Action {
	case "put", "delete":
		if len(pending) > 0 {
			return out, stale
		}
		if in.Action == "put" {
			if in.Theme != "light" && in.Theme != "dark" && in.Theme != "system" {
				return out, apperr.New(apperr.CodeUnsupportedCapability, "sync.invalid_theme")
			}
			if _, err := a.queue.EnqueuePut(owner, in.Theme, in.ExpectedRevision); err != nil {
				return out, storageErr
			}
		} else {
			if in.ExpectedRevision == 0 {
				return out, stale
			}
			if _, err := a.queue.EnqueueDelete(owner, in.ExpectedRevision); err != nil {
				return out, storageErr
			}
		}
	case "server", "local":
		if len(pending) != 1 || pending[0].OperationID != in.OperationID {
			return out, stale
		}
		if in.Action == "server" {
			if err := a.queue.ResolveConflictKeepServer(owner, in.OperationID); err != nil {
				return out, storageErr
			}
		}
	case "refresh":
	default:
		return out, apperr.New(apperr.CodeUnsupportedCapability, "sync.invalid_action")
	}
	pending = a.queue.Pending(owner)
	if len(pending) > 0 {
		out.Pending = &pending[0]
	}
	onError := func(err error) (PreferenceResult, error) {
		var e *apperr.Error
		if errors.As(err, &e) {
			switch e.Code {
			case apperr.CodeInvalidCredentials:
				a.active = ""
				return PreferenceResult{SignedOut: true}, nil
			case apperr.CodeProviderUnavailable, apperr.CodeProviderTimeout:
				out.Offline = true
				return out, nil
			}
			return out, e
		}
		return out, storageErr
	}
	if len(pending) > 0 {
		user, err := a.client.Session(ctx, in.BaseURL)
		if err != nil {
			return onError(err)
		}
		if user == nil || user.ID != in.AccountID {
			a.active = ""
			return PreferenceResult{SignedOut: true}, nil
		}
		var result account.FlushResult
		if in.Action == "local" {
			result, err = a.queue.ResolveConflictApplyLocal(ctx, a.client, in.BaseURL, owner, in.OperationID, in.ExpectedRevision)
		} else {
			result, err = a.queue.Flush(ctx, a.client, in.BaseURL, owner)
		}
		if err != nil {
			return onError(err)
		}
		out.Confirmed = &result.Confirmed
		out.Conflict = result.Conflict != nil
		if !out.Conflict {
			out.Pending = nil
		}
		return out, nil
	}
	pref, err := a.client.GetSyncedPreferences(ctx, in.BaseURL)
	if err != nil {
		return onError(err)
	}
	out.Confirmed = &pref
	return out, nil
}

// LoginSessions re-resolves the target against the current owner's live session list.
func (a *Account) LoginSessions(baseURL, owner, revokeID string) ([]account.LoginSession, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.active == "" || a.active != preferenceOwner(baseURL, owner) {
		return nil, apperr.New(apperr.CodeInvalidCredentials, "account.session_changed")
	}
	return a.client.Sessions(context.Background(), baseURL, owner, revokeID)
}
