package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/account"
	"kipivo.local/kipivo/internal/provider"
)

func TestE2EAccountOfflineRestartConflictAndSwitch(t *testing.T) {
	var offline, other, loseReply atomic.Bool
	var writes atomic.Int32
	// All HTTP state below belongs to one synthetic account.
	state := account.SyncedPreferences{Theme: "light", Synced: true, Revision: 1}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if offline.Load() {
			w.WriteHeader(503)
			return
		}
		if r.URL.Path == "/api/auth/get-session" {
			id := "alice"
			if other.Load() {
				id = "bob"
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"user": map[string]string{"id": id}})
			return
		}
		if r.URL.Path != "/api/sync/preferences" {
			w.WriteHeader(404)
			return
		}
		if other.Load() {
			if r.Method != http.MethodGet {
				t.Error("unexpected write for other user")
			}
			_ = json.NewEncoder(w).Encode(account.SyncedPreferences{Theme: "system"})
			return
		}
		if r.Method != http.MethodGet {
			var in account.UpdateSyncedPreferencesInput
			if json.NewDecoder(r.Body).Decode(&in) != nil {
				w.WriteHeader(400)
				return
			}
			if in.ExpectedRevision != state.Revision {
				w.WriteHeader(409)
				return
			}
			writes.Add(1)
			state.Revision++
			state.Synced = r.Method == http.MethodPut
			state.Theme = in.Theme
			if !state.Synced {
				state.Theme = "system"
			}
			if loseReply.Swap(false) {
				w.WriteHeader(503)
				return
			}
		}
		_ = json.NewEncoder(w).Encode(state)
	}))
	defer srv.Close()
	dir := t.TempDir()
	creds := provider.NewMemoryCredentialStore()
	if err := creds.Put(context.Background(), "account/session/"+srv.URL, "session=synthetic"); err != nil {
		t.Fatal(err)
	}
	open := func() *Account {
		q, err := account.OpenOfflineSyncQueue(dir)
		if err != nil {
			t.Fatal(err)
		}
		a := &Account{client: account.NewClient(creds, srv.Client()), queue: q, baseURL: srv.URL}
		if user, err := a.Session(srv.URL); err != nil || user == nil {
			t.Fatalf("no session: %v", err)
		}
		return a
	}
	a := open()
	cmd := PreferenceCommand{BaseURL: srv.URL, AccountID: "alice", Action: "put", ExpectedRevision: 0, Theme: "dark"}
	apply := func() PreferenceResult {
		t.Helper()
		res, err := a.SyncPreferences(cmd)
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	offline.Store(true)
	first := apply()
	if !first.Offline || first.Pending == nil || writes.Load() != 0 {
		t.Fatal("offline update was not retained")
	}
	offline.Store(false)
	cmd.Action = "refresh"
	other.Store(true)
	if !apply().SignedOut {
		t.Fatal("replayed after session changed")
	}
	a = open()
	cmd.AccountID = "bob"
	if result := apply(); result.Pending != nil || result.Confirmed == nil || result.Confirmed.Synced {
		t.Fatal("other account inherited pending changes")
	}
	other.Store(false)
	a = open()
	cmd.AccountID = "alice"
	conflict := apply()
	if !conflict.Conflict || conflict.Pending == nil || conflict.Pending.OperationID != first.Pending.OperationID || conflict.Confirmed == nil || conflict.Confirmed.Theme != "light" {
		t.Fatal("conflict lost after restart")
	}
	cmd.OperationID = first.Pending.OperationID
	cmd.ExpectedRevision = 1
	cmd.Action = "local"
	result := apply()
	if result.Pending != nil || result.Confirmed == nil || result.Confirmed.Theme != "dark" || result.Confirmed.Revision != 2 {
		t.Fatal("rebase failed")
	}
	cmd.Action = "delete"
	cmd.ExpectedRevision = 2
	loseReply.Store(true)
	if result := apply(); !result.Offline || result.Pending == nil {
		t.Fatal("lost acknowledgment should keep pending intent")
	}
	a = open()
	cmd.Action = "refresh"
	result = apply()
	if result.Conflict || result.Pending != nil || result.Confirmed == nil || result.Confirmed.Synced || result.Confirmed.Revision != 3 || writes.Load() != 2 {
		t.Fatal("duplicate delete was not reconciled")
	}
	cmd.Action = "put"
	cmd.ExpectedRevision = 1
	conflict = apply()
	if !conflict.Conflict || conflict.Pending == nil {
		t.Fatal("old change must conflict")
	}
	cmd.Action = "server"
	cmd.OperationID = conflict.Pending.OperationID
	if result := apply(); result.Pending != nil || result.Confirmed == nil || result.Confirmed.Synced || writes.Load() != 2 {
		t.Fatal("server deletion was not retained")
	}
}

// Only run against a disposable test API on the project's fixed loopback port.
func TestE2EAccountBuiltAPI(t *testing.T) {
	if os.Getenv("KIPIVO_E2E_TEST_API") != "1" {
		t.Skip("requires isolated local API and kipivo_test")
	}
	const origin = account.DefaultBaseURL
	profile := func() *Account {
		a := testHost(t)
		a.client = account.NewClient(provider.NewMemoryCredentialStore(), nil)
		return a
	}
	a, b := profile(), profile()
	email, password := uuid.NewString()+"@example.com", uuid.NewString()
	user, err := a.SignUp(account.SignUpInput{BaseURL: origin, Name: "Acceptance", Email: email, Password: password})
	if err != nil {
		t.Fatal(err)
	}
	other, err := b.SignIn(account.SignInInput{BaseURL: origin, Email: email, Password: password})
	if err != nil || other.ID != user.ID {
		t.Fatalf("second profile could not sign in: %v", err)
	}
	sync := func(profile *Account, action string, revision int, theme string) PreferenceResult {
		t.Helper()
		result, err := profile.SyncPreferences(PreferenceCommand{BaseURL: origin, AccountID: user.ID, Action: action, ExpectedRevision: revision, Theme: theme})
		if err != nil || result.Confirmed == nil {
			t.Fatalf("missing response for %s: %v", action, err)
		}
		return result
	}
	if r := sync(a, "put", 0, "dark"); r.Confirmed.Revision != 1 || r.Pending != nil {
		t.Fatal("failed initial write")
	}
	if r := sync(b, "refresh", 0, ""); r.Confirmed.Theme != "dark" {
		t.Fatal("second profile did not see write")
	}
	if r := sync(a, "delete", 1, ""); r.Confirmed.Synced || r.Confirmed.Revision != 2 {
		t.Fatal("no tombstone")
	}
	stale := sync(b, "put", 1, "light")
	if !stale.Conflict || stale.Pending == nil || stale.Confirmed.Synced || stale.Confirmed.Revision != 2 {
		t.Fatal("stale update resurrected deleted theme")
	}
	result, err := b.SyncPreferences(PreferenceCommand{BaseURL: origin, AccountID: user.ID, Action: "local", ExpectedRevision: 2, OperationID: stale.Pending.OperationID})
	if err != nil || result.Confirmed == nil || result.Confirmed.Revision != 3 || result.Pending != nil {
		t.Fatalf("explicit retry failed: %v", err)
	}
	if r := sync(a, "refresh", 0, ""); r.Confirmed.Theme != "light" || r.Confirmed.Revision != 3 {
		t.Fatal("rebased theme not visible")
	}
	sessions, err := a.LoginSessions(origin, user.ID, "")
	if err != nil || len(sessions) != 2 {
		t.Fatalf("expected two active sessions: %v", err)
	}
	var revoke string
	for _, session := range sessions {
		if session.Device == "" {
			t.Fatal("missing device label")
		}
		if session.Current {
			if _, err := a.LoginSessions(origin, user.ID, session.ID); err == nil {
				t.Fatal("could revoke current session via remote control")
			}
		} else {
			revoke = session.ID
		}
	}
	if revoke == "" {
		t.Fatal("no second session")
	}
	b.lockWindow(b.windowContext())
	if _, err := a.LoginSessions(origin, user.ID, revoke); err != nil {
		t.Fatal(err)
	}
	b.checkBackgroundSession(t.Context())
	if b.host.runtime != nil || a.host.runtime == nil {
		t.Fatal("background revocation did not release only the target workspace")
	}
	b.openWindow()
	if got, err := b.Session(origin); err != nil || got != nil {
		t.Fatal("remote session still valid")
	}
	if _, err := b.SignIn(account.SignInInput{BaseURL: origin, Email: email, Password: password}); err != nil {
		t.Fatal(err)
	}
	for _, p := range []*Account{a, b} {
		if result, err := p.SignOut(origin); err != nil || !result.LocalRemoved || !result.RemoteRevoked {
			t.Fatal(err)
		}
		if u, err := p.Session(origin); u != nil || err != nil {
			t.Fatal("session survived sign out")
		}
	}
}

func TestStartupChecksOnlyConfiguredOrigin(t *testing.T) {
	const origin = "https://example.invalid"
	client := account.NewProfileClient(provider.NewMemoryCredentialStore(), t.TempDir())
	a := &Account{baseURL: origin + "/", client: client}
	got, err := a.Startup()
	if err != nil || got.BaseURL != origin || got.CleanupPending {
		t.Fatalf("startup: %+v %v", got, err)
	}
	if _, err := a.Session("https://other.invalid"); err == nil {
		t.Fatal("accepted another origin")
	}
	a.baseURL = "http://insecure.example"
	if _, err := a.Startup(); err == nil {
		t.Fatal("accepted insecure origin")
	}
}
