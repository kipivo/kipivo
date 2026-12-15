package account

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
)

func TestDeviceLabelRecognizesCurrentAndLegacyDesktopSessions(t *testing.T) {
	for os, platform := range map[string]string{"darwin": "macOS", "windows": "Windows", "linux": "Linux"} {
		for _, prefix := range []string{"Kipivo/", "KipivoNext/"} {
			if got := deviceLabel(prefix + os); got != "Kipivo · "+platform {
				t.Errorf("deviceLabel(%q) = %q", prefix+os, got)
			}
		}
	}
}

func TestValidateBaseURL(t *testing.T) {
	if got, err := ValidateBaseURL(""); err != nil || got != DefaultBaseURL {
		t.Fatalf("expected default baseURL, got %q (err=%v)", got, err)
	}
	if got, err := ValidateBaseURL("https://api.kipivo.com/"); err != nil || got != "https://api.kipivo.com" {
		t.Fatalf("expected https origin, got %q (err=%v)", got, err)
	}
	for _, invalid := range []string{
		"http://example.com",
		"https://api.kipivo.com/api",
		"https://user:pass@api.kipivo.com",
		"https://api.kipivo.com?foo=1",
	} {
		if _, err := ValidateBaseURL(invalid); err == nil {
			t.Fatalf("expected %q to be rejected", invalid)
		}
	}
}

func TestAccountClientSignUpSessionRenewalAndSignOut(t *testing.T) {
	ctx := context.Background()
	creds := provider.NewMemoryCredentialStore()

	var (
		activeCookie = "kipivo-next.session_token=tok_v1"
		signedOut    bool
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Origin") != "http://"+r.Host {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		switch r.URL.Path {
		case "/api/auth/sign-up/email":
			http.SetCookie(w, &http.Cookie{Name: "kipivo-next.session_token", Value: "tok_v1", Path: "/"})
			_ = json.NewEncoder(w).Encode(map[string]any{
				"user": map[string]string{"id": "u1", "name": "Ada", "email": "ada@example.com"},
			})
		case "/api/auth/get-session":
			if signedOut || r.Header.Get("Cookie") != activeCookie {
				_, _ = w.Write([]byte("null"))
				return
			}
			// Simulate R1 session renewal cookie.
			activeCookie = "kipivo-next.session_token=tok_v2"
			http.SetCookie(w, &http.Cookie{Name: "kipivo-next.session_token", Value: "tok_v2", Path: "/"})
			_ = json.NewEncoder(w).Encode(map[string]any{
				"user": map[string]string{"id": "u1", "name": "Ada", "email": "ada@example.com"},
			})
		case "/api/auth/sign-out":
			signedOut = true
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"success":true}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	client := NewClient(creds, srv.Client())

	// No stored session initially -> nil, nil.
	if u, err := client.Session(ctx, srv.URL); err != nil || u != nil {
		t.Fatalf("expected empty initial session, got %+v (err=%v)", u, err)
	}

	user, err := client.SignUp(ctx, SignUpInput{
		BaseURL:  srv.URL,
		Name:     "Ada",
		Email:    "ada@example.com",
		Password: "password123",
	})
	if err != nil || user.ID != "u1" || user.Email != "ada@example.com" {
		t.Fatalf("SignUp failed: %+v (err=%v)", user, err)
	}

	// Session check returns user and persists renewed cookie tok_v2.
	checked, err := client.Session(ctx, srv.URL)
	if err != nil || checked == nil || checked.ID != "u1" {
		t.Fatalf("Session check failed: %+v (err=%v)", checked, err)
	}
	stored, err := creds.Get(ctx, cookieRef(srv.URL))
	if err != nil || stored != "kipivo-next.session_token=tok_v2" {
		t.Fatalf("expected renewed cookie persisted, got %q (err=%v)", stored, err)
	}

	if result, err := client.SignOut(ctx, srv.URL); err != nil || !result.LocalRemoved || !result.RemoteRevoked {
		t.Fatalf("SignOut failed: %v", err)
	}
	if has, _ := creds.Has(ctx, cookieRef(srv.URL)); has {
		t.Fatal("expected stored cookie cleared on sign-out")
	}
	if u, err := client.Session(ctx, srv.URL); err != nil || u != nil {
		t.Fatalf("expected nil session after sign-out, got %+v (err=%v)", u, err)
	}
}

func TestSyncedPreferencesConflictAndDelete(t *testing.T) {
	ctx := context.Background()
	creds := provider.NewMemoryCredentialStore()

	var (
		synced   = false
		theme    = "system"
		revision = 0
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Cookie") != "better-auth.session_token=sync_tok" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.Method {
		case http.MethodGet:
			_ = json.NewEncoder(w).Encode(map[string]any{
				"synced":   synced,
				"theme":    theme,
				"revision": revision,
			})
		case http.MethodPut:
			var body struct {
				Theme            string `json:"theme"`
				ExpectedRevision int    `json:"expectedRevision"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body.ExpectedRevision != revision {
				w.WriteHeader(http.StatusConflict)
				_ = json.NewEncoder(w).Encode(map[string]any{"error": "REVISION_CONFLICT"})
				return
			}
			synced = true
			theme = body.Theme
			revision++
			_ = json.NewEncoder(w).Encode(map[string]any{
				"synced":   synced,
				"theme":    theme,
				"revision": revision,
			})
		case http.MethodDelete:
			var body struct {
				ExpectedRevision int `json:"expectedRevision"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			if !synced || body.ExpectedRevision != revision {
				w.WriteHeader(http.StatusConflict)
				_ = json.NewEncoder(w).Encode(map[string]any{"error": "REVISION_CONFLICT"})
				return
			}
			synced = false
			theme = "system"
			revision++
			_ = json.NewEncoder(w).Encode(map[string]any{"synced": false, "theme": "system", "revision": revision})
		}
	}))
	defer srv.Close()

	_ = creds.Put(ctx, cookieRef(srv.URL), "better-auth.session_token=sync_tok")
	client := NewClient(creds, srv.Client())

	initial, err := client.GetSyncedPreferences(ctx, srv.URL)
	if err != nil || initial.Synced || initial.Revision != 0 {
		t.Fatalf("unexpected initial prefs: %+v err=%v", initial, err)
	}
	saved, err := client.PutSyncedPreferences(ctx, UpdateSyncedPreferencesInput{
		BaseURL:          srv.URL,
		Theme:            "dark",
		ExpectedRevision: 0,
	})
	if err != nil || !saved.Synced || saved.Theme != "dark" || saved.Revision != 1 {
		t.Fatalf("unexpected saved prefs: %+v err=%v", saved, err)
	}
	if _, err := client.PutSyncedPreferences(ctx, UpdateSyncedPreferencesInput{
		BaseURL:          srv.URL,
		Theme:            "light",
		ExpectedRevision: 0,
	}); err == nil {
		t.Fatalf("expected revision conflict error on stale revision")
	}
	deleted, err := client.DeleteSyncedPreferences(ctx, DeleteSyncedPreferencesInput{
		BaseURL:          srv.URL,
		ExpectedRevision: 1,
	})
	if err != nil || deleted.Synced || deleted.Revision != 2 {
		t.Fatalf("expected tombstone at revision 2, got %+v err=%v", deleted, err)
	}
	// Replaying original create at rev 0 or stale delete at rev 1 must fail with conflict.
	if _, err := client.PutSyncedPreferences(ctx, UpdateSyncedPreferencesInput{
		BaseURL:          srv.URL,
		Theme:            "dark",
		ExpectedRevision: 0,
	}); err == nil {
		t.Fatalf("expected conflict on replayed create after tombstone")
	}
	if _, err := client.DeleteSyncedPreferences(ctx, DeleteSyncedPreferencesInput{
		BaseURL:          srv.URL,
		ExpectedRevision: 1,
	}); err == nil {
		t.Fatalf("expected conflict on stale delete after tombstone")
	}
	// Re-enabling at revision 2 advances to revision 3.
	reenabled, err := client.PutSyncedPreferences(ctx, UpdateSyncedPreferencesInput{
		BaseURL:          srv.URL,
		Theme:            "light",
		ExpectedRevision: 2,
	})
	if err != nil || !reenabled.Synced || reenabled.Theme != "light" || reenabled.Revision != 3 {
		t.Fatalf("expected light at revision 3, got %+v err=%v", reenabled, err)
	}
}

type refusingCredentials struct{ provider.CredentialStore }

func (refusingCredentials) Put(context.Context, string, string) error {
	return errors.New("private credential store details")
}

func TestAccountRegistrationFeedback(t *testing.T) {
	for _, tc := range []struct {
		name     string
		status   int
		body     string
		expected string
	}{
		{"duplicate", 422, `{"code":"USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL"}`, "INVALID_CREDENTIALS: account.email_in_use"},
		{"other rejection", 422, `{"code":"FAILED_TO_CREATE_USER"}`, "INVALID_CREDENTIALS: account.sign_up_rejected"},
		{"verification pending", 200, `{"token":null,"user":{"id":"one"}}`, "INVALID_CREDENTIALS: account.verify_email"},
		{"credential write denied", 200, `{"user":{"id":"one"}}`, "STORAGE_UNAVAILABLE: account.session_save_failed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if tc.status == http.StatusOK {
					http.SetCookie(w, &http.Cookie{Name: "session", Value: "synthetic"})
				}
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer srv.Close()
			c := NewClient(refusingCredentials{provider.NewMemoryCredentialStore()}, srv.Client())
			user, err := c.SignUp(context.Background(), SignUpInput{BaseURL: srv.URL, Name: "Test", Email: "test@example.invalid", Password: "test-only"})
			if err == nil || err.Error() != tc.expected || user.ID != "" {
				t.Fatal("unexpected sign-up result or unredacted error")
			}
		})
	}
}

type unreadableCredentials struct{ provider.CredentialStore }

func (unreadableCredentials) Get(context.Context, string) (string, error) {
	return "", errors.New("private error")
}

func TestSessionDistinguishesMissingFromDenied(t *testing.T) {
	store := provider.NewMemoryCredentialStore()
	c := NewClient(store, nil)
	if user, err := c.Session(t.Context(), DefaultBaseURL); err != nil || user != nil {
		t.Fatal("no saved session on first launch")
	}
	c.creds = unreadableCredentials{store}
	if user, err := c.Session(t.Context(), DefaultBaseURL); user != nil || err == nil || err.Error() != "STORAGE_UNAVAILABLE: account.session_read_failed" {
		t.Fatal("read denial not redacted")
	}
	if result, err := c.SignOut(t.Context(), DefaultBaseURL); err != nil || !result.LocalRemoved || result.RemoteRevoked {
		t.Fatal("local cleanup must remain available")
	}
}

type unavailableCredentials struct {
	provider.CredentialStore
	err error
}

func (s unavailableCredentials) Get(context.Context, string) (string, error) { return "", s.err }

func TestSessionReportsCredentialStorageFailures(t *testing.T) {
	for _, tc := range []struct {
		err  error
		want string
	}{
		{apperr.New(apperr.CodeInvalidCredentials, "provider.credential_reentry_required"), "account.credential_reentry_required"},
		{apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_locked"), "account.keychain_locked"},
		{apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_not_ready"), "account.keychain_not_ready"},
	} {
		c := NewClient(unavailableCredentials{provider.NewMemoryCredentialStore(), tc.err}, nil)
		user, err := c.Session(t.Context(), DefaultBaseURL)
		if user != nil || err == nil || err.Error() != "STORAGE_UNAVAILABLE: "+tc.want {
			t.Fatalf("expected %s, got %v", tc.want, err)
		}
	}
}
