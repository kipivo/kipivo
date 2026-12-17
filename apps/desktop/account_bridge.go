package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"

	"kipivo.local/kipivo/internal/account"
	"kipivo.local/kipivo/internal/apperr"
)

// Account serializes credential changes and replay so a pending write cannot
// pick up a different user's cookie between the session check and dispatch.
type Account struct {
	mu          sync.Mutex
	window      windowSession
	emailBusy   atomic.Bool
	gate        sync.RWMutex
	host        *workspaceHost
	stopped     bool
	loginRetry  loginRetry
	client      *account.Client
	queue       *account.OfflineSyncQueue
	baseURL     string
	active      atomic.Pointer[string]
	social      *socialAttempt
	openBrowser func(string) error
	focusWindow func()
}

func preferenceOwner(baseURL, userID string) string {
	origin, err := account.ValidateBaseURL(baseURL)
	if err != nil || userID == "" {
		return ""
	}
	return fmt.Sprintf("%x", sha256.Sum256([]byte(origin+"\x00"+userID)))
}

// serviceURL is set by the desktop host. The page cannot nominate a different
// authentication service to grant itself workspace access.
func (a *Account) serviceURL() (string, error) {
	return account.ValidateBaseURL(a.baseURL)
}

func (a *Account) checkOrigin(raw string) error {
	want, err := a.serviceURL()
	if err != nil {
		return err
	}
	got, err := account.ValidateBaseURL(raw)
	if err != nil || got != want {
		return apperr.New(apperr.CodeInvalidCredentials, "account.untrusted_origin")
	}
	return nil
}

func (a *Account) owns(owner string) bool {
	active := a.active.Load()
	return active != nil && *active == owner
}

func (a *Account) Session(baseURL string) (*account.User, error) {
	ctx := a.windowContext()
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := a.checkOrigin(baseURL); err != nil {
		return nil, err
	}
	return a.restore(ctx, baseURL, "")
}

func (a *Account) restore(ctx context.Context, baseURL, expectedID string) (*account.User, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	user, err := a.client.Session(ctx, baseURL)
	if err != nil {
		// Cancelling an in-flight Keychain read on close isn't a storage failure.
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		var failure *apperr.Error
		if errors.As(err, &failure) && failure.Code == apperr.CodeStorageUnavailable {
			a.deactivate()
			log.Print("account credential storage unavailable, workspace locked")
		}
		return nil, err
	}
	if user == nil || user.ID == "" || (expectedID != "" && user.ID != expectedID) {
		a.deactivate()
		return nil, nil
	}
	owner := preferenceOwner(baseURL, user.ID)
	if active := a.active.Load(); active != nil && *active != owner {
		a.deactivate()
		return nil, nil
	}
	if err := a.activate(ctx, owner); err != nil {
		return nil, err
	}
	user.WorkspaceID = owner
	return user, nil
}

// Require the stored cookie to resolve to the same user before unlocking.
// Registration alone may not establish a session.
func (a *Account) finishLogin(ctx context.Context, baseURL string, user account.User, err error) (account.User, error) {
	if err != nil {
		return account.User{}, err
	}
	if user.ID != "" {
		verified, err := a.restore(ctx, baseURL, user.ID)
		if err != nil {
			return account.User{}, err
		}
		if verified != nil {
			return *verified, nil
		}
	}
	return account.User{}, apperr.New(apperr.CodeInvalidCredentials, "account.session_unconfirmed")
}

func (a *Account) SignIn(in account.SignInInput) (account.User, error) {
	ctx := a.windowContext()
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := a.checkOrigin(in.BaseURL); err != nil {
		return account.User{}, err
	}
	if err := ctx.Err(); err != nil {
		return account.User{}, err
	}
	a.deactivate()
	user, err := a.client.SignIn(ctx, in)
	return a.finishLogin(ctx, in.BaseURL, user, err)
}

func (a *Account) SignUp(in account.SignUpInput) (account.User, error) {
	ctx := a.windowContext()
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := a.checkOrigin(in.BaseURL); err != nil {
		return account.User{}, err
	}
	if err := ctx.Err(); err != nil {
		return account.User{}, err
	}
	a.deactivate()
	user, err := a.client.SignUp(ctx, in)
	return a.finishLogin(ctx, in.BaseURL, user, err)
}

func (a *Account) SignOut(baseURL string) (account.SignOutResult, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := a.checkOrigin(baseURL); err != nil {
		return account.SignOutResult{}, err
	}
	a.deactivate()
	return a.client.SignOut(context.Background(), baseURL)
}

type AccountStartup struct {
	BaseURL        string `json:"baseUrl"`
	CleanupPending bool   `json:"cleanupPending"`
}

// Startup checks the host-selected origin and its sign-out marker together.
// Keep network verification separate so offline recovery still has the origin.
func (a *Account) Startup() (AccountStartup, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	origin, err := a.serviceURL()
	if err != nil {
		return AccountStartup{}, err
	}
	pending, err := a.client.CleanupPending(origin)
	if err != nil {
		return AccountStartup{}, err
	}
	if pending {
		log.Print("account credential cleanup pending, session restore paused")
	}
	return AccountStartup{BaseURL: origin, CleanupPending: pending}, nil
}

func (a *Account) RetryCredentialCleanup(baseURL string) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := a.checkOrigin(baseURL); err != nil {
		return err
	}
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
	if err := a.checkOrigin(in.BaseURL); err != nil {
		return PreferenceResult{}, err
	}
	var out PreferenceResult
	ctx := context.Background()
	owner := preferenceOwner(in.BaseURL, in.AccountID)
	if !a.owns(owner) {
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
				a.deactivate()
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
			a.deactivate()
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
	if err := a.checkOrigin(baseURL); err != nil {
		return nil, err
	}
	if !a.owns(preferenceOwner(baseURL, owner)) {
		return nil, apperr.New(apperr.CodeInvalidCredentials, "account.session_changed")
	}
	return a.client.Sessions(context.Background(), baseURL, owner, revokeID)
}

func (a *Account) EmailCode(in account.EmailCodeInput) error {
	origin, err := a.serviceURL()
	if err != nil {
		return err
	}
	if !a.emailBusy.CompareAndSwap(false, true) {
		return apperr.New(apperr.CodeRateLimited, "account.code_rate_limit")
	}
	defer a.emailBusy.Store(false)
	return a.client.EmailCode(a.windowContext(), origin, in)
}

func (a *Account) UpdateProfile(owner, name string) (account.User, error) {
	ctx := a.windowContext()
	a.mu.Lock()
	defer a.mu.Unlock()
	origin, err := a.loginMethodOriginLocked(owner)
	if err != nil {
		return account.User{}, err
	}
	user, err := a.client.UpdateProfile(ctx, origin, owner, name)
	if err != nil {
		return account.User{}, err
	}
	user.WorkspaceID = preferenceOwner(origin, user.ID)
	return user, nil
}

func (a *Account) SetPassword(owner, newPassword string) error {
	ctx := a.windowContext()
	a.mu.Lock()
	defer a.mu.Unlock()
	origin, err := a.loginMethodOriginLocked(owner)
	if err != nil {
		return err
	}
	return a.client.SetPassword(ctx, origin, owner, newPassword)
}

func (a *Account) ChangePassword(owner, currentPassword, newPassword string, revokeOtherSessions bool) error {
	ctx := a.windowContext()
	a.mu.Lock()
	defer a.mu.Unlock()
	origin, err := a.loginMethodOriginLocked(owner)
	if err != nil {
		return err
	}
	return a.client.ChangePassword(ctx, origin, owner, currentPassword, newPassword, revokeOtherSessions)
}

func (a *Account) DeleteAccount(owner, confirmEmail, password string, wipeLocalWorkspace bool) error {
	ctx := a.windowContext()
	a.mu.Lock()
	defer a.mu.Unlock()
	origin, err := a.loginMethodOriginLocked(owner)
	if err != nil {
		return err
	}
	if err := a.client.DeleteAccount(ctx, origin, owner, confirmEmail, password); err != nil {
		return err
	}
	ownerHash := preferenceOwner(origin, owner)
	if wipeLocalWorkspace && a.host != nil && a.host.runtime != nil && a.host.owner == ownerHash {
		if recs, listErr := a.host.runtime.Store.Providers().List(context.Background()); listErr == nil && a.host.providers.creds != nil {
			for _, rec := range recs {
				_ = a.host.providers.creds.Delete(context.Background(), rec.CredentialRef)
			}
		}
	}
	a.deactivate()
	if wipeLocalWorkspace && a.host != nil && a.host.root != "" && ownerHash != "" {
		_ = os.RemoveAll(filepath.Join(a.host.root, "profiles", ownerHash))
	}
	return nil
}
