package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/account"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

func windowTestAccount(t *testing.T, handler http.HandlerFunc) *Account {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	creds := provider.NewMemoryCredentialStore()
	if err := creds.Put(t.Context(), "account/session/"+server.URL, "session=fixture"); err != nil {
		t.Fatal(err)
	}
	a := testHost(t)
	a.client = account.NewClient(creds, server.Client())
	a.baseURL = server.URL
	a.openWindow()
	return a
}

func TestBackgroundRevocationClosesWorkspace(t *testing.T) {
	for _, response := range []string{"401", "null", "other"} {
		t.Run(response, func(t *testing.T) {
			var mode atomic.Int32
			a := windowTestAccount(t, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/api/auth/get-session" || r.Header.Get("Cookie") != "session=fixture" {
					t.Error("unexpected session request")
				}
				switch mode.Load() {
				case 0:
					fmt.Fprint(w, `{"user":{"id":"owner"}}`)
				case 1:
					w.WriteHeader(http.StatusServiceUnavailable)
				default:
					switch response {
					case "401":
						w.WriteHeader(http.StatusUnauthorized)
					case "null":
						fmt.Fprint(w, "null")
					default:
						fmt.Fprint(w, `{"user":{"id":"other"}}`)
					}
				}
			})
			if user, err := a.Session(a.baseURL); err != nil || user == nil {
				t.Fatal("unable to mount fixture", err)
			}
			dir := a.host.chat.dataDir
			a.lockWindow(a.windowContext())
			for _, state := range []int32{0, 1} {
				mode.Store(state)
				a.checkBackgroundSession(t.Context())
				if a.active.Load() != nil || a.host.schedules.service == nil {
					t.Fatal("a valid session or temporary outage changed the window lock or scheduler")
				}
			}
			mode.Store(2)
			a.checkBackgroundSession(t.Context())
			if a.host.schedules.service != nil || a.host.runtime != nil || a.host.owner != "" || a.active.Load() != nil {
				t.Fatal("revoked profile stayed mounted")
			}
			store, err := sqlite.Open(t.Context(), dir)
			if err != nil {
				t.Fatal("profile lock not released", err)
			}
			if err := store.Close(); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestWindowCloseDoesNotWaitForAccountAndOldRequestsCannotUnlock(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	a := windowTestAccount(t, func(w http.ResponseWriter, r *http.Request) {
		close(started)
		<-release
		fmt.Fprint(w, `{"user":{"id":"owner"}}`)
	})
	defer close(release)
	owner := preferenceOwner(a.baseURL, "owner")
	old := a.windowContext()
	if err := a.activate(old, owner); err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() { defer close(done); _, _ = a.Session(a.baseURL) }()
	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("session request did not start")
	}
	closed := make(chan struct{})
	go func() { a.lockWindow(old); close(closed) }()
	select {
	case <-closed:
	case <-time.After(time.Second):
		t.Fatal("window close waited for account HTTP")
	}
	a.openWindow()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("old request not cancelled")
	}
	if old.Err() == nil || a.windowContext().Err() != nil || a.active.Load() != nil {
		t.Fatal("window lock did not survive reopen")
	}
	if a.activate(old, owner) == nil || a.active.Load() != nil {
		t.Fatal("stale callback unlocked the new window")
	}
	current := a.windowContext()
	if err := a.activate(current, owner); err != nil {
		t.Fatal(err)
	}
	a.lockWindow(old)
	if current.Err() != nil || !a.owns(owner) {
		t.Fatal("late close locked a different window")
	}
}

func TestAccountOriginAndConcurrentCodeRequests(t *testing.T) {
	var calls atomic.Int32
	entered, release := make(chan struct{}), make(chan struct{})
	a := windowTestAccount(t, func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) == 1 {
			close(entered)
			<-release
		}
		fmt.Fprint(w, `{"success":true}`)
	})
	other := "https://other.invalid"
	if _, err := a.SyncPreferences(PreferenceCommand{BaseURL: other}); err == nil || err.Error() != "INVALID_CREDENTIALS: account.untrusted_origin" {
		t.Fatal("sync accepted untrusted origin")
	}
	if _, err := a.LoginSessions(other, "owner", ""); err == nil || err.Error() != "INVALID_CREDENTIALS: account.untrusted_origin" {
		t.Fatal("session list accepted untrusted origin")
	}
	input := account.EmailCodeInput{Email: "test@example.invalid", Action: "request-verification"}
	result := make(chan error, 1)
	go func() { result <- a.EmailCode(input) }()
	select {
	case <-entered:
	case <-time.After(3 * time.Second):
		close(release)
		t.Fatal("email request did not start")
	}
	err := a.EmailCode(input)
	close(release)
	if err == nil || err.Error() != "RATE_LIMITED: account.code_rate_limit" || <-result != nil || calls.Load() != 1 {
		t.Fatal("concurrent email request not rejected")
	}
	if err := a.EmailCode(input); err != nil || calls.Load() != 2 {
		t.Fatal("retry blocked after completion")
	}
}

func TestBackgroundSessionWatcherStops(t *testing.T) {
	ctx, stop := context.WithCancel(t.Context())
	done := make(chan struct{})
	a := &Account{}
	go func() { a.watchBackgroundSession(ctx); close(done) }()
	stop()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("watcher survived cancellation")
	}
}

func TestActivateAtLoginVerifiesSessionBeforeOpeningWorkspace(t *testing.T) {
	// 1. Invalid / unavailable session must keep workspace locked.
	aLocked := windowTestAccount(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	})
	aLocked.activateAtLogin(context.Background())
	if aLocked.workspaceSignedIn() || aLocked.active.Load() != nil {
		t.Fatal("expected workspace to remain locked when login-item verification fails")
	}

	// 2. Server-verified session opens background workspace while keeping UI page gate locked.
	aValid := windowTestAccount(t, func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"user":{"id":"owner","email":"owner@example.invalid"}}`)
	})
	aValid.activateAtLogin(context.Background())
	if !aValid.workspaceSignedIn() {
		t.Fatal("expected background workspace to open after server session verification")
	}
	if aValid.active.Load() != nil {
		t.Fatal("expected UI window gate to remain locked until a window opens")
	}
}

func TestLoginItemRetriesOutageWithoutUnlockingWindow(t *testing.T) {
	var calls atomic.Int32
	a := windowTestAccount(t, func(w http.ResponseWriter, _ *http.Request) {
		if calls.Add(1) <= 2 {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		fmt.Fprint(w, `{"user":{"id":"owner"}}`)
	})
	a.activateAtLogin(t.Context())
	a.checkBackgroundSession(t.Context())
	a.checkBackgroundSession(t.Context())
	if calls.Load() != 2 || a.workspaceSignedIn() {
		t.Fatal("retry did not back off")
	}
	a.checkBackgroundSession(t.Context())
	if calls.Load() != 3 || !a.workspaceSignedIn() || a.active.Load() != nil || a.host.schedules.service == nil {
		t.Fatal("verified retry must start scheduling with page locked")
	}
}

func TestLoginItemRetryStops(t *testing.T) {
	for _, reason := range []string{"signout", "revoked", "shutdown", "absent", "storage"} {
		t.Run(reason, func(t *testing.T) {
			var checks atomic.Int32
			a := windowTestAccount(t, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/api/auth/sign-out" {
					fmt.Fprint(w, `{"success":true}`)
					return
				}
				if checks.Add(1) == 1 {
					w.WriteHeader(http.StatusServiceUnavailable)
					return
				}
				w.WriteHeader(http.StatusUnauthorized)
			})
			ctx := t.Context()
			a.activateAtLogin(ctx)
			want := int32(1)
			switch reason {
			case "shutdown":
				a.shutdown()
			case "signout":
				if _, err := a.SignOut(a.baseURL); err != nil {
					t.Fatal(err)
				}
			case "revoked":
				want = 2
			case "absent":
				a.client = account.NewClient(provider.NewMemoryCredentialStore(), nil)
			case "storage":
				a.client = account.NewClient(unavailableLoginStore{provider.NewMemoryCredentialStore()}, nil)
			}
			for range 12 {
				a.checkBackgroundSession(ctx)
			}
			if checks.Load() != want || a.workspaceSignedIn() || a.loginRetry.remaining != 0 {
				t.Fatal("unexpected login retry after", reason)
			}
		})
	}
}

type unavailableLoginStore struct{ provider.CredentialStore }

func (unavailableLoginStore) Get(context.Context, string) (string, error) {
	return "", fmt.Errorf("credential storage unavailable")
}

type startingCredentialStore struct {
	provider.CredentialStore
	failure string
}

func (s *startingCredentialStore) Get(ctx context.Context, ref string) (string, error) {
	if s.failure != "" {
		return "", apperr.New(apperr.CodeStorageUnavailable, s.failure)
	}
	return s.CredentialStore.Get(ctx, ref)
}

func TestSilentLoginWaitsForCredentialService(t *testing.T) {
	for _, tc := range []struct {
		key     string
		recover bool
	}{
		{"provider.keychain_not_ready", true},
		{"provider.keychain_open_failed", false},
		{"provider.keychain_locked", false},
		{"provider.credential_reentry_required", false},
	} {
		t.Run(tc.key, func(t *testing.T) {
			var checks atomic.Int32
			a := windowTestAccount(t, func(w http.ResponseWriter, _ *http.Request) {
				checks.Add(1)
				fmt.Fprint(w, `{"user":{"id":"owner"}}`)
			})
			creds := &startingCredentialStore{provider.NewMemoryCredentialStore(), tc.key}
			if err := creds.Put(t.Context(), "account/session/"+a.baseURL, "session=fixture"); err != nil {
				t.Fatal(err)
			}
			a.client = account.NewClient(creds, nil)
			a.activateAtLogin(t.Context())
			if checks.Load() != 0 || a.workspaceSignedIn() {
				t.Fatal("verified or opened a profile without credentials")
			}
			creds.failure = ""
			a.checkBackgroundSession(t.Context())
			if a.workspaceSignedIn() != tc.recover || (checks.Load() == 1) != tc.recover || a.active.Load() != nil {
				t.Fatalf("unexpected retry state: checks=%d, workspace=%v", checks.Load(), a.workspaceSignedIn())
			}
		})
	}
}
