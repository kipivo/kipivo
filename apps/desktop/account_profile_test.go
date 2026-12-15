package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"kipivo.local/desktop/internal/account"
	"kipivo.local/desktop/internal/provider"
)

func TestAccountProfileAndPasswordManagement(t *testing.T) {
	var (
		displayName atomic.Value
		hasPassword atomic.Bool
	)
	displayName.Store("Original")

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		cookie := r.Header.Get("Cookie")
		if cookie != "session=active" && cookie != "session=rotated" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch r.Method + " " + r.URL.Path {
		case "GET /api/auth/get-session":
			fmt.Fprintf(w, `{"user":{"id":"owner","name":%q,"email":"owner@example.com"}}`, displayName.Load().(string))
		case "POST /api/auth/update-user":
			var body struct{ Name string }
			if json.NewDecoder(r.Body).Decode(&body) != nil || strings.TrimSpace(body.Name) == "" {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			displayName.Store(body.Name)
			fmt.Fprint(w, `{"status":true}`)
		case "POST /api/auth/methods/password":
			if hasPassword.Swap(true) {
				w.WriteHeader(http.StatusConflict)
				fmt.Fprint(w, `{"error":"already_set"}`)
				return
			}
			fmt.Fprint(w, `{"status":true}`)
		case "POST /api/auth/change-password":
			var body struct {
				CurrentPassword     string `json:"currentPassword"`
				NewPassword         string `json:"newPassword"`
				RevokeOtherSessions bool   `json:"revokeOtherSessions"`
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil || body.CurrentPassword != "initial-pass-1" || len(body.NewPassword) < 8 {
				w.WriteHeader(http.StatusBadRequest)
				fmt.Fprint(w, `{"code":"INVALID_PASSWORD"}`)
				return
			}
			if body.RevokeOtherSessions {
				http.SetCookie(w, &http.Cookie{Name: "session", Value: "rotated"})
			}
			fmt.Fprint(w, `{"token":"rotated"}`)
		case "POST /api/auth/methods/delete-account":
			var body struct {
				ConfirmEmail string `json:"confirmEmail"`
				Password     string `json:"password"`
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil || body.ConfirmEmail != "owner@example.com" {
				w.WriteHeader(http.StatusBadRequest)
				fmt.Fprint(w, `{"error":"email_mismatch"}`)
				return
			}
			if body.Password != "updated-pass-2" {
				w.WriteHeader(http.StatusUnauthorized)
				fmt.Fprint(w, `{"error":"invalid_password"}`)
				return
			}
			fmt.Fprint(w, `{"deleted":true}`)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	store := provider.NewMemoryCredentialStore()
	if err := store.Put(t.Context(), "account/session/"+srv.URL, "session=active"); err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	a := &Account{
		client:  account.NewClient(store, srv.Client()),
		baseURL: srv.URL,
		host:    &workspaceHost{root: root},
	}
	ownerKey := preferenceOwner(srv.URL, "owner")
	a.active.Store(&ownerKey)
	profileDir := filepath.Join(root, "profiles", ownerKey)
	if err := os.MkdirAll(profileDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(profileDir, "marker.txt"), []byte("local"), 0o600); err != nil {
		t.Fatal(err)
	}

	// Wrong owner is rejected.
	if _, err := a.UpdateProfile("other", "Nope"); err == nil {
		t.Fatal("expected wrong owner rejection")
	}

	// UpdateProfile updates display name and returns workspaceId.
	updated, err := a.UpdateProfile("owner", "  Kipivo User  ")
	if err != nil || updated.Name != "Kipivo User" || updated.WorkspaceID != ownerKey {
		t.Fatalf("unexpected UpdateProfile result: %+v err=%v", updated, err)
	}

	// SetPassword succeeds once and reports already_set on retry.
	if err := a.SetPassword("owner", "initial-pass-1"); err != nil {
		t.Fatalf("SetPassword failed: %v", err)
	}
	if err := a.SetPassword("owner", "another-pass-2"); err == nil || !strings.Contains(err.Error(), "account.password_already_set") {
		t.Fatalf("expected password_already_set, got %v", err)
	}

	// ChangePassword rejects wrong current password and persists rotated cookie on success.
	if err := a.ChangePassword("owner", "wrong", "updated-pass-2", true); err == nil || !strings.Contains(err.Error(), "account.invalid_credentials") {
		t.Fatalf("expected invalid_credentials, got %v", err)
	}
	if err := a.ChangePassword("owner", "initial-pass-1", "updated-pass-2", true); err != nil {
		t.Fatalf("ChangePassword failed: %v", err)
	}
	gotCookie, err := store.Get(t.Context(), "account/session/"+srv.URL)
	if err != nil || gotCookie != "session=rotated" {
		t.Fatalf("expected rotated cookie persisted in store, got %q err=%v", gotCookie, err)
	}

	// DeleteAccount validates password, clears local session cookie, deactivates workspace, and wipes profile dir.
	if err := a.DeleteAccount("owner", "owner@example.com", "wrong", true); err == nil || !strings.Contains(err.Error(), "account.invalid_credentials") {
		t.Fatalf("expected invalid_credentials on delete, got %v", err)
	}
	if err := a.DeleteAccount("owner", "owner@example.com", "updated-pass-2", true); err != nil {
		t.Fatalf("DeleteAccount failed: %v", err)
	}
	if a.active.Load() != nil {
		t.Fatal("expected active workspace cleared after account deletion")
	}
	if has, _ := store.Has(t.Context(), "account/session/"+srv.URL); has {
		t.Fatal("expected session cookie deleted after account deletion")
	}
	if _, err := os.Stat(profileDir); !os.IsNotExist(err) {
		t.Fatalf("expected profile directory wiped, stat err=%v", err)
	}
}
